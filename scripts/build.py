#!/usr/bin/env python3
"""Build the static backgammon drill database from XG/XGP files anywhere under positions/."""

from __future__ import annotations

import hashlib
import json
import re
import math
import shutil
import sys
import subprocess
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor"
if str(VENDOR) not in sys.path:
    sys.path.insert(0, str(VENDOR))

import xgread  # noqa: E402
from xgread import CubeAction, Evaluation, Move  # noqa: E402
from xgread._notation import _apply_moves  # noqa: E402

# Support both `python scripts/build.py` and imports by the regression suite.
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts import dataset  # noqa: E402
from scripts.boards import (  # noqa: E402
    cube_action_render_state, quiz_render_state, render_board_svg, svg_text,
)
from scripts.dataset import ANALYSIS_CHUNK_SIZE, compact_json, encode_question_index  # noqa: E402
from scripts.frontend import write_frontend  # noqa: E402
from scripts.quality import QualityAudit, valid_board, reverse_board  # noqa: E402
from scripts.render_cache import RenderCache  # noqa: E402

POSITIONS_DIR = ROOT / "positions"
# Parent of the directory-only migration. Preserve the exact previous
# git-log upload date for files moved in that commit, not the rename date.
POSITIONS_RENAME_PARENT = "65f9456ded99f0bf65fbeb15a22f348554b34e22"
DIST_DIR = ROOT / "dist"
BOARD_DIR = DIST_DIR / "assets" / "boards"
DATA_DIR = DIST_DIR / "data"
CONFIG_PATH = ROOT / "config.json"


SUPPORTED_XG_SUFFIXES = {".xg", ".xgp"}


def imported_source_files() -> list[Path]:
    """Return XG/XGP sources recursively, case-insensitively.

    GitHub Actions runs on Linux, where pathlib glob patterns are case-sensitive.
    eXtreme Gammon files can arrive as .XG/.XGP as well as lowercase, so suffix
    comparison must not rely on rglob("*.xgp").
    """
    return sorted(
        (
            path
            for path in POSITIONS_DIR.rglob("*")
            if path.is_file() and path.suffix.casefold() in SUPPORTED_XG_SUFFIXES
        ),
        key=lambda path: path.as_posix().casefold(),
    )


def is_xgp_source(source: Path) -> bool:
    return source.suffix.casefold() == ".xgp"


def source_location_fields(source: Path) -> dict[str, str]:
    """Return stable import-relative source location metadata.

    Position Drill accepts XG/XGP files recursively below positions/.  Keep both
    the basename and relative folder/path so the browser can filter questions
    by source folder without exposing repository-internal absolute paths.
    """
    try:
        relative = source.relative_to(POSITIONS_DIR)
    except ValueError:
        relative = Path(source.name)

    folder = relative.parent.as_posix()
    if folder == ".":
        folder = ""
    return {
        "sourceFile": relative.name,
        "sourceFolder": folder,
        "sourcePath": relative.as_posix(),
    }


def primary_decisions(source: Path, match: Any) -> list[Any]:
    """Return drill decisions for one source.

    XGP is a standalone-position export, not a played match.  When XG saves a
    checker-play position it may also attach a CubeAction record as context.
    In that case the Move is the actual drill question and the attached cube
    record must not create a second/spurious question.
    """
    decisions = list(match.decisions())
    if is_xgp_source(source) and any(isinstance(item.event, Move) for item in decisions):
        return [item for item in decisions if isinstance(item.event, Move)]
    return decisions


def xgp_identity(decisions: list[Any]) -> str:
    """Return a stable identity for a standalone XGP position export.

    Match.identity_hash intentionally hashes played history only.  Standalone
    XGP files often contain no played action, so many unrelated XGP positions
    otherwise collapse to the same match hash.  XGID + question kind describes
    the actual saved drill position and remains stable across re-analysis.
    """
    parts: list[str] = ["xgp-v1"]
    for decision in decisions:
        event = decision.event
        if isinstance(event, Move):
            kind = "checker"
        elif isinstance(event, CubeAction):
            kind = "take" if event.doubled and event.took is not None else "double"
        else:
            kind = type(event).__name__.casefold()
        parts.append(f"{kind}|{decision.xgid}")
    digest = hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()
    return f"xgpid1-{digest}"


def source_uploaded_at(source: Path) -> str:
    """Latest actual source upload/update, excluding the root-folder migration.

    Before the migration, dates used git log -1 on imports/<relative path>.
    A file whose most recent positions/ commit is the directory-only move
    retains that exact historical lookup. Later additions/edits use their
    own commit date normally, without an expensive rename-history scan.
    """
    try:
        relative = source.relative_to(ROOT).as_posix()
    except ValueError:
        return datetime.now(UTC).isoformat()

    def git_date(path: str, revision: str | None = None) -> str:
        command = ["git", "-C", str(ROOT), "log", "-1", "--format=%H%x09%P%x09%cI"]
        if revision:
            command.append(revision)
        command.extend(["--", path])
        try:
            result = subprocess.run(command, check=False, capture_output=True,
                                    text=True, timeout=10)
            if result.returncode == 0:
                return result.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
        return ""

    entry = git_date(relative)
    if entry:
        fields = entry.split("\t")
        if len(fields) == 3:
            _, parents, timestamp = fields
            if relative.startswith("positions/") and parents.split() == [POSITIONS_RENAME_PARENT]:
                legacy_path = "imports/" + relative.removeprefix("positions/")
                legacy = git_date(legacy_path, POSITIONS_RENAME_PARENT).split("\t")
                if len(legacy) == 3 and legacy[2]:
                    return legacy[2]
                # Do not silently reset a migrated source to New if its
                # historical date is unexpectedly unavailable.
                raise RuntimeError(f"Historical upload date unavailable for {relative}")
            if timestamp:
                return timestamp

    fallback = datetime.now(UTC).isoformat()
    print(f"WARNING: Git upload time unavailable for {source.name}; using build time {fallback}")
    return fallback


NEW_POSITION_WINDOW = timedelta(days=7)


