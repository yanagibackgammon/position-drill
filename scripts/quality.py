"""Audit drill data before publication. Structural corruption blocks deployment.

Source-interpretation discrepancies are reported for review, not silently
rewritten. Logs are private to the build rather than part of the site.
"""
from __future__ import annotations

import hashlib
import math
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

RATES = ("winRate", "gammonWinRate", "backgammonWinRate", "loseRate", "gammonLoseRate", "backgammonLoseRate")
ASSET = re.compile(r"assets/(boards|boards-quiz|boards-moves)/([0-9a-f]{32})\.svg\Z")
EPS = 1e-6


def finite(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def valid_board(points: Any, *, terminal: bool = False) -> bool:
    if not isinstance(points, (list, tuple)) or len(points) != 26:
        return False
    if not all(type(n) is int and -15 <= n <= 15 for n in points):
        return False
    if points[0] > 0 or points[25] < 0:
        return False
    minimum = 0 if terminal else 1
    return (minimum <= sum(max(n, 0) for n in points) <= 15
            and minimum <= sum(max(-n, 0) for n in points) <= 15)


def reverse_board(points: Any) -> list[int]:
    return [-n for n in reversed(points)]


def board_pips(points: Any) -> tuple[int, int]:
    return (sum(i * max(n, 0) for i, n in enumerate(points)),
            sum((25-i) * max(-n, 0) for i, n in enumerate(points)))


def probability_issue(values: dict[str, Any], prefix: str = "", *, optional: bool = False) -> str | None:
    keys = [prefix + key[0].upper() + key[1:] if prefix else key for key in RATES]
    rates = [values.get(key) for key in keys]
    if all(n is None for n in rates):
        return None if optional else "missing"
    if any(not finite(n) or not 0 <= n <= 1 for n in rates):
        return "partial_or_invalid"
    w, gw, bg, l, gl, bl = rates
    if bg > gw + EPS or gw > w + EPS or bl > gl + EPS or gl > l + EPS:
        return "noncumulative"
    if abs(w + l - 1) > 0.02 + EPS:
        return "not_complementary"
    return None


class QualityAudit:
    def __init__(self, dist: Path):
        self.dist = dist
        self.stats: Counter[str] = Counter()
        self.errors: Counter[str] = Counter()
        self.notes: Counter[str] = Counter()
        self.examples: dict[str, list[str]] = defaultdict(list)
        self.assets: set[str] = set()
        self.identities: set[tuple[str, str]] = set()

    def issue(self, code: str, identity: str, *, critical: bool = True) -> None:
        (self.errors if critical else self.notes)[code] += 1
        if len(self.examples[code]) < 3:
            self.examples[code].append(identity)

    def board_asset(self, relative: Any, identity: str) -> None:
        match = ASSET.fullmatch(relative) if isinstance(relative, str) else None
        if not match:
            self.issue("asset_path", identity)
            return
        if relative in self.assets:
            return
        self.assets.add(relative)
        path = self.dist / relative
        if not path.is_file():
            self.issue("asset_missing", identity)
            return
        content = path.read_bytes()
        if hashlib.sha256(content).hexdigest()[:32] != match.group(2):
            self.issue("asset_hash", identity)
        if not content.startswith(b"<svg") or not content.endswith(b"</svg>"):
            self.issue("asset_svg", identity)

    def candidate_board(self, row: dict[str, Any], candidate: dict[str, Any], points: Any) -> None:
        identity = f"{row['id']} rank {candidate.get('rank')}"
        if not valid_board(points, terminal=True):
            self.issue("candidate_board_invalid", identity, critical=False)
            return
        if board_pips(points) != (candidate.get("pipBlack"), candidate.get("pipWhite")):
            self.issue("candidate_pip_mismatch", identity)
        self.stats["candidate_boards_checked"] += 1

    def row(self, row: dict[str, Any]) -> None:
        identity, kind = row["id"], row["decisionKind"]
        self.stats[f"rows_{kind}"] += 1
        board = row.get("position")
        if not valid_board(board):
            self.issue("question_board_invalid", identity, critical=False)
        cube = row.get("cubeValue")
        if type(cube) is not int or cube <= 0 or cube & (cube-1):
            self.issue("cube_value_invalid", identity)
        if row.get("cubeOwner") not in ("center", "onRoll", "opponent"):
            self.issue("cube_owner_invalid", identity)
        if row.get("xgid"):
            key = (kind, row["xgid"])
            if key in self.identities:
                self.issue("repeated_question_identity", identity, critical=False)
            self.identities.add(key)
        else:
            self.issue("missing_xgid", identity, critical=False)
        rates = probability_issue(row)
        if rates:
            self.issue("row_probability_" + rates, identity, critical=False)
        for key in ("boardImage", "quizBoardImage"):
            self.board_asset(row.get(key), identity)
        candidates = row.get("candidates") or []
        if not candidates:
            self.issue("missing_candidates", identity, critical=False)
            return
        if kind == "checker":
            dice = row.get("diceValues")
            if not isinstance(dice, list) or len(dice) != 2 or not all(type(n) is int and 1 <= n <= 6 for n in dice):
                self.issue("invalid_dice", identity, critical=False)
            rates = probability_issue(row, "preRoll", optional=True)
            if rates:
                self.issue("preroll_probability_" + rates, identity, critical=False)
            if row.get("bestAction") != candidates[0].get("action"):
                self.issue("checker_best_action_mismatch", identity)
            last_loss = -1.0
            best_equity = candidates[0].get("equity")
            for rank, candidate in enumerate(candidates, 1):
                cid = f"{identity} rank {rank}"
                if candidate.get("rank") != rank or not candidate.get("action"):
                    self.issue("checker_candidate_rank", cid)
                loss, equity = candidate.get("equityLoss"), candidate.get("equity")
                if not finite(loss) or loss < 0 or loss + EPS < last_loss:
                    self.issue("checker_candidate_loss", cid)
                elif finite(best_equity) and finite(equity):
                    if abs(loss - max(0, best_equity-equity)) > EPS:
                        self.issue("checker_equity_difference", cid)
                    last_loss = loss
                for key in ("pipBlack", "pipWhite"):
                    n = candidate.get(key)
                    if type(n) is not int or not 0 <= n <= 375:
                        self.issue("candidate_pip_range", cid, critical=False)
                self.board_asset(candidate.get("moveBoardImage"), cid)
                rates = probability_issue(candidate)
                if rates:
                    self.issue("checker_probability_" + rates, cid, critical=False)
        else:
            if row.get("isCrawford"):
                self.issue("cube_during_crawford", identity)
            if row.get("cubeOwner") == "opponent":
                self.issue("cube_owner_invalid", identity)
            if len(candidates) != 3 or [c.get("rank") for c in candidates] != [1, 2, 3]:
                self.issue("cube_candidate_shape", identity)
            values = [c.get("equityDifference") for c in candidates]
            if sum(n is None for n in values) != 1 or any(n is not None and not finite(n) for n in values):
                self.issue("cube_equity_reference", identity)
            elif any(n is not None and abs(n) >= 900 for n in values):
                self.issue("cube_equity_placeholder", identity, critical=False)
            best = row.get("bestAction", "")
            if best not in [c.get("action") for c in candidates] and not best.startswith("Too Good/"):
                self.issue("cube_best_action_mismatch", identity)
            if kind == "take":
                quiz = row.get("quizPosition")
                if valid_board(board) and quiz != reverse_board(board):
                    self.issue("take_board_orientation", identity)
                if row.get("quizPlayerScore") != row.get("opponentScore") or row.get("quizOpponentScore") != row.get("playerScore"):
                    self.issue("take_score_orientation", identity)
                if row.get("quizCubeValue") != 2 * row.get("cubeValue", 0):
                    self.issue("take_cube_transition", identity)
                responses = row.get("quizCandidates") or []
                if len(responses) != 2 or {c.get("action") for c in responses} != {"Take", "Pass"}:
                    self.issue("take_candidate_shape", identity)
                elif responses[0].get("action") != row.get("quizBestAction") or responses[0].get("equityDifference") is not None:
                    self.issue("take_best_action", identity)
                elif not finite(responses[1].get("equityDifference")) or responses[1]["equityDifference"] > EPS:
                    self.issue("take_equity_difference", identity)

    def finish(self) -> None:
        print("Quality audit: " + ", ".join(f"{k}={v}" for k, v in sorted(self.stats.items()))
              + f", unique_images={len(self.assets)}, structural_errors={sum(self.errors.values())}, review_notes={sum(self.notes.values())}")
        for level, issues in (("ERROR", self.errors), ("REVIEW", self.notes)):
            for code, count in sorted(issues.items()):
                print(f"{level} {code}: {count}; examples={', '.join(self.examples[code])}")
        if self.errors:
            raise RuntimeError("Quality audit blocked deployment; previous Pages release remains available")
