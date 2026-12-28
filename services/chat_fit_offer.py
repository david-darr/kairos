"""When the next message cannot fit, say so and offer two ways out (2.4.0 Token §4, audit row 19; host feature
`fit_offer`): split the message into parts that each fit, or pick which references to send. Read only, no model
call; the existing overflow escape and automatic compaction are untouched, and nothing is ever sent or dropped here.

Sizes are characters over four, plus a fixed estimate per picture and the reply's room (services/chat_service
projected_tokens), all labelled estimates. Splitting cuts only at paragraph or sentence ends, never inside one.
"""
import re
from typing import Optional

CHARS_PER_TOKEN = 4


def _parts(text: str, room_chars: int) -> list[str]:
    """Pieces of `text` of at most room_chars, cut at the last paragraph, else sentence, end that fits."""
    out, rest = [], text
    while len(rest) > room_chars > 0:
        window = rest[:room_chars]
        cut = max(window.rfind("\n\n"), -1)
        if cut < room_chars // 3:
            ends = [m.end() for m in re.finditer(r"[.!?]\s", window)]
            cut = ends[-1] if ends else -1
        if cut < room_chars // 3:
            cut = max(window.rfind(" "), room_chars // 2)
        out.append(rest[:cut].rstrip())
        rest = rest[cut:].lstrip()
    if rest.strip():
        out.append(rest)
    return out


def offer(capacity: int, used: int, text: str, references: Optional[list] = None, images: int = 0,
          reply_reserve: int = 0, picture_tokens: int = 1600, texts: bool = False) -> dict:
    """What fits. references: [{"id", "name", "chars"}] the person attached as context."""
    refs = [r for r in (references or []) if isinstance(r, dict) and isinstance(r.get("chars"), int) and r["chars"] >= 0]
    ref_tokens = sum(r["chars"] for r in refs) // CHARS_PER_TOKEN
    words = len(text) // CHARS_PER_TOKEN
    needs = words + ref_tokens + images * picture_tokens + reply_reserve
    room = max(0, capacity - used)
    base = {"estimated": True, "capacity_tokens": capacity, "used_tokens": used, "room_tokens": room,
            "needs_tokens": needs}
    if not capacity:
        return {**base, "fits": None, "reason": "this model's window is not known, so nothing can be said about fit"}
    if needs <= room:
        return {**base, "fits": True, "choices": []}
    choices = []
    fixed = ref_tokens + images * picture_tokens + reply_reserve
    text_room = room - fixed
    if words > 0:
        if text_room > 200:
            pieces = _parts(text, text_room * CHARS_PER_TOKEN)
            choices.append({"kind": "split", "parts": len(pieces), "each_chars": [len(p) for p in pieces],
                            "note": "each part fits on its own; send them one after another",
                            **({"texts": pieces} if texts else {})})
        else:
            choices.append({"kind": "split", "parts": None,
                            "note": "the references and pictures alone leave too little room; pick references first"})
    if refs:
        keep, total = [], words + images * picture_tokens + reply_reserve
        for r in sorted(refs, key=lambda r: (r["chars"], str(r.get("id") or r.get("name") or ""))):
            cost = r["chars"] // CHARS_PER_TOKEN
            if total + cost <= room:
                keep.append(r)
                total += cost
        dropped = [r for r in refs if r not in keep]
        choices.append({"kind": "pick_references", "keep": [r.get("id") or r.get("name") for r in keep],
                        "leave_out": [r.get("id") or r.get("name") for r in dropped],
                        "fits_then": total <= room,
                        "note": "smallest first; you choose which to send, nothing is dropped for you"})
    return {**base, "fits": False, "choices": choices,
            "also": "Chat details can compact the conversation, which frees room without losing it"}
