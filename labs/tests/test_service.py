import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from requests.exceptions import ConnectionError as NoNetwork

from api.app import create
from oracle.model import Model, sha256
from oracle.service import Oracle, result_hash
from oracle.store import Store, cid_of
from oracle.telemetry import Feed

from .chain import ORACLE_KEY, Chain

ROOT = Path(__file__).resolve().parent.parent
CONTENT = (ROOT / "models" / "boosting-v1.json").read_bytes()
MODEL = Model(CONTENT)


class Flaky:
    def __init__(self, web3, broken):
        self.web3, self.broken = web3, broken

    def __getattr__(self, name):
        if self.broken["left"] > 0:
            self.broken["left"] -= 1
            raise NoNetwork("мережа недоступна")
        return getattr(self.web3, name)


class ServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.chain = cls.enterClassContext(Chain())

    def setUp(self):
        self.chain.reset()
        self.config = self.chain.system(MODEL)
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test.db"
        self.store = Store(self.path)
        self.addCleanup(self.store.db.close)
        self.store.put("model.json", CONTENT)
        self.waits = []
        self.oracle = self.start()

    def start(self, nodes=None):
        return Oracle(self.config, self.store, ORACLE_KEY, Feed(77, lambda: self.store.value("fault")), nodes, self.waits.append)

    def submitted(self):
        return self.chain.selector.functions.lastRound().call()

    def status(self):
        return [e["status"] for e in self.store.rows("SELECT status FROM events ORDER BY block")]

    def actions(self):
        return [r["action"] for r in self.store.rows("SELECT action FROM journal")]

    def round(self):
        self.chain.epoch()
        self.oracle.tick()

    def test_event_becomes_round_with_model_and_input_hash(self):
        self.round()
        record = self.chain.selector.functions.roundOf(1).call()
        file = self.store.one("SELECT * FROM rounds")["input_hash"]
        self.assertEqual("0x" + record[0].hex(), MODEL.hash)
        self.assertEqual("0x" + record[1].hex(), file)
        self.assertEqual(sha256(self.store.get(file)), file)
        self.assertEqual("0x" + record[2].hex(), json.loads(self.store.one("SELECT details FROM rounds")["details"])["result_hash"])
        self.assertEqual(self.status(), ["done"])

    def test_same_event_is_not_processed_twice(self):
        self.round()
        nonce = self.chain.web3.eth.get_transaction_count(self.oracle.account.address)
        self.store.save("cursor", 0)
        self.oracle.tick()
        self.start().tick()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(self.chain.web3.eth.get_transaction_count(self.oracle.account.address), nonce)

    def test_restart_before_sending_continues_same_transaction(self):
        self.chain.epoch()
        self.oracle.scan()
        self.assertTrue(self.oracle.handle(self.store.one("SELECT * FROM events")))
        planned = json.loads(self.store.one("SELECT hashes FROM rounds")["hashes"])
        self.assertEqual(self.submitted(), 0)
        self.oracle = self.start()
        self.oracle.tick()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(json.loads(self.store.one("SELECT hashes FROM rounds")["hashes"]), planned)

    def test_restart_after_sending_does_not_repeat(self):
        self.chain.epoch()
        self.oracle.scan()
        self.oracle.handle(self.store.one("SELECT * FROM events"))
        self.chain.web3.eth.send_raw_transaction(self.store.one("SELECT raw FROM rounds")["raw"])
        self.start().tick()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(self.status(), ["done"])
        self.assertNotIn("Транзакцію надіслано", self.actions())

    def test_short_outage_is_retried_with_growing_pause(self):
        self.chain.epoch()
        broken = {"left": 3}
        self.oracle = self.start([Flaky(self.chain.web3, broken)])
        self.oracle.tick()
        self.assertEqual(self.waits[:3], [1, 2, 4])
        self.assertEqual(self.submitted(), 1)

    def test_long_outage_loses_nothing(self):
        self.chain.epoch()
        broken = {"left": 6}
        self.oracle = self.start([Flaky(self.chain.web3, broken)])
        self.oracle.tick()
        self.assertEqual(self.submitted(), 0)
        self.assertFalse(self.store.value("heartbeat")["ok"])
        self.oracle.tick()
        self.assertEqual(self.submitted(), 1)

    def test_dead_node_is_left_for_spare_one(self):
        self.chain.epoch()
        self.oracle = self.start([Flaky(self.chain.web3, {"left": 10**6}), self.chain.web3])
        self.oracle.tick()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(self.waits, [1])

    def test_rejected_transaction_does_not_block_next_round(self):
        self.chain.epoch()
        self.oracle.scan()
        self.oracle.handle(self.store.one("SELECT * FROM events"))
        self.chain.send(self.chain.selector.functions.pause())
        self.oracle.tick()
        self.assertEqual(self.store.one("SELECT status FROM rounds")["status"], "failed")
        self.assertIn("Транзакцію відхилено", self.actions())
        self.chain.send(self.chain.selector.functions.unpause())
        self.round()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(self.status(), ["failed", "done"])

    def test_locked_database_does_not_stop_oracle(self):
        self.chain.epoch()
        self.store.db.execute("PRAGMA busy_timeout = 50")
        other = sqlite3.connect(self.path, isolation_level=None)
        self.addCleanup(other.close)
        other.execute("BEGIN IMMEDIATE")
        self.assertEqual(self.oracle.tick(), 0)
        other.execute("ROLLBACK")
        self.assertEqual(self.oracle.tick(), 1)

    def test_stuck_transaction_is_replaced_with_same_nonce(self):
        self.chain.epoch()
        self.chain.rpc("evm_setAutomine", False)
        self.addCleanup(self.chain.rpc, "evm_setAutomine", True)
        self.oracle.tick()
        self.store.run("UPDATE rounds SET sent_at = 1")
        self.oracle.tick()
        hashes = json.loads(self.store.one("SELECT hashes FROM rounds")["hashes"])
        self.assertEqual(len(hashes), 2)
        self.chain.rpc("evm_mine")
        self.oracle.tick()
        self.assertEqual(self.submitted(), 1)
        self.assertEqual(self.chain.web3.eth.get_transaction_count(self.oracle.account.address), 1)

    def test_early_epoch_is_skipped(self):
        self.round()
        self.chain.epoch(1)
        self.oracle.tick()
        self.assertEqual(self.status(), ["done", "skipped"])
        self.assertEqual(self.submitted(), 1)

    def test_paused_contract_delays_event(self):
        self.chain.send(self.chain.selector.functions.pause())
        self.round()
        self.oracle.tick()
        self.assertEqual(self.status(), ["new"])
        self.assertEqual(self.actions().count("Прийом рішень зупинено, подія чекає"), 1)
        self.chain.send(self.chain.selector.functions.unpause())
        self.oracle.tick()
        self.assertEqual(self.submitted(), 1)

    def test_replaced_oracle_stops_sending(self):
        self.chain.send(self.chain.selector.functions.replaceOracle(self.chain.accounts[5]))
        self.round()
        self.assertEqual(self.submitted(), 0)
        self.assertEqual(self.status(), ["new"])

    def test_changed_model_file_is_not_used(self):
        self.store.run("UPDATE files SET content = ? WHERE hash = ?", CONTENT.replace(b"boosting", b"b00sting", 1), MODEL.hash)
        self.round()
        self.assertEqual(self.submitted(), 0)

    def test_strange_input_is_rejected_without_transaction(self):
        self.store.save("fault", {"id": 2, "feature": "miss_50", "value": 7})
        self.round()
        self.assertEqual(self.status(), ["rejected"])
        self.assertEqual(self.submitted(), 0)
        self.store.save("fault", None)
        self.round()
        self.assertEqual(self.submitted(), 1)

    def test_withdrawn_validators_are_not_scored(self):
        self.chain.send(self.chain.stakes.functions.requestExit(2), 1)
        self.chain.wait(700)
        self.chain.send(self.chain.stakes.functions.withdraw(2), 1)
        self.round()
        data = json.loads(self.store.get(self.store.one("SELECT input_hash FROM rounds")["input_hash"]))
        self.assertEqual([v["id"] for v in data["validators"]], [1, 3])


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        chain = cls.enterClassContext(Chain())
        config = chain.system(MODEL)
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.addClassCleanup(folder.cleanup)
        cls.store = Store(Path(folder.name) / "api.db")
        cls.addClassCleanup(cls.store.db.close)
        cls.store.put("model.json", CONTENT)
        oracle = Oracle(config, cls.store, ORACLE_KEY)
        chain.epoch()
        oracle.tick()
        cls.chain = chain
        cls.case = chain.accuse(1)
        cls.api = TestClient(create(config, cls.store))

    def get(self, path, code=200):
        answer = self.api.get(path)
        self.assertEqual(answer.status_code, code, answer.text[:200])
        return answer

    def test_config_has_addresses_and_no_secrets(self):
        text = self.get("/api/config").text
        self.assertIn(self.chain.selector.address, text)
        self.assertNotIn(ORACLE_KEY[2:], text)

    def test_health_sees_live_oracle(self):
        self.assertEqual(self.get("/api/health").json(), {"api": True, "oracle": True})

    def test_oracle_state_has_queue_and_journal(self):
        body = self.get("/api/oracle").json()
        self.assertEqual(body["events"], {"done": 1})
        self.assertEqual(body["journal"][0]["action"], "Раунд записано")

    def test_rounds_list_has_transaction(self):
        [row] = self.get("/api/rounds").json()
        self.assertEqual(self.chain.web3.eth.get_transaction_receipt(row["tx"])["status"], 1)

    def test_decision_explains_every_validator(self):
        body = self.get("/api/rounds/1").json()
        self.assertEqual([v["id"] for v in body["validators"]], [1, 2, 3])
        for item in body["validators"]:
            self.assertEqual(item["target"], int((1 - item["probability"]) * 10000 + 0.5))
            self.assertEqual(len(item["factors"]), 5)
            self.assertTrue(item["interval"][0] <= item["failed"] / item["similar"] <= item["interval"][1])

    def test_unknown_round_and_bad_number(self):
        self.get("/api/rounds/99", 404)
        self.get("/api/rounds/abc", 422)

    def test_recalculation_matches_contract(self):
        body = self.get("/api/rounds/1/recalculate").json()
        self.assertEqual(body["result"], "0x" + self.chain.selector.functions.roundOf(1).call()[2].hex())
        self.assertEqual(body["result"], result_hash(body["ids"], body["targets"]))

    def test_file_bytes_match_hash(self):
        digest = self.get("/api/rounds/1").json()["input"]
        self.assertEqual(sha256(self.get(f"/api/files/{digest}").content), digest)
        self.get("/api/files/0x00", 404)

    def test_changed_file_is_reported(self):
        digest = self.get("/api/rounds").json()[0]["input"]
        original = self.store.get(digest)
        self.store.run("UPDATE files SET content = ? WHERE hash = ?", original.replace(b"0.", b"1.", 1), digest)
        try:
            fresh = TestClient(create(self.chain_config(), self.store))
            self.assertEqual(fresh.get("/api/rounds/1").status_code, 409)
        finally:
            self.store.run("UPDATE files SET content = ? WHERE hash = ?", original, digest)

    def chain_config(self):
        from oracle.config import Config
        names = {"ProposerSelector": self.chain.selector, "StakeManager": self.chain.stakes, "SlashingCourt": self.chain.court}
        return Config("localhost", (), "http://127.0.0.1:1", {"chainId": 31337, "block": 1, "contracts": {k: {"address": v.address} for k, v in names.items()}}, {}, Path(), 1, 0, 77)

    def test_model_card(self):
        body = self.get(f"/api/models/{MODEL.hash}").json()
        self.assertEqual(body["version"], 1)
        self.assertEqual(body["features"], MODEL.features)

    def test_appeal_is_stored_by_hash(self):
        answer = self.api.post("/api/files", json=self.chain.appeal(self.case, 2, "Запасний вузол мав той самий ключ"))
        self.assertEqual(answer.status_code, 201)
        digest = answer.json()["hash"]
        self.assertEqual(sha256(self.get(f"/api/files/{digest}").content), digest)
        self.assertTrue(cid_of(digest).startswith("bafkrei"))

    def test_wrong_appeal_is_refused(self):
        code = lambda body: self.api.post("/api/files", json=body).status_code
        good = self.chain.appeal(self.case, 2, "достатньо довгий текст")
        self.assertEqual(code({**good, "text": "ні"}), 422)
        self.assertEqual(code({**good, "caseId": 0}), 422)
        self.assertEqual(code({**good, "text": "я" * 30000}), 413)
        self.assertEqual(code({k: v for k, v in good.items() if k != "signature"}), 422)
        self.assertEqual(code({**good, "text": "інший текст із тим самим підписом"}), 403)
        self.assertEqual(code(self.chain.appeal(self.case, 2, "чужа адреса пише пояснення", sender=4)), 403)
        self.assertEqual(code(self.chain.appeal(self.case + 5, 2, "справи з таким номером немає")), 409)
        self.assertEqual(code(self.chain.appeal(self.case, 1, "валідатор не з цієї справи")), 409)

    def test_owner_cannot_flood_storage(self):
        codes = [self.api.post("/api/files", json=self.chain.appeal(self.case, 2, f"пояснення номер {i}")).status_code for i in range(8)]
        self.assertEqual(codes[-1], 429)
        self.assertLessEqual(codes.count(201), 5)

    def test_openapi_and_pages(self):
        paths = self.get("/openapi.json").json()["paths"]
        self.assertGreaterEqual(len(paths), 10)
        self.assertIn("Репутація валідаторів", self.get("/").text)
        self.assertIn("connect-src", self.get("/app.js").headers["content-security-policy"])
        self.get("/.env", 404)
        self.get("/..%2Fpackage.json", 404)


if __name__ == "__main__":
    unittest.main()
