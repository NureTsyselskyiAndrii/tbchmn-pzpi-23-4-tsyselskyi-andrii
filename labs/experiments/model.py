import json
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd
import torch
from sklearn.metrics import average_precision_score, roc_auc_score

from ml import gru
from ml.data import CACHE, MAIN, ROOT, TEST, TRAIN, VALID, channels, load, network, sequences, split
from ml.train import NAMES, build, export, resample, threshold
from oracle.features import FEATURES, rows
from oracle.model import Model
from simulator import network as sim
from simulator.features import FAIL_MISSES, HORIZON, STEP, WARMUP

OUT = ROOT / "experiments" / "results"
BEST = json.loads((ROOT / "ml" / "results" / "summary.json").read_text(encoding="utf-8"))["best"]
OWN = ["delay_mean_50", "delay_std_50", "delay_trend", "peers_mean_50", "peers_trend", "client_lag"]
OPEN = [name for name in FEATURES if name not in OWN]
OFFLINE_RATE, DEGRADED_RATE = sim.TO_OFFLINE.copy(), sim.TO_DEGRADED.copy()
LEVELS = {
    "помилкові голоси": (0.005, 0.01, 0.02, 0.05),
    "шум затримки": (0.25, 0.5, 1.0, 2.0),
    "втрачена телеметрія": (0.1, 0.3, 0.5, 0.8),
    "застарілі дані": (5, 10, 20, 50),
    "частіші збої": (0.5, 1.5, 2.0, 3.0),
    "підробка": ("затримка", "затримка і піри", "усе"),
}


def epochs_of(count=5000):
    return np.arange(WARMUP - 1, count - HORIZON, STEP)


def labels(log, count) -> np.ndarray:
    wide = lambda name: log[name].to_numpy(dtype=float).reshape(-1, count)
    future = lambda name: np.array([wide(name)[e + 1:e + 1 + HORIZON].sum(axis=0) for e in epochs_of()]).ravel()
    return ((future("missed") >= FAIL_MISSES) | (future("double_signs") >= 1)).astype(int)


def spoil(log, kind, level, rng):
    log = log.copy()
    if kind == "помилкові голоси":
        wrong = rng.random(len(log)) < level
        log.loc[wrong, "missed"] = 1 - log.loc[wrong, "missed"]
        log.loc[wrong & (log["missed"] == 1), "delay"] = np.nan
    elif kind == "шум затримки":
        log["delay"] *= rng.lognormal(0, level, len(log))
    elif kind == "втрачена телеметрія":
        log.loc[rng.random(len(log)) < level, ["delay", "peers"]] = np.nan
    elif kind == "підробка":
        voted = log["delay"].notna()
        log.loc[voted, "delay"] = 0.6 * rng.lognormal(0, 0.45, int(voted.sum()))
        if level != "затримка":
            log["peers"] = np.round(rng.normal(60, 5, len(log)))
        if level == "усе":
            log["client_lag"] = 0
    return log


def corrupted(task):
    seed, kind, level = task
    rate = level if kind == "частіші збої" else 1
    sim.TO_OFFLINE, sim.TO_DEGRADED = OFFLINE_RATE * rate, DEGRADED_RATE * rate
    log, validators, *_ = sim.simulate(sim.Config(seed=seed))
    y = labels(log, len(validators))
    bad = spoil(log, kind, level, np.random.default_rng(seed * 100 + int(np.argmax([v == level for v in LEVELS.get(kind, (level,))]))))
    at = epochs_of()
    seen = np.maximum(at - level, WARMUP - 1) if kind == "застарілі дані" else at
    table = rows(bad, validators, seen)
    table["epoch"] = np.repeat(seen, len(validators))
    table["seed"], table["failure"] = seed, y
    raw = channels(bad, validators)
    return seed, kind, level, table, sequences({seed: (None, raw)}, table)


def fitted(train, columns, kind="boosting"):
    return build(kind, BEST[kind]).fit(train[columns], train["failure"])


def network_gru(networks, train, valid):
    path = CACHE / "gru.pt"
    net = gru.Net(10, 16)
    if not path.exists():
        net, *_ = gru.train(sequences(networks, train), train["failure"].to_numpy(), sequences(networks, valid), valid["failure"].to_numpy(), hidden=16, rate=3e-3, seed=35)
        torch.save(net.state_dict(), path)
    net.load_state_dict(torch.load(path, weights_only=True))
    return net


