import json
from pathlib import Path

import matplotlib
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = Path(__file__).resolve().parent
DATA, FIGURES = HERE / "results", HERE / "figures"
BLUE, ORANGE, GREEN, VIOLET, GREY, INK = "#2a78d6", "#eb6834", "#1baf7a", "#4a3aa7", "#8a94a0", "#3b4350"
MODELS = {"rule": ("Частка пропусків", GREY), "logistic": ("Логістична регресія", GREEN), "boosting": ("Бустинг v1", BLUE), "gru": ("GRU", ORANGE), "v2": ("Бустинг v2", VIOLET)}
plt.rcParams.update({"font.size": 11, "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": "#e3e6ea", "axes.axisbelow": True, "figure.constrained_layout.use": True})
read = lambda name: pd.read_csv(DATA / f"{name}.csv")
comma = lambda v, d=1: f"{v:,.{d}f}".replace(",", " ").replace(".", ",").replace("-", "−")
plain = matplotlib.ticker.FuncFormatter(lambda v, _: f"{v:,.10g}".replace(",", " ").replace(".", ",").replace("-", "−"))


def save(fig, name):
    for axis in fig.axes:
        for side in (axis.xaxis, axis.yaxis):
            if isinstance(side.get_major_formatter(), (matplotlib.ticker.ScalarFormatter, matplotlib.ticker.LogFormatter)):
                side.set_major_formatter(plain)
                side.set_minor_formatter(matplotlib.ticker.NullFormatter())
    fig.savefig(FIGURES / f"{name}.png", dpi=170)
    plt.close(fig)


def spread(axis, x, groups, color, label, style="-"):
    middle, low, high = groups.median(), groups.min(), groups.max()
    axis.plot(x, middle, style, color=color, marker="o", markersize=5, linewidth=2, label=label)
    axis.fill_between(x, low, high, color=color, alpha=0.18, linewidth=0)


def latency():
    names = {"startEpoch": "Початок епохи", "submitReputations": "Запис раунду", "selectProposer": "Вибір автора"}
    fig, axes = plt.subplots(1, 2, figsize=(10, 4))
    for axis, network, title in zip(axes, ("localhost", "sepolia"), ("Локальна мережа", "Sepolia")):
        table = read(f"latency-{network}")
        box = axis.boxplot([table.loc[table["operation"] == k, "seconds"] * (1000 if network == "localhost" else 1) for k in names], tick_labels=names.values(), widths=0.5, patch_artist=True, medianprops={"color": INK, "linewidth": 2}, flierprops={"markersize": 4})
        for patch in box["boxes"]:
            patch.set(facecolor=BLUE, alpha=0.45, edgecolor=BLUE)
        axis.set(title=title, ylabel="Час підтвердження, " + ("мс" if network == "localhost" else "с"), ylim=(0, None))
    save(fig, "latency")


def cycle():
    parts = {"wait_block": ("Блок із подією", GREY), "find_event": ("Пошук події", ORANGE), "compute": ("Дані та модель", BLUE), "send": ("Підпис і надсилання", VIOLET), "confirm": ("Підтвердження раунду", GREEN)}
    fig, axis = plt.subplots(figsize=(10.5, 3))
    for y, network in enumerate(("sepolia", "localhost")):
        table = read(f"latency-{network}").dropna(subset=["total"])
        left = 0
        for name, (label, color) in parts.items():
            value = table[name].mean()
            axis.barh(y, value, left=left, color=color, height=0.55, edgecolor="white", linewidth=1.5, label=label if y == 0 else None)
            if value > 4:
                axis.text(left + value / 2, y, comma(value), ha="center", va="center", color="white", fontweight="bold")
            left += value
        axis.text(left + 0.8, y, f"{comma(left)} с", va="center", color=INK)
    axis.set(yticks=(0, 1), yticklabels=("Sepolia", "Локальна мережа"), xlabel="Середній час від початку епохи до запису раунду, с")
    axis.grid(axis="y", visible=False)
    fig.legend(ncol=5, loc="outside upper center", frameon=False, fontsize=10)
    save(fig, "cycle")


