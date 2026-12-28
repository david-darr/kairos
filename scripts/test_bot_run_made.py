"""What a bot's own run made, for the same bot going on with the same job (services/bot_run_made.py; F69 check 01).
Real cards, runs, handoffs, stores and tools; the models are scripted.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_run_made.py"""
import asyncio
import io
import os
import sys
import unittest
from contextlib import asynccontextmanager, contextmanager, nullcontext
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="kairos-run-made-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

from PIL import Image

from core import bot_assignments, design_store, host_features, outbox, runs, task_scheduler, tool_registry, video_store
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import agent_handoff, bot_departments, bot_room_review, bot_run_made
from services.agent_service import agent_service
from services.bot_attention import legacy_owner
from services.task_service import task_service

ME = legacy_owner()
ACCEPT, REVISE = "REVIEW: ACCEPT", "REVIEW: REVISE\nAnother one, please."
BEATS = [{"id": "open", "kind": "title", "bars": 2, "text": "Working title"}, {"id": "end", "kind": "end", "bars": 2, "text": "Soon"}]


def plain(reply):
    return reply if isinstance(reply, str) else getattr(reply, "text", str(reply))


class Brain:
    """A bot's model: each turn is a function given `call`, which goes through the real tool layer as that bot."""
    pending_reference_taint = False
    turns, over_http = {}, False
    steps = None        # a list: what a turn calls is shown as the steps of its run, as a real model's is, also when it fails

    def __init__(self, card, session_id):
        self.agent_id, self.session_id, self.card_id = card["agent_id"], session_id, card["id"]

    async def connect(self): pass

    async def disconnect(self): pass

    async def events(self, prompt, stream=True):
        Brain.prompt = str(prompt)
        ctx = tool_registry.ToolContext(session_id=self.session_id, agent_id=self.agent_id, turn_taint=TurnTaint(), owner_user=ME,
                                        source_card_id=self.card_id if Brain.over_http else None)
        Brain.ctx = ctx
        waiting = Brain.turns.get(self.agent_id) or []
        turn = waiting.pop(0) if waiting else "Done."
        went_wrong = None
        if callable(turn):
            token = agent_service._current.set(None) if Brain.over_http else None    # as a command line's call arrives
            try:
                turn = await turn(lambda name, args: self.call(name, args, ctx)) or "Done."
            except Exception as error:
                if Brain.steps is None:
                    raise
                went_wrong = error
            finally:
                if token:
                    agent_service._current.reset(token)
        for number, (name, args) in enumerate(Brain.steps or []):
            yield runs.tool_started(str(number), name, args)
        if went_wrong:
            raise went_wrong
        yield runs.text(turn)
        yield runs.result(False)

    async def call(self, name, args, ctx):
        if Brain.steps is not None:
            Brain.steps.append((name, args))
        return plain(await tool_registry.call(name, args, ctx, tool_registry.CLAUDE))


@asynccontextmanager
async def no_checkpoints(*args, **kwargs):
    yield


