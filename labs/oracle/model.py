import hashlib
import json
from math import factorial

import numpy as np

SCALE = 10_000


def sha256(content: bytes) -> str:
    return "0x" + hashlib.sha256(content).hexdigest()


class Model:
    def __init__(self, content: bytes):
        self.hash = sha256(content)
        self.spec = json.loads(content)
        self.features = self.spec["features"]
        self.base = self.spec["base"]
        self.background = np.array([[np.nan if v is None else v for v in row] for row in self.spec["background"]], dtype=float)
        self.leaves = [leaf for tree in self.spec["trees"] for leaf in self._leaves(tree, 0, ())]

    def _leaves(self, tree, node, path):
        feature, threshold, missing_left, left, right, value = tree[node]
        if feature < 0:
            yield path, value
            return
        yield from self._leaves(tree, left, path + ((feature, threshold, bool(missing_left), True),))
        yield from self._leaves(tree, right, path + ((feature, threshold, bool(missing_left), False),))

    @staticmethod
    def _follows(x, step):
        feature, threshold, missing_left, left = step
        column = x[:, feature]
        return np.where(np.isnan(column), missing_left, column <= threshold) == left

    def margin(self, x) -> np.ndarray:
        x = np.asarray(x, dtype=float)
        total = np.full(len(x), self.base)
        for path, value in self.leaves:
            hit = np.ones(len(x), bool)
            for step in path:
                hit &= self._follows(x, step)
            total += value * hit
        return total

    def predict(self, x) -> np.ndarray:
        return 1 / (1 + np.exp(-self.margin(x)))

    def targets(self, x) -> list[int]:
        return [int(v) for v in np.floor((1 - self.predict(x)) * SCALE + 0.5)]

    def explain(self, x) -> tuple[float, np.ndarray]:
        x = np.asarray(x, dtype=float)
        ground = self.background
        result = np.zeros((len(x), len(self.features)))
        for path, value in self.leaves:
            names = sorted({step[0] for step in path})
            mine = np.ones((len(names), len(x)), bool)
            other = np.ones((len(names), len(ground)), bool)
            for step in path:
                i = names.index(step[0])
                mine[i] &= self._follows(x, step)
                other[i] &= self._follows(ground, step)
            need = mine[:, :, None] & ~other[:, None, :]
            avoid = ~mine[:, :, None] & other[:, None, :]
            alive = (mine[:, :, None] | other[:, None, :]).all(axis=0)
            a, b = need.sum(axis=0), avoid.sum(axis=0)
            plus = np.array([[factorial(i - 1) * factorial(j) / factorial(i + j) if i else 0 for j in range(len(names) + 1)] for i in range(len(names) + 1)])
            minus = np.array([[factorial(i) * factorial(j - 1) / factorial(i + j) if j else 0 for j in range(len(names) + 1)] for i in range(len(names) + 1)])
            up, down = value * plus[a, b] * alive, value * minus[a, b] * alive
            for i, feature in enumerate(names):
                result[:, feature] += (up * need[i] - down * avoid[i]).mean(axis=1)
        return float(self.margin(ground).mean()), result

    def confidence(self, probability: float) -> dict:
        for low, high, count, failed in self.spec["calibration"]:
            if low <= probability < high or (high == 1 and probability == 1):
                return {"from": low, "to": high, "similar": count, "failed": failed, "interval": wilson(failed, count)}
        raise ValueError("Імовірність поза межами від 0 до 1")

    def reject(self, x) -> list[str]:
        x = np.asarray(x, dtype=float)
        problems = []
        for i, name in enumerate(self.features):
            low, high = self.spec["limits"][name]
            column = x[:, i]
            if np.isinf(column).any() or (column < low).any() or (column > high).any():
                problems.append(f"{name}: значення поза межами від {low:g} до {high:g}")
        if np.isnan(x).mean() > self.spec["max_missing"]:
            problems.append("забагато пропущених значень")
        return problems


def wilson(failed: int, count: int, z: float = 1.96) -> list[float]:
    if not count:
        return [0.0, 1.0]
    share = failed / count
    middle = (share + z * z / (2 * count)) / (1 + z * z / count)
    half = z * np.sqrt(share * (1 - share) / count + z * z / (4 * count * count)) / (1 + z * z / count)
    return [round(float(max(0, middle - half)), 4), round(float(min(1, middle + half)), 4)]


def trees_of(boosting) -> list:
    out = []
    for (tree,) in boosting._predictors:
        out.append([[-1 if n["is_leaf"] else int(n["feature_idx"]), 0.0 if n["is_leaf"] else float(n["num_threshold"]), int(n["missing_go_to_left"]), int(n["left"]), int(n["right"]), float(n["value"])] for n in tree.nodes])
    return out
