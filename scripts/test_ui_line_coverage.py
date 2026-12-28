"""scripts/ui_line_coverage.py: narrowing a change to a start-up file by what each ui-smoke unit used.

The rule under test: it may only ever pick units by evidence, and it answers None (keep the old, wider choice) when it
cannot. Each case below is a way it could narrow wrongly.
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ui_line_coverage as ulc  # noqa: E402


class Selectors(unittest.TestCase):
    def test_tokens_a_selector_needs(self):
        self.assertEqual(ulc.needs('.kairos-redesign[data-view=kip] .bots-composer.is-bar .chat-input-bar:not(.forge-composer)'),
                         {'.kairos-redesign', '@data-view=kip', '.bots-composer', '.is-bar', '.chat-input-bar'})
        self.assertEqual(ulc.needs('button.x::after'), {'<button', '.x'})
        self.assertEqual(ulc.needs('[hidden]'), {'@hidden'})
        self.assertEqual(ulc.needs('[data-chat-style="terminal"] #chat-input'), {'@data-chat-style=terminal', '#chat-input'})
        self.assertEqual(ulc.needs('[class^=icon-]'), {'@class'}, 'an operator other than = needs only the attribute')

    def test_functional_pseudo_classes_add_no_requirement(self):
        # :is(.a, .b) matches with either: requiring both would wrongly drop units.
        self.assertEqual(ulc.needs('.x :is(.a, .b) .y'), {'.x', '.y'})
        self.assertEqual(ulc.needs('.x:has(> .z)'), {'.x'})

    def test_selectors_that_match_every_page_need_nothing(self):
        for sel in (':root', '*', 'html', 'body', '::selection', ':is(.a)'):
            self.assertEqual(ulc.needs(sel), set(), sel)

    def test_split_keeps_commas_inside_brackets(self):
        self.assertEqual(ulc.split_selectors('.a, .b:is(.c, .d), [x="1,2"]'), ['.a', '.b:is(.c, .d)', '[x="1,2"]'])


class Blocks(unittest.TestCase):
    CSS = """/* .fake { */
