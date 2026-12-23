import time
from pathlib import Path

import pandas as pd
from web3 import Web3

from oracle import config as settings
from oracle.model import Model, sha256
from oracle.service import decision, result_hash
from oracle.store import Store

OUT = Path(__file__).resolve().parent / "results"


def read(action, attempts=6):
    for attempt in range(attempts):
        try:
            return action()
        except Exception:
            if attempt == attempts - 1:
                raise
            time.sleep(2 ** attempt)


def main():
    config = settings.load()
    store = Store(config.database)
    node = Web3(Web3.HTTPProvider(config.rpc_urls[0], request_kwargs={"timeout": 20}))
    selector = node.eth.contract(address=config.address("ProposerSelector"), abi=config.abis["ProposerSelector"])
    rows = []
    for number in range(1, read(lambda: selector.functions.lastRound().call()) + 1):
        begun = time.perf_counter()
        model_hash, input_hash, stored, epoch, *_ = read(lambda: selector.functions.roundOf(number).call())
        chain_time = time.perf_counter() - begun
        content, model = store.get(Web3.to_hex(input_hash)), store.get(Web3.to_hex(model_hash))
        row = {"раунд": number, "епоха": epoch, "читання мережі, с": round(chain_time, 4)}
        if content is None or model is None or b"validators" not in model + content or not model.startswith(b"{"):
            rows.append({**row, "підсумок": "немає файлу"})
            continue
        try:
            predictor = Model(model)
        except (KeyError, ValueError):
            rows.append({**row, "підсумок": "заглушка"})
            continue
        ids, targets, _ = decision(predictor, content)
        good = sha256(content) == Web3.to_hex(input_hash) and result_hash(ids, targets) == Web3.to_hex(stored)
        rows.append({**row, "усього, с": round(time.perf_counter() - begun, 4), "підсумок": "збіг" if good else "розбіжність"})
    table = pd.DataFrame(rows)
    table.to_csv(OUT / f"audit-{config.network}.csv", index=False, lineterminator="\n")
    print(table["підсумок"].value_counts().to_string(), table.get("усього, с").describe().to_string(), sep="\n")


if __name__ == "__main__":
    main()
