"""The Mac's tools (Mac plan unit D1, 2026-12-09): Messages, Photos, iCloud Drive files and iPhone apps, run on the
person's own Mac over the tool channel it opens to this desktop (core/mac_channel.py, GET /api/devices/tools).

The list belongs to the desktop. CATALOG fixes every name, argument schema, effect and approval rule here; the Mac's
hello only switches entries on or off, a name this file does not know is ignored, and nothing the Mac sends changes
how a tool is classified. A tool is offered only while the account's Mac is connected and its source is on
(tool_registry.specs asks hidden_names), and to a bot only as decision D4 allows (core/mac_channel.bot_allowed).

The rules that keep it narrow:
- No tool takes an argument named `to`, `path` or `url`: a chat, photo, file or folder is an opaque id the Mac gave,
  and the iPhone is reached by a point in its picture. core/permissions.derive_target returns only the source name for
  every mac_* tool, so the audit and the bots' decision log hold "messages" and never a number or a file name.
- A send, a file create and every iPhone action ask the person each time, at every level, Full and Auto included
  (ASKING: permissions.EXPLICIT_REVIEW_TOOLS and PER_CALL_REVIEW). The handler asks itself, so the approval's id and
  the SHA-256 of the exact arguments it showed travel with the call; the Mac refuses a call whose hash differs.
  Before asking about a send or a create, the Mac is asked only to name the chat or folder (a "describe"), never
  given the text.
- What comes back is outside content: fenced with wrap_untrusted and marking the turn. Text is capped at 64 KB and
  pictures at 1600 px. Nothing a Mac returns is written to a log line.

Imports nothing from the app at module level, so core/permissions.py can read ASKING and CARDS as it loads.
"""
import hashlib
import json

SOURCES = ("messages", "photos", "files", "iphone")
# How a source is named to the person: the card text, Settings and the line that replaces history (decision D5).
SOURCE_LABELS = {"messages": "Messages", "photos": "Photos", "files": "iCloud Drive", "iphone": "iPhone"}

TEXT_LIMIT = 64 * 1024        # bytes of text one result may carry
IMAGE_SIDE = 1600              # longest side of a picture, in pixels
IMAGE_LIMIT = 4                # pictures one result may carry
CALL_SECONDS = 30
IPHONE_SECONDS = 120

OFFLINE = "Your Mac is not connected. Open Kairos on it, or wake it."
# Apps an iPhone session may never open (the plan's "never" list): Settings, Wallet, passwords and banking.
BLOCKED_APPS = ("settings", "wallet", "apple pay", "passwords", "keychain", "bank", "banking", "paypal", "venmo",
                "cash app", "zelle", "chase", "wells fargo", "citi", "revolut", "monzo", "robinhood", "coinbase")


def _string(max_length, description, min_length=1):
    return {"type": "string", "minLength": min_length, "maxLength": max_length, "description": description}


def _int(minimum, maximum, description):
    return {"type": "integer", "minimum": minimum, "maximum": maximum, "description": description}


def _schema(properties=None, required=()):
    return {"type": "object", "additionalProperties": False, "properties": properties or {}, "required": list(required)}


_CHAT = _string(200, "A chat's id exactly as mac_messages_chats or mac_messages_search gave it.")
_DATE = _string(40, "A date or time, such as 2026-12-01 or 2026-12-01T09:00.")
_POINT = _int(0, 4000, "A pixel in the latest iPhone picture.")

