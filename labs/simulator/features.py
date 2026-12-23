import numpy as np
import pandas as pd

STEP, HORIZON, WARMUP = 20, 20, 200
FAIL_MISSES = 5
FEATURES = [
    "miss_10", "miss_50", "miss_200", "miss_trend", "longest_miss_50", "since_miss",
    "block_miss_200", "double_signs_200", "since_double_sign",
    "delay_mean_50", "delay_std_50", "delay_trend", "peers_mean_50", "peers_trend",
    "client_lag", "stake", "operator_miss_50",
]


def _since(event):
    index = np.arange(event.shape[0])[:, None]
    last = np.maximum.accumulate(np.where(event > 0, index, -1), axis=0)
    return np.where(last < 0, WARMUP * 5, np.minimum(index - last, WARMUP * 5))


def history(log: pd.DataFrame, validators: pd.DataFrame) -> tuple[dict, dict]:
    wide = {c: log.pivot(index="epoch", columns="validator", values=c) for c in ["missed", "assigned", "blocks_missed", "double_signs", "delay", "peers", "client_lag"]}
    epochs, n = wide["missed"].shape
    mean = lambda name, w: wide[name].rolling(w, min_periods=max(1, w // 10)).mean()
    total = lambda name, w: wide[name].rolling(w, min_periods=1).sum()
    miss_10, miss_50, miss_200 = (mean("missed", w) for w in (10, 50, 200))
    assigned = total("assigned", 200)
    raw = wide["missed"].to_numpy()
    operator = validators.set_index("validator")["operator"]
    return wide, {
        "miss_10": miss_10, "miss_50": miss_50, "miss_200": miss_200, "miss_trend": miss_10 - miss_200,
        "longest_miss_50": _longest(raw), "since_miss": _since(raw),
        "block_miss_200": total("blocks_missed", 200) / assigned.where(assigned > 0),
        "double_signs_200": total("double_signs", 200), "since_double_sign": _since(wide["double_signs"].to_numpy()),
        "delay_mean_50": mean("delay", 50), "delay_std_50": wide["delay"].rolling(50, min_periods=5).std(),
        "delay_trend": mean("delay", 10) / mean("delay", 200),
        "peers_mean_50": mean("peers", 50), "peers_trend": mean("peers", 10) - mean("peers", 200),
        "client_lag": wide["client_lag"],
        "stake": np.tile(validators["stake"].to_numpy(), (epochs, 1)),
        "operator_miss_50": miss_50.T.groupby(operator).transform("mean").T,
    }


def build(log: pd.DataFrame, validators: pd.DataFrame) -> pd.DataFrame:
    wide, values = history(log, validators)
    epochs, n = wide["missed"].shape
    operator = validators.set_index("validator")["operator"]
    ahead = lambda name: wide[name][::-1].rolling(HORIZON, min_periods=HORIZON).sum()[::-1].shift(-1)
    misses, signs = ahead("missed"), ahead("double_signs")
    label = ((misses >= FAIL_MISSES) | (signs >= 1)).to_numpy()
    rows = np.arange(WARMUP - 1, epochs - HORIZON, STEP)
    out = pd.DataFrame({"epoch": np.repeat(rows, n), "validator": np.tile(np.arange(n), len(rows))})
    out["operator"] = operator.to_numpy()[out["validator"]]
    for name in FEATURES:
        out[name] = np.asarray(values[name], dtype=float)[rows].ravel()
    out["future_misses"] = misses.to_numpy()[rows].ravel().astype(int)
    out["future_double_signs"] = signs.to_numpy()[rows].ravel().astype(int)
    out["failure"] = label[rows].ravel().astype(int)
    return out


def _longest(event, window=50):
    current = np.zeros(event.shape[1])
    runs = np.zeros(event.shape)
    for i, row in enumerate(event):
        current = np.where(row > 0, current + 1, 0)
        runs[i] = current
    return pd.DataFrame(runs).rolling(window, min_periods=1).max().clip(upper=window).to_numpy()