def gas():
    table = read("gas")
    fig, axes = plt.subplots(1, 2, figsize=(10, 4))
    group = table[table["дослід"] == "валідаторів у раунді"].groupby("розмір")["газ"]
    middle = group.median()
    slope, base = np.polyfit(middle.index, middle, 1)
    axes[0].plot(middle.index, middle / 1e6, "o", color=BLUE, label="виміряно")
    axes[0].plot(middle.index, (slope * middle.index + base) / 1e6, color=GREY, linewidth=1.5, label=f"{comma(base / 1000, 0)} тис. + {comma(slope / 1000, 1)} тис. · n")
    axes[0].set(xlabel="Валідаторів у раунді", ylabel="Газ за раунд, млн", ylim=(0, None))
    axes[0].legend(frameon=False)
    for name, label, color in (("вибір деревом", "дерево сум", BLUE), ("вибір проходом", "прохід по списку", ORANGE)):
        part = table[table["дослід"] == name].groupby("розмір")["газ"].median()
        axes[1].plot(part.index, part / 1000, "o-", color=color, linewidth=2, label=label)
    axes[1].set(xlabel="Зареєстрованих валідаторів", ylabel="Газ за вибір автора, тис.", ylim=(0, None))
    axes[1].legend(frameon=False)
    save(fig, "gas")


def load():
    table = read("load")
    lines = {"перегляд, процесів 1": ("перегляд, 1 процес", BLUE), "перегляд, процесів 4": ("перегляд, 4 процеси", GREEN), "перерахунок, процесів 4": ("перерахунок раунду, 4 процеси", VIOLET), "запис, локальний ланцюг": ("запис у контракт", ORANGE)}
    fig, axes = plt.subplots(1, 2, figsize=(10, 4.4))
    for name, (label, color) in lines.items():
        part = table[table["дослід"] == name].groupby("користувачів")
        x = list(part.groups)
        spread(axes[0], x, part["запитів за секунду"], color, label)
        spread(axes[1], x, part["p95, мс"], color, label)
    for axis, label in zip(axes, ("Запитів за секунду", "95-й перцентиль відповіді, мс")):
        axis.set(xscale="log", yscale="log", xlabel="Одночасних користувачів", ylabel=label, xticks=sorted(table["користувачів"].unique()))
    fig.legend(*axes[0].get_legend_handles_labels(), loc="outside upper center", ncol=4, frameon=False, fontsize=10)
    save(fig, "load")


def components():
    middle = read("components").groupby("компонент")["мс"].quantile([0.5, 0.1, 0.9]).unstack().sort_values(0.5)
    fig, axis = plt.subplots(figsize=(9, 3.8))
    axis.barh(middle.index, middle[0.5], color=BLUE, height=0.55)
    axis.errorbar(middle[0.5], middle.index, xerr=[middle[0.5] - middle[0.1], middle[0.9] - middle[0.5]], fmt="none", ecolor=INK, capsize=3)
    for y, value in enumerate(middle[0.5]):
        axis.annotate(comma(value, 2), (max(value, middle[0.9].iloc[y]), y), xytext=(8, 0), textcoords="offset points", va="center")
    axis.set(xscale="log", xlabel="Час одного виклику для 100 валідаторів, мс", xlim=(None, middle[0.9].max() * 3))
    axis.grid(axis="y", visible=False)
    save(fig, "components-time")


def learning():
    table = read("learning")
    fig, axis = plt.subplots(figsize=(8, 4))
    for name in ("logistic", "boosting"):
        part = table[table["модель"] == name].groupby("валідаторів")["PR AUC"]
        spread(axis, list(part.groups), part, MODELS[name][1], MODELS[name][0])
    axis.set(xscale="log", xlabel="Валідаторів у навчальній вибірці", ylabel="PR AUC на тестових мережах", xticks=sorted(table["валідаторів"].unique()))
    axis.legend(frameon=False)
    save(fig, "learning")


def significance():
    table = read("significance").iloc[::-1].reset_index(drop=True)
    names = {"logistic": "регресія", "rule": "правило", "forest": "ліс", "boosting": "бустинг", "gru": "GRU"}
    fig, axis = plt.subplots(figsize=(8, 3.8))
    for y, row in table.iterrows():
        color = GREY if row["від"] <= 0 <= row["до"] else BLUE
        axis.plot((row["від"], row["до"]), (y, y), color=color, linewidth=3)
        axis.plot(row["різниця"], y, "o", color=color, markersize=8)
    axis.axvline(0, color=INK, linewidth=1)
    axis.set(yticks=table.index, yticklabels=[f"{names[a]} − {names[b]}" for a, b in zip(table["перша"], table["друга"])], xlabel="Різниця PR AUC, 95 % інтервал")
    save(fig, "significance")


