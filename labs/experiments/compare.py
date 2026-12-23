import hashlib
import json
import sqlite3
import tempfile
import time
from pathlib import Path

import pandas as pd
import requests
from eth_account import Account

from oracle.model import Model
from tests.chain import EPOCH, Chain, signer

from .attacks import CONTENT, Stand
from .central import link, message
from .load import PORT, ROLES, Server

OUT = Path(__file__).resolve().parent / "results"
REPEATS = 10
VALIDATORS = 100
rows = []


def timed(system, name, repeat, action):
    begun = time.perf_counter()
    answer = action()
    rows.append({"система": system, "операція": name, "повтор": repeat, "мс": (time.perf_counter() - begun) * 1000})
    return answer


def central(folder):
    path = Path(folder) / "central.db"
    with Server("central_app", path, 1, PORT + 7) as server, requests.Session() as session:
        def post(where, body=None, token="owner"):
            answer = session.post(f"http://127.0.0.1:{server.port}{where}", json=body, headers={"token": token}, timeout=30)
            answer.raise_for_status()
            return answer.json()
        for i in range(VALIDATORS):
            post("/validators", {"signer": Account.from_key(signer(i)).address, "stake": 10**6})
        for repeat in range(1, REPEATS + 1):
            say = lambda name, *args, **more: timed("без блокчейну", name, repeat, lambda: post(*args, **more))
            index = VALIDATORS + repeat - 1
            id = say("Реєстрація", "/validators", {"signer": Account.from_key(signer(index)).address, "stake": 10**6})["id"]
            say("Поповнення стейку", f"/validators/{id}/stake", {"stake": 10**6})
            now = say("Початок епохи", "/epochs", token="oracle")["epoch"]
            say("Раунд для 100 валідаторів", "/rounds", {"ids": list(range(1, VALIDATORS + 1)), "targets": [9000 - repeat] * VALIDATORS}, token="oracle")
            say("Вибір автора", f"/epochs/{now}/slots/0")
            proof = {"validator": id, "epoch": now, "slot": 3, "blocks": ["a", "b"], "signatures": [Account.unsafe_sign_hash(message(now, 3, b), signer(index)).signature.to_0x_hex() for b in ("a", "b")]}
            case = say("Доказ порушення", "/cases", proof)["case"]
            say("Апеляція", f"/cases/{case}/appeal", {"text": "Запасний вузол мав той самий ключ"})
            say("Рішення арбітра", f"/cases/{case}/ruling", {"penalty": 500}, token="arbiter")
            say("Виведення стейку", f"/validators/{id}/withdraw")
    return path


def onchain(chain):
    from eth_account.messages import encode_typed_data
    stand = Stand(chain, VALIDATORS)
    f, stakes, court = chain.selector.functions, chain.stakes.functions, chain.court.functions
    ids = list(range(1, VALIDATORS + 1))
    chain.wait(EPOCH * 5)
    for repeat in range(1, REPEATS + 1):
        say = lambda name, action: timed("смартконтракти, локальна мережа", name, repeat, action)
        index = VALIDATORS + repeat - 1
        say("Реєстрація", lambda: chain.register(index))
        id = stakes.validatorCount().call()
        say("Поповнення стейку", lambda: chain.send(stakes.addStake(id), 1, 10**15))
        say("Початок епохи", lambda: chain.send(f.startEpoch()))
        now = f.currentEpoch().call()
        say("Раунд для 100 валідаторів", lambda: stand.as_oracle(f.submitReputations(repeat, now, Model(CONTENT).hash, b"\1" * 32, ids, [9000 - repeat] * VALIDATORS)))
        chain.wait(1)
        say("Вибір автора", lambda: chain.send(f.selectProposer(0)))
        say("Доказ порушення", lambda: chain.accuse(index))
        case = court.caseCount().call()
        say("Апеляція", lambda: chain.send(court.appeal(case, hashlib.sha256(b"text").digest()), 1))
        say("Рішення арбітра", lambda: chain.send(court.resolveAppeal(case, 500), 2))
        chain.wait(1300)
        say("Виведення стейку", lambda: chain.send(stakes.withdraw(id), 1))
    return stand


