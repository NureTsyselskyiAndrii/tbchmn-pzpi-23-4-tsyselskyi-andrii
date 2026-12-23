import hashlib
import json
import secrets
import sqlite3
import threading
import time

from eth_account import Account
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

SCHEMA = """
CREATE TABLE IF NOT EXISTS validators (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, signer TEXT NOT NULL UNIQUE, stake INTEGER NOT NULL, reputation INTEGER NOT NULL, status TEXT NOT NULL, unlock REAL NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS rounds (round INTEGER PRIMARY KEY, content TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS epochs (epoch INTEGER PRIMARY KEY, seed TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS authors (epoch INTEGER, slot INTEGER, id INTEGER NOT NULL, PRIMARY KEY (epoch, slot)) STRICT;
CREATE TABLE IF NOT EXISTS cases (id INTEGER PRIMARY KEY, validator INTEGER NOT NULL, slot TEXT NOT NULL UNIQUE, status TEXT NOT NULL, text TEXT NOT NULL DEFAULT '') STRICT;
CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY, at REAL NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, link TEXT NOT NULL) STRICT;
"""
DROP, RISE, LOW, HIGH = 1000, 250, 1000, 10_000


class Registration(BaseModel):
    signer: str
    stake: int = Field(ge=10**6)


class Amount(BaseModel):
    stake: int = Field(gt=0)


class Round(BaseModel):
    ids: list[int]
    targets: list[int]


class Evidence(BaseModel):
    validator: int
    epoch: int
    slot: int
    blocks: list[str] = Field(min_length=2, max_length=2)
    signatures: list[str] = Field(min_length=2, max_length=2)


class Text(BaseModel):
    text: str = Field(min_length=10, max_length=2000)


class Ruling(BaseModel):
    penalty: int = Field(ge=0, le=2000)


def link(previous: str, action: str, detail: str) -> str:
    return hashlib.sha256(f"{previous}{action}{detail}".encode()).hexdigest()


def message(epoch: int, slot: int, block: str) -> bytes:
    return hashlib.sha256(f"{epoch}:{slot}:{block}".encode()).digest()