# name -> source, effect ("read", "write" or "external"), asks, schema, description. Effects match core/tool_registry.
CATALOG = {
    "mac_messages_chats": ("messages", "read", False, _schema({"limit": _int(1, 50, "How many chats, newest first (default 20).")}),
                           "List recent chats in Messages on the person's Mac: each chat's id, its name and when it last had a message."),
    "mac_messages_read": ("messages", "read", False,
                          _schema({"chat": _CHAT, "after": _DATE, "before": _DATE,
                                   "limit": _int(1, 200, "How many messages, at most 200 (default 50).")}, ("chat",)),
                          "Read one chat in Messages on the person's Mac, newest last, at most 200 messages."),
    "mac_messages_search": ("messages", "read", False,
                            _schema({"words": _string(200, "Words to find."), "person": _string(120, "A contact's name."),
                                     "after": _DATE, "before": _DATE, "limit": _int(1, 100, "How many results (default 30).")}),
                            "Search Messages on the person's Mac by words, person and dates."),
    "mac_messages_attachment": ("messages", "read", False,
                                _schema({"chat": _CHAT, "attachment": _string(200, "An attachment's id from mac_messages_read.")},
                                        ("chat", "attachment")),
                                "One attachment from a chat: a picture comes back small; any other file by its name only."),
    "mac_messages_send": ("messages", "external", True,
                          _schema({"chat": _CHAT, "text": _string(2000, "The exact text to send. Text only.")}, ("chat", "text")),
                          "Send a text message as the person, in an existing chat in Messages on their Mac. "
                          "The person approves every message, except from a bot at Full, seeing who it goes to and the exact text. "
                          "No new chats, groups or attachments."),
    "mac_photos_search": ("photos", "read", False,
                          _schema({"after": _DATE, "before": _DATE, "place": _string(120, "A place name."),
                                   "album": _string(200, "An album's id from mac_photos_albums."),
                                   "favourites": {"type": "boolean", "description": "Only favourites."},
                                   "kind": {"type": "string", "enum": ["photo", "video", "screenshot", "live"]},
                                   "limit": _int(1, 100, "How many (default 30).")}),
                          "Search the Photos library on the person's Mac by dates, place, album, favourites and kind."),
    "mac_photos_albums": ("photos", "read", False, _schema(), "List the albums in Photos on the person's Mac."),
    "mac_photos_view": ("photos", "read", False,
                        _schema({"photo": _string(200, "A photo's id from mac_photos_search."),
                                 "include_place": {"type": "boolean", "description": "Include where it was taken (left out unless asked)."}},
                                ("photo",)),
                        "See one photo from the person's Mac, at most 1600 pixels."),
    "mac_files_list": ("files", "read", False,
                       _schema({"folder": _string(200, "A folder's id from an earlier list; leave it out for the folders the person chose.")}),
                       "List files in the iCloud Drive folders the person chose on their Mac."),
    "mac_files_search": ("files", "read", False,
                         _schema({"words": _string(200, "Words in the file name."), "limit": _int(1, 100, "How many (default 30).")},
                                 ("words",)),
                         "Find files by name in the iCloud Drive folders the person chose on their Mac."),
    "mac_files_read": ("files", "read", False, _schema({"file": _string(200, "A file's id from mac_files_list or mac_files_search.")}, ("file",)),
                       "Read one file from the person's chosen iCloud Drive folders: text, a PDF's text, or a small picture."),
    "mac_files_create": ("files", "write", True,
                         _schema({"folder": _string(200, "A folder's id from mac_files_list."),
                                  "name": _string(120, "The new file's name, such as notes.txt."),
                                  "text": _string(200_000, "What the file holds.", min_length=0)}, ("folder", "name", "text")),
                         "Create a new text file in one of the person's chosen iCloud Drive folders. Never replaces a file. "
                         "The person approves every file."),
    "mac_iphone_start": ("iphone", "external", True,
                         _schema({"app": _string(80, "The iPhone app to open."), "goal": _string(500, "What you will do there.")},
                                 ("app", "goal")),
                         "Start using one app on the person's iPhone through iPhone Mirroring on their Mac. The person "
                         "approves it, then every tap, swipe, typing and Home. Never Settings, Wallet, passwords or banking; "
                         "a payment or password screen ends the session."),
    "mac_iphone_look": ("iphone", "read", False, _schema(),
                        "One picture of the iPhone, inside a session the person approved."),
    "mac_iphone_tap": ("iphone", "external", True, _schema({"x": _POINT, "y": _POINT}, ("x", "y")),
                       "Tap the iPhone at a point in the latest picture. The person approves each tap."),
    "mac_iphone_type": ("iphone", "external", True, _schema({"text": _string(500, "The exact text to type. Never a passcode or password.")}, ("text",)),
                        "Type text on the iPhone. The person approves it, seeing the exact text."),
    "mac_iphone_swipe": ("iphone", "external", True,
                         _schema({"from_x": _POINT, "from_y": _POINT, "to_x": _POINT, "to_y": _POINT},
                                 ("from_x", "from_y", "to_x", "to_y")),
                         "Swipe on the iPhone between two points in the latest picture. The person approves each swipe."),
    "mac_iphone_home": ("iphone", "external", True, _schema(), "Go to the iPhone's Home Screen. The person approves it."),
    "mac_iphone_stop": ("iphone", "read", False, _schema(), "End the iPhone session."),
}

