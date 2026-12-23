import itertools
import json
import math
import unittest
from pathlib import Path

import numpy as np

from oracle.drift import measure, psi, reference
from oracle.features import FEATURES, at, rows
from oracle.model import Model, wilson
from simulator.network import Config, simulate

ROOT = Path(__file__).resolve().parent.parent
MODEL = Model((ROOT / "models" / "boosting-v1.json").read_bytes())


def small() -> Model:
    tree = lambda f, t, l, r: [[f, t, 1, 1, 2, 0.0], [-1, 0, 0, 0, 0, l], [-1, 0, 0, 0, 0, r]]
    deep = [[0, 0.5, 1, 1, 2, 0.0], [1, 2.0, 0, 3, 4, 0.0], [-1, 0, 0, 0, 0, 0.7], [-1, 0, 0, 0, 0, -0.4], [2, 1.0, 1, 5, 6, 0.0], [-1, 0, 0, 0, 0, 0.1], [-1, 0, 0, 0, 0, 1.3]]
    spec = {"features": ["a", "b", "c"], "base": -1.5, "trees": [tree(1, 0.0, -0.2, 0.9), deep], "background": [[0, 1, 0], [1, 3, 2], [0.2, None, 4]], "calibration": [[0, 0.3, 100, 4], [0.3, 1, 20, 12]], "limits": {"a": [0, 1], "b": [-5, 5], "c": [0, 9]}, "max_missing": 0.2}
    return Model(json.dumps(spec).encode())


class ModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.log, cls.validators, *_ = simulate(Config(seed=91, epochs=700))
        cls.table = rows(cls.log, cls.validators, [399, 599])
        cls.x = cls.table[FEATURES].to_numpy()

    def test_explanation_matches_definition(self):
        model = small()
        x = np.array([[0.1, 2.5, 3.0], [np.nan, -1, 0]])
        base, effects = model.explain(x)
        value = lambda row, chosen: np.mean([model.margin([[row[i] if i in chosen else g[i] for i in range(3)]])[0] for g in model.background])
        for row, effect in zip(x, effects):
            for feature in range(3):
                rest = [i for i in range(3) if i != feature]
                exact = sum(math.factorial(len(s)) * math.factorial(2 - len(s)) / 6 * (value(row, {*s, feature}) - value(row, s)) for k in range(3) for s in itertools.combinations(rest, k))
                self.assertAlmostEqual(effect[feature], exact, places=12)
        self.assertAlmostEqual(base, value(x[0], ()), places=12)

    def test_effects_add_up_to_prediction(self):
        base, effects = MODEL.explain(self.x[:20])
        np.testing.assert_allclose(base + effects.sum(axis=1), MODEL.margin(self.x[:20]), atol=1e-9)

    def test_targets_are_valid_and_reversed(self):
        chance, targets = MODEL.predict(self.x), MODEL.targets(self.x)
        self.assertTrue(all(0 <= t <= 10000 for t in targets))
        self.assertEqual(targets[int(np.argmax(chance))], min(targets))

    def test_normal_input_is_accepted(self):
        self.assertEqual(MODEL.reject(self.x), [])

    def test_strange_input_is_rejected(self):
        for value in (7.0, -0.1, np.inf):
            x = self.x[:5].copy()
            x[2, FEATURES.index("miss_50")] = value
            self.assertEqual(len(MODEL.reject(x)), 1)
        self.assertIn("забагато пропущених значень", MODEL.reject(np.full((3, len(FEATURES)), np.nan)))

    def test_confidence_covers_every_probability(self):
        for chance in np.linspace(0, 1, 201):
            low, high = MODEL.confidence(float(chance))["interval"]
            self.assertTrue(0 <= low <= high <= 1)
        self.assertEqual(wilson(0, 0), [0.0, 1.0])

    def test_features_do_not_see_future(self):
        past = rows(self.log[self.log["epoch"] <= 450], self.validators, [399])
        full = rows(self.log, self.validators, [399])
        np.testing.assert_array_equal(past[FEATURES], full[FEATURES])

    def test_live_features_equal_training_features(self):
        live = at(self.log, self.validators, 599)[FEATURES].to_numpy()
        np.testing.assert_array_equal(live, self.table[self.table["epoch"] == 599][FEATURES].to_numpy())

    def test_drift_is_zero_for_same_data_and_grows_with_shift(self):
        base = reference(self.table, FEATURES)
        self.assertLess(max(measure(self.table, base).values()), 1e-6)
        moved = self.table.assign(peers_mean_50=self.table["peers_mean_50"] - 20)
        self.assertGreater(measure(moved, base)["peers_mean_50"], 1)
        self.assertGreater(psi(np.array([0.5, 0.5]), np.array([0.9, 0.1])), 0.25)


if __name__ == "__main__":
    unittest.main()
