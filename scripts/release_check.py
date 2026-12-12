"""Fail closed on unexpected files, references or oversized public bundles."""
from __future__ import annotations

import gzip
import hashlib
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_ROOT = frozenset({"index.html", "privacy.html", "terms.html", "legal.css", "release.json", "app.js", "styles.css", "favicon.ico",
    "favicon-16x16.png", "favicon-32x32.png", "apple-touch-icon.png", ".nojekyll"})
PUBLIC_DATA = frozenset({"data/index.json", "data/index-v2.json", "data/positions.json", "data/manifest.json"})
ASSET_PATH = re.compile(r"assets/(boards|boards-quiz|boards-moves)/[0-9a-f]{32}\.svg\Z")
CHUNK_PATH = re.compile(r"data/analysis/(checker|double|take)-[0-9a-f]{32}\.json\Z")
# Conservative local regression budgets, not promises of network performance.
GZIP_BUDGETS = {"app.js": 100_000, "styles.css": 35_000, "data/index-v2.json": 650_000}
SITE_SIZE_BUDGET = 1_000_000_000


def allowed_public_path(relative: str) -> bool:
    return relative in PUBLIC_ROOT or relative in PUBLIC_DATA or bool(ASSET_PATH.fullmatch(relative) or CHUNK_PATH.fullmatch(relative))


def verify_release(dist: Path) -> dict[str, Any]:
    files = set()
    size = 0
    for path in dist.rglob("*"):
        if path.is_symlink():
            raise RuntimeError(f"Unexpected symlink: {path.relative_to(dist)}")
        if not path.is_file():
            continue
        relative = path.relative_to(dist).as_posix()
        if not allowed_public_path(relative):
            raise RuntimeError(f"Unexpected public file: {relative}")
        files.add(relative)
        size += path.stat().st_size
        if ASSET_PATH.fullmatch(relative) or CHUNK_PATH.fullmatch(relative):
            digest = re.search(r"([0-9a-f]{32})\.(?:svg|json)$", relative).group(1)
            if hashlib.sha256(path.read_bytes()).hexdigest()[:32] != digest:
                raise RuntimeError(f"Content hash mismatch: {relative}")
    if not PUBLIC_ROOT | PUBLIC_DATA <= files:
        raise RuntimeError(f"Missing public files: {sorted((PUBLIC_ROOT | PUBLIC_DATA)-files)}")
    if size > SITE_SIZE_BUDGET:
        raise RuntimeError(f"Site exceeds release size budget: {size}")
    manifest = json.loads((dist / "data/manifest.json").read_text())
    index = json.loads((dist / "data/index-v2.json").read_text())
    if index["meta"]["contentVersion"] != manifest["contentVersion"] or len(index["rows"]) != manifest["positionCount"]:
        raise RuntimeError("Manifest/index mismatch")
    for field in ("analysisPath", "boardImage", "quizBoardImage"):
        column = index["fields"].index(field)
        table = index["strings"].get(field)
        for row in index["rows"]:
            value = row[column]
            value = table[value] if table is not None else value
            if value not in files:
                raise RuntimeError(f"Missing compact index reference: {field}: {value}")
    html = (dist / "index.html").read_text()
    for name in ("app.js", "styles.css"):
        digest = hashlib.sha256((dist / name).read_bytes()).hexdigest()[:16]
        if f'{name}?v={digest}' not in html:
            raise RuntimeError(f"Invalid asset version: {name}")
    release = json.loads((dist / "release.json").read_text())
    if not re.fullmatch(r"[0-9a-f]{40}", release.get("revision", "")) or release.get("apiVersion") != 1 or release.get("schema") != 3:
        raise RuntimeError("Invalid release metadata")
    for name in ("app.js", "styles.css"):
        if release["assets"].get(name) != hashlib.sha256((dist / name).read_bytes()).hexdigest():
            raise RuntimeError(f"Release metadata hash mismatch: {name}")
    policy = (dist / "privacy.html").read_text()
    legacy_terms = (dist / "terms.html").read_text()
    if ('href="privacy.html"' not in html or 'href="terms.html"' in html
            or 'href="legal.css"' not in policy or 'id="terms"' not in policy
            or 'href="privacy.html#terms"' not in legacy_terms):
        raise RuntimeError("Missing combined legal page or legacy terms redirect")
    if "__CSS_VERSION__" in html or "__JS_VERSION__" in html:
        raise RuntimeError("Unresolved asset version")
    metrics = {"files": len(files), "siteBytes": size, "positions": manifest["positionCount"], "gzipBytes": {}}
    for name, budget in GZIP_BUDGETS.items():
        compressed = len(gzip.compress((dist / name).read_bytes(), compresslevel=6, mtime=0))
        metrics["gzipBytes"][name] = compressed
        if compressed > budget:
            raise RuntimeError(f"Compressed asset exceeds regression budget: {name}: {compressed} > {budget}")
    print("Release verification: " + json.dumps(metrics, sort_keys=True))
    return metrics


if __name__ == "__main__":
    verify_release(ROOT / "dist")
