"""Topic discovery for Studio, available to every model through the same read tool."""
import html
import re
import time
from urllib.parse import quote

import logging

import httpx

from . import youtube
from .store import StudioError

logger = logging.getLogger(__name__)


async def references(query, now):
    async with httpx.AsyncClient(timeout=10, headers={
        "User-Agent": "Kairos Content Studio/2.3 (+https://www.kairos-agents.com/)",
    }) as client:
        response = await client.get("https://en.wikipedia.org/w/rest.php/v1/search/page",
                                    params={"q": query, "limit": 8})
        response.raise_for_status()
    rows = []
    body = response.json()
    for page in (body.get("pages") if isinstance(body, dict) and isinstance(body.get("pages"), list) else []):
        if isinstance(page, dict) and isinstance(page.get("title"), str) and isinstance(page.get("key"), str):
            raw = page.get("excerpt") if isinstance(page.get("excerpt"), str) else ""
            excerpt = html.unescape(re.sub(r"<[^>]+>", "", raw[:4000]))
            rows.append({"title": str(page["title"])[:200], "source": "https://en.wikipedia.org/wiki/" + quote(page["key"], safe=""),
                         "kind": "evergreen_reference", "evidence_date": now, "excerpt": " ".join(excerpt.split())[:240]})
    return [row for row in rows if len(row["source"]) <= 300]


async def find(channel, query, source="auto", now=None):
    query = " ".join(query.split()) if isinstance(query, str) else ""
    if not 3 <= len(query) <= 120:
        raise StudioError("Use a short public topic query, 3 to 120 characters.")
    now = time.time() if now is None else now
    if source == "auto" and channel["platform"] == "youtube":
        try:
            results = await youtube.topic_search(channel["id"], query, now)
            if results:
                return {"results": results, "note": "Views are one observation. They do not measure growth."}
        except (youtube.YouTubeError, youtube._Quota, httpx.HTTPError):
            pass
        except Exception:   # an unexpected answer from Google: fall back to reference search, never fail the tool
            logger.exception("recent topic search failed")
    try:
        rows = await references(query, now)
    except (httpx.HTTPError, ValueError, TypeError):
        return {"results": [], "note": "Reference lookup is temporarily unavailable. Try unused saved candidates or defer this channel."}
    return {"results": rows, "note": "Use relevant references for evergreen candidates. Verify script claims with reliable sources. "
            "These references do not indicate current popularity."}
