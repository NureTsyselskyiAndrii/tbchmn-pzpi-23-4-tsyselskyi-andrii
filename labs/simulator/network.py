from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

OK, DEGRADED, OFFLINE, ATTACK = range(4)
TYPES = ("reliable", "unstable", "degrading", "malicious")


@dataclass(frozen=True)
class Config:
    validators: int = 100
    operators: int = 40
    epochs: int = 5000
    slots: int = 32
    shares: tuple = (0.55, 0.20, 0.15, 0.10)
    release_every: int = 400
    incidents: int = 6
    operator_outage: float = 0.00015
    telemetry_loss: float = 0.03
    seed: int = 35


TO_DEGRADED = np.array([0.0008, 0.0080, 0.0010, 0.0012])
TO_OFFLINE = np.array([0.0004, 0.0020, 0.0005, 0.0005])
DEGRADED_TO_OFFLINE = np.array([0.03, 0.06, 0.05, 0.03])
DEGRADED_TO_OK = np.array([0.08, 0.05, 0.04, 0.08])
OFFLINE_TO_OK = np.array([0.15, 0.06, 0.08, 0.12])
UPDATE_CHANCE = np.array([0.02, 0.005, 0.004, 0.015])
ATTACK_START, ATTACK_END = 0.002, 0.05
MISS = np.array([0.004, 0.08, 1.0, 0.10])
MISS_BLOCK = np.array([0.006, 0.12, 1.0, 0.50])
DELAY = np.array([0.6, 1.5, np.nan, 0.9])
PEERS = np.array([60, 38, np.nan, 52])
DOUBLE_SIGN = 0.25


def simulate(config: Config = Config()):
    rng = np.random.default_rng(config.seed)
    n = config.validators
    kind = rng.permutation(np.repeat(np.arange(4), np.round(np.array(config.shares) * n).astype(int)))
    operator = np.concatenate([np.arange(config.operators), rng.integers(0, config.operators, n - config.operators)])
    stake = np.round(32 * (1 + rng.pareto(2.2, n)), 2).clip(32, 640)
    base_delay = rng.lognormal(0, 0.25, n)
    base_peers = rng.normal(0, 6, n)
    state = np.zeros(n, dtype=int)
    wear = np.zeros(n)
    wear_speed = np.where(kind == 2, rng.uniform(1 / 2500, 1 / 900, n), 0)
    lag = np.zeros(n)
    incident_start = np.sort(rng.integers(100, config.epochs - 100, config.incidents))
    incident_length = rng.integers(5, 40, config.incidents)
    incident_power = rng.uniform(0.10, 0.45, config.incidents)
    client = rng.choice(3, n, p=[0.5, 0.3, 0.2])
    incident_client = rng.choice(3, config.incidents, p=[0.5, 0.3, 0.2])
    probability = stake / stake.sum()
    frames, truth = [], []

    for epoch in range(config.epochs):
        lag = np.where(lag > 0, lag + 1, 0)
        if epoch and epoch % config.release_every == 0:
            lag = np.maximum(lag, 1)
        lag = np.where(rng.random(n) < UPDATE_CHANCE[kind], 0, lag)
        wear = np.minimum(1, wear + wear_speed)
        wear = np.where(rng.random(n) < np.where(kind == 2, 0.0004, 0), 0, wear)

        risk = (1 + 14 * wear) * (1 + lag / 300)
        r = rng.random(n)
        was = state.copy()
        to_offline = TO_OFFLINE[kind] * risk
        to_degraded = to_offline + TO_DEGRADED[kind] * risk
        to_attack = to_degraded + np.where(kind == 3, ATTACK_START, 0)
        ok = was == OK
        state = np.where(ok & (r < to_offline), OFFLINE, state)
        state = np.where(ok & (r >= to_offline) & (r < to_degraded), DEGRADED, state)
        state = np.where(ok & (r >= to_degraded) & (r < to_attack), ATTACK, state)
        bad = was == DEGRADED
        state = np.where(bad & (r < DEGRADED_TO_OFFLINE[kind]), OFFLINE, state)
        state = np.where(bad & (r > 1 - DEGRADED_TO_OK[kind]), OK, state)
        state = np.where((was == OFFLINE) & (r < OFFLINE_TO_OK[kind]), OK, state)
        state = np.where((was == ATTACK) & (r < ATTACK_END), OK, state)
        failed = np.flatnonzero(rng.random(config.operators) < config.operator_outage)
        state = np.where(np.isin(operator, failed), OFFLINE, state)

        extra = np.zeros(n)
        for start, length, power, target in zip(incident_start, incident_length, incident_power, incident_client):
            if start <= epoch < start + length:
                extra = np.maximum(extra, np.where(client == target, power, power / 5))

        missed = rng.random(n) < np.maximum(MISS[state], extra)
        assigned = rng.multinomial(config.slots, probability)
        blocks_missed = rng.binomial(assigned, np.maximum(MISS_BLOCK[state], extra))
        double_signs = rng.binomial(assigned - blocks_missed, np.where(state == ATTACK, DOUBLE_SIGN, 0))
        delay = DELAY[state] * base_delay * rng.lognormal(0, 0.45, n) * (1 + 2 * extra)
        delay = np.where(missed, np.nan, delay)
        peers = np.round(PEERS[state] + base_peers + rng.normal(0, 5, n)).clip(1, 120)
        peers = np.where(rng.random(n) < config.telemetry_loss, np.nan, peers)

        frames.append(np.column_stack([np.full(n, epoch), np.arange(n), missed, assigned, blocks_missed, double_signs, delay, peers, lag]))
        truth.append(np.column_stack([np.full(n, epoch), np.arange(n), state]))

    log = pd.DataFrame(np.vstack(frames), columns=["epoch", "validator", "missed", "assigned", "blocks_missed", "double_signs", "delay", "peers", "client_lag"])
    whole = ["epoch", "validator", "missed", "assigned", "blocks_missed", "double_signs", "client_lag"]
    log[whole] = log[whole].astype("int32")
    validators = pd.DataFrame({"validator": np.arange(n), "operator": operator, "stake": stake, "client": client})
    hidden = pd.DataFrame(np.vstack(truth), columns=["epoch", "validator", "state"]).astype("int32")
    hidden["type"] = np.array(TYPES)[kind][hidden["validator"]]
    incidents = pd.DataFrame({"start": incident_start, "length": incident_length, "power": incident_power.round(3), "client": incident_client})
    return log, validators, hidden, incidents, asdict(config)
