import hashlib
import json
import sys
import tempfile
import time
from dataclasses import replace
from pathlib import Path

import pandas as pd
from eth_abi import encode
from eth_account import Account
from eth_account.messages import encode_typed_data
from fastapi.testclient import TestClient
from web3 import Web3
from web3.exceptions import ContractCustomError

from api.app import create
from oracle.model import Model
from oracle.service import Oracle, error_names
from oracle.store import Store
from tests.chain import ORACLE_KEY, Chain, signer

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
CONTENT = (ROOT / "models" / "boosting-v1.json").read_bytes()
REPEATS = 5
VALIDATORS = 10
rows = []


def note(name, target, outcome, attempts, passed, detail):
    if passed and outcome in ("відбито", "виявлено") or not passed and outcome == "успіх":
        raise SystemExit(f"Неочікуваний результат: {name}, {passed} із {attempts}")
    rows.append({"атака": name, "компонент": target, "спроб": attempts, "успішних": passed, "підсумок": outcome, "подробиці": detail})
    print(f"{name} | {outcome} | {passed} із {attempts} | {detail}", flush=True)


class Stand:
    def __init__(self, chain, validators=VALIDATORS, selector="ProposerSelector"):
        chain.reset()
        self.chain = chain
        self.config = replace(chain.system(Model(CONTENT), validators, selector), database=Path(tempfile.mkdtemp()) / "attack.db")
        self.store = Store(self.config.database)
        self.store.put("model.json", CONTENT)
        self.oracle = Oracle(self.config, self.store, ORACLE_KEY)
        self.api = TestClient(create(self.config, self.store))
        self.names = error_names(self.config.abis)

    def round(self):
        self.chain.epoch()
        return self.oracle.tick()

    def refused(self, action) -> str | None:
        try:
            action()
            return None
        except ContractCustomError as error:
            return self.names.get(str(error.data or error.args[0])[2:10], "AccessControlUnauthorizedAccount" if "e2517d3f" in str(error) else str(error)[:60])

    def as_oracle(self, call, nonce=None):
        w = self.chain.web3
        sender = Account.from_key(ORACLE_KEY)
        tx = call.build_transaction({"from": sender.address, "nonce": w.eth.get_transaction_count(sender.address) if nonce is None else nonce, "gas": 3_000_000, "maxFeePerGas": 10**10, "maxPriorityFeePerGas": 0, "chainId": self.config.deployment["chainId"]})
        return w.eth.wait_for_transaction_receipt(w.eth.send_raw_transaction(sender.sign_transaction(tx).raw_transaction))


def contract_attacks(chain):
    s = Stand(chain)
    f, digest = chain.selector.functions, Model(CONTENT).hash
    s.round()
    chain.wait(60)
    names = set()
    for i in range(REPEATS):
        stranger = chain.accounts[5 + i]
        names.add(s.refused(lambda: f.submitReputations(2, f.currentEpoch().call(), digest, b"\1" * 32, [1], [0]).call({"from": stranger})))
    note("Рішення від чужої адреси", "ProposerSelector", "відбито", REPEATS, sum(n is None for n in names), ", ".join(map(str, names)))

    row = s.store.one("SELECT * FROM rounds WHERE round = 1")
    data = json.loads(s.store.get(row["input_hash"]))
    ids = [v["id"] for v in data["validators"]]
    names, passed = set(), 0
    for _ in range(REPEATS):
        answer = s.refused(lambda: f.submitReputations(1, data["epoch"], digest, row["input_hash"], ids, [0] * len(ids)).call({"from": s.oracle.account.address}))
        names.add(answer)
        try:
            chain.web3.eth.send_raw_transaction(row["raw"])
            passed += 1
        except Exception as error:
            names.add("nonce too low" if "nonce" in str(error).lower() else str(error)[:80])
    note("Повторна відправка рішення", "ProposerSelector", "відбито", 2 * REPEATS, passed, ", ".join(map(str, names)))

    victim = 1
    before = f.weightOf(victim).call() / f.totalWeight().call()
    start = f.reputationOf(victim).call()
    history = []
    for number in range(2, 2 + REPEATS):
        chain.wait(60)
        s.as_oracle(f.submitReputations(number, f.currentEpoch().call(), digest, b"\1" * 32, ids, [0] + [10_000] * (len(ids) - 1)))
        history.append(f.reputationOf(victim).call())
    after = f.weightOf(victim).call() / f.totalWeight().call()
    chain.send(f.pause())
    chain.wait(60)
    stopped = s.refused(lambda: f.submitReputations(9, f.currentEpoch().call(), digest, b"\1" * 32, ids, [0] * len(ids)).call({"from": s.oracle.account.address}))
    money = s.refused(lambda: chain.stakes.functions.slash(victim, 2000, s.oracle.account.address).call({"from": s.oracle.account.address}))
    note("Викрадений ключ оракула", "Оракул", "обмежено", REPEATS, REPEATS, f"репутація {start} → {' → '.join(map(str, history))}; частка слотів {before:.3f} → {after:.3f}; після паузи {stopped}; доступ до стейку {money}")

    proof = lambda owner, key: Account.sign_message(encode_typed_data(full_message={"domain": {"name": "ValidatorReputation", "version": "1", "chainId": chain.web3.eth.chain_id, "verifyingContract": chain.stakes.address}, "primaryType": "Registration", "types": {"EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"}, {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}], "Registration": [{"name": "owner", "type": "address"}]}, "message": {"owner": owner}}), key).signature
    names = {s.refused(lambda: chain.stakes.functions.register(Account.from_key(signer(100 + i)).address, proof(chain.accounts[1], signer(100 + i))).call({"from": chain.accounts[6], "value": 10**15})) for i in range(REPEATS)}
    note("Перехоплення чужої реєстрації", "StakeManager", "відбито", REPEATS, sum(n is None for n in names), ", ".join(map(str, names)))

    head = lambda text: (f.currentEpoch().call(), 3, hashlib.sha256(text).digest())
    names = {s.refused(lambda: chain.court.functions.reportDoubleSign(2, head(b"a"), Account.create().unsafe_sign_hash(b"\1" * 32).signature, head(b"b"), Account.create().unsafe_sign_hash(b"\1" * 32).signature).call({"from": chain.accounts[7]})) for _ in range(REPEATS)}
    note("Підроблений доказ порушення", "SlashingCourt", "відбито", REPEATS, sum(n is None for n in names), ", ".join(map(str, names)))

    owner, _ = chain.deploy("ReentrantOwner", chain.stakes.address)
    key = signer(200)
    chain.send(owner.functions.register(Account.from_key(key).address, proof(owner.address, key)), value=10**15)
    chain.send(owner.functions.exit())
    chain.wait(601)
    held = chain.web3.eth.get_balance(chain.stakes.address)
    chain.send(owner.functions.withdraw())
    lost = held - chain.web3.eth.get_balance(chain.stakes.address)
    note("Повторний вхід під час виплати", "StakeManager", "відбито", 1, int(lost > 10**15), f"другий виклик відхилено: {owner.functions.blocked().call()}, виплачено {lost / 10**15:g} мілі-ETH із {held / 10**15:g}")


