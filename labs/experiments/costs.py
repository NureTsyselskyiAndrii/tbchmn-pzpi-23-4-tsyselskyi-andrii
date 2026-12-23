import json
import statistics
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from eth_abi import decode, encode
from eth_account import Account
from web3 import Web3

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
NETWORKS = {"Ethereum": "https://ethereum-rpc.publicnode.com", "Base": "https://base-rpc.publicnode.com", "OP Mainnet": "https://optimism-rpc.publicnode.com"}
PRICE_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
FEE_ORACLE = "0x420000000000000000000000000000000000000F"
VALIDATORS = 100
EPOCHS, ROUNDS, DAILY = 225, 45, 1000


def rpc(url, method, *params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    request = urllib.request.Request(url, body, {"content-type": "application/json", "user-agent": "curl/8"})
    answer = json.load(urllib.request.urlopen(request, timeout=30))
    if "error" in answer:
        raise RuntimeError(answer["error"])
    return answer["result"]


def snapshot() -> dict:
    main = NETWORKS["Ethereum"]
    call = Web3.keccak(text="latestRoundData()")[:4].hex()
    _, price, _, updated, _ = decode(["uint80", "int256", "uint256", "uint256", "uint80"], bytes.fromhex(rpc(main, "eth_call", {"to": PRICE_FEED, "data": "0x" + call}, "latest")[2:]))
    found = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "eth_usd": price / 1e8, "eth_usd_at": updated, "networks": {}}
    for name, url in NETWORKS.items():
        history = rpc(url, "eth_feeHistory", "0x400", "latest", [50])
        fees = [int(b, 16) + int(t[0], 16) for b, t in zip(history["baseFeePerGas"], history["reward"])]
        found["networks"][name] = {"gwei": statistics.median(fees) / 1e9, "low": min(fees) / 1e9, "high": max(fees) / 1e9, "blocks": len(fees)}
    return found


def raw(signature, types, values) -> bytes:
    data = Web3.keccak(text=signature)[:4] + encode(types, values)
    tx = {"to": "0x" + "11" * 20, "data": data, "nonce": 1000, "gas": 3_000_000, "maxFeePerGas": 10**9, "maxPriorityFeePerGas": 10**6, "value": 0, "chainId": 8453}
    return bytes(Account.from_key("0x" + "22" * 32).sign_transaction(tx).raw_transaction)


def main():
    gas = json.loads((ROOT / "docs" / "gas.json").read_text(encoding="utf-8"))["functions"]
    now = snapshot()
    (OUT / "prices.json").write_text(json.dumps(now, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    digest = bytes(Web3.keccak(text="дані"))
    ids, targets = list(range(1, VALIDATORS + 1)), [9000 + int.from_bytes(Web3.keccak(i)[:2]) % 1000 for i in range(VALIDATORS)]
    signature = bytes(Web3.keccak(text="а")) + bytes(Web3.keccak(text="б")) + b"\x1b"
    calls = {
        "startEpoch": raw("startEpoch()", [], []),
        "selectProposer": raw("selectProposer(uint8)", ["uint8"], [3]),
        "submitReputations (100)": raw("submitReputations(uint64,uint64,bytes32,bytes32,uint32[],uint16[])", ["uint64", "uint64", "bytes32", "bytes32", "uint32[]", "uint16[]"], [9, 45, digest, digest, ids, targets]),
        "register": raw("register(address,bytes)", ["address", "bytes"], ["0x" + digest.hex()[:40], signature]),
        "reportDoubleSign": raw("reportDoubleSign(uint32,(uint64,uint8,bytes32),bytes,(uint64,uint8,bytes32),bytes)", ["uint32", "(uint64,uint8,bytes32)", "bytes", "(uint64,uint8,bytes32)", "bytes"], [2, (9, 3, digest), signature, (9, 3, digest[::-1]), signature]),
        "appeal": raw("appeal(uint256,bytes32)", ["uint256", "bytes32"], [1, digest]),
        "resolveAppeal (штраф)": raw("resolveAppeal(uint256,uint16)", ["uint256", "uint16"], [1, 500]),
        "requestExit": raw("requestExit(uint32)", ["uint32"], [1]),
        "withdraw": raw("withdraw(uint32)", ["uint32"], [1]),
    }
    count = {"startEpoch": EPOCHS, "submitReputations (100)": ROUNDS, "selectProposer": DAILY - EPOCHS - ROUNDS}
    rows = []
    for network, url in NETWORKS.items():
        for name, tx in calls.items():
            extra = 0
            if network != "Ethereum":
                data = Web3.keccak(text="getL1Fee(bytes)")[:4] + encode(["bytes"], [tx])
                extra = int(rpc(url, "eth_call", {"to": FEE_ORACLE, "data": "0x" + data.hex()}, "latest"), 16)
            execution = gas[name] * now["networks"][network]["gwei"] * 1e9
            price = (execution + extra) / 1e18 * now["eth_usd"]
            rows.append({"мережа": network, "операція": name, "газ": gas[name], "байтів": len(tx), "виконання, ETH": execution / 1e18, "дані в L1, ETH": extra / 1e18, "ціна, $": price, "на добу": count.get(name, 0), "за місяць, $": price * count.get(name, 0) * 30})
    table = pd.DataFrame(rows)
    table.to_csv(OUT / "costs.csv", index=False, lineterminator="\n", float_format="%.10g")
    print(json.dumps(now, ensure_ascii=False, indent=1))
    print(table.pivot_table(index="операція", columns="мережа", values="ціна, $", sort=False).round(6).to_string())
    print(table.groupby("мережа", sort=False)["за місяць, $"].sum().round(2).to_string())


if __name__ == "__main__":
    main()
