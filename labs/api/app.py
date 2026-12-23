import asyncio
import json
import math
import os
import time
from pathlib import Path

import uvicorn
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from web3 import Web3

from oracle import config as settings
from oracle.model import Model, sha256
from oracle.service import decision, result_hash
from oracle.store import Store

ROOT = Path(__file__).resolve().parent.parent
HASH = r"^0x[0-9a-f]{64}$"
HEADERS = {"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer"}
ASSETS = {"app.js": "text/javascript", "lib.js": "text/javascript", "views.js": "text/javascript", "style.css": "text/css", "ethers.js": "text/javascript"}
ALIVE = 60
APPEALS_PER_CASE = 5
OPENED = 1


class Appeal(BaseModel):
    caseId: int = Field(ge=1, le=2**32)
    validatorId: int = Field(ge=1, le=1023)
    text: str = Field(min_length=10, max_length=2000)
    signature: str = Field(pattern=r"^0x[0-9a-fA-F]{130}$")


class Stored(BaseModel):
    hash: str


class Factor(BaseModel):
    feature: str
    value: float | None
    effect: float


class Verdict(BaseModel):
    id: int
    probability: float
    target: int
    similar: int
    failed: int
    interval: list[float]
    risky: bool
    factors: list[Factor]


class Decision(BaseModel):
    round: int
    epoch: int
    status: str
    model: str
    model_name: str
    input: str
    result: str
    tx: str
    gas: int | None
    base_probability: float
    threshold: float
    validators: list[Verdict]
    drift: dict[str, float]
    drifted: list[str]


class Recalculated(BaseModel):
    model: str
    ids: list[int]
    targets: list[int]
    result: str


def appeal_message(appeal: Appeal) -> str:
    return f"Апеляція у справі {appeal.caseId}, валідатор {appeal.validatorId}\n\n{appeal.text}"


