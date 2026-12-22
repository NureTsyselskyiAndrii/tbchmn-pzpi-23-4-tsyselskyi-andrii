import unittest

import numpy as np
import pandas as pd

from simulator.features import FAIL_MISSES, FEATURES, HORIZON, STEP, WARMUP, build
from simulator.network import TYPES, Config, simulate

CONFIG = Config(epochs=1200, seed=7)


class Simulator(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.log, cls.validators, cls.hidden, cls.incidents, _ = simulate(CONFIG)
        cls.data = build(cls.log, cls.validators)

    def test_same_seed_gives_same_log(self):
        pd.testing.assert_frame_equal(self.log, simulate(CONFIG)[0])

    def test_other_seed_gives_other_log(self):
        self.assertFalse(self.log.equals(simulate(Config(epochs=1200, seed=8))[0]))

    def test_shape_and_types(self):
        self.assertEqual(len(self.log), CONFIG.validators * CONFIG.epochs)
        self.assertEqual(set(self.hidden["type"]), set(TYPES))
        self.assertTrue((self.log.groupby("epoch")["assigned"].sum() == CONFIG.slots).all())

    def test_delay_is_missing_exactly_when_vote_is_missed(self):
        self.assertTrue((self.log["delay"].isna() == (self.log["missed"] == 1)).all())

    def test_only_malicious_sign_twice(self):
        signed = self.log.loc[self.log["double_signs"] > 0, "validator"]
        kinds = self.hidden.drop_duplicates("validator").set_index("validator")["type"]
        self.assertEqual(set(kinds[signed]), {"malicious"})

    def test_blocks_are_proportional_to_stake(self):
        blocks = self.log.groupby("validator")["assigned"].sum()
        stake = self.validators["stake"]
        self.assertLess(np.abs(blocks / blocks.sum() - stake / stake.sum()).max(), 0.005)

    def test_features_do_not_see_the_future(self):
        cut = 799
        past = build(self.log[self.log["epoch"] <= cut + HORIZON], self.validators)
        full = self.data[self.data["epoch"] <= cut].reset_index(drop=True)
        pd.testing.assert_frame_equal(past[past["epoch"] <= cut].reset_index(drop=True), full)
        changed = self.log.copy()
        later = changed["epoch"] > cut
        changed.loc[later, ["missed", "double_signs", "blocks_missed"]] = 1
        changed.loc[later, ["delay", "peers"]] = 99.0
        same = build(changed, self.validators)
        pd.testing.assert_frame_equal(same.loc[same["epoch"] <= cut, FEATURES], self.data.loc[self.data["epoch"] <= cut, FEATURES])

    def test_label_matches_direct_count(self):
        for _, row in self.data.sample(60, random_state=1).iterrows():
            ahead = self.log[(self.log["validator"] == row["validator"]) & self.log["epoch"].between(row["epoch"] + 1, row["epoch"] + HORIZON)]
            self.assertEqual(len(ahead), HORIZON)
            self.assertEqual(row["failure"], int(ahead["missed"].sum() >= FAIL_MISSES or ahead["double_signs"].sum() > 0))

    def test_windows_match_direct_count(self):
        for _, row in self.data.sample(40, random_state=2).iterrows():
            past = self.log[(self.log["validator"] == row["validator"]) & (self.log["epoch"] <= row["epoch"])]
            self.assertAlmostEqual(row["miss_50"], past.tail(50)["missed"].mean())
            self.assertEqual(row["double_signs_200"], past.tail(200)["double_signs"].sum())

    def test_hidden_columns_are_not_features(self):
        self.assertFalse({"type", "state", "validator", "future_misses", "future_double_signs", "failure"} & set(FEATURES))
        self.assertEqual(self.data["epoch"].min(), WARMUP - 1)
        self.assertEqual(self.data["epoch"].drop_duplicates().diff().max(), STEP)


if __name__ == "__main__":
    unittest.main()
