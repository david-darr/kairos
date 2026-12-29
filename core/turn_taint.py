"""Per-turn record of untrusted content returned to a model."""
import logging
from dataclasses import dataclass, field


# The tools whose answer can be the app's own words only: core/hive_mind_server.py and core/brain.py let no other by.
OWN_WORDS_TOOLS = frozenset({"find_settings", "change_setting", "app_map"})


class OwnText(str):
    """A tool's answer that holds only Kairos's own words, said so by the tool itself (services/chat_settings.py). Whatever rewrites the
    answer on its way back (an excerpt, a pointer, a refusal) leaves a plain str, which marks the turn as it always did."""


@dataclass
class TurnTaint:
    tainted: bool = False
    sources: list[str] = field(default_factory=list)
    # True for a record that sees only Kairos's own tool calls, not the model's own web or file tools
    # (core/tool_access.py): a clean one does not say the turn was clean (services/bot_skill_origin.py).
    partial: bool = False
    # Read calls that failed in this turn, by tool and exact arguments (2.4.0 Token §4, core/repeat_reads.py).
    failed_reads: dict = field(default_factory=dict)
    # Character ranges of each saved tool result already returned in this turn (2.4.0 Token §3,
    # core/context_results.py range merging): {file id: [(start, end), ...]}, merged and sorted.
    read_ranges: dict = field(default_factory=dict)
    # Who is on each email this turn read, from its headers: {Message-ID: {addresses}} (core/full_autonomy.py).
    conversations: dict = field(default_factory=dict)
    # The conversation this turn belongs to: a later step of the same work is told (core/full_autonomy.py note_outside).
    session_id: str | None = None
    # Answers of OwnText handed to Claude Code whose results have not come by in its stream yet (core/hive_mind_server.py
    # counts one, core/brain.py takes it): the stream carries no other sign of what Kairos answered.
    own_answers: int = 0
    # A command line's own web or connector look, which a partial record cannot mark (core/tool_access.py own_tool_ran).
    # A setting asked for in a chat counts it as outside content (services/chat_settings.py tainted).
    looked_outside: bool = False

    def take_own_answer(self) -> bool:
        if self.own_answers < 1:
            return False
        self.own_answers -= 1
        return True

    def mark(self, source: str) -> None:
        self.tainted = True
        if source and source not in self.sources:
            self.sources.append(source)
            if self.session_id:
                try:
                    from core import full_autonomy
                    full_autonomy.note_outside(self.session_id, source)
                except Exception:   # the mark on this turn holds whatever happens to the note
                    logging.getLogger(__name__).exception("could not note what this turn read")

    def reset(self) -> None:
        self.tainted = False
        self.sources.clear()
        self.failed_reads.clear()
        self.read_ranges.clear()
        self.conversations.clear()
        self.own_answers = 0
        self.looked_outside = False

    @property
    def reason(self) -> str:
        return ", ".join(self.sources) or "untrusted content"


def take_input_mark(brain, taint: TurnTaint) -> None:
    """The start of one program run or brokered round of a Codex or Antigravity turn: what the caller said about the turn's input
    (pending_reference_taint) is taken once, into the mark the whole Kairos turn carries, over its ask_user rounds."""
    pending = getattr(brain, "pending_reference_taint", False)
    if pending:
        brain.carried_turn_taint = pending if isinstance(pending, str) else "selected reference"
        brain.pending_reference_taint = False
    carried = getattr(brain, "carried_turn_taint", False)
    if carried:
        taint.mark(str(carried))
    if getattr(brain, "carried_looked_outside", False):
        taint.looked_outside = True


def carry_on(brain, taint: TurnTaint) -> None:
    """The end of such a round: what it read stays with the turn for the next one."""
    if taint.tainted:
        brain.carried_turn_taint = taint.reason
    if taint.looked_outside:
        brain.carried_looked_outside = True
