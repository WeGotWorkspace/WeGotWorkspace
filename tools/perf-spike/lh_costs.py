#!/usr/bin/env python3
"""Where each page loses its Lighthouse points (#3263 re-measure after perf wave 1).

Usage: lh_costs.py <label>=<tools/perf results dir with lighthouse/*.json> [...]
Per page: median of the runs for score and each metric; then the points each metric costs,
from Lighthouse's own mobile scoring curves (log-normal, p10 / median) and weights
(FCP 10, SI 10, LCP 25, TBT 30, CLS 25). Recomputed sums can differ from the reported score by
a point or two (rounding, and the medians are per metric).
"""
import glob, json, math, os, statistics, sys

CURVES = {  # metric: (p10, median, weight)  Lighthouse 10+ mobile
    "fcp": (1800, 3000, 10),
    "si": (3387, 5800, 10),
    "lcp": (2500, 4000, 25),
    "tbt": (200, 600, 30),
    "cls": (0.1, 0.25, 25),
}
PAGES = ["login", "home", "mail", "calendar", "contacts", "tasks", "notes", "drive", "docs", "sheets", "chat", "meet"]
NAMES = {"login": "Sign-in", "home": "Home", "mail": "Mail", "calendar": "Calendar", "contacts": "Contacts",
         "tasks": "Tasks", "notes": "Notes", "drive": "Drive", "docs": "Docs", "sheets": "Sheets",
         "chat": "Chat", "meet": "Meet"}


def metric_score(metric, value):
    p10, median, _ = CURVES[metric]
    if value <= 0:
        return 1.0
    sigma = (math.log(median) - math.log(p10)) / 1.2815515655446004
    z = (math.log(value) - math.log(median)) / sigma
    return 0.5 * math.erfc(z / math.sqrt(2))


def load(d):
    out = {}
    for f in glob.glob(os.path.join(d, "lighthouse", "*.json")):
        r = json.load(open(f))
        if r.get("score") is None or r.get("runtimeError"):
            continue
        out.setdefault(r["page"], []).append(r)
    return out


def fmt_ms(v):
    return f"{v / 1000:.1f} s" if v >= 1000 else f"{v:.0f} ms"


for arg in sys.argv[1:]:
    label, d = arg.split("=", 1)
    runs = load(d)
    print(f"\n**{label}**: points lost per metric (median run values)\n")
    print("| Page | Score | Gap to 80 | FCP | SI | LCP | TBT | CLS | JS on the wire | Biggest cost |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|")
    for p in PAGES:
        rs = runs.get(p)
        if not rs:
            continue
        med = {m: statistics.median(r[m] for r in rs) for m in CURVES}
        score = round(statistics.median(r["score"] for r in rs))
        js = round(statistics.median(r["jsWireKiB"] for r in rs))
        lost = {m: CURVES[m][2] * (1 - metric_score(m, med[m])) for m in CURVES}
        cells = []
        for m in CURVES:
            val = f"{med[m]:.3f}" if m == "cls" else fmt_ms(med[m])
            cells.append(f"{val} (−{lost[m]:.0f})")
        top = sorted(lost.items(), key=lambda kv: -kv[1])
        biggest = ", ".join(f"{m.upper()} −{v:.0f}" for m, v in top[:2] if v >= 1)
        gap = max(0, 80 - score)
        print(f"| {NAMES[p]} | {score} | {gap or '–'} | " + " | ".join(cells) + f" | {js} KiB | {biggest or '–'} |")
