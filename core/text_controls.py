"""Plain words that work a chat's header controls (David's ask 2026-11-30).

"change chat permission to auto", "use Opus", and "yes" or "no" to a waiting approval do what the header's
permission pill, model picker and approval buttons do. This module only reads words: it never changes anything
and knows nothing about sessions. services/chat_text_controls.py applies what it finds.

Why a parser that runs before the model, and no model tool:
- It works the same for every model, a small local one included, because no model is involved at all.
- It reads only the message a signed-in person typed and sent (POST /api/chat/live). A model tool could be
  called on a turn that read a web page, an email or a file, and nothing inside a tool can prove that the
  words came from the person rather than from that content.

What it refuses to read as a command, so quoted or pasted text never triggers it:
- anything longer than a short sentence, anything on more than one line, and anything with quotation marks,
  backticks, a quote marker (">") or a reference line ("@kind: label");
- anything that is not the whole message: "please switch to supervised" is a command, "I read that you can
  switch to supervised" is not.

Raising is the risky direction (security review H4, 2026-11-30), so it needs words that name the permission and
the mode: "set permission mode to auto", "change chat permission to auto", "permissions: full access". Everyday
coding talk ("set it to auto", "use auto", "go auto", "turn on auto", "switch to auto mode") never raises, and
even the explicit words only offer a confirm button (services/chat_text_controls.py): text alone never raises.
Lowering stays easy: "switch to supervised", "go supervised", "turn off auto".
"""
import re
import unicodedata

MAX_COMMAND_CHARS = 80

PERMISSION_LABELS = {"base": "Supervised", "auto": "Full access (Auto)"}

# Words for each permission mode, compared after lowercasing, trimming and dropping a trailing "mode".
_MODE_WORDS = {
    "auto": {"auto", "automatic", "full access", "full", "full-access", "auto approve", "auto-approve",
             "autoapprove", "approve everything", "allow everything", "allow all", "don't ask", "dont ask",
             "never ask", "no prompts", "no approvals", "yolo"},
    "base": {"supervised", "supervise", "base", "ask", "ask first", "ask every time", "ask me every time",
             "ask each time", "ask me each time", "ask me", "ask before", "ask before acting", "always ask",
             "ask always", "ask me first", "manual", "default", "normal", "safe", "ask for approval",
             "ask for permission", "approve each time", "approve every time"},
}
# Too loose on their own: these count only after the word permission, approval, access or mode
# ("set permissions to default"), never in "use default" or "switch to full".
_WEAK_WORDS = {"default", "normal", "safe", "manual", "full", "ask", "ask me", "base", "automatic"}

# Answers to a waiting approval. "yes" allows it once (never "always"); anything else while an approval waits
# is ambiguous and runs nothing.
_ALLOW = {"yes", "y", "yeah", "yea", "yep", "yup", "ya", "sure", "ok", "okay", "k", "approve", "approved",
          "i approve", "approve it", "approve that", "allow", "allow it", "allow that", "allow once",
          "allow it once", "go ahead", "go for it", "do it", "proceed", "confirm", "confirmed", "accept",
          "accepted", "run it", "yes go ahead", "yes do it", "yes please", "ok go ahead", "okay go ahead",
          "yes approve", "yes allow it", "sure go ahead", "that's fine", "thats fine", "fine", "sounds good",
          "go", "continue", "yes continue"}
_DENY = {"no", "n", "nope", "nah", "deny", "denied", "deny it", "deny that", "reject", "rejected", "reject it",
         "refuse", "don't", "dont", "do not", "don't do it", "dont do it", "do not do it", "don't allow it",
         "dont allow it", "do not allow it", "stop", "cancel", "no thanks", "no thank you", "no don't",
         "no dont", "no stop", "abort", "not allowed", "no deny", "no deny it", "don't run it", "dont run it",
         "do not run it", "never"}

_LEAD = re.compile(r"^(?:(?:hey |ok |okay )?kairos[,:]?\s+|please\s+|pls\s+|can you\s+|could you\s+|would you\s+|"
                   r"i want to\s+|i'd like to\s+|let's\s+|lets\s+|now\s+|just\s+)+")
_TAIL = re.compile(r"(?:\s+(?:please|pls|thanks|thank you|now|for this chat|in this chat|for me|then))+$")
_UNSAFE = re.compile(r"[\"“”„«»`<>\[\]{}|\\]|@\w+:|https?://|\n|\r")
_CHAT = r"(?:the |this |my |our )?(?:chat'?s? |conversation'?s? )?"
# Words that name the permission itself. Only these can raise: a bare "mode" is everyday talk ("set mode to auto").
_PERM_NAMED = (r"(?:permissions? mode|permissions? level|permissions?|approvals? mode|approvals?|access level|access)")
_PERM = rf"(?:{_PERM_NAMED}|mode)"

