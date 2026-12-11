import hashlib
import tempfile
import unittest
from pathlib import Path

from scripts.quality import QualityAudit, board_pips, probability_issue, reverse_board, valid_board


class QualityTests(unittest.TestCase):
    def test_board_totals_orientation_and_terminal(self):
        points = [0] * 26
        points[0], points[1], points[24], points[25] = -2, 14, -13, 1
        self.assertTrue(valid_board(points))
        self.assertEqual(board_pips(points), (39, 63))
        self.assertEqual(board_pips(reverse_board(points)), (63, 39))
        points[25] = 2
        self.assertFalse(valid_board(points))
        self.assertTrue(valid_board([0]*26, terminal=True))

    def test_probability_vectors_are_cumulative(self):
        rates = dict(winRate=.6, gammonWinRate=.2, backgammonWinRate=.01,
                     loseRate=.4, gammonLoseRate=.1, backgammonLoseRate=.02)
        self.assertIsNone(probability_issue(rates))
        self.assertIsNotNone(probability_issue({**rates, "backgammonWinRate": .3}))
        self.assertIsNotNone(probability_issue({**rates, "loseRate": .1}))
        self.assertIsNone(probability_issue({}, "preRoll", optional=True))

    def test_asset_hash_and_pip_mismatch_block_publication(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            content = b"<svg></svg>"
            digest = hashlib.sha256(content).hexdigest()[:32]
            relative = f"assets/boards/{digest}.svg"
            path = root / relative
            path.parent.mkdir(parents=True)
            path.write_bytes(content)
            audit = QualityAudit(root)
            audit.board_asset(relative, "test")
            self.assertFalse(audit.errors)
            path.write_bytes(b"<svg>broken</svg>")
            audit = QualityAudit(root)
            audit.board_asset(relative, "test")
            self.assertEqual(audit.errors["asset_hash"], 1)
            points = [0]*26
            points[1], points[24] = 1, -1
            audit.candidate_board({"id":"test"}, {"rank":1,"pipBlack":2,"pipWhite":1}, points)
            self.assertEqual(audit.errors["candidate_pip_mismatch"], 1)
            with self.assertRaises(RuntimeError):
                audit.finish()


if __name__ == "__main__":
    unittest.main()
