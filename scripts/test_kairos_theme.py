"""The Kairos theme holds (brand handoff 2026-10-06; spec: the vault note
"Kairos Rebrand (Build Spec)").

What these prove: every color in the app's stylesheets and scripts comes from
the theme's tokens, so Settings > Appearance can re-derive all of them and a
dark-ground literal can't creep back onto parchment; and every text color the
theme defines reads at WCAG AA (4.5:1) on every ground it is used on.

No app or browser is started.
Run: python scripts/test_kairos_theme.py
"""
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
STATIC = REPO / "static"
COLOR = re.compile(r"#[0-9a-fA-F]{3,8}\b|\brgba?\(\s*\d")

# Files whose literal colors are the point, each with why.
ALLOWED_FILES = {
    "css/kairos-theme.css": "the brand palette itself",
    "js/appearance.js": "derives the tokens for a person's own base color",
    "js/views/agents.js": "the agent colors the backend accepts (services/agent_service.py COLORS)",
    "js/views/appearancePanel.js": "the base colors a person can pick",
    "js/browseLook.js": "the colours a person can pick for Browse's own look",
    "js/browseHome.js": "Speed Dial tile colours, picked from a site's name",
    "js/studioShotForm.js": "a film shot's default tint and subject colours, as the film renderer draws them (static/motion/filmworlds.js)",
    "js/kipLooksModel.js": "Kip's preset looks and the colours a described look can name (services/agent_service.py COLORS)",
}
# Single literals allowed elsewhere, each with why.
ALLOWED_SNIPPETS = (
    "linear-gradient(#fff 0 0)",          # a mask shape, not a painted color
    "background: #fff; }",                # web pages and documents keep their own white page
    "color:#202124;background:white",     # an HTML artifact's own sandboxed page
)


def root_block(text: str) -> tuple[int, int]:
    start = text.find(":root {")
    return (start, text.find("\n}", start)) if start >= 0 else (-1, -1)


def raw_colors(path: Path) -> list[str]:
    rel = path.relative_to(STATIC).as_posix()
    if rel in ALLOWED_FILES:
        return []
    text = path.read_text(encoding="utf-8")
    skip = []
    if rel == "css/style.css":
        skip.append(root_block(text))  # the token map
    if rel == "css/usage-overlay.css":
        start = text.find(":root{--n-body")
        skip.append((start, text.find("}", start)))  # the notch's own reverse palette
    if rel == "css/notch-v2.css":
        start = text.find("body.n2{--n2-shell")
        skip.append((start, text.find("}", start)))  # the redesigned notch's palette (Designs/Notch boards)
    found = []
    for number, line in enumerate(text.splitlines(), 1):
        offset = sum(len(l) + 1 for l in text.splitlines()[:number - 1])
        if any(a <= offset <= b for a, b in skip):
            continue
        if line.lstrip().startswith(("//", "/*", "*")):
            continue
        if COLOR.search(line) and not any(s in line for s in ALLOWED_SNIPPETS):
            found.append(f"{rel}:{number}: {line.strip()[:120]}")
    return found


def files():
    for pattern in ("css/*.css", "js/*.js", "js/views/*.js"):
        yield from sorted(STATIC.glob(pattern))


# -- contrast --------------------------------------------------------------

def tokens() -> dict:
    text = (STATIC / "css" / "kairos-theme.css").read_text(encoding="utf-8")
    style = (STATIC / "css" / "style.css").read_text(encoding="utf-8")
    a, b = root_block(style)
    found = {}
    for source in (text, style[a:b]):
        for name, value in re.findall(r"(--[\w-]+):\s*([^;]+);", source):
            found[name] = value.strip()
    return found


def night_tokens() -> dict:
    """The Parchment table with Night's working tokens laid over it (kairos-theme.css)."""
    text = (STATIC / "css" / "kairos-theme.css").read_text(encoding="utf-8")
    start = text.find(':root[data-appearance="night"] {')
    block = text[start:text.find("\n}", start)]
    table = tokens()
    table.update({name: value.strip() for name, value in re.findall(r"(--[\w-]+):\s*([^;]+);", block)})
    return table


