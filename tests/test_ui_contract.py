import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
from scripts.frontend import assemble_frontend
STYLES = assemble_frontend("stylesheet")
INDEX = (ROOT / "index.html").read_text(encoding="utf-8")


class UIContractTests(unittest.TestCase):
    """Freeze the settled v125 visual design while implementation is maintained."""

    def test_design_tokens_stay_fixed(self):
        expected = {
            "--theme": "#B7924B",
            "--active": "#6F5424",
            "--black": "#000000",
            "--white": "#FFFFFF",
            "--gray": "#CFCFCF",
            "--line": "#657077",
            "--good": "#7EC797",
            "--bad": "#E38A8A",
            "--severe": "#C58CFF",
            "--font-xs": "11px",
            "--font-sm": "15px",
            "--font-md": "19px",
            "--font-lg": "23px",
            "--font-xl": "27px",
            "--title-mobile": "31px",
            "--title-desktop": "39px",
        }
        for name, value in expected.items():
            self.assertRegex(STYLES, rf"{re.escape(name)}\s*:\s*{re.escape(value)}\s*;")

    def test_only_approved_literal_font_sizes_are_used(self):
        approved = {11, 15, 19, 23, 27, 31, 39}
        for filename, source in (("styles.css", STYLES),):
            literal_sizes = {
                int(value)
                for value in re.findall(r"font-size\s*:\s*(\d+)px\b", source)
            }
            self.assertTrue(
                literal_sizes <= approved,
                f"{filename} contains non-standard font sizes: {sorted(literal_sizes - approved)}",
            )

    def test_static_assets_are_cacheable_and_discovered_early(self):
        self.assertIn('href="styles.css?v=__CSS_VERSION__"', INDEX)
        self.assertIn('<script defer src="app.js?v=__JS_VERSION__"></script>', INDEX)
        self.assertNotIn("Date.now()", INDEX)
        self.assertNotIn('http-equiv="Cache-Control"', INDEX)

    def test_sort_modal_uses_settled_color_and_shadow_contract(self):
        self.assertNotIn("#242424", STYLES)
        self.assertNotIn("#111111", STYLES)
        self.assertRegex(STYLES, r"\.sort-filter-option:hover\s*\{\s*background:\s*var\(--line\)")
        self.assertRegex(STYLES, r"\.folder-option:hover\s*\{\s*background:\s*var\(--line\)")
        self.assertIn("box-shadow: none !important;", STYLES)

    def test_sort_sections_default_to_collapsed(self):
        sections = re.findall(r'<details\b([^>]*)>', INDEX)
        self.assertEqual(len(sections), 5)
        self.assertEqual(
            [re.search(r'data-sort-section="([^"]+)"', section).group(1) for section in sections],
            ["order", "progress", "error", "phase", "folder"],
        )
        self.assertTrue(all(not re.search(r'\bopen\b', section) for section in sections))
        self.assertEqual(INDEX.count('class="sort-section-heading"'), 5)
        self.assertEqual(INDEX.count('id="folder-modal-list"'), 1)

    def test_study_status_uses_four_buttons_and_english_headings(self):
        self.assertEqual(
            re.findall(r'<span class="sort-section-title">([^<]+)</span>', INDEX),
            ["Sort", "Study Status", "Error", "Position Type", "Folders"],
        )
        buttons = re.findall(r'<button[^>]*class="sort-mode-button study-status-button"[^>]*data-filter="([^"]+)"', INDEX)
        self.assertEqual(buttons, ["unanswered", "notYetCorrect", "task", "new"])
        self.assertRegex(INDEX, r'data-filter="task"[^>]*>\s*<span class="filter-label">Review</span>')
        self.assertRegex(INDEX, r'data-filter="notYetCorrect"[^>]*>\s*<span class="filter-label">Not Yet Correct</span>')
        self.assertRegex(STYLES, r"\.study-status-row\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)")
        for key in buttons:
            self.assertNotIn(f'id="sort-{key}-count"', INDEX)
        self.assertIn('id="sort-all-count"', INDEX)

    def test_header_menu_order_and_widths(self):
        start=INDEX.index('<div class="menu-bar">')
        end=INDEX.index('<section id="quiz-card"',start)
        menu=INDEX[start:end]
        self.assertEqual(sorted(("kind-selector-slot","match-selector-slot","position-count","sort-button"), key=lambda name:menu.index('id="'+name+'"')),["position-count","kind-selector-slot","match-selector-slot","sort-button"])
        # Check the entire assembled stylesheet, not just the base CSS.
        definitions = re.findall(r'\.menu-bar\s*\{([^}]*)\}', STYLES)
        widths = [value.strip() for block in definitions for value in re.findall(r'grid-template-columns\s*:\s*([^;]+);', block)]
        self.assertEqual(widths, ["minmax(52px, 1fr) minmax(0, 1.9fr) minmax(0, 1.9fr) minmax(52px, 1fr)"])

    def test_selector_captions_follow_the_values(self):
        self.assertEqual(re.findall(r'<span class="selector-caption" aria-hidden="true">([^<]+)</span>', INDEX),
                         ["Decision Type", "Match Type"])
        for selector, caption in (("kind-selector", "Decision Type"), ("match-selector", "Match Type")):
            self.assertRegex(INDEX, rf'(?s)<button id="{selector}"[^>]*>.*?class="selector-label-short"[^>]*>[^<]+</span>\s*<span class="selector-caption" aria-hidden="true">{caption}</span>\s*</button>')

    def test_cloud_controls_are_last_in_hamburger_menu(self):
        self.assertEqual(INDEX.count('id="cloud-study"'), 1)
        self.assertNotIn('id="cloud-study"', INDEX.split("</main>", 1)[0])
        self.assertRegex(INDEX, r'(?s)data-sort-section="folder".*?</details>\s*<section id="cloud-study".*?</section>\s*</div>\s*</div>\s*</div>')
        self.assertNotIn('id="cloud-sync"', INDEX)
        self.assertNotIn('class="cloud-study-note"', INDEX)
        self.assertIn('id="cloud-menu-photo"', INDEX)
        self.assertIn('referrerpolicy="no-referrer"', INDEX)
        self.assertNotIn('id="cloud-signin"', INDEX)
        self.assertNotIn("Device-only history", INDEX)
        self.assertNotIn('id="cloud-account"', INDEX)
        self.assertRegex(INDEX, r'href="privacy.html"[^>]*>Privacy Policy &amp; Terms of Use</a>\s*</section>')
        self.assertNotIn('href="terms.html"', INDEX)
        for key in ("history-export","history-restore","history-backup-file"):
            self.assertNotIn(f'id="{key}"', INDEX)
        policy = (ROOT / "privacy.html").read_text(encoding="utf-8")
        self.assertIn('id="privacy"', policy)
        self.assertIn('id="terms"', policy)
        self.assertNotIn("Export history", policy)
        self.assertNotIn("Restore history", policy)
        self.assertIn('href="privacy.html#terms"', (ROOT / "terms.html").read_text(encoding="utf-8"))
        self.assertIn('http-equiv="Content-Security-Policy"',INDEX)
        for key in ("import", "signout", "google-button", "status", "delete", "cancel-delete"):
            self.assertEqual(INDEX.count(f'id="cloud-{key}"'), 1)
        self.assertRegex(INDEX, r'class="cloud-history-actions"[^>]*>\s*<button id="cloud-import" class="cloud-text-action"[^>]*>Import device history</button>\s*<button id="cloud-delete" class="cloud-text-action"[^>]*>Delete cloud history</button>\s*</div>')
        self.assertRegex(STYLES, r'\.cloud-history-actions\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)')
        self.assertRegex(STYLES, r'\.cloud-study-buttons\s*\{[^}]*width: 240px')
        self.assertRegex(STYLES, r'\.cloud-study-controls button\s*\{[^}]*height: var\(--check-button-height\)[^}]*border-radius: var\(--check-button-radius\)')
        self.assertRegex(STYLES, r'\.primary-button\s*\{[^}]*border-radius: var\(--check-button-radius\)')
        self.assertRegex(STYLES, r'\.answer-button\s*\{[^}]*min-height: var\(--check-button-height\)')
        self.assertRegex(INDEX, r'class="cloud-study-buttons"[^>]*>\s*<button id="cloud-signout"[^>]*>Sign out</button>\s*</div>')

    def test_review_and_position_type_wording(self):
        self.assertIn('title="More incorrect answers than correct ones"', INDEX)
        self.assertIn('>Holding Game</button>', INDEX)
        self.assertEqual(re.findall(r'data-game-phase="([^"]+)"', INDEX), [
            "opening", "race", "bearoff", "holding", "backgame", "prime",
            "blitz", "late-contact", "general-contact",
        ])
        self.assertNotIn('data-game-phase="closeout"', INDEX)
        self.assertFalse((ROOT / "guide.html").exists())

    def test_sort_buttons_are_english_and_random_is_first(self):
        buttons = re.findall(r'<button[^>]*data-sort-mode="([^"]+)"[^>]*aria-pressed="([^"]+)"[^>]*>([^<]+)</button>', INDEX)
        self.assertEqual(buttons, [
            ("random", "true", "Random"),
            ("filename", "false", "Filename ↓"),
            ("added", "false", "Date Added ↓"),
            ("similar", "false", "Similar"),
        ])

    def test_accessibility_and_search_metadata_contract(self):
        self.assertIn('name="viewport" content="width=device-width, initial-scale=1"', INDEX)
        self.assertNotIn("user-scalable=no", INDEX)
        self.assertIn('id="drill-status"', INDEX)
        self.assertIn('aria-describedby="board-description"', INDEX)
        self.assertIn('rel="canonical" href="https://yanagibackgammon.github.io/position-drill/"', INDEX)
        self.assertIn('property="og:title"', INDEX)
        self.assertIn("prefers-reduced-motion", STYLES)
        self.assertIn("button:focus-visible", STYLES)

    def test_removed_legacy_menu_classes_do_not_return(self):
        legacy = (
            "filter-tab",
            "folder-modal-close",
            "folder-modal-header",
            "folder-modal-title",
            "menu-grid",
            "menu-group",
            "menu-slot",
            "selector-count",
        )
        for class_name in legacy:
            self.assertNotIn(f".{class_name}", STYLES)


if __name__ == "__main__":
    unittest.main()
