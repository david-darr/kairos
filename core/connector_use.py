"""One app's row in Settings > Connectors (host feature chat_app_results; Designs/Chats/Connected apps, boards Settings and
Set-two): what a person sets for a whole app in a few plain lines, over the per-tool modes that are already there.

- "Look things up": Allowed or Ask for the tools that only read (core/connector_modes.py), in every account of the app. A tool
  that was turned Off stays Off. Allowed changes nothing about the gate: a turn that read outside text still asks for a read
  that takes free text, and a tool that spends, shares or deletes is never among these, whatever its server calls it.
- What may cost credits is not a setting: core/app_spend.py asks every time. The page only says so, and says what it is: what
  makes something (`makes`), what changes something, such as renaming (`change`), and a look it cannot be sure of (`unsure`).
- "This app costs credits: ask me every time": the person's own mark on every account of the app (core/app_spend.py `mark`), for an
  app that says nothing of it. Only their own hand sets it and takes it back: this page, or a card they answer in a chat. Where
  Kairos sees itself that the app counts credits it is on and stays on.
- "Use in new chats": whether chats and bots that use every connector have the app. Off is the same mark an added account
  starts with (chat_opt_in): the app is there where it is chosen, with @ or in + > Connectors.
- "Use first": the account a model takes when nobody names one. A mark on the record (`use_first`); server and tool names stay
  as they are, so a saved rule for one account never comes to cover another (core/connector_accounts.py).
"""
import asyncio
from typing import Optional

from core import app_spend, connector_accounts, connector_modes, integrations

LOOK = (connector_modes.ALLOW, connector_modes.ASK)
SOME = "some"


def _group(item_id: str, data: dict) -> list[dict]:
    item = data.get(item_id)
    if not item or item.get("kind") != "mcp_server":
        raise KeyError(item_id)
    key = connector_accounts.connector_key(item)
    return [i for i in connector_accounts._items(data.values()) if connector_accounts.connector_key(i) == key]


def _sorted_tools(item: dict) -> dict:
    """The tools a model can be offered, by what the page says of them: look, change, make, and unsure: one that only reads by its
    own word, in an app that counts credits. Held ones are none of these."""
    out = {"look": [], "change": [], "make": [], "unsure": []}
    held = item.get("held_tools") or {}
    for name in sorted(item.get("discovered_tools") or {}):
        if name in held:
            continue
        if app_spend.enabled() and app_spend.spends(item, name):
            reads = connector_modes.kind_of(item, name) == "read" and app_spend.consequence(name) is None
            out["make" if app_spend.makes(name) else "unsure" if reads else "change"].append(name)
        elif connector_modes.kind_of(item, name) == "read" and not app_spend.asks_first(item, name):
            out["look"].append(name)
        else:
            out["change"].append(name)
    return out


def _acts(item: dict, name: str) -> str:
    """What a call of this tool meets: the person's choice, but Ask where it may cost something, also when it is Allowed."""
    mode = connector_modes.mode_of(item, name)
    return connector_modes.ASK if mode == connector_modes.ALLOW and app_spend.enabled() and app_spend.spends(item, name) else mode


def _said(modes: list[str]) -> Optional[str]:
    """allow, ask or off when all of them are; "some" when they differ; None when there is none."""
    return None if not modes else modes[0] if len(set(modes)) == 1 else SOME


def _row(items: list[dict]) -> dict:
    from core.rea_integration import is_rea
    look, change, kinds, makes, unsure, may_cost, uses = [], [], [], 0, 0, False, []
    local = any(is_rea(i) for i in items)
    for item in items:
        tools = _sorted_tools(item)
        look += [connector_modes.mode_of(item, name) for name in tools["look"]]
        change += [_acts(item, name) for name in tools["change"]]
        uses += [(used, connector_modes.mode_of(item, name)) for name in tools["look"] if app_spend.enabled() and (used := app_spend.used_unasked(item, name))]
        unsure += len(tools["unsure"])
        may_cost = may_cost or app_spend.enabled() and any(app_spend.spends(item, name) for name in tools["change"])
        makes += len(tools["make"])
        kinds += [app_spend.expects(name, {}).get("kind") for name in tools["make"]]
    return {"look": _said(look), "change": _said(change),
            "makes": {"tools": makes, "kinds": [k for k in ("picture", "video", "sound", "3d") if k in kinds]} if makes else None,
            # A look that may use something up and yet runs: said openly. `unasked`: every such one is Allowed.
            **({"look_uses": {"what": uses[0][0], "unasked": {mode for _, mode in uses} == {connector_modes.ALLOW}}} if any(mode != connector_modes.OFF for _, mode in uses) else {}),
            "unsure": unsure, "may_cost": may_cost, "credits": None if local or not app_spend.enabled() else _credits(items),
            "held": sum(len(i.get("held_tools") or {}) for i in items),
            "new_chats": None if local else any(not i.get("chat_opt_in") for i in items)}


def _credits(items: list[dict]) -> dict:
    """Whether the app counts credits: `counts` in any account, `on` for the switch, `fixed` where Kairos sees it itself, so that the
    person's mark changes nothing. An account whose tools were never read says nothing yet."""
    read = [i for i in items if i.get("discovered_tools")] or items
    return {"counts": any(app_spend.counts_credits(i) for i in read), "on": all(app_spend.counts_credits(i) for i in read),
            "fixed": all(app_spend.seen_to_count(i) for i in read)}


