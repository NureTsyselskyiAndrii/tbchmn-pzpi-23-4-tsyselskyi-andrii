from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

from oracle.features import FEATURES, rows
from simulator.features import FAIL_MISSES, HORIZON, STEP, WARMUP
from simulator.network import Config, simulate

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache"
MAIN = 35
TRAIN = (50, 51, 52, 53, 54, 55)
VALID = (56, 57)
TEST = (60, 61, 62, 63, 64)
WINDOW = 64
CHANNELS = ["missed", "assigned", "blocks_missed", "double_signs", "delay", "no_delay", "peers", "no_peers", "client_lag", "client_miss"]


def channels(log: pd.DataFrame, validators: pd.DataFrame) -> np.ndarray:
    count = len(validators)
    wide = lambda name: log[name].to_numpy(dtype=float).reshape(-1, count)
    delay, peers, missed = wide("delay"), wide("peers"), wide("missed")
    client = validators["client"].to_numpy()
    same = np.stack([missed[:, client == c].mean(axis=1) for c in client], axis=1)
    return np.stack([
        missed, wide("assigned"), wide("blocks_missed"), wide("double_signs"),
        np.nan_to_num(np.log(delay)), np.isnan(delay), (np.nan_to_num(peers, nan=55) - 55) / 15, np.isnan(peers),
        np.log1p(wide("client_lag")) / 5, same,
    ], axis=2).astype("float32")


def network(seed: int) -> tuple[pd.DataFrame, np.ndarray]:
    table_path, raw_path = CACHE / f"{seed}.pkl", CACHE / f"{seed}.npy"
    if table_path.exists() and raw_path.exists():
        return pd.read_pickle(table_path), np.load(raw_path)
    log, validators, hidden, _, config = simulate(Config(seed=seed))
    epochs, count = config["epochs"], config["validators"]
    table = rows(log, validators, np.arange(WARMUP - 1, epochs - HORIZON, STEP))
    wide = lambda name: log[name].to_numpy(dtype=float).reshape(epochs, count)
    future = lambda name: np.array([wide(name)[e + 1:e + 1 + HORIZON].sum(axis=0) for e in table["epoch"].unique()]).ravel()
    table["failure"] = ((future("missed") >= FAIL_MISSES) | (future("double_signs") >= 1)).astype(int)
    states = hidden["state"].to_numpy().reshape(epochs, count)
    table["kind"] = hidden["type"].to_numpy()[:count][table["validator"]]
    table["state"] = states[table["epoch"], table["validator"]]
    table["client"] = validators["client"].to_numpy()[table["validator"]]
    table["seed"] = seed
    raw = channels(log, validators)
    CACHE.mkdir(parents=True, exist_ok=True)
    table.to_pickle(table_path)
    np.save(raw_path, raw)
    return table, raw


def load(seeds) -> dict:
    with ProcessPoolExecutor(4) as pool:
        return dict(zip(seeds, pool.map(network, seeds)))


def split(networks: dict) -> dict:
    table = lambda seed: networks[seed][0]
    main = table(MAIN)
    return {
        "навчальна": pd.concat([main[main["epoch"] < 3000 - HORIZON], *map(table, TRAIN)], ignore_index=True),
        "валідаційна": pd.concat([main[(main["epoch"] >= 3000) & (main["epoch"] < 4000 - HORIZON)], *map(table, VALID)], ignore_index=True),
        "тестова": pd.concat([*map(table, TEST)], ignore_index=True),
        "пізніші епохи": main[main["epoch"] >= 4000].reset_index(drop=True),
    }


def sequences(networks: dict, table: pd.DataFrame) -> np.ndarray:
    out = np.empty((len(table), WINDOW, len(CHANNELS)), dtype="float32")
    offsets = np.arange(-WINDOW + 1, 1)
    for seed, part in table.groupby("seed"):
        raw = networks[seed][1]
        out[part.index] = raw[part["epoch"].to_numpy()[:, None] + offsets, part["validator"].to_numpy()[:, None]]
    return out
