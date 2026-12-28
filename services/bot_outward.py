"""A bot's three outward switches: Post publicly, Spend money, Delete for good (2.4.0, host feature
`bot_outward_switches`; the owner's decision of 2026-12-23).

- Post publicly covers public posts only. Emails, texts, replies and messages follow Send messages (the approval level).
- Spend money covers payments, orders, subscriptions and paid requests (the money row of core/full_autonomy.py).
- Delete for good covers permanent deletion only. What a trash, an archive, a version history or an Undo keeps is not
  held, and neither is taking something off something ("remove").

A switch nobody has set is on for a bot at Full and off at every other level, read live, so it follows the level. One
the person has set stays as they set it. Kip has "Never spend money" and "Never delete for good" in his own Settings
(services/kip_settings.py): for him those two are the same switches, kept there, so nothing holds him that no screen shows.
`read` and `write` are the only doors to the stored value: the routes, the bot's Access page (its one screen,
static/js/botsPageAccess.js) and the settings a chat may change (services/settings_catalog.py, always the person's own
approval card) use them.

`denial` is called inside the one gate (core/permissions.py ceiling_denial and gate_bot_call), before the level is
judged. A switch that is on takes away this block and nothing else: the level, the Full table, outside-content rules,
spend limits and quiet hours are all judged after it. A call that cannot be told apart from a public post counts as
one, and nothing in a call's own arguments can make it private except the person it is sent to.
"""
import logging
import re
from dataclasses import replace
from typing import Optional

FEATURE = "bot_outward_switches"
KIPS = {"spend": "never_spend", "delete": "never_delete"}
KEYS = ("post", "spend", "delete")
LABELS = {"post": "Post publicly", "spend": "Spend money", "delete": "Delete for good"}


def on() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


# -- the stored choice -------------------------------------------------------------------------------------------

def _chosen(bot: dict) -> dict:
    stored = bot.get("outward_switches")
    return {key: stored[key] for key in KEYS if isinstance(stored.get(key), bool)} if isinstance(stored, dict) else {}


def at_full(bot_id: str) -> bool:
    """The bot's own level in force, not one conversation's; or Kip while his full access makes him act at Full."""
    from core import bot_policy, full_autonomy
    policy = bot_policy.effective_policy(bot_id)
    return policy.mode == "full" or full_autonomy.applies(bot_id, policy)


def _bot(bot_id: str, owner: Optional[str]) -> dict:
    from services.agent_service import agent_service
    bot = agent_service.get(bot_id)
    if bot is None or (owner and bot.get("owner_user") not in (None, owner)):
        raise KeyError(bot_id)
    return bot


def _kips_own(bot_id: str) -> dict:
    """Kip's two from his own Settings, or {} for every other bot."""
    from services import kip_settings
    if not kip_settings.enabled() or not kip_settings._is_kip(bot_id):
        return {}
    held = kip_settings.safety()
    return {key: not held[name] for key, name in KIPS.items()}


def read(bot_id: str, owner: Optional[str] = None) -> dict:
    """{"switches": {post, spend, delete: bool}, "chosen": the ones that do not simply follow the level}."""
    chosen = {**_chosen(_bot(bot_id, owner)), **_kips_own(bot_id)}
    start = at_full(bot_id) if len(chosen) < len(KEYS) else False
    return {"switches": {key: chosen.get(key, start) for key in KEYS}, "chosen": [key for key in KEYS if key in chosen]}


def write(bot_id: str, changes: dict, owner: Optional[str] = None) -> dict:
    """The person's change. Only the switches named become their choice; the others go on following the level."""
    if not on():
        raise ValueError("Outward switches are not available on this Kairos.")
    if not isinstance(changes, dict) or not changes or set(changes) - set(KEYS) or any(not isinstance(v, bool) for v in changes.values()):
        raise ValueError("Choose post, spend or delete, each on or off.")
    _bot(bot_id, owner)
    if own := {KIPS[key]: not changes[key] for key in KIPS if key in changes and _kips_own(bot_id)}:
        from services import kip_settings
        kip_settings.save_safety(own)
        changes = {key: value for key, value in changes.items() if key not in KIPS}
    if changes:
        from services.agent_service import agent_service

        def apply(record):
            record["outward_switches"] = {**_chosen(record), **changes}
        agent_service.mutate_bot(bot_id, apply)
    return read(bot_id, owner)


# -- what a call is ----------------------------------------------------------------------------------------------

def _set(words: str) -> frozenset:
    return frozenset(words.split())


