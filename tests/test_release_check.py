import ast
import tempfile
import unittest
from pathlib import Path

from scripts.render_cache import RenderCache, RENDER_FIELDS
from scripts.release_check import allowed_public_path
from scripts import boards


class ReleaseTests(unittest.TestCase):
    def test_render_key_covers_renderer_row_fields(self):
        tree = ast.parse(Path(boards.__file__).read_text())
        renderer = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "render_board_svg")
        fields = set()
        for node in ast.walk(renderer):
            if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "row":
                self.assertIsInstance(node.slice, ast.Constant)
                fields.add(node.slice.value)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id == "row" and node.func.attr == "get":
                self.assertIsInstance(node.args[0], ast.Constant)
                fields.add(node.args[0].value)
        self.assertEqual(fields, set(RENDER_FIELDS))

    def test_render_cache_survives_reopen_and_invalidates_on_inputs(self):
        calls = []
        def renderer(row, **options):
            calls.append((row, options))
            return "<svg>" + str(row["position"]) + "</svg>"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cache.sqlite3"
            row = {"id": "x", "position": [1, 2]}
            cache = RenderCache(path, renderer, "rev1")
            first = cache.render(row, show_pip_counts=True)
            self.assertEqual(cache.render({**row, "isNew": True}, show_pip_counts=True), first)
            cache.close()
            cache = RenderCache(path, renderer, "rev1")
            self.assertEqual(cache.render(row, show_pip_counts=True), first)
            self.assertEqual(len(calls), 1)
            cache.render(row, show_pip_counts=False)
            cache.render({**row, "position": [2, 1]}, show_pip_counts=True)
            self.assertEqual(len(calls), 3)
            cache.close()
            cache = RenderCache(path, renderer, "rev2")
            cache.render(row, show_pip_counts=True)
            self.assertEqual(len(calls), 4)
            cache.close()

    def test_public_allowlist_rejects_private_inputs_and_test_files(self):
        for name in ("positions/private.xgp", "imports/private.xgp", "config.json", ".build-cache/boards.sqlite3", "scripts/build.py", "vendor/xgread/models.py", "src/js/core.js", "guide.html", "assets/boards/../private.svg"):
            self.assertFalse(allowed_public_path(name), name)
        for name in ("privacy.html", "terms.html", "legal.css", "release.json"):
            self.assertTrue(allowed_public_path(name))
        self.assertTrue(allowed_public_path("data/index-v2.json"))
        self.assertTrue(allowed_public_path("assets/boards/" + "a"*32 + ".svg"))


if __name__ == "__main__":
    unittest.main()