NAMES = frozenset(CATALOG)
ASKING = frozenset(name for name, entry in CATALOG.items() if entry[2])
# Asks the Mac to name what the card is about (a chat's contact, a folder) before the person is asked.
DESCRIBE = {"mac_messages_send": ("chat", "chat"), "mac_files_create": ("folder", "folder")}
if any({"to", "path", "url"} & set(_entry[3]["properties"]) for _entry in CATALOG.values()):
    raise RuntimeError("a Mac tool may not take an argument named to, path or url")


# Presses on the iPhone are for the picture the person saw with the card: minutes later the same point is another button. Such a
# step is not kept for a later yes (core/permissions.py), and a yes kept before does not let it through.
ON_SCREEN = frozenset({"mac_iphone_tap", "mac_iphone_type", "mac_iphone_swipe", "mac_iphone_home"})
STANDS = " The person's OK still stands: this exact step can be tried again, once."


def named(facts: dict | None) -> str:
    """Who or what the card named, as the Mac says it: a yes given later is for that chat or folder only."""
    return " | ".join(str((facts or {}).get(key) or "") for key in ("name", "handle", "service")) if facts else ""


def source_of(name: str) -> str:
    """The source a mac_* tool belongs to; "mac" for a name not in the catalogue."""
    entry = CATALOG.get(name)
    return entry[0] if entry else "mac"


def tools_of(source: str) -> list:
    return [name for name, entry in CATALOG.items() if entry[0] == source]


def timeout_of(name: str) -> float:
    return IPHONE_SECONDS if source_of(name) == "iphone" else CALL_SECONDS


