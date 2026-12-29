"""One catalogue of the settings a person may change by asking in a chat (host feature `settings_from_chat`).

Each entry names one control of the Settings window and changes it the way that page does: `write` calls the page's own
route handler (routes/...), with its own body model and checks, for the trusted owner the caller passes in. Nothing here
decides who may ask; services/chat_settings.py does. Kinds:

- everyday  changes at once, with a receipt and Undo. `own_chat`: never from a run nobody is watching, because it starts or
            stops a bot, silences alerts, or shares what was private.
- safety    safety, spending, permissions, night hours, posting, and anything that deletes kept data: one approval card
            every time, at every level, and never from a run nobody is watching.
            An everyday setting asks the same way for a value that can start a bill (`paid`, `starts_cost`).
- device    kept by each window on its own device (static/js/deviceSettings.js): the open window changes it.
- page      passwords, keys, accounts, and lists with a page of their own: a chat only opens the page.

`here` marks a setting whose route only answers on this computer: its card is pressed here, and that press is the
approval. scripts/test_settings_catalog.py checks every entry against the real app's routes, and fails when a Settings
page makes a request, or a request takes a field, that no entry covers.
"""
from __future__ import annotations

import asyncio
import importlib
import inspect
import re
import typing
from dataclasses import dataclass, field
from typing import Any, Optional

EVERYDAY, SAFETY, DEVICE, PAGE = "everyday", "safety", "device", "page"
KINDS = (EVERYDAY, SAFETY, DEVICE, PAGE)
_TIME = re.compile(r"([01]\d|2[0-3]):[0-5]\d")


class Refused(ValueError):
    """Not changed, with the reason in plain words."""


class PageRefused(Refused):
    """Refused by the page's own route: its words can name what someone else wrote."""


@dataclass(frozen=True)
class Setting:
    id: str
    label: str
    page: str                      # the Settings section it lives on (static/js/views/settings.js SECTION_GROUPS)
    kind: str
    type: str = ""                 # bool, choice, int, number, text, time, list
    words: str = ""                # what a person might call it
    choices: tuple = ()
    low: Optional[float] = None
    high: Optional[float] = None
    nullable: bool = False
    admin: bool = False
    here: bool = False
    paid: tuple = ()               # the values that can start a bill: choosing one asks every time
    paid_note: str = ""            # who bills, in one plain sentence, on that card
    gone_with: str = ""            # the host feature that takes this control off its page
    per_bot: bool = False
    get: str = ""                  # "module:handler", the page's own read
    at: str = ""                   # where the value is in what it answers
    put: str = ""                  # "module:handler", the page's own change
    set: str = ""                  # the body field, dotted for one inside another
    place: str = ""                # the page a person finds it on, when that is not a Settings section
    turn: str = ""                 # "module:function"(bot_id, user, value) -> what the body field takes for this value
    clean: str = ""                # "module:function" that writes a value out in full (names it means), or refuses it
    keep: dict = field(default_factory=dict)   # body field -> where its current value is: sent back unchanged
    fixed: dict = field(default_factory=dict)  # body fields that never vary
    covers: tuple = ()             # page entries: the requests they stand for
    help: str = ""
    named: str = ""                # a bot's setting by its own name: "Models {bot} may use"; else its label, then the bot
    page_only: tuple = ()          # values its page offers and a chat does not set, Undo included
    own_chat: bool = False         # everyday, but never from a run nobody is watching
    people: bool = False           # holds other people's names or addresses: a run nobody is watching is not told them
    asks: str = ""                 # "module:function"(bot, before, after) -> {ask, why, did}: a card's own question for it

    @property
    def body_fields(self) -> set:
        return {name.split(".")[0] for name in ([self.set] if self.set else []) + list(self.keep) + list(self.fixed)}


# What each Settings page calls a value, where that is more than its own word with a capital (a chat's card says the same;
# scripts/test_settings_catalog.py finds each one in the page's source).
_DAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_NAMES = {
    "design_model": {"chat": "The chat's model"},
    "reach_quiet_days": dict(enumerate(_DAY_NAMES)),
    "voice_choice": {"kairos": "Kairos Voice", "gpt_live": "GPT-Live", "elevenlabs": "ElevenLabs", "compatible": "Voice server on this computer"},
    "voice_quality": {"standard": "Standard (Kokoro)", "hd": "HD (NVIDIA)"},
    "bot_room_capture": {"off": "Never", "ask": "Ask me first", "on": "Always"},
    "computer_steps_days": {0: "Do not keep them", 1: "For 1 day", 7: "For 7 days", 30: "For 30 days"},
    "phone_notices": {"default": "On", "off": "Off"},
    "look.mode": {"default": "Kairos", "shader": "Flow", "glass": "Liquid glass"},
    "look.kip": {"flat": "Soft light", "soft3d": "Soft 3D", "fluffy": "Fluffy 3D", "retro": "Retro 2D"},
    "look.backgroundEffect": {"halftone": "Halftone dots", "ascii": "ASCII"},
    "look.homeScene": {"figure": "The Figure", "threshold": "The Threshold", "vigil": "The Vigil", "first-wind": "First Wind"},
    "look.artLook": {"original": "As made", "dots": "Halftone dots", "ascii": "ASCII", "dither": "Dithered"},
    "layout.tabStyle": {"t1": "Tabs in the bar", "t3": "Tab count and shelf"},
    "call.captionSize": {"small": "Small text", "medium": "Medium text", "large": "Large text"},
    "call.keepDays": {"": "Until I delete it", "30": "30 days", "7": "7 days"},
    "bot_call_mode": {"turns": "Same as Settings"},
    "bot_keep_warm": {"follow": "Follow default"},
    "kip_watch_cadence": {"live": "As things happen", "hourly": "Every hour", "morning": "Morning note only"},
    "kip_rule_spend_money": {"auto": "Auto"}, "kip_rule_delete_forever": {"auto": "Auto"},
    "bots.sendKey": {"shift-enter": "Shift + Enter", "mod-enter": "Ctrl or Cmd + Enter"},
}


def names_of(ident: str) -> dict:
    from core import reach_me
    if ident == "reach_message_order":
        return reach_me.MESSAGE_LABELS
    return reach_me.CALL_LABELS if ident in ("reach_call_order", "ring_preference") else _NAMES.get(ident, {})


def words_of(entry: "Setting", value) -> str:
    """A value the way its Settings page shows it: On, Detailed, Halftone dots."""
    if isinstance(value, bool):
        return "On" if value else "Off"
    if isinstance(value, list):
        text = ", ".join(words_of(entry, one) for one in value) or "None"
    elif value in entry.choices + entry.page_only:
        text = names_of(entry.id).get(value) or str(value)[:1].upper() + str(value)[1:]
    elif value is None or value == "":
        text = "None"
    else:
        text = {"off": "Off"}.get(value, str(value)) if entry.id == "helper_endpoint_id" else str(value)
    return text if len(text) <= 300 else text[:297] + "..."


def _and(names: list) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def name_of(entry: "Setting", bot: str = "") -> str:
    return entry.named.format(bot=bot) if entry.named and bot else f"{entry.label}, {bot}" if bot else entry.label


def in_words(entry: "Setting", bot: str, before, after) -> dict:
    """One change as a person reads it: `ask` the card's question, `why` what goes with it (a whole list once, as it will be),
    `did` the line on the receipt ("" when it reads "from this to that"). Never a setting's id."""
    if not isinstance(after, list) or not isinstance(before, list):
        said = {"ask": f"Change {entry.label}{f' for {bot}' if bot else ''} to {words_of(entry, after)}",
                "why": "" if entry.kind == DEVICE else f"Now: {words_of(entry, before)}.", "did": ""}
        return {**said, **(handler(entry.asks)(bot, before, after) if entry.asks else {})}
    more, less = [words_of(entry, v) for v in after if v not in before], [words_of(entry, v) for v in before if v not in after]
    said = {"ask": f"Change {name_of(entry, bot)}?", "why": " ".join(f"{word}: {', '.join(rows)}." for word, rows in (("Adds", more), ("Takes out", less)) if rows),
            "did": ". ".join(f"{word} {', '.join(rows)}" for word, rows in (("Added", more), ("Took out", less)) if rows) or f"New order: {words_of(entry, after)}"}
    if entry.asks:
        said.update(handler(entry.asks)(bot, before, after))
    said["why"] = f"{said['why']} The list after: {words_of(entry, after)}.".strip()
    return said