# "change chat permission to X": a permission change, so an unknown X is said to be unknown.
_MODE_EXPLICIT = re.compile(rf"^(?:change|set|switch|put|turn|make|move|update)\s+{_CHAT}(?P<p>{_PERM})\s+(?:to|into|on|as)\s+(?P<x>.+)$")
# "permissions: auto", "auto mode": only a known mode word counts, and only "permissions: X" (a named permission
# and a separator) can raise.
_MODE_LABELLED = re.compile(rf"^{_CHAT}(?P<p>{_PERM})\s*(?P<sep>to|=|:)?\s*(?P<x>.+)$|^(?P<y>.+?)\s+mode$")
# Only a mode word after these counts, and they only ever lower: "switch to supervised", "go supervised".
_MODE_SHORT = re.compile(r"^(?:switch|change|go|move|set it|set this|turn it|put it|flip)\s+(?:back\s+)?(?:to|into|on)\s+"
                         r"(?P<x>.+)$|^(?:use|enable|turn on|go)\s+(?P<y>.+)$")
_NAMED = re.compile(rf"^{_PERM_NAMED}$")
_MODE_OFF = re.compile(r"^(?:turn off|disable|stop using|leave|exit)\s+(?:the\s+)?(?P<x>auto|auto mode|full access|"
                       r"full access mode|auto-approve|auto approve)$")

_MODEL_EXPLICIT = [
    re.compile(rf"^(?:change|set|switch|swap|put|move|update)\s+{_CHAT}model\s+(?:to|for|with|over to)\s+(?P<q>.+)$"),
    re.compile(r"^(?:use|try|pick|choose|select)\s+(?:the\s+)?model\s+(?P<q>.+)$"),
    re.compile(r"^model\s*(?:=|:|to)\s*(?P<q>.+)$"),
    re.compile(r"^(?:switch|change|swap|move|go)\s+(?:over\s+)?to\s+(?:the\s+)?(?P<q>.+?)\s+model$"),
    re.compile(r"^(?:use|try|pick|choose|select)\s+(?:the\s+)?(?P<q>.+?)\s+model$"),
]
# A bare "use Qwen" or "switch to Opus" changes the model only when the name is a model the person has;
# otherwise the message goes to the model like any other.
_MODEL_SHORT = re.compile(r"^(?:use|switch to|change to|swap to|go to|move to|switch over to|try)\s+(?:the\s+)?(?P<q>.+)$")


def normalize(text) -> str | None:
    """The message as a command could be written, or None when it cannot be one."""
    if not isinstance(text, str):
        return None
    raw = unicodedata.normalize("NFKC", text).replace("’", "'").replace("‘", "'")
    if _UNSAFE.search(raw.strip()) or len(raw.strip()) > MAX_COMMAND_CHARS:
        return None
    words = " ".join(raw.strip().lower().split())
    words = words.strip(" .!?,;")
    words = _TAIL.sub("", _LEAD.sub("", words)).strip(" .!?,;")
    return words or None


def _mode_word(phrase: str, *, weak: bool = True) -> str | None:
    phrase = re.sub(r"^(?:the|to)\s+", "", phrase.strip(" .!?,;"))
    phrase = re.sub(r"\s+(?:mode|setting|permissions?|access level)$", "", phrase)
    phrase = re.sub(r"^(?:mode|permission)\s+", "", phrase)
    if not weak and phrase in _WEAK_WORDS:
        return None
    for mode, words in _MODE_WORDS.items():
        if phrase in words:
            return mode
    return None


def parse(text) -> dict | None:
    """What a typed message asks of the header, or None when it is an ordinary message.

    {"kind": "mode", "mode": "base" | "auto"}         set this chat's permission mode ("auto" only from words that
                                                      name the permission and the mode; it is then confirmed by a button)
    {"kind": "mode_unknown", "asked": "..."}          a permission change to a mode that does not exist
    {"kind": "model", "query": "...", "explicit": b}  change this chat's model; explicit when it said "model"
    """
    words = normalize(text)
    if words is None:
        return None
    if _MODE_OFF.match(words):
        return {"kind": "mode", "mode": "base"}
    match = _MODE_EXPLICIT.match(words)
    if match:
        asked = match.group("x").strip()
        mode = _mode_word(asked)
        if mode == "base" or (mode == "auto" and _NAMED.match(match.group("p"))):
            return {"kind": "mode", "mode": mode}
        if mode is None and re.search(r"permission|approval|access", words):
            return {"kind": "mode_unknown", "asked": asked[:40]}
    match = _MODE_LABELLED.match(words)
    if match:
        mode = _mode_word(match.group("x") or match.group("y") or "", weak=bool(match.group("x")))
        named = bool(match.group("x")) and bool(match.group("sep")) and bool(_NAMED.match(match.group("p") or ""))
        if mode == "base" or (mode == "auto" and named):
            return {"kind": "mode", "mode": mode}
    short = _MODE_SHORT.match(words)
    if short:
        if _mode_word(short.group("x") or short.group("y") or "", weak=False) == "base":
            return {"kind": "mode", "mode": "base"}
    for pattern in _MODEL_EXPLICIT:
        match = pattern.match(words)
        if match and _model_query(match.group("q")):
            return {"kind": "model", "query": _model_query(match.group("q")), "explicit": True}
    match = _MODEL_SHORT.match(words)
    # "use auto" or "switch to full access" is neither a permission change (too casual to raise) nor a model.
    if match and _model_query(match.group("q")) and not _mode_word(match.group("q")):
        return {"kind": "model", "query": _model_query(match.group("q")), "explicit": False}
    return None


