"""The read tool `app_map`: what the app has, where it is and which tool does it (host feature `app_map`, services/app_map.py).

Core on purpose: a chat that sees only the most used tools must still be able to find out what else there is.
"""
from services import app_map


async def _look(args, ctx):
    if not app_map.enabled():
        return "Unknown tool."
    return await app_map.look_up(args.get("question") or "", ctx)


def register_all(register, _object, _str, READ) -> None:
    register(app_map.TOOL,
             "Look up the app you are in: where something is, whether it can be done and is on, how to turn it on, and which of your tools does it. "
             "Also finds the person's own chats, projects, bots, tabs, notes, tasks and documents by name. Use it before saying that something "
             "is not possible or not there, and before asking which one is meant.",
             _object({"question": _str("A few plain English words, such as: dark mode, my vault, call me when a task fails, capstone chat")}, ("question",)),
             effect=READ, core=True)(_look)