def ask_bot_on(bot: str, before, after) -> dict:
    return {"ask": f"Turn {bot} {'on' if after else 'off'}?"}


def ask_picks(bot: str, before, after) -> dict:
    return {"ask": f"Let {bot} pick a model for each job?" if after else f"Stop {bot} picking a model for each job?"}


def ask_models(bot: str, before: list, after: list) -> dict:
    more, less = [m for m in after if m not in before], [m for m in before if m not in after]
    first = after[0] if after[:1] != before[:1] else ""
    ask = (f"Let {bot} use {_and(more)}, and no longer {_and(less)}?" if more and less else f"Let {bot} also use {_and(more)}?" if more
           else f"Stop {bot} using {_and(less)}?" if less else f"Make {first} {bot}'s default model?" if first else f"Change the order of the models {bot} may use?")
    return {"ask": ask, "why": f"The default becomes {first}." if first and (more or less) else "",
            **({"did": f"The default is now {first}"} if first and not (more or less) else {})}


def ask_credit_apps(bot: str, before: list, after: list) -> dict:
    more, less = [a for a in after if a not in before], [a for a in before if a not in after]
    on, off = f"Ask you every time in {_and(more)}, because {'it costs' if len(more) == 1 else 'they cost'} credits?" if more else "", f"Stop asking you every time in {_and(less)}?" if less else ""
    return {"ask": f"{on} {off}".strip() or "Change the order of the apps that cost credits?",
            "why": f"What you set to Allowed in {_and(less)} may run without asking again, though you said that it costs credits." if less else ""}


def ask_good_for(bot: str, before: list, after: list) -> dict:
    was = {name: good for name, _, good in (line.rpartition(": ") for line in before)}
    new = [(name, good) for name, _, good in (line.rpartition(": ") for line in after) if was.get(name) != good]
    did = ", ".join(f"{name}: {good}" for name, good in new)
    if len(new) != 1:
        return {"ask": f"Change what {bot}'s models are for?", "why": f"{did}.", "did": did}
    return {"ask": f"Let {bot} use {new[0][0]} for {new[0][1]} work?", "why": f"It is for {was[new[0][0]]} work now." if new[0][0] in was else "", "did": did}


_S = "routes.settings_routes:"
_READ = dict(get=_S + "get_settings")
_REACH = dict(page="reach-me", get="routes.reach_me_routes:get_reach_me", put="routes.reach_me_routes:save_reach_me")
_QUIET = dict(_REACH, kind=SAFETY, keep={"quiet": "quiet"})
_LIVE = dict(page="bot-voice", kind=EVERYDAY, get="routes.bot_voice_routes:settings", put="routes.bot_voice_routes:put_settings",
             keep={"voice": "voice", "read_typed": "read_typed", "idle_minutes": "idle_minutes"})
_VOICE = dict(page="speech", kind=EVERYDAY, type="choice", get="routes.voice_engine_routes:state")
_SEND = dict(page="safety", kind=SAFETY, get="routes.safety_routes:get_send_rules", put="routes.safety_routes:put_send_rules")
_SAFE = dict(page="safety", kind=SAFETY, get="routes.safety_routes:get_safety")
_COMPUTER = dict(page="computer-use", kind=SAFETY, type="bool", admin=True, here=True, put=_S + "set_computer_use", **_READ,
                 keep={k: f"computer_use.{k}?" for k in ("enabled", "allow_non_admins", "allow_reactions", "desktop")})
_LIMITS = dict(page="bot-computers", kind=EVERYDAY, type="int", admin=True, get="routes.bot_workbench_routes:computers",
               put="routes.bot_workbench_routes:computer_settings",
               keep={"max_running": "settings.max_running", "idle_minutes": "settings.idle_minutes"})
_BUDGET = dict(page="bot-usage", kind=SAFETY, get="routes.bot_usage_routes:budget", put="routes.bot_usage_routes:save_budget",
               keep={"monthly_usd": "monthly_usd", "warn_percent": "warn_percent"})
_KEPT = dict(page="bot-housekeeping", kind=SAFETY, get="routes.bot_usage_routes:housekeeping", put="routes.bot_usage_routes:save_housekeeping",
             keep={"event_retention_days": "event_retention_days", "event_size_cap_mb": "event_size_cap_mb"},
             help="Lowering it deletes older run details, which Undo cannot bring back.")
_PHONE = dict(page="phone", kind=SAFETY, get="routes.phone_routes:get_connection", put="routes.phone_routes:save_connection")
_BACKUP = dict(page="reach-me", kind=SAFETY, here=True, get="routes.watchdog_routes:get_backup", put="routes.watchdog_routes:put_backup",
               keep={"email": "email", "after_minutes": "after_minutes"})
_MEMORY = dict(page="bot-keys", kind=EVERYDAY, get="routes.bot_connections_routes:get_resource_settings",
               put="routes.bot_connections_routes:patch_resource_settings")
_SWITCH = dict(page="bots", kind=SAFETY, type="bool", per_bot=True, place="the bot's Access page", get="services.settings_catalog:bot_switches",
               put="routes.bot_gaps_routes:put_switches")
_MODELS = dict(page="bots", kind=SAFETY, per_bot=True, get="services.settings_catalog:bot_models", put="routes.bot_model_routes:put_settings")
# A bot's own page and Kip's own page. Their settings are not in the Settings window; "bots" is the section nearest to them.
_MINE = "services.settings_catalog:"
_ITS_PAGE = dict(page="bots", per_bot=True, place="the bot's Access page")
_BOT = dict(_ITS_PAGE, get=_MINE + "bot_settings", put="routes.agent_routes:update_agent")
_KIPS = dict(page="bots", place="Kip's page")
_RULE = dict(_KIPS, kind=SAFETY, type="choice", get=_MINE + "kip_rules", put="routes.front_desk_watch_routes:patch_rules",
             help="Kip's own rules count while his approvals are set to Custom.")
_NOT_ALONE = ("spend_money", "delete_forever")     # a chat never lets him do these without asking
_KIP_SAFE = dict(_KIPS, kind=SAFETY, type="bool", get=_MINE + "kip_safety", put="routes.front_desk_watch_routes:patch_safety")
_KIP_WATCH = dict(_KIPS, kind=EVERYDAY, get=_MINE + "kip_watch", put="routes.front_desk_watch_routes:settings")
_KIP_REACH = dict(_KIPS, kind=SAFETY, type="bool", get=_MINE + "kip_contact", put="routes.front_desk_watch_routes:kip_contact_rules_save")
_KIP_RULES = (("read_files", "reading files"), ("edit_files", "editing files"), ("run_commands", "running commands"), ("browse_web", "browsing the web"),
              ("use_computer", "using its computer"), ("send_messages", "sending messages"), ("spend_money", "spending money"),
              ("delete_forever", "deleting for good"))
_DAYS = "Days as numbers, 0 is Monday and 6 is Sunday."


_PHONE_BILL = "Your phone service bills each one."