def _model_query(query: str) -> str | None:
    query = re.sub(r"^(?:the|a|an)\s+", "", query.strip(" .!?,;"))
    query = re.sub(r"\s+(?:instead|model|one)$", "", query).strip()
    if not query or len(query) > 48 or len(query.split()) > 6:
        return None
    return query


def approval_answer(text) -> str | None:
    """"allow" or "deny" for a clear answer to a waiting approval, else None (ambiguous: nothing runs)."""
    words = normalize(text)
    if words is None:
        return None
    words = re.sub(r"[,.!]+", " ", words)
    words = " ".join(words.split())
    if words in _ALLOW:
        return "allow"
    if words in _DENY:
        return "deny"
    return None


# -- matching a spoken model name against the models the person has ------------------------------------------

def _tokens(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    text = re.sub(r"(?<=\d)\.(?=\d)", " ", text)  # "5.5" and "5-5" read the same
    return [token for token in re.split(r"[^a-z0-9]+", text) if token]


def _compact(text: str) -> str:
    return "".join(_tokens(text))


def _score(query: str, name: str) -> int:
    """3 exact, 2 every word present, 1 every word starts a word of the name, 0 no match."""
    if not name:
        return 0
    q, n = _tokens(query), _tokens(name)
    if not q or not n:
        return 0
    if _compact(query) == _compact(name) or (n[0] == "claude" and q == n[1:]):
        return 3
    remaining = list(n)
    for token in q:
        if token in remaining:
            remaining.remove(token)
        else:
            break
    else:
        return 2
    if all(any(word.startswith(token) for word in n) for token in q):
        return 1
    return 0


def match_models(query: str, candidates: list[dict], current_endpoint: str | None = None, min_score: int = 1) -> dict:
    """Pick the model a spoken name means.

    candidates: {"endpoint_id", "endpoint_name", "override", "label", "names": [...]}, one per selectable model.
    "X on Y" (or "via", "from", "through") narrows to the connection named Y. `min_score` 2 asks for every word
    of the name, as a bare "use X" does, so a loose prefix never turns an ordinary message into a model change.
    Answers {"status": "one", "choice": c}, {"status": "many", "choices": [...]} or
    {"status": "none", "close": [labels]}.
    """
    connection = None
    split = re.split(r"\s+(?:on|via|from|through)\s+", query, maxsplit=1)
    if len(split) == 2 and split[1].strip():
        query, connection = split[0].strip(), split[1].strip()
    pool = candidates
    if connection:
        scored = [(_score(connection, c["endpoint_name"]), c) for c in candidates]
        best = max((s for s, _ in scored), default=0)
        pool = [c for s, c in scored if best and s == best]
        if not pool:
            return {"status": "none", "close": _close(f"{query} {connection}", candidates)}
    ranked = []
    for candidate in pool:
        score = max((_score(query, name) for name in candidate["names"] if name), default=0)
        if score >= min_score:
            ranked.append((score, candidate))
    if not ranked:
        return {"status": "none", "close": _close(query, candidates)}
    top = max(score for score, _ in ranked)
    best, seen = [], set()
    for score, candidate in ranked:
        key = (candidate["endpoint_id"], candidate["override"])
        if score == top and key not in seen:
            seen.add(key)
            best.append(candidate)
    if len(best) > 1 and current_endpoint:
        # The same name on the chat's own connection is what the person means; another account's copy is not.
        here = [candidate for candidate in best if candidate["endpoint_id"] == current_endpoint]
        if len(here) == 1:
            best = here
    if len(best) == 1:
        return {"status": "one", "choice": best[0]}
    return {"status": "many", "choices": best[:6]}


def _close(query: str, candidates: list[dict]) -> list[str]:
    import difflib
    labels = []
    for candidate in candidates:
        label = describe(candidate)
        if label not in labels:
            labels.append(label)
    lowered = {label.lower(): label for label in labels}
    close = difflib.get_close_matches(query.lower(), list(lowered), n=3, cutoff=0.4)
    if not close:
        q = _compact(query)
        close = [key for key in lowered if q and (q[:3] in _compact(key))][:3]
    return [lowered[key] for key in close]


def describe(candidate: dict) -> str:
    label, endpoint = candidate.get("label") or "", candidate.get("endpoint_name") or ""
    if not label or label == endpoint:
        return endpoint or label
    return f"{label} on {endpoint}"
