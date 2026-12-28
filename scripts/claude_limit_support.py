"""The real Claude Code brain (core/brain.py) on a scripted client whose turn ends in an error result: no command line, no model.
The words are those of the installed Claude Code; the reading of a limit must not depend on a scripted error."""
import asyncio
import json
import tempfile
from unittest.mock import patch

from claude_agent_sdk import AssistantMessage, RateLimitEvent, RateLimitInfo, ResultMessage, TextBlock, ToolUseBlock

from core import codex_app_turn
from core.brain import Brain
from core.codex_brain import CodexBrain
from core.external_brain import ExternalBrain
from core.providers import openai_compatible

LIMIT = "You've hit your session limit \u00b7 resets 3pm (Europe/London)"
_vault = tempfile.TemporaryDirectory(prefix="kairos-limit-", ignore_cleanup_errors=True)


class _Client:
    def __init__(self, messages):
        self.messages = messages

    async def query(self, text):
        pass

    async def receive_response(self):
        for message in self.messages:
            yield message

    async def disconnect(self):
        pass


class ClaudeCode(Brain):
    """Everything but starting the command line is the real class."""

    def __init__(self, text=LIMIT, status=None, rejected=False, said="Part of the work. ", did=()):
        super().__init__(vault_dir=_vault.name)
        self.script = [AssistantMessage(content=[TextBlock(text=said)], model="test")] if said else []
        self.script += [AssistantMessage(content=[ToolUseBlock(id=f"t{n}", name=name, input=args)], model="test")
                        for n, (name, args) in enumerate(did)]
        if rejected:
            self.script.append(RateLimitEvent(rate_limit_info=RateLimitInfo(status="rejected"), uuid="u", session_id="s"))
        self.script.append(ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=True, num_turns=1, session_id="s",
                                         result=text, api_error_status=status))

    async def connect(self):
        self._client = _Client(self.script)

    async def disconnect(self):
        self._client = None


class Api(ExternalBrain):
    """An API or local model: the real class and provider loop, its answers handed to it. `did` = (tool name, arguments) steps."""

    def __init__(self, did, error="You have reached your usage limit."):
        super().__init__("http://fake.test", "m", None)
        self.did, self.error = list(did), error

    async def connect(self):
        pass

    async def _run_tool(self, name, args):
        return "found"

    async def events(self, prompt, stream=True):
        async def post(client, base_url, api_key, body):
            if not self.did:
                raise RuntimeError(self.error)
            name, args = self.did.pop(0)
            return {"choices": [{"message": {"role": "assistant", "content": None, "tool_calls": [
                {"id": f"c{len(self.did)}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}}]}
        with patch.object(openai_compatible, "_post_chat", new=post):
            async for item in super().events(prompt, stream=False):
                yield item


class CodexBot(CodexBrain):
    """A bot on Codex: the real turn (core/codex_app_turn.py) with Codex's side as JSON lines. `did` = (one of Kairos's three
    tools, its arguments) steps."""

    def __init__(self, bot_id, did, error="You've hit your usage limit. Try again later."):
        super().__init__(vault_dir=_vault.name, agent_id=bot_id, is_admin=True)
        self.lines = [{"id": 1, "result": {}},
                      {"id": 2, "result": {"approvalPolicy": "never", "sandbox": {"type": "readOnly", "networkAccess": False}, "thread": {"id": "t"}}},
                      {"id": 3, "result": {"turn": {"id": "u"}}}]
        self.lines += [{"id": 4 + n, "method": "item/tool/call", "params": {"threadId": "t", "turnId": "u", "callId": f"c{n}", "tool": tool,
                                                                          "arguments": args}} for n, (tool, args) in enumerate(did)]
        self.lines.append({"method": "turn/completed", "params": {"turn": {"id": "u", "status": "failed", "error": {"message": error}}}})

    async def _process_output(self, _proc, _provider_pending):
        for line in self.lines:
            await asyncio.sleep(0)
            yield json.dumps(line)

    async def events(self, prompt, stream=True):
        class Pipe:
            def write(self, data):
                pass

            async def drain(self):
                pass

        async def answer(broker, gateway, args):     # what the tool says is not the point here, and nothing may really run
            return "found"
        with patch.object(codex_app_turn.Broker, "call", answer):
            async for item in codex_app_turn.events(self, type("Proc", (), {"stdin": Pipe()})(), _vault.name, prompt):
                yield item


async def turn(*args, **kwargs):
    """One turn of it; raises what the real brain raises."""
    brain = ClaudeCode(*args, **kwargs)
    await brain.connect()
    async for _ in brain.events("Go on."):
        pass
