import json
import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Config:
    network: str
    rpc_urls: tuple[str, ...]
    browser_rpc: str
    deployment: dict
    abis: dict
    database: Path
    poll: float
    confirmations: int
    telemetry_seed: int

    def address(self, name: str) -> str:
        return self.deployment["contracts"][name]["address"]


def load() -> Config:
    network = os.environ.get("NETWORK", "localhost")
    default = "http://127.0.0.1:8545" if network == "localhost" else "https://ethereum-sepolia-rpc.publicnode.com"
    urls = tuple(u for u in os.environ.get("RPC_URLS", default).split(",") if u)
    path = ROOT / "deployments" / f"{network}.json"
    if not path.exists():
        raise SystemExit(f"Немає {path.name}: спершу розгорніть контракти")
    return Config(
        network=network, rpc_urls=urls, browser_rpc=os.environ.get("BROWSER_RPC_URL", default),
        deployment=json.loads(path.read_text(encoding="utf-8")), abis=json.loads((ROOT / "web" / "abi.json").read_text(encoding="utf-8")),
        database=Path(os.environ.get("DATABASE_PATH", ROOT / "storage" / f"{network}.db")),
        poll=float(os.environ.get("POLL_SECONDS", "3")), confirmations=int(os.environ.get("CONFIRMATIONS", "0" if network == "localhost" else "2")),
        telemetry_seed=int(os.environ.get("TELEMETRY_SEED", "77")),
    )
