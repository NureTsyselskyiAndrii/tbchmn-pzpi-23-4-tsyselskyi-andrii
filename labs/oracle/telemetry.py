from functools import lru_cache

import pandas as pd

from simulator.features import STEP, WARMUP
from simulator.network import Config, simulate

from .features import FEATURES, at, rows

DEMO = ("reliable", "reliable", "unstable", "malicious", "degrading")
WINDOW = 5


@lru_cache(maxsize=2)
def source(seed: int):
    log, validators, hidden, _, config = simulate(Config(seed=seed))
    kinds = hidden["type"].to_numpy()[:len(validators)]
    return log, validators, kinds, config["epochs"]


class Feed:
    def __init__(self, seed: int, fault=lambda: None):
        self.seed = seed
        self.fault = fault
        self.log, self.validators, kinds, self.epochs = source(seed)
        free = list(range(len(self.validators)))
        order = []
        for kind in DEMO:
            pick = next(v for v in free if kinds[v] == kind)
            free.remove(pick)
            order.append(pick)
        self.order = order + free

    def epoch_of(self, round_number: int) -> int:
        steps = (self.epochs - WARMUP) // STEP
        return WARMUP - 1 + STEP * ((round_number + 30) % steps)

    def subject(self, chain_id: int) -> int:
        return self.order[(chain_id - 1) % len(self.order)]

    def snapshot(self, round_number: int, ids: list[int]) -> tuple[int, pd.DataFrame, pd.DataFrame]:
        epoch = self.epoch_of(round_number)
        table = at(self.log, self.validators, epoch).set_index("validator")
        mine = table.loc[[self.subject(i) for i in ids], FEATURES].reset_index(drop=True)
        fault = self.fault()
        if fault:
            mine.loc[ids.index(fault["id"]), fault["feature"]] = fault["value"]
        first = max(WARMUP - 1, epoch - STEP * (WINDOW - 1))
        past = self.log[self.log["epoch"] <= epoch]
        return epoch, mine, rows(past, self.validators, range(first, epoch + 1, STEP))