def resolve(name: str, table: dict) -> tuple:
    value = table[name]
    while value.startswith("var("):
        value = table[value[4:-1].strip()]
    if value.startswith("#"):
        return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))
    raise ValueError(f"{name} is {value}, not a solid color")


def luminance(rgb) -> float:
    c = [v / 255 for v in rgb]
    c = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in c]
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]


def ratio(a, b) -> float:
    x, y = sorted((luminance(a), luminance(b)), reverse=True)
    return (x + .05) / (y + .05)


def unclosed_blocks(text: str) -> list[int]:
    """Line numbers of `{` that never close, and of stray `}`: a lost brace
    silently turns every later rule into part of the block above it."""
    text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group()), text, flags=re.S)
    text = re.sub(r"\"(?:[^\"\\\n]|\\.)*\"|'(?:[^'\\\n]|\\.)*'", '""', text)
    line, opened, stray = 1, [], []
    for ch in text:
        if ch == "\n":
            line += 1
        elif ch == "{":
            opened.append(line)
        elif ch == "}":
            if opened:
                opened.pop()
            else:
                stray.append(line)
    return opened + stray


class ThemeTests(unittest.TestCase):
    def test_no_raw_colors_outside_the_theme(self):
        found = [hit for path in files() for hit in raw_colors(path)]
        self.assertEqual(found, [], "use a theme token (static/css/style.css :root):\n" + "\n".join(found))

    def test_no_stylesheet_turns_the_app_scrollbar_off(self):
        # scrollbar-color, or any scrollbar-width but none and auto, puts the system's own scrollbar back (style.css says why).
        stock = re.compile(r"scrollbar-color\s*:|scrollbar-width\s*:(?!\s*(?:none|auto)\b)", re.I)
        found = []
        for path in [*files(), *sorted((REPO / "tabs").glob("*/*.css")), *sorted((REPO / "tabs").glob("*/*.js")), *sorted((REPO / "electron").glob("*.css"))]:
            text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), path.read_text(encoding="utf-8"), flags=re.S)
            found += [f"{path.relative_to(REPO).as_posix()}:{n}" for n, line in enumerate(text.splitlines(), 1) if stock.search(line)]
        self.assertEqual(found, [], "these show the system's scrollbar instead of the app's:\n" + "\n".join(found))

    def test_framed_pages_carry_the_app_scrollbar(self):
        import sys
        sys.path.insert(0, str(REPO))
        from core.frame_style import FRAME_SCROLLBARS
        shared = re.search(r"FRAME_SCROLLBARS = '(.*)';", (STATIC / "js/frameScrollbars.js").read_text(encoding="utf-8")).group(1)
        self.assertEqual(FRAME_SCROLLBARS, shared, "the server's copy and the page's are the same")
        bare = [path.name for path in sorted((STATIC / "js").glob("*.js"))
                for line in path.read_text(encoding="utf-8").splitlines()
                if ".srcdoc = `" in line and "FRAME_SCROLLBARS" not in line]
        self.assertEqual(bare, [], "a page written into a frame has no app scrollbar")

    def test_every_stylesheet_closes_its_blocks(self):
        found = [f"{path.name}: line {line}" for path in sorted((STATIC / "css").glob("*.css"))
                 for line in unclosed_blocks(path.read_text(encoding="utf-8"))]
        self.assertEqual(found, [], "unbalanced braces:\n" + "\n".join(found))

    def test_the_brace_check_would_catch_a_lost_brace(self):
        self.assertEqual(unclosed_blocks("@media (max-width: 768px) {\n  .a { color: red; }\n.b { x: y; }\n"), [1])
        self.assertEqual(unclosed_blocks(".a { content: '}'; } /* { */\n"), [])

    def test_the_check_would_catch_a_raw_color(self):
        probe = STATIC / "css" / "zz-probe.css"
        probe.write_text(".x { color: #101113; background: rgba(255, 255, 255, .04); }\n", encoding="utf-8")
        try:
            self.assertEqual(len(raw_colors(probe)), 1)
        finally:
            probe.unlink()

    def test_text_reads_at_aa_on_every_ground(self):
        table = tokens()
        grounds = ["--bg", "--bg-panel-solid", "--surface-2", "--sidebar-bg"]
        texts = ["--text", "--text-dim", "--text-faint", "--accent", "--danger", "--success", "--warn"]
        low = []
        for ground in grounds:
            for text in texts:
                value = ratio(resolve(text, table), resolve(ground, table))
                if value < 4.5:
                    low.append(f"{text} on {ground}: {value:.2f}")
        self.assertEqual(low, [], "below WCAG AA (4.5:1)")

    def test_night_text_reads_at_aa_on_every_ground(self):
        # Night is the default look (2026-11-16): the same bar as Parchment, on Night's own grounds.
        table = night_tokens()
        self.assertEqual(table["--bg"], "var(--k-night-ground)", "the Night block was not found")
        grounds = ["--bg", "--bg-panel-solid", "--surface-2", "--sidebar-bg"]
        texts = ["--text", "--text-dim", "--text-faint", "--accent", "--danger", "--success", "--warn", "--k-gold-text"]
        low = [f"{text} on {ground}: {ratio(resolve(text, table), resolve(ground, table)):.2f}"
               for ground in grounds for text in texts
               if ratio(resolve(text, table), resolve(ground, table)) < 4.5]
        self.assertEqual(low, [], "Night below WCAG AA (4.5:1)")

    def test_gold_text_has_a_value_in_each_look(self):
        # F110: Night wrote gold words in Parchment's gold. Real words are measured by scripts/gold-text.cjs.
        text = (STATIC / "css" / "kairos-theme.css").read_text(encoding="utf-8")
        start, end = root_block(text)   # tokens() keeps the last value it meets, and that is Night's
        day, night = {**tokens(), **dict(re.findall(r"(--[\w-]+):\s*([^;]+);", text[start:end]))}, night_tokens()
        self.assertEqual(day["--k-gold-text"], "#83601F", "Parchment keeps its own")
        self.assertEqual(resolve("--k-gold-text", night), resolve("--k-night-gold-hi", night), "the boards' Night gold for text")
        for ground in ("--k-parchment", "--k-surface"):
            self.assertGreaterEqual(ratio(resolve("--k-gold-text", day), resolve(ground, day)), 4.5, ground)

    def test_dark_text_reads_on_the_gold_fill(self):
        # The gold primary button and your own message: --k-on-gold on both ends of the gold fill,
        # read from redesign.css so a change to the fill is tested (Parchment hi -> --rd-gold-end,
        # Night hi -> its own --rd-gold-end).
        table = night_tokens()
        css = (STATIC / "css" / "redesign.css").read_text(encoding="utf-8")
        ends = re.findall(r"--rd-gold-end:\s*var\((--[\w-]+)\)", css)
        self.assertEqual(len(ends), 2, "expected a Parchment and a Night --rd-gold-end")
        for gold in ("--k-gold-hi", "--k-night-gold-hi", *ends):
            self.assertGreaterEqual(ratio(resolve("--k-on-gold", table), resolve(gold, table)), 4.5, gold)

    def test_text_reads_on_an_accent_fill(self):
        # 2.4.0: --on-accent is the text on a plain accent fill (Studio's primary buttons), in both looks.
        for table in (tokens(), night_tokens()):
            self.assertGreaterEqual(ratio(resolve("--on-accent", table), resolve("--accent", table)), 4.5)
    def test_the_ink_pill_reads(self):
        table = tokens()
        self.assertGreaterEqual(ratio(resolve("--text", table), resolve("--bg-panel-solid", table)), 4.5)


if __name__ == "__main__":
    unittest.main()