def _build() -> tuple:
    from core import reach_me
    from core.auth import ACCOUNT_COLORS
    calls, messages = tuple(reach_me.CALL_CHANNELS), tuple(reach_me.MESSAGE_CHANNELS)
    S = Setting
    return (
        # -- models and connections ------------------------------------------------------------------------------------
        S("chat_reply_style", "Reply length", "added-models", EVERYDAY, "choice", "short long answers brief detailed", ("direct", "detailed"),
          at="chat_reply_style", put=_S + "set_reply_style", set="style", **_READ),
        S("design_model", "Design model", "added-models", EVERYDAY, "choice", "designing strongest model", ("chat", "strongest"),
          at="design_model", put=_S + "set_design_model", set="mode", **_READ),
        S("auto_compact", "Compact chats", "added-models", EVERYDAY, "bool", "compaction summarise long chats",
          at="auto_compact", put=_S + "set_auto_compact", set="enabled", **_READ),
        S("auto_compact_tokens", "Compact at", "added-models", EVERYDAY, "int", "compaction token limit", low=100_000, high=1_000_000,
          nullable=True, at="auto_compact_tokens", put=_S + "set_auto_compact", set="tokens", help="None means no limit.", **_READ),
        S("helper_endpoint_id", "Helpers model", "added-models", EVERYDAY, "text", "helper model", nullable=True, here=True,
          at="helper_endpoint_id", put=_S + "set_helpers", set="endpoint_id",
          help='A local or API model\'s id, "off", or none for the first local model.',
          paid_note="Helpers on an API model use that account's credit each time they run.", **_READ),
        S("ring_preference", "When a bot calls you", "reach-me", EVERYDAY, "choice", "ring call first way", calls,
          paid=("phone",), paid_note=_PHONE_BILL, at="ring_preference", put=_S + "set_ring_preference", set="preference", **_READ),
        # -- being reached ---------------------------------------------------------------------------------------------
        S("reach_message_order", "Where bots message you, in order", kind=EVERYDAY, type="list", words="message channels telegram discord text order",
          choices=messages, paid=("sms",), paid_note=_PHONE_BILL, at="message", set="message", own_chat=True, **_REACH),
        S("reach_call_order", "How bots call you, in order", kind=EVERYDAY, type="list", words="call channels phone order", choices=calls,
          paid=("phone",), paid_note=_PHONE_BILL, at="call", set="call", own_chat=True, **_REACH),
        S("reach_paused", "Stop bots from reaching you", kind=EVERYDAY, type="bool", words="stop pause do not disturb mute bots",
          at="paused?", set="paused", own_chat=True, **{**_REACH, "put": "routes.reach_me_routes:pause_reach_me"}),
        S("reach_quiet", "Quiet hours", type="bool", words="night hours do not disturb sleep", at="quiet.enabled", set="quiet.enabled", **_QUIET),
        S("reach_quiet_start", "Quiet hours start", type="time", words="night hours sleep", at="quiet.start", set="quiet.start", **_QUIET),
        S("reach_quiet_end", "Quiet hours end", type="time", words="night hours morning", at="quiet.end", set="quiet.end", **_QUIET),
        S("reach_quiet_days", "Quiet hours days", type="list", words="night hours weekend", choices=tuple(range(7)), at="quiet.days",
          set="quiet.days", help=_DAYS, **_QUIET),
        S("reach_quiet_reminders", "Reminders come through quiet hours", type="bool", words="night hours", at="quiet.through.reminders",
          set="quiet.through.reminders", **_QUIET),
        S("reach_quiet_needs", "A bot that needs you comes through quiet hours", type="bool", words="night hours", at="quiet.through.needs",
          set="quiet.through.needs", **_QUIET),
        S("reach_quiet_calls", "Calls come through quiet hours", type="bool", words="night hours ring", at="quiet.through.calls",
          set="quiet.through.calls", **_QUIET),
        S("watch_backup_email", "Backup contact's email", type="text", people=True, words="watchdog alert contact", at="email", set="email", **_BACKUP),
        S("watch_backup_minutes", "Tell the backup contact after", type="int", words="watchdog alert minutes", at="after_minutes",
          set="after_minutes", help="Minutes.", **_BACKUP),
        S("bot_watch_role", "May read the automation status", "reach-me", SAFETY, "choice", "watchdog role manager security",
          ("manager", "security"), nullable=True, here=True, per_bot=True, get="routes.watchdog_routes:get_roles", at="roles.{bot}?",
          put="routes.watchdog_routes:put_role", set="role"),
        # -- voice -----------------------------------------------------------------------------------------------------
        S("bot_call_voice", "Bot call voice", type="choice", words="live call voice", choices=("marin", "cedar", "coral", "sage"),
          at="voice", set="voice", **_LIVE),
        S("bot_call_read_typed", "Read typed replies", type="bool", words="live call speak typed", at="read_typed", set="read_typed", **_LIVE),
        S("bot_call_idle_minutes", "End an idle call after", type="int", words="live call idle minutes", at="idle_minutes",
          set="idle_minutes", help="Minutes.", **_LIVE),
        S("voice_choice", "Voice", words="speech engine elevenlabs gpt live", choices=("kairos", "gpt_live", "elevenlabs", "voicebox", "compatible"),
          paid=("gpt_live", "elevenlabs"), paid_note="It bills your own account with that service for what is spoken.",
          at="choice", put="routes.voice_engine_routes:choose", set="choice", **_VOICE),
        S("voice_quality", "Kairos voice quality", words="hd standard voice", choices=("standard", "hd"), at="quality",
          put="routes.voice_engine_routes:choose_quality", set="quality", **_VOICE),
        S("kairos_voice", "Kairos voice", words="speaker eve george", at="kairos.pocket.voice", put="routes.voice_engine_routes:pocket_choose_voice",
          choices=("eve", "azelma", "anna", "jane", "george", "michael", "stuart", "javert"), set="voice", **_VOICE),
        S("hd_voice", "HD voice", words="speaker iris ryan aiden", choices=("iris", "ryan", "aiden"), at="hd_voice",
          put="routes.voice_engine_routes:hd_choose_voice", set="voice", **_VOICE),
        # -- bots ------------------------------------------------------------------------------------------------------
        S("bot_post_publicly", "Post publicly", words="publish send share bot", at="switches.post", set="post", **_SWITCH),
        S("bot_spend_money", "Spend money", words="buy pay bot", at="switches.spend", set="spend", **_SWITCH),
        S("bot_delete_for_good", "Delete for good", words="remove erase bot", at="switches.delete", set="delete", **_SWITCH),
        S("bot_picks_model", "Pick a model for each job", type="bool", words="bot choose automatic model choice", at="on", set="on",
          help="Off, the bot uses its one model.", asks="services.settings_catalog:ask_picks", **_MODELS),
        S("bot_model_list", "Models the bot may use", type="list", words="bot allowed models add remove default list", at="models", set="models",
          clean="services.settings_catalog:clean_bot_models", help="The first is the default. A model on an API key is paid by use.",
          named="Models {bot} may use", asks="services.settings_catalog:ask_models", **_MODELS),
        S("bot_model_good_for", "What each of the bot's models is for", type="list", words="bot model quick everyday hard work", at="good_for",
          set="good_for", clean="services.settings_catalog:clean_bot_good_for", help="Each is for quick, everyday or hard work.",
          named="What {bot}'s models are for", asks="services.settings_catalog:ask_good_for", **_MODELS),
        # -- connected apps ----------------------------------------------------------------------------------------------
        S("apps_that_cost_credits", "Apps that cost credits: ask every time", "connections", SAFETY, "list", here=True, words="connector connected app money spend mark paid price always ask",
          get=_MINE + "credit_apps", at="apps", put="routes.connectors_page_routes:set_credit_apps", set="apps", clean=_MINE + "clean_credit_apps",
          asks=_MINE + "ask_credit_apps", help="The apps the person marked, by name. An app that Kairos sees counting credits asks anyway and is not on it."),
        # One bot's own page (Kip's too: he is one of the bots a name can mean).
        S("bot_approvals", "Approvals", kind=SAFETY, type="choice", words="bot permission level full auto edits ask custom approve",
          choices=("ask", "edits", "auto", "full", "custom"), get=_MINE + "bot_level", at="bot_mode",
          put="routes.bot_approval_routes:set_mode", set="mode", clean=_MINE + "clean_bot_level",
          help="A chat only lowers it. Raising it is confirmed in the Kairos window on your computer.", **_ITS_PAGE),
        S("bot_asks_before_sending", "Ask before sending", kind=SAFETY, type="bool", words="bot outside messages email text send without asking",
          at="asks_before_sending", set="outbound", turn=_MINE + "turn_asks_before_sending", **_BOT),
        S("bot_sends_a_day", "Outside messages a day", kind=SAFETY, type="int", words="bot send limit cap email text", low=1, high=1000,
          at="outbound.daily_cap", set="outbound.daily_cap", **_BOT),
        S("bot_runs_a_day", "Runs a day", kind=SAFETY, type="int", words="bot limit daily work spend", low=1, high=200, at="daily_run_cap",
          set="daily_run_cap", **_BOT),
        S("bot_keep_signed_in", "Stay signed in", kind=SAFETY, type="bool", words="bot browser logins cookies", at="keep_signed_in",
          set="keep_signed_in", **_BOT),
        S("bot_on", "Turned on", kind=EVERYDAY, type="bool", words="bot turn off pause stop enable disable", at="enabled", set="enabled",
          own_chat=True, asks=_MINE + "ask_bot_on", **_BOT),
        S("bot_reply_style", "Reply style", kind=EVERYDAY, type="choice", words="bot conversational tone", choices=("default", "conversational"),
          at="reply_style", set="reply_style", **_BOT),
        S("bot_tells_me", "Tell me when it needs me", kind=EVERYDAY, type="bool", words="bot notifications alerts mute", at="notifications",
          set="notifications", own_chat=True, **_BOT),
        S("bot_speaks_replies", "Speak its replies", kind=EVERYDAY, type="bool", words="bot speak voice talk", at="speak_replies",
          set="speak_replies", paid=(True,), paid_note="Your Voice is ElevenLabs, which bills your own account there for each reply read aloud.", **_BOT),
        S("bot_call_mode", "Call mode", kind=EVERYDAY, type="choice", words="bot call voice realtime local", choices=("turns", "local", "realtime"),
          paid=("realtime",), paid_note="A realtime voice bills your own account with that service for each call.", at="call_mode", set="call_mode", **_BOT),
        S("bot_remembers", "Remember things", kind=EVERYDAY, type="bool", words="bot memory", at="memory_enabled", set="memory_enabled", **_BOT),
        S("bot_tidies_memory", "Keep its own notes tidy", kind=EVERYDAY, type="bool", words="bot memory upkeep", at="memory_upkeep", set="memory_upkeep", **_BOT),
        S("bot_keep_warm", "Keep warm", kind=EVERYDAY, type="choice", words="bot cache", choices=("follow", "on", "off"), at="cache_keep_warm",
          set="cache_keep_warm", paid=("on",), help="It works only with an API key. Follow default is off.",
          paid_note="After each reply it can send up to three small paid requests, about five minutes apart, when the bot runs on an API key. "
                    "The provider of that key bills them.", **_BOT),
        S("bot_learning", "Learning", kind=EVERYDAY, type="choice", words="bot know-how learns shares private", choices=("shared", "private", "off"),
          get="routes.know_how_routes:get_mode", at="mode", put="routes.know_how_routes:put_mode", set="mode", own_chat=True, **_ITS_PAGE),
        # Kip's page.
        S("kip_name", "Kip's name", kind=EVERYDAY, type="text", words="rename call him", get="routes.front_desk_routes:get_companion", at="name",
          put="routes.front_desk_routes:save_companion", set="name", **_KIPS),
        S("kip_full_access", "Kip's full access", kind=SAFETY, type="bool", page_only=(True,), words="kip permission chats settings reach", at="full_access",
          get="routes.front_desk_routes:get_companion", put="routes.front_desk_routes:save_companion", set="full_access",
          clean=_MINE + "clean_kip_full_access", help="A chat only turns it off. It is turned on again on Kip's page.", **_KIPS),
        *(S(f"kip_rule_{kind}", f"Kip's rule for {doing}", words="kip custom rule permission ask auto never", at=f"kinds.{kind}", set=f"kinds.{kind}",
            **(dict(_RULE, choices=("ask", "never"), page_only=("auto",), help="Kip's own rules count while his approvals are set to Custom. Auto is set on Kip's page.")
               if kind in _NOT_ALONE else dict(_RULE, choices=("ask", "auto", "never"))))
          for kind, doing in _KIP_RULES),
        S("kip_asks_before_sending", "Kip's switch “Ask before sending anything”", words="kip send mail email messages calls", at="ask_before_send",
          set="ask_before_send", **_KIP_SAFE),
        S("kip_never_spends", "Kip's switch “Never spend money”", words="kip buy pay", at="never_spend", set="never_spend",
          help="Off, he asks you first, unless his approvals are Custom and his own rule for spending is Auto.", **_KIP_SAFE),
        S("kip_never_deletes", "Kip's switch “Never delete for good”", words="kip remove erase", at="never_delete", set="never_delete",
          help="Off, he asks you first, unless his approvals are Custom and his own rule for deleting is Auto.", **_KIP_SAFE),
        S("kip_looks_for_ways", "Look for ways to help", type="bool", words="kip watch proactive suggestions", at="enabled", set="enabled",
          **{**_KIP_WATCH, "get": _MINE + "kip_watching"}),
        S("kip_watches_mail", "Kip watches mail", type="bool", words="email inbox proactive", at="sources.mail", set="sources.mail", **_KIP_WATCH),
        S("kip_watches_calendar", "Kip watches the calendar", type="bool", words="events meetings proactive", at="sources.calendar",
          set="sources.calendar", **_KIP_WATCH),
        S("kip_watches_files", "Kip watches files", type="bool", words="documents drive proactive", at="sources.files", set="sources.files", **_KIP_WATCH),
        S("kip_watch_cadence", "How often Kip looks", type="choice", words="watch hourly live morning", choices=("live", "hourly", "morning"),
          at="cadence", set="cadence", **_KIP_WATCH),
        S("kip_morning_note", "Kip's morning note", type="bool", words="daily brief", at="morning.on", set="morning_on", **_KIP_WATCH),
        S("kip_morning_time", "Kip's morning note comes at", type="time", words="daily brief time", at="morning.time", set="morning_time", **_KIP_WATCH),
        S("kip_private_texts", "Kip's private texts", words="sms reach me", at="rules.sms", set="sms",
          help="A text says only that something is ready. Your phone service bills each one.", **_KIP_REACH),
        S("kip_urgent_call", "Kip's one urgent call", words="phone ring reach me", at="rules.urgent_call", set="urgent_call",
          help="He calls once when an urgent text is not read. Your phone service bills it.", **_KIP_REACH),
        S("bot_tidy_time", "Bots tidy their memory at", type="time", words="memory tidy night", at="tidy_time", set="tidy_time", **_MEMORY),
        S("bot_capture_quiet_minutes", "Remember a chat after it is quiet for", type="int", words="memory capture minutes", low=1, high=60,
          at="capture_quiet_minutes", set="capture_quiet_minutes", help="Minutes.", **_MEMORY),
        S("bot_room_capture", "Remember room conversations", type="choice", words="memory rooms", choices=("off", "ask", "on"),
          at="room_capture", set="room_capture", help="Saved, but nothing uses it yet.", **_MEMORY),
        S("bot_timezone", "Bots' time zone", type="text", words="timezone clock", nullable=True, at="timezone", set="timezone", **_MEMORY),
        S("bot_max_running", "Bot computers running at once", words="limit computers", at="settings.max_running", set="max_running", **_LIMITS),
        S("bot_idle_minutes", "Bot computers sleep after", words="idle computers minutes", at="settings.idle_minutes", set="idle_minutes",
          help="Minutes.", **_LIMITS),
        S("bots_made_per_hour", "Bots a chat may make an hour", "safety", SAFETY, "int", "cap limit new bots", admin=True, here=True, low=1, high=50,
          get="routes.bot_manage_routes:get_cap", at="cap_per_hour", put="routes.bot_manage_routes:put_cap", set="cap_per_hour"),
        S("bot_monthly_cap", "Monthly spend cap", type="number", words="budget money cost usd limit", nullable=True, at="monthly_usd",
          set="monthly_usd", help="US dollars, or none for no cap.", **_BUDGET),
        S("bot_spend_warn", "Warn at this share of the cap", type="int", words="budget percent", low=1, high=100, at="warn_percent",
          set="warn_percent", help="Percent.", **_BUDGET),
        S("bot_details_days", "Keep run details for", type="int", words="retention housekeeping history", low=1, high=3650,
          at="event_retention_days", set="event_retention_days", **_KEPT),
        S("bot_details_size", "Most space for run details", type="number", words="retention housekeeping megabytes", low=.25, high=4096,
          at="event_size_cap_mb", set="event_size_cap_mb", **_KEPT),
        S("know_how_on", "Know-how", "know-how", EVERYDAY, "bool", "shared cards learned", get="routes.know_how_routes:read_status", at="on",
          put="routes.know_how_routes:write_status", set="on"),
        S("know_how_learn", "Learn from finished work", "know-how", EVERYDAY, "bool", "learning cards", get="routes.know_how_routes:read_status",
          at="learn", put="routes.know_how_routes:write_status", set="learn"),
        S("know_how_key", "Learn with your API key", "know-how", SAFETY, "bool", "learning know how api key cost money",
          get="routes.know_how_routes:read_status", at="key_agreed", put="routes.know_how_routes:write_status", set="use_key",
          help="On, it costs money when only an API key can do it: at most 20 short requests a day, billed by the provider."),
        # -- safety ----------------------------------------------------------------------------------------------------
        S("kill_switch", "Stop everything", type="bool", words="kill switch emergency hold", at="kill_switch.on", put="routes.safety_routes:kill_switch",
          set="on", fixed={"scope": "account"}, **_SAFE),
        S("kill_switch_all", "Stop everything for every account", type="bool", words="kill switch emergency", admin=True, at="all_accounts.on",
          put="routes.safety_routes:kill_switch", set="on", fixed={"scope": "all"}, **_SAFE),
        S("blocked_recipients", "People Kairos must never email", type="list", people=True, words="block list blocked", at="blocked",
          put="routes.safety_routes:save_blocked", set="entries", fixed={"scope": "account"}, help="The whole list, as addresses or domains.", **_SAFE),
        S("blocked_recipients_all", "People no account may email", type="list", people=True, words="block list blocked", admin=True, at="blocked_all",
          put="routes.safety_routes:save_blocked", set="entries", fixed={"scope": "all"}, help="The whole list, as addresses or domains.", **_SAFE),
        S("send_per_person", "Most messages a day to one person", type="int", words="send limit email text", at="rules.per_person", set="per_person", **_SEND),
        S("send_per_bot", "Most messages a day from one bot", type="int", words="send limit email text", at="rules.per_bot", set="per_bot", **_SEND),
        S("send_quiet_start", "No texts or calls from", type="time", words="night hours quiet", at="rules.quiet_start", set="quiet_start", **_SEND),
        S("send_quiet_end", "No texts or calls until", type="time", words="night hours quiet", at="rules.quiet_end", set="quiet_end", **_SEND),
        S("send_ai_check", "Refuse Kairos or AI in mail to others", type="bool", words="wording check", at="rules.ai_check", set="ai_check", **_SEND),
        S("send_recent_check", "Wait 72 hours between messages", type="bool", words="follow up check", at="rules.recent_check", set="recent_check", **_SEND),
        S("send_money_check", "Check money in mail", type="bool", words="amount price check", at="rules.money_check", set="money_check", **_SEND),
        S("send_new_person_check", "Check mail to someone new", type="bool", words="first message check", at="rules.new_person_check",
          set="new_person_check", **_SEND),
        S("send_prove", "Approve every send", type="bool", words="ask before sending", at="rules.prove_sends", set="prove_sends", **_SEND),
        S("send_ai_words", "More words to keep out of mail", type="list", words="wording refuse", at="rules.ai_words", set="ai_words", **_SEND),
        S("send_preferred_name", "Your preferred name in mail", type="text", words="how to address me", at="rules.preferred_name",
          set="preferred_name", **_SEND),
        S("send_other_names", "Names not to use for you", type="list", people=True, words="nickname", at="rules.other_names", set="other_names", **_SEND),
        # -- phone lines -----------------------------------------------------------------------------------------------
        S("phone_enabled", "Phone lines", type="bool", words="phone calls twilio telnyx", at="connection.enabled?", set="enabled", **_PHONE),
        S("phone_require_pin", "Ask callers for the PIN", type="bool", words="phone pin", at="connection.require_pin?", set="require_pin", **_PHONE),
        S("phone_others", "Bots may phone other people", type="bool", words="phone outbound calls", at="connection.others_enabled?",
          set="others_enabled", **_PHONE),
        S("phone_caller_name", "The name a bot gives on calls", type="text", words="phone caller name", at="connection.caller_name?",
          set="caller_name", **_PHONE),
        # -- this computer ---------------------------------------------------------------------------------------------
        S("computer_use", "Computer use", words="browser contained", at="computer_use.enabled", set="enabled", **_COMPUTER),
        S("computer_non_admins", "Computer use for non-admins", words="browser users", at="computer_use.allow_non_admins?", set="allow_non_admins", **_COMPUTER),
        S("computer_desktop", "Agent desktop", words="libreoffice files", at="computer_use.desktop?", set="desktop", **_COMPUTER),
        S("computer_reactions", "Let the computer like, follow and react for you", words="social reactions", at="computer_use.allow_reactions?",
          set="allow_reactions", **_COMPUTER),
        S("computer_steps_days", "Keep computer steps for", "computer-use", SAFETY, "choice", "screenshots history days", (0, 1, 7, 30), here=True,
          at="computer_steps_days", put=_S + "set_computer_steps", set="days",
          help="Days. Lowering it deletes older steps, which Undo cannot bring back.", **_READ),
        S("disabled_tools", "Tools chats may not use", "agent-tools", SAFETY, "list", "agent tools bash", admin=True, here=True,
          get=_S + "list_agent_tools", at="disabled", put=_S + "set_disabled_tools", set="disabled_tools", help="The whole list."),
        S("extra_allowed_tools", "Extra allowed tools", "agent-tools", SAFETY, "list", "agent tools allow", admin=True, here=True,
          get=_S + "list_agent_tools", at="extra_allowed", put=_S + "set_extra_allowed_tools", set="extra_allowed_tools", help="The whole list."),
        S("vault_dir", "Vault folder", "vault", EVERYDAY, "text", "notes folder memory path", here=True, at="vault_dir", put=_S + "set_vault_dir",
          set="path", help="A full folder path. Open chats keep the old folder until they reconnect.", **_READ),
        S("forge_root", "Projects folder", "forge", EVERYDAY, "text", "forge root path", admin=True, here=True, get="routes.forge_routes:root",
          at="path", put="routes.forge_routes:update_root", set="path", help="A full folder path."),
        S("forge_terminal_remote", "Terminal over remote access", "forge", SAFETY, "bool", "shell phone", admin=True, here=True,
          get="routes.forge_routes:terminal_settings", at="forge_terminal_remote", put="routes.forge_routes:save_terminal_settings", set="enabled"),
        S("remote_port", "Remote access port", "remote", SAFETY, "int", "tailscale listener", admin=True, here=True, low=1024, high=65535,
          get="services.settings_catalog:listener_port", at="port", put="routes.remote_routes:set_port", set="port"),
        S("phone_notices", "iPhone notifications", "remote", SAFETY, "choice", "push relay", ("default", "off"), admin=True, here=True,
          get="routes.phone_app_routes:push_relay", at="mode?", put="routes.phone_app_routes:set_push_relay", set="mode", fixed={"url": ""},
          help="A relay of your own is set on the page."),
        S("image_daily_limit", "Pictures a day", "images", SAFETY, "int", "image generation spend limit", admin=True, here=True,
          get="routes.image_routes:state", at="daily_limit", put="routes.image_routes:save", set="daily_limit"),
        S("account_colour", "Your account's colour", "account", EVERYDAY, "choice", "color avatar ring", tuple(ACCOUNT_COLORS), here=True,
          get="services.settings_catalog:account_colour", at="color", put="routes.auth_routes:set_account_color", set="color"),
        *_device(),
        *_pages(),
    )


