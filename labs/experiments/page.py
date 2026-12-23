import json
import pickle
import subprocess
import sys
import tempfile
from pathlib import Path

import pandas as pd

from tests.chain import Chain

from .load import PORT, Server, environment

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "results"
REPEATS = 10


def main():
    rows = []
    with Chain() as chain:
        for validators in (10, 50, 100, 200):
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
                chain.reset()
                config, store, _ = environment(chain, folder, validators, 1)
                target = Path(folder) / "config.pickle"
                target.write_bytes(pickle.dumps(config))
                with Server("api_app", target, 1, PORT + 9) as server:
                    done = subprocess.run(["node", str(ROOT / "experiments" / "page.mjs"), f"http://127.0.0.1:{server.port}/", str(validators), str(REPEATS)], capture_output=True, text=True, timeout=120)
                    times = json.loads(done.stdout or sys.exit(done.stderr))
                store.db.close()
                rows += [{"валідаторів": validators, "повтор": i + 1, "мс": round(t, 1)} for i, t in enumerate(times)]
                print(validators, sorted(round(t) for t in times), flush=True)
    pd.DataFrame(rows).to_csv(OUT / "page.csv", index=False, lineterminator="\n")


if __name__ == "__main__":
    main()
