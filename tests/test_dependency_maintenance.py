import json
import unittest
from unittest.mock import patch
from scripts import dependency_maintenance as d


class DependencyMaintenanceTest(unittest.TestCase):
    def manifest(self, version="6.3.0", **other):
        return json.dumps({"dependencies": {"jose": version}, "scripts": {"test": "node --test"}, **other})

    def test_exact_patch_and_minor_only(self):
        original = self.manifest()
        self.assertTrue(d.npm_update_allowed(original, self.manifest("6.3.1")))
        self.assertTrue(d.npm_update_allowed(original, self.manifest("6.4.0")))
        for version in ("7.0.0", "6.2.9", "^6.4.0", "6.4.0-beta", "6.3.0"):
            self.assertFalse(d.npm_update_allowed(original, self.manifest(version)))
        self.assertFalse(d.npm_update_allowed(self.manifest("0.3.0"), self.manifest("0.4.0")))

    def test_reject_unrelated_manifest_changes(self):
        original = self.manifest()
        self.assertFalse(d.npm_update_allowed(original, self.manifest("6.3.1", engines={"node": "24"})))
        self.assertFalse(d.npm_update_allowed(original, json.dumps({"dependencies": {
            "jose": "6.3.1", "unexpected": "1.0.0"}, "scripts": {"test": "node --test"}})))

    def test_refuse_stale_merge(self):
        with patch.dict("os.environ", {"PR_NUMBER": "4", "BASE_SHA": "old", "HEAD_SHA": "head", "CANDIDATE_SHA": "candidate"}):
            with patch.object(d, "inspect", return_value={"base": "new", "head": "head", "candidate": "candidate"}), patch.object(d, "api") as api:
                with self.assertRaises(RuntimeError):
                    d.merge()
                api.assert_not_called()

    def test_refuse_automatic_workflow_merge(self):
        verified = {"base": "base", "head": "head", "candidate": "candidate", "major": "checkout"}
        with patch.dict("os.environ", {"PR_NUMBER": "2", "BASE_SHA": "base", "HEAD_SHA": "head", "CANDIDATE_SHA": "candidate"}):
            with patch.object(d, "inspect", return_value=verified), patch.object(d, "api") as api:
                with self.assertRaisesRegex(RuntimeError, "maintainer merge"):
                    d.merge()
                api.assert_not_called()


if __name__ == "__main__":
    unittest.main()
