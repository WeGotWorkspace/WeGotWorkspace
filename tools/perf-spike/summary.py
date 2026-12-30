#!/usr/bin/env python3
"""Re-measure (#3263): compact per-app summary, one cell per metric as `run1 → run2 → run3`.

Usage: summary.py <run-dir> <run-dir> [<run-dir> ...]
"""
import sys
from compare_lib import merged, g

RUNS = [(merged(d, "timing"), merged(d, "renders")) for d in sys.argv[1:]]
KEYS = len(" the quick brown fox jumps over the dog")

APPS = [  # label, app key, sidebar step, open steps, typing step
    ("Calendar", "calendar", None, ["open event"], None),
    ("Contacts", "contacts", "sidebar click", ["open contact", "open next contact"], None),
    ("Tasks", "tasks", "sidebar click", ["open task", "open other task"], None),
    ("Notes", "notes", "sidebar click", ["open note", "open other note"], "type 40 chars in note"),
    ("Drive", "drive", "sidebar click", [], None),
    ("Docs home", "docs-home", "sidebar click", [], None),
    ("Docs editor", "docs-long", None, [], "type 40 chars at top"),
    ("Sheets home", "sheets-home", None, [], None),
    ("Sheets (big sheet)", "sheets-big", None, [], "type in cell"),
    ("Chat", "meet-channel", None, [], "type 40 chars in composer"),
    ("Home", "home", None, [], None),
    ("Mail", "mail", "sidebar click", ["open thread", "open other thread"], "type 40 chars in compose"),
]


def k(v):
    if v is None:
        return "–"
    return f"{v / 1000:.1f}k" if v >= 10_000 else f"{v:,}"


def chain(vals):
    if all(v is None for v in vals):
        return "–"
    return " → ".join(k(v) for v in vals)


def group_dups(T, app, phase):
    """Repeats of the same request group (endpoint + JMAP methods) in one load, push stream excluded.
    Method + URL alone would count every JMAP call as a repeat of `POST /jmap`."""
    groups = g(T, app, phase, "requests", "groups")
    if groups is None:
        return None
    return sum(n - 1 for k, n in groups if n > 1 and not k.startswith("GET /jmap/events"))


def open_avg(R, app, steps):
    vals = [g(R, app, "steps", s, "rendered") for s in steps]
    vals = [v for v in vals if v is not None]
    return round(sum(vals) / len(vals)) if vals else None


def typing(R, app, step):
    v = g(R, app, "steps", step, "rendered") if step else None
    if v is None:
        return None
    return v if step == "type in cell" else round(v / KEYS)


print("**Renders** (render pass; sidebar = two clicks; open = mean of the two opens; typing = per key, Sheets = one 5-key cell edit)\n")
print("| App | Sidebar click | Open item | Idle / 20 s | Typing |")
print("|---|---|---|---|---|")
for label, a, side, opens, typ in APPS:
    print(f"| {label} | {chain([g(R, a, 'steps', side, 'rendered') if side else None for _, R in RUNS])} | "
          f"{chain([open_avg(R, a, opens) if opens else None for _, R in RUNS])} | "
          f"{chain([g(R, a, 'idle', 'rendered') for _, R in RUNS])} | "
          f"{chain([typing(R, a, typ) for _, R in RUNS])} |")

print("\n**Timing** (timing pass, production build, ms)\n")
print("| App | Cold ready | Warm ready | Cold TBT | Warm TBT | Idle TBT / min |")
print("|---|---|---|---|---|---|")
for label, a, *_ in APPS:
    print(f"| {label} | " + " | ".join(chain([g(T, a, *p) for T, _ in RUNS]) for p in
          [("cold", "readyMs"), ("warm", "readyMs"), ("cold", "tbt"), ("warm", "tbt"), ("idle", "tbt")]) + " |")

print("\n**API requests per load** (timing pass; repeats = the same request group, endpoint plus JMAP methods, again in the same load, push stream excluded)\n")
print("| App | Cold | Warm | Repeats cold | Repeats warm | Idle / min |")
print("|---|---|---|---|---|---|")
for label, a, *_ in APPS:
    idle = []
    for T, _ in RUNS:
        n, m = g(T, a, "idle", "requests", "api"), g(T, a, "idle", "minutes")
        idle.append(None if n is None or not m else round(n / m))
    print(f"| {label} | " + " | ".join(chain([g(T, a, *p) for T, _ in RUNS]) for p in
          [("cold", "requests", "api"), ("warm", "requests", "api")]) + " | "
          + chain([group_dups(T, a, "cold") for T, _ in RUNS]) + " | " + chain([group_dups(T, a, "warm") for T, _ in RUNS])
          + f" | {chain(idle)} |")