.a, .b { color: red }
@media (min-width: 9px) {
  .c
  .d { display: grid;
    gap: 1px }
}
@keyframes k { from { opacity: 0 } to { opacity: 1 } }
@font-face { font-family: x; src: url("a{b}.woff2") }
.e { content: "}" }
"""

    def test_rules_and_their_lines(self):
        rules = ulc.css_rules(self.CSS)
        self.assertIn((2, 2, '.a, .b'), rules)
        self.assertIn((4, 6, '.c\n  .d'), rules)
        self.assertIn((10, 10, '.e'), rules, 'a brace inside a string does not end the rule')
        self.assertFalse([r for r in rules if r[2] and 'fake' in r[2]], 'comments are not rules')

    def test_blocks_without_selectors(self):
        self.assertIsNone(ulc.touched_rules(self.CSS, {8}), '@keyframes has no selector: no answer')
        self.assertIsNone(ulc.touched_rules(self.CSS, {9}), '@font-face has no selector: no answer')
        self.assertEqual(ulc.touched_rules(self.CSS, {5}), ['.c\n  .d'])
        self.assertEqual(ulc.touched_rules(self.CSS, {1}), [], 'a comment line touches no rule')


class Carry(unittest.TestCase):
    def test_unchanged_lines_follow_their_text(self):
        recorded = "a\nb\nc\nd\n"
        current = "new\na\nb\nchanged\nd\n"
        m = ulc.carry(recorded, current)
        self.assertEqual(m[2], 1)
        self.assertEqual(m[3], 2)
        self.assertEqual(m[5], 4)
        self.assertNotIn(1, m)
        self.assertNotIn(4, m, 'a line changed since recording maps nowhere')


class EndToEnd(unittest.TestCase):
    """A throwaway git repository: a recorded map, then changes to judge."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.git('init', '-q')
        self.git('config', 'user.email', 't@example.invalid')
        self.git('config', 'user.name', 't')
        (self.root / 'static').mkdir()
        self.css = 'static/x.css'
        self.js = 'static/x.js'
        self.write(self.css, '.kip .bar { color: red }\n.chat .bar { color: blue }\n:root { --a: 1 }\n')
        self.write(self.js, 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\na();\n')
        self.git('add', '-A')
        self.git('commit', '-qm', 'base')
        self.base = self.git('rev-parse', 'HEAD').strip()
        blob = self.git('hash-object', self.js).strip()
        units = {
            'kip': {'tokens': [0, 1], 'js': {self.js: [[1, 3], [7, 7]]}},
            'chat': {'tokens': [2, 1], 'js': {self.js: [[1, 7]]}},
        }
        self.map = {'tokens': ['.kip', '.bar', '.chat'], 'units': units, 'files': {self.js: {'blob': blob}}}
        self.old = (ulc.ROOT, ulc._detail, dict(ulc._cache))
        ulc.ROOT, ulc._detail = self.root, self.map
        ulc._cache.clear()

    def tearDown(self):
        ulc.ROOT, ulc._detail = self.old[0], self.old[1]
        ulc._cache.clear()
        ulc._cache.update(self.old[2])
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.root, capture_output=True, text=True, check=True).stdout

    def write(self, path, text):
        (self.root / path).write_text(text, encoding='utf-8', newline='\n')

    def resolve(self, path):
        ulc._cache.clear()
        return ulc.resolve(path, self.base)

    def test_css_rule_change_picks_units_by_selector(self):
        self.write(self.css, '.kip .bar { color: green }\n.chat .bar { color: blue }\n:root { --a: 1 }\n')
        self.assertEqual(self.resolve(self.css)[0], {'kip'})

    def test_new_rule_is_judged_by_its_selector(self):
        self.write(self.css, '.kip .bar { color: red }\n.chat .bar { color: blue }\n.chat .bar:hover { x: 1 }\n:root { --a: 1 }\n')
        self.assertEqual(self.resolve(self.css)[0], {'chat'})

    def test_renamed_selector_counts_old_and_new(self):
        self.write(self.css, '.chat .bar { color: red }\n.chat .bar { color: blue }\n:root { --a: 1 }\n')
        self.assertEqual(self.resolve(self.css)[0], {'kip', 'chat'}, 'what the old selector styled can change too')

    def test_root_variable_change_keeps_the_old_choice(self):
        self.write(self.css, '.kip .bar { color: red }\n.chat .bar { color: blue }\n:root { --a: 2 }\n')
        self.assertIsNone(self.resolve(self.css)[0])

    def test_selector_no_unit_matched_picks_none_of_them(self):
        self.write(self.css, '.kip .bar { color: red }\n.chat .bar { color: blue }\n.studio .x { y: 1 }\n:root { --a: 1 }\n')
        self.assertEqual(self.resolve(self.css)[0], set(), 'no recorded page could match it: no ui-smoke unit')

    def test_js_change_picks_units_that_ran_it(self):
        self.write(self.js, 'function a() {\n  return 1;\n}\nfunction b() {\n  return 3;\n}\na();\n')
        self.assertEqual(self.resolve(self.js)[0], {'chat'})

    def test_js_lines_no_unit_ran_keep_the_old_choice(self):
        units = self.map['units']
        units['chat']['js'][self.js] = [[1, 3], [7, 7]]
        self.write(self.js, 'function a() {\n  return 1;\n}\nfunction b() {\n  return 3;\n}\na();\n')
        self.assertIsNone(self.resolve(self.js)[0], 'the recorder may have missed them')

    def test_js_lines_changed_since_recording_keep_the_old_choice(self):
        self.write(self.js, 'function a() {\n  return 9;\n}\nfunction b() {\n  return 2;\n}\na();\n')
        self.git('commit', '-qam', 'moved on')
        self.base = self.git('rev-parse', 'HEAD').strip()
        self.write(self.js, 'function a() {\n  return 10;\n}\nfunction b() {\n  return 2;\n}\na();\n')
        chosen, why = self.resolve(self.js)
        self.assertIsNone(chosen)
        self.assertIn('re-record', why)

    def test_js_lines_moved_but_unchanged_still_map(self):
        self.write(self.js, '// head\nfunction a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\na();\n')
        self.git('commit', '-qam', 'shifted')
        self.base = self.git('rev-parse', 'HEAD').strip()
        self.write(self.js, '// head\nfunction a() {\n  return 1;\n}\nfunction b() {\n  return 4;\n}\na();\n')
        self.assertEqual(self.resolve(self.js)[0], {'chat'})

    def test_file_missing_from_the_map(self):
        self.write('static/y.js', 'x();\n')
        self.assertIsNone(self.resolve('static/y.js')[0])

    def test_units_the_map_cannot_speak_for_are_always_chosen(self):
        self.write(self.css, '.kip .bar { color: green }\n.chat .bar { color: blue }\n:root { --a: 1 }\n')
        ulc._cache.clear()
        self.assertEqual(ulc.resolve(self.css, self.base, units={'kip': 1, 'chat': 1, 'newer': 1})[0], {'kip', 'newer'},
                         'a unit added since recording has no evidence either way')
        self.map['units']['chat']['incomplete'] = True
        self.assertEqual(self.resolve(self.css)[0], {'kip', 'chat'}, 'a unit whose recording failed may have stopped short')

    def test_too_many_units_is_not_narrowing(self):
        many = {f'u{i}': {'tokens': [0, 1], 'js': {}} for i in range(ulc.WIDE + 1)}
        self.map['units'] = many
        self.write(self.css, '.kip .bar { color: green }\n.chat .bar { color: blue }\n:root { --a: 1 }\n')
        self.assertIsNone(self.resolve(self.css)[0])


if __name__ == '__main__':
    unittest.main()
