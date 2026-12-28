"""A restore gives nobody a right that was taken back after the backup was made.

A backup is a picture of an earlier day. A share link ended since, an "always allow" taken back or a bot moved down a level is
still open in it. So the restored files are compared with the data they replace, which lies beside them as the safety copy
(core/backup.py calls `hold` for the encrypted backup and the plain ZIP alike, before any store is opened):

- a right counts only when the replaced data still had it; what is gone there stays gone;
- a block, a Never switch, a stop, a lower limit and the kill switch hold when either side has them;
- the replaced data never adds a right the backup did not have, and nothing that both had is taken.

Whoever restores is in trouble already: where this cannot know, it gives back and `words` says under Last restore what to check.
On a new computer there is nothing to compare with: then everything stays as it was in the backup. The same install is recognised
by something both sides know: a chat, a bot or a saved approval. A store of the replaced data that is gone, cannot be read, or
was damaged and begun anew since the backup, counts as nothing to compare with, too: what is missing there was lost, not taken
back. And when the replaced data is itself an older backup, restored by mistake a moment ago, what it lacks was never taken back
either: the comparison is with the data from before that restore (core/backup.py `_compare_with`), and then with what the person
took back after it: `record` keeps the rights as each restore left them, and what was there and is gone or narrower now counts
(`_since`). A link that was ended and a "never allow" hold from every copy.

It works on the files, as core/restore_settle.py does and for the same reason. A new store that gives someone access belongs in
RULES; scripts/test_restore_settle.py asks it of every new one."""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import sqlite3
import time
from contextlib import closing
from typing import Optional

logger = logging.getLogger(__name__)

RANK = {"ask": 0, "custom": 0.5, "edits": 1, "auto": 2, "full": 3}      # core/bot_policy.py RANK
SCOPE = {"off": 0, "read": 1, "write": 2}
TOOL = {"off": 0, "ask": 1, "allow": 2}
KIP = {"never": 0, "ask": 1, "auto": 2}
CHANNEL = {"silent": 0, "normal": 1, "open": 2}
WHY = "taken back before a restore"


# -- small rules -------------------------------------------------------------------------------------------------------

def _map(value) -> dict:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _both(new, old) -> list:
    held = _list(old)
    return [item for item in _list(new) if item in held]


def _either(new, old) -> list:
    return [*_list(new), *(item for item in _list(old) if item not in _list(new))]


def _lower(new: str, old: str, order: dict) -> str:
    return old if order.get(old, 0) < order.get(new, 0) else new


def _least(new, old):
    """The lower of two limits; no number is no limit."""
    numbers = [side for side in (new, old) if isinstance(side, (int, float)) and not isinstance(side, bool)]
    return min(numbers) if numbers else new


def _off(target: dict, key: str, had) -> bool:
    """A switch that is on only when it was still on. True when it goes off."""
    if not target.get(key) or had:
        return False
    target[key] = False
    return True


# -- approvals and bots ------------------------------------------------------------------------------------------------

def _always(new: dict, old: dict) -> int:
    """permissions.json: an "always allow" by what it allows, not by its id: given again since, it is the same right."""
    key, rules, before = _approval, _list(new.get("rules")), _list(old.get("rules"))
    allowed = {key(rule) for rule in before if rule.get("behavior") == "allow"}
    kept = [rule for rule in rules if rule.get("behavior") != "allow" or key(rule) in allowed]
    count = len(rules) - len(kept)
    refused = {key(rule) for rule in kept if rule.get("behavior") != "allow"}
    kept += [rule for rule in before if rule.get("behavior") != "allow" and key(rule) not in refused]
    new["rules"] = kept
    # A built-in approval is given once (core/permissions.py `ensure_seeded`): one that was taken back is not given again.
    whole = {(rule.get("tool"), rule.get("bot_id")) for rule in before if rule.get("behavior") == "allow" and not rule.get("content")}

    def taken_back(name: str) -> bool:
        bot, _, tool = name[4:].partition(":") if name.startswith("bot:") else (None, "", name)
        return (tool, bot) not in whole
    new["seeded"] = _either(new.get("seeded"), [name for name in _list(old.get("seeded")) if taken_back(name)])
    return count


def _confirmed(new: dict, old: dict) -> int:
    """bot_approval_state.json: the exact commands a bot may run, and the levels the person confirmed."""
    count = 0

    def key(rule: dict) -> tuple:
        return rule.get("command"), rule.get("cwd"), rule.get("provider")
    commands = _map(new.get("commands"))
    for bot, rules in commands.items():
        held = {key(rule) for rule in _list(_map(old.get("commands")).get(bot))}
        commands[bot] = [rule for rule in _list(rules) if key(rule) in held]
        count += len(_list(rules)) - len(commands[bot])
    levels, before = _map(new.get("committed")), _map(old.get("committed"))
    for name, level in list(levels.items()):
        if name in before:
            levels[name] = _lower(level, before[name], RANK)
        elif ":" in name:           # a conversation above its bot's level needs this confirmation
            levels.pop(name)
    for name, level in before.items():      # chosen since: for Kip that is what takes him off the Full he starts with
        if name not in levels and level != "full":
            levels[name] = level
    if "committed" in new or levels:
        new["committed"] = levels
    if new.get("elevations"):
        new["elevations"] = {}
    return count


def _covers(wide: str, narrow: str) -> bool:
    return wide == narrow or wide.endswith("*") and narrow.startswith(wide[:-1])


def _selected(new: list, old: list) -> list:
    """What both tool selections allow. No selection of a kind means every tool of that kind."""
    kept = []
    for kind, nothing in (("native:", "native:none-of-them"), ("mcp:", "mcp:none:none-of-them")):
        mine, theirs = ([s for s in side if isinstance(s, str) and s.startswith(kind)] for side in (new, old))
        if not mine or not theirs:
            kept += mine or theirs
            continue
        both = [s for s in mine if any(_covers(o, s) for o in theirs)]
        both += [o for o in theirs if o not in both and any(_covers(s, o) for s in mine)]
        kept += both or [nothing]
    return kept