def canonical(args: dict) -> str:
    """The arguments exactly as hashed: JSON, keys sorted, no spaces, UTF-8 kept. The Mac hashes the same form."""
    return json.dumps(args, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def args_sha256(args: dict) -> str:
    return hashlib.sha256(canonical(args).encode("utf-8")).hexdigest()


def removed_line(source: str) -> str:
    """What replaces a source's results in chat history when it is turned off (decision D5)."""
    return f"Removed when {SOURCE_LABELS.get(source, 'that source')} was turned off on your Mac."


def fence_label(source: str) -> str:
    """The wrap_untrusted label of a source's results; the history wipe finds them by it."""
    return f"{SOURCE_LABELS.get(source, 'Mac')} on your Mac"


# -- the cards ----------------------------------------------------------------------------------------------------

def _clip(value, limit: int) -> str:
    text = " ".join(str(value or "").split()) if limit <= 200 else str(value or "")
    return text if len(text) <= limit else text[:limit - 1] + "…"


def card(name: str, args: dict, facts: dict | None = None) -> tuple[str, str]:
    """(title, description) of the approval card: exactly what will happen. `facts` is what the Mac said about the chat
    or folder (contact name, number or Apple ID, service; folder name)."""
    facts = facts if isinstance(facts, dict) else {}
    a = args if isinstance(args, dict) else {}
    if name == "mac_messages_send":
        who = _clip(facts.get("name"), 80) or "this chat"
        handle = _clip(facts.get("handle"), 80)
        service = _clip(facts.get("service"), 20) or "Messages"
        return (f"Send a message as you to {who}" + (f" ({handle})" if handle else "") + f" by {service}",
                f"Exact text:\n{_clip(a.get('text'), 2000)}\n\nSent from Messages on your Mac, only after you allow it. "
                "This approval covers this one message.")
    if name == "mac_files_create":
        folder = _clip(facts.get("name"), 120) or "a folder you chose"
        return (f"Create {_clip(a.get('name'), 120)} in {folder} on your Mac",
                "A new file in iCloud Drive. It never replaces a file.\n\n" + _clip(a.get("text"), 1500))
    if name == "mac_iphone_start":
        return (f"Let Kairos use {_clip(a.get('app'), 80)} on your iPhone",
                f"Goal: {_clip(a.get('goal'), 500)}\nKairos sees only the iPhone Mirroring window. Every tap, swipe, typing "
                "and Home asks you again. Press Esc or Stop on your Mac to end it.")
    if name == "mac_iphone_tap":
        return (f"Tap your iPhone at x {a.get('x')}, y {a.get('y')}",
                "The point is in the latest iPhone picture in this chat. Allow only if that is where it should tap.")
    if name == "mac_iphone_type":
        return "Type on your iPhone", f"Exact text:\n{_clip(a.get('text'), 500)}"
    if name == "mac_iphone_swipe":
        return (f"Swipe on your iPhone from x {a.get('from_x')}, y {a.get('from_y')} to x {a.get('to_x')}, y {a.get('to_y')}",
                "The points are in the latest iPhone picture in this chat.")
    if name == "mac_iphone_home":
        return "Go to your iPhone's Home Screen", "Leaves the app that is open on your iPhone."
    return f"Let Kairos use {name}", ""


CARDS = {name: (lambda a, name=name: card(name, a)) for name in ASKING}


# -- validation ------------------------------------------------------------------------------------------------------

def clean_args(name: str, args) -> tuple[dict | None, str | None]:
    """The arguments the schema allows, or (None, a plain reason). Unknown keys are refused, never passed on."""
    schema = CATALOG[name][3]
    args = args if isinstance(args, dict) else {}
    properties = schema["properties"]
    extra = sorted(set(args) - set(properties))
    if extra:
        return None, f"{name} takes no argument named {extra[0]}."
    out = {}
    for key, rule in properties.items():
        if key not in args or args[key] is None:
            if key in schema["required"]:
                return None, f"{name} needs {key}."
            continue
        value = args[key]
        kind = rule.get("type")
        if kind == "string":
            if not isinstance(value, str) or not rule.get("minLength", 0) <= len(value) <= rule["maxLength"]:
                return None, f"{key} must be text of at most {rule['maxLength']} characters."
            if rule.get("enum") and value not in rule["enum"]:
                return None, f"{key} must be one of {', '.join(rule['enum'])}."
        elif kind == "integer":
            if isinstance(value, bool) or not isinstance(value, int) or not rule["minimum"] <= value <= rule["maximum"]:
                return None, f"{key} must be a whole number from {rule['minimum']} to {rule['maximum']}."
        elif kind == "boolean" and not isinstance(value, bool):
            return None, f"{key} must be true or false."
        out[key] = value
    if name == "mac_iphone_start":
        app = " ".join(out["app"].lower().split())
        if any(word in app for word in BLOCKED_APPS):
            return None, "Kairos never opens Settings, Wallet, passwords or a banking app on your iPhone."
    return out, None


# -- registration and the handlers ----------------------------------------------------------------------------------

def register_all(register) -> None:
    """Called once by core/tool_registry.py with its register(). Every entry is registered for every provider; which
    ones a turn is shown is decided per account and per bot (tool_registry.specs, hidden_names)."""
    for name, (source, effect, _asks, schema, description) in CATALOG.items():
        async def handler(args, ctx, name=name):
            return await run(name, args, ctx)
        register(name, description + f" Runs on the person's Mac ({SOURCE_LABELS[source]}).", schema, effect=effect)(handler)


def hidden_names(bot_id: str | None = None) -> set:
    """The mac_* tools this account's current turn must not be shown: all of them while no Mac is connected, a source's
    while it is off, and for a bot every source decision D4 does not give it."""
    from core import accounts, mac_channel
    try:
        account = accounts.effective_account()
    except accounts.NoAccount:
        return set(NAMES)
    shown = mac_channel.enabled_tools(account)
    if bot_id and shown:
        allowed = {source for source in SOURCES if mac_channel.bot_allowed(account, bot_id, source)}
        shown = {name for name in shown if source_of(name) in allowed}
    return set(NAMES) - shown


def _once_or_deny():
    return [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
            {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]


async def run(name: str, args, ctx):
    """One Mac tool call, end to end. Every refusal is plain text that starts "Not run:" (the audit counts it as one)."""
    from core import accounts, mac_channel
    try:
        account = accounts.effective_account()
    except accounts.NoAccount:
        return "Not run: this needs a signed-in Kairos account."
    source = source_of(name)
    refusal = mac_channel.refusal(account, name, getattr(ctx, "agent_id", None))
    if refusal:
        return f"Not run: {refusal}"
    clean, problem = clean_args(name, args)
    if problem:
        return f"Not run: {problem}"
    approval = None
    try:
        if name in ASKING:
            approval = await _ask(account, name, clean, ctx)
            if isinstance(approval, str):
                return approval
        answer = await mac_channel.call(account, name, clean, approval=approval)
    except mac_channel.MacUnavailable as error:
        return f"Not run: {error}" + (STANDS if approval and error.not_sent and _hand_back(approval["id"]) else "")
    if name == "mac_iphone_start" and answer.get("ok"):
        mac_channel.set_iphone_session(account, True)
    if name == "mac_iphone_stop":
        mac_channel.set_iphone_session(account, False)
    return await _result(account, source, name, answer, ctx)


def _hand_back(ident: str) -> bool:
    """Nothing left for the Mac: a yes from the Inbox that let this step through (a chat's, a task's or a bot's) is not used up.
    Whether it was one; the answer to a card still on the screen is for that moment only."""
    from services import chat_card_inbox, parked_steps, task_park
    return any(kept.give_back(ident) for kept in (chat_card_inbox, task_park, parked_steps))


async def _ask(account: str, name: str, clean: dict, ctx):
    """The person's answer for this exact call, as the approval the Mac checks; or the refusal text."""
    from core import mac_channel, permissions
    facts = None
    if name in DESCRIBE:
        what, key = DESCRIBE[name]
        facts = await mac_channel.describe(account, source_of(name), what, clean[key])
        if facts is None:
            return f"Not run: your Mac could not find that {what}."
    title, description = card(name, clean, facts)
    decision = await permissions.decide(
        surface=ctx.permission_surface, tool=name, arguments=clean, target=source_of(name), title=title,
        description=description, choices=_once_or_deny(), is_admin=ctx.is_admin, force_prompt=True,
        agent_id=getattr(ctx, "agent_id", None), bot_context={"invocation_id": getattr(ctx, "invocation_id", None),
                                 "send_facts": facts if isinstance(facts, dict) else None, "about": named(facts)})
    if decision.behavior != "allow":
        return f"Not run: {decision.reason or 'not approved'}"
    if decision.kept and name in ON_SCREEN:
        return "Not run: the OK came after the card had closed, and the iPhone's screen may have changed since. Look at it and ask again."
    # A person's answer to this card carries an id, and so does their yes in the Inbox to this exact step, once its card ran out
    # (`kept`: the gate has marked it as used). Anything else (a saved rule, a mode) is not an approval here.
    ident = decision.request_id or decision.kept
    if not ident:
        return "Not run: this needs your approval each time, and none was given."
    return {"id": ident, "args_sha256": args_sha256(clean)}


async def _result(account: str, source: str, name: str, answer: dict, ctx):
    """The Mac's answer as the model sees it: fenced, capped, pictures made small; staged copies noted for the wipe."""
    from core import mac_channel
    from core.tool_registry import ToolResult
    from core.untrusted import wrap_untrusted
    if not answer.get("ok"):
        error = answer.get("error")
        text = error if isinstance(error, str) and error.strip() else "Your Mac could not do that."
        return wrap_untrusted(fence_label(source), "Not done on your Mac: " + mac_channel.cap_text(text, 2000))
    result = answer.get("result")
    images: list = []
    if isinstance(result, dict):
        text = result.get("text")
        text = text if isinstance(text, str) else json.dumps({k: v for k, v in result.items() if k != "images"},
                                                             ensure_ascii=False)
        images = mac_channel.small_pictures(result.get("images"))
    elif isinstance(result, str):
        text = result
    else:
        text = json.dumps(result, ensure_ascii=False)
    if getattr(ctx, "turn_taint", None) is not None:
        ctx.turn_taint.mark(fence_label(source))
    fenced = wrap_untrusted(fence_label(source), mac_channel.cap_text(text, TEXT_LIMIT))
    mac_channel.note_staged(account, source, fenced, images)
    return ToolResult(fenced, images) if images else fenced
