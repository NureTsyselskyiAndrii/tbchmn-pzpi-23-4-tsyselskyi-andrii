import io
import json
import platform
import time
from concurrent.futures import ProcessPoolExecutor
from itertools import product

import joblib
import numpy as np
import pandas as pd
import sklearn
import torch
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, f1_score, precision_recall_curve, precision_score, recall_score, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import FunctionTransformer, StandardScaler

from oracle.drift import measure, reference
from oracle.features import FEATURES
from oracle.model import Model, trees_of

from . import gru
from .data import CHANNELS, MAIN, ROOT, TEST, TRAIN, VALID, load, sequences, split

SEED = 35
OUT = ROOT / "ml" / "results"
MODELS = ROOT / "models"
LONG_TAIL = ["since_miss", "since_double_sign", "client_lag", "delay_mean_50", "delay_std_50"]
RULES = ("miss_3", "miss_10", "miss_50", "miss_200")
NAMES = {"rule": "частка пропусків", "logistic": "логістична регресія", "forest": "випадковий ліс", "boosting": "градієнтний бустинг", "gru": "GRU"}


def compress(x):
    x = x.copy()
    present = [c for c in LONG_TAIL if c in x.columns]
    x[present] = np.log1p(x[present])
    return x


def build(kind: str, params: dict):
    if kind == "logistic":
        return make_pipeline(FunctionTransformer(compress), SimpleImputer(strategy="median", add_indicator=True), StandardScaler(), LogisticRegression(max_iter=3000, **params))
    if kind == "forest":
        return make_pipeline(SimpleImputer(strategy="median"), RandomForestClassifier(n_jobs=4, random_state=SEED, **params))
    return HistGradientBoostingClassifier(random_state=SEED, early_stopping=False, **params)


def grid() -> list[tuple[str, dict]]:
    tasks = [("logistic", {"alpha": a, "class_weight": w}) for a, w in product((0.01, 1, 100, 1000), (None, "balanced"))]
    tasks += [("forest", {"n_estimators": 200, "min_samples_leaf": leaf, "max_features": m}) for leaf, m in product((10, 50), (3, 6))]
    draw = np.random.default_rng(SEED)
    options = {"learning_rate": (0.02, 0.04, 0.08), "max_leaf_nodes": (4, 6, 8, 12, 16, 31), "min_samples_leaf": (50, 200, 800), "l2_regularization": (0.0, 5.0, 50.0), "max_iter": (100, 200, 400)}
    seen = set()
    while len(seen) < 24:
        seen.add(tuple(int(draw.integers(len(v))) for v in options.values()))
    return tasks + [("boosting", {k: options[k][i] for k, i in zip(options, pick)}) for pick in sorted(seen)]


def fit_one(task):
    kind, params, columns, train, valid = task
    model = build(kind, params)
    started = time.perf_counter()
    model.fit(train[columns], train["failure"])
    seconds = time.perf_counter() - started
    score = model.predict_proba(valid[columns])[:, 1]
    return {"kind": kind, "params": params, "seconds": seconds, "score": score, "pr": average_precision_score(valid["failure"], score), "brier": brier_score_loss(valid["failure"], score)}


def threshold(y, score) -> float:
    p, r, t = precision_recall_curve(y, score)
    return float(t[np.argmax((2 * p * r / np.maximum(p + r, 1e-12))[:-1])])


def metrics(y, score, limit) -> dict:
    hit = score >= limit
    return {"PR AUC": average_precision_score(y, score), "ROC AUC": roc_auc_score(y, score), "precision": precision_score(y, hit), "recall": recall_score(y, hit), "F1": f1_score(y, hit), "Brier": brier_score_loss(y, score)}


def resample(task) -> list[list[float]]:
    y, scores, groups, seeds = task
    out = []
    order = np.argsort(groups, kind="stable")
    parts = np.split(order, np.flatnonzero(np.diff(groups[order])) + 1)
    for seed in seeds:
        rng = np.random.default_rng(seed)
        index = np.concatenate([parts[i] for i in rng.integers(0, len(parts), len(parts))])
        out.append([average_precision_score(y[index], s[index]) for s in scores.values()])
    return out


def bootstrap(pool, table, scores, rounds=400) -> pd.DataFrame:
    groups = (table["seed"] * 1000 + table["validator"]).to_numpy()
    jobs = [(table["failure"].to_numpy(), scores, groups, seeds) for seeds in np.array_split(np.arange(rounds), 8)]
    return pd.DataFrame([row for part in pool.map(resample, jobs) for row in part], columns=list(scores))


