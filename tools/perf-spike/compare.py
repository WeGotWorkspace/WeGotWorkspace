#!/usr/bin/env python3
"""Re-measure (#3263): before/after Markdown tables from two or more run directories.

Usage: compare.py <label>=<run-dir> [<label>=<run-dir> ...]
Each run dir holds timing.json and renders.json (reruns timing-*.json / renders-*.json win
per app, as in make_tables.py). The first run is the baseline for the change columns.
"""
import glob, json, os, re, sys

RUNS = []
for arg in sys.argv[1:]:
    label, d = arg.split("=", 1)
    RUNS.append((label, d))

TYPED = len(" the quick brown fox jumps over the dog")  # keys per typing step


def merged(run, prefix):
    out = {}
    base = os.path.join(run, f"{prefix}.json")
    if os.path.exists(base):
        out.update(json.load(open(base)))
    for f in sorted(glob.glob(os.path.join(run, f"{prefix}-*.json"))):
        for k, v in json.load(open(f)).items():
            if "error" not in v or k not in out:
                out[k] = v
    return out


DATA = [(label, merged(d, "timing"), merged(d, "renders")) for label, d in RUNS]


def g(d, *ks):
    for k in ks:
        if not isinstance(d, dict) or k not in d:
            return None
        d = d[k]
    if isinstance(d, dict) and "error" in d:
        return None
    return d


def fmt(v):
    if v is None:
        return "–"
    if isinstance(v, float):
        return f"{v:,.1f}"
    return f"{v:,}"


def delta(a, b):
    if a is None or b is None or a == 0:
        return ""
    return f" ({(b - a) / a * 100:+.0f}%)"


def row(name, values):
    base = values[0]
    cells = [fmt(values[0])] + [fmt(v) + delta(base, v) for v in values[1:]]
    return f"| {name} | " + " | ".join(cells) + " |"


def header(first):
    labels = [label for label, _, _ in DATA]
    print(f"| {first} | " + " | ".join(labels) + " |")
    print("|---|" + "---:|" * len(labels))


def step_renders(R, app, step):
    return g(R, app, "steps", step, "rendered")


def step_sum(R, app, steps):
    vals = [step_renders(R, app, s) for s in steps]
    if any(v is None for v in vals):
        return None
    return sum(vals)


def per_key(R, app, step):
    v = step_renders(R, app, step)
    return None if v is None else round(v / TYPED)


# --- renders -------------------------------------------------------------------------------
RENDER_ROWS = [
    ("Calendar: open event", lambda T, R: step_renders(R, "calendar", "open event")),
    ("Calendar: next period ×3", lambda T, R: step_renders(R, "calendar", "next period x3")),
    ("Contacts: sidebar click (2 clicks)", lambda T, R: step_renders(R, "contacts", "sidebar click")),
    ("Contacts: open contact", lambda T, R: step_renders(R, "contacts", "open contact")),
    ("Contacts: open next contact", lambda T, R: step_renders(R, "contacts", "open next contact")),
    ("Tasks: sidebar click (2 clicks)", lambda T, R: step_renders(R, "tasks", "sidebar click")),
    ("Tasks: open task", lambda T, R: step_renders(R, "tasks", "open task")),
    ("Tasks: open other task", lambda T, R: step_renders(R, "tasks", "open other task")),
    ("Notes: sidebar click (2 clicks)", lambda T, R: step_renders(R, "notes", "sidebar click")),
    ("Notes: open note", lambda T, R: step_renders(R, "notes", "open note")),
    ("Notes: open other note", lambda T, R: step_renders(R, "notes", "open other note")),
    ("Notes: typing, renders per key", lambda T, R: per_key(R, "notes", "type 40 chars in note")),
    ("Drive: sidebar click (2 clicks)", lambda T, R: step_renders(R, "drive", "sidebar click")),
    ("Drive: scroll folder (grid)", lambda T, R: step_renders(R, "drive", "scroll folder (grid)")),
    ("Drive: clear search", lambda T, R: step_renders(R, "drive", "clear search")),
    ("Drive: select file", lambda T, R: step_renders(R, "drive", "select file")),
    ("Docs home: sidebar click (2 clicks)", lambda T, R: step_renders(R, "docs-home", "sidebar click")),
    ("Docs home: scroll list", lambda T, R: step_renders(R, "docs-home", "scroll list")),
    ("Docs editor: typing at top, per key", lambda T, R: per_key(R, "docs-long", "type 40 chars at top")),
    ("Docs editor: typing deep, per key", lambda T, R: per_key(R, "docs-long", "type 40 chars deep in doc")),
    ("Sheets: arrow down ×30", lambda T, R: step_renders(R, "sheets-big", "arrow down x30")),
    ("Sheets: type in cell", lambda T, R: step_renders(R, "sheets-big", "type in cell")),
    ("Chat: composer typing, per key", lambda T, R: per_key(R, "meet-channel", "type 40 chars in composer")),
    ("Mail: sidebar click (2 clicks)", lambda T, R: step_renders(R, "mail", "sidebar click")),
    ("Mail: open thread", lambda T, R: step_renders(R, "mail", "open thread")),
    ("Mail: open other thread", lambda T, R: step_renders(R, "mail", "open other thread")),
    ("Mail: compose typing, per key", lambda T, R: per_key(R, "mail", "type 40 chars in compose")),
]

