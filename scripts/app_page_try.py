"""Try a connected app's own page by hand, in any browser: a made-up app, a made-up chat in a throwaway folder and one
plain page (scripts/fixtures/app_page_try.html), with Kairos's real routes, gate and response headers. Nothing leaves this
computer.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\app_page_try.py [port]     then open http://127.0.0.1:<port>/
"""
import sys
from contextlib import asynccontextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

import uvicorn  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
import test_app_results as kit  # noqa: E402
from core.middleware import AccountContextMiddleware, SecurityHeadersMiddleware  # noqa: E402
from routes import permission_routes  # noqa: E402

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8577
case = kit.Pages("test_a_read_goes_through_and_anything_else_asks_each_time_even_in_auto")


@asynccontextmanager
async def made_up(app):
    await case.asyncSetUp()
    app.include_router(permission_routes.router)
    for one in case.app.routes:
        app.router.routes.append(one)
    app.dependency_overrides.update(case.app.dependency_overrides)
    app.mount("/static", StaticFiles(directory=ROOT / "static"))
    yield
    await case.asyncTearDown()


app = kit.FastAPI(lifespan=made_up)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(AccountContextMiddleware)
app.get("/try")(lambda: {"session": case.sid, "record": case.record})
app.get("/")(lambda: FileResponse(ROOT / "scripts/fixtures/app_page_try.html"))
app.get("/app_page_try.js")(lambda: FileResponse(ROOT / "scripts/fixtures/app_page_try.js", media_type="text/javascript"))

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
