import argparse
import json

from . import config as settings
from .store import Store


def main() -> None:
    parser = argparse.ArgumentParser(prog="oracle.demo", description="Збої для перевірки системи")
    parser.add_argument("action", choices=("tamper", "restore", "fault", "clear"))
    parser.add_argument("--round", type=int, default=1)
    parser.add_argument("--id", type=int, default=3)
    parser.add_argument("--feature", default="miss_50")
    parser.add_argument("--value", type=float, default=7)
    args = parser.parse_args()
    store = Store(settings.load().database)
    if args.action == "fault":
        store.save("fault", {"id": args.id, "feature": args.feature, "value": args.value})
    elif args.action == "clear":
        store.save("fault", None)
    else:
        digest = store.one("SELECT input_hash FROM rounds WHERE round = ?", args.round)["input_hash"]
        if args.action == "tamper":
            original = store.get(digest)
            store.save(f"copy-{args.round}", original.decode())
            data = json.loads(original)
            next(v for v in data["validators"] if v["id"] == args.id)["values"][data["features"].index(args.feature)] = 0.0
            store.run("UPDATE files SET content = ? WHERE hash = ?", json.dumps(data, ensure_ascii=False, indent=1).encode(), digest)
        else:
            store.run("UPDATE files SET content = ? WHERE hash = ?", store.value(f"copy-{args.round}").encode(), digest)
    print("Готово")


if __name__ == "__main__":
    main()