def _device() -> tuple:
    """Kept by each window on its own device. static/js/deviceSettings.js holds the same ids and changes them."""
    def d(ident, label, page, kind, words="", choices=(), **more):
        return Setting(ident, label, page, DEVICE, kind, words, tuple(choices), **more)
    dial = dict(low=0, high=100, help="Percent.")
    kips = ("flat", "pixel", "soft3d", "fluffy", "clay", "glass", "sketch", "plush", "neon", "paper", "retro", "mono", "hidden")
    return (
        d("look.mode", "Background", "appearance", "choice", "theme wallpaper dark light mode night parchment", ("night", "default", "color", "image", "shader", "glass", "animated"),
          help="Dark mode is night, light mode is default."),
        d("look.color", "Background colour", "appearance", "text", "color theme", help="A hex colour such as #a7aca5; also needs Background set to color."),
        d("look.chatStyle", "Chat style", "appearance", "choice", "terminal", ("standard", "terminal")),
        d("look.chatMessages", "Chat messages", "appearance", "choice", "bubbles cards plain", ("plain", "cards")),
        d("look.kip", "Kip's look", "appearance", "choice", "mascot hide kip", kips),
        d("look.halftone", "Halftone backgrounds", "appearance", "bool", "picture"),
        d("look.backgroundEffect", "Background effect", "appearance", "choice", "dither", ("dithered", "halftone", "ascii", "numbers", "binary")),
        d("look.homeScene", "Home picture", "appearance", "choice", "scene figure", ("figure", "meridian", "threshold", "vigil", "first-wind", "rotate")),
        d("look.artLook", "How the art is drawn", "appearance", "choice", "animated", ("original", "dots", "ascii", "dither", "blocks")),
        d("look.artPanels", "Panels over the art", "appearance", "int", "animated", **dial),
        d("look.motion", "Background motion", "appearance", "bool", "animation still"),
        d("look.tint", "Tint", "appearance", "int", "colour strength", **dial),
        d("look.distortion", "Distortion", "appearance", "int", "flow", **dial),
        d("look.swirl", "Swirl", "appearance", "int", "flow", **dial),
        d("look.grainMixer", "Grain in the flow", "appearance", "int", "flow noise", **dial),
        d("look.grainOverlay", "Grain on top", "appearance", "int", "flow noise", **dial),
        d("look.glassWallpaper", "Glass wallpaper", "appearance", "choice", "liquid glass", ("lagoon", "dusk", "parchment")),
        d("look.glassDesktop", "See through to the desktop", "appearance", "bool", "liquid glass transparent"),
        d("look.glassStrength", "Glass strength", "appearance", "int", "liquid glass", **dial),
        d("look.glassDither", "Glass grain", "appearance", "int", "liquid glass", **dial),
        d("look.glassWindow", "Window see-through", "appearance", "int", "liquid glass", **dial),
        d("look.solidChrome", "Solid chrome", "appearance", "bool", "plain no glass slower graphics"),
        d("layout.tabStyle", "Window tabs", "layout", "choice", "tab strip shelf", ("t1", "t3"), help="t1 is tabs along the top, t3 is one tab count that opens a shelf."),
        d("layout.hiddenTabs", "Hidden sidebar tabs", "layout", "list", "hide show tab sidebar", help="The whole list of tab ids. Home is always shown."),
        d("layout.pinned", "Pinned tabs", "layout", "list", "sidebar pins", help="The whole list of tab ids, in order."),
        d("layout.hiddenHome", "Hidden Home cards", "layout", "list", "hide show home panels", help="The whole list of card ids."),
        d("call.onTop", "Keep the call on top", "speech", "bool", "call small window picture in picture browser", help="In a browser: the small call window opens by itself when you leave the tab. The desktop app has its own floating call."),
        d("call.bubbles", "Fading bubbles when minimised", "speech", "bool", "call"),
        d("call.captions", "Private captions", "speech", "bool", "call subtitles"),
        d("call.transcript", "Save the transcript", "speech", "bool", "call record"),
        d("call.captionSize", "Caption text size", "speech", "choice", "call subtitles", ("small", "medium", "large")),
        d("call.keepDays", "Keep call transcripts for", "speech", "choice", "call days", ("", "30", "7"), help="Days, or empty to keep them until you delete them."),
        d("bots.interface", "Bots interface", "bots", "choice", "simple advanced", ("simple", "advanced"), gone_with="bots_redesign"),
        d("bots.sendKey", "Send key in Bots", "bots", "choice", "enter", ("enter", "shift-enter", "mod-enter")),
        d("bots.width", "Bots chat width", "bots", "choice", "wide", ("default", "wide", "full")),
        d("bots.font", "Bots chat font", "bots", "choice", "typeface", ("inter", "system", "serif")),
        d("bots.bubbles", "Colour user bubbles", "bots", "bool", "bots chat"),
        d("bots.tools", "Show tool calls", "bots", "bool", "bots chat"),
        d("bots.threads", "Show threads", "bots", "bool", "bots chat"),
        d("bots.runCard", "Run card", "bots", "bool", "bots chat"),
        d("bots.pins", "Pinned circles", "bots", "bool", "bots sidebar"),
        d("bots.universalPins", "Universal pins", "bots", "bool", "bots sidebar"),
        d("notify.enabled", "Bot notifications", "notifications", "bool", "alerts desktop"),
        d("notify.needs_you", "Notify when a bot needs you", "notifications", "bool", "alerts question"),
        d("notify.results", "Notify when a bot has results", "notifications", "bool", "alerts report"),
        d("notify.completions", "Notify when a bot replies", "notifications", "bool", "alerts finished"),
        d("notify.failures", "Notify when something fails", "notifications", "bool", "alerts problems"),
    )


