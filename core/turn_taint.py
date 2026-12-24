"""Per-turn record of untrusted content returned to a model."""
from dataclasses import dataclass, field


@dataclass
class TurnTaint:
    tainted: bool = False
    sources: list[str] = field(default_factory=list)
    # Read calls that failed in this turn, by tool and exact arguments (2.4.0 Token §4, core/repeat_reads.py).
    failed_reads: dict = field(default_factory=dict)
    # Character ranges of each saved tool result already returned in this turn (2.4.0 Token §3,
    # core/context_results.py range merging): {file id: [(start, end), ...]}, merged and sorted.
    read_ranges: dict = field(default_factory=dict)

    def mark(self, source: str) -> None:
        self.tainted = True
        if source and source not in self.sources:
            self.sources.append(source)

    def reset(self) -> None:
        self.tainted = False
        self.sources.clear()
        self.failed_reads.clear()
        self.read_ranges.clear()

    @property
    def reason(self) -> str:
        return ", ".join(self.sources) or "untrusted content"
