"""The app's name as people read it, from the one file that has it: static/app-name.json (also read by the desktop shell and
the terminal program). Text for people or models says f"{APP_NAME} ..."; `scripts/app_name_text.py --fix` writes it so.

Names that machines use are not this name and stay as they are: folders, files, ids, headers, addresses, saved formats
(scripts/test_app_name.py has the list, with the reason for each)."""
import json
import re
from pathlib import Path

_FILE = json.loads((Path(__file__).resolve().parents[1] / "static" / "app-name.json").read_text(encoding="utf-8"))
APP_NAME: str = _FILE["name"]
WORDMARK: str = _FILE["wordmark"]            # the name as the logo spells it, where that is written in letters
EARLIER_NAMES: tuple[str, ...] = tuple(_FILE["earlier"])
ALL_NAMES: tuple[str, ...] = (APP_NAME, *EARLIER_NAMES)     # for code that reads the name back: old text keeps an old name
# What the person may call the assistant, in lower case. JARVIS never counted here, so it does not begin to: these words decide
# what is taken for the person's own (core/own_words.py, core/text_controls.py), for a "stop" (core/reach_me.py) and for a word
# that no mail to somebody else may have (services/send_guard.py).
CALLED: tuple[str, ...] = tuple(name.lower() for name in ALL_NAMES if name != "JARVIS")


def under_every_name(text: str) -> tuple[str, ...]:
    """One of the app's own texts as it stands today and as it was saved under each earlier name, to know it again."""
    return tuple(text.replace(APP_NAME, name) for name in ALL_NAMES if name != "JARVIS")     # none was ever saved with that one


def one_of(names) -> str:
    """The names as one group of a pattern, for a pattern that reads the name back."""
    return "(?:" + "|".join(re.escape(name) for name in names) + ")"