def _apps(new: dict, old: dict) -> None:
    """A bot's connectors (services/bot_grants.py): None for `integration_ids` is every server, and None for
    `connector_tools` is an older record, which its scopes alone limit."""
    mine, theirs = _map(new.get("tool_scope")), _map(old.get("tool_scope"))
    if mine or theirs:
        new["tool_scope"] = {**mine, "allow": _selected(_list(mine.get("allow")), _list(theirs.get("allow"))),
                             "deny": _either(mine.get("deny"), theirs.get("deny"))}
    ids = old.get("integration_ids")
    if ids is not None:
        new["integration_ids"] = list(ids) if new.get("integration_ids") is None else _both(new["integration_ids"], ids)
    tools, before = new.get("connector_tools"), old.get("connector_tools")
    scopes, had = dict(_map(new.get("connector_scopes"))), _map(old.get("connector_scopes"))
    for app, level in had.items():
        if app in scopes:
            scopes[app] = _lower(scopes[app], level, SCOPE)     # one the old record did not name is handled below
        elif tools is None or level == "off":
            scopes[app] = level
    if scopes or "connector_scopes" in new:
        new["connector_scopes"] = scopes
    if isinstance(before, dict):
        if new.get("connector_scopes"):         # there an app without a scope was refused
            new["connector_scopes"] = {app: level for app, level in new["connector_scopes"].items() if app in had}
        if tools is None:
            new["connector_tools"] = copy.deepcopy(before)
            new["grants_version"] = max(new.get("grants_version") or 0, old.get("grants_version") or 0)
        else:
            kept = {}
            for app, grant in tools.items():
                other = before.get(app)
                if other is None:
                    continue
                entry = dict(grant)
                if other.get("tools") != "*":
                    entry["tools"] = list(_list(other.get("tools"))) if grant.get("tools") == "*" else _both(grant.get("tools"), other.get("tools"))
                if other.get("accounts"):
                    entry["accounts"] = _both(grant["accounts"], other["accounts"]) if grant.get("accounts") else list(other["accounts"])
                    if not entry["accounts"]:      # an empty list would mean every account
                        continue
                kept[app] = entry
            new["connector_tools"] = kept


def _bots(new: dict, old: dict) -> dict:
    """agents.json. A bot deleted since comes back at Ask, with nothing remembered: it had no rights any more."""
    changed = {}
    for ident, bot in new.items():
        if not isinstance(bot, dict):
            continue
        was, before = copy.deepcopy(bot), old.get(ident)
        if not isinstance(before, dict):
            bot.update(approval_mode="ask", always_allow=[], outbound={**_map(bot.get("outbound")), "policy": "ask"})
            bot.pop("outward_switches", None)
            if bot != was:
                changed[ident] = bot.get("name")
            continue
        mine, theirs = bot.get("approval_mode") or "full", before.get("approval_mode") or "full"      # an older record without one
        if RANK.get(theirs, 0) < RANK.get(mine, 0):
            bot["approval_mode"] = theirs
        if _list(bot.get("always_allow")):
            bot["always_allow"] = _both(bot["always_allow"], before.get("always_allow"))
        sends, sent = _map(bot.get("outbound")), _map(before.get("outbound"))
        if sent.get("policy") != "allow" and sent.get("always_ask") is True:
            sends = {**sends, "policy": "ask", "always_ask": True}      # told to ask, so it asks at Full too
        elif sends.get("policy") == "allow" != sent.get("policy"):
            sends = {**sends, "policy": "ask"}
        elif sends.get("policy") == "allow" and "daily_cap" in sends:
            sends = {**sends, "daily_cap": _least(sends["daily_cap"], sent.get("daily_cap"))}
        if sends:
            bot["outbound"] = sends
        switches, held = dict(_map(bot.get("outward_switches"))), _map(before.get("outward_switches"))
        for name in {*switches, *held}:         # not set: on at Full, else off (services/bot_outward.py)
            if held.get(name) is False:
                switches[name] = False
            elif switches.get(name) and name not in held and theirs != "full":
                switches.pop(name)
        if switches or "outward_switches" in bot:
            bot["outward_switches"] = switches
        if before.get("enabled") is False:
            bot["enabled"] = False
        if "daily_run_cap" in bot:
            bot["daily_run_cap"] = _least(bot["daily_run_cap"], before.get("daily_run_cap"))
        if before.get("peers") is not None:         # the bots it may reach; None is every one
            bot["peers"] = list(before["peers"]) if bot.get("peers") is None else _both(bot["peers"], before["peers"])
        if before.get("browser_enabled") is False:
            bot["browser_enabled"] = False
        if before.get("place") == "off":
            bot["place"] = "off"
        shared = bot.get("browser_profile")
        if isinstance(shared, str) and shared.startswith("shared:") and before.get("browser_profile") != shared:
            bot["browser_profile"] = "own"          # a browser it shared with others, with their sign-ins
        _apps(bot, before)
        if bot != was:
            changed[ident] = bot.get("name")
    return changed


def _kip(new: dict, old: dict) -> dict:
    """front_desk/state.json: Kip's full access, his Never switches and what he may do without asking."""
    was = copy.deepcopy(new)
    if not old:
        return {}
    if old.get("full_access") is False:
        new["full_access"] = False
    held, chosen = _map(old.get("kip_safety")), _list(old.get("kip_safety_chosen"))
    mine, picked = dict(_map(new.get("kip_safety"))), _list(new.get("kip_safety_chosen"))
    for name in {*chosen, *picked}:
        if name in chosen and held.get(name) is True:
            mine[name], picked = True, _either(picked, [name])
        elif name not in chosen and mine.get(name) is False:       # let go in the backup only
            mine.pop(name)
            picked = [other for other in picked if other != name]
    if mine or "kip_safety" in new:
        new.update(kip_safety=mine, kip_safety_chosen=sorted(picked))
    rules, before = dict(_map(new.get("kip_rules"))), _map(old.get("kip_rules"))
    for kind, choice in before.items():
        if kind in rules or choice != "auto":
            rules[kind] = _lower(rules.get(kind, choice), choice, KIP)
    for kind in [kind for kind in rules if kind not in before and rules[kind] == "auto"]:
        rules.pop(kind)             # not chosen there: the start value (services/kip_settings.py)
    if rules or "kip_rules" in new:
        new["kip_rules"] = rules
    return {new.get("bot_id") or "kip": "Kip"} if new != was else {}


# -- other people ------------------------------------------------------------------------------------------------------

def _connectors(new: dict, old: dict) -> int:
    """connectors.json: who may write to Kairos in a message channel."""
    count = 0
    for ident, channel in new.items():
        was, before = copy.deepcopy(channel), _map(old.get(ident))
        if channel.get("allowed_senders"):
            channel["allowed_senders"] = _both(channel["allowed_senders"], before.get("allowed_senders"))
        _off(channel, "open", before.get("open"))
        _off(channel, "enabled", before.get("enabled"))
        count += channel != was
    return count


