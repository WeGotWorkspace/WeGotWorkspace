"""Spike 12: medians per size × variant from results/spike-12/<name>.json (bench page runs) + node.json."""
import json, statistics as st, sys
from collections import defaultdict

def med(xs):
    xs = [x for x in xs if x is not None]
    return st.median(xs) if xs else None

def load(name):
    rows = json.load(open(f"results/spike-12/{name}.json"))
    by = defaultdict(list)
    for r in rows:
        by[(r["rows"], r["variant"])].append(r)
    out = {}
    for key, runs in sorted(by.items()):
        out[key] = {
            "runs": len(runs),
            "open": med([r["openMs"] for r in runs]),
            "workerLoad": med([r["workerLoadMs"] for r in runs]),
            "build": med([r["buildMs"] for r in runs]),
            "graph": med([r["stats"]["graphMs"] for r in runs]),
            "eval": med([r["stats"]["evalMs"] for r in runs]),
            "ttv": med([r["timeToValuesMs"] for r in runs]),
            "edit": med([e["totalMs"] for r in runs for e in r["edit"]]),
            "editWorker": med([e["workerMs"] for r in runs for e in r["edit"]]),
            "insert": med([e["totalMs"] for r in runs for e in r["insert"]]),
            "insertWrite": med([e["writeMs"] for r in runs for e in r["insert"]]),
            "typeRow": med([e["totalMs"] for r in runs for e in r["typeRow"]]),
            "colEdit": med([e["totalMs"] for r in runs for e in r["columnEdit"]]),
            "colEditWrite": med([e["writeMs"] for r in runs for e in r["columnEdit"]]),
            "serialize": med([x for r in runs for x in r["serializeMs"]]),
            "file": runs[0]["fileBytes"], "fileGz": runs[0]["fileGzip"],
            "yjs": runs[0]["yjsBytes"], "yjsGz": runs[0]["yjsGzip"],
            "yjsV2": runs[0]["yjsV2Bytes"], "yjsV2Gz": runs[0]["yjsV2Gzip"],
        }
    return out

def fmt(v, unit=""):
    if v is None: return "–"
    if unit == "B":
        return f"{v/1048576:.2f} MiB" if v >= 1048576 else f"{v/1024:.0f} KiB"
    return f"{v:,.0f}" if v >= 100 else f"{v:.1f}"

if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "pane"
    data = load(name)
    cols = ["runs", "open", "workerLoad", "build", "graph", "eval", "ttv", "edit", "editWorker", "insert", "insertWrite", "typeRow", "colEdit", "colEditWrite", "serialize"]
    print("| rows | variant | " + " | ".join(cols) + " |")
    print("|" + "---|" * (len(cols) + 2))
    for (n, v), d in data.items():
        print(f"| {n:,} | {v} | " + " | ".join(fmt(d[c]) for c in cols) + " |")
    print()
    print("| rows | variant | file | file gz | Yjs v1 | Yjs v1 gz | Yjs v2 | Yjs v2 gz |")
    print("|---|---|---|---|---|---|---|---|")
    for (n, v), d in data.items():
        print(f"| {n:,} | {v} | " + " | ".join(fmt(d[c], "B") for c in ["file", "fileGz", "yjs", "yjsGz", "yjsV2", "yjsV2Gz"]) + " |")