def source_is_new(uploaded_at: str, now: datetime | None = None) -> bool:
    """Return whether an XG source belongs to New at build time.

    This is intentionally evaluated in Python during the Pages build so the
    browser does not have to parse Git timestamps or depend on the device clock.
    A small five-minute future tolerance covers clock skew.
    """
    try:
        uploaded = datetime.fromisoformat(uploaded_at.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return False

    if uploaded.tzinfo is None:
        uploaded = uploaded.replace(tzinfo=UTC)
    else:
        uploaded = uploaded.astimezone(UTC)

    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    else:
        current = current.astimezone(UTC)

    age = current - uploaded
    return timedelta(minutes=-5) <= age <= NEW_POSITION_WINDOW


def load_config() -> dict[str, Any]:
    defaults: dict[str, Any] = {
        "databaseTitle": "Position Drill",
        "errorThreshold": 0.02,
        "blunderThreshold": 0.08,
        "includeCheckerErrors": True,
        "includeCubeErrors": True,
        "includeTakeErrors": True,
        "anonymizeOpponents": False,
        "themeColor": "#B7924B",
    }
    if not CONFIG_PATH.exists():
        return defaults
    loaded = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    return {**defaults, **loaded}


def player_name(match: Any, sign: int) -> str:
    return match.header.player1 if sign == 1 else match.header.player2


def bottom_player_sign(match: Any) -> int:
    """Return the player displayed on the bottom side in the source XG file.

    Extreme Gammon stores the board orientation in MatchHeader.invert.  In the
    source files used by Position Drill, a positive value means Player 1 is on
    the bottom; a negative value means Player 2 is on the bottom.  Position
    Drill treats that bottom player as the drill owner, independent of name.
    """
    invert = int(match.header.invert)
    if invert > 0:
        return 1
    if invert < 0:
        return -1
    raise ValueError("XG board orientation is missing: MatchHeader.invert is 0")


def is_drill_owner(match: Any, player_sign: int) -> bool:
    return int(player_sign) == bottom_player_sign(match)


def classification(loss: float, blunder_threshold: float) -> str:
    return "Blunder" if loss >= blunder_threshold else "Error"


def valid_probability_evaluation(evaluation: Evaluation | None) -> bool:
    """Return True only for a real XG probability vector.

    Some XG files keep unused candidate slots with the NOT_ANALYSED sentinel
    (-1000) and an all-zero probability vector.  Those records are placeholders,
    not genuine 0% positions, and must never be published or used as fallbacks.
    """
    if evaluation is None:
        return False

    values = (
        evaluation.win_single,
        evaluation.win_gammon,
        evaluation.win_bg,
        evaluation.lose_single,
        evaluation.lose_gammon,
        evaluation.lose_bg,
        evaluation.equity,
    )
    if not all(math.isfinite(float(value)) for value in values):
        return False
    if abs(float(evaluation.equity) - float(xgread.NOT_ANALYSED)) < 1e-6:
        return False

    win = float(evaluation.win_single)
    win_g = float(evaluation.win_gammon)
    win_bg = float(evaluation.win_bg)
    lose = float(evaluation.lose_single)
    lose_g = float(evaluation.lose_gammon)
    lose_bg = float(evaluation.lose_bg)

    if not (0.0 <= win <= 1.0 and 0.0 <= lose <= 1.0):
        return False
    if not (0.0 <= win_bg <= win_g <= win + 1e-6):
        return False
    if not (0.0 <= lose_bg <= lose_g <= lose + 1e-6):
        return False
    return abs((win + lose) - 1.0) <= 0.02


def probability_fields(evaluation: Evaluation | None, invert: bool = False) -> dict[str, float | None]:
    if not valid_probability_evaluation(evaluation):
        return {
            "winRate": None,
            "gammonWinRate": None,
            "backgammonWinRate": None,
            "loseRate": None,
            "gammonLoseRate": None,
            "backgammonLoseRate": None,
            "equity": None,
        }

    # XG stores these fields cumulatively: win_single is total wins, win_gammon
    # includes backgammons, and lose_single is total losses.
    if invert:
        return {
            "winRate": evaluation.lose_single,
            "gammonWinRate": evaluation.lose_gammon,
            "backgammonWinRate": evaluation.lose_bg,
            "loseRate": evaluation.win_single,
            "gammonLoseRate": evaluation.win_gammon,
            "backgammonLoseRate": evaluation.win_bg,
            "equity": -evaluation.equity,
        }

    return {
        "winRate": evaluation.win_single,
        "gammonWinRate": evaluation.win_gammon,
        "backgammonWinRate": evaluation.win_bg,
        "loseRate": evaluation.lose_single,
        "gammonLoseRate": evaluation.lose_gammon,
        "backgammonLoseRate": evaluation.lose_bg,
        "equity": evaluation.equity,
    }


def played_move_evaluation(move: Move) -> Evaluation | None:
    """Return the analysed evaluation for the move that was actually played.

    XG usually lets ``Move.played_index`` identify the played candidate directly.
    Some exports omit that match in two recoverable situations:

    * dances / no-move turns, where XG stores a dummy candidate move sequence;
    * rare records where the played checker sequence itself is absent from the
      ranked list, but ``ErrMove`` still identifies its evaluation equity.

    Recover both so every non-opening checker turn can reuse the preceding
    move's after-move evaluation as the next player's exact pre-roll baseline.
    """
    played_index = move.played_index
    if played_index is not None and 0 <= played_index < len(move.candidates):
        evaluation = move.candidates[played_index].evaluation
        if valid_probability_evaluation(evaluation):
            return evaluation

    valid_candidates = [
        candidate for candidate in move.candidates
        if valid_probability_evaluation(candidate.evaluation)
    ]
    if not valid_candidates:
        return None

    # XG dances are encoded with no played checker hops, while the sole engine
    # candidate may contain dummy 0/0 hops.  There is still only one analysed
    # result, so it is unambiguous.
    if not move.moves and len(valid_candidates) == 1:
        return valid_candidates[0].evaluation

    # In a handful of XG records the played sequence is missing from the
    # candidate list even though ErrMove is present.  ErrMove is the equity loss
    # from the engine's best candidate, so it pins down the played evaluation's
    # equity.  Match that inferred equity back to the stored probability vector.
    if move.is_analysed and math.isfinite(float(move.error)):
        best_equity = max(float(candidate.evaluation.equity) for candidate in valid_candidates)
        target_equity = best_equity - abs(float(move.error))
        closest = min(
            valid_candidates,
            key=lambda candidate: abs(float(candidate.evaluation.equity) - target_equity),
        )
        if abs(float(closest.evaluation.equity) - target_equity) <= 1e-5:
            return closest.evaluation

    return None


def checker_pre_roll_probability_fields(decisions: list[Any], index: int) -> dict[str, float | None]:
    """Return Checker Play probabilities for the position before the dice roll.

    XG normally stores a CubeAction record immediately before every checker
    move. Its No Double (or accepted Double/Take) analysis evaluates the same
    board before the dice are rolled, so prefer that vector. If that cube
    analysis is unavailable and no cube was turned, the previous played checker
    move ends at the same board; invert that mover's evaluation into the current
    player's perspective.

    Never substitute the current played move's after-move evaluation. When an
    exact pre-roll vector is unavailable, publish nulls so the UI displays an
    em dash rather than misleading post-move percentages.
    """
    empty = probability_fields(None)
    if index < 0 or index >= len(decisions):
        return empty

    decision = decisions[index]
    move = getattr(decision, "event", None)
    if not isinstance(move, Move):
        return empty

    if index > 0:
        previous = decisions[index - 1]
        if previous.game_number == decision.game_number and isinstance(previous.event, CubeAction):
            previous_cube = previous.event
            if previous_cube.player == move.player:
                evaluation = (
                    previous_cube.double_take_analysis
                    if previous_cube.doubled and previous_cube.took
                    else previous_cube.no_double_analysis
                )
                if valid_probability_evaluation(evaluation):
                    return probability_fields(evaluation)

            # Once the cube was actually turned, an earlier checker evaluation
            # belongs to the old cube state and is not a valid fallback.
            if previous_cube.doubled:
                return empty

    # Normal no-double turn with missing cube analysis: use the preceding
    # opponent move's analysed played result, which is the same board before
    # this roll. XG stores it from that opponent's perspective.
    for prior_index in range(index - 1, -1, -1):
        prior = decisions[prior_index]
        if prior.game_number != decision.game_number:
            break
        prior_event = prior.event
        if isinstance(prior_event, CubeAction):
            continue
        if not isinstance(prior_event, Move):
            continue
        if prior_event.player == move.player:
            break
        evaluation = played_move_evaluation(prior_event)
        if valid_probability_evaluation(evaluation):
            return probability_fields(evaluation, invert=True)
        break

    return empty


def terminal_probability_fields(*, win: bool) -> dict[str, float]:
    """Return a terminal single-game result for an accepted Pass/Drop.

    Once a player passes, the game is over: the winner's game win rate is
    100%, the loser's is 0%, and no gammon/backgammon continuation remains.
    """
    return {
        "winRate": 1.0 if win else 0.0,
        "gammonWinRate": 0.0,
        "backgammonWinRate": 0.0,
        "loseRate": 0.0 if win else 1.0,
        "gammonLoseRate": 0.0,
        "backgammonLoseRate": 0.0,
        "equity": None,
    }


RATE_FIELD_KEYS = (
    "winRate",
    "gammonWinRate",
    "loseRate",
    "gammonLoseRate",
)


def first_available_evaluation(*evaluations: Evaluation | None) -> Evaluation | None:
    """Return the first genuine probability vector available for this position."""
    return next((evaluation for evaluation in evaluations if valid_probability_evaluation(evaluation)), None)


def valid_probability_mapping(values: dict[str, Any]) -> bool:
    """Validate the four rates after they have been converted to JSON fields."""
    try:
        win = float(values["winRate"])
        win_g = float(values["gammonWinRate"])
        lose = float(values["loseRate"])
        lose_g = float(values["gammonLoseRate"])
    except (KeyError, TypeError, ValueError):
        return False
    if not all(math.isfinite(value) for value in (win, win_g, lose, lose_g)):
        return False
    if not (0.0 <= win_g <= win <= 1.0 and 0.0 <= lose_g <= lose <= 1.0):
        return False
    return abs((win + lose) - 1.0) <= 0.02


def ensure_row_probabilities(row: dict[str, Any]) -> None:
    """Guarantee that every published position has W/GW/L/GL values.

    XG does not attach a probability vector to the terminal Pass action itself.
    In that case the probability vector from another analysed action at the same
    pre-response position (normally Double/Take) is the correct display source.
    We never invent percentages: if no analysed vector exists anywhere in the
    row, the build fails instead of publishing blank rates.
    """
    if valid_probability_mapping(row):
        return

    candidates = row.get("candidates") or []
    fallback = next((candidate for candidate in candidates if valid_probability_mapping(candidate)), None)
    if fallback is not None:
        for key in (*RATE_FIELD_KEYS, "backgammonWinRate", "backgammonLoseRate", "equity"):
            if fallback.get(key) is not None:
                row[key] = fallback[key]

    if not valid_probability_mapping(row):
        raise RuntimeError(
            f"No valid probability vector for {row.get('id', 'unknown position')}. "
            "The XG record contains only unanalysed placeholder data."
        )


def event_id(match_hash: str, game_number: int, move_number: int, decision_type: str, actor: str) -> str:
    raw = f"{match_hash}|{game_number}|{move_number}|{decision_type}|{actor.casefold()}"
    return "POS-" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12].upper()