def _discord(new: dict, old: dict) -> int:
    """discord_bots.json. A bot with nobody named answers everybody, so the person named since is put back."""
    count = 0
    for ident, bot in new.items():
        was, before = copy.deepcopy(bot), old.get(ident)
        there = {row.get("discord_channel_id"): row for row in _list(_map(before).get("channels"))}
        if before is not None:
            if before.get("allowed_user_id"):
                bot["allowed_user_id"] = before["allowed_user_id"]
            if bot.get("voice_channel_id") != before.get("voice_channel_id"):
                bot["voice_channel_id"] = None
        rows = _list(bot.get("channels"))
        for row in rows:
            other = there.get(row.get("discord_channel_id"))
            row["mode"] = _lower(row.get("mode") or "normal", (other or {}).get("mode") or "normal", CHANNEL)
        known = {row.get("discord_channel_id") for row in rows}
        silent = [row for name, row in there.items() if row.get("mode") == "silent" and name not in known]
        if silent:
            bot["channels"] = [*rows, *silent]
        count += bot != was
    return count


def _models(new: dict, old: dict) -> int:
    """model_shares.json: the accounts that may use someone's model connection."""
    count = 0
    for key in list(new):
        given = _list(_map(new[key]).get("grantees"))
        kept = _both(given, _map(old.get(key)).get("grantees"))
        count += len(given) - len(kept)
        if kept:
            new[key]["grantees"] = kept
        else:
            new.pop(key)
    return count


def _library(new: dict, old: dict) -> int:
    """shared_library/index.json: what someone shared with everybody on this Kairos."""
    items, before = _map(new.get("items")), _map(old.get("items"))
    gone = [ident for ident in items if ident not in before]
    for ident in gone:
        items.pop(ident)
    return len(gone)


def _grants(path: str) -> dict:
    """shares.db as its rule compares it: every link and invite, and the keys in use."""
    fields = ("revoked", "expires", "role")
    with closing(_open(path)) as db:
        rows = db.execute(f"SELECT id, {', '.join(fields)} FROM grants").fetchall() if _has(db, "grants") else []
        keys = db.execute("SELECT id FROM keys WHERE revoked IS NULL").fetchall() if _has(db, "keys") else []
    return {"grants": {row[0]: dict(zip(fields, row[1:])) for row in rows}, "keys": [row[0] for row in keys]}


def _shares(path: str, old: dict) -> dict:
    """shares.db: a link or an invite ended or deleted since stays ended; a shorter time or a lower role stays. Returns
    "ended" for each that ended: it can never be opened again, only made anew."""
    before, keys, now, changed = _map(old.get("grants")), set(_list(old.get("keys"))), time.time(), {}
    with closing(sqlite3.connect(path)) as db, db:
        if not _has(db, "grants"):
            return changed
        for ident, revoked, expires, role in db.execute("SELECT id, revoked, expires, role FROM grants").fetchall():
            if revoked or expires is not None and expires <= now:
                continue
            held = before.get(ident, {"revoked": now})
            ended, until, level = held.get("revoked"), held.get("expires"), held.get("role")
            if ended:
                db.execute("UPDATE grants SET revoked=?, revoked_why=? WHERE id=?", (ended, WHY, ident))
                db.execute("UPDATE keys SET revoked=? WHERE grant_id=? AND revoked IS NULL", (ended, ident))
                db.execute("DELETE FROM codes WHERE grant_id=?", (ident,))
                changed[ident] = "ended"
                continue
            sooner = until is not None and (expires is None or until < expires)
            if sooner or level == "viewer" != role:
                db.execute("UPDATE grants SET expires=?, role=? WHERE id=?",
                           (until if sooner else expires, "viewer" if level == "viewer" else role, ident))
                changed[ident] = None
        for (ident,) in db.execute("SELECT id FROM keys WHERE revoked IS NULL").fetchall():
            if ident not in keys:
                db.execute("UPDATE keys SET revoked=? WHERE id=?", (now, ident))
    return changed


# -- connections and switches ------------------------------------------------------------------------------------------

def _servers(new: dict, old: dict) -> dict:
    """integrations.json: a tool server removed or switched off, and what its tools may do."""
    from core.app_spend import COUNTS_RULE, told_both, told_place
    from core.integrations import SERVER_KINDS
    changed = {}
    for ident, item in new.items():
        if not isinstance(item, dict) or item.get("kind") not in SERVER_KINDS and "enabled" not in item:
            continue
        was, before = copy.deepcopy(item), old.get(ident)
        if not isinstance(before, dict) or before.get("enabled", True) is False:
            item["enabled"] = False
        else:
            modes, held = dict(_map(item.get("tool_modes"))), _map(before.get("tool_modes"))
            for tool in {*modes, *held}:
                if tool in held:
                    if TOOL.get(held[tool], 0) < TOOL.get(modes.get(tool, "allow"), 0):
                        modes[tool] = held[tool]
                elif modes[tool] == "allow":        # not chosen there: the tool's own start value (core/connector_modes.py)
                    modes.pop(tool)
            if modes or "tool_modes" in item:
                item["tool_modes"] = modes
        if item != was:
            changed[ident] = item.get("name")
        before = _map(before)
        if before.get("marked_credits") is True:       # what asks because the app counts credits goes on asking
            item["marked_credits"] = True
        if before.get("counts_credits") is True and (not (item.get("counts_credits") is True and item.get("counts_rule")) or before.get("counts_rule") == COUNTS_RULE):
            item["counts_credits"] = True       # with the reading it was seen by (core/app_spend.py COUNTS_RULE)
            item.pop("counts_rule", None)
            if before.get("counts_rule"):
                item["counts_rule"] = before["counts_rule"]
        paid = {*(item.get("paid_seen") or []), *(before.get("paid_seen") or [])}
        if paid:
            item["paid_seen"] = sorted(paid)[:500]
        if before.get("price_made_something") is True:      # asking it for a price made something: it is not asked again
            item["price_made_something"] = True
        if before.get("told_costly") and (before.get("url") is None or told_place(before) == told_place(item)):     # what this very app said costs
            item["told_costly"] = told_both(item.get("told_costly"), before["told_costly"])
    return changed


def _far(new: dict, old: dict) -> int:
    """connector_counts.json: which claude.ai connectors count credits, and which operations they said cost. It only makes Kairos ask."""
    from core.app_spend import COUNTS_RULE, told_both
    for server, before in old.items():
        mine, before = dict(_map(new.get(server))), _map(before)
        if before.get("rule") and (not mine.get("rule") or before["rule"] == COUNTS_RULE):      # an older reading counts for nothing (`far_app`)
            mine.update({key: before[key] for key in ("at", "rule") if key in before})
        if before.get("costly"):
            mine["costly"] = told_both(mine.get("costly"), before["costly"])
        if mine:
            new[server] = mine
    return 0


