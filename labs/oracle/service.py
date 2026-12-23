import json
import os
import signal
import sqlite3
import sys
import threading
import time

from eth_abi import encode
from eth_account.typed_transactions import TypedTransaction
from hexbytes import HexBytes
from web3 import Web3
from web3.exceptions import ContractCustomError, TransactionNotFound, Web3RPCError

from . import config as settings
from .drift import measure
from .model import Model, sha256
from .store import Store
from .telemetry import Feed

CHUNK = 5000
STUCK = 90
LIVE = (1, 2, 3)
REFUSED = "Контракт відхилив раунд"


class Refused(Exception):
    pass


def error_names(abis: dict) -> dict:
    found = {}
    for abi in abis.values():
        for item in abi:
            if item["type"] == "error":
                found[Web3.keccak(text=f"{item['name']}({','.join(i['type'] for i in item['inputs'])})")[:4].hex()] = item["name"]
    return found


def result_hash(ids: list[int], targets: list[int]) -> str:
    return Web3.to_hex(Web3.keccak(encode(["uint32[]", "uint16[]"], [ids, targets])))


class Oracle:
    def __init__(self, config, store: Store, key: str, feed: Feed | None = None, providers=None, wait=time.sleep):
        self.config, self.store, self.wait = config, store, wait
        self.nodes = providers or [Web3(Web3.HTTPProvider(url, request_kwargs={"timeout": 15})) for url in config.rpc_urls]
        self.current = 0
        self.account = Web3().eth.account.from_key(key)
        self.feed = feed or Feed(config.telemetry_seed, lambda: store.value("fault"))
        self.errors = error_names(config.abis)
        self.models: dict[str, Model] = {}

    def ask(self, what: str, action, attempts: int = 6):
        for attempt in range(attempts):
            node = self.nodes[self.current]
            try:
                return action(node)
            except (ContractCustomError, TransactionNotFound, Refused):
                raise
            except Exception as error:
                last = attempt == attempts - 1
                self.current = (self.current + 1) % len(self.nodes)
                pause = min(30, 2 ** attempt)
                self.store.log("Збій зв'язку", "error" if last else "warn", what=what, attempt=attempt + 1, error=type(error).__name__, retry_in=None if last else pause)
                if last:
                    raise ConnectionError(what) from error
                self.wait(pause)

    def contract(self, node, name: str):
        return node.eth.contract(address=self.config.address(name), abi=self.config.abis[name])

    def view(self, name: str, method: str, *args):
        return self.ask(method, lambda node: getattr(self.contract(node, name).functions, method)(*args).call())

    def scan(self) -> int:
        head = self.ask("номер блоку", lambda node: node.eth.block_number) - self.config.confirmations
        cursor = self.store.value("cursor", self.config.deployment["block"] - 1)
        added = 0
        while cursor < head:
            last = min(head, cursor + CHUNK)
            logs = self.ask("події", lambda node: self.contract(node, "ProposerSelector").events.EpochStarted().get_logs(from_block=cursor + 1, to_block=last))
            events = [(f"{Web3.to_hex(e['transactionHash'])}:{e['logIndex']}", e["event"], e["blockNumber"], e["logIndex"], e["args"]["epoch"]) for e in logs]
            added += self.store.remember(events, last)
            cursor = last
        if added:
            self.store.log("Нові події", count=added)
        return added

    def close(self, event: str, status: str, note: str) -> None:
        self.store.run("UPDATE events SET status = ?, note = ? WHERE id = ?", status, note, event)

    def warn(self, key: str, action: str, **detail) -> None:
        if self.store.value("warning") != [key, detail]:
            self.store.save("warning", [key, detail])
            self.store.log(action, "warn", **detail)

    def model(self, digest: str) -> Model | None:
        if digest not in self.models:
            content = self.store.get(digest)
            if content is None or sha256(content) != digest:
                return None
            try:
                self.models[digest] = Model(content)
            except (KeyError, ValueError):
                return None
        return self.models[digest]

    def process(self) -> int:
        done = self.finish()
        if self.store.one("SELECT 1 FROM rounds WHERE status = 'prepared'"):
            return done
        for event in self.store.rows("SELECT * FROM events WHERE status = 'new' ORDER BY block, position"):
            if not self.handle(event):
                break
            done += self.finish()
            if self.store.one("SELECT 1 FROM rounds WHERE status = 'prepared'"):
                break
        return done

    def handle(self, event: dict) -> bool:
        last = self.view("ProposerSelector", "lastRound")
        allowed = self.view("ProposerSelector", "roundOf", last)[3] + self.view("ProposerSelector", "ROUND_EPOCHS")
        if event["epoch"] < allowed:
            self.close(event["id"], "skipped", f"наступний раунд можливий з епохи {allowed}")
            self.store.log("Подію пропущено", epoch=event["epoch"], allowed_from=allowed)
            return True
        if self.view("ProposerSelector", "paused"):
            self.warn("paused", "Прийом рішень зупинено, подія чекає", epoch=event["epoch"])
            return False
        if self.view("ProposerSelector", "oracle") != self.account.address:
            self.warn("role", "Ця адреса не є оракулом, подія чекає", address=self.account.address)
            return False
        digest = Web3.to_hex(self.view("ProposerSelector", "activeModel"))
        model = self.model(digest)
        if model is None:
            self.warn("model", "Файл чинної моделі відсутній або змінений, подія чекає", model=digest)
            return False
        return self.decide(event, last + 1, model)

    def decide(self, event: dict, number: int, model: Model) -> bool:
        count = self.view("StakeManager", "validatorCount")
        ids = [i for i in range(1, count + 1) if self.view("StakeManager", "validatorOf", i)[2] in LIVE]
        if not ids:
            self.close(event["id"], "skipped", "немає валідаторів")
            return True
        source_epoch, table, window = self.feed.snapshot(number, ids)
        values = table[model.features].to_numpy()
        problems = model.reject(values)
        if problems:
            self.close(event["id"], "rejected", "; ".join(problems))
            self.store.log("Вхідні дані відхилено", "alert", round=number, problems=problems)
            return True
        content = json.dumps({
            "round": number, "epoch": event["epoch"], "modelHash": model.hash, "source": {"network": self.feed.seed, "epoch": source_epoch}, "features": model.features,
            "validators": [{"id": i, "values": [None if v != v else round(float(v), 5) for v in row]} for i, row in zip(ids, values)],
        }, ensure_ascii=False, indent=1).encode()
        digest = self.store.put(f"round-{number}-input.json", content)
        targets = decision(model, content)[1]
        shift = measure(window, model.spec["drift"])
        exceeded = {k: round(v, 3) for k, v in shift.items() if v > model.spec["drift_limits"][k]}
        details = {"result_hash": result_hash(ids, targets), "drift": {k: round(v, 4) for k, v in shift.items()}, "drifted": sorted(exceeded)}
        signed = self.sign([number, event["epoch"], model.hash, digest, ids, targets])
        self.store.prepare({"round": number, "epoch": event["epoch"], "event": event["id"], "model_hash": model.hash, "input_hash": digest, "nonce": signed["nonce"], "hashes": json.dumps([signed["hash"]]), "raw": signed["raw"], "sent_at": 0.0, "details": json.dumps(details)})
        self.store.log("Рішення підготовлено", round=number, epoch=event["epoch"], model=model.hash, input=digest, validators=len(ids), tx=signed["hash"])
        if exceeded:
            self.store.log("Виявлено дрейф даних", "alert", round=number, features=exceeded)
        return True

    def sign(self, args: list, nonce: int | None = None, floor: tuple[int, int] = (0, 0)) -> dict:
        def build(node):
            method = self.contract(node, "ProposerSelector").functions.submitReputations(*args)
            tip = max(node.eth.max_priority_fee, floor[1])
            fee = max(2 * node.eth.get_block("latest")["baseFeePerGas"] + tip, floor[0])
            count = node.eth.get_transaction_count(self.account.address, "pending") if nonce is None else nonce
            gas = method.estimate_gas({"from": self.account.address})
            return method.build_transaction({"from": self.account.address, "nonce": count, "gas": gas * 13 // 10, "maxFeePerGas": fee, "maxPriorityFeePerGas": tip, "chainId": self.config.deployment["chainId"]})
        try:
            tx = self.ask("підготовка транзакції", build)
        except ContractCustomError as error:
            raise Refused(self.errors.get(str(error.data or error.args[0])[2:10], str(error))) from error
        signed = self.account.sign_transaction(tx)
        return {"nonce": tx["nonce"], "hash": Web3.to_hex(signed.hash), "raw": Web3.to_hex(signed.raw_transaction)}

    def finish(self) -> int:
        row = self.store.one("SELECT * FROM rounds WHERE status = 'prepared'")
        if not row:
            return 0
        for digest in reversed(json.loads(row["hashes"])):
            receipt = self.receipt(digest)
            if receipt:
                return self.settle(row, digest, receipt)
        recorded = self.view("ProposerSelector", "roundOf", row["round"])
        if recorded[4]:
            return self.outside(row, recorded)
        age = time.time() - row["sent_at"]
        if row["sent_at"] and age < STUCK:
            return 0
        if row["sent_at"]:
            row = self.speed_up(row)
        try:
            self.ask("надсилання", lambda node: self.broadcast(node, row["raw"]))
        except ConnectionError:
            return 0
        except ContractCustomError as error:
            self.store.log("Вузол повідомив про відмову контракту", "warn", round=row["round"], error=self.errors.get(str(error.data or error.args[0])[2:10], str(error)))
        self.store.run("UPDATE rounds SET sent_at = ? WHERE round = ?", time.time(), row["round"])
        self.store.log("Транзакцію надіслано", round=row["round"], tx=json.loads(row["hashes"])[-1])
        return self.finish_now(row)

    def finish_now(self, row: dict) -> int:
        digest = json.loads(row["hashes"])[-1]
        for _ in range(3):
            receipt = self.receipt(digest)
            if receipt:
                return self.settle(row, digest, receipt)
            self.wait(1)
        return 0

    @staticmethod
    def broadcast(node, raw: str) -> None:
        try:
            node.eth.send_raw_transaction(raw)
        except (Web3RPCError, ValueError) as error:
            text = str(error).lower()
            if not any(known in text for known in ("already known", "nonce too low", "already imported", "known transaction")):
                raise

    def receipt(self, digest: str):
        try:
            return self.ask("квитанція", lambda node: node.eth.get_transaction_receipt(digest))
        except TransactionNotFound:
            return None

    def settle(self, row: dict, digest: str, receipt) -> int:
        good = receipt["status"] == 1
        self.store.run("UPDATE rounds SET status = ?, gas = ?, hashes = ? WHERE round = ?", "confirmed" if good else "failed", receipt["gasUsed"], json.dumps([h for h in json.loads(row["hashes"]) if h != digest] + [digest]), row["round"])
        self.close(row["event"], "done" if good else "failed", f"раунд {row['round']}")
        self.store.log("Раунд записано" if good else "Транзакцію відхилено", "info" if good else "alert", round=row["round"], tx=digest, gas=receipt["gasUsed"], block=receipt["blockNumber"])
        return int(good)

    def outside(self, row: dict, recorded) -> int:
        same = Web3.to_hex(recorded[1]) == row["input_hash"]
        self.store.run("UPDATE rounds SET status = ? WHERE round = ?", "confirmed" if same else "failed", row["round"])
        self.close(row["event"], "done" if same else "failed", "раунд уже є в контракті")
        self.store.log("Раунд уже є в контракті", "info" if same else "alert", round=row["round"], same_input=same)
        return 0

    def speed_up(self, row: dict) -> dict:
        content = json.loads(self.store.get(row["input_hash"]))
        model = self.model(row["model_hash"])
        ids, targets, _ = decision(model, self.store.get(row["input_hash"]))
        old = TypedTransaction.from_bytes(HexBytes(row["raw"])).as_dict()
        floor = (old["maxFeePerGas"] * 5 // 4 + 1, old["maxPriorityFeePerGas"] * 5 // 4 + 1)
        signed = self.sign([row["round"], content["epoch"], row["model_hash"], row["input_hash"], ids, targets], row["nonce"], floor)
        hashes = json.dumps(json.loads(row["hashes"]) + [signed["hash"]])
        self.store.run("UPDATE rounds SET hashes = ?, raw = ? WHERE round = ?", hashes, signed["raw"], row["round"])
        self.store.log("Комісію підвищено", "warn", round=row["round"], tx=signed["hash"])
        return {**row, "hashes": hashes, "raw": signed["raw"]}

    def tick(self) -> int:
        try:
            self.scan()
            done = self.process()
            self.store.save("heartbeat", {"at": time.time(), "address": self.account.address, "ok": True})
            return done
        except ConnectionError as error:
            self.store.save("heartbeat", {"at": time.time(), "address": self.account.address, "ok": False, "error": str(error)})
        except Refused as error:
            self.warn("refused", REFUSED, error=str(error))
        except sqlite3.OperationalError as error:
            print(f"База недоступна, повтор на наступному кроці: {error}", file=sys.stderr, flush=True)
        return 0


def decision(model: Model, content: bytes) -> tuple[list[int], list[int], list]:
    data = json.loads(content)
    values = [[float("nan") if v is None else v for v in item["values"]] for item in data["validators"]]
    return [item["id"] for item in data["validators"]], model.targets(values), values


def main() -> None:
    config = settings.load()
    key = os.environ.get("ORACLE_PRIVATE_KEY")
    if not key:
        raise SystemExit("Задайте ORACLE_PRIVATE_KEY")
    store = Store(config.database)
    oracle = Oracle(config, store, key)
    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    store.log("Оракул запущено", network=config.network, address=oracle.account.address)
    while not stop.is_set():
        oracle.tick()
        stop.wait(config.poll)
    store.log("Оракул зупинено")