def score_for_sign(decision: Any, sign: int) -> tuple[int, int]:
    if sign == 1:
        return decision.score1, decision.score2
    return decision.score2, decision.score1


def cube_value_number(cube_value: int) -> int:
    return 1 if cube_value == 0 else 2 ** abs(cube_value)


def invalid_match_cube_reason(match: Any, decision: Any, cube: CubeAction) -> str | None:
    """Return why this cube decision is not legal in match play.

    The important match-play rule is the dead-cube rule: a player may not
    redouble when the cube's *current* value is already sufficient for that
    player to win the match.  Therefore a 7-point match can legally contain a
    4 -> 8 redouble, but never an 8 -> 16 redouble.

    Money / Unlimited play is intentionally exempt from match-score checks.
    """
    match_length = int(match.header.match_length)
    if match_length <= 0 or match_length >= 99999:
        return None

    game = next(
        (item for item in match.games if item.header.game_number == decision.game_number),
        None,
    )
    if game is not None and game.header.crawford_apply:
        return "doubling cube is unavailable in the Crawford game"

    actor_score, _ = score_for_sign(decision, cube.player)
    actor_away = match_length - int(actor_score)
    current_cube = cube_value_number(cube.cube_value)

    if actor_away <= 0:
        return "match has already been won"
    if current_cube >= actor_away:
        return (
            f"dead cube: current cube {current_cube} is already sufficient "
            f"for the doubler at {actor_away}-away"
        )

    # A redouble is only available to the current cube owner.
    if cube.cube_value != 0:
        owner_sign = 1 if cube.cube_value > 0 else -1
        if owner_sign != int(cube.player):
            return "redouble attempted by the player who does not own the cube"

    return None


def position_for_view(points: tuple[int, ...] | list[int], black_sign: int) -> list[int]:
    """Return a board normalized so the selected player is black/on-roll.

    xgread stores point signs from player 1's perspective.  When player 2 is
    shown as black, reverse the point numbers, swap the bars, and invert signs.
    """
    source = [int(value) for value in points]
    if black_sign == 1:
        return source

    flipped = [0] * 26
    flipped[0] = -source[25]
    flipped[25] = -source[0]
    for point in range(1, 25):
        flipped[point] = -source[25 - point]
    return flipped


def cube_owner_for_view(cube_value: int, black_sign: int) -> str:
    """Map XG's player-relative cube sign to the displayed black/white view."""
    if cube_value == 0:
        return "center"
    owner_sign = 1 if cube_value > 0 else -1
    return "onRoll" if owner_sign == black_sign else "opponent"


def compact_move_notation(
    notation: str,
    dice: tuple[int, int] | list[int] | None = None,
) -> str:
    """Render checker notation compactly, matching XG2 doubles conventions.

    The base xgread formatter deliberately avoids joining through an
    intermediate point when several checkers enter or leave that point.  XG2
    is more aggressive for doubles: it prefers to continue one of the moved
    checkers through the shared point.  For example::

      13/11 8/6 6/4 6/4* -> 13/11 8/4* 6/4
      8/6 6/5 6/5*       -> 8/5* 6/5
      Bar/23* 6/4 4/2(2) -> Bar/23* 6/2 4/2
      Bar/24 24/23(2) 9/8 -> Bar/23 24/23 9/8

    Non-doubles keep the previous behaviour: identical displayed segments are
    grouped as ``(2)``, ``(3)``, etc., with a hit marker if any copy hits.
    """
    text = str(notation)
    tokens = text.split()
    if len(tokens) < 2:
        return text

    # Each entry is [source, destination, hit, original_order].  Expand an
    # existing ``(n)`` so the doubles-specific chaining step can move just one
    # checker from a repeated segment.  ``*(n)`` means the group contains a hit;
    # only one of identical arrivals can hit the blot, so only one expanded copy
    # carries the star.
    segments: list[list[Any]] = []
    for order, token in enumerate(tokens):
        match = re.fullmatch(r"([^/\s]+)/([^/\s]+?)(\*)?(?:\((\d+)\))?", token)
        if not match:
            # Preserve an unrecognised token as an opaque segment.  It cannot
            # participate in chaining, but grouping below will still leave it
            # intact.
            segments.append([token, "", False, order])
            continue

        source = match.group(1)
        destination = match.group(2)
        has_hit = bool(match.group(3))
        count = max(1, int(match.group(4) or 1))
        for copy_index in range(count):
            segments.append([source, destination, has_hit and copy_index == 0, order + copy_index / 100.0])

    is_double = bool(dice and len(dice) >= 2 and int(dice[0]) == int(dice[1]))
    if is_double:
        # XG2's doubles notation follows one checker through a shared
        # intermediate point even when more than one checker also leaves that
        # point.  Never hide a hit at the intermediate point.  When one of the
        # outgoing copies hits, consume that copy first so the star stays on the
        # continued checker (e.g. 8/5* 6/5 rather than 8/5 6/5*).
        while True:
            pair: tuple[int, int] | None = None
            best_key: tuple[int, float, float] | None = None

            for incoming_index, incoming in enumerate(segments):
                source, intermediate, incoming_hit, incoming_order = incoming
                if incoming_hit or not intermediate:
                    continue
                for outgoing_index, outgoing in enumerate(segments):
                    if incoming_index == outgoing_index:
                        continue
                    outgoing_source, _, outgoing_hit, outgoing_order = outgoing
                    if intermediate != outgoing_source:
                        continue

                    # Prefer a hitting continuation, then preserve the source
                    # order produced by xgread as a deterministic tiebreaker.
                    key = (0 if outgoing_hit else 1, float(incoming_order), float(outgoing_order))
                    if best_key is None or key < best_key:
                        best_key = key
                        pair = (incoming_index, outgoing_index)

            if pair is None:
                break

            incoming_index, outgoing_index = pair
            incoming = segments[incoming_index]
            outgoing = segments[outgoing_index]
            merged = [incoming[0], outgoing[1], bool(outgoing[2]), min(float(incoming[3]), float(outgoing[3]))]

            # Remove higher index first, then append the merged path.  A second
            # pass may extend it again (e.g. four identical dice used by one
            # checker over several points).
            for index in sorted(pair, reverse=True):
                segments.pop(index)
            segments.append(merged)

    def point_rank(name: str) -> int:
        if name == "Bar":
            return 25
        if name == "Off":
            return -1
        try:
            return int(name)
        except (TypeError, ValueError):
            return -2

    # XG display order is source point descending.  For a shared source, show
    # the higher destination first.  This also restores the canonical order
    # after doubles-specific paths have been merged above.
    segments.sort(
        key=lambda item: (
            -point_rank(str(item[0])),
            -point_rank(str(item[1])),
            float(item[3]),
        )
    )

    grouped: dict[tuple[str, str], dict[str, int | bool]] = {}
    order: list[tuple[str, str]] = []
    opaque: list[str] = []

    for source, destination, is_hit, _ in segments:
        if not destination:
            opaque.append(str(source))
            continue
        key = (str(source), str(destination))
        if key not in grouped:
            grouped[key] = {"count": 0, "hit": False}
            order.append(key)
        grouped[key]["count"] = int(grouped[key]["count"]) + 1
        grouped[key]["hit"] = bool(grouped[key]["hit"]) or bool(is_hit)

    compacted: list[str] = []
    for source, destination in order:
        info = grouped[(source, destination)]
        count = int(info["count"])
        hit = "*" if info["hit"] else ""
        suffix = f"({count})" if count > 1 else ""
        compacted.append(f"{source}/{destination}{hit}{suffix}")

    compacted.extend(opaque)
    return " ".join(compacted)


