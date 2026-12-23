import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd
from fastapi.testclient import TestClient
from web3 import Web3

from oracle.service import Oracle
from tests.chain import ORACLE_KEY, PORT, URL, Chain

from .attacks import CONTENT, Stand

OUT = Path(__file__).resolve().parent / "results"
REPEATS = 5
rows = []


def note(name, repeat, began, stand, before, expected, reaction):
    chain = stand.chain
    last = chain.selector.functions.lastRound().call()
    saved = stand.store.rows("SELECT round, status FROM rounds WHERE status = 'confirmed'")
    rows.append({"відмова": name, "повтор": repeat, "відновлення, с": round(time.time() - began, 3), "очікувано раундів": expected, "записано раундів": last - before, "у базі": len(saved), "реакція": reaction})
    print(f"{name} | {repeat} | {rows[-1]['відновлення, с']} с | {last - before} із {expected} | {reaction}", flush=True)


def node(url):
    return Web3(Web3.HTTPProvider(url, request_kwargs={"timeout": 1}, exception_retry_configuration=None))


def last(stand):
    return stand.chain.selector.functions.lastRound().call()


def journal(stand, level="warn"):
    row = stand.store.one("SELECT action FROM journal WHERE level IN ('warn', 'error', 'alert') ORDER BY id DESC LIMIT 1")
    return row["action"] if row else "–"


def until(stand, goal, seconds=20):
    limit = time.time() + seconds
    while last(stand) < goal and time.time() < limit:
        try:
            stand.oracle.tick()
        except Exception as error:
            return f"; процес завершився: {type(error).__name__}"
    return ""


def stopped_oracle(stand, repeat):
    before = last(stand)
    stand.chain.epoch()
    health = stand.api.get("/api/health").json()
    began = time.time()
    stand.oracle = Oracle(stand.config, stand.store, ORACLE_KEY)
    until(stand, before + 1)
    stand.oracle.tick()
    note("Оракул зупинено", repeat, began, stand, before, 1, f"API працює: {health['api']}, подія чекала в контракті")


def dead_network(stand, repeat):
    before = last(stand)
    stand.chain.epoch()
    dead = node("http://127.0.0.1:9")
    broken = Oracle(stand.config, stand.store, ORACLE_KEY, stand.oracle.feed, [dead], lambda s: None)
    broken.tick()
    beat = stand.store.value("heartbeat")
    began = time.time()
    until(stand, before + 1)
    note("Вузол RPC недоступний", repeat, began, stand, before, 1, f"{journal(stand)}; стан оракула ok={beat['ok']}")


def spare_node(stand, repeat):
    before = last(stand)
    stand.chain.epoch()
    began = time.time()
    pauses = []
    Oracle(stand.config, stand.store, ORACLE_KEY, stand.oracle.feed, [node("http://127.0.0.1:9"), node(URL)], pauses.append).tick()
    began -= sum(pauses)
    note("Основний вузол недоступний, є запасний", repeat, began, stand, before, 1, f"{journal(stand)}, пауз на повтори {len(pauses)}")


def locked_base(stand, repeat, seconds=2):
    before = last(stand)
    stand.chain.epoch()
    ready = threading.Event()

    def hold():
        other = sqlite3.connect(stand.config.database, isolation_level=None)
        other.execute("BEGIN IMMEDIATE")
        ready.set()
        time.sleep(seconds)
        other.execute("ROLLBACK")
        other.close()
    thread = threading.Thread(target=hold)
    thread.start()
    ready.wait()
    began = time.time()
    try:
        stand.oracle.tick()
        reaction = "запис чекав звільнення бази" if last(stand) > before else "крок пропущено, повтор на наступному"
    except sqlite3.OperationalError as error:
        reaction = f"процес завершився: {error}"
    thread.join()
    until(stand, before + 1)
    note(f"Базу заблоковано на {seconds} с", repeat, began, stand, before, 1, reaction)


def lost_base(stand, repeat):
    before = last(stand)
    stand.chain.epoch()
    stand.store.db.executescript("DELETE FROM files; DELETE FROM events; DELETE FROM rounds; DELETE FROM state;")
    stand.oracle = Oracle(stand.config, stand.store, ORACLE_KEY)
    began = time.time()
    stand.oracle.tick()
    reaction = journal(stand)
    stand.store.put("model.json", CONTENT)
    until(stand, before + 1)
    lost = sum(stand.api.get(f"/api/files/{Web3.to_hex(stand.chain.selector.functions.roundOf(n).call()[1])}").status_code == 404 for n in range(1, before + 1))
    note("Базу втрачено", repeat, began, stand, before, 1, f"{reaction}; файлів старих раундів втрачено {lost} із {before}")


def rejected(stand, repeat):
    chain, before, trials = stand.chain, last(stand), []
    honest = stand.oracle.broadcast

    def late(node, raw):
        chain.send(chain.selector.functions.pause())
        trials.append(raw)
        honest(node, raw)
    stand.oracle.broadcast = late
    reaction = "подію пропущено"
    for _ in range(3):
        if trials:
            break
        chain.epoch()
        try:
            stand.oracle.tick()
            reaction = journal(stand)
        except Exception as error:
            reaction = f"процес завершився: {type(error).__name__}"
    stand.oracle.broadcast = honest
    began = time.time()
    if trials:
        chain.send(chain.selector.functions.unpause())
    chain.epoch()
    reaction += until(stand, before + 1, 10)
    failed = stand.store.one("SELECT count(*) AS n FROM events WHERE status = 'failed'")["n"]
    note("Транзакцію відхилено контрактом", repeat, began, stand, before, 1, f"{reaction}; відхилених подій у журналі {failed}")


ACTIONS = {action.__name__: action for action in (stopped_oracle, dead_network, spare_node, locked_base, lost_base, rejected)}


def run(name):
    with Chain() as network:
        stand = Stand(network, 5)
        stand.round()
        for repeat in range(1, REPEATS + 1):
            ACTIONS[name](stand, repeat)
        if name == "locked_base":
            locked_base(stand, 1, 12)


def child(task):
    number, name, folder = task
    path = Path(folder) / f"{number}.csv"
    environment = {**os.environ, "CHAIN_PORT": str(PORT + 1 + number)}
    done = subprocess.run([sys.executable, "-m", "experiments.failures", name, str(path)], env=environment, capture_output=True, text=True, encoding="utf-8")
    if done.returncode:
        raise SystemExit(f"{name}: {done.stderr[-1500:]}")
    return pd.read_csv(path)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        run(sys.argv[1])
        pd.DataFrame(rows).to_csv(sys.argv[2], index=False)
    else:
        with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(len(ACTIONS)) as pool:
            table = pd.concat(pool.map(child, [(i, name, folder) for i, name in enumerate(ACTIONS)]))
        table.to_csv(OUT / (sys.argv[1] if len(sys.argv) > 1 else "failures.csv"), index=False, lineterminator="\n")
        print(table.to_string(index=False))
