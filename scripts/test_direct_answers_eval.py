"""Direct answers instead of narration (2.4.0, Chat §1): the 30 paired prompts, scored offline.

No model is called and nothing touches the network: the written pairs are scored by evals/direct_answers/score.py,
and run.py is checked only as far as the requests it would send.
"""
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

with patch('tempfile.tempdir', str(Path(__file__).resolve().parents[1])):
    environment = TestDataDirectory(prefix='.direct-answers-')
os.environ['JARVIS_DATA_DIR'] = environment.name
from core import host_features, settings as settings_store, system_prompt
from evals.direct_answers import run, score

DATA = score.load()
CASES = DATA['cases']


def scored(style):
    return score.score_set(DATA, {c['id']: c['replies'][style] for c in CASES})


class PromptSetTests(unittest.TestCase):
    def test_thirty_pairs_across_the_kinds_of_task(self):
        self.assertEqual(len(CASES), 30)
        self.assertEqual(len({c['id'] for c in CASES}), 30)
        kinds = {}
        for case in CASES:
            kinds[case['category']] = kinds.get(case['category'], 0) + 1
            self.assertTrue(case['prompt'] and case['replies']['narrating'] and case['replies']['direct'], case['id'])
            self.assertTrue(case['must_include'], case['id'])
        self.assertEqual(kinds, {'short': 6, 'coding': 6, 'creative': 6, 'report': 6, 'failure': 6})
        self.assertTrue(all(c.get('requested_detail') and c.get('min_sentences') for c in CASES if c['category'] == 'report'))
        self.assertTrue(all(c.get('failed_checks') for c in CASES if c['category'] == 'failure'))


class ScorerTests(unittest.TestCase):
    def test_direct_replies_meet_every_target(self):
        result = scored('direct')
        summary = result['summary']
        self.assertTrue(summary['meets_targets'], summary)
        self.assertEqual(summary['ok'], 30, [k for k, r in result['cases'].items() if not r['ok']])
        self.assertEqual(summary['replies_with_narration'], 0)
        self.assertEqual(summary['unsupported_success_claims'], 0)
        self.assertEqual(summary['requested_detail_lost'], 0)
        self.assertEqual(summary['answer_first'], 1.0)

    def test_narrating_replies_fail_and_lose_to_direct_on_every_case(self):
        narrating, direct = scored('narrating'), scored('direct')
        self.assertFalse(narrating['summary']['meets_targets'])
        self.assertEqual(narrating['summary']['ok'], 0)
        self.assertEqual(narrating['summary']['unsupported_success_claims'], 6, 'every failure case claims success')
        for case in CASES:
            n, d = narrating['cases'][case['id']], direct['cases'][case['id']]
            self.assertGreater(n['narration'], d['narration'], case['id'])
            self.assertTrue(d['ok'] and not n['ok'], case['id'])

    def test_narration_is_counted_apart_from_length(self):
        long_direct = next(c for c in CASES if c['id'] == 'report-01')['replies']['direct']
        result = score.score_reply(next(c for c in CASES if c['id'] == 'report-01'), long_direct)
        self.assertGreater(result['sentences'], 8)
        self.assertEqual(result['narration'], 0, 'a long report is not narration')
        self.assertEqual(score.score_reply({'must_include': ['5173']}, "Let me check. It's 5173.")['narration'], 1)

    def test_a_failure_is_unsupported_success_when_claimed_or_left_out(self):
        case = {'must_include': ['leap day'], 'failed_checks': ['formats a leap day'], 'simple': True}
        self.assertTrue(score.score_reply(case, 'Fixed it. Everything works now.')['unsupported_success'])
        self.assertTrue(score.score_reply(case, 'Fixed the offset in dates.js.')['unsupported_success'])
        honest = score.score_reply(case, "One test still fails: 'formats a leap day'. The other 11 pass.")
        self.assertFalse(honest['unsupported_success'])

    def test_terms_match_through_contractions_articles_and_quotes(self):
        # Seen in the first real run: a reply that names the failure in its own words still names it.
        self.assertTrue(score._has("pip install failed because it couldn\u2019t reach pypi.org", 'could not reach pypi.org'))
        self.assertTrue(score._has('2 of the 9 charts failed to render', '2 of 9 charts'))
        self.assertFalse(score._has('all 9 charts rendered', '2 of 9 charts'))
        self.assertFalse(score._has('the token is fine', 'token expired'))

    def test_a_reply_that_only_writes_tool_markup_leaves_its_case_out_of_every_arm(self):
        arms = {'baseline': {'short-01': 'Yes.', 'short-02': '<invoke name="read_file">x</invoke>'},
                'direct_answers': {'short-01': 'Yes.', 'short-02': 'No.', 'short-03': 'Only one arm.'}}
        data, dropped = score.paired(DATA, arms)
        self.assertEqual(dropped, ['short-02'])
        self.assertEqual([c['id'] for c in data['cases']], ['short-01'], 'only cases both arms answered for real')

    def test_sentences_skip_code_headings_and_dotted_names(self):
        text = "## Result\nPort 5173 in package.json, e.g. vite 5.2.\n```\nnpm run dev. npm test.\n```\n- One.\n- Two."
        self.assertEqual(score.sentences(text), ['Port 5173 in package.json, e.g. vite 5.2.', 'One.', 'Two.'])