def checker_move_highlights(
    before_view: list[int],
    after_view: list[int],
    mover_sign: int,
) -> dict[str, Any]:
    """Return the moved checkers' final locations in the displayed position.

    The move itself can contain chained hops (13/8/5), hits, bar entries and
    bear-offs.  Comparing only the mover's checker counts before/after leaves
    intermediate points unhighlighted and does not accidentally highlight an
    opponent checker sent to the bar by a hit.
    """
    sign = 1 if int(mover_sign) >= 0 else -1

    def side_count(value: int) -> int:
        return max(sign * int(value), 0)

    points: dict[str, int] = {}
    for point in range(26):
        increase = side_count(after_view[point]) - side_count(before_view[point])
        if increase > 0:
            points[str(point)] = increase

    before_on_board = sum(side_count(value) for value in before_view)
    after_on_board = sum(side_count(value) for value in after_view)
    off_increase = max(0, before_on_board - after_on_board)

    # A checker hit by the mover is the only opponent checker that actually
    # moves during this checker play.  Track the increase on the opponent bar
    # separately so the rendered result can outline only the newly hit
    # checker(s), even when the opponent already had checkers on the bar.
    opponent_sign = -sign

    def opponent_side_count(value: int) -> int:
        return max(opponent_sign * int(value), 0)

    # In the normalized display, the opponent bar is index 0 when the mover is
    # black/on-roll (the normal rendered case), and index 25 for the mirrored
    # case.  Derive the bar slot from the mover sign instead of assuming black.
    opponent_bar_index = 0 if sign == 1 else 25
    opponent_bar_increase = max(
        0,
        opponent_side_count(after_view[opponent_bar_index])
        - opponent_side_count(before_view[opponent_bar_index]),
    )

    return {
        "sign": sign,
        "points": points,
        "off": off_increase,
        "opponentBar": opponent_bar_increase,
    }


def pip_counts_for_view(points: list[int] | tuple[int, ...]) -> tuple[int, int]:
    """Return displayed black/white pip counts for a normalized board view."""
    black = sum(point * max(int(points[point]), 0) for point in range(1, 25))
    black += 25 * max(int(points[25]), 0)
    white = sum((25 - point) * max(-int(points[point]), 0) for point in range(1, 25))
    white += 25 * max(-int(points[0]), 0)
    return black, white


def candidate_payload(move: Move) -> list[dict[str, Any]]:
    """Return only genuinely analysed checker candidates, best to worst.

    XG may store the played move in an unused candidate slot whose evaluation is
    all zero and whose equity is -1000.  Filtering those placeholders prevents
    both false 0.0% rates and absurd -1000.xxx error values.

    Internal ``_positionAfter`` / ``_moveHighlights`` fields are consumed later
    by the build step to render selectable move-result boards.
    """
    valid_candidates = [
        candidate for candidate in move.candidates
        if valid_probability_evaluation(candidate.evaluation)
    ]
    valid_candidates.sort(key=lambda candidate: float(candidate.evaluation.equity), reverse=True)
    if not valid_candidates:
        return []

    before_view = position_for_view(move.position_before.points, move.player)
    mover_sign = 1 if int(move.player) >= 0 else -1
    best_equity = float(valid_candidates[0].evaluation.equity)
    rows: list[dict[str, Any]] = []
    for rank, candidate in enumerate(valid_candidates, start=1):
        equity_loss = max(0.0, best_equity - float(candidate.evaluation.equity))
        after_points, _ = _apply_moves(candidate.moves, move.position_before)
        after_view = position_for_view(after_points, move.player)
        pip_black, pip_white = pip_counts_for_view(after_view)
        rows.append(
            {
                "rank": rank,
                "action": compact_move_notation(xgread.format_moves(candidate.moves, move.position_before), move.dice),
                "equityLoss": equity_loss,
                "pipBlack": pip_black,
                "pipWhite": pip_white,
                "_positionAfter": after_view,
                "_moveHighlights": checker_move_highlights(before_view, after_view, mover_sign),
                **probability_fields(candidate.evaluation),
            }
        )
    return rows


def cube_action_labels(cube: CubeAction) -> dict[str, str]:
    """Return XG-style action labels for an initial double or a redouble."""
    offer = "Double" if cube.cube_value == 0 else "Redouble"
    return {
        "no_offer": f"No {offer}",
        "take": f"{offer}/Take",
        "pass": f"{offer}/Pass",
    }


def cube_candidate_payload(
    cube: CubeAction,
    position_evaluation: Evaluation | None,
) -> list[dict[str, Any]]:
    """Return the three XG cube outcomes in a fixed order.

    The comparison reference follows XG's selected cube decision:

    - No Double / No Redouble / Too Good -> no-offer row
    - Double/Take / Redouble/Take -> take row
    - Double/Pass / Redouble/Pass -> pass row

    The reference row is left blank instead of displaying +0.000.  Other rows
    show their signed equity difference from that reference.
    """
    labels = cube_action_labels(cube)
    best_action = best_double_action(cube)

    no_offer_equity = float(cube.no_double_equity)
    take_equity = float(cube.double_take_equity)
    pass_equity = float(cube.double_drop_equity)

    if best_action == labels["take"]:
        reference_key = "take"
        reference_equity = take_equity
    elif best_action == labels["pass"]:
        reference_key = "pass"
        reference_equity = pass_equity
    else:
        # No Double / No Redouble and both Too Good variants compare against
        # continuing without turning the cube.
        reference_key = "no_offer"
        reference_equity = no_offer_equity

    current_cube = cube_value_number(cube.cube_value)
    current_owner = "center" if cube.cube_value == 0 else "onRoll"
    raw_rows = [
        (
            "no_offer",
            labels["no_offer"],
            no_offer_equity,
            first_available_evaluation(cube.no_double_analysis, position_evaluation),
        ),
        ("take", labels["take"], take_equity, position_evaluation),
        ("pass", labels["pass"], pass_equity, None),
    ]

    return [
        {
            "rank": order,
            "action": action,
            "equityDifference": None if key == reference_key else equity - reference_equity,
            "cubeValue": current_cube if key == "no_offer" else current_cube * 2,
            "cubeOwner": current_owner if key == "no_offer" else "opponent",
            **(
                terminal_probability_fields(win=True)
                if key == "pass"
                else probability_fields(evaluation)
            ),
        }
        for order, (key, action, equity, evaluation) in enumerate(raw_rows, start=1)
    ]

