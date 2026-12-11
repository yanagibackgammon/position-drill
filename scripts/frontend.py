"""Assemble the browser source fragments in a fixed, tested order.

The deployed site still makes one JavaScript and one CSS request. Fragments
share one application scope intentionally; no runtime module loader is needed.
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def frontend_manifest(root: Path = ROOT) -> dict[str, list[str]]:
    manifest = json.loads((root / "src/assets.json").read_text(encoding="utf-8"))
    for kind in ("javascript", "stylesheet"):
        names = manifest[kind]
        if not isinstance(names, list) or not names or len(set(names)) != len(names):
            raise ValueError(f"Invalid frontend manifest: {kind}")
        for name in names:
            path = root / name
            if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
                raise ValueError(f"Invalid frontend source: {name}")
    return manifest


def assemble_frontend(kind: str, root: Path = ROOT) -> str:
    names = frontend_manifest(root)[kind]
    return "".join((root / name).read_text(encoding="utf-8") for name in names)


def write_frontend(dist: Path, root: Path = ROOT) -> None:
    for kind, filename in (("javascript", "app.js"), ("stylesheet", "styles.css")):
        (dist / filename).write_text(assemble_frontend(kind, root), encoding="utf-8")