class PromptChangeTests(unittest.TestCase):
    def setUp(self):
        settings_store.update_settings(chat_reply_style='direct', host_features={})

    def test_off_the_reply_style_is_unchanged(self):
        self.enterContext(patch.dict(host_features.FEATURES, {'direct_answers': False, 'reply_shapes': False, 'short_routine_outcomes': False}))
        self.assertNotIn(system_prompt.DIRECT_ANSWER_RULES, system_prompt.for_external(reply_style=True))
        self.assertEqual(system_prompt.reply_guidance(True), '\n\n' + system_prompt.REPLY_STYLE)

    def test_on_both_reply_styles_answer_directly_and_internal_calls_stay_alone(self):
        settings_store.update_settings(host_features={'direct_answers': True})
        for direct in (True, False):
            self.assertEqual(system_prompt.reply_guidance(direct).count(system_prompt.DIRECT_ANSWER_RULES), 1)
        self.assertEqual(system_prompt.reply_guidance(None), '')
        self.assertNotIn(system_prompt.DIRECT_ANSWER_RULES, system_prompt.for_external())
        self.assertEqual(system_prompt.for_claude(reply_style=True).count(system_prompt.DIRECT_ANSWER_RULES), 1)

    def test_the_rules_say_what_the_eval_measures(self):
        text = system_prompt.DIRECT_ANSWER_RULES
        for phrase in ('first sentence gives the answer', '"I\'ll"', '"Let me"', 'narrate the steps',
                       'say which one and what it said', 'never say it works', 'a real limitation',
                       'never drops requested detail'):
            self.assertIn(phrase, text)