def consistent(path) -> bool:
    db = sqlite3.connect(path)
    previous = ""
    for action, detail, stored in db.execute("SELECT action, detail, link FROM journal ORDER BY id"):
        if link(previous, action, detail) != stored:
            return False
        previous = stored
    db.close()
    return True


def tampering(path, stand):
    found = []
    note = lambda system, name, tried, seen, how: found.append({"система": system, "підміна": name, "спроб": tried, "помічено": seen, "чому": how})
    db = sqlite3.connect(path, isolation_level=None)
    seen = 0
    for i in range(5):
        db.execute("UPDATE validators SET reputation = 10000, stake = stake * 2 WHERE id = ?", (i + 1,))
        seen += not consistent(path)
    note("без блокчейну", "Стан валідатора", 5, seen, "журнал не зв'язаний зі станом")
    seen = 0
    for i in range(5):
        old = db.execute("SELECT detail FROM journal WHERE id = ?", (20 + i,)).fetchone()[0]
        db.execute("UPDATE journal SET detail = '{}' WHERE id = ?", (20 + i,))
        seen += not consistent(path)
        db.execute("UPDATE journal SET detail = ? WHERE id = ?", (old, 20 + i))
    note("без блокчейну", "Запис журналу", 5, seen, "ланцюжок хешів розірвано")
    seen = 0
    for i in range(5):
        db.execute("UPDATE journal SET detail = '{}' WHERE id = ?", (20 + i,))
        previous = ""
        db.execute("BEGIN")
        for id, action, detail in db.execute("SELECT id, action, detail FROM journal ORDER BY id").fetchall():
            previous = link(previous, action, detail)
            db.execute("UPDATE journal SET link = ? WHERE id = ?", (previous, id))
        db.execute("COMMIT")
        seen += not consistent(path)
    note("без блокчейну", "Журнал із перерахованими хешами", 5, seen, "адміністратор переписує весь ланцюжок")
    chain, refused = stand.chain, 0
    for i in range(5):
        refused += stand.refused(lambda: chain.selector.functions.syncStake(i + 1, 10**9).call({"from": chain.accounts[7]})) is not None
        refused += stand.refused(lambda: chain.stakes.functions.slash(i + 1, 100, chain.accounts[7]).call({"from": chain.accounts[7]})) is not None
    note("смартконтракти", "Стан валідатора", 10, refused, "контракт відхиляє виклик без ролі")
    chain.epoch()
    stand.store.save("cursor", chain.web3.eth.block_number - 1)
    stand.oracle.tick()
    row, seen = stand.store.one("SELECT * FROM rounds"), 0
    for i in range(5):
        data = json.loads(stand.store.get(row["input_hash"]))
        data["validators"][i]["values"][0] = 0.5
        content = json.dumps(data).encode()
        stand.store.run("UPDATE files SET content = ? WHERE hash = ?", content, row["input_hash"])
        seen += hashlib.sha256(stand.api.get(f"/api/files/{row['input_hash']}").content).digest() != chain.selector.functions.roundOf(row["round"]).call()[1]
    note("смартконтракти", "Дані рішення в сховищі", 5, seen, "хеш файлу не збігся з контрактом")
    return pd.DataFrame(found)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder, Chain() as network:
        base = central(folder)
        system = onchain(network)
        table = pd.DataFrame(rows)
        table.round(3).to_csv(OUT / "compare.csv", index=False, lineterminator="\n")
        print(table.pivot_table(index="операція", columns="система", values="мс", aggfunc="median", sort=False).round(1).to_string())
        result = tampering(base, system)
        result.to_csv(OUT / "tampering.csv", index=False, lineterminator="\n")
        print(result.to_string(index=False))