def _pages() -> tuple:
    """What a chat never changes: it opens the page. Each names the requests that page makes for it."""
    def p(ident, label, page, why, *covers, words="", admin=False):
        return Setting(ident, label, page, PAGE, words=words, admin=admin, covers=covers, help=why)
    key, own = "Keys and passwords are typed on the page only.", "Set on its own page."
    return (
        p("models", "Models you have added", "add-models", key, "POST /api/models", "POST /api/models/*/test", "DELETE /api/models/*",
          "PATCH /api/models/*/image-support", "PUT /api/models/*/shares", "POST /api/model-setup*", "POST /api/model-sign-ins", words="provider api key add model"),
        p("connectors", "Connectors and their tools", "connections", key, "* /api/bots/connections/*", "* /api/bots/mcp*", "POST /api/bots/setup-import",
          "* /api/mcp-connectors/*", "* /api/connectors*", "* /api/integrations/*", words="connect app gmail calendar tool modes api service look things up use in new chats use first account credits"),
        p("discord_bots", "Discord bots", "connections", key, "* /api/settings/discord-bots*", words="discord token channel"),
        p("image_connection", "Image connection", "images", key, "PUT /api/image-provider kind key base_url model", "DELETE /api/image-provider",
          "POST /api/image-provider/test", words="picture key", admin=True),
        p("bot_keys", "Keys for your bots", "bot-keys", key, "* /api/bots/keys/*", words="api key token secret"),
        p("skill_review", "Skill review", "bot-keys", own, "PATCH /api/bots/resource-settings skill_review helper_model expected_revision", words="skills review"),
        p("bot_logins", "Signed-in sites", "bot-logins", key, "* /api/bots/logins/*", words="password 1password login"),
        p("about_you", "About you", "bot-about-you", own, "* /api/bots/profile*", words="facts profile"),
        p("skill_library", "Skill library", "bot-skill-library", own, "* /api/bots/skills-library*", "PUT /api/bots/*/skills-library", "POST /api/bots/shares/*", words="skills"),
        p("bot_defaults", "New bot defaults", "bots", own, "PUT /api/agents/defaults", "POST /api/agents/configured", "DELETE /api/agents/presets/*", words="new bots threads"),
        p("bot_page", "A bot's look, instructions, models, apps and tools", "bots",
          "Set on the bot's own page. A chat changes a bot's name, role, instructions and model with Kairos's own tools for bots.",
          "PATCH /api/agents/* name role blurb soul instructions endpoint_id model_override model_effort color avatar deliver_to_channel integration_ids peers "
          "section origin fallback place tool_scope connector_scopes always_allow approval_mode hidden voice_id skill_selection avatar_image "
          "mascot_expression connector_tools grants_version helper_model thread_limit expected_revision", "POST /api/bots-approvals/*/mode scope thread_id expected_revision",
          "POST /api/agents/*/edit-impact", "POST /api/bot-voice/preview", words="avatar voice channel fallback tools apps access"),
        p("kip_page", "Kip's look, accounts and memory", "bots", "Set on Kip's page. Signing in to an account and forgetting everything are only done there.",
          "POST /api/front-desk/companion look", "PATCH /api/front-desk/watch/settings zone language", "PATCH /api/front-desk/daily", "* /api/front-desk/access/*",
          "POST /api/front-desk/forget", "POST /api/front-desk/onboarding", words="face picture export forget access"),
        p("bot_prices", "Price overrides", "bot-usage", own, "PUT /api/bot-usage/prices", words="cost rates"),
        p("bot_computers", "A bot's computer", "bot-computers", own, "POST /api/bot-workbench/*/computer/sleep", words="sleep"),
        p("remote_access", "Remote access on or off", "remote", "It has set-up steps and a sign-in to make first.", "POST /api/remote/enable", "POST /api/remote/disable",
          "POST /api/remote/firewall", "POST /api/remote/create-account", "* /api/remote/tunnel*", words="tailscale cloudflare address", admin=True),
        p("paired_devices", "Paired phones and Macs", "remote", "Pairing is a sign-in.", "POST /api/phone/pair/start", "POST /api/devices/*/sources/*/off",
          "DELETE /api/phone/devices/*", "PUT /api/phone/push/relay url", words="iphone pair"),
        p("vault_sync", "Sync the vault", "vault", own, "POST /api/vault/sync", words="sync"),
        p("speech_models", "Speech models and voices", "speech", own, "* /api/speech/*", "* /api/voice-engines/*", "POST /api/models/free-voice", words="download whisper elevenlabs key pronunciation microphone"),
        p("standing_rules", "Standing rules", "standing-rules", "Kairos has its own tools for these: save, list and remove a standing rule.",
          "* /api/field/standing-rules*", words="rule always never from now on"),
        p("know_how_cards", "Know-how cards", "know-how", own, "* /api/know-how/*", "POST /api/know-how", "DELETE /api/know-how", words="cards"),
        p("device_notices", "Notifications on this device", "notifications", "The device asks for its own permission.", "* /api/notifications/devices/*", words="alerts push browser"),
        p("account", "Sign-in, password and two-factor", "account", "Passwords and sign-ins are changed on the page only.", "* /api/auth/*", words="password 2fa pin sign in another computer"),
        p("phone_connection", "Phone connection", "phone", key, "PUT /api/phone provider account_sid auth_token api_key public_key connection_id number user_number "
          "public_url bot_id conversation_endpoint_id conversation_model pin", "DELETE /api/phone", "POST /api/phone/blocked", words="twilio telnyx number pin"),
        p("reach_bots", "How each bot reaches you", "reach-me", own, "PUT /api/reach-me bots", "POST /api/reach-me/test", "* /api/system/watchdog-tokens*",
          "POST /api/system/watch-alerts/*", words="per bot channel"),
        p("send_people", "Who mail may go to, and people's details", "safety", own, "PUT /api/safety/send-rules only_these deferred", "PUT /api/safety/people",
          "* /api/safety/actions/*", words="recipients pronouns"),
        p("permissions", "Saved permissions", "permissions", "What was allowed is taken back on the page.", "DELETE /api/permissions/*", words="always allow revoke", admin=True),
        p("hooks", "Hooks", "hooks", own, "* /api/hooks*", words="webhook automation", admin=True),
        p("users", "Users", "users", "Accounts are changed on the page only.", "* /api/auth/users*", words="add user admin", admin=True),
        p("computers_running", "Running computers and saved logins", "computer-use", own, "POST /api/agents/*/forget-logins", "POST /api/computer/*/stop", words="stop browser", admin=True),
        p("system", "Backups, restore and wipe", "system", "These replace or delete your data.", "* /api/system/backup*", "POST /api/system/wipe", words="backup import reset delete", admin=True),
        p("restore_files", "Files a model changed", "file-checkpoints", own, "POST /api/file-checkpoints/*", "* /api/sandbox/changes/*", words="restore undo", admin=True),
        p("more_looks", "Pictures, art and effect details", "appearance", "Pictures are chosen on the page.", words="upload image own art density reset overlay monitor"),
        p("order", "The order of the sidebar and Home", "layout", "Dragged on the page.", words="reorder arrange"),
        p("shortcuts", "Keyboard shortcuts", "shortcuts", own, words="keys hotkey"),
    )