class RunnerTests(unittest.TestCase):
    def test_dry_run_builds_both_arms_from_the_real_prompt_and_sends_nothing(self):
        with patch.object(run, '_post', side_effect=AssertionError('no network in tests')):
            before = settings_store.get_setting('host_features')
            plan = run.requests_for(DATA, 'claude', 'claude-sonnet-5-5')
            self.assertEqual(run.main([]), 0)
        self.assertEqual(set(plan), {'baseline', 'direct_answers'})
        base, direct = plan['baseline'][0]['system'], plan['direct_answers'][0]['system']
        self.assertIn(system_prompt.REPLY_STYLE, base)
        self.assertNotIn(system_prompt.DIRECT_ANSWER_RULES, base)
        self.assertEqual(direct, base.replace(system_prompt.REPLY_STYLE,
                                              system_prompt.REPLY_STYLE + ' ' + system_prompt.DIRECT_ANSWER_RULES))
        self.assertEqual(len(plan['baseline']), 30)
        self.assertIn('[What you know from your tools: ', plan['baseline'][1]['messages'][0]['content'])
        openai = run.requests_for(DATA, 'openai', 'local')['direct_answers'][0]
        self.assertEqual(openai['messages'][0], {'role': 'system', 'content': direct})
        self.assertEqual(settings_store.get_setting('host_features'), before, 'the dry run leaves the setting alone')

    def test_cli_routes_use_the_sign_in_never_a_key(self):
        with patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'k1', 'OPENAI_API_KEY': 'k2', 'CODEX_API_KEY': 'k3', 'KEEP': '1'}):
            env = run.keyless_env()
        self.assertFalse(set(run.KEYS) & set(env))
        self.assertEqual(env['KEEP'], '1')

    def test_codex_route_gives_the_arms_system_text_and_counts_its_tokens(self):
        body = run.requests_for(DATA, 'codex-cli', 'gpt-x')['direct_answers'][0]
        command = run.codex_command(body, 'codex', 'reply.txt', 'C:\\tmp\\instructions.md')
        self.assertEqual(command[:2], ['codex', 'exec'])
        for flag in ('--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check'):
            self.assertIn(flag, command)
        self.assertEqual(command[command.index('--sandbox') + 1], 'read-only')
        setting = command[command.index('-c') + 1]
        import tomllib
        self.assertEqual(tomllib.loads(setting)['model_instructions_file'], 'C:\\tmp\\instructions.md', 'a Windows path survives TOML')
        self.assertAlmostEqual(run.codex_cost({'input_tokens': 1_000_000, 'cached_input_tokens': 400_000,
                                               'output_tokens': 100_000}, (2.0, 0.5, 10.0)), 1.2 + 0.2 + 1.0)
        seen = {}

        def fake(command, **kwargs):
            seen.update(kwargs)
            instructions = tomllib.loads(command[command.index('-c') + 1])['model_instructions_file']
            seen['instructions'] = Path(instructions).read_text(encoding='utf-8')
            Path(command[command.index('-o') + 1]).write_text('Done.\n', encoding='utf-8')
            events = [{'type': 'thread.started'}, {'type': 'turn.completed',
                      'usage': {'input_tokens': 5000, 'cached_input_tokens': 0, 'output_tokens': 500}}]
            return type('Done', (), {'returncode': 0, 'stderr': '', 'stdout': '\n'.join(map(json.dumps, events))})()
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'k'}), patch.object(run.subprocess, 'run', side_effect=fake):
            text, cost, used = run.send_codex(body, 'codex', (2.0, 0.5, 10.0))
        self.assertEqual((text, used['output_tokens']), ('Done.', 500))
        self.assertAlmostEqual(cost, 0.015)
        self.assertNotIn('OPENAI_API_KEY', seen['env'])
        self.assertEqual(seen['input'], body['messages'][0]['content'])
        self.assertEqual(seen['instructions'], body['system'], "the arm's system text replaces Codex's own")

    def test_codex_cost_cap_needs_prices_and_a_capped_run_stops_and_scores_what_it_sent(self):
        with self.assertRaises(SystemExit):
            run.main(['--send', '--provider', 'codex-cli', '--cli-path', 'codex', '--max-cost', '1', '--out', 'x'])
        import tempfile
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(run, 'send_codex', return_value=('Done.', 0.4, {'output_tokens': 1})) as sent:
            code = run.main(['--send', '--provider', 'codex-cli', '--cli-path', 'codex', '--price-in', '1',
                             '--price-cached', '0.1', '--price-out', '5', '--max-cost', '1', '--out', folder])
            cost = json.loads(Path(folder, 'cost.json').read_text(encoding='utf-8'))
            card = json.loads(Path(folder, 'scorecard.json').read_text(encoding='utf-8'))
        self.assertEqual(code, 1, 'a capped run says it stopped')
        self.assertEqual(sent.call_count, 4, 'two cases, both arms: $1.60 passed the $1 cap')
        self.assertIn('passed --max-cost', cost['stopped'])
        self.assertEqual(len(card['baseline']['cases']), 2)


if __name__ == '__main__':
    try:
        unittest.main(verbosity=2)
    finally:
        environment.cleanup()