def calibration(y, score, bins=10) -> list:
    edges = np.unique(np.round(np.quantile(score, [0, 0.3, 0.5, 0.7, 0.8, 0.87, 0.92, 0.95, 0.97, 0.985, 1]), 3))
    edges[0], edges[-1] = 0.0, 1.0
    return [[float(a), float(b), int(m.sum()), int(y[m].sum())] for a, b in zip(edges, edges[1:]) if (m := (score >= a) & ((score < b) | (b == 1))).any()]


def limits(table) -> dict:
    out = {}
    for name in FEATURES:
        low, high = float(table[name].min()), float(table[name].max())
        share = name.startswith(("miss_", "block_miss", "operator_miss", "client_miss")) and name != "miss_trend"
        gap = (high - low) * 0.5
        out[name] = [0.0, 1.0] if share else [-1.0, 1.0] if name == "miss_trend" else [round(low - gap if low < 0 else 0.0, 3), round(high + gap, 3)]
    return out


def drift_limits(tables, ref) -> dict:
    found = []
    for table in tables:
        epochs = np.sort(table["epoch"].unique())
        found += [measure(table[table["epoch"].isin(epochs[i:i + 5])], ref) for i in range(0, len(epochs) - 4, 3)]
    return {k: round(max(0.25, float(v)), 3) for k, v in pd.DataFrame(found).quantile(0.999).items()}


def export(model, train, valid, score, version, tables) -> bytes:
    rng = np.random.default_rng(SEED)
    background = train[FEATURES].iloc[np.sort(rng.choice(len(train), 100, replace=False))]
    ref = reference(train, FEATURES)
    spec = {
        "name": "validator-failure-boosting", "version": version, "target": "збій у наступних 20 епохах", "features": FEATURES,
        "base": float(model._baseline_prediction.ravel()[0]), "threshold": threshold(valid["failure"], score),
        "calibration": calibration(valid["failure"].to_numpy(), score), "limits": limits(train), "max_missing": 0.2,
        "background": [[None if np.isnan(v) else round(float(v), 5) for v in row] for row in background.to_numpy()],
        "drift": ref, "drift_limits": drift_limits(tables, ref), "trees": trees_of(model),
    }
    return json.dumps(spec, ensure_ascii=False, separators=(",", ":")).encode()


