"""Reply guidance and account settings across the chat and task factories."""
import asyncio
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

with patch('tempfile.tempdir', str(Path(__file__).resolve().parents[1])):
    environment = TestDataDirectory(prefix='.reply-style-')
os.environ['JARVIS_DATA_DIR'] = environment.name
from core import settings as settings_store, system_prompt, task_scheduler
from core.session_manager import session_manager
from core.antigravity_brain import AntigravityBrain
from core.external_brain import ExternalBrain
from core.brain import Brain
from core.codex_brain import CodexBrain
from services import chat_service, front_desk

MARK = 'Reply style: lead with the answer'


class ReplyStyleTests(unittest.TestCase):
    def setUp(self):
        settings_store.update_settings(chat_reply_style='direct')

    def test_prompt_builders_offer_both_styles_and_leave_internal_calls_alone(self):
        for build in (lambda **k: system_prompt.for_claude(**k), lambda **k: system_prompt.for_external(**k),
                      lambda **k: system_prompt.for_codex('python', 'cli', integration_ids=[], **k)):
            self.assertNotIn(MARK, build())
            self.assertEqual(build(reply_style=False).count(system_prompt.DETAILED_REPLY_STYLE), 1)
            self.assertEqual(build(reply_style=True).count(system_prompt.REPLY_STYLE), 1)
        self.assertNotIn(MARK, system_prompt.HELPER_PROMPT)

    def test_block_says_what_the_plan_promised(self):
        text = system_prompt.REPLY_STYLE
        for phrase in ('lead with the answer', '1–4 short sentences', 'only when the answer is a list',
                       'interim progress', 'step-by-step recaps', 'how-I-did-it', 'what-I-left-out', 'one follow-up',
                       'give its link and one line', 'asked for depth', 'explanatory'):
            self.assertIn(phrase, text)

    def test_default_is_direct_and_the_setting_is_per_account(self):
        self.assertEqual(settings_store.get_setting('chat_reply_style'), 'direct')
        self.assertIn('chat_reply_style', settings_store.ACCOUNT_KEYS)
        settings_store.update_settings(chat_reply_style='detailed')
        self.assertEqual(settings_store.get_setting('chat_reply_style'), 'detailed')
        with patch.object(settings_store, '_other_account', return_value='other'), \
                patch.object(settings_store, 'update_account_settings') as personal:
            settings_store.update_settings(chat_reply_style='direct')
            personal.assert_called_once_with('other', chat_reply_style='direct')

    def build(self, session, kind='local'):
        endpoint = {'id': 'scripted', 'kind': kind, 'model': 'scripted-local'}
        with patch.object(chat_service.model_endpoints, 'resolve_runtime', return_value=('http://fixture/v1', 'scripted-local', None, 8192)), \
                patch.object(chat_service.model_catalog, 'api_context_capacity', return_value=None):
            return chat_service._build_brain(endpoint, session['id'] if session else None)

    def prompt(self, brain):
        if isinstance(brain, Brain):
            return brain._options().system_prompt['append']
        if isinstance(brain, AntigravityBrain):
            return brain._prompt('Hello')
        if isinstance(brain, CodexBrain):
            return brain._developer_args()[1]
        return brain._messages[0]['content']

    def test_row23_routine_outcomes_follow_the_flag_and_the_direct_setting(self):
        from core import host_features
        real = host_features.enabled
        mark = 'write once at the end'
        with patch.object(host_features, 'enabled', lambda n: n == 'short_routine_outcomes' or real(n)):
            self.assertIn(mark, system_prompt.reply_guidance(True))
            self.assertIn('never shortened', system_prompt.reply_guidance(True))
            self.assertNotIn(mark, system_prompt.reply_guidance(False), 'the Detailed setting is left alone')
            self.assertEqual(system_prompt.reply_guidance(None), '')
        with patch.object(host_features, 'enabled', lambda n: n != 'short_routine_outcomes' and real(n)):
            self.assertNotIn(mark, system_prompt.reply_guidance(True), 'off: as before')

    def test_reply_shapes_name_only_what_kairos_draws(self):
        """One drawing for every model (host feature reply_shapes): both reply settings, and nothing while it is off."""
        from core import host_features
        def on(*names):
            return patch.object(host_features, 'enabled', lambda n: n in names)
        with on():
            self.assertEqual((system_prompt.reply_shapes(), system_prompt.reply_guidance(True)), ('', '\n\n' + system_prompt.REPLY_STYLE))
        with on('reply_shapes'):
            for direct in (True, False):
                self.assertIn('```mermaid', system_prompt.reply_guidance(direct))
            self.assertEqual(system_prompt.reply_guidance(None), '')
            self.assertNotIn('[!WARNING]', system_prompt.reply_shapes(), 'note boxes are not drawn, so not asked for')
            self.assertNotIn('LaTeX', system_prompt.reply_shapes())
        with on('reply_shapes', 'chat_note_boxes', 'chat_maths'):
            self.assertIn('[!WARNING]', system_prompt.reply_shapes())
            self.assertIn('$$...$$', system_prompt.reply_shapes())
            self.assertIn('money is plain text', system_prompt.reply_shapes())

    def test_every_chat_engine_uses_the_reply_setting_including_bots_and_kip(self):
        chat = session_manager.create_session()
        bot = session_manager.set_agent(session_manager.create_session()['id'], 'bot', 'You are the research bot.')
        kip = session_manager.set_agent(session_manager.create_session()['id'], 'kip', front_desk.FRONT_DESK_SOUL)
        for style, guidance in (('direct', system_prompt.REPLY_STYLE), ('detailed', system_prompt.DETAILED_REPLY_STYLE)):
            settings_store.update_settings(chat_reply_style=style)
            for kind in ('claude_cli', 'codex_cli', 'antigravity_cli', 'api', 'local'):
                for session in (chat, bot, kip):
                    with self.subTest(style=style, kind=kind, agent=session.get('agent_id')):
                        self.assertIn(guidance, self.prompt(self.build(session, kind)))

    def test_unattended_and_spoken_chat_still_get_the_default(self):
        sid = session_manager.create_session()['id']
        session = session_manager.set_open_mic(sid, True)
        self.assertIn(MARK, self.prompt(self.build(session)))
        token = chat_service.UNATTENDED_TURN.set(True)
        try:
            self.assertIn(MARK, self.prompt(self.build(session)))
        finally:
            chat_service.UNATTENDED_TURN.reset(token)

    def test_a_stored_system_message_still_gets_the_contract(self):
        brain = ExternalBrain('http://fixture/v1', 'fixture', None, reply_style=True,
                              history=[{'role': 'system', 'content': 'Use the project vocabulary.'}])
        self.assertEqual(brain._messages[0]['content'], 'Use the project vocabulary.' + system_prompt.reply_guidance(True))

    def test_forge_plan_and_build_get_the_default(self):
        sid = session_manager.create_session()['id']
        with patch('services.forge_sessions.forge_sessions.workspace'):
            for mode in ('plan', 'build'):
                session = session_manager.set_forge(sid, {'mode': mode})
                self.assertIn(MARK, self.prompt(self.build(session)))

    def test_task_and_routine_factories_apply_the_account_choice(self):
        bot_id = '1234567890'
        for style, guidance in (('direct', system_prompt.REPLY_STYLE), ('detailed', system_prompt.DETAILED_REPLY_STYLE)):
            settings_store.update_settings(chat_reply_style=style)
            with patch('core.default_model.claude_here', return_value=True):   # never this computer's own sign-in
                self.assertIn(guidance, self.prompt(task_scheduler._task_brain({})))
            for kind in ('claude_cli', 'codex_cli', 'antigravity_cli', 'api', 'local'):
                endpoint = {'id': 'fixture', 'kind': kind, 'model': 'm'}
                with self.subTest(kind=kind), \
                        patch.object(task_scheduler.agent_service, 'get', return_value={'id': bot_id, 'endpoint_id': 'fixture'}), \
                        patch('core.model_endpoints.get_endpoint', return_value=endpoint), \
                        patch('core.model_endpoints.resolve_runtime', return_value=('http://fixture/v1', 'm', None, 8192)), \
                        patch('core.model_catalog.api_context_capacity', return_value=None):
                    brain = task_scheduler._task_brain({'agent_id': bot_id})
                    self.assertIn(guidance, self.prompt(brain))
        self.assertIsNone(self.build(None).reply_style, 'a detached internal call uses its own output format')

    def test_resumed_cli_threads_get_the_current_choice(self):
        for kind in ('codex_cli', 'antigravity_cli'):
            session = session_manager.create_session()
            for style, guidance in (('direct', system_prompt.REPLY_STYLE), ('detailed', system_prompt.DETAILED_REPLY_STYLE)):
                settings_store.update_settings(chat_reply_style=style)
                brain = self.build(session, kind)
                brain.thread_id = 'old-native-thread'
                prompt = brain._prompt('Hello') if kind == 'antigravity_cli' else brain._resumed_reply_guidance()
                self.assertIn(guidance, prompt)

    def test_an_open_connection_is_rebuilt_when_the_choice_changes(self):
        sid = session_manager.create_session()['id']
        endpoint = {'id': 'scripted', 'kind': 'local', 'model': 'scripted-local'}

        async def check_cache():
            previous = None
            try:
                for style in ('direct', 'detailed', 'direct'):
                    settings_store.update_settings(chat_reply_style=style)
                    brain, created = await chat_service._get_brain(sid, endpoint)
                    self.assertTrue(created)
                    self.assertIsNot(brain, previous)
                    self.assertEqual(brain.reply_style, style == 'direct')
                    self.assertIn(system_prompt.REPLY_STYLE if brain.reply_style else system_prompt.DETAILED_REPLY_STYLE,
                                  brain._messages[0]['content'])
                    again, created = await chat_service._get_brain(sid, endpoint)
                    self.assertFalse(created)
                    self.assertIs(again, brain)
                    previous = brain
            finally:
                await chat_service.close_session_brain(sid)

        with patch.object(chat_service.model_endpoints, 'resolve_runtime',
                          return_value=('http://fixture/v1', 'scripted-local', None, 8192)), \
                patch.object(ExternalBrain, 'connect'):
            asyncio.run(check_cache())

    def test_settings_route_saves_only_the_two_choices(self):
        from fastapi import HTTPException
        from routes import settings_routes
        saved = asyncio.run(settings_routes.set_reply_style(settings_routes.SetReplyStyleRequest(style='detailed'), user='u'))
        self.assertEqual(saved, {'ok': True, 'chat_reply_style': 'detailed'})
        self.assertEqual(asyncio.run(settings_routes.get_settings(user='u'))['chat_reply_style'], 'detailed')
        with self.assertRaises(HTTPException):
            asyncio.run(settings_routes.set_reply_style(settings_routes.SetReplyStyleRequest(style='chatty'), user='u'))
        self.assertEqual(settings_store.get_setting('chat_reply_style'), 'detailed')


if __name__ == '__main__':
    unittest.main()
