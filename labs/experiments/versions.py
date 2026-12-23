import tempfile
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score

from oracle.model import Model
from oracle.service import Oracle
from oracle.store import Store
from oracle.telemetry import Feed
from tests.chain import ORACLE_KEY, Chain
from ml.data import TEST, load
from oracle.features import FEATURES

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
FILES = {"v1": ROOT / "models" / "boosting-v1.json", "v2": ROOT / "models" / "boosting-v2.json"}
VALIDATORS, ROUNDS, DRAWS = 100, 20, 500


def quality(models) -> pd.DataFrame:
    rng, rows, pairs = np.random.default_rng(35), [], []
    for seed, (table, _) in load(TEST).items():
        y, scores = table["failure"].to_numpy(), {k: m.predict(table[FEATURES].to_numpy()) for k, m in models.items()}
        groups = [g for g in table.reset_index(drop=True).groupby("validator").indices.values()]
        pairs.append((y, scores, groups))
        rows.append({"мережа": seed, **{k: average_precision_score(y, s) for k, s in scores.items()}})
    draws = []
    for _ in range(DRAWS):
        gaps = []
        for y, scores, groups in pairs:
            pick = np.concatenate([groups[i] for i in rng.integers(0, len(groups), len(groups))])
            gaps.append(average_precision_score(y[pick], scores["v2"][pick]) - average_precision_score(y[pick], scores["v1"][pick]))
        draws.append(np.mean(gaps))
    low, high = np.quantile(draws, [0.025, 0.975])
    print(pd.DataFrame(rows).round(4).to_string(index=False), f"\nрізниця {np.mean([r['v2'] - r['v1'] for r in rows]):+.4f} [{low:+.4f}; {high:+.4f}]")
    return pd.DataFrame(rows).assign(low=low, high=high)


def main():
    models = {k: Model(p.read_bytes()) for k, p in FILES.items()}
    quality(models).round(5).to_csv(OUT / "versions-quality.csv", index=False, lineterminator="\n")
    rows = []
    with Chain() as chain:
        for name, model in models.items():
            for forged in (False, True):
                chain.reset()
                config = replace(chain.system(models["v1"], VALIDATORS), database=Path(tempfile.mkdtemp()) / "versions.db")
                if name == "v2":
                    chain.send(chain.selector.functions.registerModel(model.hash, "bafkrei-v2"))
                    chain.send(chain.selector.functions.activateModel(model.hash))
                store = Store(config.database)
                for path in FILES.values():
                    store.put(path.name, path.read_bytes())
                feed = Feed(77)
                if forged:
                    honest = feed.snapshot

                    def snapshot(number, ids):
                        epoch, mine, window = honest(number, ids)
                        good = mine.median(numeric_only=True)
                        for column in FEATURES:
                            if column.startswith(("delay", "peers")):
                                mine[column] = good[column]
                        return epoch, mine, window
                    feed.snapshot = snapshot
                oracle = Oracle(config, store, ORACLE_KEY, feed)
                for number in range(1, ROUNDS + 1):
                    chain.epoch()
                    assert oracle.tick() == 1
                    record = chain.selector.functions.roundOf(number).call()
                    assert "0x" + record[0].hex() == model.hash
                    if number <= ROUNDS // 2:
                        continue
                    epoch = feed.epoch_of(number)
                    future = feed.log[(feed.log["epoch"] > epoch) & (feed.log["epoch"] <= epoch + 20)]
                    missed = future.groupby("validator")["missed"].sum() if "missed" in future else None
                    for id in range(1, VALIDATORS + 1):
                        rows.append({"версія": name, "підробка": forged, "раунд": number, "валідатор": id, "репутація": chain.selector.functions.reputationOf(id).call(), "пропусків далі": None if missed is None else int(missed.get(feed.subject(id), 0)), "газ": store.one("SELECT gas FROM rounds WHERE round = ?", number)["gas"]})
    table = pd.DataFrame(rows)
    table.to_csv(OUT / "versions-chain.csv", index=False, lineterminator="\n")
    late = table.assign(збій=lambda t: t["пропусків далі"] >= 5)
    print(late.groupby(["підробка", "версія", "збій"])["репутація"].agg(["mean", "count"]).round(0).to_string())
    print(table.groupby("версія")["газ"].median().to_string())


if __name__ == "__main__":
    main()
