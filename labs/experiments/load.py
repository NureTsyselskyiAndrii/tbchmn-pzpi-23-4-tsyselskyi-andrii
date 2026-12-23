import asyncio
import multiprocessing as mp
import os
import pickle
import socket
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import aiohttp
import numpy as np
import pandas as pd
import uvicorn
from web3 import Web3

from api.app import create as create_api
from oracle.model import Model
from oracle.service import Oracle, decision
from oracle.store import Store
from tests.chain import ORACLE_KEY, URL, Chain

from .central import create as create_central

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
MODEL = ROOT / "models" / "boosting-v1.json"
PORT = 8710
USERS = tuple(int(n) for n in os.environ.get("USERS", "10,50,100,200,500").split(","))
REPEATS = int(os.environ.get("REPEATS", "5"))
SECONDS = 1.5
CLIENTS = 4
ROLES = {"oracle": "oracle", "arbiter": "arbiter"}


def api_app():
    config = pickle.loads(Path(os.environ["LOAD_CONFIG"]).read_bytes())
    return create_api(config, Store(config.database))


def central_app():
    return create_central(os.environ["LOAD_CONFIG"], ROLES)


def serve(factory, target, port):
    os.environ["LOAD_CONFIG"] = str(target)
    uvicorn.run(f"experiments.load:{factory}", factory=True, host="127.0.0.1", port=port, log_level="error", access_log=False, limit_concurrency=None, backlog=2048)


async def users(numbers, plan, until, port, processes):
    found = []

    async def person(number):
        async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=1), timeout=aiohttp.ClientTimeout(total=15)) as session:
            step = number
            while time.time() < until:
                name, method, path, body, headers = plan[step % len(plan)]
                step += 1
                begun = time.perf_counter()
                try:
                    async with session.request(method, f"http://127.0.0.1:{port + number % processes}{path}", json=body, headers=headers) as answer:
                        await answer.read()
                        good = answer.status < 400
                except (aiohttp.ClientError, asyncio.TimeoutError, OSError):
                    good = False
                found.append((name, time.perf_counter() - begun, good, time.time()))
    await asyncio.gather(*(person(i) for i in numbers))
    return found


def client(task):
    return asyncio.run(users(*task))


def level(pool, title, plan, count, server, rows):
    for repeat in range(1, REPEATS + 1):
        begun = time.time() + 0.3
        shares = np.array_split(range(count), min(CLIENTS, count))
        results = [r for part in pool.map(client, [([int(n) for n in share], plan, begun + SECONDS, server.port, server.processes) for share in shares]) for r in part]
        times = np.array([r[1] for r in results]) * 1000
        rows.append({"дослід": title, "користувачів": count, "повтор": repeat, "запитів": len(results), "запитів за секунду": sum(r[2] for r in results) / (max(r[3] for r in results) - begun), "p50, мс": np.percentile(times, 50), "p95, мс": np.percentile(times, 95), "найдовший, мс": times.max(), "помилок": sum(not r[2] for r in results)})
    last = pd.DataFrame(rows[-REPEATS:]).median(numeric_only=True)
    print(f"{title:28} {count:4} корист.  {last['запитів за секунду']:8.0f}/с  p50 {last['p50, мс']:8.1f}  p95 {last['p95, мс']:8.1f}  помилок {last['помилок']:.0f}", flush=True)


class Server:
    def __init__(self, factory, target, processes, port):
        self.running = [mp.get_context("spawn").Process(target=serve, args=(factory, target, port + i)) for i in range(processes)]
        self.port, self.processes = port, processes

    def __enter__(self):
        for process in self.running:
            process.start()
        for port in range(self.port, self.port + self.processes):
            for _ in range(200):
                with socket.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", port)) == 0:
                        break
                time.sleep(0.1)
            else:
                raise RuntimeError("Сервер не запустився")
        time.sleep(1)
        return self

    def __exit__(self, *_):
        for process in self.running:
            process.terminate()
            process.join(10)


def environment(chain, folder, validators=100, rounds=5):
    content = MODEL.read_bytes()
    config = replace(chain.system(Model(content), validators), database=Path(folder) / "load.db")
    store = Store(config.database)
    store.put("model.json", content)
    oracle = Oracle(config, store, ORACLE_KEY)
    for _ in range(rounds):
        chain.epoch()
        oracle.tick()
    return config, store, oracle


