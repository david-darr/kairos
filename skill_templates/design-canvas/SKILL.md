---
name: design-canvas
description: Design websites, app screens, posters, slides, documents and PDFs, social posts, logos, icons and diagrams on Kairos's Design canvas with the design_* tools - grounded in real references, in a look chosen for the brief, looked at and fixed before the reply.
metadata:
  version: "2.1.0"
---

# Design canvas

A design is a canvas of boards. Each board is one plain HTML fragment (no
`<html>`, `<head>`, `<body>` or scripts) styled by its look's `--ds-*`
variables. Kairos gives every element a short id (`data-kd="btn7"`); edits
address elements by those ids. For deeper UI and UX guidance read
`ui-ux-pro-max` and call `ui_design`.

## The bar

The person compares this with the best design tools they use. A design that is
correct but looks like a template has failed. Three things decide it, in this
order, and none is optional:

1. **Real references first.** Never design a real product, brand, place or
   site from memory or from an old style document. Gather what is real, then
   design from it (next section).
2. **A point of view.** One strong idea per piece: a look chosen for this
   brief, a real type scale, a layout with a clear first read, real imagery or
   crafted illustration.
3. **Look, then fix.** Every board you write comes back as a picture. Look at
   it the way the person will, find what is weak, fix it, look again. Never
   send a design you have not seen, and never say you did not look.