def forged(seed):
    return corrupted((seed, "підробка", "усе"))[3]


def adversarial(table, model, pool_rows, rng, tries=60):
    x = table[FEATURES].to_numpy()
    best = model(x)
    own = [FEATURES.index(name) for name in OWN]
    for line in rng.choice(len(pool_rows), tries, replace=False):
        trial = x.copy()
        trial[:, own] = pool_rows[line]
        best = np.minimum(best, model(trial))
    return best


def significance():
    store = np.load(CACHE / "scores.npz")
    scores = {k: store[f"test_{k}"] for k in NAMES}
    test = pd.concat([network(seed)[0] for seed in TEST], ignore_index=True)
    groups, y = (test["seed"] * 1000 + test["validator"]).to_numpy(), test["failure"].to_numpy()
    with ProcessPoolExecutor(10) as pool:
        parts = pool.map(resample, [(y, scores, groups, seeds) for seeds in np.array_split(np.arange(10_000, 12_000), 40)])
        spread = pd.DataFrame([row for part in parts for row in part], columns=list(scores))
    point = {k: average_precision_score(y, s) for k, s in scores.items()}
    found = []
    for a, b in (("logistic", "rule"), ("forest", "rule"), ("boosting", "rule"), ("gru", "rule"), ("boosting", "logistic"), ("boosting", "forest"), ("gru", "boosting")):
        gap = spread[a] - spread[b]
        p = min(1, 2 * (1 + min((gap <= 0).sum(), (gap >= 0).sum())) / (len(gap) + 1))
        per = [average_precision_score(y[m], scores[a][m]) - average_precision_score(y[m], scores[b][m]) for seed in TEST if (m := (test["seed"] == seed).to_numpy()).any()]
        found.append({"перша": a, "друга": b, "різниця": point[a] - point[b], "від": gap.quantile(0.025), "до": gap.quantile(0.975), "p": p, "мереж на користь першої": sum(v > 0 for v in per)})
    out = pd.DataFrame(found)
    order = np.argsort(out["p"].to_numpy())
    adjusted = np.maximum.accumulate(out["p"].to_numpy()[order] * np.arange(len(out), 0, -1)).clip(max=1)
    out.loc[order, "p за Холмом"] = adjusted
    out.round(5).to_csv(OUT / "significance.csv", index=False, lineterminator="\n")
    print(out.round(4).to_string())


def curve_one(task):
    kind, part, test, count, repeat = task
    score = fitted(part, FEATURES, kind).predict_proba(test[FEATURES])[:, 1]
    return {"валідаторів": count, "рядків": len(part), "модель": kind, "повтор": repeat, "PR AUC": average_precision_score(test["failure"], score)}


def curve():
    networks = load((MAIN, *TRAIN, *VALID, *TEST))
    parts = split(networks)
    keep = ["seed", "validator", "failure", *FEATURES]
    train, test = parts["навчальна"][keep], parts["тестова"][keep]
    people = train[["seed", "validator"]].drop_duplicates()
    tasks = []
    for repeat in range(5):
        order = people.sample(frac=1, random_state=100 + repeat)
        for count in (25, 50, 100, 200, 400, 700):
            part = train.merge(order.head(count), on=["seed", "validator"])
            if count == 700:
                part = part.sample(frac=1, replace=False, random_state=repeat)
            tasks += [(kind, part, test, count, repeat) for kind in ("logistic", "boosting")]
    with ProcessPoolExecutor(6) as pool:
        out = pd.DataFrame(pool.map(curve_one, tasks))
    out.round(5).to_csv(OUT / "learning.csv", index=False, lineterminator="\n")
    print(out.groupby(["модель", "валідаторів"])["PR AUC"].agg(["mean", "min", "max"]).round(4).to_string())