def robustness():
    table = read("robustness")
    clean = table[table["спотворення"] == "без змін"]
    fig, axes = plt.subplots(2, 3, figsize=(11, 6.6), sharey=True)
    kinds = {"помилкові голоси": ("Помилкові голоси, %", 100), "шум затримки": ("Шум затримки, σ логарифма", 1), "втрачена телеметрія": ("Втрачена телеметрія, %", 100), "застарілі дані": ("Вік даних, епох", 1), "частіші збої": ("Частота збоїв, разів", 1)}
    for axis, (kind, (label, scale)) in zip(axes.flat, kinds.items()):
        part = table[table["спотворення"] == kind]
        levels = part["рівень"].astype(float)
        start = 1.0 if kind == "частіші збої" else 0.0
        for name, (title, color) in MODELS.items():
            mine = part[part["модель"] == name].assign(x=levels * scale)
            mine = pd.concat([clean[clean["модель"] == name].assign(x=start * scale), mine]).sort_values("x").groupby("x")["PR AUC"]
            spread(axis, list(mine.groups), mine, color, title, "--" if name == "v2" else "-")
        axis.set(xlabel=label, ylabel="PR AUC" if axis in axes[:, 0] else "")
    part = pd.concat([clean, table[table["спотворення"] == "підробка"]])
    order = {"0": "немає", "затримка": "затримка", "затримка і піри": "+ піри", "усе": "усе"}
    for name, (title, color) in MODELS.items():
        mine = part[part["модель"] == name].assign(x=lambda t: t["рівень"].astype(str).map({k: i for i, k in enumerate(order)})).groupby("x")["PR AUC"]
        spread(axes[1, 2], list(mine.groups), mine, color, title, "--" if name == "v2" else "-")
    axes[1, 2].set(xticks=range(4), xlabel="Підроблена телеметрія")
    axes[1, 2].set_xticks(range(4), order.values())
    fig.legend(*axes[0, 0].get_legend_handles_labels(), loc="outside upper center", ncol=5, frameon=False)
    save(fig, "robustness")


def adversarial():
    table = read("adversarial")
    names = {"boosting": ("Бустинг v1", BLUE), "v2": ("Бустинг v2", VIOLET), "максимум двох": ("Дві моделі, максимум", GREEN)}
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.9))
    for axis, (key, label) in zip(axes, (("recall", "Знайдених збоїв"), ("репутація збійних", "Середня репутація збійних"))):
        for name, (title, color) in names.items():
            part = table[table["модель"] == name]
            for _, row in part.iterrows():
                axis.plot((0, 1), (row[f"{key} до"], row[f"{key} після"]), color=color, alpha=0.25, linewidth=1)
            axis.plot((0, 1), (part[f"{key} до"].mean(), part[f"{key} після"].mean()), "o-", color=color, linewidth=2.5, label=title)
        axis.set(ylabel=label, xlim=(-0.25, 1.25))
        axis.set_xticks((0, 1), ("справжня телеметрія", "підібрана телеметрія"))
    axes[0].legend(frameon=False)
    save(fig, "adversarial")


def versions():
    table = read("versions-chain")
    fig, axis = plt.subplots(figsize=(9, 4))
    values, labels, colors = [], [], []
    for forged, word in ((False, "справжня"), (True, "підроблена")):
        for version, color in (("v1", BLUE), ("v2", VIOLET)):
            part = table[(table["підробка"] == forged) & (table["версія"] == version) & (table["пропусків далі"] >= 5)]
            values.append(part["репутація"])
            labels.append(f"{version}\n{word}")
            colors.append(color)
    box = axis.boxplot(values, tick_labels=labels, widths=0.5, patch_artist=True, medianprops={"color": INK, "linewidth": 2}, showmeans=True, meanprops={"marker": "D", "markerfacecolor": "white", "markeredgecolor": INK, "markersize": 6})
    for patch, color in zip(box["boxes"], colors):
        patch.set(facecolor=color, alpha=0.45, edgecolor=color)
    axis.set(ylabel="Репутація в контракті перед збоєм", xlabel="Версія моделі та телеметрія")
    save(fig, "versions")


def grinding():
    table = read("grinding")
    fig, axis = plt.subplots(figsize=(8, 3.6))
    axis.bar(table["спроба"], table["добавка, gwei"], color=ORANGE, width=0.65)
    axis.set(xlabel="Спроба", ylabel="Добавка до стейку, gwei", xticks=table["спроба"])
    axis.grid(axis="x", visible=False)
    save(fig, "grinding")


