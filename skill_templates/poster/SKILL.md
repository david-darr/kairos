---
name: poster
description: |
  Make a real poster, flyer or single-page announcement on Kairos's Design
  canvas, in a look chosen for its subject, with real legible text (not an AI
  image, which garbles words), then hand it over as PNG, PDF or PPTX. Use when
  asked to create, design or make a poster, flyer, or one-page promo graphic.
license: MIT
metadata:
  version: "2.3.0"
---

# Poster: a designed, legible poster on the Design canvas

A poster has to be read from across a room: one big idea, a few facts, one
call to action, all as real text. Build it as a `poster` board on the Design
canvas (read `design-canvas` for the tools), so every model makes it the same
way, it is checked as it is built, and the person can change any word later.

## Pictures

Follow the Pictures section in `design-canvas` for photos, generation,
licensed search and credits, treatments, patterns and placement. A type-led
layout is fine; never draw people, places or products as clip art in SVG or CSS (a bold flat illustration or pattern in the look's colours, drawn with care, is fine).

## Steps

1. **Direction.** Call `creative_direction` with the request and `type: "poster"`.
   Pick the look that fits the subject (a kids' camp is not a law firm) and say
   why in one line. The Kairos look is only for posters about Kairos.
2. **Size.** `format: "poster"`. Portrait `2:3` unless the person says
   otherwise; `18x24` or `11x17` when they name a print size; `a-series` for A4
   to A0. A poster for social media is a `social` board instead.
3. **Build it in one board** with `design_create` `{title, look, boards: [{title,
   format: "poster", orientation: "portrait", html}]}`. Start from the
   `poster-stack`, `big-number` or `grid-12` skeleton in `design-canvas`:
   - a kicker (who or what, small, in the accent text colour);
   - the headline, huge: 160 to 320px, `var(--ds-font-display)`, the look's
     weight and case, two to five words;
   - the facts as a short block or grid (when, where, who, price), 28 to 40px;
   - one call to action on an accent fill with `var(--ds-on-accent)` text;
   - room for the picture (step 4). Never an empty box or grey bars.
4. **Pictures, every time.** Right after `design_create`, get the poster's
   picture: `image_generate` when an image connection exists, or `image_treat`
   on a photo the person gave you. With neither, a stock photo is the exception,
   not the default. Use `image_search` only when a result matches the brief
   exactly (the same subject, the same count, the same mood: one saxophonist
   is not "a live trio", a generic street is not "the Blue Door Cafe").
   When no result fits, or you are unsure, draw one bold flat illustration in
   code instead: inline `<svg>`, four to six confident shapes (the instruments,
   the cup, the arch, the sun) in the look's colours with `var(--ds-accent)` for
   the one focal shape, big enough to be the picture, bleeding to an edge.
   Never a mismatched photo to fill the space. Place a photo with `design_edit`
   (`<img src="assets/...">`, `object-fit: cover`, a scrim under any text on
   it, and the credit line `image_search` gives). `image_pattern` gives a
   texture behind the type. A finished poster always has a picture, an
   illustration or a texture.
5. **Look, then fix.** Every call returns the poster as a picture, with Measured
   lines and Notes (type below 20px, empty boxes, contrast, text cut off). Fix
   each with `design_edit`, then look at the picture as someone walking past
   would: is the headline readable from across a room, is there one focal
   point, is the whole board used, do the facts sit together? Improve the
   weakest part and look again. At least two rounds on a poster.
6. **Hand it over.** `design_export` with `png` for sharing and printing at
   home, `pdf` for a print shop, `pptx` if they want to change the words in
   PowerPoint (the text, shapes and pictures come out editable), when the
   person asked for a file. Your reply is the design link (and the export
   link if you made one) and one line.

## Notes

- Never invent facts the person didn't give (a date, an address, a phone
  number): leave a visible placeholder like [ADD LOCATION].
- PNG, PDF and PPTX exports need the Kairos desktop app; the offline HTML zip
  works everywhere. If an export says it needs the desktop app, say so and
  give the design link.
