"""What a screen recording may be asked for: the source, the view and the steps, checked before anything opens, and the same
in words for the question to the person.

Closed sources only: Kairos's own demo with made-up data, and an app made in this chat. There is no way to name the person's
screen, a window, their browser or profile, the real Kairos, an address or a port. A step names a part of the page by its role
and name as shown, never by a script or selector. Passwords, codes and payment details are the person's to type, so a step that
would type one is refused here by the field's name and by the text; the recorder looks at the field itself again.
"""
from __future__ import annotations

import json
import re
import unicodedata

VIEWS = {"wide": {"width": 1280, "height": 720, "scale": 2}, "phone": {"width": 390, "height": 844, "scale": 3}}
MAX_STEPS, MAX_TEXT, MAX_WAIT, MAX_SECONDS = 40, 500, 10, 60
ROLES = ("button", "link", "textbox", "searchbox", "checkbox", "radio", "switch", "tab", "menuitem", "option", "combobox", "slider",
         "heading", "region", "dialog", "article", "list", "listitem", "row", "cell", "img", "text", "navigation", "main", "form")
KEYS = ("Enter", "Escape", "Tab", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", "Space")
FIELDS = {"open": set(), "move": {"target"}, "click": {"target"}, "type": {"target", "text"}, "scroll": {"target", "by"}, "key": {"key"},
          "wait": {"seconds"}, "mark": {"target", "name"}}
NEEDS = {"move": ("target",), "click": ("target",), "type": ("text",), "scroll": (), "key": ("key",), "wait": ("seconds",), "mark": ("name",)}
FIELD_ROLES = ("textbox", "searchbox", "combobox")
# Read against _bare(name): small letters, no accents, words apart by one space. First what may stand inside a longer word.
PRIVATE = re.compile(
    r"^(enter |type |your |the |\d+ ?(digits?|stelliger?) )*(code|codigo|codice|kode[nr]?)$|digits? code|stelliger? code|\d ?sifre\w* kode|kreditkarte|personalausweis|geburts(datum|tag)|date de naissance|fecha de nacimiento|"
    r"passwor[dt]|passcode|pass ?phrase|kennwort|contrasena|mot de passe|wachtwoord|senha|palavra passe|has[l\u0142]o\b|losenord|adgangskode|parola\b|"
    "\u043f\u0430\u0440\u043e\u043b|\u30d1\u30b9\u30ef\u30fc\u30c9|\u6697\u8a3c\u756a\u53f7|\u5bc6\u7801|\u5bc6\u78bc|\ube44\ubc00\ubc88\ud638|"
    r"(karten|konto|steuer|ausweis|personalausweis|sozialversicherungs)nummer|"
    r"\b(card ?holder|name on (the |your )?card|maiden name|national (id|identity)( number| no)?|codice fiscale|totp|authenticator|pwd|passwd|dob|birth ?(date|day)|date of birth|(credit|debit|bank) ?cards?|steuer ?(id|nr)|driv\w*( s)? ?licen[cs]e|"
    r"pins?|otps?|tans?|cv[cv]2?|csc|iban|bic|ssn|bsn|nif|expir\w*|tokens?|sort ?code|bankleitzahl|"
    r"(one time|verification|security|sicherheits|bestatigungs|confirmation|login|sign in|recovery|backup|sms|2fa|authenti\w*) ?codes?|"
    r"(security|secret) (answer|question)|(recovery|seed|secret|mnemonic) (phrase|words?)|codigo de (verificacion|seguridad)|code de (verification|securite)|"
    r"(card|account|routing|social security|national insurance|insurance|passport|licen[cs]e|tax|bank|id) ?(number|no|nr|num|id)s?|"
    r"(numero|num|n) d[aeiou] ?(la |l |el |sua )?(cuenta|compte|conto|conta|tarjeta|carte|carta|cartao|securite sociale|pasaporte|passeport)|"
    r"(api|secret|access|private|client) ?(keys?|secret)|(cle|clave|chave|chiave) (api|secreta|secrete|privee|privada))\b")
THEIRS = "passwords, codes, keys and payment details are typed by the person, so they cannot be part of a recording."
ONLY = ("only Kairos's demo with made-up data (source \"demo\") or an app made in this chat (source {kind: make, id}) can be recorded, "
        "never the person's screen, browser or own Kairos.")


def plain(value, most) -> str:
    """One line without control or direction characters, so what the person reads is what happens."""
    return " ".join("".join(c if c.isprintable() else " " for c in str(value)).split())[:most]


def _bare(text) -> str:
    """Small letters without accents, words apart by one space, for telling a private field by its name."""
    text = unicodedata.normalize("NFKD", re.sub(r"(?<=[a-z])(?=[A-Z])", " ", str(text)))
    text = unicodedata.normalize("NFC", "".join(c for c in text if not "\u0300" <= c <= "\u036f")).casefold()
    return " ".join(re.sub(r"[\W_]+", " ", text).split())


def private(name) -> bool:
    """Is this a field the person fills in themselves: a password, a code, a key, a card, an account or an official number?"""
    return bool(PRIVATE.search(_bare(name)))


def code_number(name, text) -> bool:
    """4 to 8 digits going into a field that speaks of a code: most likely a sign-in code, whatever kind the page calls it."""
    return bool(re.search(r"\b(codes?|codigo|codice)\b|kode[nr]?\b", _bare(name))) and bool(re.fullmatch(r"(?:[\s-]*\d){4,8}[\s-]*", str(text)))


def shown(text) -> str:
    """The text in quotes, whole; a line break or a hidden character as its code."""
    return "".join(c if c.isprintable() else json.dumps(c)[1:-1] for c in json.dumps(text, ensure_ascii=False))


def source(value) -> dict:
    """What is asked for, by its shape alone: {kind: demo} or {kind: make, id}. Whether this chat has that app: `_source`."""
    if isinstance(value, str):
        value = {"kind": value}
    kind = value.get("kind") if isinstance(value, dict) else None
    if kind in ("website", "project") or (isinstance(kind, str) and "://" in kind):
        raise ValueError("source: websites and running projects cannot be recorded yet; " + ONLY)
    if kind not in ("demo", "make"):
        raise ValueError("source: " + ONLY)
    extra = set(value) - ({"kind"} if kind == "demo" else {"kind", "id"})
    if extra:
        raise ValueError(f"source: {', '.join(sorted(map(str, extra)))} is not part of a source; " + ONLY)
    if kind == "demo":
        return {"kind": "demo"}
    if not isinstance(value.get("id"), str) or not value["id"] or len(value["id"]) > 80:
        raise ValueError("source: give the id of an app made in this chat.")
    return {"kind": "make", "id": value["id"]}


def _source(value, session_id) -> dict:
    value = source(value)
    if value["kind"] == "demo":
        return {"kind": "demo", "name": "Kairos demo"}
    from core import chat_makes
    made = chat_makes.require_chat(value["id"], session_id)
    if made["type"] != "app":
        raise ValueError("source: only an app can be recorded, not a document, diagram or code.")
    return {"kind": "make", "id": value["id"], "name": plain(made.get("title") or "App", 80), "version": made["latest"]}


def _target(value, say) -> dict:
    if isinstance(value, str):
        role, _, name = value.strip().partition(" ")
        value = {"role": role.lower(), "name": name}
    if not isinstance(value, dict) or set(value) != {"role", "name"} or value["role"] not in ROLES or not plain(value["name"], 120):
        say('name the part by its role and its name as shown, such as "button Save"; a selector or script is not taken.')
    return {"role": value["role"], "name": plain(value["name"], 120)}


def _card_number(text) -> bool:
    for found in re.findall(r"(?:\d[ -]?){13,19}", text):
        digits = [int(c) for c in found if c.isdigit()][::-1]
        if (sum(digits[::2]) + sum(sum(divmod(2 * d, 10)) for d in digits[1::2])) % 10 == 0:
            return True
    return False


def plan(args, *, session_id) -> dict:
    """The checked recording: {source, view, fps, steps, seconds}; raises ValueError with what is wrong and where."""
    extra = set(args) - {"source", "view", "fps", "steps", "title", "video_id"}
    if extra:
        raise ValueError(f"{', '.join(sorted(map(str, extra)))}: not something a recording takes.")
    where = _source(args.get("source"), session_id)
    view = args.get("view", "wide")
    if view not in VIEWS:
        raise ValueError("view: use wide or phone.")
    fps = args.get("fps", 60)
    if fps not in (30, 60) or isinstance(fps, bool):
        raise ValueError("fps: use 30 or 60.")
    steps, seconds = check(args.get("steps"))
    return {"source": where, "view": dict(VIEWS[view]), "fps": fps, "steps": steps, "seconds": seconds}


def check(given) -> tuple[list, float]:
    """The steps as they will be done, and about how many seconds they take; raises ValueError with the step that is wrong."""
    from core.logs import scrub_credentials
    if not isinstance(given, list) or not 1 <= len(given) <= MAX_STEPS:
        raise ValueError(f"steps: give 1 to {MAX_STEPS} steps.")
    out, seconds, field, typed = [], 0.0, None, {}
    for n, step in enumerate(given, 1):
        def say(what, n=n):
            raise ValueError(f"step {n}: {what}")
        do = step.get("do") if isinstance(step, dict) else None
        if do not in FIELDS:
            say("do is one of " + ", ".join(FIELDS) + ".")
        if set(step) - {"do"} - FIELDS[do]:
            say(f"{do} takes only {', '.join(sorted(FIELDS[do])) or 'nothing else'}.")
        if any(step.get(k) in (None, "") for k in NEEDS.get(do, ())):
            say(f"{do} needs {' and '.join(NEEDS[do])}.")
        clean = {"do": do}
        if step.get("target") is not None:
            clean["target"] = _target(step["target"], say)
        if do in ("open", "key"):
            field = None                    # the cursor may stand anywhere now
        elif do in ("click", "type") and "target" in clean:
            field = clean["target"]
        if do == "type":
            text = step["text"]
            if not isinstance(text, str) or len(text) > MAX_TEXT:
                say(f"text is at most {MAX_TEXT} characters.")
            if not field or field["role"] not in FIELD_ROLES:
                say('say which field it types into, such as "textbox Message": after a key, an opening or a click on something else that is not certain.')
            if any(not c.isprintable() and c != "\n" and unicodedata.category(c) == "Cc" for c in text):
                say("text cannot hold tabs or other control characters; name the next field instead.")
            typed[field["name"]] = typed.get(field["name"], "") + text        # a code typed in two halves is still a code
            if private(field["name"]) or code_number(field["name"], typed[field["name"]]) or scrub_credentials(text) != text or _card_number(text):
                say(THEIRS)
            clean["text"] = text
            field = None if "\n" in text else field
        elif do == "key":
            if step["key"] not in KEYS:
                say("key is one of " + ", ".join(KEYS) + ".")
            clean["key"] = step["key"]
        elif do == "wait":
            wait = step["seconds"]
            if isinstance(wait, bool) or not isinstance(wait, (int, float)) or not 0 < wait <= MAX_WAIT:
                say(f"wait up to {MAX_WAIT} seconds.")
            clean["seconds"] = wait
        elif do == "scroll":
            by = step.get("by", 1)
            if isinstance(by, bool) or not isinstance(by, (int, float)) or not -10 <= by <= 10 or not by:
                say("by is how many screens to scroll, -10 to 10.")
            clean["by"] = by
        elif do == "mark":
            clean["name"] = plain(step["name"], 80) or say("give the mark a name.")
        seconds += least(clean)
        out.append(clean)
    if seconds > MAX_SECONDS:
        raise ValueError(f"steps: this takes about {seconds:.0f} seconds; a recording is at most {MAX_SECONDS} seconds.")
    return out, round(seconds, 1)


def least(step) -> float:
    """About how long a step takes on the film."""
    do = step["do"]
    if do == "wait":
        return step["seconds"]
    if do == "type":
        return .6 + len(step["text"]) * .05
    return {"open": .5, "move": .7, "click": .9, "scroll": .8, "key": .3}.get(do, 0)


def words(checked) -> str:
    """Source and every step in plain words, with every text that will be typed, for the person's yes."""
    source = checked["source"]
    first = ("Records the Kairos demo (made-up data)" if source["kind"] == "demo"
             else f"Records the app {json.dumps(source['name'], ensure_ascii=False)} made in this chat, version {source['version']}")
    quoted = lambda text: json.dumps(plain(text, 120), ensure_ascii=False)  # noqa: E731
    lines = [first + ", about " + f"{checked['seconds']:g} seconds, in a closed browser without internet."]
    for n, s in enumerate(checked["steps"], 1):
        at = f"the {s['target']['role']} {quoted(s['target']['name'])}" if s.get("target") else ""
        lines.append(f"{n}. " + {
            "open": "Opens it", "move": f"Moves to {at}", "click": f"Clicks {at}",
            # The typed text whole: this is what the yes is for.
            "type": f"Types {shown(s.get('text', ''))}" + (f" into {at}" if at else ""),
            "scroll": f"Scrolls {'down' if s.get('by', 1) > 0 else 'up'}" + (f" in {at}" if at else ""),
            "key": f"Presses {s.get('key')}", "wait": f"Waits {s.get('seconds')} seconds",
            "mark": f"Names this moment {quoted(s.get('name', ''))}" + (f" at {at}" if at else "")}[s["do"]])
    return "\n".join(lines)