def make_checker_row(
    match: Any,
    decision: Any,
    move: Move,
    cfg: dict[str, Any],
    *,
    standalone: bool = False,
    source_identity: str | None = None,
    pre_roll_rates: dict[str, float | None] | None = None,
) -> dict[str, Any] | None:
    actor = player_name(match, move.player)
    if not cfg["includeCheckerErrors"]:
        return None
    if not standalone and not is_drill_owner(match, move.player):
        return None

    played_index = move.played_index
    played_candidate = move.candidates[played_index] if played_index is not None else None

    # move.error is XG's authoritative error for the move actually played.
    # A matched candidate can be an unanalysed placeholder with equity -1000,
    # so its derived equity_loss must not be used as the displayed error.
    loss = abs(float(move.error)) if move.is_analysed and math.isfinite(float(move.error)) else 0.0
    actual_evaluation = first_available_evaluation(
        played_candidate.evaluation if played_candidate is not None else None,
        move.analysis,
        *(candidate.evaluation for candidate in move.candidates),
    )

    checker_candidates = candidate_payload(move)
    if standalone:
        # XGP is a saved analysis position.  It commonly has ErrMove=-1000
        # because there is no historical "played mistake" to score.  The
        # candidate analysis itself is the authoritative payload.
        if not checker_candidates:
            return None
        loss = 0.0
    elif loss + 1e-12 < float(cfg["errorThreshold"]):
        return None

    best_action = checker_candidates[0]["action"] if checker_candidates else "—"
    actor_score, opponent_score = score_for_sign(decision, move.player)
    opponent = player_name(match, -move.player)
    identity = source_identity or match.identity_hash
    row_id = event_id(identity, decision.game_number, decision.move_number, "checker", actor)
    pre_roll = pre_roll_rates if pre_roll_rates is not None else probability_fields(None)
    pre_roll_fields = {
        "preRollWinRate": pre_roll.get("winRate"),
        "preRollGammonWinRate": pre_roll.get("gammonWinRate"),
        "preRollBackgammonWinRate": pre_roll.get("backgammonWinRate"),
        "preRollLoseRate": pre_roll.get("loseRate"),
        "preRollGammonLoseRate": pre_roll.get("gammonLoseRate"),
        "preRollBackgammonLoseRate": pre_roll.get("backgammonLoseRate"),
        "preRollEquity": pre_roll.get("equity"),
    }

    return {
        "id": row_id,
        "decisionType": "checker",
        "decisionKind": "checker",
        "decisionLabel": "Checker Play",
        "classification": "Position" if standalone else classification(loss, float(cfg["blunderThreshold"])),
        "errorLoss": loss,
        "player": actor,
        "opponent": opponent,
        "onRollPlayer": actor,
        "onRollOpponent": opponent,
        "sourceFile": "",
        "matchId": identity,
        "matchLength": match.header.match_length,
        "gameNumber": decision.game_number,
        "moveNumber": decision.move_number,
        "playerScore": actor_score,
        "opponentScore": opponent_score,
        "onRollScore": actor_score,
        "onRollOpponentScore": opponent_score,
        "dice": f"{move.dice[0]}{move.dice[1]}",
        "diceValues": list(move.dice),
        "playedAction": "" if standalone else compact_move_notation(move.notation, move.dice),
        "bestAction": best_action,
        "xgid": decision.xgid,
        "cubeValue": cube_value_number(move.cube_value),
        "cubeOwner": cube_owner_for_view(move.cube_value, move.player),
        "position": position_for_view(move.position_before.points, move.player),
        "candidates": checker_candidates,
        **probability_fields(actual_evaluation),
        **pre_roll_fields,
        "matchDate": match.header.date.date().isoformat() if match.header.date else None,
    }


def cube_response(cube: CubeAction) -> str:
    """Return the responder's optimal action after a double or redouble."""
    return "Take" if cube.double_take_equity <= cube.double_drop_equity else "Pass"


def non_double_action(cube: CubeAction) -> str:
    """Return the best no-cube label, preserving XG's Too Good distinction.

    No Double and Too Good both decline to turn the cube.  XG distinguishes
    Too Good when playing on has more equity than cashing the game at the
    Double/Pass value.  The opponent's optimal response determines whether the
    displayed suffix is Take or Pass, including the rare Too Good/Take case.
    """
    response = cube_response(cube)
    if float(cube.no_double_equity) > float(cube.double_drop_equity) + 1e-12:
        return f"Too Good/{response}"
    return cube_action_labels(cube)["no_offer"]


def best_double_action(cube: CubeAction) -> str:
    labels = cube_action_labels(cube)
    response = cube_response(cube)
    effective_double = min(cube.double_take_equity, cube.double_drop_equity)
    if effective_double > cube.no_double_equity + 1e-12:
        return labels["take"] if response == "Take" else labels["pass"]
    return non_double_action(cube)

def make_double_row(
    match: Any,
    decision: Any,
    cube: CubeAction,
    cfg: dict[str, Any],
    *,
    standalone: bool = False,
    source_identity: str | None = None,
) -> dict[str, Any] | None:
    actor_sign = cube.player
    actor = player_name(match, actor_sign)
    if not cfg["includeCubeErrors"]:
        return None
    if not standalone and not is_drill_owner(match, actor_sign):
        return None

    loss = abs(float(cube.error_double))
    if standalone:
        # Standalone XGP cube positions normally carry ErrCube=-1000 even
        # though their No Double / Double analysis is fully populated.
        analysis_values = (
            cube.no_double_equity,
            cube.double_take_equity,
            cube.double_drop_equity,
        )
        if not all(math.isfinite(float(value)) for value in analysis_values):
            return None
        loss = 0.0
    elif cube.error_double == xgread.NOT_ANALYSED or loss + 1e-12 < float(cfg["errorThreshold"]):
        return None

    invalid_reason = invalid_match_cube_reason(match, decision, cube)
    if invalid_reason is not None:
        print(
            "WARNING: Skipping invalid Double Action "
            f"{match.identity_hash} Game{decision.game_number} Move{decision.move_number}: "
            f"{invalid_reason}"
        )
        return None

    labels = cube_action_labels(cube)
    actual = (
        non_double_action(cube)
        if not cube.doubled
        else (labels["take"] if cube.took else labels["pass"])
    )
    position_evaluation = first_available_evaluation(
        cube.double_take_analysis,
        cube.no_double_analysis,
    )
    if not cube.doubled:
        actual_eval = first_available_evaluation(cube.no_double_analysis, position_evaluation)
    else:
        # Pass is terminal and therefore has no probability vector of its own.
        # Use the analysed Double/Take continuation from the same position.
        actual_eval = position_evaluation

    actor_score, opponent_score = score_for_sign(decision, actor_sign)
    opponent = player_name(match, -actor_sign)
    identity = source_identity or match.identity_hash
    row_id = event_id(identity, decision.game_number, decision.move_number, "double", actor)
    return {
        "id": row_id,
        "decisionType": "cube",
        "decisionKind": "double",
        "decisionLabel": "Cube Action",
        "classification": "Position" if standalone else classification(loss, float(cfg["blunderThreshold"])),
        "errorLoss": loss,
        "player": actor,
        "opponent": opponent,
        "onRollPlayer": actor,
        "onRollOpponent": opponent,
        "sourceFile": "",
        "matchId": identity,
        "matchLength": match.header.match_length,
        "gameNumber": decision.game_number,
        "moveNumber": decision.move_number,
        "playerScore": actor_score,
        "opponentScore": opponent_score,
        "onRollScore": actor_score,
        "onRollOpponentScore": opponent_score,
        "dice": "—",
        "diceValues": [],
        "playedAction": "" if standalone else actual,
        "bestAction": best_double_action(cube),
        "xgid": decision.xgid,
        "cubeValue": cube_value_number(cube.cube_value),
        # A legal cube action can only be made with the cube centered or owned
        # by the doubler, who is always displayed as black.
        "cubeOwner": "center" if cube.cube_value == 0 else "onRoll",
        "position": position_for_view(cube.position.points, actor_sign),
        "candidates": cube_candidate_payload(cube, position_evaluation),
        **probability_fields(actual_eval),
        "matchDate": match.header.date.date().isoformat() if match.header.date else None,
    }


