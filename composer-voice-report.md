# Composer voice report (2026-11-30)

Branch feat/composer-voice (worktree data\worktrees\composer-voice). Commit 38afac35, then local dev 16ce56d7 merged in cleanly (64252c01). Nothing pushed.

## What changed
- Main chat and New chat: round glass Dictate (#chat-mic) and Open Mic (#chat-openmic, waveform, aria-pressed) sit directly before Send on desktop, in that order. Open Mic left the + menu. The phone layout is unchanged (the buttons move back to the phone places on resize).
- Specificity bug fixed in redesign-chat.css: the recording and live-state rules were (1,3,0) against the base rule's (1,4,0), so neither Dictate's red nor Open Mic's live look ever showed. They are (1,5,0) now.
- Forge Home and the Forge session: Dictate now shows on desktop, before Send. Forge has no voice conversation, so there is no Open Mic there (no dead button).
- Bots chat: Dictate and Call (waveform, the Bots voice conversation) sit before the round button; the empty round button rests as a disabled Send on desktop. Dictate has a recording state and Escape clears it. In the Advanced form the auto margin moved from Send to the first voice button.
- Bots Advanced at narrow desktop widths (David's option 2): botsShell.js watches the Chat section; under 700 px (SHEET_BELOW) the threads open over the chat as on a phone (.bots-chatgrid.is-sheet in bots-page.css), so the conversation keeps its width. Before, at 1100 px the conversation card was about 140 px wide.
- Unchanged: side chat, Design composer, agent session chat (already Dictate before Send), notch composer.
- demo/fixtures.js: a route returning [] for /api/agent-calls/pending/ (the Bots call screen asked for it; the mock had none).

## Tests (exact)
- New check scripts/composer-voice-checks.cjs behind --composer-voice-only (registered in ui-smoke.cjs and test_changed.py): buttons present and immediately before Send in DOM and on screen, round, Send-sized, no gold, named, not in the + menu; start and stop through the speech stand-ins; Tab order and 2px rings; reduced motion; idle buttons identical (background, border, colour, opacity, disabled); Bots conversation card at least 360 px and composer row at least 250 px and the threads list reachable (Escape returns focus); phone unchanged. Night and Parchment, 1440 and 1100 px. PASS (final run: after3).
- --g2-only, --interface-only, --bots-only: exit 0. --chat-popups-only: PASS on rerun (first run failed on the + menu "last row is Compact" assertion; Compact only shows with chat context, so it now asserts the last visible row is reachable by arrow keys).
- Python: test_kairos_theme 8 OK, test_spring_curves 3 OK, test_bots_shell_static 15 OK, test_site_demo 8 OK. test_smoke_parts.cjs PASS. Motion audit 40. test_bots_look and test_leave_guard PASS. node --check clean.
- Old-layout assertions updated, none weakened: g2-chat-checks, interface-checks, bots-chat-checks, chat-popups-checks, test_bots_composer, test_bots_look (added audio-lines to the exact icon list), ui-smoke.
- Full ui-smoke (three parts) on the merged tree: part 3 PASS (every Bots check). Part 1: first run failed at media-viewer-checks.cjs:161 (scroll 3311 vs 3324); --media-viewer-only alone PASSED and a --part 1 rerun PASSED, so a flake. Part 2: FAILS at mobile-sidebar-checks.cjs:246, "Let go mid-swipe..." ([105,...] then [70,...]) in two runs on my branch, and the SAME assertion fails with the same [70,70,...] on untouched dev 16ce56d7 run today in a fresh worktree. So it is not caused by this branch; it looks load-dependent. Checks after that point in part 2 were NOT reached on either, and I could not reach them (my attempt to skip that one assertion locally was refused, so I did not).

## Pictures (data\ui-review under the worktree)
composer-voice-before, composer-voice-after, composer-voice-after3 (final). Looked at: main chat before and after (Night, Parchment), live Open Mic (green ring), Forge Home, Bots Advanced 1100 before (card squeezed to ~140 px, text one letter per line, composer stacked) and after (threads over the chat, full-width conversation, Dictate, Call, Send on one row). Idle voice buttons match in after3. Phone pictures not opened (the check asserts the phone is unchanged).

## Doubtful
- Bots Call stands in for Open Mic; its test only opens and closes the call screen.
- Stop (Bots Advanced, while working) sits between Call and the round button.
- The 700 px threshold applies to the Simple form too, and to any width where the Chat section is that narrow.
- The mobile-sidebar release check fails on dev too: someone should look at it (load-dependent timing).

## Fix pass (2026-11-30)

The review's seven low findings, all fixed on feat/composer-voice (one new commit on top of e9f142cb; nothing pushed).

1. Reduced motion now really wins. The three reduced-motion blocks (redesign-chat.css, redesign-forge.css, bots-composer.css) repeat the base rules' selectors, so they out-rank both the base transition and the press (`--rd-press: 1`, `transform: none`, transition list is colour, background and border only). The check now presses the button for real (mouse down through CDP) and reads the transform, and asserts `transform` is not in the transition list itself, which the global `* { transition-duration: .01ms }` rule cannot fake.
2. Forge Dictate keeps keyboard focus: `place()` in mobileDictation.js only inserts when the button is not already directly before Send. The check focuses it, fires `kairos:appearance`, and asserts the node was never removed and still has focus.
3. Bots no longer flashes the threads list at narrow widths: botsShell.js measures the Chat section synchronously right after mounting (before first paint) and applies sheet mode under an `is-settling` class that suppresses the fade. The check samples every animation frame while a bot opens at 1100 px and asserts sheet mode on in every frame and the list never drawn.
4. Accessibility is one model: main-chat Dictate sets aria-pressed (false, true while recording, false while transcribing); Open Mic's label goes "Stop the Open Mic conversation" while live and back to "Start an Open Mic conversation". The check now requires aria-pressed on every Dictate (it used to accept a missing attribute) and the Open Mic labels.
5. Bots Dictate shows a transcribing state (class busy, dimmed, aria-busy, aria-disabled, label "Transcribing") and botsChat.js ignores a press while a clip is being transcribed or a recorder is starting. The check delays transcription, asserts the state, presses a third time and asserts no second recording and the words inserted once.
6. A hidden Bots Dictate no longer draws: `:not([hidden])` on the base rule. The check hides it and asserts display none, no boxes, and (Advanced) Call takes the auto margin.
7. composer-voice-checks.cjs gained: resize across 768 px mid-recording and mid-Open Mic (same nodes, state, names, order, location, and the recording still stops and transcribes), the terminal chat style (34 px, 10 px radius, order, row, red Dictate and green Open Mic through the real tokens, tab order, reduced motion), and Forge Home and a Forge session across a phone resize (same button, after Send on the phone, directly before Send again on the desktop). Limit: Forge Dictate is not drawn at rest on a phone in these fixtures (the phone composer's own rest state), so the phone check asserts placement, not a click.

Not done: I did not mutation-test each new assertion by reverting its fix; each was written against the code path the review described. docs/demo was rebuilt.

### Tests (exact)
- `--composer-voice-only` (both looks, 1440 and 1100): PASS (fourth run; runs 1 to 3 failed on bugs in my new check code, fixed).
- `--interface-only` PASS, `--chat-popups-only` PASS, `--g2-only` PASS (first run failed at media-viewer-checks.cjs:161, scroll 3311 vs 3324, the same flake the first report noted; rerun PASS), `--bots-only` PASS (first run failed at bots-onboarding-checks.cjs:68, the 44 px target wait on the phone settings, a load flake; rerun PASS), `--makes-only` PASS.
- Static: test_kairos_theme 8 OK, test_spring_curves 3 OK, test_bots_shell_static 15 OK, test_site_demo 8 OK (after rebuild), test_smoke_parts PASS, test_bots_look PASS (10), test_leave_guard PASS, test_bots_composer PASS, motion audit 40, node --check clean.
- Full `run-electron-test.cjs scripts/ui-smoke.cjs`: part 1 PASS, part 3 PASS, part 2 FAIL at design-canvas-checks.cjs:1095 (a `.chat-input-bar` overflow, makes design parchment 1440). That is a flake: `--makes-only` passes, and a `--part 2` rerun passed the same check, then failed only at mobile-sidebar-checks.cjs:246 "Let go mid-swipe, the page carries on from the finger without jumping back: [53,53,53,53,53,53,53,53]", the known intermittent failure that also fails on dev (fix/sidebar-swipe). Not touched.