class Case(unittest.TestCase):
    def setUp(self):
        Brain.turns, Brain.over_http, Brain.steps = {}, False, None
        self.nora, self.cole = (agent_service.create(name, role=name)["id"] for name in ("Nora", "Cole"))
        self.team = bot_departments.create("Launch", [self.nora, self.cole], ME)
        for target, name, does in ((task_scheduler, "_task_brain", lambda task, session_id=None: Brain(task, session_id)),
                                   (task_scheduler.file_checkpoints, "around_turn", no_checkpoints),
                                   (task_scheduler.events, "emit", None), (agent_service, "_announce", None), (outbox, "kick", None)):
            patcher = patch.object(target, name, side_effect=does)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self.clean)

    def clean(self):
        for bot in (self.nora, self.cole):
            task_service.delete_agent_work(bot)
            agent_service.delete(bot)
        bot_departments.delete(self.team["id"], ME)

    def film(self, title="Lantern", owner=ME, key=None):
        return video_store.create(title, look="nordic", beats=BEATS, owner=owner, chat_key_=key or f"agent:{self.nora}")

    async def make_and_ask(self, call):
        """Nora's card run: she makes the film and asks Cole for the words."""
        await call("video_create", {"title": "Lantern", "look": "nordic", "beats": BEATS})
        await call("coordinate_bots", {"bot_ids": [self.cole], "message": "Write the line.", "done_when": "One line."})

    def job(self, last, before_last=lambda: None, make=None, cole="A light for every path.", reviews=(ACCEPT,)):
        """Nora's card, Cole's card, her review of it, and her last turn with it. `before_last` runs just before that turn.
        With several `reviews`, `cole` is his turn for each round; a review by the person is "person: approve" or
        "person: feedback"."""
        async def settle():
            for _ in range(20):
                await asyncio.sleep(0.01)

        async def run_card(bot):
            card = next(t for t in task_service.list_tasks() if t["agent_id"] == bot and t["status"] == "ready")
            await task_scheduler.start_run(task_service.claim_next_card(card_id=card["id"]))
            await settle()

        async def last_turn(call):
            before_last()
            return await last(call)

        async def go():
            Brain.turns = {self.nora: [make or self.make_and_ask, *(r for r in reviews if r.startswith("REVIEW")), last_turn],
                           self.cole: cole if isinstance(cole, list) else [cole]}
            self.card = task_service.create_task("Launch film", "Make it.", "card", status="ready", agent_id=self.nora, owner_user=ME)
            await run_card(self.nora)
            for review in reviews:
                (node,) = [n for n in bot_assignments.tree(bot_id=self.cole) if n["status"] not in bot_assignments.TERMINAL]
                person = review.startswith("person: ")
                bot_assignments.update(node["id"], review={**node["review"], "by": "person" if person else None})
                await run_card(self.cole)
                await agent_handoff.review_pending()
                await settle()
                if person:
                    bot_room_review.verdict(bot_assignments.get(node["id"]), review.removeprefix("person: "), "Another one, please.")
            await agent_handoff.wake_batches()
            await settle()
        # With the person as a reviewer, her last turn comes after the last review, as it does while another teammate of the
        # same handoff still works; otherwise it may come by itself.
        held = any(r.startswith("person") for r in reviews)
        with patch.object(agent_handoff, "schedule_wake") if held else nullcontext():
            asyncio.run(go())
        self.assertEqual(Brain.turns, {self.nora: [], self.cole: []}, "every planned turn came")
        return self.chat()

    def chat(self):
        return next(t["requester"]["session_id"] for t in task_service.list_tasks() if t["agent_id"] == self.cole)

    def made(self):
        return [m["id"] for run in task_service.list_runs(self.card["id"]) for m in run.get("made") or []]

    @contextmanager
    def second_accounts_chat(self):
        """The same handoff, given its turn in another account's chat with the same bot: everything about the turn is right
        except whose chat it is. Yields that chat's tool context and the handoff."""
        asked = next(t["requester"] for t in task_service.list_tasks() if t["agent_id"] == self.cole)
        other = session_manager.create_session("Second account", owner_user="mallory")
        agent_service.make_agent_chat(other["id"], agent_service.get(self.nora))
        handoff = {**asked, "session_id": other["id"]}
        with bot_run_made.continuing(handoff):
            self.assertIn(other["id"], bot_run_made._TURNS)
            yield tool_registry.ToolContext(session_id=other["id"], agent_id=self.nora, turn_taint=TurnTaint(),
                                            owner_user="mallory"), handoff

    def edit(self, call, ident=None):
        return call("video_edit", {**({"video_id": ident} if ident else {}),
                                   "ops": [{"op": "set", "id": "open", "field": "text", "value": "New"}]})


