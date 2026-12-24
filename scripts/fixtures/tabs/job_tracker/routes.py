from fastapi import APIRouter, Depends
from core import tab_api

api = tab_api.for_tab(__package__)
router = APIRouter(prefix="/api/tab-job-tracker", tags=["job-tracker"])


@router.get("/roles")
def roles(user: str = Depends(tab_api.require_user)):
    return api.read_json("roles.json", {}).get(user, [])