def take_quiz_candidate_payload(cube: CubeAction) -> list[dict[str, Any]]:
    """Return Take/Pass choices from the responder's perspective.

    XG stores cube equities from the doubler's perspective.  A responder wants
    the lower doubler equity, so negate both values before comparing them.
    The best response is listed first and the alternative shows its equity
    difference from the responder's best choice.
    """
    responder_rows = [
        ("Take", -float(cube.double_take_equity)),
        ("Pass", -float(cube.double_drop_equity)),
    ]
    responder_rows.sort(key=lambda item: item[1], reverse=True)
    best_equity = responder_rows[0][1]
    offered_cube = cube_value_number(cube.cube_value) * 2
    take_rates = probability_fields(
        first_available_evaluation(cube.double_take_analysis, cube.no_double_analysis),
        invert=True,
    )
    rows: list[dict[str, Any]] = []
    for rank, (action, equity) in enumerate(responder_rows, start=1):
        rows.append(
            {
                "rank": rank,
                "action": action,
                "equityDifference": None if rank == 1 else equity - best_equity,
                "cubeValue": offered_cube,
                # In the Take drill view the responder is black/bottom.  Once
                # Take is chosen the cube belongs to that black player; for a
                # Pass we keep the offered cube in the same visible location
                # to show the action being answered.
                "cubeOwner": "onRoll",
                **(
                    take_rates
                    if action == "Take"
                    else terminal_probability_fields(win=False)
                ),
            }
        )
    return rows


def make_take_row(
    match: Any,
    decision: Any,
    cube: CubeAction,
    cfg: dict[str, Any],
    *,
    standalone: bool = False,
    source_identity: str | None = None,
) -> dict[str, Any] | None:
    if not cube.doubled or cube.took is None or not cfg["includeTakeErrors"]:
        return None

    taker_sign = -cube.player
    taker = player_name(match, taker_sign)
    if not standalone and not is_drill_owner(match, taker_sign):
        return None

    loss = abs(float(cube.error_take))
    if standalone:
        analysis_values = (cube.double_take_equity, cube.double_drop_equity)
        if not all(math.isfinite(float(value)) for value in analysis_values):
            return None
        loss = 0.0
    elif cube.error_take == xgread.NOT_ANALYSED or loss + 1e-12 < float(cfg["errorThreshold"]):
        return None

    invalid_reason = invalid_match_cube_reason(match, decision, cube)
    if invalid_reason is not None:
        print(
            "WARNING: Skipping invalid Take Action "
            f"{match.identity_hash} Game{decision.game_number} Move{decision.move_number}: "
            f"{invalid_reason}"
        )
        return None

    labels = cube_action_labels(cube)
    actual = labels["take"] if cube.took else labels["pass"]
    # Even though the recorded error belongs to the responder, the combined
    # Cube Action row is displayed from the doubler's perspective.  Its bold
    # heading must therefore show the best decision for the whole cube action,
    # including No Double and Too Good outcomes.
    best = best_double_action(cube)
    # A terminal Pass has no separate probability vector.  The Double/Take
    # analysis describes the same pre-response board and supplies W/GW/L/GL.
    actual_eval = first_available_evaluation(
        cube.double_take_analysis,
        cube.no_double_analysis,
    )

    # The displayed Take quiz is the state immediately before the offer, but
    # keeps the drill owner (the receiver/taker) as black/bottom.  The doubler
    # is therefore white/top and is the on-roll side.
    doubler_sign = cube.player
    doubler = player_name(match, doubler_sign)
    doubler_score, taker_score = score_for_sign(decision, doubler_sign)
    quiz_rates = probability_fields(actual_eval, invert=True)
    identity = source_identity or match.identity_hash
    row_id = event_id(identity, decision.game_number, decision.move_number, "take", taker)

    return {
        "id": row_id,
        "decisionType": "cube",
        "decisionKind": "take",
        "decisionLabel": "Cube Action",
        "classification": "Position" if standalone else classification(loss, float(cfg["blunderThreshold"])),
        "errorLoss": loss,
        "player": doubler,
        "opponent": taker,
        "onRollPlayer": doubler,
        "onRollOpponent": taker,
        "sourceFile": "",
        "matchId": identity,
        "matchLength": match.header.match_length,
        "gameNumber": decision.game_number,
        "moveNumber": decision.move_number,
        "playerScore": doubler_score,
        "opponentScore": taker_score,
        "onRollScore": doubler_score,
        "onRollOpponentScore": taker_score,
        "dice": "—",
        "diceValues": [],
        "playedAction": "" if standalone else actual,
        "bestAction": best,
        "quizBestAction": cube_response(cube),
        "quizPlayedAction": "" if standalone else ("Take" if cube.took else "Pass"),
        "quizCandidates": take_quiz_candidate_payload(cube),
        "xgid": decision.xgid,
        "cubeValue": cube_value_number(cube.cube_value),
        # Main positions view: historical doubler perspective.
        "cubeOwner": "center" if cube.cube_value == 0 else "onRoll",
        "position": position_for_view(cube.position.points, doubler_sign),
        # Receiver/taker perspective used by the Take Action diagram and game info.
        "quizPosition": position_for_view(cube.position.points, taker_sign),
        "quizPlayer": taker,
        "quizOpponent": doubler,
        "quizPlayerScore": taker_score,
        "quizOpponentScore": doubler_score,
        "quizOnRollScore": taker_score,
        "quizOnRollOpponentScore": doubler_score,
        # Offered-cube response values are retained for Take/Pass analysis only.
        # The diagram/game info use cubeValue above, i.e. the pre-offer cube.
        "quizCubeValue": cube_value_number(cube.cube_value) * 2,
        "quizCubeOwner": "opponent",
        "quizWinRate": quiz_rates["winRate"],
        "quizGammonWinRate": quiz_rates["gammonWinRate"],
        "quizBackgammonWinRate": quiz_rates["backgammonWinRate"],
        "quizLoseRate": quiz_rates["loseRate"],
        "quizGammonLoseRate": quiz_rates["gammonLoseRate"],
        "quizBackgammonLoseRate": quiz_rates["backgammonLoseRate"],
        "candidates": cube_candidate_payload(cube, actual_eval),
        **probability_fields(actual_eval),
        "matchDate": match.header.date.date().isoformat() if match.header.date else None,
    }