class OwnFilms(Case):
    def test_the_last_turn_may_use_the_film_and_nothing_is_left_after_it(self):
        said = []

        async def last(call):
            said.append(await self.edit(call, self.made()[0]))
            said.append(await self.edit(call))             # it is also "this chat's film" when none is named
        chat = self.job(last)
        self.assertNotIn("Not run", said[0])
        self.assertNotIn("Not run", said[1])
        (ident,) = self.made()
        film = video_store.get(ident)
        self.assertEqual((film["version"], film["chat_ids"]), (3, [f"agent:{self.nora}"]))
        self.assertEqual(bot_run_made._TURNS, {})
        after = tool_registry.ToolContext(session_id=chat, agent_id=self.nora, turn_taint=TurnTaint(), owner_user=ME)
        self.assertIn("cannot change that video", asyncio.run(self.edit(lambda n, a: self.direct(n, a, after), ident)))

    def test_a_second_accounts_chat_with_that_bot_gets_no_film(self):
        seen = []

        async def last(call):
            seen.append([f["id"] for f in bot_run_made.films(Brain.ctx)])
            with self.second_accounts_chat() as (ctx, _):
                seen.append(bot_run_made.films(ctx))
                seen.append(await self.edit(lambda n, a: self.direct(n, a, ctx), self.made()[0]))
        self.job(last)
        self.assertEqual(seen[:2], [self.made(), []])
        self.assertIn("cannot change that video", seen[2])
        self.assertEqual(video_store.get(self.made()[0])["version"], 1)

    async def direct(self, name, args, ctx):
        return plain(await tool_registry.call(name, args, ctx, tool_registry.CLAUDE))

    def test_a_command_lines_calls_are_known_by_their_card(self):
        """Codex's calls come in over HTTP, outside the run's own scope (core/tool_access.py)."""
        Brain.over_http, said = True, []

        async def last(call):
            said.append(await self.edit(call, self.made()[0]))
        self.job(last)
        self.assertNotIn("Not run", said[0])

    def test_only_what_that_run_made(self):
        read, before = self.film("Read, not made"), self.film("From another day")
        said = []

        async def make(call):
            await call("video_outline", {"video_id": read["id"]})
            await self.make_and_ask(call)

        async def last(call):
            said.extend([await self.edit(call, read["id"]), await self.edit(call, before["id"])])
        self.job(last, make=make)
        self.assertEqual(len(self.made()), 1)
        for reply in said:
            self.assertIn("cannot change that video", reply)

    def refused(self, before_last):
        said = []

        async def last(call):
            said.append(await self.edit(call, self.made()[0]))
        self.job(last, before_last)
        self.assertRegex(said[0], "Not (run|allowed)")
        return said[0]

    def test_not_after_the_job_was_stopped(self):
        """The card belongs to a step of a job, and that job is cancelled just before the turn."""
        def stopped():
            node = bot_assignments.admit({"kind": "chat", "session_id": "person", "run_id": "r"}, self.nora, "Make it.")
            task_service.get_task(self.card["id"])["assignment_id"] = node["id"]
            self.assertEqual(bot_assignments.cancel(node["id"])["status"], "cancelled")
        self.assertIn("cannot change that video", self.refused(stopped))

    def test_not_after_the_film_was_deleted(self):
        self.refused(lambda: video_store.delete(self.made()[0]))

    def test_not_once_the_film_is_no_longer_this_bots(self):
        def move():
            film = video_store.get(self.made()[0])
            video_store.write_json_atomic(str(video_store._folder(film["id"]) / "project.json"), {**film, "chat_ids": ["elsewhere"]})
        self.assertIn("cannot change that video", self.refused(move))

    def test_not_for_another_persons_film(self):
        def give():
            film = video_store.get(self.made()[0])
            video_store.write_json_atomic(str(video_store._folder(film["id"]) / "project.json"), {**film, "owner": "mallory"})
        self.assertIn("cannot change that video", self.refused(give))

    def test_not_once_the_bot_lost_studio(self):
        """The person takes Studio's tools from the bot on its Access page, between its run and its last turn."""
        said = self.refused(lambda: agent_service.update(self.nora, tool_scope={"allow": [], "deny": ["native:video_edit"]}))
        self.assertIn("tool selection excludes video_edit", said)

    def test_another_bot_in_that_chat_gets_nothing(self):
        seen = []

        async def last(call):
            mine = Brain.ctx
            video_store.link_chat(self.made()[0], f"agent:{self.cole}")     # even a film that is Cole's too
            other = tool_registry.ToolContext(session_id=mine.session_id, agent_id=self.cole, owner_user=ME)
            person = tool_registry.ToolContext(session_id=mine.session_id, owner_user=ME)
            elsewhere = tool_registry.ToolContext(session_id="another", agent_id=self.nora, owner_user=ME)
            seen.extend(len(bot_run_made.films(ctx)) for ctx in (mine, other, person, elsewhere))
        self.job(last)
        self.assertEqual(seen, [1, 0, 0, 0])