def _hooks(new: dict, old: dict) -> dict:
    """hooks.json: a hook runs a command or sends what happened to an address."""
    before = _map(old.get("hooks"))
    changed = {ident: hook.get("name") for ident, hook in _map(new.get("hooks")).items() if _off(hook, "enabled", _map(before.get(ident)).get("enabled"))}
    if old.get("paused"):
        new["paused"] = True
    return changed


def _mail(new: dict, old: dict) -> dict:
    """What Kairos may do in each mail account. Sign-ins are in no backup, and these switches wait for the next one."""
    changed = {}
    accounts, before = (_map(side.get("accounts")) if "accounts" in side else side for side in (new, old))
    for ident, item in accounts.items():
        other = before.get(ident)
        if not isinstance(item, dict) or not isinstance(other, dict):
            continue
        was = copy.deepcopy(item)
        for name in ("read_enabled", "write_enabled"):
            _off(item, name, other.get(name))
        for name in ("send_off", "email_read_off", "email_write_off", "email_send_off", "email_filter_off"):
            if other.get(name):
                item[name] = True
        if isinstance(item.get("chosen"), list) and isinstance(other.get("chosen"), list):
            item["chosen"] = _both(item["chosen"], other["chosen"])
        if item != was:
            changed[ident] = item.get("email")
    return changed


def _phone(new: dict, old: dict) -> int:
    count = _off(new, "others_enabled", old.get("others_enabled")) + _off(new, "enabled", old.get("enabled"))
    if old.get("require_pin", True) and new.get("require_pin") is False:
        new["require_pin"] = True
        count += 1
    return count


def _mac(new: dict, old: dict) -> dict:
    """mac_sources.json: the bots that may read the Mac's messages and the like."""
    bots, before = _map(new.get("bots")), _map(old.get("bots"))
    was = copy.deepcopy(bots)
    for source in bots:
        bots[source] = _both(bots[source], before.get(source))
    return {ident: None for source in bots for ident in _list(was[source]) if ident not in bots[source]}


def _settings(new: dict, old: dict) -> int:
    was = copy.deepcopy(new)
    if "extra_allowed_tools" in new:
        new["extra_allowed_tools"] = _both(new["extra_allowed_tools"], old.get("extra_allowed_tools"))
    for name in ("approved_custom_tab_fingerprints", "approved_folder_tab_fingerprints"):
        if new.get(name):
            new[name] = {key: value for key, value in _map(new[name]).items() if _map(old.get(name)).get(key) == value}
    for name in ("disabled_tools", "disabled_user_tabs"):
        if old.get(name):
            new[name] = _either(new.get(name), old[name])
    for name in ("remote_access_enabled", "forge_terminal_remote"):
        _off(new, name, old.get(name))
    for name in _map(new.get("computer_use")):
        _off(new["computer_use"], name, _map(old.get("computer_use")).get(name))
    return sum(new.get(name) != was.get(name) for name in {*new, *was})


def _keys(new: list, old: list) -> int:
    kept = _both(new, old)
    count = len(new) - len(kept)
    new[:] = kept
    return count


def _safety(new: dict, old: dict) -> int:
    """The list of people nothing is sent to, and the kill switch."""
    was = copy.deepcopy(new)
    if old.get("blocked"):
        new["blocked"] = _either(new.get("blocked"), old["blocked"])
    if _map(old.get("halt")).get("on") and not _map(new.get("halt")).get("on"):
        new["halt"] = old["halt"]
    return int(new != was)


def _reaches(wide: str, narrow: str) -> bool:
    """An entry of a list of people: an address or a number, or a whole domain."""
    domain = wide.lstrip("@")
    return wide == narrow or "@" not in domain and narrow.endswith(("@" + domain, "." + domain))


def _sends(new: dict, old: dict) -> int:
    """send_rules.json: the owner's daily limits and stricter checks, and whom a bot may reach."""
    from core.send_rules import DEFAULTS
    was = copy.deepcopy(new)
    for name in ("per_person", "per_bot"):
        if isinstance(old.get(name), int) and old[name] < new.get(name, DEFAULTS[name]):
            new[name] = old[name]
    for name in ("ai_check", "recent_check", "money_check", "new_person_check", "prove_sends"):
        if old.get(name) is True:
            new[name] = True
    for name in ("ai_words", "deferred"):
        if old.get(name):
            new[name] = _either(new.get(name), old[name])
    lists = dict(_map(new.get("only_these")))
    for bot, listed in _map(old.get("only_these")).items():
        mine = _map(lists.get(bot))
        if not _map(listed).get("on"):
            continue
        if mine.get("on"):
            here, there = _list(mine.get("people")), _list(listed.get("people"))
            both = [who for who in here if any(_reaches(other, who) for other in there)]
            both += [who for who in there if who not in both and any(_reaches(other, who) for other in here)]
            listed = {"on": True, "people": both}
        lists[bot] = listed
    if lists:
        new["only_these"] = lists
    return int(new != was)


def _contact(new: dict, old: dict) -> int:
    """watch_backup.json: the other person who is told of an alert nobody answered."""
    if not new.get("email") or new["email"] == old.get("email"):
        return 0
    new["email"] = ""
    return 1


def _never_call(new: dict, old: dict) -> int:
    missing = [number for number in _list(old.get("blocked")) if number not in _list(new.get("blocked"))]
    if missing:
        new["blocked"] = [*_list(new.get("blocked")), *missing]
    return int(bool(missing))


def _reach(new: dict, old: dict) -> int:
    """reach_me.json: the one STOP on every channel, and "never" (an empty order), for every bot or for one."""
    was = copy.deepcopy(new)
    if isinstance(old.get("paused"), dict) and not new.get("paused"):
        new["paused"] = old["paused"]
    for kind in ("message", "call"):
        if old.get(kind) == []:
            new[kind] = []
    bots = dict(_map(new.get("bots")))
    for ident, held in _map(old.get("bots")).items():
        never = {kind: [] for kind in ("message", "call") if _map(held).get(kind) == []}
        if never:
            bots[ident] = {**_map(bots.get(ident)), **never}
    if bots:
        new["bots"] = bots
    return int(new != was)


def _teams(new: dict, old: dict) -> int:
    """bot_departments.json: a paused team may only read."""
    paused, count = {team.get("id") for team in _list(old.get("departments")) if team.get("paused") is True}, 0
    for team in _list(new.get("departments")):
        if team.get("id") in paused and team.get("paused") is not True:
            team["paused"] = True
            count += 1
    return count


def _spend(new: dict, old: dict) -> int:
    """bot_usage/settings.json: what the bots may cost in a month."""
    limit, mine = _map(old.get("budget")).get("monthly_usd"), _map(new.get("budget"))
    lower = _least(mine.get("monthly_usd"), limit)
    if lower == mine.get("monthly_usd"):
        return 0
    new["budget"] = {**mine, "monthly_usd": lower}
    return 1


