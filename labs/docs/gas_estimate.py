import json
import math
import sys
from pathlib import Path

BASE, NEW, UPDATE, READ, WARM, CALL = 21000, 22100, 5000, 2100, 100, 2600
VALIDATORS, ROUND_EPOCHS, EPOCH_MINUTES = 100, 20, 6.4
GWEI, ETH_USD = 1, 3000


def event(topics, size):
    return 375 + 375 * topics + 8 * size


def words(count, used):
    return count * 32 * 4 + used * 12


def tree(n=VALIDATORS):
    return (math.ceil(math.log2(n)) + 1) * UPDATE


def round_gas(n):
    data = words(9 + 2 * n, 70 + 3 * n)
    parents = sum(max(1, math.ceil(n / 2 ** k)) for k in range(1, 8))
    leaves = n * (READ + UPDATE) + n * UPDATE
    nodes = parents * UPDATE + max(0, n * 7 - parents) * 2 * WARM
    logs = n * (event(3, 96) + event(2, 32)) + event(4, 32)
    return BASE + data + 3 * NEW + UPDATE + 2 * READ + leaves + nodes + logs


ops = {
    "register": BASE + words(1, 20) + 4 * NEW + UPDATE + CALL + tree() + event(3, 64) + event(2, 64) + event(2, 32),
    "requestExit": BASE + words(1, 1) + READ + 2 * UPDATE + CALL + tree() + UPDATE + event(2, 32) + event(2, 64) + event(2, 32),
    "withdraw": BASE + words(1, 1) + READ + 2 * UPDATE + CALL + 6700 + event(3, 32) + event(2, 64),
    "startEpoch": BASE + READ + NEW + UPDATE + event(2, 32),
    "selectProposer": BASE + words(1, 1) + 2 * READ + 7 * READ + NEW + event(4, 0),
    "submitReputations": round_gas(VALIDATORS),
    "reportDoubleSign": BASE + words(17, 210) + 2 * 3500 + 5 * NEW + UPDATE + 2 * CALL + 2 * READ + UPDATE + CALL + tree() + UPDATE + event(4, 32) + event(2, 64) + event(2, 32),
    "appeal": BASE + words(5, 62) + READ + CALL + READ + UPDATE + 3 * NEW + event(2, 128),
    "finalize": BASE + words(1, 1) + 2 * READ + UPDATE + CALL + READ + 2 * UPDATE + 2 * (CALL + 6700) + event(3, 64) + event(3, 64) + event(2, 64),
}
usd = GWEI * 1e-9 * ETH_USD
rounds_month = 30 * 24 * 60 / EPOCH_MINUTES / ROUND_EPOCHS
result = {
    "operations": {k: {"gas": round(v, -2), "usd": round(v * usd, 2)} for k, v in ops.items()},
    "rounds_month": round(rounds_month, 1),
    "oracle_month_gas": round(ops["submitReputations"] * rounds_month),
    "oracle_month_usd": round(ops["submitReputations"] * rounds_month * usd),
    "log_onchain_gas": 500000 * NEW,
    "log_onchain_usd": round(500000 * NEW * usd),
    "rounds_onchain_gas": 240 * 3 * NEW,
    "rounds_onchain_usd": round(240 * 3 * NEW * usd, 2),
}
Path(sys.argv[1] if len(sys.argv) > 1 else "data/gas_estimate.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
print(json.dumps(result, indent=2))
