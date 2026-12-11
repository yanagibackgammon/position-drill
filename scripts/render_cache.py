"""Optional, bounded incremental SVG rendering cache.

A cache hit is keyed by all renderer inputs and the renderer source digest.
The published file is still regenerated from verified bytes and audited.
The cache is never part of the Pages artifact.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import zlib
from pathlib import Path
from typing import Any, Callable

# All row fields read by render_board_svg. Include the entire renderer source
# in the revision and guard this input list in a regression test.
RENDER_FIELDS = (
    "id", "position", "matchLength", "onRollOpponentScore", "onRollScore",
    "cubeOwner", "cubeValue", "isCrawford", "diceValues",
)
MAX_ENTRIES = 100_000


class RenderCache:
    def __init__(self, path: Path, renderer: Callable[..., str], revision: str):
        self.renderer = renderer
        self.revision = revision
        self.hits = self.misses = 0
        self.db = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            self.db = sqlite3.connect(path)
            self.db.execute("CREATE TABLE IF NOT EXISTS svg (key TEXT PRIMARY KEY, digest TEXT NOT NULL, body BLOB NOT NULL)")
        except (OSError, sqlite3.Error) as error:
            print(f"WARNING: Render cache unavailable ({type(error).__name__}); using full render.")
            if self.db is not None:
                self.db.close()
            self.db = None

    def render(self, row: dict[str, Any], **options: Any) -> str:
        # Missing fields remain distinguishable from explicit null values.
        payload = {key: row[key] for key in RENDER_FIELDS if key in row}
        key = hashlib.sha256(json.dumps([self.revision, payload, options],
            sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()).hexdigest()
        if self.db is not None:
            try:
                record = self.db.execute("SELECT digest, body FROM svg WHERE key=?", (key,)).fetchone()
                if record:
                    content = zlib.decompress(record[1])
                    if hashlib.sha256(content).hexdigest() == record[0]:
                        svg = content.decode("utf-8")
                        if svg.startswith("<svg") and svg.endswith("</svg>"):
                            self.hits += 1
                            return svg
            except (sqlite3.Error, zlib.error, UnicodeError, TypeError):
                pass
        self.misses += 1
        svg = self.renderer(row, **options)
        if self.db is not None:
            try:
                content = svg.encode("utf-8")
                self.db.execute("INSERT OR REPLACE INTO svg VALUES (?, ?, ?)",
                    (key, hashlib.sha256(content).hexdigest(), zlib.compress(content, 3)))
            except sqlite3.Error:
                pass
        return svg

    def close(self) -> None:
        if self.db is not None:
            try:
                count = self.db.execute("SELECT COUNT(*) FROM svg").fetchone()[0]
                if count > MAX_ENTRIES:
                    self.db.execute("DELETE FROM svg WHERE rowid IN (SELECT rowid FROM svg ORDER BY rowid LIMIT ?)",
                        (count - MAX_ENTRIES,))
                self.db.commit()
            except sqlite3.Error:
                pass
            finally:
                self.db.close()
                self.db = None
        print(f"Render cache: hits={self.hits}, misses={self.misses}")