def create(config, store: Store) -> FastAPI:
    models: dict[str, Model] = {}
    cache: dict[int, Decision] = {}

    app = FastAPI(title="Репутація валідаторів", version="1.0.0", description="Файли, рішення моделі та стан оракула. Записи в блокчейн робить лише гаманець користувача або оракул.")

    @app.middleware("http")
    async def secure(request: Request, call_next):
        length = request.headers.get("content-length", "0")
        if request.method == "POST" and (not length.isdigit() or int(length) > 20_000):
            return Response("Запит завеликий", 413)
        response = await call_next(request)
        response.headers.update(HEADERS)
        if not request.url.path.startswith(("/docs", "/openapi")):
            response.headers["Content-Security-Policy"] = f"default-src 'self'; connect-src 'self' {config.browser_rpc}; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'"
        return response

    def case_of(appeal: Appeal) -> tuple[int, int, str]:
        for url in config.rpc_urls:
            node = Web3(Web3.HTTPProvider(url, request_kwargs={"timeout": 10}))
            view = lambda name: node.eth.contract(address=config.address(name), abi=config.abis[name]).functions
            try:
                item = view("SlashingCourt").caseOf(appeal.caseId).call()
                return item[2], item[3], view("StakeManager").validatorOf(appeal.validatorId).call()[0]
            except Exception:
                continue
        raise HTTPException(503, "Мережа недоступна, спробуйте пізніше")

    def file(digest: str) -> bytes:
        content = store.get(digest)
        if content is None:
            raise HTTPException(404, "Файл не знайдено")
        return content

    def model_of(digest: str) -> Model:
        if digest not in models:
            content = file(digest)
            if sha256(content) != digest:
                raise HTTPException(409, "Файл моделі змінено")
            try:
                models[digest] = Model(content)
            except (KeyError, ValueError) as error:
                raise HTTPException(422, "Формат цієї моделі не підтримується") from error
        return models[digest]

    def row_of(number: int) -> dict:
        row = store.one("SELECT * FROM rounds WHERE round = ?", number)
        if not row:
            raise HTTPException(404, "Раунд не знайдено")
        return row

    @app.get("/api/config", tags=["система"], summary="Адреси контрактів, ABI і мережа")
    def get_config():
        deployment = config.deployment
        return {"network": config.network, "chainId": deployment["chainId"], "rpc": config.browser_rpc, "block": deployment["block"], "contracts": {k: v["address"] for k, v in deployment["contracts"].items()}, "abis": config.abis}

    @app.get("/api/health", tags=["система"], summary="Чи працює API та оракул")
    def health():
        beat = store.value("heartbeat")
        return {"api": True, "oracle": bool(beat and beat["ok"] and time.time() - beat["at"] < ALIVE)}

    @app.get("/api/oracle", tags=["оракул"], summary="Стан оракула, черга подій і журнал")
    def oracle():
        beat = store.value("heartbeat")
        return {
            "alive": bool(beat and beat["ok"] and time.time() - beat["at"] < ALIVE), "heartbeat": beat, "cursor": store.value("cursor"),
            "events": {r["status"]: r["n"] for r in store.rows("SELECT status, count(*) AS n FROM events GROUP BY status")},
            "journal": journal(0, 30),
        }

    def journal(after: int, limit: int) -> list[dict]:
        found = store.rows("SELECT * FROM journal WHERE id > ? ORDER BY id DESC LIMIT ?", after, limit)
        return [{**row, "detail": json.loads(row["detail"])} for row in found]

    @app.get("/api/alerts", tags=["оракул"], summary="Сповіщення про дрейф, відхилені дані та помилки")
    def alerts():
        found = store.rows("SELECT * FROM journal WHERE level = 'alert' ORDER BY id DESC LIMIT 20")
        return [{**row, "detail": json.loads(row["detail"])} for row in found]

    @app.get("/api/stream", tags=["оракул"], summary="Потік записів журналу (Server-Sent Events)")
    async def stream(request: Request, after: int = 0):
        async def lines():
            last = after
            while not await request.is_disconnected():
                for row in reversed(await asyncio.to_thread(journal, last, 100)):
                    last = row["id"]
                    yield f"id: {row['id']}\ndata: {json.dumps(row, ensure_ascii=False)}\n\n"
                yield ": \n\n"
                await asyncio.sleep(1)
        return StreamingResponse(lines(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})

    @app.get("/api/rounds", tags=["рішення"], summary="Раунди, які готував цей оракул")
    def rounds():
        found = store.rows("SELECT round, epoch, status, model_hash AS model, input_hash AS input, hashes, gas, details FROM rounds ORDER BY round DESC LIMIT 200")
        return [{**{k: r[k] for k in ("round", "epoch", "status", "model", "input", "gas")}, "tx": json.loads(r["hashes"])[-1], "drift": json.loads(r["details"])["drift"], "drifted": json.loads(r["details"])["drifted"]} for r in found]

    @app.get("/api/rounds/{number}", tags=["рішення"], summary="Рішення моделі з упевненістю та чинниками", response_model=Decision)
    def round_of(number: int):
        row = row_of(number)
        if number in cache and cache[number].status == row["status"] == "confirmed":
            return cache[number]
        content = file(row["input_hash"])
        if sha256(content) != row["input_hash"]:
            raise HTTPException(409, "Файл вхідних даних змінено, рішення не можна пояснити")
        model = model_of(row["model_hash"])
        ids, targets, values = decision(model, content)
        base, effects = model.explain(values)
        verdicts = []
        for i, target, line, effect, chance in zip(ids, targets, values, effects, model.predict(values)):
            order = sorted(range(len(line)), key=lambda k: -abs(effect[k]))[:5]
            sure = model.confidence(float(chance))
            verdicts.append(Verdict(id=i, probability=float(chance), target=target, similar=sure["similar"], failed=sure["failed"], interval=sure["interval"], risky=bool(chance >= model.spec["threshold"]), factors=[Factor(feature=model.features[k], value=None if line[k] != line[k] else line[k], effect=float(effect[k])) for k in order]))
        details = json.loads(row["details"])
        answer = Decision(round=number, epoch=row["epoch"], status=row["status"], model=row["model_hash"], model_name=f"{model.spec['name']} v{model.spec['version']}", input=row["input_hash"], result=details["result_hash"], tx=json.loads(row["hashes"])[-1], gas=row["gas"], base_probability=1 / (1 + math.exp(-base)), threshold=model.spec["threshold"], validators=verdicts, drift=details["drift"], drifted=details["drifted"])
        cache[number] = answer
        return answer

    @app.get("/api/rounds/{number}/recalculate", tags=["рішення"], summary="Повторний розрахунок рішення за збереженим файлом", response_model=Recalculated)
    def recalculate(number: int):
        row = row_of(number)
        ids, targets, _ = decision(model_of(row["model_hash"]), file(row["input_hash"]))
        return Recalculated(model=row["model_hash"], ids=ids, targets=targets, result=result_hash(ids, targets))

    @app.get("/api/models/{digest}", tags=["моделі"], summary="Картка моделі")
    def card(digest: str):
        content = file(digest)
        try:
            model = model_of(digest)
        except HTTPException as error:
            if error.status_code != 422:
                raise
            plain = json.loads(content)
            return {"hash": digest, "name": plain.get("name"), "version": plain.get("version"), "rule": plain.get("rule"), "card": None}
        path = ROOT / "models" / f"card-v{model.spec['version']}.json"
        return {"hash": digest, "name": model.spec["name"], "version": model.spec["version"], "target": model.spec["target"], "features": model.features, "trees": len(model.spec["trees"]), "threshold": model.spec["threshold"], "drift_limits": model.spec["drift_limits"], "card": json.loads(path.read_text(encoding="utf-8")) if path.exists() else None}

    @app.get("/api/files/{digest}", tags=["файли"], summary="Файл за його SHA-256")
    def get_file(digest: str):
        return Response(file(digest), media_type="application/octet-stream", headers={"Cache-Control": "no-store"})

    @app.post("/api/files", tags=["файли"], summary="Зберегти пояснення до апеляції", status_code=201, response_model=Stored)
    def put_file(appeal: Appeal):
        subject, status, owner = case_of(appeal)
        if subject != appeal.validatorId or status != OPENED:
            raise HTTPException(409, "Для цієї справи апеляцію подати не можна")
        try:
            author = Account.recover_message(encode_defunct(text=appeal_message(appeal)), signature=appeal.signature)
        except Exception as error:
            raise HTTPException(403, "Підпис неправильний") from error
        if author != owner:
            raise HTTPException(403, "Пояснення має підписати власник валідатора")
        if store.one("SELECT count(*) AS n FROM files WHERE name = ?", f"appeal-{appeal.caseId}.json")["n"] >= APPEALS_PER_CASE:
            raise HTTPException(429, "Забагато пояснень до однієї справи")
        content = json.dumps(appeal.model_dump(exclude={"signature"}), ensure_ascii=False, indent=2).encode()
        return Stored(hash=store.put(f"appeal-{appeal.caseId}.json", content))

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(ROOT / "web" / "index.html")

    @app.get("/{name}", include_in_schema=False)
    def asset(name: str):
        if name not in ASSETS:
            raise HTTPException(404, "Сторінку не знайдено")
        path = ROOT / "node_modules" / "ethers" / "dist" / "ethers.min.js" if name == "ethers.js" else ROOT / "web" / name
        return FileResponse(path, media_type=ASSETS[name])

    return app


def main() -> None:
    config = settings.load()
    uvicorn.run(create(config, Store(config.database)), host=os.environ.get("API_HOST", "127.0.0.1"), port=int(os.environ.get("API_PORT", "8000")), log_level="warning", timeout_graceful_shutdown=2)
