"""Projects CRUD (David's ask 2026-09-12) — see core/projects.py's module
docstring for the actual design (shared instructions/documents, independent
chat histories)."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core import projects
from core.middleware import require_admin, require_user

router = APIRouter(prefix="/api/projects", tags=["projects"])


class CreateProjectRequest(BaseModel):
    name: str
    instructions: str = ""


class UpdateProjectRequest(BaseModel):
    name: Optional[str] = None
    instructions: Optional[str] = None


class ProjectFolderRequest(BaseModel):
    path: str | None = Field(max_length=1024)


def _public(project: dict) -> dict:
    return {key: value for key, value in project.items() if key != "workspace_dir"}


@router.get("")
async def list_projects(user: str = Depends(require_user)) -> list[dict]:
    return [_public(project) for project in projects.list_projects()]


@router.post("")
async def create_project(body: CreateProjectRequest, user: str = Depends(require_user)) -> dict:
    return projects.create_project(body.name, body.instructions)


@router.get("/{project_id}")
async def get_project(project_id: str, user: str = Depends(require_user)) -> dict:
    project = projects.get_project(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="project not found")
    return _public(project)


@router.patch("/{project_id}")
async def update_project(project_id: str, body: UpdateProjectRequest, user: str = Depends(require_user)) -> dict:
    try:
        return _public(projects.update_project(project_id, body.name, body.instructions))
    except KeyError:
        raise HTTPException(status_code=404, detail="project not found")


@router.get("/{project_id}/folder")
async def get_folder(project_id: str, user: str = Depends(require_admin)) -> dict:
    project = projects.get_project(project_id)
    if project is None:
        raise HTTPException(404, "project not found")
    return {"workspace_dir": project.get("workspace_dir")}


@router.put("/{project_id}/folder")
async def set_folder(project_id: str, body: ProjectFolderRequest, user: str = Depends(require_admin)) -> dict:
    try:
        return {"workspace_dir": projects.set_folder(project_id, body.path)}
    except KeyError as error:
        raise HTTPException(404, "project not found") from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.delete("/{project_id}")
async def delete_project(project_id: str, user: str = Depends(require_user)) -> dict:
    projects.delete_project(project_id)
    return {"ok": True}


@router.post("/{project_id}/documents/{doc_id}")
async def add_document(project_id: str, doc_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return _public(projects.add_document(project_id, doc_id))
    except KeyError:
        raise HTTPException(status_code=404, detail="project not found")


@router.delete("/{project_id}/documents/{doc_id}")
async def remove_document(project_id: str, doc_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return _public(projects.remove_document(project_id, doc_id))
    except KeyError:
        raise HTTPException(status_code=404, detail="project not found")
