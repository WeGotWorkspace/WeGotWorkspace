"""Shared helpers for compare.py and summary.py (#3263 re-measure)."""
import glob, json, os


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


def g(d, *ks):
    for k in ks:
        if not isinstance(d, dict) or k not in d:
            return None
        d = d[k]
    if isinstance(d, dict) and "error" in d:
        return None
    return d
