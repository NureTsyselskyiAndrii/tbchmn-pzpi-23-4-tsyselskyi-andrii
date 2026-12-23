import json
from concurrent.futures import ProcessPoolExecutor

import matplotlib
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, confusion_matrix, precision_recall_curve, roc_curve

from oracle.drift import measure
from oracle.features import FEATURES, rows
from oracle.model import Model
from simulator import network as sim
from simulator.features import STEP, WARMUP

from .data import MAIN, ROOT, TEST, TRAIN, VALID, load, split
from .train import NAMES, OUT, build

matplotlib.use("Agg")
import matplotlib.pyplot as plt

FIGURES = ROOT / "ml" / "figures"
COLORS = {"rule": "#8a94a0", "logistic": "#1baf7a", "forest": "#4a3aa7", "boosting": "#2a78d6", "gru": "#eb6834"}
KINDS = {"reliable": "надійний", "unstable": "нестабільний", "degrading": "деградуючий", "malicious": "зловмисний"}
STATES = ["працює", "деградує", "вимкнений", "атакує"]
plt.rcParams.update({"font.size": 11, "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": "#e3e6ea", "axes.axisbelow": True, "figure.constrained_layout.use": True, "axes.formatter.use_locale": False})
comma = lambda v, d=2: f"{v:.{d}f}".replace(".", ",")


def save(fig, name):
    for axis in fig.axes:
        for side in (axis.xaxis, axis.yaxis):
            if side.get_scale() == "linear" and isinstance(side.get_major_formatter(), matplotlib.ticker.ScalarFormatter):
                side.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: f"{v:g}".replace(".", ",").replace("-", "−")))
    fig.savefig(FIGURES / f"{name}.png", dpi=170)
    plt.close(fig)


def staged(task):
    rate, x, y, xv, yv = task
    model = build("boosting", {**json.loads((OUT / "summary.json").read_text(encoding="utf-8"))["best"]["boosting"], "learning_rate": rate, "max_iter": 600}).fit(x, y)
    return rate, [average_precision_score(yv, p[:, 1]) for p in model.staged_predict_proba(xv)]


def drift_run(task):
    name, seed, changes = task
    base = sim.Config(seed=seed, epochs=3000)
    log, validators, *_ = sim.simulate(base)
    if changes:
        late = log["epoch"] >= 1600
        for column, (factor, shift) in changes.items():
            log.loc[late, column] = log.loc[late, column] * factor + shift
    epochs = np.arange(WARMUP - 1, base.epochs - 20, STEP)
    return name, epochs, rows(log, validators, epochs)


def reputation(task):
    seed, scores = task
    _, validators, hidden, *_ = sim.simulate(sim.Config(seed=seed))
    states = hidden["state"].to_numpy().reshape(5000, -1)
    epochs = np.arange(WARMUP - 1, 5000 - 20, STEP)
    stake = validators["stake"].to_numpy()
    out = []
    for name, chance in scores.items():
        current, missed = np.full(len(stake), 5000.0), []
        for i, epoch in enumerate(epochs):
            if chance is not None:
                target = np.clip((1 - chance.reshape(len(epochs), -1)[i]) * 10000, 1000, 10000)
                current = np.clip(target, current - 1000, current + 250)
            weight = current * stake / (current * stake).sum()
            missed.append((sim.MISS_BLOCK[states[epoch + 1:epoch + 21]] * weight).sum(axis=1).mean())
        out.append((seed, name, 100 * float(np.mean(np.array(missed)[epochs >= 1000]))))
    return out


