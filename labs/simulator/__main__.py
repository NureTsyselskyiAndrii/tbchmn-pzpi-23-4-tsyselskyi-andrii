import argparse
import hashlib
import json
from pathlib import Path

from .features import FAIL_MISSES, FEATURES, HORIZON, STEP, WARMUP, build
from .network import Config, simulate

parser = argparse.ArgumentParser(prog="simulator")
parser.add_argument("--seed", type=int, default=35)
parser.add_argument("--validators", type=int, default=100)
parser.add_argument("--epochs", type=int, default=5000)
parser.add_argument("--out", type=Path, default=Path("data"))
args = parser.parse_args()

args.out.mkdir(parents=True, exist_ok=True)
log, validators, hidden, incidents, config = simulate(Config(seed=args.seed, validators=args.validators, epochs=args.epochs))
dataset = build(log, validators)
gz = {"method": "gzip", "mtime": 0}
log.to_csv(args.out / "log.csv.gz", index=False, float_format="%.4f", compression=gz)
hidden.to_csv(args.out / "hidden.csv.gz", index=False, compression=gz)
validators.to_csv(args.out / "validators.csv", index=False, lineterminator="\n")
incidents.to_csv(args.out / "incidents.csv", index=False, lineterminator="\n")
dataset.to_csv(args.out / "dataset.csv.gz", index=False, float_format="%.5f", compression=gz)
meta = {
    "config": config, "features": FEATURES,
    "target": {"horizon": HORIZON, "step": STEP, "warmup": WARMUP, "fail_misses": FAIL_MISSES},
    "rows": {"log": len(log), "dataset": len(dataset)}, "failure_share": round(float(dataset["failure"].mean()), 5),
    "sha256": {p: hashlib.sha256((args.out / p).read_bytes()).hexdigest() for p in ("log.csv.gz", "dataset.csv.gz", "validators.csv")},
}
(args.out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8", newline="\n")
print(json.dumps({k: meta[k] for k in ("rows", "failure_share", "sha256")}, indent=2))