def _paid(new: list, old: list) -> int:
    """connector_paid_calls.json: a paid request without an answer goes on asking. What the person said of one ("it didn't go through")
    counts only while they still said it, and one that was sent after the backup is not forgotten."""
    held = {row["id"]: row for row in _list(old) if isinstance(row, dict) and row.get("id")}
    mine = {row.get("id"): row for row in _list(new) if isinstance(row, dict)}
    for ident, row in held.items():
        if ident not in mine:
            if row.get("answer") != "not":
                new.append({**row, "state": "unanswered", "record": None})
        elif mine[ident].get("answer") != row.get("answer"):
            mine[ident].pop("answer", None)
    return 0


def _creative(new: dict, old: dict) -> int:
    """creative-connections.json: the same for what the Higgsfield add-on sent."""
    jobs = _list(new.get("jobs"))
    if not new:
        return 0
    mine = {job.get("id"): job for job in jobs if isinstance(job, dict)}
    for job in _list(old.get("jobs")):
        if isinstance(job, dict) and job.get("state") in ("pending", "uncertain"):
            if job.get("id") not in mine:
                jobs.append({**job, "state": "uncertain"})
            elif mine[job["id"]].get("state") == "reviewed":
                mine[job["id"]]["state"] = "uncertain"
    new["jobs"] = jobs
    return 0


def _chat_rights(path: str) -> dict:
    """sessions.db as its rule compares it: {chat: its approval, its level as a bot's conversation, its connectors}."""
    parts = "id, json_extract(doc,'$.permission_mode'), json_extract(doc,'$.thread.approval_mode'), json_extract(doc,'$.enabled_integration_ids'), json_extract(doc,'$.integrations_set_at')"
    with closing(_open(path)) as db:
        rows = db.execute(f"SELECT {parts} FROM sessions").fetchall() if _has(db, "sessions") else []
    return {row[0]: {"mode": row[1], "level": row[2], "apps": json.loads(row[3]) if isinstance(row[3], str) else None, "set": row[4] or 0} for row in rows}