_CATALOG: Optional[dict] = None


def catalog() -> dict:
    global _CATALOG
    if _CATALOG is None:
        rows = _build()
        _CATALOG = {row.id: row for row in rows}
        if len(_CATALOG) != len(rows):
            raise RuntimeError("two settings share an id")
    return _CATALOG


def get(ident) -> Optional[Setting]:
    return catalog().get(ident) if isinstance(ident, str) else None


# -- reads for the three pages whose own read says it another way ----------------------------------------------------------

def account_colour(user) -> dict:
    from core.auth import auth_manager
    return {"color": auth_manager.account_color(user)}


def listener_port(user) -> dict:
    """The saved port. The page's own status also looks at the network, which a chat does not need."""
    from core import settings
    return {"port": settings.get_setting("remote_access_port")}


def bot_switches(bot_id: str, user) -> dict:
    from services import bot_outward
    try:
        if bot_outward.on():
            return bot_outward.read(bot_id, user)
    except KeyError:
        pass
    raise Refused("That setting is not available on this Kairos.")


def bot_settings(bot_id: str, user) -> dict:
    """One bot's own settings as its page shows them. The owner is checked here: a chat calls the handlers themselves."""
    from services import bot_attention
    bot = bot_attention.require_bot(bot_id, user)
    return {**{name: bot.get(name) is not False for name in ("enabled", "notifications", "memory_enabled")},
            **{name: bot.get(name) is True for name in ("speak_replies", "keep_signed_in", "memory_upkeep")},
            "reply_style": bot.get("reply_style") or "default", "cache_keep_warm": bot.get("cache_keep_warm") or "follow",
            "call_mode": {"live": "realtime"}.get(bot.get("call_mode"), bot.get("call_mode") or "turns"),
            "daily_run_cap": bot.get("daily_run_cap") or 12,
            "outbound": {"daily_cap": (bot.get("outbound") or {}).get("daily_cap") or 25}, "asks_before_sending": _asks_before_sending(bot)}