def create(path, roles: dict, delay: float = 0) -> FastAPI:
    db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.executescript(SCHEMA)
    lock = threading.RLock()
    app = FastAPI(title="Репутація валідаторів без блокчейну")

    def one(sql, *args):
        return db.execute(sql, args).fetchone()

    class Change:
        def __init__(self, action, **detail):
            self.action, self.detail = action, detail

        def __enter__(self):
            lock.acquire()
            db.execute("BEGIN IMMEDIATE")
            return self.detail

        def __exit__(self, kind, *_):
            try:
                if kind is None:
                    last = one("SELECT link FROM journal ORDER BY id DESC LIMIT 1")
                    text = json.dumps(self.detail, ensure_ascii=False)
                    db.execute("INSERT INTO journal (at, action, detail, link) VALUES (?, ?, ?, ?)", (time.time(), self.action, text, link(last["link"] if last else "", self.action, text)))
                db.execute("COMMIT" if kind is None else "ROLLBACK")
            finally:
                lock.release()

    def role(name, token):
        if roles.get(name) != token:
            raise HTTPException(403, "Немає ролі")

    def mine(id, token):
        row = one("SELECT * FROM validators WHERE id = ?", id)
        if not row or row["owner"] != token:
            raise HTTPException(403, "Чужий валідатор")
        return row

    @app.get("/validators")
    def validators():
        with lock:
            return [dict(r) for r in db.execute("SELECT id, stake, reputation, status FROM validators")]

    @app.get("/journal")
    def journal():
        with lock:
            return [dict(r) for r in db.execute("SELECT * FROM journal ORDER BY id")]

    @app.get("/rounds/{number}")
    def round_of(number: int):
        with lock:
            row = one("SELECT content FROM rounds WHERE round = ?", number)
        if not row:
            raise HTTPException(404, "Раунд не знайдено")
        return json.loads(row["content"])

    @app.post("/validators")
    def register(body: Registration, token: str = Header()):
        with Change("реєстрація", signer=body.signer) as note:
            note["id"] = db.execute("INSERT INTO validators (owner, signer, stake, reputation, status) VALUES (?, ?, ?, 5000, 'active')", (token, body.signer, body.stake)).lastrowid
            return dict(note)

    @app.post("/validators/{id}/stake")
    def add_stake(id: int, body: Amount, token: str = Header()):
        with Change("стейк", id=id, stake=body.stake) as note:
            mine(id, token)
            db.execute("UPDATE validators SET stake = stake + ? WHERE id = ? AND status = 'active'", (body.stake, id))
            return dict(note)

    @app.post("/epochs")
    def epoch(token: str = Header()):
        with Change("епоха") as note:
            note["epoch"] = one("SELECT coalesce(max(epoch), 0) + 1 AS n FROM epochs")["n"]
            db.execute("INSERT INTO epochs VALUES (?, ?)", (note["epoch"], secrets.token_hex(32)))
            return dict(note)

    @app.post("/rounds")
    def submit(body: Round, token: str = Header()):
        role("oracle", token)
        with Change("раунд") as note:
            note["round"] = one("SELECT coalesce(max(round), 0) + 1 AS n FROM rounds")["n"]
            for id, target in zip(body.ids, body.targets, strict=True):
                now = one("SELECT reputation FROM validators WHERE id = ?", id)["reputation"]
                db.execute("UPDATE validators SET reputation = ? WHERE id = ?", (min(max(target, now - DROP, LOW), now + RISE, HIGH), id))
            db.execute("INSERT INTO rounds VALUES (?, ?)", (note["round"], body.model_dump_json()))
            return dict(note)

    @app.post("/epochs/{number}/slots/{slot}")
    def select(number: int, slot: int, token: str = Header()):
        with Change("автор", epoch=number, slot=slot) as note:
            seed = one("SELECT seed FROM epochs WHERE epoch = ?", number)["seed"]
            weights = [(r["id"], r["stake"] * r["reputation"]) for r in db.execute("SELECT id, stake, reputation FROM validators WHERE status = 'active' ORDER BY id")]
            point = int(hashlib.sha256(f"{seed}{slot}".encode()).hexdigest(), 16) % sum(w for _, w in weights)
            for id, weight in weights:
                if point < weight:
                    break
                point -= weight
            db.execute("INSERT INTO authors VALUES (?, ?, ?)", (number, slot, id))
            note["id"] = id
            return dict(note)

    @app.post("/cases")
    def report(body: Evidence, token: str = Header()):
        with Change("доказ", validator=body.validator) as note:
            row = one("SELECT signer FROM validators WHERE id = ? AND status != 'withdrawn'", body.validator)
            signers = {Account._recover_hash(message(body.epoch, body.slot, b), signature=s) for b, s in zip(body.blocks, body.signatures)}
            if not row or body.blocks[0] == body.blocks[1] or signers != {row["signer"]}:
                raise HTTPException(422, "Доказ не підходить")
            note["case"] = db.execute("INSERT INTO cases (validator, slot, status) VALUES (?, ?, 'opened')", (body.validator, f"{body.validator}:{body.epoch}:{body.slot}")).lastrowid
            db.execute("UPDATE validators SET status = 'frozen' WHERE id = ?", (body.validator,))
            return dict(note)

    @app.post("/cases/{number}/appeal")
    def appeal(number: int, body: Text, token: str = Header()):
        with Change("апеляція", case=number) as note:
            mine(one("SELECT validator FROM cases WHERE id = ? AND status = 'opened'", number)["validator"], token)
            db.execute("UPDATE cases SET status = 'appealed', text = ? WHERE id = ?", (body.text, number))
            return dict(note)

    @app.post("/cases/{number}/ruling")
    def ruling(number: int, body: Ruling, token: str = Header()):
        role("arbiter", token)
        with Change("рішення", case=number, penalty=body.penalty) as note:
            id = one("SELECT validator FROM cases WHERE id = ? AND status = 'appealed'", number)["validator"]
            db.execute("UPDATE validators SET stake = stake - stake * ? / 10000, status = ? WHERE id = ?", (body.penalty, "slashed" if body.penalty else "active", id))
            db.execute("UPDATE cases SET status = 'closed' WHERE id = ?", (number,))
            return dict(note)

    @app.post("/validators/{id}/exit")
    def leave(id: int, token: str = Header()):
        with Change("вихід", id=id) as note:
            mine(id, token)
            db.execute("UPDATE validators SET status = 'exiting', unlock = ? WHERE id = ? AND status = 'active'", (time.time() + delay, id))
            return dict(note)

    @app.post("/validators/{id}/withdraw")
    def withdraw(id: int, token: str = Header()):
        with Change("виведення", id=id) as note:
            row = mine(id, token)
            if row["status"] not in ("exiting", "slashed") or row["unlock"] > time.time():
                raise HTTPException(409, "Стейк ще заблоковано")
            note["amount"] = row["stake"]
            db.execute("UPDATE validators SET stake = 0, status = 'withdrawn' WHERE id = ?", (id,))
            return dict(note)

    return app