def _chats(path: str, before: dict) -> int:
    """sessions.db: a chat's approval, a bot conversation's level and a chat's connectors."""
    mine, count = _chat_rights(path), 0
    with closing(sqlite3.connect(path)) as db, db:
        if not _has(db, "sessions"):
            return 0
        for ident, chat in mine.items():
            if ident not in before:         # not here any more: nothing in it was taken back
                continue
            mode, level, apps = chat["mode"], chat["level"], chat["apps"]
            had_mode, had_level, held = (before[ident].get(name) for name in ("mode", "level", "apps"))
            changes = []
            if mode == "auto" and had_mode != "auto":       # as session_manager.set_permission_mode does
                changes += ["$.permission_mode", '"base"', "$.codex_thread_id", "null", "$.antigravity_conversation_id", "null"]
            if had_level in RANK and (level is None or RANK[had_level] < RANK.get(level, 0)):
                changes += ["$.thread.approval_mode", json.dumps(had_level)]
            if held is not None:
                kept = held if apps is None else _both(apps, held)
                if kept != apps:
                    changes += ["$.enabled_integration_ids", json.dumps(kept)]
            if (before[ident].get("set") or 0) > chat["set"]:       # an app chosen for one message was switched off since
                changes += ["$.integrations_set_at", json.dumps(before[ident]["set"])]
            if changes:
                marks = ", ".join(["?, json(?)"] * (len(changes) // 2))
                db.execute(f"UPDATE sessions SET doc=json_set(doc, {marks}) WHERE id=?", (*changes, ident))
                count += 1
    return count


# -- which store follows which rule --------------------------------------------------------------------------------------

LINKS, ALWAYS, BOTS, PEOPLE, APPS, CHATS, SWITCHES, BLOCKS = KINDS = (
    "links", "always", "bots", "people", "apps", "chats", "switches", "blocks")
# (file, kind, rule, what an empty one is). A rule for a database is given its path, and what READ found in the other one.
RULES = (
    ("shares.db", LINKS, _shares, None),
    ("shared_library/index.json", LINKS, _library, {}),
    ("model_shares.json", LINKS, _models, {}),
    ("permissions.json", ALWAYS, _always, {}),
    ("unattended_keys.json", ALWAYS, _keys, []),
    ("bot_approval_state.json", ALWAYS, _confirmed, {}),
    ("agents.json", BOTS, _bots, {}),
    ("front_desk/state.json", BOTS, _kip, {}),
    ("mac_sources.json", BOTS, _mac, {}),
    ("connectors.json", PEOPLE, _connectors, {}),
    ("discord_bots.json", PEOPLE, _discord, {}),
    ("integrations.json", APPS, _servers, {}),
    ("connector_counts.json", APPS, _far, {}),
    ("hooks.json", APPS, _hooks, {}),
    ("email_accounts.json", APPS, _mail, {}),
    ("google_accounts.json", APPS, _mail, {}),
    ("microsoft_accounts.json", APPS, _mail, {}),
    ("sessions.db", CHATS, _chats, None),
    ("settings.json", SWITCHES, _settings, {}),
    ("phone_connection.json", SWITCHES, _phone, {}),
    ("watch_backup.json", SWITCHES, _contact, {}),
    ("safety_controls.json", BLOCKS, _safety, {}),
    ("safety_global.json", BLOCKS, _safety, {}),
    ("outbound_calls.json", BLOCKS, _never_call, {}),
    ("send_rules.json", BLOCKS, _sends, {}),
    ("reach_me.json", BLOCKS, _reach, {}),
    ("bot_departments.json", BLOCKS, _teams, {}),
    ("bot_usage/settings.json", BLOCKS, _spend, {}),
    ("connector_paid_calls.json", BLOCKS, _paid, []),
    ("creative-connections.json", BLOCKS, _creative, {}),
)


READ = {"shares.db": _grants, "sessions.db": _chat_rights}


# -- what the person took back after an earlier restore ------------------------------------------------------------------

_GONE = object()
# An older bot record gets these at the start (services/bot_record.py `upgrade`): the app's doing, not the person's.
FILLED = {"approval_mode": "full", "outbound": {"policy": "ask", "daily_cap": 25}, "place": "auto", "tool_scope": {"allow": [], "deny": []},
          "connector_scopes": {}, "always_allow": [], "browser_enabled": True, "browser_profile": "own", "connector_tools": None}
# Where a switch nobody set is on, so that a No is somebody's choice. Elsewhere a missing switch and No are the same.
_ON = {"agents.json", "integrations.json", "front_desk/state.json"}


# What `record` keeps of each store: only what its rule compares. "*" is every entry; ENTRIES is a list of approvals or
# commands, kept as fingerprints, since what they allow is a command line. scripts/test_restore_access.py asks for every store.
ENTRIES = object()
_MAIL = {"*": dict.fromkeys(("read_enabled", "write_enabled", "send_off", "email_read_off", "email_write_off", "email_send_off", "email_filter_off", "chosen"), True)}
KEPT = {
    "shared_library/index.json": {"items": {"*": {}}},
    "model_shares.json": {"*": {"grantees": True}},
    "permissions.json": {"rules": ENTRIES, "seeded": True},
    "unattended_keys.json": ENTRIES,
    "bot_approval_state.json": {"commands": {"*": ENTRIES}, "committed": True},
    "agents.json": {"*": dict.fromkeys((
        "approval_mode", "always_allow", "outbound", "outward_switches", "enabled", "daily_run_cap", "peers", "browser_enabled", "place",
        "browser_profile", "tool_scope", "integration_ids", "connector_tools", "connector_scopes", "grants_version"), True)},
    "front_desk/state.json": dict.fromkeys(("full_access", "kip_safety", "kip_safety_chosen", "kip_rules"), True),
    "mac_sources.json": {"bots": True},
    "connectors.json": {"*": {"allowed_senders": True, "open": True, "enabled": True}},
    "discord_bots.json": {"*": {"allowed_user_id": True, "voice_channel_id": True, "channels": [{"discord_channel_id": True, "mode": True}]}},
    "integrations.json": {"*": {"kind": True, "enabled": True, "tool_modes": True, "counts_credits": True, "counts_rule": True, "marked_credits": True, "paid_seen": True, "price_made_something": True, "told_costly": True}},
    "connector_counts.json": {"*": {"at": True, "rule": True, "costly": True}},
    "hooks.json": {"hooks": {"*": {"enabled": True}}, "paused": True},
    "email_accounts.json": {"accounts": _MAIL, **_MAIL}, "google_accounts.json": {"accounts": _MAIL, **_MAIL},
    "microsoft_accounts.json": {"accounts": _MAIL, **_MAIL},
    "settings.json": {"computer_use": {"*": bool}, **dict.fromkeys((
        "extra_allowed_tools", "approved_custom_tab_fingerprints", "approved_folder_tab_fingerprints", "disabled_tools", "disabled_user_tabs",
        "remote_access_enabled", "forge_terminal_remote"), True)},
    "phone_connection.json": {"others_enabled": True, "enabled": True, "require_pin": True},
    "watch_backup.json": {"email": True},
}


def _only(value, shape):
    """The part of a store that `shape` names, _GONE when it is something else."""
    if shape is True:
        return value
    if shape is bool:
        return value if isinstance(value, bool) else _GONE
    if shape is ENTRIES:
        return [{"is": _what(item), "id": _map(item).get("id")} for item in value] if isinstance(value, list) else _GONE
    if isinstance(shape, list):
        return [part for part in (_only(item, shape[0]) for item in value) if part is not _GONE] if isinstance(value, list) else _GONE
    if not isinstance(value, dict):
        return _GONE
    parts = {key: _only(part, shape.get(key, shape.get("*"))) for key, part in value.items() if key in shape or "*" in shape}
    return {key: part for key, part in parts.items() if part is not _GONE}


def _filled(name: str, store):
    """A store as the app has it once it has read it: an older bot record with the fields it lacks."""
    if name == "agents.json":
        store = copy.deepcopy(store)
        for bot in store.values():
            for key, value in FILLED.items() if isinstance(bot, dict) else ():
                bot.setdefault(key, copy.deepcopy(value))
    return store


def _approval(rule: dict) -> tuple:
    """An approval by what it allows, not by its id: given again since, it is the same right."""
    return tuple(rule.get(part) or None for part in ("tool", "content", "scope", "bot_id", "team_id", "op_kind", "action", "admin_only"))


def _kept(item) -> bool:
    """Whether this is an entry as `record` keeps it, and not one of a store that happens to have the same field."""
    return isinstance(item, dict) and set(item) == {"is", "id"} and isinstance(item["is"], str)


def _what(item) -> str:
    """What an entry of a list is about, as a fingerprint, so that it is found again in another copy."""
    if isinstance(item, dict):
        if _kept(item):
            return item["is"]
        if "behavior" in item:
            item = [item["behavior"] == "allow", *_approval(item)]
        elif "command" in item:
            item = [item["command"], item.get("cwd"), item.get("provider")]
        else:
            item = next((item[name] for name in ("id", "discord_channel_id") if item.get(name)), item)
    return hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest()


def _since(new, then, now, on: bool):
    """`new` as it would be had the person changed it as they changed `then` into `now`: what stayed the same between those two
    is as in `new`, so that comparing `new` with the result takes only what was taken back between them."""
    if then == now:
        return new
    if now is not _GONE and all(side is _GONE or isinstance(side, dict) for side in (new, then, now)):
        sides = [{} if side is _GONE else side for side in (new, then, now)]
        merged = {key: _since(*(side.get(key, _GONE) for side in sides), on) for key in {**sides[0], **sides[1], **sides[2]}}
        return {key: value for key, value in merged.items() if value is not _GONE}
    if isinstance(now, list) and all(side is _GONE or isinstance(side, list) for side in (new, then)):
        mine, before, after = ({_what(item): item for item in (() if side is _GONE else side)} for side in (new, then, now))
        kept = [_since(item, before[key], after[key], on) if key in before and key in after and not _kept(before[key]) else item
                for key, item in mine.items() if key in after or key not in before]
        return [*kept, *(item for key, item in after.items() if key not in before and key not in mine)]
    if then is _GONE and (now is None or now is False and not on):
        return new
    return now


def _final(new, old, name: str):
    """What holds from any copy, however old: a link that was ended, and a "never allow"."""
    if name == "shares.db":
        ended = {ident: row["revoked"] for ident, row in old["grants"].items() if row["revoked"]}
        return {**new, "grants": {ident: {**row, "revoked": ended.get(ident)} for ident, row in new["grants"].items()}}
    return {**new, "rules": [*_list(new.get("rules")), *(rule for rule in _list(old.get("rules")) if rule.get("behavior") != "allow")]}


_FINAL = ("shares.db", "permissions.json")


def record(data_dir: str, folders: list[str]) -> dict:
    """The rights as a restore left them, {folder: {store: what is compared in it}}, for the comparison above."""
    found = {}
    for folder in folders:
        stores = found[os.path.relpath(folder, data_dir).replace("\\", "/")] = {}
        for name, kind, _rule, empty in RULES:
            path = os.path.join(folder, *name.split("/"))
            if kind != BLOCKS and os.path.exists(path):
                store = _load(path, name, empty)
                stores[name] = store if name in READ else _only(_filled(name, store), KEPT[name])
    return found


def _ids(kept: dict) -> set:
    """What `_known` finds, from a record."""
    return {(kind, ident) for stores in kept.values() for kind, idents in (
        ("bot", _map(stores.get("agents.json"))), ("chat", _map(stores.get("sessions.db"))),
        ("rule", [_map(rule).get("id") for rule in _list(_map(stores.get("permissions.json")).get("rules"))]))
        for ident in idents if isinstance(ident, str) and ident}


def _load(path: str, name: str, empty):
    return READ[name](path) if name in READ else _read(path, empty)


def _open(path: str):
    """A database of the replaced data, read as it lies there with what its last run had not folded in yet."""
    return sqlite3.connect(f"file:{path.replace('%', '%25').replace('?', '%3f').replace('#', '%23')}?mode=ro", uri=True)


def _has(db, table: str) -> bool:
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone() is not None


def _read(path: str, empty):
    if not os.path.exists(path):
        return copy.deepcopy(empty)
    from core.atomic_io import read_text
    value = json.loads(read_text(path))        # tried again when the file is refused for a moment
    if not isinstance(value, type(empty)):
        raise ValueError(f"{os.path.basename(path)} is not what it should be")
    return value


def _known(folders: list[str]) -> tuple[set, bool]:
    """What only this install can know, the ids of its chats, bots and saved approvals, and whether all of it could be read."""
    found, whole = set(), True
    for folder in folders:
        try:
            found |= {("bot", ident) for ident, bot in _read(os.path.join(folder, "agents.json"), {}).items() if isinstance(bot, dict)}
            found |= {("rule", rule.get("id")) for rule in _list(_read(os.path.join(folder, "permissions.json"), {}).get("rules"))}
        except (OSError, ValueError, AttributeError):
            whole = False
            logger.warning("restore: could not read who %s belongs to", folder)
        path = os.path.join(folder, "sessions.db")
        if os.path.exists(path):
            try:
                with closing(_open(path)) as db:
                    found |= {("chat", row[0]) for row in db.execute("SELECT id FROM sessions")}
            except sqlite3.Error:
                whole = False
                logger.warning("restore: could not read the chats of %s", folder)
    return {(kind, ident) for kind, ident in found if isinstance(ident, str) and ident}, whole


# Stores whose settings hold somebody back: what was forbidden since holds even when the backup has no such file.
_HOLDS = {"permissions.json", "front_desk/state.json", "settings.json", "connector_counts.json"}
# What holds back without the person having set it: under Last restore there is nothing to check when it could not be compared.
_QUIET = {"connector_paid_calls.json", "creative-connections.json"}


def _damaged(path: str, since: float) -> bool:
    """Whether this store could not be read once since the backup and was begun anew (core/atomic_io.py keeps the copy):
    what is missing in it was lost, not taken back."""
    folder, name = os.path.split(path)
    stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(since))
    return os.path.isdir(folder) and any(
        other.startswith(f"{name}.corrupt-") and other[len(name) + 9:] >= stamp for other in os.listdir(folder))


def hold(data_dir: str, bases: list[tuple], folders: list[str], since: float = 0, after: tuple = ()) -> dict:
    """Compare every restored store with the one it replaces. `bases`: (folder, the id of its first account, whose stores may
    still lie at the top on one side); the first is what the rights are compared with, None when that copy is gone, and a block
    counts from every one, as do ended links and "never allow". `folders`: the data folder and each account's; `since`: when the
    backup was made; `after`: (what `record` kept at an earlier restore, the data that restore had become), whose difference is
    what the person took back in between. Returns {kind: how many}, the names where there are any, and the kinds nothing could be compared for: "unknown" (it was not
    here) and "unread" (it could not be read)."""
    kinds, names, missing = {kind: 0 for kind in KINDS}, {}, {"unknown": set(), "unread": set()}
    there = [base for base in bases if base[0]]

    def beside(folder: str, base: tuple) -> list[str]:
        top, rel = os.path.join("accounts", base[1]), os.path.relpath(folder, data_dir)
        return {".": [".", top], top: [top, "."]}.get(rel, [rel])

    def places(folder: str, base: tuple) -> list[str]:
        return [os.path.normpath(os.path.join(base[0], rel)) for rel in beside(folder, base)]

    every = list(dict.fromkeys([*folders, *(folder for base in there for folder in _restrictions(data_dir, base[0]))]))
    same, whole = False, True
    for folder in every if bases[0][0] else ():
        (mine, _all), (theirs, read) = _known([folder]), _known(places(folder, bases[0]))
        same, whole = same or bool(mine & theirs), whole and read

    joined = []         # each earlier restore, with whether its data is still that of the same install, and could be read
    for kept, base in after:
        (theirs, read) = _known([place for folder in every for place in places(folder, base)])
        joined.append((kept, base, bool(theirs & _ids(kept)), read))

    def compare(folder: str, name: str, kind: str, rule, empty, base: tuple, same: bool, whole: bool, as_if=None) -> Optional[str]:
        """One store with one base, or with what `as_if` makes of the two. Returns why it could not be compared, or None."""
        path = os.path.join(folder, *name.split("/"))
        olds = [os.path.join(place, *name.split("/")) for place in places(folder, base)] if base[0] else []
        old = next((p for p in olds if os.path.exists(p)), None)
        if not os.path.exists(path):
            # Only what holds back is carried in, from the very same place, and never beside the store itself.
            if (kind != BLOCKS and name not in _HOLDS or old is None or old != olds[0]
                    or any(os.path.exists(os.path.join(data_dir, os.path.relpath(p, base[0]))) for p in olds[1:])):
                return None
        why = ("unread" if any(_damaged(p, since) for p in olds) or not same and not whole and base[0]
               else "unknown" if old is None or not same else None)
        # A block always holds, whoever set it: it gives nobody anything.
        if why and not (kind == BLOCKS and old):
            return why
        try:
            try:
                new = _load(path, name, empty)
            except ValueError:
                return None         # not a store Kairos can use
            before = _load(old, name, empty)
            before = as_if(new, before) if as_if else before
            result = copy.deepcopy(new)
            changed = rule(path if empty is None else result, before)
        except (sqlite3.Error, OSError, ValueError, AttributeError, TypeError, KeyError):
            logger.exception("restore: %s of the replaced data could not be compared", name)
            return "unread"
        if empty is not None and result != new:
            from core.atomic_io import write_json_atomic
            os.makedirs(os.path.dirname(path), exist_ok=True)
            write_json_atomic(path, result)
        if isinstance(changed, dict):
            for ident, said in changed.items():
                key = (folder, "" if kind == BOTS else name, ident)
                names.setdefault(kind, {})[key] = names.get(kind, {}).get(key) or said
        else:
            kinds[kind] += changed
        return "unread" if why == "unread" else None

    for folder in every:
        for name, kind, rule, empty in RULES:
            reasons = [compare(folder, name, kind, rule, empty, base, same, whole) for base in (there if kind == BLOCKS else bases[:1])]
            path = os.path.join(folder, *name.split("/"))
            if kind == BLOCKS:      # on a new computer there was none to lose
                reason = "unread" if "unread" in reasons else "unknown" if same and reasons and all(reasons) else None
            else:
                reason = reasons[0]
            if reason and name not in _QUIET and (kind == BLOCKS or _gives(path, name, rule, empty)):
                missing[reason].add(kind)
            more = []
            if name in _FINAL:
                more += [compare(folder, name, kind, rule, empty, base, True, True, lambda new, old, name=name: _final(new, old, name))
                         for base in bases[1:]]
            for kept, base, linked, read in joined if kind != BLOCKS else ():
                then = next((kept[rel][name] for rel in (r.replace("\\", "/") for r in beside(folder, base)) if name in kept.get(rel, {})), None)
                if then is None and not any(os.path.exists(os.path.join(place, *name.split("/"))) for place in places(folder, base)):
                    continue        # neither had one: nothing was taken back in it
                more.append(compare(folder, name, kind, rule, empty, base, linked, read, lambda new, old, name=name, then=then, on=name in _ON: _since(
                    new, type(old)() if then is None else then, _filled(name, old), on)))
            if "unread" in more and _gives(path, name, rule, empty):
                missing["unread"].add(kind)
            elif "unknown" in more[len(bases) - 1 if name in _FINAL else 0:] and _gives(path, name, rule, empty):
                missing["unknown"].add(kind)
    if not bases[0][0]:         # with that copy its blocks are gone, and nobody can say whether there were any
        missing["unknown"].add(BLOCKS)
    for key, said in names.get(BOTS, {}).items():
        names[BOTS][key] = said or _name_of(key[0], key[2])
    found = {**kinds, **{kind: kinds[kind] + len(changed) for kind, changed in names.items()}}
    found["names"] = {kind: list(changed.values()) for kind, changed in names.items()}
    found.update({why: [kind for kind in KINDS if kind in missing[why]] for why in missing})
    return found


def _name_of(folder: str, ident: str) -> Optional[str]:
    try:
        return _map(_read(os.path.join(folder, "agents.json"), {}).get(ident)).get("name")
    except (OSError, ValueError):
        return None


def _gives(path: str, name: str, rule, empty) -> bool:
    """Whether a restored store gives anybody anything a person could have taken back."""
    if empty is None:
        return os.path.exists(path) and _live(path, name)
    try:
        return bool(os.path.exists(path) and rule(_read(path, empty), copy.deepcopy(empty)))
    except (ValueError, AttributeError, TypeError, KeyError):
        return False


def _restrictions(data_dir: str, replaced: str) -> list[str]:
    """The folder of an account made after the backup: its blocks and its kill switch still hold."""
    accounts = os.path.join(replaced, "accounts")
    names = sorted(os.listdir(accounts)) if os.path.isdir(accounts) else []
    return [os.path.join(data_dir, "accounts", name) for name in names if os.path.isdir(os.path.join(accounts, name))]


_RIGHTS = {"shares.db": ("grants", "revoked IS NULL AND (expires IS NULL OR expires > CAST(strftime('%s','now') AS INTEGER))"),
           "sessions.db": ("sessions", "json_extract(doc,'$.permission_mode')='auto'")}


def _live(path: str, name: str) -> bool:
    """Whether a restored database gives somebody anything."""
    table, given = _RIGHTS[name]
    try:
        with closing(_open(path)) as db:
            return _has(db, table) and db.execute(f"SELECT 1 FROM {table} WHERE {given}").fetchone() is not None
    except sqlite3.Error:
        return True


# -- the words under Last restore -----------------------------------------------------------------------------------------

_SAID = {LINKS: ("1 share", "{} shares"), ALWAYS: ("1 \"always allow\"", "{} \"always allow\""),
         BOTS: ("the level or access of 1 bot", "the level or access of {} bots"),
         PEOPLE: ("who may write in 1 message channel", "who may write in {} message channels"),
         APPS: ("1 connector or hook", "{} connectors or hooks"), CHATS: ("the approval or connectors of 1 chat", "the approval or connectors of {} chats"),
         SWITCHES: ("1 setting", "{} settings")}
_NAMED = {BOTS: "the level or access of {}", APPS: "{} (connectors or hooks)"}
_CHECK = {LINKS: "shares", ALWAYS: "\"always allow\"", BOTS: "your bots' levels and access", PEOPLE: "who may write in your message channels",
          APPS: "connectors and hooks", CHATS: "your chats' approval", SWITCHES: "Settings", BLOCKS: "what you blocked, limited or stopped"}
_WHY = {"unknown": "had nothing here to compare with", "unread": "could not read what was here"}
SHOWN = 3       # names, before "and 4 more"


def _and(parts: list[str]) -> str:
    return parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} and {parts[-1]}"


