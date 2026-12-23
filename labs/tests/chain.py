import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from eth_account import Account
from eth_account.messages import encode_typed_data
from web3 import Web3

from oracle.config import Config

ROOT = Path(__file__).resolve().parent.parent
PORT = int(os.environ.get("CHAIN_PORT", "8599"))
URL = f"http://127.0.0.1:{PORT}"
ARTIFACTS = ROOT / "artifacts" / "contracts"
ORACLE_KEY = "0x" + hashlib.sha256(b"oracle for tests").hexdigest()
ABIS = json.loads((ROOT / "web" / "abi.json").read_text(encoding="utf-8"))
EPOCH, ROUND_EPOCHS = 12, 5


def signer(index: int) -> str:
    return "0x" + hashlib.sha256(f"signer {index}".encode()).hexdigest()


class Chain:
    def __enter__(self):
        if not (ARTIFACTS / "ProposerSelector.sol").exists():
            subprocess.run([shutil.which("npx"), "hardhat", "build"], cwd=ROOT, check=True, capture_output=True)
        cli = ROOT / "node_modules" / "hardhat" / "dist" / "src" / "cli.js"
        self.node = subprocess.Popen(["node", str(cli), "node", "--port", str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.web3 = Web3(Web3.HTTPProvider(URL))
        for _ in range(120):
            if self.node.poll() is not None:
                raise RuntimeError("Вузол Hardhat не запустився")
            if self.web3.is_connected():
                break
            time.sleep(0.25)
        self.accounts = self.web3.eth.accounts
        self.clean = self.rpc("evm_snapshot")
        return self

    def __exit__(self, *_):
        self.node.terminate()
        self.node.wait(10)

    def rpc(self, method, *params):
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
        answer = json.load(urllib.request.urlopen(urllib.request.Request(URL, body, {"content-type": "application/json"}), timeout=20))
        if "error" in answer:
            raise RuntimeError(answer["error"]["message"])
        return answer["result"]

    def reset(self):
        self.rpc("evm_revert", self.clean)
        self.clean = self.rpc("evm_snapshot")

    def wait(self, seconds):
        self.rpc("evm_increaseTime", seconds)
        self.rpc("evm_mine")

    def deploy(self, name, *args):
        artifact = json.loads(next(ARTIFACTS.glob(f"**/{name}.json")).read_text(encoding="utf-8"))
        tx = self.web3.eth.contract(abi=artifact["abi"], bytecode=artifact["bytecode"]).constructor(*args).transact({"from": self.accounts[0]})
        receipt = self.web3.eth.wait_for_transaction_receipt(tx)
        return self.web3.eth.contract(address=receipt["contractAddress"], abi=artifact["abi"]), receipt["blockNumber"]

    def send(self, call, sender=0, value=0):
        return self.web3.eth.wait_for_transaction_receipt(call.transact({"from": self.accounts[sender], "value": value}))

    def system(self, model, validators=3, selector="ProposerSelector") -> Config:
        admin = self.accounts[0]
        self.selector, block = self.deploy(selector, admin, Account.from_key(ORACLE_KEY).address, EPOCH, ROUND_EPOCHS)
        self.stakes, _ = self.deploy("StakeManager", admin, self.selector.address, admin, 10**6, 600)
        self.court, _ = self.deploy("SlashingCourt", admin, self.stakes.address, self.selector.address, 3600, 3600, 20)
        role = lambda text: Web3.keccak(text=text)
        for contract, name, account in ((self.selector, "STAKE_ROLE", self.stakes.address), (self.selector, "MODEL_ADMIN_ROLE", admin), (self.selector, "PAUSER_ROLE", admin), (self.stakes, "COURT_ROLE", self.court.address), (self.court, "ARBITER_ROLE", self.accounts[2])):
            self.send(contract.functions.grantRole(role(name), account))
        self.web3.eth.wait_for_transaction_receipt(self.web3.eth.send_transaction({"from": admin, "to": Account.from_key(ORACLE_KEY).address, "value": 10**18}))
        self.send(self.selector.functions.registerModel(model.hash, "bafy"))
        self.send(self.selector.functions.activateModel(model.hash))
        for i in range(validators):
            self.register(i)
        names = {"ProposerSelector": self.selector, "StakeManager": self.stakes, "SlashingCourt": self.court}
        deployment = {"chainId": self.web3.eth.chain_id, "block": block, "contracts": {k: {"address": v.address} for k, v in names.items()}}
        return Config("localhost", (URL,), URL, deployment, ABIS, Path(tempfile.gettempdir()), 1, 0, 77)

    def register(self, index):
        key = signer(index)
        typed = {"domain": {"name": "ValidatorReputation", "version": "1", "chainId": self.web3.eth.chain_id, "verifyingContract": self.stakes.address}, "primaryType": "Registration", "types": {"EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"}, {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}], "Registration": [{"name": "owner", "type": "address"}]}, "message": {"owner": self.accounts[1]}}
        proof = Account.sign_message(encode_typed_data(full_message=typed), key).signature
        return self.send(self.stakes.functions.register(Account.from_key(key).address, proof), 1, 10**15)

    def accuse(self, index):
        now = self.selector.functions.currentEpoch().call()
        heads = [(now, 3, hashlib.sha256(text).digest()) for text in (b"a", b"b")]
        fields = [{"name": "epoch", "type": "uint64"}, {"name": "slot", "type": "uint8"}, {"name": "blockHash", "type": "bytes32"}]
        typed = {"domain": {"name": "ValidatorReputation", "version": "1", "chainId": self.web3.eth.chain_id, "verifyingContract": self.court.address}, "primaryType": "Header", "types": {"EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"}, {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}], "Header": fields}}
        first, second = [Account.sign_message(encode_typed_data(full_message={**typed, "message": dict(zip(("epoch", "slot", "blockHash"), h))}), signer(index)).signature for h in heads]
        self.send(self.court.functions.reportDoubleSign(index + 1, heads[0], first, heads[1], second), 3)
        return self.court.functions.caseCount().call()

    def appeal(self, case, validator, text, sender=1):
        words = f"Апеляція у справі {case}, валідатор {validator}\n\n{text}"
        return {"caseId": case, "validatorId": validator, "text": text, "signature": self.rpc("personal_sign", "0x" + words.encode().hex(), self.accounts[sender])}

    def epoch(self, skip=ROUND_EPOCHS):
        self.wait(EPOCH * skip)
        return self.send(self.selector.functions.startEpoch())
