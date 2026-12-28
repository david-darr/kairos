"""No Python suite may start a real model's program: Claude Code, Codex or Antigravity, on the sign-in of whoever runs it.

`import scripts.no_real_models` (test_data_support does it) watches every process this Python starts, whichever library
starts it. A model's program is refused before it runs, and the suite ends with exit code 3 and the command's first words even
when the code under test swallowed the error, so a stand-in that no longer fits cannot pass unseen. Allowed: a stand-in kept in
the temporary folder, and asking a program for its version or its help."""
import atexit
import os
import re
import shutil
import sys
import tempfile

PROGRAMS = {"claude", "codex", "agy", "antigravity"}
PACKAGES = re.compile(r"(^|[\\/])(@anthropic-ai[\\/]claude-code|@openai[\\/]codex|claude-code[\\/]cli\.[cm]?js)(@|[\\/]|$)", re.I)
BUILT = re.compile(r"^(claude|codex|agy|antigravity)-(x86_64|aarch64|x64|arm64|win32|windows|linux|darwin|macos)\b")     # codex-x86_64-pc-...
SHELLS, RUNNERS = ("cmd", "sh", "bash", "powershell", "pwsh"), ("node", "npx", "bunx", "bun", "deno")
HARMLESS = {"--version", "-v", "-V", "--help", "-h"}
started: list[str] = []
_TEMP = os.path.normcase(os.path.realpath(tempfile.gettempdir())) + os.sep
_HERE = os.path.normcase(os.path.realpath(os.path.dirname(os.path.dirname(__file__)))) + os.sep     # a checkout may be in there too


class RealModelProgram(AssertionError):
    pass


def _words(args) -> list[str]:
    if isinstance(args, (str, bytes)):
        return [a or b for a, b in re.findall(r'"([^"]*)"|(\S+)', os.fsdecode(args))]
    return [os.fsdecode(a) for a in args or ()]


def _name(word: str) -> str:
    return os.path.splitext(re.split(r"[\\/]", word)[-1])[0].casefold()


def _stand_in(word: str) -> bool:
    path = word if os.path.dirname(word) else shutil.which(word)
    real = os.path.normcase(os.path.realpath(path)) if path else ""
    return real.startswith(_TEMP) and not real.startswith(_HERE)


def _names_a_model(word: str) -> bool:
    return _name(word) in PROGRAMS or bool(BUILT.match(_name(word)))


def model_program(executable, args) -> str | None:
    """The word of a command that names a model's program, or None. The program is the first word, or for a shell or a
    script's interpreter one of the next ones. A shell can also get its whole command in one word (`shell=True` does that): each
    command in it is looked at by itself."""
    words = _words(args)
    first = ([os.fsdecode(executable)] if executable else []) + words[:1]
    kind = _name(words[0]) if words else ""
    if kind in SHELLS:
        for word in words[1:6]:
            for command in re.split(r"&&|\|\||[;|&\n]", word) if re.search(r"\s", word) else ():
                if found := model_program(None, command.strip()):
                    return found
    if kind in SHELLS + RUNNERS:
        first += words[1:6]
    for word in first:
        if (_names_a_model(word) or (kind in RUNNERS and PACKAGES.search(word))) and not _stand_in(word):
            return None if len(words) > 1 and set(words[1:]) <= HARMLESS else word
    return None


def _hook(event, details):
    if event == "subprocess.Popen" and (word := model_program(details[0], details[1])):
        started.append(word)
        raise RealModelProgram(f"a test started a real model's program: {word}")


def _verdict():
    if started:
        sys.stdout.flush()
        print(f"\nREAL MODEL PROGRAM: this suite tried to start {', '.join(sorted(set(started)))} ({len(started)} times). "
              "It was refused; give the test a stand-in.", file=sys.stderr, flush=True)
        os._exit(3)


atexit.register(_verdict)       # registered before a suite's own, so it runs after them
sys.addaudithook(_hook)
