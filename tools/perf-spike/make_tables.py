#!/usr/bin/env python3
"""Perf spike: Markdown tables for RESULTS.md from the measurement JSON.

Usage: make_tables.py <run-dir>
Reads timing.json, renders.json (and timing-*.json / renders-*.json reruns, which win
per app), lighthouse-desktop*.json, lighthouse-mobile*.json.
"""
import glob, json, os, sys

run = sys.argv[1]


def merged(prefix):
    out = {}
    base = os.path.join(run, f"{prefix}.json")
    if os.path.exists(base):
        out.update(json.load(open(base)))
    for f in sorted(glob.glob(os.path.join(run, f"{prefix}-*.json"))):
        for k, v in json.load(open(f)).items():
            if "error" not in v or k not in out:
                out[k] = v
    return out


T = merged("timing")
R = merged("renders")
LD = merged("lighthouse-desktop")
LM = merged("lighthouse-mobile")
ORDER = ["home", "calendar", "contacts", "notes", "tasks", "drive", "docs-home", "docs-long",
         "sheets-home", "sheets-big", "meet-home", "meet-channel", "settings"]


def g(d, *ks, default="–"):
    for k in ks:
        if not isinstance(d, dict) or k not in d:
            return default
        d = d[k]
    return d


print("### Load (production build, timing pass)\n")
print("Ready = route start until the view's own content shows (first event, row, cell, doc text). "
      "TBT and long tasks run from navigation until 3 s after ready. Requests count what reached the server; "
      "assets = static files (incl. the service worker's precache on a cold start).\n")
print("| View | Cold ready ms | Cold LCP | Cold TBT | Longest task | Warm ready ms | Warm TBT | API req cold / warm | Asset req cold | Duplicate API req cold / warm | Renders cold (commits) |")
print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for a in ORDER:
    v = T.get(a, {})
    c, w = v.get("cold", {}), v.get("warm", {})
    rc = g(R, a, "cold", "rendered")
    rcm = g(R, a, "cold", "commits")
    print(f"| {a} | {g(c,'readyMs')} | {g(c,'lcp')} | {g(c,'tbt')} | {g(c,'maxLongTask')} | {g(w,'readyMs')} | {g(w,'tbt')} | "
          f"{g(c,'requests','api')} / {g(w,'requests','api')} | {g(c,'requests','assets')} | "
          f"{g(c,'requests','duplicateCount')} / {g(w,'requests','duplicateCount')} | {rc} ({rcm}) |")

print("\n### Interactions\n")
print("Timing columns from the timing pass, renders from the render pass (same steps, separate run). "
      "Worst / p75 event = Event Timing duration per interaction (INP-like, input to next paint). "
      "Renders = component functions that ran (React fibers with PerformedWork).\n")
print("| View | Step | Wall ms | TBT | Long tasks | Longest | Worst event | p75 event | Renders | Commits | API req |")
print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for a in ORDER:
    steps = list(dict.fromkeys(list(g(T, a, "steps", default={}) or {}) + list(g(R, a, "steps", default={}) or {})))
    for s in steps:
        t = g(T, a, "steps", s, default={})
        r = g(R, a, "steps", s, default={})
        if "error" in t and "error" in r:
            print(f"| {a} | {s} | selector failed | | | | | | | | |")
            continue
        def tv(k):
            return "–" if "error" in t else g(t, k)
        def rv(k):
            return "–" if "error" in r else g(r, k)
        print(f"| {a} | {s} | {tv('wallMs')} | {tv('tbt')} | {tv('longTasks')} | {tv('maxLongTask')} | {tv('worstEvent')} | {tv('p75Event')} | {rv('rendered')} | {rv('commits')} | {'–' if 'error' in t else g(t,'requests','api')} |")

print("\n### Idle\n")
print("Timing pass: 60 s after the interactions. Render pass: 20 s. Requests are per minute.\n")
print("| View | API req / min | Top request groups (per min) | TBT / min | Long tasks / min | Renders / 20 s (commits) | Top components at idle |")
print("|---|---:|---|---:|---:|---:|---|")
for a in ORDER:
    i = g(T, a, "idle", default={})
    ri = g(R, a, "idle", default={})
    if not isinstance(i, dict) or "requests" not in i:
        continue
    groups = ", ".join(f"{k} {n}" for k, n in i["requests"]["groups"][:3])
    top = ", ".join(f"{k} {n}" for k, n in (ri.get("top") or [])[:3]) if isinstance(ri, dict) else ""
    print(f"| {a} | {i['requests']['api']} | {groups} | {i['tbt']} | {i['longTasks']} | {g(ri,'rendered')} ({g(ri,'commits')}) | {top} |")

for label, N in (("timing", g(T, "navigation", default={})), ("renders", g(R, "navigation", default={}))):
    if not isinstance(N, dict) or not N:
        continue
    print(f"\n### Navigation between apps ({label} pass)\n")
    print("Clicks in the app rail. `shown` = the app's sidebar title is visible; `settled` = network idle. First round loads each route chunk, second round is a warm switch.\n")
    print("| Switch | Shown ms | Settled ms | TBT | Longest task | Renders | API req | Asset req |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|")
    for k, x in N.items():
        if "error" in x:
            print(f"| {k} | failed | | | | | | |")
            continue
        print(f"| {k} | {x.get('shownMs','–')} | {x['settledMs']} | {x['tbt']} | {x['maxLongTask']} | {x['rendered']} | {x['requests']['api']} | {x['requests']['assets']} |")

for label, L in (("desktop preset", LD), ("mobile preset (simulated 4x CPU, slow 4G)", LM)):
    if not L:
        continue
    print(f"\n### Lighthouse, {label}\n")
    print("| View | Score | FCP | LCP | TBT | TTI | Speed Index | CLS | Requests | Transfer KiB | Unused JS KiB | Main thread ms |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for a in ORDER:
        x = L.get(a)
        if not x:
            continue
        if "error" in x:
            print(f"| {a} | error | | | | | | | | | | |")
            continue
        sc = x["score"] if x.get("lcp") is not None else "no LCP"
        print(f"| {a} | {sc} | {x['fcp']} | {x['lcp']} | {x['tbt']} | {x['tti']} | {x['si']} | {x['cls']} | {x['requests']} | {x['transferKiB']} | {x['unusedJsKiB']} | {x['mainThreadMs']} |")