def _held(kind: str, count: int, names: list) -> str:
    """One kind in words: by name where there are names, else how many."""
    known = [name for name in (" ".join(str(name or "").split())[:40] for name in names) if name][:SHOWN]
    if kind in _NAMED and known:
        return _NAMED[kind].format(_and([*known, *([f"{count - len(known)} more"] if count > len(known) else [])]))
    one, more = _SAID[kind]
    return one if count == 1 else more.format(count)


def words(found: dict) -> str:
    """What was not given again, in plain sentences for Settings. Empty when there was nothing."""
    said, names = [], _map(found.get("names"))
    held = [_held(kind, found[kind], _list(names.get(kind))) for kind in _SAID if found.get(kind)]
    if held:
        said.append(f"Not here when you restored, so not given again: {_and(held)}.")
    if "ended" in _list(names.get(LINKS)):
        said.append("A link that ended stays ended: make a new one to share again.")
    if found.get(BLOCKS):
        said.append("What you blocked, limited or stopped since stays so.")
    if found.get("older_first"):
        said.append("This was compared with what was here before the older backup you restored first.")
    if found.get("after_unknown"):
        said.append("What you took back after that may work again.")
    for why, reason in _WHY.items():
        if found.get(why):
            said.append(f"Kairos {reason}, so what you took back after the backup may work again. Check {_and([_CHECK[kind] for kind in found[why]])}.")
    return " ".join(said)
