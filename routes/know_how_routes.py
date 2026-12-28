"""Shared know-how cards (services/know_how.py, specs/know-how.md). The owner is the signed-in account, never a body
field. Every route answers 404 "off" while the `know_how` host feature is off."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from core import accounts
from core.middleware import require_user
from services import know_how, know_how_learner

router = APIRouter(prefix="/api/know-how", tags=["know-how"])


class CardBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Optional[str] = Field(default=None, max_length=200)
    when_to_use: Optional[str] = Field(default=None, max_length=600)
    steps: Optional[list[str]] = Field(default=None, max_length=20)
    tools: Optional[list[str]] = Field(default=None, max_length=30)
    gotchas: Optional[list[str]] = Field(default=None, max_length=20)
    expected_revision: Optional[int] = None


class NewCardBody(CardBody):
    title: str = Field(max_length=200)
    steps: list[str] = Field(min_length=1, max_length=20)


class MergeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    drop_id: str = Field(max_length=40)


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    on: Optional[bool] = None
    learn: Optional[bool] = None
    use_key: Optional[bool] = None      # the page said that learning uses an API key and costs money


class ModeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: str = Field(max_length=10)


def _on() -> None:
    if not know_how.enabled():
        raise HTTPException(404, "Shared know-how is off.")


def _guard(call):
    _on()
    try:
        return call()
    except know_how.KnowHowError as error:
        raise HTTPException(error.status, str(error))


def _source_open(card: dict, user: str) -> dict:
    """The card with `source_open`: whether the chat it was learned in still exists and is this person's to open."""
    source = card["source"]
    open_ = False
    if source.get("kind") in ("chat", "bot", "kip") and source.get("ref"):
        from services import chat_live
        try:
            chat_live.require_session(source["ref"], user)
            open_ = True
        except HTTPException:
            pass
    return {**card, "source_open": open_}


def _status(user: str) -> dict:
    mine = know_how.settings(user)
    return {**mine, "helper": (state := know_how_learner.readiness()) == "ready", "learner": state,
            "paid_key": know_how_learner.paid_key(), "daily_limit": know_how_learner.DAILY_CAP,
            "ask_key": know_how_learner.asks_for_key(user), "key_agreed": know_how.key_agreed(user),
            "waiting": know_how.stats(user)["counts"]["waiting"]}


@router.get("/status")
def read_status(user: str = Depends(require_user)) -> dict:
    """The person's own switches, whether a model can write cards and if not why (`learner`), whether
    that costs money (`paid_key`, at most `daily_limit` requests a day) and still needs their yes (`ask_key`), and how many cards wait for an OK."""
    return _guard(lambda: _status(user))


@router.put("/status")
async def write_status(body: SettingsBody, user: str = Depends(require_user)) -> dict:
    def change():
        know_how.set_settings(user, turned_on=body.on, learn=body.learn, use_key=body.use_key)
        return _status(user)
    result = await run_in_threadpool(_guard, change)
    if body.use_key:
        know_how_learner.go_on(accounts.effective_account())      # here, on the loop its timer needs
    return result


class OfferBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: str = Field(max_length=4)
    use_key: bool = False               # the offer said that it uses an API key, which costs money


def _offer(user: str) -> dict:
    from core import host_features
    if not host_features.enabled(know_how.OFFER) or not know_how_learner.enabled():   # never offer what cannot happen
        raise HTTPException(404, "Not available on this Kairos.")
    state = know_how.offer(user)
    # "Some work has finished" is asked only of someone who could still be shown the card.
    return {**state, "worked": not state["answered"] and _worked(), "learner": know_how_learner.readiness(),
            "paid_key": know_how_learner.paid_key()}


def _worked() -> bool:
    from core import session_manager_store
    return bool(session_manager_store.find_runs(outcome="finished", limit=1))


@router.get("/offer")
def read_offer(user: str = Depends(require_user)) -> dict:
    """Whether to offer learning: `answered` (on any device), `worked` (some work has finished), and `learner`, which says
    whether a model can do it or why not, and `paid_key`: it would use an API key, which costs money."""
    return _guard(lambda: _offer(user))


@router.post("/offer")
def answer_offer(body: OfferBody, user: str = Depends(require_user)) -> dict:
    """yes or no, once for the account. Repeating or changing it here does nothing: Settings > Know-how is the switch."""
    def act():
        _offer(user)
        known = know_how.answer_offer(user, body.answer, body.use_key)
        return {**_offer(user), "first": known["first"]}
    return _guard(act)


@router.get("")
def list_cards(status: Optional[str] = Query(default=None, max_length=12), q: str = Query(default="", max_length=200),
               user: str = Depends(require_user)) -> dict:
    return _guard(lambda: {"cards": [_source_open(c, user) for c in
                                     know_how.list_cards(user, status if status in know_how.STATUSES else None, q)],
                           **know_how.stats(user)})


@router.post("")
def add_card(body: NewCardBody, user: str = Depends(require_user)) -> dict:
    fields = body.model_dump(exclude={"expected_revision"})
    return _guard(lambda: _source_open(know_how.add(user, fields, source={"kind": "person"}, by_person=True), user))


@router.get("/export")
def export_cards(user: str = Depends(require_user)) -> dict:
    return _guard(lambda: know_how.export(user))


@router.get("/bots/{bot_id}/mode")
def get_mode(bot_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: {"bot_id": bot_id, "mode": know_how.bot_mode(user, bot_id)})


@router.put("/bots/{bot_id}/mode")
def put_mode(bot_id: str, body: ModeBody, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: {"bot_id": bot_id, "mode": know_how.set_bot_mode(user, bot_id, body.mode)})


@router.delete("")
def forget_everything(user: str = Depends(require_user)) -> dict:
    return _guard(lambda: {"forgotten": know_how.forget_all(user)})


@router.get("/{card_id}")
def read_card(card_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: _source_open(know_how.get(user, card_id), user))


@router.put("/{card_id}")
def edit_card(card_id: str, body: CardBody, user: str = Depends(require_user)) -> dict:
    fields = body.model_dump(exclude={"expected_revision"}, exclude_none=True)
    return _guard(lambda: _source_open(know_how.edit(user, card_id, fields, expected_revision=body.expected_revision), user))


@router.post("/{card_id}/approve")
def approve_card(card_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: _source_open(know_how.approve(user, card_id), user))


@router.post("/{card_id}/retire")
def retire_card(card_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: _source_open(know_how.retire(user, card_id), user))


@router.post("/{card_id}/restore")
def restore_card(card_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: _source_open(know_how.restore(user, card_id), user))


@router.post("/{card_id}/merge")
def merge_card(card_id: str, body: MergeBody, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: _source_open(know_how.merge_cards(user, card_id, body.drop_id), user))


@router.delete("/{card_id}")
def forget_card(card_id: str, user: str = Depends(require_user)) -> dict:
    return _guard(lambda: know_how.forget(user, card_id))