def main(version: int):
    OUT.mkdir(parents=True, exist_ok=True)
    MODELS.mkdir(exist_ok=True)
    started = time.perf_counter()
    networks = load((MAIN, *TRAIN, *VALID, *TEST))
    parts = split(networks)
    train, valid = parts["навчальна"], parts["валідаційна"]
    y, y_valid = train["failure"].to_numpy(), valid["failure"].to_numpy()
    pd.DataFrame([{"вибірка": k, "рядків": len(v), "мереж": v["seed"].nunique(), "валідаторів": len(v[["seed", "validator"]].drop_duplicates()), "частка збоїв": round(v["failure"].mean(), 4)} for k, v in parts.items()]).to_csv(OUT / "split.csv", index=False)

    keep = ["failure", *FEATURES]
    with ProcessPoolExecutor(4) as pool:
        small, small_valid = train[keep], valid[keep]
        tried = list(pool.map(fit_one, [(k, p, FEATURES, small, small_valid) for k, p in grid()]))
        tuning = [{"модель": "rule", "параметри": {"вікно": r}, "PR AUC": average_precision_score(y_valid, valid[r]), "Brier": brier_score_loss(y_valid, valid[r]), "навчання, с": 0.0} for r in RULES]
        tuning += [{"модель": t["kind"], "параметри": t["params"], "PR AUC": t["pr"], "Brier": t["brier"], "навчання, с": t["seconds"]} for t in tried]
        best = {kind: max((t for t in tried if t["kind"] == kind), key=lambda t: t["pr"]) for kind in ("logistic", "forest", "boosting")}
        rule = max(RULES, key=lambda r: average_precision_score(y_valid, valid[r]))

        drop = {"усі ознаки": [], "без miss_3 і client_miss_5": ["miss_3", "client_miss_5"], "без дублів": ["miss_trend", "block_miss_200", "longest_miss_50", "delay_trend", "peers_trend"], "без затримки та пірів": [f for f in FEATURES if f.startswith(("delay", "peers"))], "без історії пропусків": [f for f in FEATURES if "miss" in f]}
        ablation = list(pool.map(fit_one, [(k, best[k]["params"], [f for f in FEATURES if f not in gone], small, small_valid) for gone in drop.values() for k in ("logistic", "boosting")]))
        pd.DataFrame([{"набір": name, "логістична регресія": ablation[2 * i]["pr"], "градієнтний бустинг": ablation[2 * i + 1]["pr"]} for i, name in enumerate(drop)]).round(4).to_csv(OUT / "ablation.csv", index=False)
        print(f"дерева й регресія готові, {time.perf_counter() - started:.0f} с", flush=True)

        x, x_valid = sequences(networks, train), sequences(networks, valid)
        runs = []
        setups = ((16, 3e-3), (32, 1e-3), (32, 3e-3), (64, 3e-3))
        jobs = [pool.submit(gru.train, x, y, x_valid, y_valid, hidden=hidden, rate=rate, seed=SEED) for hidden, rate in setups]
        for (hidden, rate), job in zip(setups, jobs):
            net, history, seconds = job.result()
            top = max(history, key=lambda h: h["valid_pr"])
            runs.append((top["valid_pr"], net, history, seconds, {"прихований розмір": hidden, "крок": rate, "епоха": top["epoch"]}))
            tuning.append({"модель": "gru", "параметри": runs[-1][4], "PR AUC": top["valid_pr"], "Brier": brier_score_loss(y_valid, gru.predict(net, x_valid)), "навчання, с": seconds})
            print("GRU", runs[-1][4], round(top["valid_pr"], 4), f"{seconds:.0f} с", flush=True)
        _, net, history, gru_seconds, _ = max(runs, key=lambda r: r[0])
        pd.DataFrame(history).to_csv(OUT / "gru_history.csv", index=False)
        pd.DataFrame(tuning).assign(**{"параметри": lambda d: d["параметри"].map(lambda p: json.dumps(p, ensure_ascii=False))}).round(5).to_csv(OUT / "tuning.csv", index=False)

        fitted, fit_seconds = {}, {"rule": 0.0, "gru": gru_seconds}
        for kind in best:
            fitted[kind] = build(kind, best[kind]["params"])
            begun = time.perf_counter()
            fitted[kind].fit(train[FEATURES], y)
            fit_seconds[kind] = time.perf_counter() - begun

        def scores(part, raw):
            return {"rule": part[rule].to_numpy(), **{k: m.predict_proba(part[FEATURES])[:, 1] for k, m in fitted.items()}, "gru": gru.predict(net, raw)}

        on_valid = scores(valid, x_valid)
        limit = {k: threshold(y_valid, s) for k, s in on_valid.items()}
        spread = bootstrap(pool, valid, on_valid)
        leader = max(on_valid, key=lambda k: average_precision_score(y_valid, on_valid[k]))
        choice = {"лідер на валідації": leader, "відставання": {k: [round(float(v), 4) for v in np.quantile(spread[leader] - spread[k], [0.025, 0.5, 0.975])] for k in spread}}

        content = export(fitted["boosting"], train, valid, on_valid["boosting"], version, [networks[seed][0] for seed in (MAIN, *TRAIN, *VALID)])
        model = Model(content)
        gap = float(np.abs(model.predict(valid[FEATURES].to_numpy()) - on_valid["boosting"]).max())
        if gap > 1e-9:
            raise SystemExit(f"Експортована модель відрізняється: {gap}")
        (MODELS / f"boosting-v{version}.json").write_bytes(content)

        rows, tests, spreads = [], {}, {}
        for title in ("тестова", "пізніші епохи"):
            part = parts[title]
            tests[title] = scores(part, sequences(networks, part))
            spreads[title] = bootstrap(pool, part, tests[title])
            for kind, score in tests[title].items():
                low, high = spreads[title][kind].quantile([0.025, 0.975])
                rows.append({"вибірка": title, "модель": kind, **metrics(part["failure"].to_numpy(), score, limit[kind]), "PR від": low, "PR до": high, "поріг": limit[kind]})
        pd.DataFrame(rows).round(4).to_csv(OUT / "test.csv", index=False)

        test = parts["тестова"]
        final = next(r for r in rows if r["модель"] == "boosting" and r["вибірка"] == "тестова")
        card = {"name": "validator-failure-boosting", "version": version, "sha256": model.hash, "trained_on": {"networks": [MAIN, *TRAIN], "rows": len(train), "failure_share": round(float(y.mean()), 4)}, "tested_on": {"networks": list(TEST), "rows": len(test)}, "metrics": {k: round(float(final[k]), 4) for k in ("PR AUC", "ROC AUC", "precision", "recall", "F1", "Brier")}, "interval": [round(float(final["PR від"]), 4), round(float(final["PR до"]), 4)], "params": best["boosting"]["params"]}
        (MODELS / f"card-v{version}.json").write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        nets = pd.DataFrame([{"мережа": seed, **{k: average_precision_score(test["failure"][m], s[m]) for k, s in tests["тестова"].items()}} for seed in TEST if (m := (test["seed"] == seed).to_numpy()).any()])
        nets.round(4).to_csv(OUT / "networks.csv", index=False)

        sizes = {}
        for kind, item in fitted.items():
            buffer = io.BytesIO()
            joblib.dump(item, buffer)
            sizes[kind] = buffer.tell()
        sizes["boosting"], sizes["rule"], sizes["gru"] = len(content), 0, sum(p.numel() * 4 for p in net.parameters())
        one, one_raw = test[FEATURES].iloc[:100], sequences(networks, test.iloc[:100])
        call = {"rule": lambda: test[rule].to_numpy()[:100], "logistic": lambda: fitted["logistic"].predict_proba(one), "forest": lambda: fitted["forest"].predict_proba(one), "boosting": lambda: model.predict(one.to_numpy()), "gru": lambda: gru.predict(net, one_raw)}
        speed = {}
        for kind, action in call.items():
            action()
            times = []
            for _ in range(20):
                begun = time.perf_counter()
                action()
                times.append((time.perf_counter() - begun) * 1000)
            speed[kind] = float(np.median(times))
        pd.DataFrame([{"модель": k, "навчання, с": round(fit_seconds[k], 2), "100 прогнозів, мс": round(speed[k], 2), "розмір, КБ": round(sizes[k] / 1024, 1)} for k in NAMES]).to_csv(OUT / "cost.csv", index=False)

        curve = []
        people = train[["seed", "validator"]].drop_duplicates().sample(frac=1, random_state=SEED).reset_index(drop=True)
        jobs, sizes_used = [], (25, 50, 100, 200, 400, 700)
        for count in sizes_used:
            part = train.merge(people.head(count), on=["seed", "validator"])[keep]
            jobs += [(k, best[k]["params"], FEATURES, part, small_valid) for k in ("logistic", "boosting")]
        for (kind, _, _, part, _), done in zip(jobs, pool.map(fit_one, jobs)):
            curve.append({"валідаторів": part.shape[0] / train.shape[0] * len(people), "рядків": len(part), "модель": kind, "PR AUC": done["pr"]})
        for item, count in zip(curve, [c for c in sizes_used for _ in range(2)]):
            item["валідаторів"] = count
        pd.DataFrame(curve).round(4).to_csv(OUT / "learning.csv", index=False)

    ceiling_columns = [*FEATURES, "state", "kind_code"]
    coded = lambda part: part.assign(kind_code=part["kind"].map({"reliable": 0, "unstable": 1, "degrading": 2, "malicious": 3}))
    ceiling = build("boosting", best["boosting"]["params"]).fit(coded(train)[ceiling_columns], y)
    top = average_precision_score(test["failure"], ceiling.predict_proba(coded(test)[ceiling_columns])[:, 1])
    pair = {f"boosting - {k}": [round(float(v), 4) for v in np.quantile(spreads["тестова"]["boosting"] - spreads["тестова"][k], [0.025, 0.5, 0.975])] for k in NAMES if k != "boosting"}
    summary = {
        "version": version, "model": f"models/boosting-v{version}.json", "sha256": model.hash, "rule": rule, "best": {k: v["params"] for k, v in best.items()},
        "choice": choice, "difference": pair, "ceiling_pr_auc": round(float(top), 4), "export_gap": gap,
        "libraries": {"python": platform.python_version(), "numpy": np.__version__, "pandas": pd.__version__, "scikit-learn": sklearn.__version__, "torch": torch.__version__},
        "channels": CHANNELS, "seconds": round(time.perf_counter() - started),
    }
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    np.savez_compressed(ROOT / "data" / "cache" / "scores.npz", **{f"valid_{k}": v for k, v in on_valid.items()}, **{f"test_{k}": v for k, v in tests["тестова"].items()})
    print(json.dumps(summary, ensure_ascii=False, indent=2))

