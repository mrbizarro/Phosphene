#!/usr/bin/env python3
"""Write one captioner row (caption.gemma12b or caption.gemma4b) into ram_limits.json from a rig receipt.

scripts/fit_apply.py needs a matching 64 GB control and a lower-size receipt; the captioner rows
have no control (the rig renders none any more and a caption has no clip to compare), so this tool
takes ONE receipt for the smallest Mac size the captioner fits and checks it itself:

    valid, no reasons, caption hashes present, feature night-captioner-<12b|4b> (or the gate id),
    a verdict of "fits" at that size, and a measured process peak.

    python3 scripts/captioner_rows.py <ledger.jsonl> caption.gemma12b 16 <ledger receipt id>

The row's `basis` is `receipt:<id>`; captioner.py reads min_ram_gb and never a constant.
"""
import argparse
import json
import re
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ram_limits import TABLE, read_limits

SCOPES = {"caption.gemma12b": "gemma 12b", "caption.gemma4b": "gemma 4b"}
NAMES = {"caption.gemma12b": "Gemma 3 12B", "caption.gemma4b": "Gemma 3 4B"}


def find_receipt(ledger, rid):
    """The fit.json a ledger line points at, only when the ledger line and the file agree."""
    found = None
    for line in ledger.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        if entry.get("id") != rid:
            continue
        path = ledger.parent / entry["receipt"]
        if path.name != "fit.json" or not path.is_file():
            raise ValueError("receipt file missing")
        r = json.loads(path.read_text(encoding="utf-8"))
        if any(r.get(k) != v for k, v in entry.items()):
            raise ValueError("ledger line and receipt disagree")
        found = r                                     # last line per id wins
    if found is None:
        raise ValueError(f"no receipt {rid}")
    return found


def check(r, gate, size):
    if not re.fullmatch(r"[\w.-]+", str(r.get("id", ""))):
        raise ValueError("bad receipt id")
    if r.get("valid") is not True or r.get("reasons") != []:
        raise ValueError("receipt is not valid")
    if not r.get("hashes") or not r.get("peaks"):
        raise ValueError("receipt has no caption hashes or no peaks")
    if gate not in r.get("gate_ids", []) and r.get("feature") != gate:
        raise ValueError("receipt is for another feature")
    key = format(size, "g")                            # 16.0 -> "16", the receipt's own key
    if r.get("verdict", {}).get(key) != "fits":
        raise ValueError(f"receipt verdict at {key} GB is not fits: {r.get('verdict')}")
    spare = (r.get("spare") or {}).get(key)
    return spare


def apply(ledger, gate, size, rid, table=TABLE):
    rows = read_limits(table)
    r = find_receipt(ledger, rid)
    spare = check(r, gate, size)
    peak = (r.get("peaks") or {}).get("tree_gib")
    note = (f"{NAMES[gate]} picture captioner, memory-lean staged loading. Fits {size:g} GB: "
            f"{peak:.2f} GiB process peak" + (f", {spare:.2f} GiB spare" if isinstance(spare, (int, float)) else "")
            + f" ({rid})")
    rows[gate] = {"id": gate, "feature": "caption", "scope": SCOPES[gate], "min_ram_gb": type(size)(size),
                  "basis": "receipt:" + rid, "note": note, "kind": "floor"}
    text = '{\n  "gates": [\n' + ',\n'.join('    ' + json.dumps(v) for v in rows.values()) + '\n  ]\n}\n'
    with NamedTemporaryFile(dir=table.parent, delete=False) as out:
        out.write(text.encode())
    tmp = Path(out.name)
    try:
        tmp.chmod(table.stat().st_mode)
        read_limits(tmp)                              # the new table must still validate
        tmp.replace(table)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ledger", type=Path)
    parser.add_argument("gate", choices=sorted(SCOPES))
    parser.add_argument("size", type=float)
    parser.add_argument("receipt")
    args = parser.parse_args()
    try:
        apply(args.ledger, args.gate, args.size, args.receipt)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.error(str(exc))