def overview() -> list[dict]:
    """Every connector as the page draws it: its accounts (core/connector_accounts.groups) and the lines under them. Names,
    states and counts only."""
    data = integrations._load()
    return [{"key": group["key"], "product": group["product"], "accounts": group["accounts"],
             **_row([data[account["id"]] for account in group["accounts"]])}
            for group in connector_accounts.groups(data.values())]


def _one(item_id: str) -> dict:
    return next(row for row in overview() if any(account["id"] == item_id for account in row["accounts"]))


async def ask_credits(item_id: str) -> dict:
    """The app's row after asking what each of its accounts has left (core/app_spend.balance: a free read, at most once a minute).
    Not contacted: an app without such a tool, one whose tools wait to be looked over, and one that takes no credits of its own,
    such as a bank: what somebody has there is not this page's to read."""
    asked = [item["id"] for item in _group(item_id, integrations._load()) if connector_accounts.takes_credits(item)
             and any(app_spend.is_balance_tool(item, name) for name in _sorted_tools(item)["look"])]
    await asyncio.gather(*(app_spend.balance(account) for account in asked))
    return _one(item_id)


def set_look(item_id: str, mode: str) -> dict:
    if mode not in LOOK:
        raise ValueError("Look things up is Allowed or Ask.")
    items = _group(item_id, integrations._load())
    wanted = {item["id"]: [n for n in _sorted_tools(item)["look"]] for item in items}
    if not any(wanted.values()):
        raise ValueError("No tool that looks things up was found yet. Refresh its tools first.")
    all_off = all(connector_modes.mode_of(item, name) == connector_modes.OFF for item in items for name in wanted[item["id"]])
    for item in items:
        names = [n for n in wanted[item["id"]] if all_off or connector_modes.mode_of(item, n) != connector_modes.OFF]
        if names:
            connector_modes.set_modes(item["id"], {name: mode for name in names})
    return _one(item_id)


def set_credits(item_id: str, on: bool) -> dict:
    """The person's own word that this app costs credits, for every account of it, or that word taken back."""
    items = _group(item_id, integrations._load())
    now = _row(items)["credits"]
    if now is None:
        raise ValueError("That is not available for this connector.")
    if now["fixed"]:
        raise ValueError("Kairos sees itself that this app counts credits, so it asks every time.")
    for item in items:
        app_spend.mark(item["id"], on)
    return _one(item_id)


def _markable() -> list[tuple[str, list[dict]]]:
    """Each connector the person's mark can change: its product's name and its records."""
    if not app_spend.enabled():
        raise ValueError("That setting is not available on this Kairos.")
    data = integrations._load()
    rows = [(group["product"], [data[account["id"]] for account in group["accounts"]]) for group in connector_accounts.groups(data.values())]
    return [(name, items) for name, items in rows if not (_row(items)["credits"] or {"fixed": True})["fixed"]]


def credit_apps() -> list[str]:
    """The connectors the person marked, by name, as a chat reads them; not those Kairos knows itself."""
    return [name for name, items in _markable() if any(i.get("marked_credits") for i in items)]


def clean_credit_apps(names: list) -> list[str]:
    """These names as the page writes them, each once; ValueError for one that is no connector here or needs no mark."""
    can, every = [name for name, _ in _markable()], [group["product"] for group in connector_accounts.groups()]
    out = []
    for wanted in names:
        said = str(wanted).strip().lower()
        found = [name for name in every if name.lower() == said]
        if len(found) > 1:
            raise ValueError(f"There are two connectors named {found[0]}. Set it on the page, Settings > Connectors.")
        if not found:
            raise ValueError(f"There is no connector named {str(wanted)[:60]}. There is: {', '.join(every) or 'none'}.")
        if found[0] not in can:
            raise ValueError(f"{found[0]} needs no mark: Kairos sees itself that it counts credits, or it runs on this computer.")
        if found[0] not in out:
            out.append(found[0])
    return out


def save_credit_apps(names: list) -> list[str]:
    """The whole list: these are marked, every other connector is not."""
    names = clean_credit_apps(names)
    for name, items in _markable():
        for item in items:
            app_spend.mark(item["id"], name in names)
    return credit_apps()


def set_new_chats(item_id: str, on: bool) -> dict:
    data = integrations._load()
    items = _group(item_id, data)
    if _row(items)["new_chats"] is None:
        raise ValueError("This connector is chosen in each chat.")
    if on and any(not item.get("chat_opt_in") for item in items):
        return _one(item_id)        # it is on already; an account that was left out stays out
    first = connector_accounts.used_first(items)
    for item in items:      # `on_before`: which accounts were on, so that turning it on again gives those back and no other
        if on:
            if item.pop("on_before", None) or item["id"] == first["id"]:
                item.pop("chat_opt_in", None)
        elif not item.get("chat_opt_in"):
            item["chat_opt_in"] = item["on_before"] = True
    integrations._save(data)
    return _one(item_id)


def use_first(item_id: str) -> dict:
    data = integrations._load()
    items = _group(item_id, data)
    if len(items) < 2:
        raise ValueError("There is only one account.")
    if not data[item_id].get("enabled", True):
        raise ValueError("That account is switched off. Turn it on first.")
    if connector_accounts.signed_out(data[item_id]):
        raise ValueError("That account is signed out. Sign in first.")
    in_new_chats = any(not item.get("chat_opt_in") for item in items)
    for item in items:
        item.pop("use_first", None)
    data[item_id]["use_first"] = True
    if in_new_chats:
        data[item_id].pop("chat_opt_in", None)
    integrations._save(data)
    return _one(item_id)
