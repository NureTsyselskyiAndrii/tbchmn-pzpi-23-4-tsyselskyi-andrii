import numpy as np


def edges_of(values, bins: int = 10) -> list[float]:
    values = np.asarray(values, dtype=float)
    return [float(v) for v in np.unique(np.nanquantile(values, np.linspace(0, 1, bins + 1)[1:-1]))]


def shares(values, edges) -> np.ndarray:
    values = np.asarray(values, dtype=float)
    known = values[~np.isnan(values)]
    counts = np.bincount(np.searchsorted(edges, known, side="left"), minlength=len(edges) + 1)
    return np.append(counts, len(values) - len(known)) / max(1, len(values))


def psi(expected, actual, floor: float = 1e-3) -> float:
    expected, actual = np.maximum(expected, floor), np.maximum(actual, floor)
    return float(((actual - expected) * np.log(actual / expected)).sum())


def reference(table, features) -> dict:
    return {name: {"edges": (e := edges_of(table[name])), "shares": [round(float(v), 6) for v in shares(table[name], e)]} for name in features}


def measure(table, ref) -> dict:
    return {name: psi(np.array(r["shares"]), shares(table[name], r["edges"])) for name, r in ref.items()}