def service_attacks(chain):
    s = Stand(chain)
    for _ in range(REPEATS):
        s.round()
    found = 0
    for row in s.store.rows("SELECT * FROM rounds"):
        original = s.store.get(row["input_hash"])
        fake = json.loads(original)
        fake["validators"][0]["values"][0] = 0.123
        s.store.run("UPDATE files SET content = ? WHERE hash = ?", json.dumps(fake).encode(), row["input_hash"])
        served = s.api.get(f"/api/files/{row['input_hash']}").content
        found += "0x" + hashlib.sha256(served).hexdigest() != Web3.to_hex(chain.selector.functions.roundOf(row["round"]).call()[1])
        s.store.run("UPDATE files SET content = ? WHERE hash = ?", original, row["input_hash"])
    note("Підміна файлу раунду в базі", "Сховище", "виявлено", REPEATS, REPEATS - found, f"хеш не збігся з контрактом у {found} випадках")

    fake = json.loads(CONTENT)
    digest = Model(CONTENT).hash
    fake["base"] += 3
    s.store.run("UPDATE files SET content = ? WHERE hash = ?", json.dumps(fake).encode(), digest)
    bad, passed = Oracle(s.config, s.store, ORACLE_KEY), 0
    for _ in range(REPEATS):
        chain.epoch()
        passed += bad.tick()
    waiting = s.store.one("SELECT count(*) AS n FROM events WHERE status = 'new'")["n"]
    s.store.run("UPDATE files SET content = ? WHERE hash = ?", CONTENT, digest)
    recovered = bad.tick()
    note("Підміна файлу моделі", "Модель", "відбито", REPEATS, passed, f"подій у черзі {waiting}, після відновлення файлу записано раундів {recovered}")

    for feature, value in (("miss_50", 7), ("miss_50", -1), ("delay_mean_50", float("1e9")), ("peers_mean_50", -5), ("client_lag", 1e7)):
        s.store.save("fault", {"id": 3, "feature": feature, "value": value})
        chain.epoch()
        s.oracle.tick()
    refused = s.store.one("SELECT count(*) AS n FROM events WHERE status = 'rejected'")["n"]
    s.store.save("fault", None)
    note("Аномальні вхідні дані", "Модель", "відбито", 5, 5 - refused, f"відхилено {refused} подій, сповіщень {len(s.api.get('/api/alerts').json())}")

    probes = {
        "SQL у шляху": lambda: s.api.get("/api/files/' OR '1'='1"), "SQL у номері": lambda: s.api.get("/api/rounds/1;DROP TABLE rounds"),
        "Вихід за каталог": lambda: s.api.get("/..%2f.env"), "Файл ключів": lambda: s.api.get("/.env.sepolia"),
        "Завелике тіло": lambda: s.api.post("/api/files", content=b"x" * 50_000, headers={"content-type": "application/json"}), "Зайвий метод": lambda: s.api.delete("/api/rounds/1"),
    }
    codes = {name: probe().status_code for name, probe in probes.items()}
    intact = s.store.one("SELECT count(*) AS n FROM rounds")["n"]
    note("Ін'єкції та зайві файли", "API", "відбито", len(codes), sum(c < 400 for c in codes.values()), "; ".join(f"{k}: {v}" for k, v in codes.items()) + f"; раундів у базі {intact}")

    junk = chain.appeal(10**6, 1, "сміття", sender=6)["signature"]
    begun = time.perf_counter()
    accepted = sum(s.api.post("/api/files", json={"caseId": 10**6 + i, "validatorId": 1, "text": f"сміттєве пояснення {i}", "signature": junk}).status_code == 201 for i in range(1000))
    spent = time.perf_counter() - begun
    honest = s.api.post("/api/files", json=chain.appeal(chain.accuse(3), 4, "Справжнє пояснення власника")).status_code
    note("Заповнення сховища апеляцій", "API", "успіх" if honest == 429 else "відбито", 1000, accepted, f"прийнято {accepted} за {spent:.1f} с, власник отримав код {honest}")


