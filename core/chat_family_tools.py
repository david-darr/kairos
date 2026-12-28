"""start_chat and message_chat: a chat starts its own child chats and follows up with them (nested chats,
services/chat_family.py, 2026-12-02).

The calling chat is always the trusted session of the turn (ToolContext.session_id), never an argument. Only a plain
chat may use them: not a bot's conversation, a task, a helper or Forge Plan mode (call() refuses writes there).
"""
from core.tool_registry import WRITE, _object, _str, register

NAMES = ("start_chat", "message_chat")


def _refusal(ctx) -> str | None:
    if not ctx.session_id:
        return "Not run: only a chat can start other chats."
    from core import chat_bot
    if ctx.agent_id and chat_bot.answering_here(ctx.session_id) != ctx.agent_id:
        return "Not run: a bot's conversation cannot start chats."
    return None


def _tainted(ctx) -> bool:
    return bool(ctx.turn_taint is not None and ctx.turn_taint.tainted)


@register(
    "start_chat",
    "Start a new chat under this one to work on its own job, when the work is big and separate enough to deserve its "
    "own conversation the person can open, read and reply to (for example drafting a long document while this chat "
    "plans). The new chat sees only the job you hand it, not this conversation, so make it self-contained. It runs one turn on "
    "its own and its answer comes back here as a report, which starts a new turn in this chat. Same model as this "
    "chat unless you name one of the person's model connections. Chats nest three levels deep at most. Not for quick "
    "lookups: do those here, or use delegate.",
    _object({"brief": _str("The whole job, self-contained: what to do, what to hand back"),
             "title": _str("A short title for the new chat"),
             "model": _str("Optional: the name of one of the person's model connections; default this chat's")},
            ("brief",)),
    effect=WRITE,
)
async def _start_chat(args, ctx):
    refusal = _refusal(ctx)
    if refusal:
        return refusal
    from services import chat_family
    try:
        child = chat_family.start_child(ctx.session_id, args.get("brief"), title=args.get("title") or "",
                                        model=args.get("model"), tainted=_tainted(ctx))
    except chat_family.Refused as problem:
        return str(problem)
    return (f"Started the chat \"{child['title']}\" (id {child['id']}). It works on its own now; its report arrives "
            "in this chat as a new message when its turn ends. You can end your turn. To follow up later, use "
            "message_chat with that id.")


@register(
    "message_chat",
    "Send a follow-up to a chat this chat started (start_chat gave its id), to correct it or give it its next step. "
    "It runs one more turn and its report comes back here. Only your own child chats, and not while one is working.",
    _object({"chat_id": _str("The id start_chat returned"), "message": _str("What to tell it")},
            ("chat_id", "message")),
    effect=WRITE,
)
async def _message_chat(args, ctx):
    refusal = _refusal(ctx)
    if refusal:
        return refusal
    from services import chat_family
    try:
        child = chat_family.message_child(ctx.session_id, args.get("chat_id"), args.get("message"),
                                          tainted=_tainted(ctx))
    except chat_family.Refused as problem:
        return str(problem)
    return f"Sent to \"{child['title']}\" (id {child['id']}). Its report arrives here when its turn ends."
