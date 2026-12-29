"""Whether a step pays, read from its command or from the name of a connected app's tool. For plain chats (core/full_autonomy.py
`spends`), where a wrong yes stops everyday work: a commit message, a list written to a file, code about payments and a look at an
order cost nothing. Commands are read as a shell reads them, word by word. What no name and no command shows is not known here."""
from __future__ import annotations

import re
from typing import Optional

SHELLS = frozenset("sh bash zsh dash ksh pwsh powershell cmd iex invoke-expression eval".split())
_BEFORE = frozenset("sudo env time nohup exec command npx bunx call start timeout nice xargs & . then do else".split())
_WITH_A_VALUE = frozenset("-u -n -I -k -s".split())      # an option of theirs whose value is a word of its own
_SAYS = frozenset("echo printf write-output write-host".split())
_PAYING = frozenset("pay buy purchase donate".split())
# Programs whose words are texts, names and files, never a payment of their own.
_INERT = frozenset("git gh grep rg cat sed awk ls find head tail touch mkdir cp mv rm code".split()) | _SAYS
_RUNS_CODE = frozenset("node python python3 py deno bun ruby php".split())
_WEB = frozenset("curl wget http https xh irm iwr invoke-restmethod invoke-webrequest".split())
_MOVES = r"(?:payment[_-]?intents?|charges?|refunds?|payouts?|transfers?|top[_-]?ups?|subscriptions?|invoices?|orders?|captures?)"
_ACTS = frozenset("create capture confirm pay send refund update".split())
_CODE_PAYS = re.compile(rf"\bstripe\b[\w.()\[\]'\"-]*?\.{_MOVES}\.(?:create|capture|confirm|pay)\b", re.I)
_PAY_ADDRESS = re.compile(rf"\bapi(?:-m)?\.(?:stripe|paypal)\.com/\S*{_MOVES}\b", re.I)
_SENDS_BODY = re.compile(r"-(?:d|F|body|-?data(?:-\w+)?|-?json|-?form(?:-\w+)?|-?post-data)(?:=.*)?|-d.+", re.I)
_HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n(.*?)^[ \t]*\2[ \t]*$", re.S | re.M)
_INSIDE = re.compile(r"\$\(([^()]*)\)|`([^`\n]*)`")
_ENDS = frozenset(";|&\n(){}")


def _segments(text: str) -> list[tuple[list[str], str]]:
    """The commands of a line as their words, each with what ends it ("|" for a pipe). Quotes hold a word together."""
    out, words, word, quote, at = [], [], None, "", 0
    while at < len(text):
        char = text[at]
        if quote:
            if char == quote:
                quote = ""
            elif char == "\\" and quote == '"' and text[at + 1:at + 2] in ('"', "\\"):
                at += 1
                word += text[at]
            else:
                word += char
        elif char in "'\"":
            quote, word = char, word or ""
        elif char in "\\`" and text[at + 1:at + 2] == "\n":     # the line goes on
            at += 1
        elif char in _ENDS:
            if word is not None:
                words.append(word)
            if words:
                out.append((words, "|" if char == "|" and text[at + 1:at + 2] != "|" and text[at - 1:at] != "|" else char))
            words, word = [], None
        elif char.isspace():
            if word is not None:
                words.append(word)
            word = None
        else:
            word = (word or "") + char
        at += 1
    if word is not None:
        words.append(word)
    return [*out, (words, "")] if words else out


def _program(words: list[str]) -> tuple[str, list[str]]:
    """The program and what it is given, without what may stand before it (an assignment, sudo, npx)."""
    while words:
        name = re.sub(r"\.(?:exe|cmd|bat|ps1)$", "", re.split(r"[\\/]", words[0])[-1].lower())
        if name in _BEFORE or re.match(r"\$?\w+=", words[0]):
            words = words[1:]
            while words and re.match(r"-|\d+[smhd]?$", words[0]):
                words = words[2 if words[0] in _WITH_A_VALUE and words[1:2] and words[1].lower() not in _PAYING | SHELLS | {"stripe", "paypal"} else 1:]
            continue
        return name, words[1:]
    return "", []


def command_pays(text: Optional[str], depth: int = 0) -> bool:
    """Whether a shell line runs something that pays."""
    if not isinstance(text, str) or not text.strip() or depth > 4:
        return False

    def body(found):
        # What is written into a file or given to another program is a text; a shell runs it.
        line = text[text.rfind("\n", 0, found.start()) + 1:found.start()] + found[3]
        run = any(_program(words)[0] in SHELLS for words, _ in _segments(line))
        code = any(_program(words)[0] in _RUNS_CODE for words, _ in _segments(line))
        held.append(run and command_pays(found[4], depth + 1) or code and code_pays(found[4]))
        return found[3] + "\n"
    held: list = []
    plain = _HEREDOC.sub(body, text)
    if any(held) or any(command_pays(a or b, depth + 1) for a, b in _INSIDE.findall(plain)):
        return True
    rows = [(*_program(words), end) for words, end in _segments(plain)]
    for at, (name, args, end) in enumerate(rows):
        if name in _SAYS and end == "|" and rows[at + 1:at + 2] and rows[at + 1][0] in SHELLS and command_pays(" ".join(args), depth + 1):
            return True
        if _one_pays(name, args, depth):
            return True
    return False


