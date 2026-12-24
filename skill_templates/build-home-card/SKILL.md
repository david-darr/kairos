---
name: build-home-card
description: Give a Kairos tab a card on the New chat screen (Home). The tab returns plain data and the app draws it in its own style.
---

# Build a Home card

Home is the New chat screen: the greeting, the composer, and under it an
"At a glance" board of cards. A tab can offer one or two cards there. **Build
the card when you create the tab**, with `build-custom-tab`. A tab with no card
is missing its best view of itself.

## The rule that shapes everything

A card is **data, not markup**. Your tab returns small dictionaries from a
`home_cards(user)` hook. The app draws each card itself, in the New chat style,
in every look (Night, Parchment, Color). You never send HTML, CSS, SVG, a URL, a
script or an icon: they are dropped, and tags in text are stripped. A tab's
own `view.css` never reaches the board. This keeps the board symmetric and keeps
untrusted tab content out of the main page.

The card is **off until the person adds it**: they press **Customize** beside
"At a glance", find it under **Your tabs** (or **Kairos tabs** for a tab Kairos
ships), and switch it on or drag it onto the board. Tell them this when you
hand the tab over. Their choice and the card's place are saved per account.

## The data hook

1. In `tab.json`, put `"home_cards"` in `hooks`.
2. In `hooks.py`, write `def home_cards(user)` (sync or async). Return a list of
   at most **two** card dictionaries, or `[]` when there is nothing to show (the
   card is then left off the board, not drawn hollow).
3. Read only cheap local data scoped to `user` (use `api.read_json`). The hook
   has a **2-second limit**; no model calls, no network. A slow or failing
   hook is skipped without harming other cards.

## The card

Every card has a stable `id` (`[a-z][a-z0-9_-]{0,63}`, unique in the tab; the app
namespaces it as `tab:<slug>:<id>`), a nonempty `title` of at most 40
characters, a `kind`, and an optional `size`: `"s"` (one column, the default) or
`"m"` (two columns; use it only for a card with four tiles or a wide list). The
board is 3 columns on a wide screen, 2 on a medium one and 1 on a phone, and the
app packs the cards so every row is full and its cards share one height, so you
never size or position a card.

The five kinds, with their limits (plain text; core strips tags and control
characters before counting):

- `stat`: `value` (a finite number, or text up to 12 characters), `label` (up to
  40); optional `detail` (up to 80). Drawn as one big number and a caption.
- `progress`: `label` (up to 40), `value` and `total` (finite numbers, `total`
  greater than 0); optional `detail`. A bar, capped at 100%, with the real numbers shown.
- `list`: `rows`, 0 to 5 of `{title (up to 80), meta (up to 80, optional),
  badge (up to 20, optional), tone (optional)}`; optional `empty_text` (up to 80).
- `figures`: `figures`, 1 to 4 of `{value (number or text up to 12), label (up to 24),
  tone (optional)}`. Big numbers side by side, like "14 applied, 3 interviews, 1 offer".
- `tiles`: `tiles`, 0 to 4 of `{title (up to 24), badge (up to 16, optional), tone (optional)}`;
  optional `detail`, `empty_text`. Small portrait tiles; the right kind for videos, files or posts. Pair with `"size": "m"`.

`tone` is one of `default`, `warn`, `danger`, `ok`: use `danger` for overdue,
`warn` for today, `ok` for done or good news, and nothing otherwise. Unknown
fields and invalid or duplicate cards are dropped one by one.

## What the app draws (so you choose content that fits)

You do not write this markup; this is what the host builds from your data, so
you can judge how your content will look. The frame is a `section.nc-card`
(rounded 24px, `--rd-surface-solid` fill, `--rd-line` border) with a head:
`h2.nc-title` (your title, 15px) and an **Open** link to your tab. The body is
by kind: `.nc-figure-line` (a big `--rd-font-title` number and `.nc-caption`),
`.nc-rows` of `.nc-row` buttons (title, then `.nc-row-meta`, and a `.nc-chip`
for the badge), `.nc-figures` of `.nc-fig`, `.nc-tiles` of `.nc-tile`, or
`.nc-bar` for progress. Text uses `--rd-ink`, `--rd-ink-dim`; accents use
`--rd-gold` (the app's gold), `--rd-working` (the blue) and `--danger`,
`--warn`, `--success` for tones. A card from a tab the person built has a dashed
gold border so they can tell it from the app's own cards. Everything is
clipped with an ellipsis, so keep titles short and put the one number that
matters first.

Click targets: the whole title row link and every row or tile open your tab.

## Example: Job Tracker

`tab.json` declares the hook:

```json
{ "slug": "job_tracker", "name": "Job Tracker", "version": "1.0.0",
  "description": "Track applications, interviews and offers.", "api": 1,
  "hooks": ["home_cards"] }
```

`hooks.py`:

```python
from core import tab_api

api = tab_api.for_tab(__package__)


def home_cards(user):
    roles = api.read_json("roles.json", {}).get(user, [])
    if not roles:
        return []
    count = lambda stage: sum(1 for r in roles if r.get("stage") == stage)
    return [{"id": "pipeline", "title": "Job Tracker", "kind": "figures",
             "figures": [{"value": len(roles), "label": "applied"},
                         {"value": count("interview"), "label": "interviews"},
                         {"value": count("offer"), "label": "offer",
                          "tone": "ok" if count("offer") else "default"}]}]
```

A working copy lives in the Kairos source at `scripts/fixtures/tabs/job_tracker`.

## Checklist before you hand it over

- The hook returns `[]` for a person with no data, and never raises.
- At most two cards, each with a stable unique `id`, a short `title` and the
  right kind: a number or two for `stat` and `figures`, a few rows for `list`,
  video, file or post tiles for `tiles`.
- Only values you computed from this person's own data (`user`); nothing from
  another account; no secrets, tokens or full message bodies.
- No HTML, URLs or styling anywhere in the returned values.
- You told the person: open **Customize** beside "At a glance" on New chat, find
  the card under **Your tabs**, and switch it on.