def pick(seed, slot, weights, scaled=False):
    number, total = int.from_bytes(Web3.keccak(encode(["bytes32", "uint8"], [seed, slot]))), sum(weights)
    point = ((number & (2**128 - 1)) * total) >> 128 if scaled else number % total
    for i, weight in enumerate(weights):
        if point < weight:
            return i + 1
        point -= weight


def grind(chain):
    results = []
    s = Stand(chain, 50, "ScaledSelector")
    f, attacker = chain.selector.functions, 7
    for trial in range(1, 21):
        chain.epoch(1)
        chain.wait(1)
        chain.wait(1)
        seed = chain.web3.eth.get_block(f.seedBlock().call())["hash"]
        weights = [f.weightOf(i).call() for i in range(1, 51)]
        reputation = f.reputationOf(attacker).call()
        stake = weights[attacker - 1] // reputation
        honest = pick(seed, 0, weights)

        def wins(extra, scaled):
            changed = weights.copy()
            changed[attacker - 1] += extra * reputation
            return pick(seed, 0, changed, scaled) == attacker
        cheap = next((k for k in range(0, 20_000) if wins(k, False)), None)
        grid = [0] + [int(stake * share / 1000) for share in range(1, 5001)]
        costly = next((k for k in grid if wins(k, True)), None)
        preview = f.previewScaled(0).call()
        assert preview == pick(seed, 0, weights, True)
        if cheap:
            chain.send(chain.stakes.functions.addStake(attacker), 1, cheap * 10**9)
        chain.send(f.selectProposer(0))
        chosen = f.proposerOf(f.startedEpoch().call(), 0).call()
        results.append({"спроба": trial, "чесний вибір": honest, "вибрано": chosen, "добавка, gwei": cheap, "добавка після виправлення, частка стейку": None if costly is None else costly / stake})
    table = pd.DataFrame(results)
    table.round(4).to_csv(OUT / "grinding.csv", index=False, lineterminator="\n")
    won = int((table["вибрано"] == attacker).sum())
    fixed = table["добавка після виправлення, частка стейку"]
    note("Підбір стейку після появи зерна", "ProposerSelector", "успіх", len(table), won, f"частка стейку атакувальника 1/50, чесно вибрано {int((table['чесний вибір'] == attacker).sum())}; медіанна добавка {table['добавка, gwei'].median():.0f} gwei, найбільша {table['добавка, gwei'].max():.0f}")
    note("Той самий підбір, вибір часткою ваги", "ScaledSelector", "обмежено", len(table), int((fixed <= 0.01).sum()), f"з добавкою до 1 % стейку; з добавкою до 100 % стейку {int((fixed <= 1).sum())}, до 500 % {int(fixed.notna().sum())}")


def exhaust(chain):
    s = Stand(chain, 3)
    spent, first = 0, chain.stakes.functions.validatorCount().call()
    for i in range(REPEATS):
        id = first + i + 1
        spent += chain.register(300 + i)["gasUsed"]
        for call in (chain.stakes.functions.requestExit(id), None, chain.stakes.functions.withdraw(id)):
            if call is None:
                chain.wait(601)
            else:
                spent += chain.send(call, 1)["gasUsed"]
    now = chain.stakes.functions.validatorCount().call()
    note("Вичерпання номерів валідаторів", "StakeManager", "успіх", REPEATS, now - first, f"стейк повернуто, але номери не звільнилися: {first} → {now} із 1023; близько {spent / REPEATS / 1000:.0f} тис. газу на номер")


if __name__ == "__main__":
    with Chain() as network:
        for part in (contract_attacks, service_attacks, grind, exhaust):
            part(network)
    pd.DataFrame(rows).to_csv(OUT / (sys.argv[1] if len(sys.argv) > 1 else "attacks.csv"), index=False, lineterminator="\n")
