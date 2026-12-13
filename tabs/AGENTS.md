# tabs/

Prebuilt tabs that ship with Kairos: `crm/` and `school/`. People install or
build more as folder tabs at runtime.

## What a tab is

One folder: `tab.json` (metadata and declared hooks), `routes.py` (its router),
and optionally `service.py`, `hooks.py`, `view.js` and `view.css`. It talks to
Kairos only through `core/tab_api.py`, and keeps its data under
`data/tab-data/<slug>/` at runtime.

The how-to is the bundled skill `skill_templates/build-custom-tab/SKILL.md`.
The CRM tab's own design and guarantees are in `crm/README.md`.

## Look

A tab starts with the app's look for free. The shared defaults for headings, cards, buttons, fields and tables live in a
CSS cascade layer, `kairos-tab-base` (`static/css/redesign-workspaces.css`), so any rule in a tab's own `view.css` wins without
`!important`, and a tab with no CSS still looks right.

- Variables, set on the tab's root element with zero specificity: `--ink --dim --card --line --gold --radius-card --font-ui
  --font-display --ease-spring` (and `--dur-spring`). A tab changes one by setting it **on its own root or below**; a value set higher
  up (`:root`, `body`) does not reach the tab, because the root's own declaration beats inheritance.
- The layer loses to the app's own unlayered shared rules (`.btn.primary`, fields, `.card`) and to inline `style=""`; to override those,
  match their specificity. Never use `!important` to beat the shared look.
- `"style": "own"` in `tab.json` removes the shared look (the variables stay). Any other `style` value is ignored.
- Phone touch floor, for every tab including `"own"` ones: on a phone, fields and buttons are at least 44px high (buttons 44px wide). It is
  unlayered at specificity 0,5,0 so it beats the app's 34px fields; a rule of the same shape, written later in the tab's own CSS (host
  prefix `.kairos-redesign [data-view][data-custom-tab="true"] .my-view .x`), wins.

## Rules

- No base-app module imports tab code; the app calls declared hooks.
- Tab code imports only `core/tab_api.py` from Kairos.
- Data is per account: `data_dir` is `tab-data/<slug>/` in the current account. Old-format tabs (a `tabs` folder of routes, services and views in the data folder) read fixed paths, so they open only in the first admin's account unless their routes module sets `TAB_PER_ACCOUNT = True` (core/custom_tabs.py).
- Tests: `scripts/test_crm.py`, `scripts/test_tabs.py`.
