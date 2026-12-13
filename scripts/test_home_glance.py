"""Home's stat-tile read (/api/home/glance): isolated, no model, network or live data.
Run: python scripts/test_home_glance.py
"""
import os
import sys
import time
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix='kairos-home-glance-')
os.environ['JARVIS_DATA_DIR'] = fixture.name

import httpx
from fastapi import FastAPI
from core.middleware import require_user
from routes.system_routes import custom_views_router
from services import documents_service
from services.notes_service import notes_service


def iso(day, hour=9):
    return datetime.combine(day, datetime.min.time()).replace(hour=hour).isoformat()


class GlanceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        for note in notes_service.list_notes(include_dismissed=True):
            notes_service.delete_note(note['id'])
        for doc in documents_service.list_documents():
            documents_service.delete_document(doc['id'])
        app = FastAPI()
        app.include_router(custom_views_router)
        app.dependency_overrides[require_user] = lambda: 'alice'
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')

    async def asyncTearDown(self):
        await self.client.aclose()

    async def glance(self):
        response = await self.client.get('/api/home/glance')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_empty(self):
        data = await self.glance()
        self.assertEqual(data, {'notes_week': 0, 'due_today': 0, 'overdue': 0, 'docs_week': 0})
        self.assertNotIn('mail_flagged', data, 'no mail source, no mail key (Home draws no mail tile)')

    async def test_due_today_overdue_and_done(self):
        today = date.today()
        notes_service.create_note('today', iso(today))
        notes_service.create_note('today date only', today.isoformat())
        notes_service.create_note('late', iso(today - timedelta(days=2)))
        notes_service.create_note('later', iso(today + timedelta(days=3)))
        notes_service.create_note('no date')
        notes_service.create_note('done and late', iso(today - timedelta(days=1)), completed=True)
        data = await self.glance()
        self.assertEqual((data['due_today'], data['overdue']), (2, 1), 'completed and undated notes never count')

    async def test_added_this_week(self):
        notes_service.create_note('new note')
        old = notes_service.create_note('old note')
        notes_service._notes[old['id']]['created_at'] = time.time() - 30 * 86400
        documents_service.create_document('New doc', 'body')
        documents_service.create_document('Another', 'body')
        old_doc = documents_service.create_document('Old doc', 'body')
        index = documents_service._load_index()
        index[old_doc['id']]['created_at'] = time.time() - 30 * 86400
        documents_service._save_index(index)
        data = await self.glance()
        self.assertEqual((data['notes_week'], data['docs_week']), (1, 2))

    async def test_mail_is_the_triage_for_visible_accounts_only(self):
        triage = {'generated_at': time.time(), 'scanned': 9, 'error': None,
                  'items': [{'account': 'me@example.test'}, {'account': 'me@example.test'}, {'account': 'other@example.test'}]}
        accounts = [{'email': 'me@example.test', 'owner': 'alice'}, {'email': 'other@example.test', 'owner': 'bob'}]
        with mock.patch('services.email_service.email_service.list_accounts', return_value=accounts), \
                mock.patch('core.email_triage.load', return_value=triage), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=False):
            self.assertEqual((await self.glance())['mail_flagged'], 2, 'a member sees only their own accounts')
        with mock.patch('services.email_service.email_service.list_accounts', return_value=accounts), \
                mock.patch('core.email_triage.load', return_value=triage), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=True):
            self.assertEqual((await self.glance())['mail_flagged'], 3, 'an admin sees them all')
        with mock.patch('services.email_service.email_service.list_accounts', return_value=accounts), \
                mock.patch('core.email_triage.load', return_value={'generated_at': None, 'items': []}), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=True):
            self.assertNotIn('mail_flagged', await self.glance(), 'accounts but no triage yet: no number to show')
        with mock.patch('services.email_service.email_service.list_accounts', return_value=[]), \
                mock.patch('core.email_triage.load', return_value=triage):
            self.assertNotIn('mail_flagged', await self.glance(), 'no accounts: no mail tile')


if __name__ == '__main__':
    unittest.main()