# Verbs that can stand in a reading call's name as nouns: get_post, list_replies, read_comment, search_orders.
_NOUNS = _set("post reply comment share label tag mark star fork commit vote merge import call transfer book schedule edit "
              "build make open close move copy save start stop")
_DELETES = _set("delete destroy purge purges expunge wipe erase shred obliterate truncate drop discard clear empty")
_TAKES_DOWN = _DELETES | _set("remove trash archive unpublish unpost unshare revoke cancel")
_KEPT = _set("trash archive archived bin recycle")
_LABELS = _set("label labels tag tags star reaction reactions")

# Public by the word itself, whatever the app.
_PUBLISHES = _set("publish tweet retweet repost toot skeet broadcast announce")
_GOES_LIVE = _set("deploy deployment deployments redeploy promote")      # a site or an app, public unless something says otherwise
# Apps where writing is posting, and the few writes there that post nothing.
_SOCIAL = _set("twitter linkedin facebook instagram tiktok youtube reddit mastodon bluesky pinterest tumblr substack wordpress "
               "hashnode producthunt hackernews hootsuite typefully quora")
_SOCIAL_SERVER = _SOCIAL | _set("x threads medium ghost buffer blog blogger dev")      # words too common to read in a tool's own name
_DIRECT = _set("dm dms direct message messages inbox")
_NOT_A_POST = _set("like unlike follow unfollow bookmark mute unmute block unblock mark hide label save login")
_POST_WORDS = _set("post posts tweet share comment comments publish story reel page timeline status feed")
# Apps whose messages reach the people in them: email, texts and team chat.
_MESSAGING = _set("gmail outlook mail email smtp sendgrid mailgun mailchimp klaviyo slack whatsapp imessage sms twilio mattermost "
                  "intercom zendesk freshdesk")
_MESSAGING_SERVER = _MESSAGING | _set("messages signal messenger matrix teams resend postmark")
# Apps where a comment or a share stays with the people of a workspace.
_WORKSPACE = _set("atlassian jira confluence notion asana monday clickup todoist trello airtable figma miro canva basecamp "
                  "hubspot salesforce attio dropbox sentry sharepoint onedrive gdrive drive docs sheets calendar")
_WORKSPACE_SERVER = _WORKSPACE | _set("google microsoft linear close craft box")
_MESSAGE_WORDS = _set("dm dms direct reply forward message messages text sms email mail invite notify ring dial call invoice invoices")
# Chat apps with public rooms as well as private ones.
_OPEN_CHAT = _set("discord telegram")
# Code hosts: whether the repository is public is not in the call.
_CODE_HOST = _set("github gitlab bitbucket gitea codeberg gist")
_CODE_POSTS = _set("issue issues comment pr pull release gist discussion review wiki")
_CODE_QUIET = _set("merge close reopen assign label labels lock unlock")
# A tool that runs whatever operation its arguments name, and where they name it.
_GENERIC = _set("execute run call invoke perform do write tool tools action actions api request operation method destructive")
_NAMED_IN = ("name", "operation", "operation_name", "action", "action_name", "tool", "tool_name", "method", "endpoint")

# Kairos's own tools that post for the person.
_OWN_PUBLISH = _set("content_studio_publish_youtube content_studio_publish_instagram")

_PUBLISH_COMMAND = re.compile(
    r"\b(npm|pnpm|yarn|bun|cargo|poetry|flit|hatch|uv)\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+push\b|"
    r"\bgh\s+(release|gist|issue|pr|discussion)\s+(create|comment|review|edit)\b|\bgh\s+repo\s+(create|edit)\b.*--(public\b|visibility[\s=]+public)", re.I)
_SQL_DELETES = re.compile(r"\b(drop|truncate)\s+(table|database|schema|view|column)\b|\btruncate\s+\w|\bdelete\s+from\b", re.I)
_WIPES_DISK = re.compile(r"\bmkfs\b|\bformat\s+[a-z]:|\bdd\s+if=", re.I)
_PYTHON_DEL = re.compile(r"(?m)^\s*del\s+[A-Za-z_][\w.\[\]'\", ]*$")


def _server(server_id: str, tool: str) -> set:
    """The words of the connector's own name: its record's, or the one in the tool's name when it has none. Written
    both ways, so YouTube is youtube too."""
    from core import bot_tool_catalog as catalog
    row = catalog.server(server_id)
    parts = tool.split("__")
    name = f"{(row or {}).get('name') or server_id} {parts[1] if tool.startswith('mcp__') and len(parts) > 2 else ''}"
    return set(re.findall(r"[a-z0-9]+", name.lower())) | set(catalog.tokens(name))