class AcceptedResults(Case):
    """Host feature bot_accepted_results, as it is when it is on."""
    ON = True

    def setUp(self):
        super().setUp()
        patcher = patch.dict(host_features.FEATURES, {bot_run_made.FEATURE: self.ON})
        patcher.start()
        self.addCleanup(patcher.stop)

    def show(self, design_id, colour, board=None):
        """A picture on the design's first board (or none: only saved beside it), as Cole's tools leave it."""
        out = io.BytesIO()
        Image.new("RGB", (24, 24), colour).save(out, "PNG")
        asset = design_store.add_asset(design_id, out.getvalue(), "png")
        if board is not False:
            def edit(draft, files):
                files[next(iter(draft["boards"]))] = f'<main><img src="{asset}"></main>'
                return None, "A picture"
            design_store.change(design_id, edit, by="Cole", tool="test")
        return asset

    async def cover(self, call):
        await call("design_create", {"title": "Cover", "look": "nordic", "boards": [{"title": "Cover", "frame": "slide"}]})
        (self.design,) = [d["id"] for d in design_store.designs_for_chat(f"agent:{self.cole}")]
        self.first = self.show(self.design, "green")
        self.loose = self.show(self.design, "blue", board=False)
        return "The cover is ready."

    def copy(self, before_last=lambda: None, ask=None, design=None, cole=None):
        said = []

        async def last(call):
            self.taint = Brain.ctx.turn_taint
            said.append(await call("video_add_image", {"video_id": self.made()[0], "source": {
                "design_id": design() if design else self.design, "asset": ask() if ask else self.first}}))
            self.sources = list(self.taint.sources)
        self.chat_id = self.job(last, before_last, cole=cole or self.cover)
        return said[0]

    def test_the_accepted_picture_is_copied_and_the_design_is_left_alone(self):
        before = []
        said = self.copy(lambda: before.append(design_store.manifest(self.design)))
        self.assertIn("Image copied", said)
        film = self.made()[0]
        self.assertEqual(video_store.asset_path(film, self.first[7:]).read_bytes(),
                         design_store.asset_path(self.design, self.first[7:]).read_bytes())
        self.assertEqual(design_store.manifest(self.design), before[0], "nothing on the design changed, its chats included")
        self.assertIn("design content", self.sources, "the turn knows it took in outside content")
        self.assertIn(f"design_id {self.design}", Brain.prompt)
        self.assertIn(self.first, Brain.prompt)
        self.assertNotIn(self.loose, Brain.prompt)

    def test_copying_is_all_it_allows(self):
        said = []

        async def last(call):
            said.append(await call("design_edit", {"design_id": self.design, "board": "cover", "ops": []}))
            said.append(await call("design_outline", {"design_id": self.design}))
        self.job(last, cole=self.cover)
        for reply in said:
            self.assertIn("cannot change that design", reply)

    def test_not_a_picture_that_was_never_on_a_board(self):
        self.assertIn("cannot change that design", self.copy(ask=lambda: self.loose))

    def test_not_a_picture_put_there_after_the_result_came_in(self):
        later = []
        said = self.copy(lambda: later.append(self.show(self.design, "red")), ask=lambda: later[0])
        self.assertIn("cannot change that design", said)

    def test_the_version_accepted_still_counts_after_a_later_change(self):
        self.assertIn("Image copied", self.copy(lambda: self.show(self.design, "red")))

    def test_another_design_of_that_bot_stays_its_own(self):
        other, _ = design_store.create("Not for Nora", owner=ME, chat_key_=f"agent:{self.cole}", by="Cole", design_system="nordic")
        picture = self.show(other["id"], "yellow")

        async def cover(call):
            await call("design_create", {"title": "Cover", "look": "nordic", "boards": [{"title": "Cover", "frame": "slide"}]})
            self.design = next(d["id"] for d in design_store.designs_for_chat(f"agent:{self.cole}") if d["id"] != other["id"])
            self.first = self.show(self.design, "green")
            await call("design_outline", {"design_id": other["id"]})
        self.assertIn("cannot change that design", self.copy(ask=lambda: picture, design=lambda: other["id"], cole=cover))

    def test_not_a_result_of_an_earlier_job(self):
        """Accepted then, by the same bot from the same teammate, for other work."""
        async def nothing(call):
            pass
        self.job(nothing, cole=self.cover)
        earlier, picture = self.design, self.first
        self.assertIn("cannot change that design", self.copy(ask=lambda: picture, design=lambda: earlier, cole="Words only."))

    def after_rounds(self, turns, reviews):
        """Cole's turns, each reviewed; then which of the pictures they returned Nora can copy: names, and the names in
        her prompt. A turn is a function of (call, made), where `made` maps a name to its (design, picture)."""
        made, copied = {}, []

        def round_(turn):
            async def go(call):
                await turn(call, made)
            return go

        async def last(call):
            for name, (design, picture) in made.items():
                reply = await call("video_add_image", {"video_id": self.made()[0], "source": {"design_id": design, "asset": picture}})
                if "Image copied" in reply:
                    copied.append(name)
        self.job(last, cole=[round_(turn) for turn in turns], reviews=reviews)
        self.assertEqual([name for name, (_, picture) in made.items() if picture in Brain.prompt], copied, "told what it may copy")
        return copied

    def makes(self, name, colour):
        async def turn(call, made):
            await call("design_create", {"title": name, "look": "nordic", "boards": [{"title": "Cover", "frame": "slide"}]})
            design = next(d["id"] for d in design_store.designs_for_chat(f"agent:{self.cole}") if d["title"] == name)
            made[name] = (design, self.show(design, colour))
        return turn

    def allowed(self, *names):
        return list(names) if self.ON else []

    def test_not_a_design_that_was_sent_back(self):
        """AR45: only the second attempt was accepted."""
        self.assertEqual(self.after_rounds([self.makes("one", "green"), self.makes("two", "red")], [REVISE, ACCEPT]),
                         self.allowed("two"))

    def test_a_design_sent_back_twice_does_not_return_in_a_third_round(self):
        self.assertEqual(self.after_rounds([self.makes("one", "green"), self.makes("two", "red"), self.makes("three", "blue")],
                                           [REVISE, REVISE, ACCEPT]), self.allowed("three"))

    def test_a_design_corrected_after_it_was_sent_back_counts_as_it_is_now(self):
        async def corrects(call, made):
            design, _ = made["one"]
            made["one, corrected"] = (design, self.show(design, "red"))
        self.assertEqual(self.after_rounds([self.makes("one", "green"), corrects], [REVISE, ACCEPT]),
                         self.allowed("one, corrected"))

    def test_a_design_sent_back_and_only_renamed_resized_copied_or_noted_does_not_count(self):
        """AR48: each of these raises the design's version, and none changes what its boards show."""
        versions = []

        async def tidies(call, made):
            design, _ = made["one"]
            for args in ({"action": "rename_design", "title": "A better name"}, {"action": "rename", "board": "1", "title": "Front"},
                         {"action": "resize", "board": "1", "w": 900, "h": 700},
                         {"action": "note", "text": "Better now", "x": 1, "y": 1}, {"action": "duplicate", "board": "1"}):
                before = design_store.manifest(design)["version"]
                reply = await call("design_boards", {"design_id": design, **args})
                versions.append((args["action"], design_store.manifest(design)["version"] - before, reply[:90]))
            await self.makes("two", "red")(call, made)
        self.assertEqual(self.after_rounds([self.makes("one", "green"), tidies], [REVISE, ACCEPT]), self.allowed("two"))
        self.assertEqual([v[1] for v in versions], [1] * 5, versions)

    def test_going_back_to_what_was_sent_back_first_does_not_count(self):
        def redraws(name, colour):
            async def turn(call, made):
                design = made["one"][0]
                made[name] = (design, self.show(design, colour))
            return turn
        self.assertEqual(self.after_rounds([self.makes("one", "green"), redraws("red", "red"), redraws("green again", "green")],
                                           [REVISE, REVISE, ACCEPT]), [])

    def test_an_earlier_rounds_design_is_gone_when_the_person_reviews_the_next(self):
        """The person's yes is not this bot's own, and what the bot had sent back was never accepted by anyone."""
        self.assertEqual(self.after_rounds([self.makes("one", "green"), self.makes("two", "red")], [REVISE, "person: approve"]), [])

    def test_not_a_design_the_person_sent_back(self):
        self.assertEqual(self.after_rounds([self.makes("one", "green"), self.makes("two", "red")], ["person: feedback", ACCEPT]),
                         self.allowed("two"))

    def test_not_the_pictures_of_a_references_board(self):
        """What a design was made from (a web page, the real app) is not what the teammate made."""
        async def references(call):
            await self.cover(call)

            def mark(draft, files):
                draft["boards"][next(iter(draft["boards"]))]["placeholder"] = True
                return None, "References"
            design_store.change(self.design, mark, by="Cole", tool="test")
        self.assertIn("cannot change that design", self.copy(cole=references))

    def refuse(self, before_last):
        self.assertIn("Not run", self.copy(before_last))

    def test_not_from_another_team(self):
        self.refuse(lambda: agent_service.update(self.cole, section="Elsewhere"))

    def test_not_another_persons_design(self):
        self.refuse(lambda: self.rewrite(owner="mallory"))

    def test_not_a_design_taken_from_the_bot(self):
        self.refuse(lambda: self.rewrite(chat_ids=["elsewhere"]))

    def test_not_a_deleted_design(self):
        self.refuse(lambda: design_store.delete(self.design))

    def rewrite(self, **fields):
        design_store.write_json_atomic(str(design_store._folder(self.design) / "design.json"),
                                       {**design_store.manifest(self.design), **fields})

    def test_not_a_result_that_was_not_accepted(self):
        def undecided():
            (node,) = bot_assignments.tree(bot_id=self.cole)
            bot_assignments.update(node["id"], review={**node["review"], "state": "escalated"})
        self.refuse(undecided)

    def test_a_second_accounts_chat_with_that_bot_gets_no_picture(self):
        seen = []

        async def last(call):
            asked = next(t["requester"] for t in task_service.list_tasks() if t["agent_id"] == self.cole)
            seen.append((bool(bot_run_made.picture(Brain.ctx, self.design, self.first)), self.first in bot_run_made.told(asked)))
            with self.second_accounts_chat() as (ctx, handoff):
                seen.append((bool(bot_run_made.picture(ctx, self.design, self.first)), self.first in bot_run_made.told(handoff)))
                own = video_store.create("Theirs", look="nordic", beats=BEATS, owner="mallory", chat_key_=ctx.session_id)
                seen.append(plain(await tool_registry.call("video_add_image", {"video_id": own["id"], "source": {
                    "design_id": self.design, "asset": self.first}}, ctx, tool_registry.CLAUDE)))
        self.job(last, cole=self.cover)
        self.assertEqual(seen[:2], [(self.ON, self.ON), (False, False)])
        self.assertIn("cannot change that design", seen[2])

    def test_nothing_after_the_turn(self):
        self.copy()
        after = tool_registry.ToolContext(session_id=self.chat_id, agent_id=self.nora, turn_taint=TurnTaint(), owner_user=ME)
        self.assertIsNone(bot_run_made.picture(after, self.design, self.first))


class AcceptedResultsOff(AcceptedResults):
    """The same work with the switch off: each bot reaches its own designs only, and nothing is kept or said."""
    ON = False

    def test_the_accepted_picture_is_copied_and_the_design_is_left_alone(self):
        self.assertFalse(host_features.enabled(bot_run_made.FEATURE))
        self.assertIn("cannot change that design", self.copy())
        self.assertNotIn(self.first, Brain.prompt)
        self.assertNotIn("Pictures from the results", Brain.prompt)
        (node,) = bot_assignments.tree(bot_id=self.cole)
        self.assertFalse({"handed_in", "designs_shown"} & set(node["review"]))
        (card,) = [t for t in task_service.list_tasks() if t["agent_id"] == self.cole]
        self.assertEqual([m for run in task_service.list_runs(card["id"]) for m in run.get("made") or []], [])

    def test_the_version_accepted_still_counts_after_a_later_change(self):
        self.assertIn("cannot change that design", self.copy(lambda: self.show(self.design, "red")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