def _asks_before_sending(bot: dict) -> bool:
    """As its Access page says it: at Full a bot sends unless it was told to ask first; below Full it asks unless it was allowed."""
    from core import bot_policy
    outbound = bot.get("outbound") or {}
    if outbound.get("always_ask") is True:
        return True
    return outbound.get("policy") != "allow" and bot_policy.effective_policy(bot["id"]).mode != "full"


def bot_level(bot_id: str, user) -> dict:
    """The bot's own level, as Approvals on its page shows it."""
    from core import bot_policy
    from services import bot_attention
    bot_attention.require_bot(bot_id, user)
    return {"bot_mode": bot_policy.effective_policy(bot_id).bot_mode}


def turn_asks_before_sending(bot_id: str, user, value: bool) -> dict:
    """What the page saves. Off at Full only takes "ask first" away, so a level lowered later asks again by itself; below
    Full, off is the page's own "allow"."""
    from core import bot_policy
    from services import bot_attention
    bot = bot_attention.require_bot(bot_id, user)
    if value:
        return {"policy": "ask", "always_ask": True}
    return {"policy": "ask", "always_ask": False} if bot_policy.effective_policy(bot["id"]).mode == "full" else {"policy": "allow", "always_ask": False}


def clean_bot_level(bot_id: str, user, value: str) -> str:
    """Raising a level needs the desktop window's own confirmation (core/bot_policy.py), so no card is put up for it."""
    from core import bot_policy
    from services import bot_attention
    bot_attention.require_bot(bot_id, user)
    if bot_policy.is_elevation(bot_policy.effective_policy(bot_id).bot_mode, value):
        raise Refused(f"Raising approvals to {bot_policy.LABELS[value]} is confirmed in the Kairos window on your computer: the bot's Access page, Approvals.")
    return value


def clean_kip_full_access(user, value: bool) -> bool:
    if value:
        raise Refused("Kip's full access is turned on by the person, on Kip's page.")
    return value


def _kips(name: str, user, **given):
    """A read on Kip's page, for his owner only."""
    from routes import front_desk_watch_routes as routes
    from services import front_desk_watch
    front_desk_watch.require_owner(user)
    return getattr(routes, name)(user=user, **given)


def kip_rules(user) -> dict:
    return _kips("get_rules", user)


def kip_safety(user) -> dict:
    return _kips("get_safety", user)


def kip_contact(user) -> dict:
    return _kips("kip_contact_rules", user)


def kip_watch(user) -> dict:
    from services import front_desk_watch
    front_desk_watch.require_owner(user)
    return front_desk_watch.state()


def kip_watching(user) -> dict:
    found = kip_watch(user)
    if not found.get("routine_id"):
        raise Refused("Connect mail or a calendar on Kip's page first.")
    return found


