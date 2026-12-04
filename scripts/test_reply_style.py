"""Reply style (chat workspace unit A1): the short block ordinary chats are told, and the account setting that turns it off.
No model is called: prompts are built directly and brains are only constructed."""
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
from core import settings as settings_store, system_prompt
from core.session_manager import session_manager
from core.external_brain import ExternalBrain
from core.brain import Brain
from core.codex_brain import CodexBrain
from services import chat_service

MARK = 'Reply style: lead with the answer'


class ReplyStyleTests(unittest.TestCase):
    def setUp(self):
        settings_store.update_settings(chat_reply_style='direct')

    def test_block_is_short_and_in_every_ordinary_prompt_only_when_asked(self):
        self.assertLessEqual(len(system_prompt.REPLY_STYLE.split()), 85)
        for build in (lambda **k: system_prompt.for_claude(**k), lambda **k: system_prompt.for_external(**k),
                      lambda **k: system_prompt.for_codex('python', 'cli', integration_ids=[], **k)):
            self.assertNotIn(MARK, build())
            self.assertNotIn(MARK, build(reply_style=False))
            self.assertEqual(build(reply_style=True).count(MARK), 1)
        self.assertNotIn(MARK, system_prompt.HELPER_PROMPT)

    def test_block_says_what_the_plan_promised(self):
        text = system_prompt.REPLY_STYLE
        for phrase in ('lead with the answer', 'do not narrate your steps', 'recap', 'name it', 'list-shaped', 'A few lines', 'one question at a time'):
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

    def test_who_is_told(self):
        wants = chat_service.wants_reply_style
        self.assertTrue(wants({'id': 's'}))
        self.assertFalse(wants(None), 'a helper or detached run has no chat')
        self.assertFalse(wants({'id': 's', 'agent_id': 'bot1'}), 'a bot keeps its own voice')
        self.assertFalse(wants({'id': 's'}, agent_id='bot1'))
        self.assertFalse(wants({'id': 's', 'open_mic': True}), 'Open Mic has its own spoken style')
        self.assertFalse(wants({'id': 's', 'forge': {'mode': 'plan'}}), 'Forge Plan is read-only planning')
        self.assertTrue(wants({'id': 's', 'forge': {'mode': 'build'}}))
        token = chat_service.UNATTENDED_TURN.set(True)
        try:
            self.assertFalse(wants({'id': 's'}), 'a turn nobody watches')
        finally:
            chat_service.UNATTENDED_TURN.reset(token)
        settings_store.update_settings(chat_reply_style='detailed')
        self.assertFalse(wants({'id': 's'}), 'Detailed leaves it out')

    def build(self, session, kind='local'):
        endpoint = {'id': 'scripted', 'kind': kind, 'model': 'scripted-local'}
        with patch.object(chat_service.model_endpoints, 'resolve_runtime', return_value=('http://fixture/v1', 'scripted-local', None, 8192)), \
                patch.object(chat_service.model_catalog, 'context_capacity', return_value=None):
            return chat_service._build_brain(endpoint, session['id'] if session else None)

    def test_built_brains_carry_the_choice_into_their_prompt(self):
        session = session_manager.create_session()
        brain = self.build(session)
        self.assertIsInstance(brain, ExternalBrain)
        self.assertTrue(brain.reply_style)
        self.assertIn(MARK, brain._messages[0]['content'])
        self.assertFalse(self.build(None).reply_style, 'no chat, no block')
        settings_store.update_settings(chat_reply_style='detailed')
        detailed = self.build(session)
        self.assertFalse(detailed.reply_style)
        self.assertNotIn(MARK, detailed._messages[0]['content'])

    def test_claude_and_codex_connections_keep_the_flag(self):
        self.assertTrue(Brain(session_id='x', reply_style=True).reply_style)
        self.assertFalse(Brain().reply_style)
        self.assertTrue(CodexBrain(session_id='x', reply_style=True).reply_style)
        self.assertFalse(CodexBrain().reply_style)
        claude = Brain(session_id='x', reply_style=True)
        options = claude._options()
        self.assertIn(MARK, options.system_prompt['append'])
        self.assertNotIn(MARK, Brain(session_id='x')._options().system_prompt['append'])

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
                    self.assertEqual(MARK in brain._messages[0]['content'], brain.reply_style)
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
