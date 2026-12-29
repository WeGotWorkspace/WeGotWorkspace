#!/usr/bin/env python3
"""Perf spike: print compact tables from measure.spec.ts JSON output."""
import json, sys
for f in sys.argv[1:]:
    d = json.load(open(f))
    print(f"# {f}")
    for app, v in d.items():
        if app == "navigation":
            print("\n## navigation")
            for k, x in v.items():
                if "error" in x:
                    print(f"  {k:22} ERROR {x['error'][:100]}"); continue
                r = x["requests"]
                print(f"  {k:22} shown {x.get('shownMs',-1):5} settled {x['settledMs']:5}  tbt {x['tbt']:5} lt {x['longTasks']:3} max {x['maxLongTask']:4} commits {x['commits']:4} rendered {x['rendered']:6}  req api {r['api']:3} assets {r['assets']:3} dup {r['duplicateCount']}")
            continue
        print(f"\n## {app}  {v.get('error','')}  {v.get('pageErrors') or ''}")
        for ph in ("cold", "warm"):
            x = v.get(ph)
            if not x: continue
            r = x["requests"]
            print(f"  {ph:5} ready {x['readyMs']:6} fcp {x['fcp']:5} lcp {x['lcp']:5} tbt {x['tbt']:5} lt {x['longTasks']:3} max {x['maxLongTask']:4} commits {x['commits']:4} rendered {x['rendered']:6} | req api {r['api']:3} assets {r['assets']:3} dup {r['duplicateCount']} {r['duplicates'][:4]}")
            print(f"        groups {r['groups'][:8]}")
        for s, x in (v.get("steps") or {}).items():
            if "error" in x:
                print(f"    {s:28} ERROR {x['error'][:120]}"); continue
            r = x["requests"]
            print(f"    {s:28} wall {x['wallMs']:5} tbt {x['tbt']:5} lt {x['longTasks']:3} max {x['maxLongTask']:4} worstEv {x['worstEvent']:4} p75 {x['p75Event']:4} n {x['interactions']:3} commits {x['commits']:4} rendered {x['rendered']:6} | api {r['api']:3} dup {r['duplicateCount']} top {x['top'][:4]}")
        if v.get("idle"):
            r = v["idle"]["requests"]
            i = v["idle"]
            print(f"  idle {i['minutes']:.2f}min: api {r['api']} assets {r['assets']} commits {i.get('commits')} rendered {i.get('rendered')} lt {i.get('longTasks')} tbt {i.get('tbt')} top {i.get('top', [])[:4]} groups {r['groups'][:8]}")