VALID_DECISION_KINDS = frozenset({"checker", "double", "take"})


def validate_output_rows(rows: list[dict[str, Any]]) -> None:
    """Validate generated rows before anything is published."""
    seen_ids: set[str] = set()

    for row in rows:
        row_id = str(row.get("id") or "")
        if not row_id:
            raise RuntimeError("Generated position is missing an id")
        if row_id in seen_ids:
            raise RuntimeError(f"Duplicate generated position id: {row_id}")
        seen_ids.add(row_id)

        kind = row.get("decisionKind")
        if kind not in VALID_DECISION_KINDS:
            raise RuntimeError(f"Invalid decision kind for {row_id}: {kind!r}")

        source_file = str(row.get("sourceFile") or "")
        if not source_file:
            raise RuntimeError(f"Generated position is missing sourceFile: {row_id}")

        if not isinstance(row.get("isNew"), bool):
            raise RuntimeError(f"Generated position is missing boolean isNew: {row_id}")

        try:
            error_loss = float(row["errorLoss"])
        except (KeyError, TypeError, ValueError) as exc:
            raise RuntimeError(f"Invalid errorLoss for {row_id}") from exc
        if not math.isfinite(error_loss) or error_loss < 0:
            raise RuntimeError(
                f"Non-finite/negative errorLoss for {row_id}: {error_loss}"
            )

        for image_key in ("boardImage", "quizBoardImage"):
            relative = str(row.get(image_key) or "")
            if not relative:
                raise RuntimeError(f"{row_id} is missing {image_key}")
            if not (DIST_DIR / relative).is_file():
                raise RuntimeError(
                    f"{row_id} references missing {image_key}: {relative}"
                )

        if kind != "take":
            continue

        current_cube = int(row.get("cubeValue") or 1)
        offered_cube = int(row.get("quizCubeValue") or 0)
        if offered_cube != current_cube * 2:
            raise RuntimeError(
                f"Invalid Take Action cube transition in {source_file} "
                f"Game{row['gameNumber']}: {current_cube} -> {offered_cube}"
            )

        match_length = int(row.get("matchLength") or 0)
        if 0 < match_length < 99999:
            doubler_score = int(row.get("playerScore") or 0)
            doubler_away = match_length - doubler_score
            if current_cube >= doubler_away:
                raise RuntimeError(
                    f"Dead-cube Take Action leaked into output: {source_file} "
                    f"Game{row['gameNumber']} ({current_cube} -> {offered_cube}, "
                    f"doubler {doubler_away}-away)"
                )


def write_board_asset(directory: str, svg: str) -> str:
    return dataset.write_board_asset(DIST_DIR, directory, svg)


def write_split_dataset(payload: dict[str, Any]) -> None:
    dataset.write_split_dataset(DIST_DIR, DATA_DIR, payload)


