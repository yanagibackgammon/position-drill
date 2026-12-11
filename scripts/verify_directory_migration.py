"""One-time release gate for the source-root migration.

Compare all study IDs, XGIDs, relative source metadata, dates, and analysis
content against the last pre-rename build. No browser storage migration needed.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def verify(before: Path, after: Path) -> None:
    old = json.loads(before.read_text(encoding="utf-8"))
    new = json.loads(after.read_text(encoding="utf-8"))
    def by_id(payload):
        rows = payload["positions"]
        mapping = {row["id"]: row for row in rows}
        if len(mapping) != len(rows):
            raise RuntimeError("Duplicate position IDs")
        return mapping
    a, b = by_id(old), by_id(new)
    if a.keys() != b.keys():
        raise RuntimeError(f"Position identities changed: removed={len(a.keys()-b.keys())}, added={len(b.keys()-a.keys())}")
    for identity, previous in a.items():
        current = b[identity]
        # A source can naturally cross the seven-day New boundary between
        # the two build invocations; its underlying timestamps must match.
        previous = {k:v for k,v in previous.items() if k != "isNew"}
        current = {k:v for k,v in current.items() if k != "isNew"}
        if previous != current:
            fields = sorted(k for k in previous.keys() | current.keys() if previous.get(k) != current.get(k))
            raise RuntimeError(f"Changed position {identity}: {fields}")
    print(f"Directory migration verified: {len(a)} identical position IDs and complete rows (except clock-dependent isNew).")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]))
