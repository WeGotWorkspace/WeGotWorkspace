#!/usr/bin/env python3
"""Mail idle minute, split by request group, across repeated runs (#3295 re-count).

Usage: mail_idle.py <label>=<run-dir>[,<run-dir>...] [<label>=...]
Each run dir holds timing-mail.json from `SPIKE_ONLY=mail SPIKE_PASS=timing`.
Prints per-run idle API requests per minute by group, and the mean per label.
"""
import json, os, sys
from collections import defaultdict

variants = []
for arg in sys.argv[1:]:
    label, dirs = arg.split("=", 1)
    runs = []
    for d in dirs.split(","):
        r = json.load(open(os.path.join(d, "timing-mail.json")))["mail"]
        idle = r["idle"]
        per_min = 1 / idle["minutes"]
        groups = {k: n * per_min for k, n in idle["requests"]["groups"]}
        runs.append({"total": idle["requests"]["api"] * per_min, "groups": groups,
                     "coldApi": r["cold"]["requests"]["api"], "warmApi": r["warm"]["requests"]["api"],
                     "coldReady": r["cold"]["readyMs"], "idleTbt": idle["tbt"]})
    variants.append((label, runs))

names = sorted({k for _, runs in variants for r in runs for k in r["groups"]},
               key=lambda k: -max(sum(r["groups"].get(k, 0) for r in runs) / len(runs) for _, runs in variants))


def cell(runs, f):
    vals = [f(r) for r in runs]
    mean = sum(vals) / len(vals)
    return f"{mean:.0f} ({' / '.join(f'{v:.0f}' for v in vals)})"


labels = [l for l, _ in variants]
print("| Idle API requests per minute | " + " | ".join(f"{l}: mean (runs)" for l in labels) + " |")
print("|---|" + "---:|" * len(labels))
print("| **Total** | " + " | ".join(cell(runs, lambda r: r["total"]) for _, runs in variants) + " |")
for k in names:
    print(f"| `{k}` | " + " | ".join(cell(runs, lambda r, k=k: r["groups"].get(k, 0)) for _, runs in variants) + " |")
print("| API requests, cold load | " + " | ".join(cell(runs, lambda r: r["coldApi"]) for _, runs in variants) + " |")
print("| API requests, warm load | " + " | ".join(cell(runs, lambda r: r["warmApi"]) for _, runs in variants) + " |")
print("| Cold ready ms | " + " | ".join(cell(runs, lambda r: r["coldReady"]) for _, runs in variants) + " |")
print("| Idle TBT ms / min | " + " | ".join(cell(runs, lambda r: r["idleTbt"]) for _, runs in variants) + " |")
