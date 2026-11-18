"""The New chat cards' read for Notes, Library, Mail and Automations (/api/home/overview): isolated, no model,
network or live data. A key is present only when its source has data.
Run: python scripts/test_home_overview.py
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
fixture = TestDataDirectory(prefix='kairos-home-overview-')
os.environ['JARVIS_DATA_DIR'] = fixture.name

import httpx
from fastapi import FastAPI
from core.middleware import require_user
from routes.system_routes import custom_views_router
from services import documents_service
from services.notes_service import notes_service
from services.task_service import task_service


def iso(day, hour=9):
    return datetime.combine(day, datetime.min.time()).replace(hour=hour).isoformat()


class OverviewTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        for note in notes_service.list_notes(include_dismissed=True):
            notes_service.delete_note(note['id'])
        for doc in documents_service.list_documents():
            documents_service.delete_document(doc['id'])
        app = FastAPI()
        app.include_router(custom_views_router)
        app.dependency_overrides[require_user] = lambda: 'alice'
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.patches = [mock.patch.object(task_service, 'list_tasks', return_value=[]),
                        mock.patch('services.email_service.email_service.list_accounts', return_value=[])]
        for patch in self.patches:
            patch.start()

    async def asyncTearDown(self):
        for patch in self.patches:
            patch.stop()
        await self.client.aclose()

    async def overview(self):
        response = await self.client.get('/api/home/overview')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_nothing_to_show_is_an_empty_answer(self):
        self.assertEqual(await self.overview(), {})

    async def test_requires_a_signed_in_user(self):
        from fastapi import HTTPException
        app = FastAPI()
        app.include_router(custom_views_router)

        def denied():
            raise HTTPException(401, 'Sign in')
        app.dependency_overrides[require_user] = denied
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            self.assertEqual((await client.get('/api/home/overview')).status_code, 401)

    async def test_notes_overdue_first_three_items_and_counts(self):
        today = date.today()
        notes_service.create_note('Send the invoice', iso(today - timedelta(days=2)))
        notes_service.create_note('Prep notes', iso(today))
        notes_service.create_note('Review the design', iso(today))
        notes_service.create_note('Also today', iso(today))
        notes_service.create_note('Next week', iso(today + timedelta(days=7)))
        notes_service.create_note('No date')
        notes_service.create_note('Done and late', iso(today - timedelta(days=1)), completed=True)
        notes = (await self.overview())['notes']
        self.assertEqual((notes['open'], notes['overdue'], notes['due_today']), (6, 1, 3), 'completed notes never count')
        self.assertEqual(len(notes['items']), 3)
        self.assertEqual((notes['items'][0]['title'], notes['items'][0]['tone']), ('Send the invoice', 'danger'), 'overdue comes first')
        self.assertEqual({item['tone'] for item in notes['items'][1:]}, {'warn'})

    async def test_notes_with_only_undated_items_has_no_due_rows(self):
        notes_service.create_note('Someday')
        notes = (await self.overview())['notes']
        self.assertEqual((notes['open'], notes['items']), (1, []))

    async def test_library_new_this_week_and_a_week_that_starts_on_sunday(self):
        documents_service.create_document('Fresh', 'body')
        old = documents_service.create_document('Old', 'body')
        index = documents_service._load_index()
        index[old['id']]['created_at'] = time.time() - 30 * 86400
        documents_service._save_index(index)
        library = (await self.overview())['library']
        self.assertEqual((library['total'], library['new_week']), (2, 1))
        self.assertEqual([item['title'] for item in library['items']], ['Fresh'], 'the new files, not the old ones')
        # The week runs Sunday to Saturday: a file made on the Saturday before this Sunday is last week's.
        today = date.today()
        sunday = today - timedelta(days=(today.weekday() + 1) % 7)
        for stamp, expected in ((datetime.combine(sunday, datetime.min.time()).timestamp() + 60, 1),
                                (datetime.combine(sunday, datetime.min.time()).timestamp() - 3600, 0)):
            index = documents_service._load_index()
            for meta in index.values():
                meta['created_at'] = time.time() - 30 * 86400
            index[old['id']]['created_at'] = stamp
            documents_service._save_index(index)
            self.assertEqual((await self.overview())['library']['new_week'], expected)

    async def test_library_with_no_documents_is_left_out(self):
        self.assertNotIn('library', await self.overview())

    async def test_mail_is_the_triage_for_visible_accounts(self):
        triage = {'generated_at': time.time(), 'scanned': 9, 'error': None, 'items': [
            {'account': 'me@example.test', 'from': 'Pete <pete@example.test>', 'subject': 'Review', 'date': 'Mon, 16 Nov 2026 09:00:00 +0000'},
            {'account': 'me@example.test', 'from': 'Amazon Jobs', 'subject': 'Next steps', 'date': ''},
            {'account': 'other@example.test', 'from': 'Private', 'subject': 'No', 'date': ''}]}
        accounts = [{'email': 'me@example.test', 'owner': 'alice'}, {'email': 'other@example.test', 'owner': 'bob'}]
        with mock.patch('services.email_service.email_service.list_accounts', return_value=accounts), \
                mock.patch('core.email_triage.load', return_value=triage), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=False):
            mail = (await self.overview())['mail']
        self.assertEqual((mail['flagged'], mail['accounts']), (2, 1), "a member sees only their own accounts' mail")
        self.assertEqual([item['from'] for item in mail['items']], ['Pete <pete@example.test>', 'Amazon Jobs'])
        with mock.patch('services.email_service.email_service.list_accounts', return_value=accounts), \
                mock.patch('core.email_triage.load', return_value={'generated_at': None, 'items': []}), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=True):
            self.assertNotIn('mail', await self.overview(), 'accounts but no triage yet')
        with mock.patch('core.email_triage.load', return_value=triage):
            self.assertNotIn('mail', await self.overview(), 'no accounts')

    async def test_automations_running_failed_and_next(self):
        now = time.time()
        tasks = [{'id': 't1', 'name': 'Daily content cycle', 'enabled': True, 'next_run_at': now + 7200},
                 {'id': 't2', 'name': 'Read new mail', 'enabled': True, 'next_run_at': now + 3600},
                 {'id': 't3', 'name': 'Off', 'enabled': False, 'next_run_at': None},
                 {'id': 't4', 'name': 'Someone else', 'enabled': True, 'next_run_at': now + 10, 'owner_user': 'bob'}]
        runs = [{'task_id': 't1', 'outcome': 'running', 'started_at': now - 60},
                {'task_id': 't2', 'outcome': 'failed', 'started_at': now - 120, 'error': 'x'},
                {'task_id': 't2', 'outcome': 'succeeded', 'started_at': now - 200},
                {'task_id': 't2', 'outcome': 'succeeded', 'started_at': now - 3 * 86400},
                {'task_id': 't4', 'outcome': 'succeeded', 'started_at': now - 60}]
        with mock.patch.object(task_service, 'list_tasks', return_value=tasks), mock.patch.object(task_service, 'run_records', return_value=runs), \
                mock.patch('core.auth.auth_manager.is_admin', return_value=False):
            automations = (await self.overview())['automations']
        self.assertEqual(automations['runs_today'], 3, 'runs started today, for this person\'s own automations')
        states = [(item['name'], item['state']) for item in automations['items']]
        self.assertEqual(states[:2], [('Daily content cycle', 'running'), ('Read new mail', 'failed')])
        self.assertIn(('Read new mail', 'next'), states)
        self.assertNotIn('Someone else', [name for name, _ in states])
        self.assertLessEqual(len(states), 4)

    async def test_a_failing_source_never_hides_the_others(self):
        notes_service.create_note('One', iso(date.today()))
        with mock.patch('services.documents_service.list_documents', side_effect=RuntimeError('broken')):
            data = await self.overview()
        self.assertIn('notes', data)
        self.assertNotIn('library', data)


if __name__ == '__main__':
    unittest.main()
