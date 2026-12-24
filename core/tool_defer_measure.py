"""What deferring the optional tools costs and saves, measured from the registry itself (audit row 16, Token §3).

No model call. For the tools a chat would otherwise list on every request, it counts the schema characters that
core/tool_registry.OPTIONAL_TOOLS keeps out, and the characters the search bridge adds back (its three schemas and the
addendum). The saving per request is estimated tokens (characters over four), labelled an estimate. A found tool costs
a search and a call round trip; break_even is how many requests a chat must send before one such discovery is repaid.
"""
import json

CHARS_PER_TOKEN = 4
ROUND_TRIP_TOKENS = 600   # one search or describe round trip's request overhead beyond the bridge's own schemas


def measure(is_admin: bool = True, agent: bool = False) -> dict:
    from core import system_prompt, tool_registry, tool_search
    # What a chat lists today with deferring on (its default): the core tools and the direct ones on a large window.
    tools = tool_registry.openai_tools(is_admin, agent=agent, small_window=True)
    tools += [t for t in tool_registry.openai_tools(is_admin, agent=agent) if t["function"]["name"] in tool_registry.DIRECT_ON_LARGE
              and t not in tools]
    chars = {t["function"]["name"]: len(json.dumps(t, ensure_ascii=False)) for t in tools}
    held = {n: c for n, c in chars.items() if n in tool_registry.OPTIONAL_TOOLS}
    bridge = len(json.dumps(tool_search.bridge_schemas(), ensure_ascii=False)) + len(system_prompt.DEFERRED_TOOLS_ADDENDUM)
    saved_chars = sum(held.values())
    net = max(0, saved_chars - bridge)
    per_request = net // CHARS_PER_TOKEN
    return {"listed_tools": len(tools), "deferred_tools": len(held), "schema_chars_kept_out": saved_chars,
            "bridge_chars_added": bridge, "net_tokens_per_request": per_request, "estimated": True,
            "pays_off": per_request > 0,
            "break_even_requests": (-(-2 * ROUND_TRIP_TOKENS // per_request)) if per_request else None}