def robustness():
    networks = load((MAIN, *TRAIN, *VALID, *TEST))
    parts = split(networks)
    train, valid = parts["навчальна"], parts["валідаційна"]
    with ProcessPoolExecutor(6) as pool:
        copies = pd.concat(pool.map(forged, (MAIN, *TRAIN)), ignore_index=True)
    copies = copies.merge(train[["seed", "epoch", "validator"]], on=["seed", "epoch", "validator"])
    both = pd.concat([train[[*FEATURES, "failure"]], copies[[*FEATURES, "failure"]]], ignore_index=True)
    first = Model((ROOT / "models" / "boosting-v1.json").read_bytes())
    hard = fitted(both, FEATURES)
    score = hard.predict_proba(valid[FEATURES])[:, 1]
    content = export(hard, train, valid, score, 2, [networks[seed][0] for seed in (MAIN, *TRAIN, *VALID)])
    (ROOT / "models" / "boosting-v2.json").write_bytes(content)
    second = Model(content)
    assert np.abs(second.predict(valid[FEATURES].to_numpy()) - score).max() < 1e-9
    logistic, public = fitted(train, FEATURES, "logistic"), fitted(train, OPEN)
    net = network_gru(networks, train, valid)
    predict = {
        "rule": lambda t, r: t["miss_3"].to_numpy(),
        "logistic": lambda t, r: logistic.predict_proba(t[FEATURES])[:, 1],
        "boosting": lambda t, r: first.predict(t[FEATURES].to_numpy()),
        "gru": lambda t, r: gru.predict(net, r),
        "v2": lambda t, r: second.predict(t[FEATURES].to_numpy()),
        "відкриті дані": lambda t, r: public.predict_proba(t[OPEN])[:, 1],
        "максимум двох": lambda t, r: np.maximum(first.predict(t[FEATURES].to_numpy()), public.predict_proba(t[OPEN])[:, 1]),
    }
    raw = sequences(networks, valid)
    limit = {k: threshold(valid["failure"], f(valid, raw)) for k, f in predict.items()}
    tasks = [(seed, "без змін", 0) for seed in TEST] + [(seed, kind, level) for kind, levels in LEVELS.items() for level in levels for seed in TEST]
    found, clean = [], {}
    with ProcessPoolExecutor(6) as pool:
        for seed, kind, level, table, x in pool.map(corrupted, tasks):
            y = table["failure"].to_numpy()
            for name, f in predict.items():
                s = f(table, x)
                found.append({"спотворення": kind, "рівень": level, "мережа": seed, "модель": name, "PR AUC": average_precision_score(y, s), "ROC AUC": roc_auc_score(y, s), "recall": float((s >= limit[name])[y == 1].mean()), "хибні тривоги": float((s >= limit[name])[y == 0].mean()), "частка збоїв": float(y.mean())})
            if kind == "без змін":
                clean[seed] = table
    out = pd.DataFrame(found)
    donors = train.sample(400, random_state=35)[OWN].to_numpy()
    search = []
    for seed, table in clean.items():
        y = table["failure"].to_numpy()
        some = table.iloc[np.random.default_rng(seed).choice(len(table), 6000, replace=False)]
        ys, own = some["failure"].to_numpy(), some[FEATURES].to_numpy()
        floor = public.predict_proba(some[OPEN])[:, 1]
        pairs = {name: (model.predict(own), adversarial(some, model.predict, donors, np.random.default_rng(seed))) for name, model in (("boosting", first), ("v2", second))}
        pairs["максимум двох"] = tuple(np.maximum(v, floor) for v in pairs["boosting"])
        for name, (before, after) in pairs.items():
            search.append({"мережа": seed, "модель": name, "recall до": float((before >= limit[name])[ys == 1].mean()), "recall після": float((after >= limit[name])[ys == 1].mean()), "PR AUC до": average_precision_score(ys, before), "PR AUC після": average_precision_score(ys, after), "репутація збійних до": float((1 - before[ys == 1]).mean() * 10_000), "репутація збійних після": float((1 - after[ys == 1]).mean() * 10_000)})
    out.round(5).to_csv(OUT / "robustness.csv", index=False, lineterminator="\n")
    pd.DataFrame(search).round(5).to_csv(OUT / "adversarial.csv", index=False, lineterminator="\n")
    for metric in ("PR AUC", "recall"):
        print(metric, out.pivot_table(index=["спотворення", "рівень"], columns="модель", values=metric, sort=False).round(3).to_string(), sep="\n")
    print(pd.DataFrame(search).groupby("модель").mean().round(3).to_string())
    print(second.hash, limit)


if __name__ == "__main__":
    {"significance": significance, "curve": curve, "robustness": robustness}[sys.argv[1]]()
