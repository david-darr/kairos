"""2.4.0, R5: pictures reach every transport in its own shape (core/providers/picture_parts.py). What these prove:

- the request body each native transport builds from Look and fix's message carries real picture parts:
  Anthropic `image` blocks with a base64 source, Responses `input_text` and `input_image` with the detail kept;
- a Chat Completions host gets the message exactly as written;
- a tool result's screenshots come out byte for byte as before for all three providers;
- parts already in a native shape, or unknown ones, pass through unchanged, and string content stays a string.
"""
import base64
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_data_support import TestDataDirectory
environment = TestDataDirectory("jarvis-picture-parts-")
os.environ["JARVIS_DATA_DIR"] = environment.name

from core import tool_registry  # noqa: E402
from core.providers import native_api, openai_compatible, picture_parts  # noqa: E402

JPEG = b"\xff\xd8\xff\xe0 not really a jpeg"
DATA = base64.b64encode(JPEG).decode("ascii")


def look_and_fix_message():
    """What core/video_lookfix.py ask() sends: text, a label, a picture with detail high."""
    return [{"role": "system", "content": "You look at frames."},
            {"role": "user", "content": [{"type": "text", "text": "Check these."}, {"type": "text", "text": "Frame 1"},
                                         picture_parts.image_part("image/jpeg", DATA, None, "high")]}]


class Transports(unittest.TestCase):
    def test_anthropic_gets_image_blocks(self):
        body = native_api._anthropic_body("claude-x", look_and_fix_message(), None, 100)
        self.assertEqual(body["system"][0]["text"], "You look at frames.")
        content = body["messages"][-1]["content"]
        self.assertEqual([p["type"] for p in content], ["text", "text", "image"])
        self.assertEqual(content[2]["source"], {"type": "base64", "media_type": "image/jpeg", "data": DATA})
        self.assertNotIn("image_url", str(content))

    def test_responses_gets_input_parts(self):
        body = native_api._openai_body("gpt-x", look_and_fix_message(), None, None)
        user = next(item for item in body["input"] if item.get("role") == "user")
        self.assertEqual([p["type"] for p in user["content"]], ["input_text", "input_text", "input_image"])
        self.assertEqual(user["content"][2], {"type": "input_image", "image_url": f"data:image/jpeg;base64,{DATA}", "detail": "high"})
        system = next(item for item in body["input"] if item.get("role") == "system")
        self.assertEqual(system["content"], "You look at frames.")  # a string stays a string

    def test_chat_completions_is_unchanged(self):
        message = look_and_fix_message()[1]["content"]
        self.assertIs(picture_parts.convert(message, None), message)
        self.assertEqual(message[2], {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{DATA}", "detail": "high"}})

    def test_a_web_address_picture(self):
        part = [{"type": "image_url", "image_url": {"url": "https://example.test/a.png"}}]
        self.assertEqual(picture_parts.convert(part, "anthropic"), [{"type": "image", "source": {"type": "url", "url": "https://example.test/a.png"}}])
        self.assertEqual(picture_parts.convert(part, "openai"), [{"type": "input_image", "image_url": "https://example.test/a.png"}])

    def test_native_and_unknown_parts_pass_through(self):
        native = [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AA"}},
                  {"type": "input_image", "image_url": "data:image/png;base64,AA"}, {"type": "tool_result", "x": 1}]
        self.assertEqual(picture_parts.convert(native, "anthropic"), native)
        self.assertEqual(picture_parts.convert(native, "openai"), native)

    def test_assistant_text_is_output_text_for_responses(self):
        self.assertEqual(picture_parts.convert([{"type": "text", "text": "Done"}], "openai", "assistant"),
                         [{"type": "output_text", "text": "Done"}])


class ToolScreenshots(unittest.TestCase):
    """openai_compatible._tool_messages before 2.4.0 built these three shapes inline; the helper must match them."""
    def test_every_provider_gets_what_it_got_before(self):
        result = tool_registry.ToolResult("Took a screenshot.", images=[JPEG])
        before = {
            "anthropic": [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": DATA}}],
            "openai": [{"type": "input_image", "image_url": f"data:image/jpeg;base64,{DATA}"}],
            None: [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{DATA}"}}],
        }
        for provider, parts in before.items():
            text, messages = openai_compatible._tool_messages(result, True, provider)
            self.assertEqual((text, messages), ("Took a screenshot.", [{"role": "user", "content": parts}]), provider)
            if provider:
                self.assertEqual(picture_parts.convert(parts, provider), parts)  # and the wire leaves them alone


class TaskRouter(unittest.TestCase):
    """2.4.0, R4: Ask, styles and Look and fix pick a connection by one rule (core/task_models.py)."""
    LISTED = [{"id": "cx", "name": "Codex", "kind": "codex_cli"},
              {"id": "loc", "name": "Local text", "kind": "local"},
              {"id": "eye", "name": "Local eyes", "kind": "local", "supports_images": True}]

    def setUp(self):
        from unittest.mock import patch
        from core import model_endpoints
        from services import limit_watch  # noqa: F401  its limits are read from the sign-in's own program otherwise
        limits = patch("services.bot_limit_resets.blocked_until", return_value=None)
        limits.start()
        self.addCleanup(limits.stop)
        by_id = {e["id"]: e for e in self.LISTED}
        for name, value in (("list_endpoints", lambda: list(self.LISTED)), ("get_endpoint", by_id.get)):
            patcher = patch.object(model_endpoints, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_defaults_by_need(self):
        from core import task_models
        self.assertEqual(task_models.choose("text")["endpoint"]["id"], "cx")   # a sign-in before a local model (core/default_model.py)
        self.assertEqual(task_models.choose("see")["endpoint"]["id"], "eye")

    def test_the_persons_pick_wins_or_says_why(self):
        from core import task_models, video_agent, video_lookfix
        from core import style_pack_brief
        self.assertEqual(video_agent.endpoint("cx")["id"], "cx")                 # picked: used, even an agent CLI
        self.assertEqual(style_pack_brief._endpoint("cx")["id"], "cx")
        refused = video_lookfix.route("loc")
        self.assertEqual((refused["ok"], refused["others"]), (False, ["Local eyes"]))
        self.assertIn("cannot be sent pictures", refused["why"])
        with self.assertRaisesRegex(LookupError, "No such model connection"):
            video_agent.endpoint("gone")
        self.assertEqual(task_models.choose("see", "gone")["why"], "That model connection is gone.")

    def test_nothing_fits(self):
        from unittest.mock import patch
        from core import model_endpoints, video_agent, video_lookfix
        with patch.object(model_endpoints, "list_endpoints", lambda: [self.LISTED[0]]):
            self.assertEqual(video_lookfix.route()["why"], "None of your model connections can see pictures.")
            self.assertEqual(video_agent.endpoint()["id"], "cx")
        with patch.object(model_endpoints, "list_endpoints", lambda: []):
            with self.assertRaisesRegex(LookupError, "Ask Kairos needs a model connection"):
                video_agent.endpoint()
            self.assertEqual(video_lookfix.route()["why"], "No model connection is set up.")


if __name__ == "__main__":
    unittest.main(verbosity=2)
