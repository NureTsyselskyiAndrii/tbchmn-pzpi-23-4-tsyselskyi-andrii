import numpy as np
import pandas as pd

from simulator.features import FEATURES as BASE
from simulator.features import WARMUP, history

NEW = ["miss_3", "client_miss_5"]
FEATURES = [name for name in BASE if name != "stake"] + NEW
DIGITS = 5


def enrich(log: pd.DataFrame, validators: pd.DataFrame) -> dict:
    wide, values = history(log, validators)
    missed = wide["missed"].astype(float)
    client = validators.set_index("validator")["client"]
    groups = missed.T.groupby(client)
    others = (groups.transform("sum").T - missed) / (groups.transform("size").T - 1).clip(lower=1)
    values["miss_3"] = missed.rolling(3, min_periods=1).mean()
    values["client_miss_5"] = others.rolling(5, min_periods=1).mean()
    return values


def rows(log: pd.DataFrame, validators: pd.DataFrame, epochs) -> pd.DataFrame:
    values = enrich(log, validators)
    epochs = np.asarray(epochs)
    count = len(validators)
    table = pd.DataFrame({"epoch": np.repeat(epochs, count), "validator": np.tile(validators["validator"].to_numpy(), len(epochs))})
    for name in FEATURES:
        table[name] = np.asarray(values[name], dtype=float)[epochs].ravel().round(DIGITS)
    return table


def at(log: pd.DataFrame, validators: pd.DataFrame, epoch: int) -> pd.DataFrame:
    if epoch < WARMUP - 1:
        raise ValueError(f"Потрібно щонайменше {WARMUP} епох журналу")
    past = log[(log["epoch"] <= epoch) & (log["epoch"] > epoch - 1200)]
    first = int(past["epoch"].min())
    return rows(past, validators, [epoch - first]).assign(epoch=epoch)