def main():
    FIGURES.mkdir(exist_ok=True)
    networks = load((MAIN, *TRAIN, *VALID, *TEST))
    parts = split(networks)
    train, valid, test = parts["навчальна"], parts["валідаційна"], parts["тестова"]
    store = np.load(ROOT / "data" / "cache" / "scores.npz")
    scores = {k: store[f"test_{k}"] for k in NAMES}
    y = test["failure"].to_numpy()
    table = pd.read_csv(OUT / "test.csv")
    table = table[table["вибірка"] == "тестова"].set_index("модель")
    model = Model((ROOT / json.loads((OUT / "summary.json").read_text(encoding="utf-8"))["model"]).read_bytes())
    facts = {}

    learning = pd.read_csv(OUT / "learning.csv")
    history = pd.read_csv(OUT / "gru_history.csv")
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 3.9))
    for kind in ("logistic", "boosting"):
        part = learning[learning["модель"] == kind]
        a.plot(part["валідаторів"], part["PR AUC"], "o-", color=COLORS[kind], lw=2, label=NAMES[kind])
    a.set(xlabel="валідаторів у навчальній вибірці", ylabel="PR AUC на валідації", title="Розмір вибірки")
    a.legend(frameon=False, loc="lower right")
    b.plot(history["epoch"], history["train_loss"], "o-", color="#8a94a0", lw=2, label="навчальна")
    b.plot(history["epoch"], history["valid_loss"], "o-", color=COLORS["gru"], lw=2, label="валідаційна")
    b.set(xlabel="епоха навчання", ylabel="функція втрат", title="GRU")
    b.legend(frameon=False)
    save(fig, "learning")

    limit = float(table.loc["boosting", "поріг"])
    matrix = confusion_matrix(y, scores["boosting"] >= limit)
    facts["matrix"] = matrix.tolist()
    fig, a = plt.subplots(figsize=(5.6, 4.2))
    a.imshow(matrix / matrix.sum(axis=1, keepdims=True), cmap="Blues", vmin=0, vmax=1)
    for i in range(2):
        for j in range(2):
            share = matrix[i, j] / matrix[i].sum()
            a.text(j, i, f"{matrix[i, j]:,}".replace(",", " ") + f"\n{comma(share * 100, 1)} %", ha="center", va="center", color="white" if share > 0.5 else "#15202b", fontsize=13)
    a.set_xticks([0, 1], ["без збою", "збій"])
    a.set_yticks([0, 1], ["без збою", "збій"])
    a.grid(False)
    a.set(xlabel="прогноз", ylabel="насправді")
    save(fig, "confusion")

    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4.4))
    for kind, score in scores.items():
        fpr, tpr, _ = roc_curve(y, score)
        p, r, _ = precision_recall_curve(y, score)
        a.plot(fpr, tpr, color=COLORS[kind], lw=1.8, label=f"{NAMES[kind]}, {comma(table.loc[kind, 'ROC AUC'], 3)}")
        b.plot(r, p, color=COLORS[kind], lw=1.8, label=f"{NAMES[kind]}, {comma(table.loc[kind, 'PR AUC'], 3)}")
    a.plot([0, 1], [0, 1], "--", color="#8a94a0", lw=1)
    b.axhline(y.mean(), ls="--", color="#8a94a0", lw=1)
    a.set(xlabel="частка хибних тривог", ylabel="частка знайдених збоїв", title="ROC")
    b.set(xlabel="recall", ylabel="precision", title="PR", ylim=(0, 1.02))
    a.legend(frameon=False, loc="lower right", fontsize=9.5)
    b.legend(frameon=False, loc="upper right", fontsize=9.5)
    save(fig, "curves")

    sample = test[FEATURES].iloc[np.sort(np.random.default_rng(35).choice(len(test), 3000, replace=False))]
    _, effects = model.explain(sample.to_numpy())
    power = pd.Series(np.abs(effects).mean(axis=0), FEATURES).sort_values()
    facts["shap"] = power.sort_values(ascending=False).round(4).to_dict()
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 5.6), width_ratios=(1, 1.25))
    a.barh(power.index, power, color="#2a78d6", height=0.65)
    a.set(xlabel="середній |SHAP|, логарифм шансів")
    order = list(power.index[-8:])
    rng = np.random.default_rng(1)
    for i, name in enumerate(order):
        value = sample[name].rank(pct=True).fillna(0.5)
        dots = b.scatter(effects[:, FEATURES.index(name)], i + rng.uniform(-0.3, 0.3, len(sample)), c=value, cmap="coolwarm", vmin=0, vmax=1, s=4, alpha=0.6, linewidths=0)
    b.set_yticks(range(len(order)), order)
    b.axvline(0, color="#555", lw=1)
    b.set(xlabel="вплив на прогноз: праворуч підвищує ризик")
    bar = fig.colorbar(dots, ax=b, ticks=[0.05, 0.95], shrink=0.7)
    bar.ax.set_yticklabels(["мале", "велике"])
    bar.set_label("значення ознаки")
    save(fig, "importance")

    nets = pd.read_csv(OUT / "networks.csv")
    fig, a = plt.subplots(figsize=(8.6, 4.2))
    for i, kind in enumerate(NAMES):
        value, low, high = table.loc[kind, ["PR AUC", "PR від", "PR до"]]
        a.bar(i, value, color=COLORS[kind], width=0.6, yerr=[[value - low], [high - value]], capsize=5, error_kw={"lw": 1.4})
        a.plot(i + np.linspace(-0.16, 0.16, len(nets)), nets[kind], "o", color="#15202b", ms=4, alpha=0.75)
        a.text(i, 0.015, comma(value, 3), ha="center", color="white", fontweight="bold")
    top = json.loads((OUT / "summary.json").read_text(encoding="utf-8"))["ceiling_pr_auc"]
    a.axhline(top, color="#c8372d", ls="--", lw=1.4)
    a.text(-0.42, top + 0.008, f"з прихованим станом симулятора, {comma(top, 3)}", color="#c8372d")
    a.set_xticks(range(len(NAMES)), [n.replace(" ", "\n") for n in NAMES.values()])
    a.set(ylabel="PR AUC на тестовій вибірці", ylim=(0, max(top, high) + 0.07))
    save(fig, "comparison")

    with ProcessPoolExecutor(4) as pool:
        fig, a = plt.subplots(figsize=(8.6, 4))
        found = {}
        for (rate, line), color in zip(pool.map(staged, [(r, train[FEATURES], train["failure"], valid[FEATURES], valid["failure"]) for r in (0.02, 0.04, 0.08, 0.2)]), ("#2a78d6", "#1baf7a", "#4a3aa7", "#eb6834")):
            a.plot(range(1, 601), line, color=color, lw=2, label=f"крок {comma(rate)}")
            a.plot(int(np.argmax(line)) + 1, max(line), "o", color=color)
            found[rate] = [int(np.argmax(line)) + 1, round(max(line), 4), round(line[-1], 4)]
        facts["trees"] = found
        a.set(xlabel="кількість дерев", ylabel="PR AUC на валідації")
        a.legend(frameon=False, loc="lower right")
        save(fig, "hyperparameter")

        hit = scores["boosting"] >= limit
        failed = test["failure"] == 1
        fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
        by_state = pd.DataFrame({"state": test["state"][failed], "hit": hit[failed]}).groupby("state")["hit"].agg(["size", "sum"])
        a.bar(range(len(by_state)), by_state["size"], color="#eb6834", width=0.6, label="пропущено моделлю")
        a.bar(range(len(by_state)), by_state["sum"], color="#2a78d6", width=0.6, label="знайдено")
        for i, (size, good) in enumerate(by_state.to_numpy()):
            a.text(i, size + 60, f"{comma(good / size * 100, 0)} %", ha="center")
        a.set_xticks(range(len(by_state)), [STATES[int(s)] for s in by_state.index])
        a.set(ylabel="збоїв", xlabel="прихований стан у момент прогнозу", title="Які збої модель знаходить", ylim=(0, 1.28 * by_state["size"].max()))
        a.legend(frameon=False, loc="upper center", ncols=2, fontsize=10)
        facts["state"] = {STATES[int(s)]: [int(v) for v in row] for s, row in zip(by_state.index, by_state.to_numpy())}
        by_kind = pd.DataFrame({"kind": test["kind"], "miss": failed & ~hit, "false": ~failed & hit}).groupby("kind").mean().loc[list(KINDS)] * 100
        place = np.arange(4)
        a = b
        a.bar(place - 0.2, by_kind["miss"], 0.38, color="#eb6834", label="пропущений збій")
        a.bar(place + 0.2, by_kind["false"], 0.38, color="#8a94a0", label="хибна тривога")
        for i, (miss, false) in enumerate(by_kind.to_numpy()):
            a.text(i - 0.2, miss + 0.15, comma(miss, 1), ha="center", fontsize=9)
            a.text(i + 0.2, false + 0.15, comma(false, 1), ha="center", fontsize=9)
        a.set_xticks(place, list(KINDS.values()), fontsize=9.5)
        a.set(ylabel="прогнозів, %", title="Помилки за типом валідатора", ylim=(0, 1.25 * by_kind.max().max()))
        a.legend(frameon=False, loc="upper center", ncols=2, fontsize=10)
        facts["kind"] = by_kind.round(2).to_dict("index")
        save(fig, "errors_state")

        part = test.assign(score=scores["boosting"], hit=hit)
        age = part[(part["failure"] == 1)].copy()
        age["bin"] = pd.cut(age["miss_10"], [-0.01, 0, 0.1, 0.3, 0.6, 1], labels=["0", "до 10", "11–30", "31–60", "61–100"])
        recall = age.groupby("bin", observed=False)["hit"].agg(["mean", "size"])
        alarms = part[part["hit"]].copy()
        alarms["bin"] = pd.cut(alarms["miss_10"], [-0.01, 0, 0.1, 0.3, 0.6, 1], labels=["0", "до 10", "11–30", "31–60", "61–100"])
        exact = alarms.groupby("bin", observed=False)["failure"].agg(["mean", "size"])
        fig, a = plt.subplots(figsize=(8.6, 4))
        a.bar(place := np.arange(5) - 0.2, recall["mean"] * 100, 0.38, color="#2a78d6", label="recall: знайдено збоїв")
        a.bar(np.arange(5) + 0.2, exact["mean"] * 100, 0.38, color="#1baf7a", label="precision: справжніх тривог")
        for i in range(5):
            a.text(i - 0.2, recall["mean"].iloc[i] * 100 + 1.5, f"{comma(recall['mean'].iloc[i] * 100, 0)}\nn={recall['size'].iloc[i]}", ha="center", fontsize=9)
            if exact["size"].iloc[i]:
                a.text(i + 0.2, exact["mean"].iloc[i] * 100 + 1.5, f"{comma(exact['mean'].iloc[i] * 100, 0)}\nn={exact['size'].iloc[i]}", ha="center", fontsize=9)
        a.set_xticks(range(5), recall.index)
        a.set(xlabel="пропусків за останні 10 епох, %", ylabel="%", ylim=(0, 122))
        a.legend(frameon=False, loc="upper left")
        facts["history"] = {"recall": recall.round(4).to_dict("index"), "precision": exact.round(4).to_dict("index")}
        save(fig, "errors_history")

        fig, a = plt.subplots(figsize=(6.4, 4.6))
        for kind in ("logistic", "boosting", "gru"):
            edges = np.quantile(scores[kind], np.linspace(0, 1, 21))
            place = np.clip(np.searchsorted(edges, scores[kind], side="right") - 1, 0, 19)
            a.plot([scores[kind][place == i].mean() for i in range(20)], [y[place == i].mean() for i in range(20)], "o-", color=COLORS[kind], lw=1.6, ms=4, label=f"{NAMES[kind]}, Brier {comma(table.loc[kind, 'Brier'], 4)}")
        a.plot([0, 1], [0, 1], "--", color="#8a94a0", lw=1)
        a.set(xlabel="прогнозована ймовірність", ylabel="справжня частка збоїв", xlim=(0, 0.85), ylim=(0, 0.85))
        a.legend(frameon=False, loc="upper left")
        save(fig, "calibration")

        limits, ref = model.spec["drift_limits"], model.spec["drift"]
        runs = [("без змін", 71, None), ("піри ×0,75", 71, {"peers": (0.75, 0)}), ("затримка ×1,5", 71, {"delay": (1.5, 0)})]
        shown = {"без змін": None, "піри ×0,75": "peers_mean_50", "затримка ×1,5": "delay_mean_50"}
        fig, axes = plt.subplots(1, 2, figsize=(10, 3.9))
        facts["drift"] = {}
        lines = {}
        for name, epochs, table_run in pool.map(drift_run, runs):
            lines[name] = (epochs[4:], pd.DataFrame([measure(table_run[table_run["epoch"].isin(epochs[i - 4:i + 1])], ref) for i in range(4, len(epochs))]))
        for a, name in zip(axes, ("піри ×0,75", "затримка ×1,5")):
            feature = shown[name]
            x, changed = lines[name]
            a.plot(x, lines["без змін"][1][feature], color="#8a94a0", lw=1.8, label="без змін")
            a.plot(x, changed[feature], color="#eb6834", lw=2, label=name)
            a.axhline(limits[feature], color="#c8372d", ls="--", lw=1.2, label="межа сповіщення")
            a.axvline(1600, color="#15202b", lw=1, ls=":")
            a.set(xlabel="епоха", ylabel="PSI", title=feature)
            a.legend(frameon=False, loc="upper left")
            over = x[(changed[feature] > limits[feature]).to_numpy() & (x >= 1600)]
            facts["drift"][name] = int(over[0]) if len(over) else None
        calm = lines["без змін"][1]
        facts["drift"]["хибних раундів без змін"] = [int((calm > pd.Series(limits)).any(axis=1).sum()), len(calm)]
        save(fig, "drift")

        jobs = []
        for seed in TEST:
            m = (test["seed"] == seed).to_numpy()
            jobs.append((seed, {"plain": None, **{k: scores[k][m] for k in NAMES if k != "rule"}, "rule": scores["rule"][m]}))
        gain = pd.DataFrame([r for part in pool.map(reputation, jobs) for r in part], columns=["мережа", "вибір", "пропущені блоки, %"]).pivot(index="мережа", columns="вибір", values="пропущені блоки, %")
        gain.round(4).to_csv(OUT / "effect.csv")
        order = ["plain", *NAMES]
        fig, a = plt.subplots(figsize=(8.6, 4))
        for i, kind in enumerate(order):
            a.bar(i, gain[kind].mean(), color="#c9d0d8" if kind == "plain" else COLORS[kind], width=0.6)
            a.plot(i + np.linspace(-0.16, 0.16, len(gain)), gain[kind], "o", color="#15202b", ms=4, alpha=0.75)
            a.text(i, 0.15, comma(gain[kind].mean()), ha="center", color="#15202b" if kind in ("plain",) else "white", fontweight="bold")
        a.set_xticks(range(len(order)), ["без\nрепутації", *[n.replace(" ", "\n") for n in NAMES.values()]])
        a.set(ylabel="пропущені блоки, %")
        save(fig, "effect")
    (OUT / "figures.json").write_text(json.dumps(facts, ensure_ascii=False, indent=2, default=float) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