**Your reply** is the design link the tool returns and one sentence on what you
made, and nothing else: no walkthrough, no list of what you checked or fixed,
no "things to know". **Write no text between tool calls** (no "building it
now", no "fixing the spacing", no "looks good"): every line you write between
steps is shown to the person as part of the reply. Work silently, then send the
one final message. A caveat that matters (a placeholder to fill, an assumption)
goes inside that one sentence.

## References first

Before the first board, collect what the design must be true to:

- **The person's own files.** A logo, screenshots, photos or a document they
  attached: `design_reference` (with `files`, or with nothing for every
  attached image) copies them into the design's assets, shows them to you and
  returns the `assets/...` paths to place.
- **Kairos itself** (the app, its website, Kip, a Kairos poster or deck):
  `design_create` with `kit: "kairos"` and no boards (or `design_reference`
  `kit: "kairos"` on a design that exists). You get real screenshots of the
  current desktop and phone app, the current website, the logo and Kip, with
  notes on how Kairos looks today; `theme: "night"` or `"parchment"` sets the
  colour tokens. Build from what the pictures show. Show the real screenshots
  in device frames instead of redrawing the app, and use the kit's Kip.
- **Any other real product, brand or site.** See it, then read it. For a
  picture of how it looks, `design_reference` with `url` (or `design_create`
  with `url` and no boards) screenshots the public page into the design's
  assets and shows it to you, as a fresh visitor: no sign-in, never a page on
  this computer or its network, and the top 3,000px of a long page. For the
  real copy, sections and names, `browse` the page too; open the source or
  files the person pointed at. Use the real name, real copy and real numbers.
  The screenshot is a reference to learn from, not artwork to paste in. If you
  cannot reach the page, say so in your one line and mark what you assumed.
- **A redesign** keeps what is true (the content, the sections people use, the
  brand's marks) and changes how it looks. List the current sections first.

Missing facts become visible placeholders like [DATE]; never invent a price,
a date, a quote or a statistic.

## Pictures

Use the person's own photos first: add them to the design's assets and use
`image_treat` with the look's `image_treatment`. Next use `image_generate`
when an image connection exists. Otherwise `image_search` for an openly
licensed photo: search, pick one, call it again with `use` set to its id,
and put the returned credit line on the board in small type. Take a stock
photo only if it matches the brief exactly (subject, count, mood); if it
does not (one player for a "trio", a generic street for a named cafe), draw
flat illustration in code in the look's colours instead (below).
Use `image_pattern` with the look's `pattern` for backgrounds and textures.
A type-led layout is always fine.

For an `image_generate` prompt, name the subject, setting, light, framing and
lens, and mood. The look's imagery style is added automatically. Never ask
for text in the picture; set type in HTML on top.

Place the returned path in `<img src="assets/...">` with real `alt` text and
`object-fit: cover` in a sized frame. Text over a photo gets a scrim, a
gradient from the look's `--ds-bg`, so contrast holds.

A person, a place, food or a product is a real image (above) when a matching
one exists; when none does, a bold flat illustration in the look's palette is
better than a photo that does not fit, and never crude clip art. What is drawn in code, as inline `<svg>` and with care:
logos and marks, icons, diagrams, charts' surroundings, patterns, device
frames, and flat or geometric illustration in the look's own colours. Draw it
on a grid, with a few confident shapes, consistent stroke widths and rounded
joins; then look at the picture, and if it reads as clip art, replace it.
A product design shows the product: a real screenshot from the references, or
the screen built properly in HTML inside a device frame, never a grey box.

## Direction first: pick a look for this brief

Nothing is built before the look is chosen. Two different briefs should never
look like the same template.

1. Call `creative_direction` with the person's request (`brief`) and what you are
   making (`type`). It returns three directions: a look, its palette and type,
   a layout and an imagery plan.
2. Pick the one that fits the subject and audience best. Say which in one line
   of your reply ("Sport look: condensed capitals and volt green, for a kids'
   league that wants energy").
3. Pass it as `look` to `design_create`. Without a look, design_create creates
   nothing and returns the three directions.

The Kairos look is only for work about Kairos itself, or when the person asks
for it; it always starts from the Kairos kit (References first), which shows
how Kairos looks today: a warm Night theme, a Parchment theme, a dot-grid
ground, Kip the mascot, gold pill buttons. If the person names colours, fonts or a brand,
pick the closest look and change only those tokens with `design_tokens`.

## A style from the person's own references

When the person attaches photos, screenshots, a PDF, a PowerPoint or a Word
file and wants their own style ("make a style from our brand deck"), use
`design_style_from_references`:

1. Call it with a `name` and the attachments' file names as `references`.
   Kairos reads them on this computer and returns a draft: every colour role
   with its value, the fonts (bundled families only; a reference's own font is
   matched, never copied) and what it changed so text stays readable.
2. If you can see the images, check the draft against them; change roles,
   fonts or buttons with `draft` + `adjust` if the person wants.
3. Save with `draft` + `save: true`. It asks the person; the style is theirs
   and private until an admin shares it. Then use it: `design_create`
   `look="<style id>"`. The reference files themselves are not kept.

The person can also do this in Tool Store > Design systems > New style from
references. A brief that names one of their styles gets it first from
`creative_direction`.

## Formats: pick one from the request

Every board is made in a named format, at that format's own size. Read what
the person asked for and pick the format; never invent a width or height.

| Request | format | orientation | size |
|---|---|---|---|
| website, landing page, web page, homepage | `website` | (none) | `pair` (default: desktop 1440 wide AND mobile 390 wide), or `desktop` / `mobile` |
| app, app screens, onboarding, mobile UI | `app` | `portrait` (or `landscape`) | `phone` 390x844 (default) or `tablet` 820x1180 |
| poster, flyer, print ad | `poster` | `portrait` or `landscape` | `2:3` (default), `3:4`, `a-series`, `18x24`, `11x17` |
| slides, deck, presentation | `slides` | `landscape` | `16:9` 1920x1080, one board per slide |
| Instagram or social post, story | `social` | `square` 1:1, `portrait` 4:5, `landscape` 1.91:1 | `post` (default) or `story` 9:16 |
| document or PDF of one or more pages: report, guide, proposal, handout, worksheet, cheat sheet | `document` | (none) | `letter` (default) or `a4`; pages flow (read `pdf-document`) |
| exactly one printed page: one-pager, flyer, certificate, one-page resume | `print` | `portrait` or `landscape` | `letter` (default) or `a4` |
| web banner, ad unit, cover image | `banner` | `landscape` | `header` 3:1 (default), `leaderboard`, `billboard`, `linkedin`, `skyscraper` |
| logo, icon or icon set, diagram, flowchart, infographic | `graphic` | `landscape` (or `portrait`) | `sheet` 1600x1000 (default), or `icon` 1024x1024 for one app icon |
| email, newsletter | `email` | (none) | 600 wide |
| exact pixel sizes the person gave | `custom` | (none) | pass `w` and `h` |

- A website is always a pair: each page gets a desktop board and a mobile
  board. Pass the desktop HTML as `html` and the mobile HTML as
  `mobile_html` (without it the mobile board starts as a copy to rework).
- Website, email and document boards are a fixed width and grow with their
  content. Never set their height; write the page and it becomes as tall as it is.
  A document prints on real Letter or A4 pages with a running header and page
  numbers; read `pdf-document` before making one.
- `custom` only when the person named exact dimensions.

## Workflow

1. References first (above), then `creative_direction`, then `design_create`
   with the look and the first board (or the first page's pair):
   `{title, look, boards: [{title, format, orientation, size?, html, mobile_html?}]}`.
   With a `kit`, create with no boards, look at the kit, then add boards.
2. Add the other boards one at a time with `design_add_board` (same fields).
   The person watches the design build beside the chat as you go.
3. **Look, then fix** (next section) after every board. This is the step
   that makes the difference; do not skip it to save time.
4. Change things with `design_edit`, never by recreating the design or
   rewriting a board. One call may carry up to 20 operations on one board.
5. Rename, duplicate, delete, reorder or move boards: `design_boards`.
   Colours and type for the whole design, or another look: `design_tokens`.
   Comments the user pinned: `design_comments`.
6. Reply with the design link the tool returns and one line.
7. Files: `design_export` with `html` (offline zip), `png`, `pdf`, `pptx` or
   `docx` (Word, document boards). PPTX is editable: every slide (or poster,
   social or print board) becomes real PowerPoint text boxes, shapes, pictures
   and charts, so write slide text
   as text (never inside an image) and charts as tables (below). Add
   `pptx_mode: "pictures"` only when the person wants exact picture slides, and
   `fonts: "design"` when they have the look's fonts installed. The export
   notes flag any text that may overflow in PowerPoint; shorten it and export
   again.

## Look, then fix

`design_create`, `design_add_board` and `design_edit` return the board as a
picture (a tall page as its screens, top to bottom; a phone page three screens
to a picture), lines marked **Measured** (what the real layout shows: text off
the edge or cut off at the bottom, text over text, a blurry picture, an empty
band) and **Notes** (type below the floor, placeholders, low contrast, a
mostly blank board). Then:

1. Fix every Measured line and Note. They are facts, not opinions.
2. Look at the picture as a stranger would for three seconds. What do you see
   first? Is that the right thing? Then run the checklist the tool returns:
   focal point and reading order, type scale and breaks, spacing rhythm and
   dead space, imagery, contrast and accent, truth to the references, and
   "would a senior designer sign this, or is it a template?".
3. Name the weakest part and make it better with `design_edit`. The result
   shows the board again. Do at least one round of fixes on every board; two
   on the board people see first (a hero, a title slide, a poster).
4. `design_snapshot` with an element `id` shows that element at twice its
   size: use it for a logo, an icon row, small type or a chart.
5. If a tool says there is no picture (the desktop app is not connected), read
   `design_outline` closely and say in your one line that you could not check
   the design as an image.

What usually needs fixing on the first look: the headline is too small or
breaks badly; everything is the same size and weight; margins are uneven;
half the board is empty or one corner is cramped; cards are all identical
boxes; the picture is missing, tiny or stretched; body text is too wide to
read (over 75 characters a line); the accent is used everywhere so nothing
stands out.

## Craft

- **Type scale.** Pick four or five sizes and use only those; the largest is
  at least three times the body size (far more on posters and slides). Tight
  leading on big headlines (0.9 to 1.05), open on body (1.45 to 1.65).
  Headlines with `text-wrap: balance`; no orphan words. Uppercase labels are
  small and tracked (.08em to .16em). Numbers that matter are huge.
- **Hierarchy.** Three levels at most on one board: the thing, its support,
  the detail. Make the difference between levels obvious, not polite.
- **Layout.** Compose on a grid (12 columns on wide boards, 4 on a phone) with
  one spacing rhythm from `--ds-space-*`. Align edges. Break the grid once, on
  purpose: an overlap, a bleed, an oversized number, a picture that crosses a
  section edge. Vary section layouts down a page; never five identical bands.
- **Density.** Empty space is a choice, placed around the focal point. Dead
  space is space nobody chose. Product screens are dense with real, specific
  content (names, numbers, times); posters and title slides are sparse.
- **Depth and finish.** Layered grounds (a soft radial glow, a texture from
  `image_pattern`, a hairline frame), soft shadows (`var(--ds-shadow-1|2)` or
  a see-through black), gradients inside shapes and scrims. Rounded corners on
  one radius scale. These finishing colours may be raw `rgba()`; flat text,
  ground and border colours come from tokens.
- **Imagery.** Every design has something to look at that is not text: a real
  screenshot in a device frame, a photo, a crafted SVG illustration, a big
  number, a chart, a pattern. Crop boldly; let pictures bleed.
- **Not a template.** Avoid: a centred headline over three identical icon
  cards; emoji as icons; a purple-to-blue gradient; every element in a
  rounded box; "Lorem", "Feature one", "Your tagline here"; decorative blobs
  that mean nothing. Write copy as a good copywriter would: specific, short,
  in the brand's voice.
- **Motion.** Boards are still. When motion matters (a hover, a page
  transition, a loading state), show the states as separate boards or add a
  small caption under the element ("Kip blinks; the card lifts 2px on hover").

## Playbooks by kind

**Website or landing page** (`website`, a desktop and mobile pair). Sections in
order: a nav with the real logo; a hero with one promise in the largest type,
one line of support, one primary action and the product shown for real; proof
(numbers, logos, a quote); three to five feature sections, each with its own
layout and its own picture; a secondary story (how it works, the mascot, the
name); pricing or download; a footer with real links. The hero must fit in
the first screen (900px on desktop, 780px on mobile) with the action visible.
Desktop content sits in a 1120 to 1200px column inside the 1440 board. The
mobile board is designed, not shrunk: one column, 16 to 20px side padding,
type resized, the nav collapsed. Use `<style>` with classes so sections share
rules. Expect 3,000 to 6,000px of desktop height for a full home page.

**App screen or UI mockup** (`app`). Build the real screen, not a sketch of
one: a status bar (time, signal, battery), a title area, the content, and a
tab bar or a floating action. Touch targets 44px or more, 16 to 20px side
padding, body 15 to 17px, a clear primary action in the thumb zone. Fill it
with believable data (real names, times, counts; mixed states such as done,
due and missed). Show state with more than colour. Icons are inline SVG on a
24px grid with a 1.75px stroke, all in one style. One screen per board; link
them with `data-kd-goto`. For a desktop app use `custom` at the window size
the person gave or `website` `desktop`.

**Poster, flyer or social post** (`poster`, `social`, `banner`). One idea, read
from across a room: a headline of two to five words at 160 to 320px, one image
or illustration that carries the mood, and the facts (what, when, where, how
much) grouped once in a clear block. Three type sizes. Use the whole board:
bleed the picture or a colour to the edges, keep text 60 to 90px from them.
Get a real picture that matches the brief (Pictures) or, with no image generator and no exact photo, draw one bold flat illustration in code; never a mismatched stock photo and never a board of
only text on a flat ground unless type is the picture.

**Slide deck** (`slides`). One idea per slide, said in the headline as a full
claim ("Signups tripled in a quarter", not "Traction"). Mix the archetypes
below; never the same layout twice in a row. Keep one frame on every slide: the
same margins (120 to 160px), a small footer (deck name, slide number) and the
same title position. Numbers become charts or one huge figure. Body text 32px
or more, at most about 40 words a slide. The title and closing slides get the
most care.

**Document or one-pager** (`document`, `print`). Read `pdf-document`. A cover or
a strong header, a clear reading column (60 to 75 characters a line), headings
on a scale, pull-outs for the numbers that matter, tables with hairlines and no
boxes. One accent colour. A one-pager is a designed page, not a memo: a
headline, three or four blocks on a grid, a figure or chart, a clear next step.

**Logo or icon** (`graphic`). A logo board is a sheet that shows a decision:
two or three concepts, each as a mark and a wordmark, then the chosen one in
use (on light, on dark, at 24px, as an app icon). Draw marks as inline SVG
from a few geometric shapes on a grid, one idea each (a letter, a shape that
says the name), no gradients until the form works in one colour. Set
wordmarks in the look's display face with deliberate tracking. Icons: one
`viewBox="0 0 24 24"`, one stroke width, rounded caps and joins, optical
alignment, the whole set on one row to compare. `design_snapshot` with the
element id checks each at twice its size.

**Diagram, flowchart or infographic** (`graphic`). Lay it out on a grid first:
boxes of equal size in rows or columns, 48px or more between them. Draw nodes
as HTML boxes (so text wraps and stays text) and connectors as one inline
`<svg>` layer over them with straight or right-angle lines, arrowheads from a
`<marker>`, labels on a `var(--ds-bg)` chip so lines never run through words.
One direction of flow. Colour means something (one accent for the main path).
Check that no line crosses a box and every label is readable at full size.
Charts of numbers stay `<figure data-chart>` tables.

## design_edit operations

```
{"op": "set_text",  "id": "h2", "text": "Welcome back"}
{"op": "set_style", "id": "btn7", "style": {"width": "100%"}}
{"op": "set_attr",  "id": "img1", "name": "alt", "value": "A calm sunrise"}
{"op": "replace",   "id": "card3", "html": "<div ...>...</div>"}
{"op": "insert",    "ref_id": "list1", "position": "last_child", "html": "<li>New</li>"}
{"op": "remove",    "id": "p4"}
{"op": "move",      "id": "btn8", "ref_id": "btn7", "position": "before"}
{"op": "replace_text", "find": "exact text", "replace": "new text"}
```

`position` is `before`, `after`, `first_child` or `last_child`. A failed call
changes nothing and says what is valid; read it and try again.

## Rules

- Colours, fonts, sizes and spacing come from variables, the same names in
  every look: `var(--ds-bg)`, `var(--ds-surface)`, `var(--ds-surface-2)`,
  `var(--ds-text)`, `var(--ds-text-dim)`, `var(--ds-accent)`,
  `var(--ds-accent-text)`, `var(--ds-on-accent)`, `var(--ds-accent-2)`,
  `var(--ds-hairline)`, `var(--ds-danger)`, `var(--ds-success)`,
  `var(--ds-font-display)` (headlines), `var(--ds-font-sans)` (everything else),
  `var(--ds-font-mono)`, `var(--ds-size-1..7)`, `var(--ds-space-1..8)`,
  `var(--ds-radius-s|m|l|pill)`, `var(--ds-border-w)`, `var(--ds-shadow-1|2)`.
  No raw hex for text, grounds or borders (shadows, gradient stops and SVG
  paint may be raw). `design_tokens` lists the values and the look's guide.
- Follow the look's guide (`design_tokens` shows it): its headline weight and
  case, its button style, its one accent moment. Copy its components
  (button.primary, button.secondary, card, list.row, nav.bar, tab.bar, input,
  kicker, headline) from `design_outline` instead of inventing structure.
- Text on an accent fill uses `var(--ds-on-accent)`. Elsewhere text uses
  `--ds-text` or `--ds-text-dim`; labels and links `--ds-accent-text`.
- Type floors, in px at the board's size: slides 24, social 22, posters 20,
  documents 13, everything else 12. Headlines on posters and slides are big:
  96 to 220px.
- One idea per slide: a headline that says the point and at most a few short
  lines. More than about 60 words is a document on a slide; split it.
- Real, readable text: no lorem ipsum, no grey bars standing in for text, no
  empty boxes standing in for images. Missing facts become visible
  placeholders like [DATE]. Buttons and tap targets at least 44px tall.
- Images: only the design's own `assets/...` files or `data:image/...` URLs.
  No external links, fonts, iframes, forms or event handlers; they are removed.
  With no image, use type, colour blocks, numbers or simple shapes as the
  visual, never an empty frame.
- Click-through without scripts: `data-kd-goto="<board slug>"` opens a board,
  `data-kd-goto="back"` goes back, `data-kd-goto-mode="overlay"` opens it as an
  overlay, and `data-kd-toggle="<element id>"` shows or hides an element.

## Charts: write the numbers, Kairos draws them

Never draw a chart of numbers by hand with divs or SVG. Put a plain table in a figure and
name the chart; every save draws it in the look's colours (bar, line, donut)
or as big numbers (stat), and the PowerPoint export makes it a native chart.

```html
<figure data-chart="bar" style="margin: 0">
  <figcaption style="font-size: 28px; margin-bottom: 16px">Signups by month</figcaption>
  <table><thead><tr><th>Month</th><th>Signups</th><th>Churn</th></tr></thead>
    <tbody><tr><td>Jan</td><td>700</td><td>80</td></tr><tr><td>Feb</td><td>1,500</td><td>95</td></tr></tbody></table>
</figure>
```

- The first column is the labels; each other column is a series (up to six).
  Numbers may be written 1,500, 1.5k, $2.4M or 45%.
- `data-chart="bar"` (add `data-orient="horizontal"` for bars across), `line`,
  `donut` (the first number column, as shares), `stat` (each row a big number:
  label, then the value as written).
- The chart is as wide as its figure; size the figure, not the drawing. Edit the
  table to change the chart.

## Layout skeletons

`creative_direction` names one or two of these for the brief. Copy the shape,
then fill it with the real content; every one uses only tokens.

**poster-stack** (poster, social): a kicker, a huge headline, one block of facts, a call to action.

```html
<main style="display: flex; flex-direction: column; width: 100%; height: 100%; padding: 96px 88px; gap: 40px; background: var(--ds-bg); color: var(--ds-text); font-family: var(--ds-font-sans)">
  <p style="margin: 0; color: var(--ds-accent-text); font-size: 28px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase">Kicker</p>
  <h1 style="margin: 0; font: 400 200px/0.9 var(--ds-font-display)">Big<br>headline</h1>
  <div style="flex: 1"></div>
  <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; padding-top: 32px; border-top: var(--ds-border-w) solid var(--ds-hairline)">
    <div><p style="margin: 0; color: var(--ds-text-dim); font-size: 22px">When</p><p style="margin: 6px 0 0; font-size: 34px; font-weight: 600">[DATE]</p></div>
    <div><p style="margin: 0; color: var(--ds-text-dim); font-size: 22px">Where</p><p style="margin: 6px 0 0; font-size: 34px; font-weight: 600">[PLACE]</p></div>
    <div><p style="margin: 0; color: var(--ds-text-dim); font-size: 22px">Who</p><p style="margin: 6px 0 0; font-size: 34px; font-weight: 600">Ages 8 to 10</p></div>
  </div>
  <p style="margin: 0; padding: 28px 36px; background: var(--ds-accent); color: var(--ds-on-accent); font-size: 40px; font-weight: 700">Sign up at [LINK]</p>
</main>
```

**big-number** (poster, slides, social): one figure carries the board.

```html
<section style="display: grid; align-content: center; width: 1920px; height: 1080px; padding: 0 160px; gap: 24px; background: var(--ds-bg); color: var(--ds-text)">
  <p style="margin: 0; color: var(--ds-accent-text); font-size: 32px; letter-spacing: .1em; text-transform: uppercase">The problem</p>
  <p style="margin: 0; font: 400 360px/0.85 var(--ds-font-display); color: var(--ds-accent)">3 hrs</p>
  <p style="margin: 0; max-width: 1100px; font-size: 48px; line-height: 1.2">a week, every freelancer, chasing unpaid invoices.</p>
</section>
```

**slide-title** (slides): the opening or a section slide.

```html
<section style="display: flex; flex-direction: column; justify-content: flex-end; width: 1920px; height: 1080px; padding: 140px 160px; background: var(--ds-bg); color: var(--ds-text)">
  <p style="margin: 0 0 32px; color: var(--ds-accent-text); font-size: 30px; letter-spacing: .12em; text-transform: uppercase">Section 01</p>
  <h1 style="margin: 0; max-width: 1400px; font: 400 150px/0.95 var(--ds-font-display)">One idea per slide</h1>
  <div style="width: 160px; height: 8px; margin-top: 56px; background: var(--ds-accent)" aria-hidden="true"></div>
</section>
```

**comparison** (slides, website, screen): two or three columns side by side.

```html
<section style="display: grid; grid-template-columns: 1fr 1fr; gap: 48px; width: 1920px; height: 1080px; padding: 140px 160px; background: var(--ds-bg); color: var(--ds-text)">
  <div style="padding: 56px; border: var(--ds-border-w) solid var(--ds-hairline); border-radius: var(--ds-radius-l); background: var(--ds-surface)">
    <p style="margin: 0; color: var(--ds-text-dim); font-size: 30px">Before</p>
    <p style="margin: 20px 0 0; font: 400 72px/1.05 var(--ds-font-display)">Spreadsheets and reminders by hand</p>
  </div>
  <div style="padding: 56px; border-radius: var(--ds-radius-l); background: var(--ds-accent); color: var(--ds-on-accent)">
    <p style="margin: 0; font-size: 30px">After</p>
    <p style="margin: 20px 0 0; font: 400 72px/1.05 var(--ds-font-display)">Invoices out in 30 seconds</p>
  </div>
</section>
```

**timeline** (slides, print): steps or a schedule left to right.

```html
<section style="display: grid; align-content: center; gap: 64px; width: 1920px; height: 1080px; padding: 0 160px; background: var(--ds-bg); color: var(--ds-text)">
  <h2 style="margin: 0; font: 400 96px/1 var(--ds-font-display)">Eight Saturdays</h2>
  <ol style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 32px; margin: 0; padding: 0; list-style: none; border-top: var(--ds-border-w) solid var(--ds-hairline)">
    <li style="padding-top: 28px"><p style="margin: 0; color: var(--ds-accent-text); font-size: 28px">Weeks 1-2</p><p style="margin: 8px 0 0; font-size: 40px">First touch</p></li>
    <li style="padding-top: 28px"><p style="margin: 0; color: var(--ds-accent-text); font-size: 28px">Weeks 3-4</p><p style="margin: 8px 0 0; font-size: 40px">Passing</p></li>
    <li style="padding-top: 28px"><p style="margin: 0; color: var(--ds-accent-text); font-size: 28px">Weeks 5-6</p><p style="margin: 8px 0 0; font-size: 40px">Teamwork</p></li>
    <li style="padding-top: 28px"><p style="margin: 0; color: var(--ds-accent-text); font-size: 28px">Weeks 7-8</p><p style="margin: 8px 0 0; font-size: 40px">Game day</p></li>
  </ol>
</section>
```

**quote** (slides, social, print): one sentence, large, with who said it.

```html
<section style="display: grid; align-content: center; width: 1920px; height: 1080px; padding: 0 220px; background: var(--ds-surface); color: var(--ds-text)">
  <p style="margin: 0; font: 400 96px/1.1 var(--ds-font-display)">"The domain was his long before it was theirs."</p>
  <p style="margin: 48px 0 0; color: var(--ds-text-dim); font-size: 34px">Defense theory of the case</p>
</section>
```

**Slides: ten archetypes.** A deck mixes them; never ten of the same. The
skeletons above cover **slide-title** (also the **section** divider: same shape,
a section number as the kicker), **big-number**, **comparison**, **timeline**
and **quote**. The other five:

**big-statement** (slides): one sentence fills the slide.

```html
<section style="display: grid; align-content: center; width: 1920px; height: 1080px; padding: 0 200px; background: var(--ds-accent); color: var(--ds-on-accent)">
  <p style="margin: 0; font: 400 120px/1.02 var(--ds-font-display)">Late payments are a design problem, not a people problem.</p>
</section>
```

**image-led** (slides): a full-height picture from the design's assets beside a short point.

```html
<section style="display: grid; grid-template-columns: 1.2fr 1fr; width: 1920px; height: 1080px; background: var(--ds-bg); color: var(--ds-text)">
  <img src="assets/..." alt="Coach and players at the first session" style="width: 100%; height: 1080px; object-fit: cover; display: block">
  <div style="display: grid; align-content: center; padding: 0 120px; gap: 32px"><h2 style="margin: 0; font: 400 96px/1 var(--ds-font-display)">Every Saturday</h2>
  <p style="margin: 0; color: var(--ds-text-dim); font-size: 36px; line-height: 1.35">Small groups, certified coaches, one ball per player.</p></div>
</section>
```

**two-column** (slides): a point on the left, its three supports on the right.

```html
<section style="display: grid; grid-template-columns: 1fr 1fr; gap: 120px; align-items: center; width: 1920px; height: 1080px; padding: 0 160px; background: var(--ds-bg); color: var(--ds-text)">
  <h2 style="margin: 0; font: 400 104px/1 var(--ds-font-display)">Why studios switch</h2>
  <ul style="margin: 0; padding-left: 1.2em; font-size: 40px; line-height: 1.5"><li>Invoices go out the day the work ships</li><li>Reminders chase late payers</li><li>Card and bank in one place</li></ul>
</section>
```

**chart** (slides): the finding as the headline, the chart as the proof.

```html
<section style="display: grid; grid-template-columns: 1fr 1.3fr; gap: 96px; align-items: center; width: 1920px; height: 1080px; padding: 0 140px; background: var(--ds-bg); color: var(--ds-text)">
  <div><h2 style="margin: 0; font: 400 96px/1 var(--ds-font-display)">Signups tripled</h2><p style="margin: 32px 0 0; color: var(--ds-text-dim); font-size: 36px">From 700 in January to 2,100 in March.</p></div>
  <figure data-chart="bar" style="margin: 0"><table><thead><tr><th>Month</th><th>Signups</th></tr></thead><tbody><tr><td>Jan</td><td>700</td></tr><tr><td>Feb</td><td>1,500</td></tr><tr><td>Mar</td><td>2,100</td></tr></tbody></table></figure>
</section>
```

**closing** (slides): the ask, and how to act on it.

```html
<section style="display: grid; align-content: center; justify-items: start; gap: 48px; width: 1920px; height: 1080px; padding: 0 160px; background: var(--ds-bg); color: var(--ds-text)">
  <h2 style="margin: 0; font: 400 140px/0.95 var(--ds-font-display)">Raising $2M to reach 5,000 studios</h2>
  <p style="margin: 0; padding: 24px 48px; border-radius: var(--ds-radius-pill); background: var(--ds-accent); color: var(--ds-on-accent); font-size: 40px">[EMAIL]</p>
</section>
```

**hero-split** (website desktop, banner): headline and action on one side, the product or picture on the other.

```html
<section style="display: grid; grid-template-columns: 1.1fr 1fr; gap: var(--ds-space-8); align-items: center; min-height: 900px; padding: var(--ds-space-8); background: var(--ds-bg); color: var(--ds-text)">
  <div><p style="margin: 0 0 var(--ds-space-4); color: var(--ds-accent-text); font-size: var(--ds-size-3); letter-spacing: .1em; text-transform: uppercase">For freelancers</p>
  <h1 style="margin: 0 0 var(--ds-space-5); font: 400 88px/0.98 var(--ds-font-display)">Get paid without the paperwork</h1>
  <p style="margin: 0 0 var(--ds-space-6); color: var(--ds-text-dim); font-size: var(--ds-size-4); line-height: 1.5">Send an invoice in 30 seconds. Ledgerly chases it for you.</p>
  <button style="min-height: 56px; padding: 0 var(--ds-space-6); border: 0; border-radius: var(--ds-radius-m); background: var(--ds-accent); color: var(--ds-on-accent); font-size: var(--ds-size-4); font-weight: 600">Start free</button></div>
  <div style="padding: var(--ds-space-6); border: var(--ds-border-w) solid var(--ds-hairline); border-radius: var(--ds-radius-l); background: var(--ds-surface)">
    <p style="margin: 0; color: var(--ds-text-dim)">Invoice #0042</p><p style="margin: var(--ds-space-3) 0 0; font: 400 64px/1 var(--ds-font-display)">$1,800.00</p>
    <p style="margin: var(--ds-space-4) 0 0; color: var(--ds-success); font-weight: 600">Paid by card, 2 days early</p></div>
</section>
```

**bento** (screen, website): a grid of cards of different sizes, each with real content.

```html
<main style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--ds-space-3); min-height: 844px; padding: var(--ds-space-6) var(--ds-space-4); background: var(--ds-bg); color: var(--ds-text); font-family: var(--ds-font-sans)">
  <h1 style="grid-column: 1 / -1; margin: 0 0 var(--ds-space-2); font: 400 var(--ds-size-6)/1.05 var(--ds-font-display)">Saturday, 9 AM</h1>
  <div style="grid-column: 1 / -1; padding: var(--ds-space-5); border-radius: var(--ds-radius-l); background: var(--ds-accent); color: var(--ds-on-accent)"><p style="margin: 0; font-size: var(--ds-size-2)">Next session</p><p style="margin: var(--ds-space-2) 0 0; font-size: var(--ds-size-5); font-weight: 700">First touch drills</p></div>
  <div style="padding: var(--ds-space-4); border: var(--ds-border-w) solid var(--ds-hairline); border-radius: var(--ds-radius-m); background: var(--ds-surface)"><p style="margin: 0; color: var(--ds-text-dim); font-size: var(--ds-size-2)">Players</p><p style="margin: var(--ds-space-1) 0 0; font-size: var(--ds-size-6)">14</p></div>
  <div style="padding: var(--ds-space-4); border: var(--ds-border-w) solid var(--ds-hairline); border-radius: var(--ds-radius-m); background: var(--ds-surface)"><p style="margin: 0; color: var(--ds-text-dim); font-size: var(--ds-size-2)">Week</p><p style="margin: var(--ds-space-1) 0 0; font-size: var(--ds-size-6)">1 of 8</p></div>
</main>
```

**editorial-column** (print, email, website): a narrow reading column under a strong headline.

```html
<article style="display: grid; justify-items: center; padding: 72px 64px; background: var(--ds-bg); color: var(--ds-text)">
  <div style="width: 100%; max-width: 640px">
    <p style="margin: 0; color: var(--ds-accent-text); font-size: 14px; letter-spacing: .14em; text-transform: uppercase">Parent and player guide</p>
    <h1 style="margin: 12px 0 20px; font: 400 56px/1.02 var(--ds-font-display)">Welcome to camp</h1>
    <p style="margin: 0 0 16px; font-size: 17px; line-height: 1.65">Eight Saturdays of first touch, passing and teamwork, coached by certified coaches.</p>
    <hr style="margin: 32px 0; border: 0; border-top: var(--ds-border-w) solid var(--ds-hairline)">
  </div>
</article>
```

**grid-12** (poster, print, website): content locked to a twelve-column grid; headline spans eight, facts four.

```html
<main style="display: grid; grid-template-columns: repeat(12, 1fr); column-gap: 24px; align-content: start; width: 100%; height: 100%; padding: 80px; background: var(--ds-bg); color: var(--ds-text)">
  <h1 style="grid-column: 1 / 9; margin: 0; font: 800 150px/0.9 var(--ds-font-display)">Annual report</h1>
  <div style="grid-column: 10 / 13; align-self: end; border-top: var(--ds-border-w) solid var(--ds-hairline); padding-top: 16px; font-size: 22px">2026<br>Engineering</div>
</main>
```

**app screen** (app): status, title, the main content, one action at the bottom.

```html
<main style="display: flex; flex-direction: column; min-height: 844px; padding: var(--ds-space-7) var(--ds-space-5) var(--ds-space-6); background: var(--ds-bg); color: var(--ds-text); font-family: var(--ds-font-sans)">
  <p style="margin: 0; color: var(--ds-text-dim); font-size: var(--ds-size-2)">Step 1 of 3</p>
  <h1 style="margin: var(--ds-space-3) 0; font: 400 var(--ds-size-7)/1.02 var(--ds-font-display)">Build a habit that lasts</h1>
  <p style="margin: 0; color: var(--ds-text-dim); font-size: var(--ds-size-3)">One small step every day.</p>
  <div style="flex: 1"></div>
  <button data-kd-goto="screen-2" style="min-height: 52px; border: 0; border-radius: var(--ds-radius-m); background: var(--ds-accent); color: var(--ds-on-accent); font-size: var(--ds-size-3); font-weight: 600">Continue</button>
</main>
```
