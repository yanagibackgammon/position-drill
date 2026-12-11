"""Content-addressed assets and compatible compact position datasets."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any


def compact_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def write_board_asset(dist: Path, directory: str, svg: str) -> str:
    """Content-address identical SVGs and keep unchanged diagrams cacheable."""
    content = svg.encode("utf-8")
    digest = hashlib.sha256(content).hexdigest()[:32]
    relative = f"assets/{directory}/{digest}.svg"
    path = dist / relative
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return relative


# Only fields required before an answer is loaded. Other fields are restored
# from the analysis chunk without dropping values or changing precision.
QUESTION_FIELDS = (
    "id", "decisionType", "decisionKind", "classification", "errorLoss",
    "matchLength", "playerScore", "opponentScore", "cubeValue", "cubeOwner", "diceValues",
    "isCrawford", "isPostCrawford", "quizPlayerScore", "quizOpponentScore",
    "position", "quizPosition", "xgid", "sourceFile", "sourcePath",
    "sourceFolder", "sourceUploadedAtMs", "isNew", "gameNumber", "moveNumber",
    "boardImage", "quizBoardImage", "analysisPath",
)
INTERN_FIELDS = {
    "decisionType", "decisionKind", "classification", "sourceFile",
    "sourcePath", "sourceFolder", "analysisPath",
}
ANALYSIS_CHUNK_SIZE = 12


def encode_question_index(meta: dict[str, Any], rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Encode sparse question rows with shared column names and string tables."""
    dictionaries: dict[str, list[str]] = {key: [] for key in QUESTION_FIELDS if key in INTERN_FIELDS}
    lookups: dict[str, dict[str, int]] = {key: {} for key in dictionaries}
    encoded = []
    for row in rows:
        values = []
        for key in QUESTION_FIELDS:
            value = row.get(key)
            if value is not None and key in dictionaries:
                lookup = lookups[key]
                if value not in lookup:
                    lookup[value] = len(dictionaries[key])
                    dictionaries[key].append(value)
                value = lookup[value]
            values.append(value)
        encoded.append(values)
    return {"format": 2, "meta": meta, "fields": list(QUESTION_FIELDS),
            "strings": dictionaries, "rows": encoded}


def write_split_dataset(dist: Path, data_dir: Path, payload: dict[str, Any]) -> None:
    """Publish a lightweight question index and bounded analysis chunks."""
    rows = payload["positions"]
    meta = {key: value for key, value in payload["meta"].items()
            if key not in {"matches", "generatedAt"}}
    index_rows = []
    chunks_by_path: dict[str, dict[str, Any]] = {}
    for kind in ("checker", "double", "take"):
        # Stable grouping by source reduces random chunk invalidation when
        # unrelated positions are added. Restore original index order below.
        group = sorted((row for row in rows if row["decisionKind"] == kind),
                       key=lambda row: (row.get("sourcePath", ""), row["id"]))
        for offset in range(0, len(group), ANALYSIS_CHUNK_SIZE):
            batch = group[offset:offset + ANALYSIS_CHUNK_SIZE]
            details = {row["id"]: {key: value for key, value in row.items()
                                   if key not in QUESTION_FIELDS or value is None}
                       for row in batch}
            content = compact_json(details)
            digest = hashlib.sha256(content.encode("utf-8")).hexdigest()[:32]
            relative = f"data/analysis/{kind}-{digest}.json"
            path = dist / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            chunks_by_path[relative] = details
            for row in batch:
                entry = {key: value for key, value in row.items()
                         if key not in {"candidates", "quizCandidates"}}
                entry["analysisPath"] = relative
                index_rows.append(entry)
    # Preserve the legacy dataset order and validate every row is represented.
    order = {row["id"]: i for i, row in enumerate(rows)}
    index_rows.sort(key=lambda row: order[row["id"]])
    if len(index_rows) != len(rows):
        raise RuntimeError("Split dataset is missing positions")
    index = {"meta": meta, "positions": index_rows}
    (data_dir / "index.json").write_text(compact_json(index), encoding="utf-8")
    compact_index = encode_question_index(meta, index_rows)
    for original, entry, encoded in zip(rows, index_rows, compact_index["rows"], strict=True):
        restored = {key: compact_index["strings"][key][value] if key in compact_index["strings"] else value
                    for key, value in zip(QUESTION_FIELDS, encoded, strict=True) if value is not None}
        relative = restored.pop("analysisPath")
        if {**restored, **chunks_by_path[relative][original["id"]]} != original:
            raise RuntimeError(f"Compact dataset round-trip mismatch: {original['id']}")
    print(f"Quality audit: compact round-trip verified for {len(rows)} positions.")
    (data_dir / "index-v2.json").write_text(compact_json(compact_index), encoding="utf-8")
    (data_dir / "manifest.json").write_text(
        compact_json({"contentVersion": meta["contentVersion"],
                      "positionCount": len(index_rows), "schemaVersion": 1}),
        encoding="utf-8",
    )
    print(f"Split dataset: compact index {len(compact_json(compact_index).encode('utf-8')):,} bytes; "
          f"legacy index {len(compact_json(index).encode('utf-8')):,} bytes; "
          f"full {len(compact_json(payload).encode('utf-8')):,} bytes.")


