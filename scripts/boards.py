"""SVG rendering and board-view transforms; no repository I/O."""
from __future__ import annotations

import html
from typing import Any


def svg_text(text: str) -> str:
    return html.escape(str(text), quote=True)


def quiz_render_state(row: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """Return the board row/turn marker used by the drill diagram.

    Cube-decision diagrams always show the state immediately BEFORE the offer.
    The drill owner remains black/bottom:
    - Double Action: owner/doubler is black and on roll.
    - Take Action: owner/receiver is black; doubler/on-roll is white/top.
    """
    if row.get("decisionKind") != "take" or not row.get("quizPosition"):
        return row, "black"

    quiz_row = {
        **row,
        "position": row["quizPosition"],
        "player": row.get("quizPlayer", row["player"]),
        "opponent": row.get("quizOpponent", row["opponent"]),
        "playerScore": row.get("quizPlayerScore", row["playerScore"]),
        "opponentScore": row.get("quizOpponentScore", row["opponentScore"]),
        "onRollScore": row.get("quizOnRollScore", row["onRollScore"]),
        "onRollOpponentScore": row.get(
            "quizOnRollOpponentScore",
            row["onRollOpponentScore"],
        ),
        # Keep the PRE-OFFER cube value. quizCubeValue is the offered value.
        "cubeValue": row["cubeValue"],
        # Before a redouble, the live cube belongs to the doubler, who is
        # white/top in Take Action. A centered cube stays centered.
        "cubeOwner": "center" if row["cubeOwner"] == "center" else "opponent",
    }
    return quiz_row, "white"


def cube_action_render_state(
    row: dict[str, Any],
    candidate: dict[str, Any],
) -> tuple[dict[str, Any], str]:
    """Return the board state after selecting a cube-action candidate."""
    render_row, marker = quiz_render_state(row)
    action_row = dict(render_row)
    if candidate.get("cubeValue") is not None:
        action_row["cubeValue"] = candidate["cubeValue"]
    if candidate.get("cubeOwner"):
        action_row["cubeOwner"] = candidate["cubeOwner"]
    return action_row, marker


def render_board_svg(
    row: dict[str, Any],
    *,
    show_pip_counts: bool = True,
    on_roll_marker: str = "black",
    move_highlights: dict[str, Any] | None = None,
) -> str:
    """Render a clean monochrome bgLog/Minstrels-inspired board diagram.

    Rows are normalized before rendering: positive checkers are the displayed
    black side and negative checkers are the displayed white side.
    """
    width, height = 702, 546
    board_top, board_bottom = 28, 518
    top_margin_center_y = board_top / 2
    bottom_margin_center_y = (height + board_bottom) / 2
    top_label_y, bottom_label_y = top_margin_center_y, bottom_margin_center_y

    left_tray_x1, left_tray_x2 = 10.5, 58.5
    left_board_x1, left_board_x2 = 59.5, 326.5
    bar_x1, bar_x2 = 327.5, 374.5
    right_board_x1, right_board_x2 = 375.5, 644.5
    right_tray_x1, right_tray_x2 = 645.5, 691.5

    top_tip_y = 251
    bottom_tip_y = 294
    side_band_top, side_band_bottom = 247, 300
    score_x = (left_tray_x1 + left_tray_x2) / 2
    score_top_y = side_band_top - 14
    score_bottom_y = side_band_bottom + 31
    unlimited_y = (side_band_top + side_band_bottom) / 2 + 11
    point_w = (left_board_x2 - left_board_x1) / 6
    # Centre bar contents on the actually rendered bar.
    bar_center = (left_board_x2 + bar_x2) / 2
    pip_edge_inset_y = 19
    pip_top_y = board_top + pip_edge_inset_y
    pip_bottom_y = board_bottom - pip_edge_inset_y
    checker_r = 21.1

    points = row["position"]
    highlight_sign = int((move_highlights or {}).get("sign") or 0)
    highlight_points = {
        int(point): int(count)
        for point, count in ((move_highlights or {}).get("points") or {}).items()
        if str(point).lstrip("-").isdigit() and int(count) > 0
    }
    highlight_off = max(0, int((move_highlights or {}).get("off") or 0))
    highlight_color = "#6F5424"

    on_roll_pips = sum(point * max(int(points[point]), 0) for point in range(1, 25))
    on_roll_pips += 25 * max(int(points[25]), 0)
    opponent_pips = sum((25 - point) * max(-int(points[point]), 0) for point in range(1, 25))
    opponent_pips += 25 * max(-int(points[0]), 0)

    on_roll_on_board = sum(max(int(points[point]), 0) for point in range(1, 25)) + max(int(points[25]), 0)
    opponent_on_board = sum(max(-int(points[point]), 0) for point in range(1, 25)) + max(-int(points[0]), 0)
    on_roll_off = max(0, 15 - on_roll_on_board)
    opponent_off = max(0, 15 - opponent_on_board)

    elements: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="Backgammon position {svg_text(row["id"])}">',
        f'<rect width="{width}" height="{height}" fill="#ffffff"/>',
        '<g stroke="#000000" stroke-linejoin="round">',
        f'<rect x="11" y="{board_top}" width="680" height="{board_bottom-board_top}" fill="#ffffff" stroke-width="4"/>',
        f'<line x1="{left_tray_x2}" y1="{board_top}" x2="{left_tray_x2}" y2="{board_bottom}" stroke-width="4"/>',
        f'<line x1="{left_board_x2}" y1="{board_top}" x2="{left_board_x2}" y2="{board_bottom}" stroke-width="4"/>',
        f'<line x1="{bar_x2}" y1="{board_top}" x2="{bar_x2}" y2="{board_bottom}" stroke-width="4"/>',
        f'<line x1="{right_board_x2}" y1="{board_top}" x2="{right_board_x2}" y2="{board_bottom}" stroke-width="4"/>',
        f'<rect x="{left_tray_x1}" y="{side_band_top}" width="{left_tray_x2-left_tray_x1}" height="{side_band_bottom-side_band_top}" fill="#000000" stroke-width="0"/>',
        f'<rect x="{right_tray_x1}" y="{side_band_top}" width="{right_tray_x2-right_tray_x1}" height="{side_band_bottom-side_band_top}" fill="#000000" stroke-width="0"/>',
    ]

    def point_x(col: int, right_half: bool) -> float:
        origin = right_board_x1 if right_half else left_board_x1
        return origin + col * point_w

    # Top points: 13-18 on the left, 19-24 on the right.
    for origin_right in (False, True):
        for col in range(6):
            x = point_x(col, origin_right)
            fill = "#cfcfcf" if col % 2 == 1 else "#ffffff"
            elements.append(
                f'<polygon points="{x:.2f},{board_top+2} {x+point_w:.2f},{board_top+2} '
                f'{x+point_w/2:.2f},{top_tip_y}" fill="{fill}" stroke-width="1"/>'
            )

    # Bottom points: 12-7 on the left, 6-1 on the right.
    for origin_right in (False, True):
        for col in range(6):
            x = point_x(col, origin_right)
            fill = "#cfcfcf" if col % 2 == 0 else "#ffffff"
            elements.append(
                f'<polygon points="{x:.2f},{board_bottom-2} {x+point_w:.2f},{board_bottom-2} '
                f'{x+point_w/2:.2f},{bottom_tip_y}" fill="{fill}" stroke-width="1"/>'
            )

    elements.append('</g>')

    # Point labels, match/score display and pip counts.
    # Match play separates the match length from the current scores:
    # - the centre black band shows only the match length in white,
    # - the opponent (top) and on-roll (bottom) scores sit above/below it.
    # XG represents unlimited/money games with the sentinel match length 99999;
    # those positions show only a large U in the black band and no scores.
    match_length = int(row.get("matchLength") or 0)
    is_unlimited = match_length <= 0 or match_length >= 99999
    elements.append('<g font-family="Arial, Helvetica, sans-serif">')
    if is_unlimited:
        elements.append(
            f'<text x="{score_x:.1f}" y="{unlimited_y:.1f}" text-anchor="middle" '
            f'fill="#ffffff" font-size="27" font-weight="700">U</text>'
        )
    else:
        opponent_score_label = int(row.get("onRollOpponentScore") or 0)
        on_roll_score_label = int(row.get("onRollScore") or 0)
        elements.extend([
            f'<text x="{score_x:.1f}" y="{score_top_y}" text-anchor="middle" '
            f'fill="#000000" font-size="27" font-weight="700">{opponent_score_label}</text>',
            f'<text x="{score_x:.1f}" y="{unlimited_y:.1f}" text-anchor="middle" '
            f'fill="#ffffff" font-size="27" font-weight="700">{match_length}</text>',
            f'<text x="{score_x:.1f}" y="{score_bottom_y}" text-anchor="middle" '
            f'fill="#000000" font-size="27" font-weight="700">{on_roll_score_label}</text>',
        ])
    if show_pip_counts:
        # PIP counts live at the top/bottom edges of the left score tray.
        # They share the point-number typography and are vertically symmetric
        # around the centre of the board.
        elements.extend([
            f'<text x="{score_x:.1f}" y="{pip_top_y:.1f}" text-anchor="middle" '
            f'dominant-baseline="central">{opponent_pips}</text>',
            f'<text x="{score_x:.1f}" y="{pip_bottom_y:.1f}" text-anchor="middle" '
            f'dominant-baseline="central">{on_roll_pips}</text>',
        ])

    for col, point in enumerate(range(13, 19)):
        x = left_board_x1 + (col + 0.5) * point_w
        elements.append(f'<text x="{x:.2f}" y="{top_label_y:.1f}" text-anchor="middle" dominant-baseline="central">{point}</text>')
    for col, point in enumerate(range(19, 25)):
        x = right_board_x1 + (col + 0.5) * point_w
        elements.append(f'<text x="{x:.2f}" y="{top_label_y:.1f}" text-anchor="middle" dominant-baseline="central">{point}</text>')
    for col, point in enumerate(range(12, 6, -1)):
        x = left_board_x1 + (col + 0.5) * point_w
        elements.append(f'<text x="{x:.2f}" y="{bottom_label_y:.1f}" text-anchor="middle" dominant-baseline="central">{point}</text>')
    for col, point in enumerate(range(6, 0, -1)):
        x = right_board_x1 + (col + 0.5) * point_w
        elements.append(f'<text x="{x:.2f}" y="{bottom_label_y:.1f}" text-anchor="middle" dominant-baseline="central">{point}</text>')
    elements.append('</g>')

    def point_center(point: int) -> tuple[float, bool]:
        if 13 <= point <= 18:
            col = point - 13
            return left_board_x1 + (col + 0.5) * point_w, True
        if 19 <= point <= 24:
            col = point - 19
            return right_board_x1 + (col + 0.5) * point_w, True
        if 7 <= point <= 12:
            col = 12 - point
            return left_board_x1 + (col + 0.5) * point_w, False
        col = 6 - point
        return right_board_x1 + (col + 0.5) * point_w, False

    def checker(
        cx: float,
        cy: float,
        black: bool,
        count_label: int | None = None,
        *,
        highlighted: bool = False,
    ) -> None:
        if highlighted and black:
            fill = highlight_color
            stroke = highlight_color
            stroke_width = 1.6
        elif highlighted:
            fill = "#ffffff"
            stroke = highlight_color
            stroke_width = 4.0
        else:
            fill = "#000000" if black else "#ffffff"
            stroke = "#000000"
            stroke_width = 1.2
        text_fill = "#ffffff" if black else "#000000"
        elements.append(
            f'<circle cx="{cx:.2f}" cy="{cy:.2f}" r="{checker_r}" fill="{fill}" stroke="{stroke}" stroke-width="{stroke_width}"/>'
        )
        if count_label is not None:
            elements.append(
                f'<text x="{cx:.2f}" y="{cy+6:.2f}" text-anchor="middle" fill="{text_fill}" '
                f'font-family="Arial, Helvetica, sans-serif" font-size="19" font-weight="700">{count_label}</text>'
            )

    # Checkers on points. Positive/on-roll checkers are black; opponent checkers are white.
    for point in range(1, 25):
        value = int(points[point])
        if value == 0:
            continue
        count = abs(value)
        black = value > 0
        cx, top = point_center(point)
        visible = min(count, 5)
        step = 43.0
        side_sign = 1 if black else -1
        highlighted_count = min(count, highlight_points.get(point, 0)) if side_sign == highlight_sign else 0
        highlight_from = max(0, visible - min(highlighted_count, visible))
        for idx in range(visible):
            cy = board_top + 25 + idx * step if top else board_bottom - 25 - idx * step
            checker(
                cx,
                cy,
                black,
                count if idx == visible - 1 and count > 5 else None,
                highlighted=idx >= highlight_from and highlighted_count > 0,
            )

    # Bar checkers.  Centre each visible stack halfway between the central
    # cube and the corresponding outer edge, keeping it clear of the cube.
    board_center_y = (board_top + board_bottom) / 2
    opponent_bar = max(-int(points[0]), 0)
    on_roll_bar = max(int(points[25]), 0)
    bar_checker_step = 38.0

    opponent_visible = min(opponent_bar, 5)
    opponent_anchor_y = (board_top + board_center_y) / 2
    opponent_start_y = opponent_anchor_y - (opponent_visible - 1) * bar_checker_step / 2
    # White/opponent checkers can move only when they are hit.  Highlight only
    # the checkers newly sent to the bar by this selected move; do not color
    # checkers that were already on the bar before the move.
    opponent_hit_bar = max(0, int((move_highlights or {}).get("opponentBar") or 0))
    opponent_highlighted = min(opponent_bar, opponent_hit_bar)
    # Preserve the generic white-mover highlighting path for mirrored/test
    # positions where the mover itself is white and enters onto its own bar.
    if opponent_highlighted == 0 and highlight_sign == -1:
        opponent_highlighted = min(opponent_bar, highlight_points.get(0, 0))
    opponent_highlight_from = max(0, opponent_visible - min(opponent_highlighted, opponent_visible))
    for idx in range(opponent_visible):
        checker(
            bar_center,
            opponent_start_y + idx * bar_checker_step,
            False,
            opponent_bar if idx == opponent_visible - 1 and opponent_bar > 5 else None,
            highlighted=idx >= opponent_highlight_from and opponent_highlighted > 0,
        )

    on_roll_visible = min(on_roll_bar, 5)
    on_roll_anchor_y = (board_bottom + board_center_y) / 2
    on_roll_start_y = on_roll_anchor_y - (on_roll_visible - 1) * bar_checker_step / 2
    on_roll_highlighted = min(on_roll_bar, highlight_points.get(25, 0)) if highlight_sign == 1 else 0
    on_roll_highlight_from = max(0, on_roll_visible - min(on_roll_highlighted, on_roll_visible))
    for idx in range(on_roll_visible):
        checker(
            bar_center,
            on_roll_start_y + idx * bar_checker_step,
            True,
            on_roll_bar if idx == on_roll_visible - 1 and on_roll_bar > 5 else None,
            highlighted=idx >= on_roll_highlight_from and on_roll_highlighted > 0,
        )

    # Doubling cube in the bar.
    cube_size = 36
    cube_x = bar_center - cube_size / 2
    if row["cubeOwner"] == "opponent":
        cube_y = board_top + 7
    elif row["cubeOwner"] == "onRoll":
        cube_y = board_bottom - cube_size - 7
    else:
        cube_y = (board_top + board_bottom - cube_size) / 2
    cube_label = "c" if row.get("isCrawford") else str(row["cubeValue"])
    elements.extend([
        f'<rect x="{cube_x:.2f}" y="{cube_y:.2f}" width="{cube_size}" height="{cube_size}" rx="3" fill="#ffffff" stroke="#000000" stroke-width="1.5"/>',
        f'<text x="{bar_center:.2f}" y="{cube_y+25:.2f}" text-anchor="middle" fill="#000000" font-family="Arial, Helvetica, sans-serif" font-size="23">{cube_label}</text>',
    ])

    # Dice, placed in the right half near the centre line.
    if row["diceValues"]:
        die_size = 36
        die_gap = 10
        start_x = 470.5
        die_y = 254
        pip_map = {
            1: [(18, 18)],
            2: [(10, 10), (26, 26)],
            3: [(10, 10), (18, 18), (26, 26)],
            4: [(10, 10), (26, 10), (10, 26), (26, 26)],
            5: [(10, 10), (26, 10), (18, 18), (10, 26), (26, 26)],
            6: [(10, 8), (26, 8), (10, 18), (26, 18), (10, 28), (26, 28)],
        }
        for idx, die in enumerate(row["diceValues"]):
            dx = start_x + idx * (die_size + die_gap)
            elements.append(f'<rect x="{dx}" y="{die_y}" width="{die_size}" height="{die_size}" rx="4" fill="#000000"/>')
            for px, py in pip_map[int(die)]:
                elements.append(f'<circle cx="{dx+px}" cy="{die_y+py}" r="3.4" fill="#ffffff"/>')

    # Borne-off checkers in the right tray.
    tray_center = (right_tray_x1 + right_tray_x2) / 2
    off_w, off_h = 41, 12
    opponent_off_highlight = min(opponent_off, highlight_off) if highlight_sign == -1 else 0
    opponent_off_from = max(0, opponent_off - opponent_off_highlight)
    for idx in range(opponent_off):
        y = board_top + 5 + idx * 13.8
        if y + off_h > side_band_top - 3:
            break
        highlighted = idx >= opponent_off_from and opponent_off_highlight > 0
        elements.append(
            f'<rect x="{tray_center-off_w/2:.2f}" y="{y:.2f}" width="{off_w}" height="{off_h}" rx="4" '
            f'fill="#ffffff" stroke="{highlight_color if highlighted else "#000000"}" stroke-width="{4 if highlighted else 1}"/>'
        )
    on_roll_off_highlight = min(on_roll_off, highlight_off) if highlight_sign == 1 else 0
    on_roll_off_from = max(0, on_roll_off - on_roll_off_highlight)
    for idx in range(on_roll_off):
        y = board_bottom - 5 - off_h - idx * 13.8
        if y < side_band_bottom + 3:
            break
        highlighted = idx >= on_roll_off_from and on_roll_off_highlight > 0
        elements.append(
            f'<rect x="{tray_center-off_w/2:.2f}" y="{y:.2f}" width="{off_w}" height="{off_h}" rx="4" '
            f'fill="{highlight_color if highlighted else "#000000"}" stroke="{highlight_color if highlighted else "#000000"}" stroke-width="{1.6 if highlighted else 1}"/>'
        )

    # On-roll marker.  Checker/Double positions show the black near-side
    # player on roll.  In the quiz Take Action view, the responder is shown
    # as black near-side while the doubler (white/far-side) remains on roll.
    if on_roll_marker == "white":
        elements.append(f'<circle cx="667.5" cy="{top_margin_center_y:.1f}" r="8.5" fill="#ffffff" stroke="#000000" stroke-width="1.5"/>')
    else:
        elements.append(f'<circle cx="667.5" cy="{bottom_margin_center_y:.1f}" r="8.5" fill="#000000"/>')
    elements.append('</svg>')
    return "".join(elements)


