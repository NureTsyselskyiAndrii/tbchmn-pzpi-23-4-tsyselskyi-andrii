import argparse
import csv
import json
import os
import random
import statistics
import tempfile
import threading
import time
from dataclasses import replace
from datetime import datetime
from pathlib import Path

from web3 import Web3

from oracle import config as settings
from oracle.model import Model
from oracle.service import Oracle
from oracle.store import Store

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
MODEL = ROOT / "models" / "boosting-v1.json"
SELECTIONS = 2
STEPS = {"Нові події": "seen", "Рішення підготовлено": "prepared", "Транзакцію надіслано": "sent", "Раунд записано": "confirmed"}


def patient(action, seconds=180, pause=0.5):
    limit = time.time() + seconds
    while True:
        try:
            value = action()
            if value is not None and value is not False:
                return value
        except Exception as error:
            if time.time() > limit:
                raise
            print(f"повтор: {type(error).__name__}", flush=True)
        if time.time() > limit:
            raise TimeoutError
        time.sleep(pause)


class Sender:
    def __init__(self, config, key):
        self.web3 = Web3(Web3.HTTPProvider(config.rpc_urls[0], request_kwargs={"timeout": 15}))
        self.account = self.web3.eth.account.from_key(key)
        self.config = config
        self.selector = self.web3.eth.contract(address=config.address("ProposerSelector"), abi=config.abis["ProposerSelector"])
        self.pause = 0.02 if config.network == "localhost" else 0.5

    def receipt(self, digest):
        try:
            return self.web3.eth.get_transaction_receipt(digest)
        except Exception as error:
            if type(error).__name__ == "TransactionNotFound":
                return None
            raise

    def send(self, call) -> dict:
        sender = self.account.address
        begun = time.time()
        tip = self.web3.eth.max_priority_fee
        fee = 2 * self.web3.eth.get_block("latest")["baseFeePerGas"] + tip
        tx = call.build_transaction({"from": sender, "nonce": self.web3.eth.get_transaction_count(sender, "pending"), "maxFeePerGas": fee, "maxPriorityFeePerGas": tip, "chainId": self.config.deployment["chainId"], "gas": call.estimate_gas({"from": sender}) * 13 // 10})
        signed = self.account.sign_transaction(tx)
        ready = time.time()
        digest = self.web3.eth.send_raw_transaction(signed.raw_transaction)
        found = patient(lambda: self.receipt(digest), pause=self.pause)
        done = time.time()
        if found["status"] != 1:
            raise RuntimeError("Транзакцію відхилено")
        return {"begun": begun, "ready": ready, "done": done, "hash": Web3.to_hex(digest), "gas": found["gasUsed"], "block": found["blockNumber"]}


def moments(store, number) -> dict | None:
    out = {}
    for row in store.rows("SELECT at, action, detail FROM journal ORDER BY id DESC LIMIT 40"):
        name = STEPS.get(row["action"])
        mine = json.loads(row["detail"]).get("round") == number
        if name and name not in out and (mine or name == "seen" and "prepared" in out):
            out[name] = datetime.fromisoformat(row["at"]).timestamp()
    return out if len(out) == len(STEPS) else None


def run(config, key, rounds, next_epoch, out, store):
    oracle = Oracle(config, store, key)
    stop = threading.Event()

    def work():
        while not stop.is_set():
            oracle.tick()
            stop.wait(config.poll)

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    sender = Sender(config, key)
    fields = ["network", "round", "operation", "started", "seconds", "gas", "hash", "wait_block", "find_event", "compute", "send", "confirm", "total"]
    fresh = not out.exists()
    with out.open("a", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fields, lineterminator="\n")
        if fresh:
            writer.writeheader()
        for _ in range(rounds):
            number = patient(lambda: sender.selector.functions.lastRound().call() + 1)
            next_epoch(sender, number)
            start = sender.send(sender.selector.functions.startEpoch())
            note = lambda name, r, **more: writer.writerow({"network": config.network, "round": number, "operation": name, "started": round(r["begun"], 3), "seconds": round(r["done"] - r["ready"], 3), "gas": r["gas"], "hash": r["hash"], **more})
            note("startEpoch", start)
            row = patient(lambda: store.one("SELECT * FROM rounds WHERE round = ? AND status = 'confirmed'", number), pause=0.05)
            m = patient(lambda: moments(store, number), pause=0.05)
            note("submitReputations", {"begun": m["sent"], "ready": m["sent"], "done": m["confirmed"], "gas": row["gas"], "hash": row["hashes"][2:68]},
                 wait_block=round(start["done"] - start["ready"], 3), find_event=round(m["seen"] - start["done"], 3), compute=round(m["prepared"] - m["seen"], 3), send=round(m["sent"] - m["prepared"], 3), confirm=round(m["confirmed"] - m["sent"], 3), total=round(m["confirmed"] - start["ready"], 3))
            seed = patient(lambda: sender.selector.functions.seedBlock().call())
            if config.network == "localhost":
                sender.web3.provider.make_request("evm_mine", [])
            patient(lambda: sender.web3.eth.block_number > seed or None)
            for slot in range(SELECTIONS):
                note("selectProposer", sender.send(sender.selector.functions.selectProposer(slot)))
            file.flush()
            print(f"раунд {number}: {m['confirmed'] - start['ready']:.1f} с", flush=True)
    stop.set()
    thread.join(30)


def real_epoch(sender, number):
    f = sender.selector.functions

    def ready():
        need = f.roundOf(number - 1).call()[3] + f.ROUND_EPOCHS().call()
        now = f.currentEpoch().call()
        return now >= need and now > f.startedEpoch().call()
    patient(ready, 900, 2)
    if sender.web3.eth.get_balance(sender.account.address) < 2 * 10**14:
        raise SystemExit("Закінчується тестовий ефір")


def local(rounds, out):
    from tests.chain import ORACLE_KEY, Chain
    with Chain() as chain:
        model = Model(MODEL.read_bytes())
        config = replace(chain.system(model, 3), poll=3.0)
        random.seed(35)
        store = Store(Path(tempfile.mkdtemp()) / "latency.db")
        store.put("model.json", MODEL.read_bytes())

        def jump(sender, number):
            time.sleep(random.uniform(0, config.poll))
            chain.wait(12 * 5)
        run(config, ORACLE_KEY, rounds, jump, out, store)


def main():
    parser = argparse.ArgumentParser(prog="experiments.latency")
    parser.add_argument("network", choices=("localhost", "sepolia"))
    parser.add_argument("--rounds", type=int, default=20)
    args = parser.parse_args()
    out = OUT / f"latency-{args.network}.csv"
    if args.network == "localhost":
        out.unlink(missing_ok=True)
        local(args.rounds, out)
    else:
        config = settings.load()
        run(config, os.environ["ORACLE_PRIVATE_KEY"], args.rounds, real_epoch, out, Store(config.database))
    rows = [r for r in csv.DictReader(out.open(encoding="utf-8")) if r["total"]]
    print("медіана повного циклу, с:", statistics.median(float(r["total"]) for r in rows))


if __name__ == "__main__":
    main()