def _generic(own: str, tool: str, server_id: str) -> bool:
    from core import bot_tool_catalog as catalog
    return set(catalog.tokens(own)) <= _GENERIC | _server(server_id, tool)


def _deletes_rows(facts) -> bool:
    """A database statement handed to a connector that drops or deletes."""
    from core import bot_tool_catalog as catalog
    if facts.mcp is None:
        return False
    database = set(catalog.tokens(facts.mcp[1])) & {"sql", "query", "migration", "database", "db", "statement"}
    return any(isinstance(value, str) and _SQL_DELETES.search(value) for key, value in facts.args.items()
               if key == "sql" or database and key in ("query", "statement", "command"))


def _facts(tool: str, args: dict, mcp: Optional[tuple]):
    from core import bot_policy, bot_tool_catalog as catalog, full_autonomy, google_chat_tools, microsoft_chat_tools
    name = catalog.canonical(tool) if isinstance(tool, str) else str(tool)
    if mcp is None and name.startswith("mcp__") and not name.startswith(catalog.PROXY_PREFIX) and name.count("__") >= 2:
        _, server, own = name.split("__", 2)
        mcp = (server, own)
    if mcp is None and isinstance(args.get("action"), str) and re.fullmatch(r"(google|microsoft)_[a-z]+", name):
        name = (google_chat_tools.always_ask_name(name, args) or microsoft_chat_tools.always_ask_name(name, args)
                or f"{name}_{args['action']}")          # the one name its handler asks under
    op = bot_policy.classify(name, args, mcp)
    if mcp is not None:
        named = [args[key] for key in _NAMED_IN if isinstance(args.get(key), str)] if _generic(mcp[1], str(tool), mcp[0]) else []
        op = replace(op, tool=mcp[1], label=" ".join(named))    # the app's own name says nothing about the action
    return full_autonomy.Facts(bot_id="", op=op, args=args, mcp=mcp), (_server(mcp[0], str(tool)) if mcp else set())


def _reads(facts, server: set) -> bool:
    """A looking call. `get_post` and `list_replies` are, though the gate reads their names as sends."""
    from core import bot_policy, bot_tool_catalog as catalog
    words = catalog.tokens(facts.mcp[1] if facts.mcp else facts.op.tool)
    apps = _SOCIAL | _MESSAGING | _WORKSPACE | _CODE_HOST | server
    while len(words) > 1 and words[0] in apps:
        words = words[1:]                   # linkedin_get_post
    acts = set(words[1:]) & ((catalog.WRITE_VERBS - _NOUNS) | _DELETES | _PUBLISHES - {"tweet", "retweet", "repost"})
    opens = bool(words) and words[0] in catalog.READ_VERBS and not acts
    if facts.mcp is None:
        return facts.op.kind == bot_policy.READ
    effect, source = catalog.mcp_effect(*facts.mcp)
    if source == "declared":
        return effect == catalog.READ
    return opens or facts.op.kind == bot_policy.READ and not set(words) & (_DELETES | _PUBLISHES)


def _deletes_for_good(facts) -> bool:
    from core import bot_policy, bot_tool_catalog as catalog, full_autonomy
    op = facts.op
    if op.kind == bot_policy.EXECUTE:
        code = _PYTHON_DEL.sub("", str(facts.args.get("code") or ""))
        text = f"{op.command or ''}\n{code}"
        return bool(full_autonomy._DELETE_COMMAND.search(text) or _WIPES_DISK.search(text))
    if full_autonomy._nothing_kept(facts) or facts.mcp and "destructive" in catalog.tokens(facts.mcp[1]):
        return True
    if facts.mcp is None and (op.tool in full_autonomy.RECOVERABLE or op.tool in full_autonomy.CANCELS):
        return False        # a meeting its guests lose always asks instead, at every level
    words = full_autonomy._words(facts)
    if not (op.destructive or words & _DELETES) or words & _KEPT:
        return False
    return not (words & _LABELS and full_autonomy._names_an_item(facts))    # a label comes off one item: put it back