def _models_of(bot_id: str, user) -> dict:
    from fastapi import HTTPException
    from core import host_features
    from services import bot_attention, bot_model_choice as choice
    try:
        bot = bot_attention.require_bot(bot_id, user)
    except HTTPException:
        bot = None
    if bot is None or not host_features.enabled(choice.FEATURE) or not choice.offered(bot):
        raise Refused("That setting is not available on this Kairos.")
    return bot


def bot_models(bot_id: str, user) -> dict:
    from services import bot_model_choice as choice
    return choice.names(_models_of(bot_id, user))


def credit_apps(user) -> dict:
    from core import connector_use
    try:
        return {"apps": connector_use.credit_apps()}
    except ValueError as problem:
        raise Refused(str(problem)) from None


def clean_credit_apps(user, value) -> list:
    from core import connector_use
    try:
        return connector_use.clean_credit_apps(value)
    except ValueError as problem:
        raise PageRefused(str(problem)) from None       # it names connectors, which the person or a server named


def _clean_with(name: str, bot_id: str, user, value) -> list:
    from services import bot_model_choice as choice
    try:
        return getattr(choice, name)(_models_of(bot_id, user), value)
    except choice.ChoiceError as problem:
        raise PageRefused(str(problem)) from None   # it names models, which the person or a connection named


def clean_bot_models(bot_id: str, user, value) -> list:
    return _clean_with("read_names", bot_id, user, value)


def clean_bot_good_for(bot_id: str, user, value) -> list:
    return _clean_with("read_good_for", bot_id, user, value)


# -- reading and changing, through the page's own handlers ---------------------------------------------------------------

def handler(ref: str):
    module, name = ref.split(":")
    return getattr(importlib.import_module(module), name)


def body_of(fn):
    """The request body model a handler takes."""
    hints = typing.get_type_hints(fn)
    return next((kind for name, kind in hints.items() if name == "body"), None)


async def _call(fn, **given):
    """A handler with what it takes; a bot's own routes call the bot `bot_id` or `agent_id`."""
    from fastapi import HTTPException
    known = inspect.signature(fn).parameters
    given = {name: value for name, value in {**given, "agent_id": given.get("bot_id")}.items() if name in known}
    try:
        if inspect.iscoroutinefunction(fn):
            return await fn(**given)
        return await asyncio.to_thread(fn, **given)   # the account and turn travel with it (contextvars)
    except HTTPException as error:
        raise PageRefused(error.detail if isinstance(error.detail, str) else "Kairos did not accept that.") from None


def _dig(value, path: str, bot: str = ""):
    optional = path.endswith("?")
    for part in path.rstrip("?").split("."):
        part = bot if part == "{bot}" else part
        if not isinstance(value, dict) or part not in value:
            if optional:
                return None
            raise Refused("That setting is not available on this Kairos.")
        value = value[part]
    return value


def readable(entry: Setting) -> bool:
    return bool(entry.get)


async def read(entry: Setting, user, bot: str = ""):
    if not entry.get:
        return None
    value = _dig(await _call(handler(entry.get), user=user, bot_id=bot), entry.at, bot)
    if entry.type == "bool":
        return bool(value)
    return value


def own_words(entry: Setting, value) -> bool:
    """Whether a value held now is Kairos's own: a switch, a number, a time or one of the setting's choices. Anything else
    was typed by someone or named elsewhere (an address, a folder, a name, a model, a connected server's tool), so it is
    outside text for the turn that reads it. The value is looked at, not the declared type."""
    if value is None or value == "" or isinstance(value, (bool, int, float)):
        return True
    if isinstance(value, list):
        return all(own_words(entry, one) for one in value)
    if not isinstance(value, str):
        return False
    return value in entry.choices + entry.page_only or (entry.type == "time" and bool(_TIME.fullmatch(value)))


def check(entry: Setting, value) -> Any:
    """The value as its page would send it, or Refused. The page's own route checks it again."""
    if value is None:
        if entry.nullable:
            return None
        raise Refused(f"{entry.label} needs a value.")
    kind = entry.type
    if kind == "bool":
        if not isinstance(value, bool):
            raise Refused(f"{entry.label} is on or off: true or false.")
    elif kind == "choice":
        if value in entry.page_only:
            raise Refused(f"{entry.label} is set to {words_of(entry, value)} by the person, on {entry.place or 'its page'}.")
        if isinstance(value, bool) or value not in entry.choices:
            raise Refused(f"{entry.label} is one of: {', '.join(str(c) or 'empty' for c in entry.choices)}.")
    elif kind in ("int", "number"):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or (kind == "int" and value != int(value)):
            raise Refused(f"{entry.label} is a {'whole ' if kind == 'int' else ''}number.")
        if (entry.low is not None and value < entry.low) or (entry.high is not None and value > entry.high):
            raise Refused(f"{entry.label} goes from {entry.low:g} to {entry.high:g}.")
        value = int(value) if kind == "int" else value
    elif kind == "time":
        if not isinstance(value, str) or not _TIME.fullmatch(value):
            raise Refused(f"{entry.label} is a time of day such as 22:00.")
    elif kind == "text":
        if not isinstance(value, str) or len(value) > 1000:
            raise Refused(f"{entry.label} is a short text.")
    elif kind == "list":
        if not isinstance(value, list) or len(value) > 200 or any(isinstance(v, (bool, dict, list)) or v is None for v in value):
            raise Refused(f"{entry.label} is a list.")
        wrong = [str(v) for v in value if entry.choices and v not in entry.choices]
        if wrong:
            raise Refused(f"{entry.label} may hold only: {', '.join(map(str, entry.choices))}.")
    return value


def starts_cost(entry: Setting, value, before) -> bool:
    """Whether this change can start a bill, or move a billed way ahead of one it came after. Never for what is held now."""
    if value is None or value == before:
        return False
    if entry.id == "helper_endpoint_id":
        from core import model_endpoints
        return (model_endpoints.get_endpoint(value) or {}).get("kind") == "api"
    if entry.id == "bot_speaks_replies":    # GPT-Live speaks in calls only; every other Voice costs nothing
        from core import call_voices
        return value is True and call_voices.choice() == "elevenlabs"
    if not isinstance(value, list):
        return value in entry.paid
    held = before if isinstance(before, list) else []
    return any(way in value and (way not in held or set(held[:held.index(way)]) - set(value[:value.index(way)])) for way in entry.paid)


def speaking_costs(changes: dict, bot: dict) -> str:
    """Why a tool that writes several fields of a bot at once leaves this one to the card (services/chat_settings.py); "" when it need not."""
    entry = get("bot_speaks_replies")
    if "speak_replies" not in changes or not starts_cost(entry, changes["speak_replies"], bot.get("speak_replies") is True):
        return ""
    return f"{entry.label} can cost money now, so the person says yes first. Use change_setting for it, which shows them the card."


async def in_full(entry: Setting, user, value, bot: str = ""):
    """A checked value with every short name written out, so the card a person answers says exactly what it means."""
    return await _call(handler(entry.clean), user=user, bot_id=bot, value=value) if entry.clean else value


async def write(entry: Setting, user, value, *, bot: str = "", request=None):
    """Change it as its page does. `request` is the person's own press, for a handler that looks at where it came from."""
    from pydantic import ValidationError
    fn = handler(entry.put)
    fields = dict(entry.fixed)
    if entry.keep:
        now = await _call(handler(entry.get), user=user, bot_id=bot)
        for name, path in entry.keep.items():
            current = _dig(now, path, bot)
            if current is not None or not path.endswith("?"):
                fields[name] = current
    if entry.turn:
        value = await _call(handler(entry.turn), user=user, bot_id=bot, value=value)
    head, *rest = entry.set.split(".")
    if rest:
        import copy
        fields[head] = copy.deepcopy(fields.get(head) or {})
        inner = fields[head]
        for part in rest[:-1]:
            inner = inner.setdefault(part, {})
        inner[rest[-1]] = value
    else:
        fields[head] = value
    try:
        body = body_of(fn)(**fields)
    except ValidationError as error:
        first = error.errors()[0]
        raise PageRefused(f"{entry.label}: {first.get('msg', 'not accepted')}.") from None
    if "request" in inspect.signature(fn).parameters and request is None:
        raise Refused("Change this in Kairos on your computer.")
    await _call(fn, body=body, user=user, bot_id=bot, request=request)
