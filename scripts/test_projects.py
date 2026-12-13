"""Project folder API and its effect on new chats."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from test_data_support import TestDataDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
data = TestDataDirectory("kairos-project-tests-")
os.environ["JARVIS_DATA_DIR"] = data.name

from core.middleware import require_admin, require_user  # noqa: E402
from routes import project_routes, session_routes  # noqa: E402


class ProjectFolderTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(project_routes.router)
        app.include_router(session_routes.router)
        app.dependency_overrides = {require_user: lambda: "owner", require_admin: lambda: "owner"}
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch.object(session_routes.auth_manager, "is_admin", return_value=True))
        self.project = self.client.post("/api/projects", json={"name": "Course"}).json()["id"]
        self.route = f"/api/projects/{self.project}/folder"
        temp = TestDataDirectory("kairos-project-folder-")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()

    def new_chat(self):
        return self.client.post("/api/sessions", json={"project_id": self.project})

    def test_setting_and_clearing_a_folder_changes_only_future_chats(self):
        self.assertEqual(self.client.get(self.route).json(), {"workspace_dir": None})
        earlier = self.new_chat().json()
        saved = self.client.put(self.route, json={"path": str(self.folder)})
        self.assertEqual(saved.json(), {"workspace_dir": str(self.folder)})
        self.assertEqual(self.client.get(self.route).json(), saved.json())
        pinned = self.new_chat().json()
        self.assertEqual((pinned["project_id"], pinned["workspace_dir"]), (self.project, str(self.folder)))
        self.assertEqual(self.client.put(self.route, json={"path": None}).json(), {"workspace_dir": None})
        self.assertIsNone(self.new_chat().json()["workspace_dir"])
        for chat in (earlier, pinned):
            self.assertEqual(self.client.get(f"/api/sessions/{chat['id']}").json()["workspace_dir"],
                             chat["workspace_dir"])

    def test_invalid_folders_and_stale_pins_are_rejected(self):
        file = self.folder / "file"
        file.touch()
        deleted = self.folder / "deleted"
        for path in ("", file, deleted, self.folder.anchor):
            self.assertEqual(self.client.put(self.route, json={"path": str(path)}).status_code, 400, path)
        self.assertEqual(self.client.put(self.route, json={}).status_code, 422)
        deleted.mkdir()
        self.assertEqual(self.client.put(self.route, json={"path": str(deleted)}).status_code, 200)
        deleted.rmdir()
        self.assertEqual(self.new_chat().status_code, 400)


if __name__ == "__main__":
    unittest.main()