def _posts_publicly(facts, app: set, known: bool) -> bool:
    """`known`: the call is already told to be a payment or a delete, so an unknown verb is not a riddle."""
    from core import bot_policy as p, bot_tool_catalog as catalog, full_autonomy, send_rules
    op, args = facts.op, facts.args
    if op.kind == p.EXECUTE:
        return bool(_PUBLISH_COMMAND.search(op.command or ""))
    if op.kind == p.DRAFT:
        return False
    words = full_autonomy._words(facts)
    outside = facts.mcp is not None or op.tool in full_autonomy.BRIDGES or op.tool.startswith(catalog.PROXY_PREFIX)
    if not outside:
        if op.tool in _OWN_PUBLISH:
            return True
        if op.tool == "google_forms_publish":
            return args.get("published") is not False
        if op.scope != "external" and op.kind != p.OPAQUE:
            return False                    # it changes something inside Kairos
        if (full_autonomy._only_the_person(facts) or op.tool in full_autonomy._STAYS_HERE | p.CONTENT_STUDIO_INTERNAL_TOOLS
                or op.tool.startswith("content_studio_") or op.tool in send_rules.EMAIL_TOOLS | send_rules.TEXT_TOOLS):
            return False
        if op.tool.startswith(("google_", "microsoft_")):
            return full_autonomy._public(args)
        if op.kind != p.OPAQUE:
            return bool(words & (_PUBLISHES | {"post", "comment"})) or full_autonomy._public(args)
    if words & _TAKES_DOWN:
        return False
    social = bool(words & _SOCIAL or app & _SOCIAL_SERVER)
    if social:
        if words & _DIRECT and not words & _POST_WORDS:
            return False
        return not words & _NOT_A_POST      # a reply here is as public as a post
    if (words | app) & _OPEN_CHAT:          # a public channel looks like a private one from here
        return not (words & {"dm", "dms", "direct"} or any(args.get(key) for key in ("user_id", "user", "recipient_id"))
                    or "telegram" in words | app and str(args.get("chat_id") or "").isdigit())     # a person's chat has a positive id
    if words & _MESSAGING or app & _MESSAGING_SERVER:
        return bool(words & {"publish", "tweet"}) or full_autonomy._public(args)
    if words & (_PUBLISHES | _GOES_LIVE) or full_autonomy._public(args):
        return True
    if (words | app) & _CODE_HOST and words & _CODE_POSTS:
        return not words & _CODE_QUIET
    if words & {"share", "shared"}:
        return not any(send_rules._recipients(args))        # to someone it names, or it cannot be told
    if app & _WORKSPACE_SERVER:
        return False
    if words & _WORKSPACE:
        return op.kind == p.OPAQUE and not known
    if facts.mcp and not op.label and set(catalog.tokens(facts.mcp[1])) <= _GENERIC | app:
        return not known                    # it runs something it does not name
    if words & {"post", "comment", "review"} and op.kind != p.READ:
        return True
    if words & _MESSAGE_WORDS:
        return False
    if "send" in words:
        return not any(send_rules._recipients(args))
    return op.kind == p.OPAQUE and not known


def kinds(tool: str, args=None, mcp: Optional[tuple] = None) -> frozenset:
    """Which switches a call falls under."""
    from core import bot_policy, full_autonomy
    args = args if isinstance(args, dict) else {}
    try:
        facts, server = _facts(tool, args, mcp)
        rows = _deletes_rows(facts)
        if not rows and _reads(facts, server):
            return frozenset()
        found = {"delete"} if rows or _deletes_for_good(facts) else set()
        if facts.op.kind != bot_policy.DRAFT and full_autonomy._money(facts):
            found.add("spend")
        if _posts_publicly(facts, server, bool(found)):
            found.add("post")
        return frozenset(found)
    except Exception:
        logging.getLogger(__name__).exception("a call could not be classified; every outward switch holds it")
        return frozenset(KEYS)


_DOING = {"post": "post publicly", "spend": "spend money", "delete": "delete anything for good"}


def told(bot_id: str) -> str:
    """The sentence the bot itself gets: what is switched off for it, or "" when nothing is."""
    if not on():
        return ""
    try:
        switches = read(bot_id)["switches"]
    except KeyError:
        return ""
    off = [_DOING[key] for key in KEYS if not switches[key]]
    if not off:
        return ""
    names = off[0] if len(off) == 1 else f"{', '.join(off[:-1])} or {off[-1]}"
    return (f" You may not {names}: the person has that switched off for you, so it is refused, not asked. Do not try it; "
            "say what you would have done.")


def denial(bot_id: Optional[str], tool: str, args=None, mcp: Optional[tuple] = None) -> Optional[str]:
    if not bot_id or not on():
        return None
    held = kinds(tool, args, mcp)
    if not held:
        return None
    try:
        switches = read(bot_id)["switches"]
    except KeyError:
        return None         # no such bot: the grant ceiling answers
    off = next((key for key in KEYS if key in held and not switches[key]), None)
    if off is None:
        return None
    if _kips_own(bot_id):
        from services.front_desk import called
        return f"{LABELS[off]} is off for {called()}. The person can change that in {called()}'s Settings, under Safety."
    return f"{LABELS[off]} is off for this bot. The person can allow it on the bot's Access page, under Outward actions."