def parts(chain, store, oracle):
    model = oracle.model(store.one("SELECT model_hash FROM rounds")["model_hash"])
    digest = store.one("SELECT input_hash FROM rounds ORDER BY round DESC")["input_hash"]
    content = store.get(digest)
    ids, _, values = decision(model, content)
    actions = {
        "Телеметрія та ознаки": lambda: oracle.feed.snapshot(7, ids),
        "Прогноз моделі": lambda: model.predict(values),
        "Пояснення Шеплі": lambda: model.explain(values),
        "Повторний розрахунок": lambda: decision(model, store.get(digest)),
        "Читання файлу з бази": lambda: store.get(digest),
        "Запис журналу в базу": lambda: store.save("bench", 1),
        "Читання контракту": lambda: oracle.view("ProposerSelector", "lastRound"),
        "Стани 100 валідаторів": lambda: [oracle.view("StakeManager", "validatorOf", i) for i in ids],
    }
    rows = []
    for name, action in actions.items():
        action()
        for repeat in range(1, 11):
            begun = time.perf_counter()
            action()
            rows.append({"компонент": name, "повтор": repeat, "мс": (time.perf_counter() - begun) * 1000})
    table = pd.DataFrame(rows)
    table.round(4).to_csv(OUT / "components.csv", index=False, lineterminator="\n")
    print(table.groupby("компонент", sort=False)["мс"].median().round(2).to_string(), flush=True)


def chain_writes(chain, rows):
    stakes = chain.stakes
    for count in (10, 50, 100):
        for repeat in range(1, REPEATS + 1):
            until = time.time() + SECONDS

            def person(_):
                local = Web3(Web3.HTTPProvider(URL))
                contract = local.eth.contract(address=stakes.address, abi=stakes.abi)
                out = []
                while time.time() < until:
                    begun = time.perf_counter()
                    tx = contract.functions.addStake(1).transact({"from": chain.accounts[1], "value": 10**9, "gas": 200_000})
                    local.eth.wait_for_transaction_receipt(tx, poll_latency=0.01)
                    out.append(time.perf_counter() - begun)
                return out
            begun = time.time()
            with ThreadPoolExecutor(count) as pool:
                times = np.array([t for part in pool.map(person, range(count)) for t in part]) * 1000
            rows.append({"дослід": "запис, локальний ланцюг", "користувачів": count, "повтор": repeat, "запитів": len(times), "запитів за секунду": len(times) / (time.time() - begun), "p50, мс": np.percentile(times, 50), "p95, мс": np.percentile(times, 95), "найдовший, мс": times.max(), "помилок": 0})
        last = pd.DataFrame(rows[-REPEATS:]).median(numeric_only=True)
        print(f"{'запис, локальний ланцюг':28} {count:4} корист.  {last['запитів за секунду']:8.0f}/с  p50 {last['p50, мс']:8.1f}  p95 {last['p95, мс']:8.1f}", flush=True)


def main():
    rows = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder, Chain() as chain, ProcessPoolExecutor(CLIENTS) as pool:
        list(pool.map(time.sleep, [2] * CLIENTS))
        config, store, oracle = environment(chain, folder)
        digest = store.one("SELECT input_hash FROM rounds WHERE round = 3")["input_hash"]
        get = lambda name, path: (name, "GET", path, None, None)
        screen = [get("список", "/api/rounds"), get("рішення", "/api/rounds/3"), get("файл", f"/api/files/{digest}"), get("стан", "/api/oracle")]
        audit = [get("перерахунок", "/api/rounds/3/recalculate")]
        target = Path(folder) / "config.pickle"
        target.write_bytes(pickle.dumps(config))
        for workers in (1, 4):
            with Server("api_app", target, workers, PORT + 10 * workers) as server:
                level(pool, "розігрів", screen, 10, server, [])
                for count in USERS:
                    level(pool, f"перегляд, процесів {workers}", screen, count, server, rows)
                for count in (10, 50, 100):
                    level(pool, f"перерахунок, процесів {workers}", audit, count, server, rows)
        with Server("central_app", Path(folder) / "central.db", 1, PORT) as server:
            asyncio.run(seed_central(server.port))
            view = [get("валідатори", "/validators"), get("раунд", "/rounds/1")]
            write = [("стейк", "POST", "/validators/1/stake", {"stake": 1}, {"token": "owner"})]
            for count in USERS:
                level(pool, "перегляд, без блокчейну", view, count, server, rows)
            for count in (10, 50, 100):
                level(pool, "запис, без блокчейну", write, count, server, rows)
        chain_writes(chain, rows)
        parts(chain, store, oracle)
    pd.DataFrame(rows).round(3).to_csv(OUT / "load.csv", index=False, lineterminator="\n")


async def seed_central(port, validators=100):
    async with aiohttp.ClientSession(f"http://127.0.0.1:{port}") as session:
        for i in range(validators):
            async with session.post("/validators", json={"signer": f"0x{i:040x}", "stake": 10**6}, headers={"token": "owner"}) as answer:
                answer.raise_for_status()
        async with session.post("/rounds", json={"ids": list(range(1, validators + 1)), "targets": [9000] * validators}, headers={"token": "oracle"}) as answer:
            answer.raise_for_status()


if __name__ == "__main__":
    main()