IDLE_APPS = ["home", "calendar", "contacts", "notes", "tasks", "drive", "docs-home", "docs-long",
             "sheets-home", "sheets-big", "meet-home", "meet-channel", "mail", "settings"]
LOAD_APPS = IDLE_APPS

print("### Renders per interaction (render pass, unminified build)\n")
header("Interaction")
for name, f in RENDER_ROWS:
    print(row(name, [f(T, R) for _, T, R in DATA]))

print("\n### Idle renders per 20 s (render pass)\n")
header("View")
for a in IDLE_APPS:
    print(row(a, [g(R, a, "idle", "rendered") for _, T, R in DATA]))

# --- timing --------------------------------------------------------------------------------
print("\n### Load (timing pass, production build)\n")
for metric, path in [
    ("Cold ready ms", ("cold", "readyMs")),
    ("Warm ready ms", ("warm", "readyMs")),
    ("Cold TBT ms", ("cold", "tbt")),
    ("Warm TBT ms", ("warm", "tbt")),
]:
    print(f"\n**{metric}**\n")
    header("View")
    for a in LOAD_APPS:
        print(row(a, [g(T, a, *path) for _, T, R in DATA]))

print("\n**Idle TBT per minute (timing pass, 60 s)**\n")
header("View")
for a in LOAD_APPS:
    print(row(a, [g(T, a, "idle", "tbt") for _, T, R in DATA]))

# --- requests ------------------------------------------------------------------------------
print("\n### API requests per load (timing pass)\n")
labels = [label for label, _, _ in DATA]
print("| View | " + " | ".join(f"{l} cold / warm (dup cold / warm)" for l in labels) + " |")
print("|---|" + "---:|" * len(labels))
for a in LOAD_APPS:
    cells = []
    for _, T, R in DATA:
        c = (g(T, a, "cold", "requests", "api"), g(T, a, "warm", "requests", "api"),
             g(T, a, "cold", "requests", "duplicateCount"), g(T, a, "warm", "requests", "duplicateCount"))
        cells.append(f"{fmt(c[0])} / {fmt(c[1])} ({fmt(c[2])} / {fmt(c[3])})")
    print(f"| {a} | " + " | ".join(cells) + " |")

print("\n**Idle API requests per minute (timing pass)**\n")
header("View")
for a in LOAD_APPS:
    vals = []
    for _, T, R in DATA:
        n, m = g(T, a, "idle", "requests", "api"), g(T, a, "idle", "minutes")
        vals.append(None if n is None or not m else round(n / m))
    print(row(a, vals))

# --- attribution (tooltips) -----------------------------------------------------------------
FAMILIES = {
    "Tooltip*": re.compile(r"^Tooltip"),
    "Popper*": re.compile(r"^Popper"),
    "Presence": re.compile(r"^Presence$"),
}


def shares(entry):
    """Share of renders per family. top lists at most N names, so a share is a lower bound."""
    if not entry or "rendered" not in entry or not entry.get("rendered"):
        return None
    total = entry["rendered"]
    out = {}
    for fam, rx in FAMILIES.items():
        out[fam] = sum(n for name, n in entry.get("top", []) if rx.search(name)) / total
    out["anonymous (?)"] = sum(n for name, n in entry.get("top", []) if name == "?") / total
    out["listed"] = len(entry.get("top", []))
    return out


ATTR_CASES = [
    ("Drive: scroll folder (grid)", ("drive", "steps", "scroll folder (grid)")),
    ("Drive: sidebar click", ("drive", "steps", "sidebar click")),
    ("Docs editor: typing at top", ("docs-long", "steps", "type 40 chars at top")),
    ("Docs editor: typing deep", ("docs-long", "steps", "type 40 chars deep in doc")),
    ("Mail: compose typing", ("mail", "steps", "type 40 chars in compose")),
] + [(f"Idle: {a}", (a, "idle")) for a in IDLE_APPS]

print("\n### Share of renders from Tooltip*, Popper* and Presence (render pass)\n")
print("Per run: Tooltip* / Popper* / Presence / anonymous `?` as a share of all renders in that step. "
      "A share is a lower bound when the run listed only its top components (run1: top 8).\n")
print("| Case | " + " | ".join(f"{l}: renders · Tooltip / Popper / Presence / ?" for l in labels) + " |")
print("|---|" + "---|" * len(labels))
for name, path in ATTR_CASES:
    cells = []
    for _, T, R in DATA:
        e = g(R, *path)
        s = shares(e)
        if s is None:
            cells.append("–")
        else:
            cells.append(f"{fmt(e['rendered'])} · {s['Tooltip*']:.0%} / {s['Popper*']:.0%} / {s['Presence']:.0%} / {s['anonymous (?)']:.0%}")
    print(f"| {name} | " + " | ".join(cells) + " |")

# --- idle top request groups (background sync) ----------------------------------------------
print("\n### Idle: top request groups per minute (timing pass)\n")
SYNC_APPS = ["contacts", "calendar", "docs-home", "sheets-home", "drive", "home", "mail"]
print("| View | " + " | ".join(labels) + " |")
print("|---|" + "---|" * len(labels))
for a in SYNC_APPS:
    cells = []
    for _, T, R in DATA:
        groups, m = g(T, a, "idle", "requests", "groups"), g(T, a, "idle", "minutes")
        if not groups or not m:
            cells.append("–")
            continue
        cells.append(", ".join(f"{k} {round(n / m)}" for k, n in groups[:3]))
    print(f"| {a} | " + " | ".join(cells) + " |")