def failures():
    fig, axis = plt.subplots(figsize=(10, 4.2))
    tables = {"до виправлень": (read("failures-before"), GREY), "після виправлень": (read("failures"), BLUE)}
    names = list(tables["після виправлень"][0]["відмова"].unique())[::-1]
    for shift, (label, (table, color)) in zip((0.2, -0.2), tables.items()):
        for y, name in enumerate(names):
            part = table[table["відмова"] == name]
            value = part["відновлення, с"].median()
            lost = int((part["очікувано раундів"] - part["записано раундів"]).sum())
            axis.barh(y + shift, 0 if lost else value, height=0.36, color=color, label=label if y == 0 else None)
            axis.text((0 if lost else value) + 0.4, y + shift, "не відновився" if lost else comma(value), va="center", color="#b3261e" if lost else INK, fontsize=10)
    axis.set(yticks=range(len(names)), yticklabels=names, xlabel="Час від відновлення роботи до запису раунду, с", xlim=(0, 45))
    axis.grid(axis="y", visible=False)
    axis.legend(*[v[::-1] for v in axis.get_legend_handles_labels()], frameon=False, loc="lower right")
    save(fig, "failures")


def compare():
    table = read("compare")
    order = list(table["операція"].unique())[::-1]
    fig, axis = plt.subplots(figsize=(9.5, 4.6))
    for shift, (name, color, label) in zip((0.2, -0.2), (("без блокчейну", GREY, "сервер і SQLite"), ("смартконтракти, локальна мережа", BLUE, "контракти, локальна мережа"))):
        part = table[table["система"] == name].groupby("операція")["мс"]
        middle, low, high = (x.reindex(order) for x in (part.median(), part.quantile(0.1), part.quantile(0.9)))
        axis.barh(np.arange(len(order)) + shift, middle, height=0.36, color=color, label=label, xerr=[middle - low, high - middle], error_kw={"ecolor": INK, "capsize": 2, "elinewidth": 1})
    axis.set(yticks=range(len(order)), yticklabels=order, xlabel="Час операції, мс (медіана, 10–90 %)")
    axis.grid(axis="y", visible=False)
    axis.legend(*[v[::-1] for v in axis.get_legend_handles_labels()], frameon=False)
    save(fig, "compare")


def throughput():
    table = read("load")
    fig, axes = plt.subplots(1, 2, figsize=(10, 4))
    for axis, title, pairs in zip(axes, ("Читання", "Запис"), ((("перегляд, без блокчейну", "сервер і SQLite", GREY), ("перегляд, процесів 1", "API системи", BLUE)), (("запис, без блокчейну", "сервер і SQLite", GREY), ("запис, локальний ланцюг", "контракт", BLUE)))):
        for name, label, color in pairs:
            part = table[table["дослід"] == name].groupby("користувачів")["запитів за секунду"]
            spread(axis, list(part.groups), part, color, label)
        axis.set(title=title, xscale="log", ylim=(0, None), xlabel="Одночасних користувачів", ylabel="Запитів за секунду", xticks=list(part.groups))
        axis.legend(frameon=False)
    save(fig, "throughput")


def costs():
    table = read("costs").groupby("мережа", sort=False)["за місяць, $"].sum()
    fig, axis = plt.subplots(figsize=(8, 2.8))
    axis.barh(table.index[::-1], table.to_numpy()[::-1], color=BLUE, height=0.5)
    for y, value in enumerate(table.to_numpy()[::-1]):
        axis.text(value * 1.15, y, f"{comma(value, 2 if value < 10 else 0)} $", va="center")
    axis.set(xscale="log", xlabel="Вартість 1000 операцій на добу протягом місяця, $", xlim=(0.1, table.max() * 5))
    axis.grid(axis="y", visible=False)
    save(fig, "costs")


def page():
    part = read("page")
    groups = part.groupby("валідаторів")["мс"]
    fig, axis = plt.subplots(figsize=(8, 3.6))
    axis.boxplot([g / 1000 for _, g in groups], tick_labels=[str(k) for k in groups.groups], widths=0.45, patch_artist=True, boxprops={"facecolor": BLUE, "alpha": 0.45, "edgecolor": BLUE}, medianprops={"color": INK, "linewidth": 2})
    axis.axhline(2, color=ORANGE, linewidth=1.5, linestyle="--")
    axis.text(0.55, 2.04, "вимога N9: 2 с", color=INK)
    axis.set(xlabel="Валідаторів на екрані", ylabel="Час до появи таблиці, с", ylim=(0, 2.4))
    save(fig, "page")


if __name__ == "__main__":
    FIGURES.mkdir(exist_ok=True)
    for draw in (latency, cycle, gas, load, components, learning, significance, robustness, adversarial, versions, grinding, failures, compare, throughput, costs, page):
        draw()
        print(draw.__name__)
