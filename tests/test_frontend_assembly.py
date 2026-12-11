import unittest
import tempfile
from pathlib import Path

from scripts.frontend import ROOT, assemble_frontend, frontend_manifest, write_frontend


class FrontendAssemblyTests(unittest.TestCase):
    def test_manifest_covers_every_frontend_fragment(self):
        manifest = frontend_manifest()
        self.assertEqual(manifest["javascript"][-1], "app.js")
        self.assertEqual(manifest["stylesheet"][0], "styles.css")
        expected = {str(path.relative_to(ROOT)) for path in (ROOT / "src/js").glob("*.js")}
        expected.add("app.js")
        self.assertEqual(set(manifest["javascript"]), expected)
        expected = {str(path.relative_to(ROOT)) for path in (ROOT / "src/css").glob("*.css")}
        expected.add("styles.css")
        self.assertEqual(set(manifest["stylesheet"]), expected)

    def test_public_bundle_uses_same_source_as_regression_suite(self):
        js = assemble_frontend("javascript")
        css = assemble_frontend("stylesheet")
        self.assertTrue(js.startswith('"use strict";'))
        self.assertTrue(js.rstrip().endswith("start();"))
        self.assertEqual(js.count("function start()"), 1)
        self.assertEqual(js.count("function calculateTotalRecord()"), 1)
        self.assertNotIn("function recordResult(", js)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_frontend(root)
            self.assertEqual((root / "app.js").read_text(encoding="utf-8"), js)
            self.assertEqual((root / "styles.css").read_text(encoding="utf-8"), css)
            self.assertEqual(sorted(p.name for p in root.iterdir()), ["app.js", "styles.css"])


if __name__ == "__main__":
    unittest.main()