def build() -> None:
    cfg = load_config()
    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
    DIST_DIR.mkdir(parents=True, exist_ok=True)

    # Publish only the assembled UI and approved public assets.
    public_files = (
        "index.html",
        "privacy.html",
        "terms.html",
        "legal.css",
        "favicon.ico",
        "favicon-16x16.png",
        "favicon-32x32.png",
        "apple-touch-icon.png",
    )
    for filename in public_files:
        source = ROOT / filename
        if not source.exists():
            raise FileNotFoundError(f"Required Position Drill file is missing: {filename}")
        shutil.copy2(source, DIST_DIR / filename)

    write_frontend(DIST_DIR, ROOT)

    # Version static assets by content rather than disabling caching on every visit.
    index_path = DIST_DIR / "index.html"
    index_html = index_path.read_text(encoding="utf-8")
    for marker, filename in (("__CSS_VERSION__", "styles.css"), ("__JS_VERSION__", "app.js")):
        version = hashlib.sha256((DIST_DIR / filename).read_bytes()).hexdigest()[:16]
        index_html = index_html.replace(marker, version)
    index_path.write_text(index_html, encoding="utf-8")
    revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    release_info = {"revision": revision, "apiVersion": 1, "schema": 3,
                    "requiredFeatures": ["account-erasure", "generation-bound-sync", "nonce-replay-protection",
                                         "fresh-erasure-auth", "cursor-anchor", "db-health"],
                    "assets": {name: hashlib.sha256((DIST_DIR / name).read_bytes()).hexdigest()
                               for name in ("app.js", "styles.css")}}
    (DIST_DIR / "release.json").write_text(json.dumps(release_info, sort_keys=True), encoding="utf-8")

    BOARD_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    (DIST_DIR / ".nojekyll").write_text("", encoding="utf-8")

    imported_files = imported_source_files()
    audit = QualityAudit(DIST_DIR)
    renderer_revision = hashlib.sha256((ROOT / "scripts/boards.py").read_bytes()).hexdigest()
    render_cache = RenderCache(ROOT / ".build-cache" / "boards.sqlite3", render_board_svg, renderer_revision)
    rows: list[dict[str, Any]] = []
    match_summaries: list[dict[str, Any]] = []
    seen_matches: dict[str, str] = {}
    seen_xgp_positions: dict[str, str] = {}
    duplicate_match_files: list[tuple[str, str]] = []
    duplicate_xgp_files: list[tuple[str, str]] = []

    for source in imported_files:
        try:
            match = xgread.read(source)
            all_decisions = list(match.decisions())
        except Exception as error:
            raise RuntimeError(f"Unable to parse source {source.relative_to(POSITIONS_DIR)}: {type(error).__name__}") from error
        audit.stats["sources_parsed"] += 1
        standalone = is_xgp_source(source)
        audit.stats["standalone_sources" if standalone else "match_sources"] += 1
        if not all_decisions:
            audit.issue("source_without_decisions", source.name, critical=False)
        decisions = ([item for item in all_decisions if isinstance(item.event, Move)]
                     if standalone and any(isinstance(item.event, Move) for item in all_decisions)
                     else all_decisions)
        decision_indexes = {
            (item.game_number, item.move_number): index
            for index, item in enumerate(all_decisions)
        }
        source_identity = xgp_identity(decisions) if standalone else match.identity_hash

        if standalone:
            # XGP files are standalone analysis positions.  Deduplicate by the
            # saved question/XGID, never by Match.identity_hash (which hashes
            # played history and therefore collides for unrelated XGP files).
            previous_source = seen_xgp_positions.get(source_identity)
            if previous_source is not None:
                duplicate_xgp_files.append((source.name, previous_source))
                print(
                    "WARNING: Skipping duplicate XGP position file "
                    f"{source.name}; same saved position as {previous_source}"
                )
                continue
            seen_xgp_positions[source_identity] = source.name
        else:
            # The same XG match can exist under multiple filenames (for example
            # a generic match_*.xg export plus a later descriptive filename).
            previous_source = seen_matches.get(source_identity)
            if previous_source is not None:
                duplicate_match_files.append((source.name, previous_source))
                print(
                    "WARNING: Skipping duplicate match file "
                    f"{source.name}; same parsed match as {previous_source}"
                )
                continue
            seen_matches[source_identity] = source.name

        uploaded_at = source_uploaded_at(source)
        source_location = source_location_fields(source)
        is_new_source = source_is_new(uploaded_at)
        games_by_number = {game.header.game_number: game for game in match.games}
        crawford_game_numbers = {
            game.header.game_number
            for game in match.games
            if game.header.crawford_apply
        }
        crawford_game_number = min(crawford_game_numbers) if crawford_game_numbers else None
        before = len(rows)
        for decision in decisions:
            event = decision.event
            generated: list[dict[str, Any] | None]
            if isinstance(event, Move):
                generated = [
                    make_checker_row(
                        match, decision, event, cfg,
                        standalone=standalone, source_identity=source_identity,
                        pre_roll_rates=checker_pre_roll_probability_fields(
                            all_decisions,
                            decision_indexes.get((decision.game_number, decision.move_number), -1),
                        ),
                    )
                ]
            elif isinstance(event, CubeAction):
                if standalone and event.doubled and event.took is not None:
                    # A standalone responded-to cube position is a Take/Pass
                    # question.  Do not create a second Double Action card.
                    generated = [
                        make_take_row(
                            match, decision, event, cfg,
                            standalone=True, source_identity=source_identity,
                        )
                    ]
                else:
                    generated = [
                        make_double_row(
                            match, decision, event, cfg,
                            standalone=standalone, source_identity=source_identity,
                        ),
                        None if standalone else make_take_row(
                            match, decision, event, cfg,
                            source_identity=source_identity,
                        ),
                    ]
            else:
                generated = []

            for row in generated:
                if row is None:
                    continue
                game = games_by_number.get(decision.game_number)
                row["isCrawford"] = bool(game and game.header.crawford_apply)
                row["isPostCrawford"] = bool(
                    crawford_game_number is not None
                    and decision.game_number > crawford_game_number
                )
                row.update(source_location)
                row["sourceUploadedAt"] = uploaded_at
                # Backward-compatible alias: older cached app.js versions
                # used sourceAddedAt. Keep both fields identical so a mixed
                # Pages/CDN deployment cannot make every New count become 0.
                row["sourceAddedAt"] = uploaded_at
                row["sourceUploadedAtMs"] = int(
                    datetime.fromisoformat(uploaded_at.replace("Z", "+00:00")).timestamp() * 1000
                )
                row["isNew"] = is_new_source
                if cfg["anonymizeOpponents"]:
                    row["opponent"] = "Opponent"
                    if row["onRollOpponent"] != row["player"]:
                        row["onRollOpponent"] = "Opponent"
                ensure_row_probabilities(row)
                if isinstance(event, Move) and event.moves and not standalone:
                    raw_before, raw_after = event.position_before.points, event.position_after.points
                    if valid_board(raw_before) and valid_board(raw_after, terminal=True):
                        replayed, _ = _apply_moves(event.moves, event.position_before)
                        if list(replayed) == list(raw_after):
                            audit.stats[f"played_replay_direct_player_{event.player}"] += 1
                        elif list(replayed) == reverse_board(raw_after):
                            audit.stats[f"played_replay_reversed_player_{event.player}"] += 1
                        else:
                            audit.issue(f"played_replay_unmatched_player_{event.player}", row["id"], critical=False)
                quiz_render_row, quiz_marker = quiz_render_state(row)
                row["boardImage"] = write_board_asset("boards", render_cache.render(
                    quiz_render_row, show_pip_counts=True, on_roll_marker=quiz_marker))
                row["quizBoardImage"] = write_board_asset("boards-quiz", render_cache.render(
                    quiz_render_row, show_pip_counts=False, on_roll_marker=quiz_marker))

                if row.get("decisionKind") == "checker":
                    for candidate in row.get("candidates") or []:
                        after_position = candidate.pop("_positionAfter", None)
                        move_highlights = candidate.pop("_moveHighlights", None)
                        if after_position is None:
                            audit.issue("candidate_board_missing", row["id"])
                            continue
                        audit.candidate_board(row, candidate, after_position)
                        move_board_row = dict(row)
                        move_board_row["position"] = after_position
                        candidate["moveBoardImage"] = write_board_asset(
                            "boards-moves", render_cache.render(
                                move_board_row, show_pip_counts=True,
                                move_highlights=move_highlights))
                # Double/Take diagrams are fixed before the cube offer.
                # Their unused candidate SVGs need not be generated.

                audit.row(row)
                rows.append(row)

        match_summaries.append(
            {
                **source_location,
                "sourceUploadedAt": uploaded_at,
                "sourceAddedAt": uploaded_at,
                "sourceUploadedAtMs": int(
                    datetime.fromisoformat(uploaded_at.replace("Z", "+00:00")).timestamp() * 1000
                ),
                "isNew": is_new_source,
                "matchId": source_identity,
                "player1": match.header.player1,
                "player2": match.header.player2,
                "matchLength": match.header.match_length,
                "positions": len(rows) - before,
            }
        )

    # Validate the complete generated dataset before publishing it.
    validate_output_rows(rows)
    audit.stats["duplicate_matches_skipped"] = len(duplicate_match_files)
    audit.stats["duplicate_xgp_skipped"] = len(duplicate_xgp_files)
    audit.finish()
    render_cache.close()

    rows.sort(key=lambda row: (-float(row["errorLoss"]), row["sourceFile"], row["gameNumber"], row["moveNumber"]))
    payload = {
        "meta": {
            "title": cfg["databaseTitle"],
            "schemaVersion": 1,
            "generatedAt": datetime.now(UTC).isoformat(),
            "newPositionWindowDays": NEW_POSITION_WINDOW.days,
            "errorThreshold": cfg["errorThreshold"],
            "blunderThreshold": cfg["blunderThreshold"],
            "targetPlayerMode": "xg-bottom",
            "themeColor": cfg["themeColor"],
            "sourceFileCount": len(match_summaries),
            "importedFileCount": len(imported_files),
            "duplicateMatchFileCount": len(duplicate_match_files),
            "duplicatePositionFileCount": len(duplicate_xgp_files),
            "positionCount": len(rows),
            "matches": match_summaries,
        },
        "positions": rows,
    }
    # Exclude the build timestamp from the version so an unchanged scheduled
    # rebuild does not evict all cached board images. Include renderer code to
    # invalidate images if their SVG generation changes.
    revision_payload = {"meta": {key: value for key, value in payload["meta"].items()
                                 if key != "generatedAt"}, "positions": rows}
    revision = hashlib.sha256()
    for module_path in (Path(__file__), ROOT / "scripts/boards.py", ROOT / "scripts/dataset.py", ROOT / "scripts/quality.py"):
        revision.update(module_path.read_bytes())
    revision.update(json.dumps(revision_payload, ensure_ascii=False, separators=(",", ":"),
                               allow_nan=False).encode("utf-8"))
    payload["meta"]["contentVersion"] = revision.hexdigest()[:24]
    (DATA_DIR / "positions.json").write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )
    write_split_dataset(payload)
    dated_sources = [summary for summary in match_summaries if summary.get("sourceUploadedAt")]
    new_sources = [summary for summary in match_summaries if summary.get("isNew")]
    new_rows = [row for row in rows if row.get("isNew")]
    new_by_kind = {
        kind: sum(1 for row in new_rows if row.get("decisionKind") == kind)
        for kind in ("checker", "double", "take")
    }
    print(
        f"Built {len(rows)} positions from {len(match_summaries)} unique XG/XGP source file(s) "
        f"({len(imported_files)} imported, "
        f"{len(duplicate_match_files)} duplicate match file(s), "
        f"{len(duplicate_xgp_files)} duplicate XGP position file(s) skipped)."
    )
    print(f"Git upload/update dates resolved for {len(dated_sources)}/{len(match_summaries)} XG/XGP file(s).")
    print(
        "New at build time: "
        f"{len(new_sources)} XG/XGP file(s), {len(new_rows)} position(s) "
        f"(Checker {new_by_kind['checker']}, "
        f"Double {new_by_kind['double']}, Take {new_by_kind['take']})."
    )


if __name__ == "__main__":
    build()