def _one_pays(name: str, args: list[str], depth: int) -> bool:
    low = [word.lower() for word in args]
    if name in SHELLS:
        if name in ("iex", "invoke-expression", "eval"):
            return command_pays(" ".join(args), depth + 1)
        run = next((at for at, word in enumerate(low) if re.fullmatch(r"-\w*c|-command|/c|/k", word)), None)
        return run is not None and command_pays(" ".join(args[run + 1:]), depth + 1)
    if name in _INERT or not args:
        return False
    if name in _PAYING:
        return low[0] not in ("=", "+=", "-=", "==", ":", "in", "--help", "-h", "--version")
    if name in ("stripe", "paypal"):
        return any(re.fullmatch(_MOVES, word) for word in low) and bool(_ACTS & set(low)) or name == "paypal" and low[0] in ("send", "pay", "refund")
    if name in _WEB:
        joined = " ".join(low)
        posts = any(_SENDS_BODY.fullmatch(word) for word in args) or bool(re.search(r"(?:-x|--request|-method)[ =]*post|^post ", joined))
        return posts and not {"-g", "--get"} & (set(args) | {"--get"} & set(low)) and bool(_PAY_ADDRESS.search(joined))
    if name in _RUNS_CODE:
        run = next((at for at, word in enumerate(low) if word in ("-e", "-c", "-p", "-r", "--eval", "--print", "eval")), None)
        return run is not None and code_pays(" ".join(args[run + 1:]))
    pairs = set(zip(low, low[1:]))
    return ("buy", "domain") in pairs or ("buy", "domains") in pairs or ("domain", "buy") in pairs or ("domains", "buy") in pairs or "register-domain" in low or "sendtoaddress" in low \
        or name in ("aws", "az", "gcloud") and any(re.fullmatch(r"purchase-[a-z-]+", word) for word in low) \
        or any(("billing", act) in pairs for act in ("add", "create", "update", "upgrade"))


def code_pays(text: str) -> bool:
    return bool(_CODE_PAYS.search(text))


# -- a connected app's tool, by its own name ---------------------------------------------------------------------------
# The step is what counts, never what it is about: "place_order" pays, "tag_order" and "order_status" do not.
_LOOKS = frozenset("get list search read find fetch describe query view lookup count show check inspect browse preview retrieve peek "
                   "stat head estimate quote calculate compare track export download validate".split())
_LOOKS_LAST = frozenset("search lookup list status history details info".split())
_PAYS = frozenset("pay buy purchase donate withdraw remit refund topup redeem subscribe checkout wire charge trade tip rent order".split())
_OPENS = frozenset("create place submit make confirm complete start begin finalize process issue send capture execute authorize new".split())
_BILLS = frozenset("order payment payout purchase donation refund charge deposit withdrawal checkout transfer wire subscription reservation "
                   "trade bid tip topup".split())
_CHANGES_BILL = frozenset("update change upgrade renew resume manage reactivate extend".split())
_PLANS = frozenset("plan tier trial subscription membership premium pro".split())
_FUNDS = frozenset("money funds balance crypto cash bank coins payment".split())
_BILLED = frozenset("hotel hotels flight flights stay trip travel train taxi cab ride car seat seats table ticket tickets tour restaurant "
                    "room rooms".split())
# With one of these the step is about a note, a text, a place or a part of the screen.
_PAPER = frozenset("note notes comment comments name title description label labels tag tags template templates message messages webhook "
                   "webhooks channel channels topic topics feed thread event events newsletter notification notifications report reports "
                   "reminder reminders column columns row rows view section branch commit ref repo repository file files form component level "
                   "list items item by review calendar calculator policy frame battery journal draft".split())
_GOODS = frozenset("label labels policy item items frame battery calendar".split())       # a postage label or an insurance policy is bought
_NO_SHOP = frozenset("git github gitlab gitea bitbucket book library".split())      # a checkout there costs nothing
# Verbs that show where a name's step begins, when the app's own name stands before it (stripe_create_refund).
_VERBS = _LOOKS | _OPENS | _CHANGES_BILL | frozenset("pay buy donate withdraw subscribe register add set delete remove cancel".split())


def looks(words: list[str]) -> bool:
    return bool(words) and words[0] in _LOOKS


def name_pays(words: list[str], server: tuple = ()) -> bool:
    """`words`: the tool's own name; `server`: the name of its app, for one that keeps code."""
    if len(words) > 1 and words[-1] in _OPENS and words[0] not in _VERBS:       # refunds_create
        words = [words[-1], *words[:-1]]
    if len(words) > 1 and words[0] not in _VERBS | _PAYS and words[1] in _VERBS:
        words = words[1:]
    if not words or words[0] in _LOOKS or words[-1] in _LOOKS_LAST:
        return False
    first, rest, have = words[0], set(words[1:]), set(words)
    last = words[-1].removesuffix("s")
    paper = have & _PAPER - (_GOODS if first in ("buy", "purchase") else {"draft"} if first in ("complete", "submit", "confirm", "place") else set())
    if paper or "checkout" in have and _NO_SHOP & (have | set(server)):
        return False
    if first in ("book", "reserve") and (rest & _BILLED or not rest) or first in ("top", "add") and (rest & {"funds", "credits"} or words[:2] == ["top", "up"]):
        return True
    if first == "swap" and rest & {"token", "tokens", "coins", "crypto"}:
        return True
    if "domain" in have and first in ("register", "transfer", "renew", "create"):
        return True
    if first in ("transfer", "send", "move") and rest & _FUNDS or first == "transfer" and "points" in rest or "autopay" in rest and first in ("set", "enable", "start"):
        return True
    if first in _CHANGES_BILL and (last in _PLANS and (first in ("upgrade", "change") or last != "plan") or first == "renew" and last == "plan"):
        return True
    if first in _OPENS:
        return last in _BILLS or last in ("trial", "membership") or last in ("session", "link", "intent") and bool(have & {"checkout", "payment"})
    if first in ("wire", "tip", "order", "trade"):      # words with another meaning beside other words
        return not rest & {"up", "of", "number", "priority", "status"}
    return first in _PAYS
