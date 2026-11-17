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
`!important`, and a tab with no CSS still looks right. These variables are stable, set on every tab's root, and may be set again by
the tab: `--ink --dim --card --line --gold --radius-card --font-ui --font-display --ease-spring` (and `--dur-spring`). A tab's own
rule still needs the specificity of the app's own rule for the same part (for example `.btn.primary`). `"style": "own"` in
`tab.json` removes the shared look; the variables stay. Never put `!important` in a tab to beat the shared look.

## Rules

- No base-app module imports tab code; the app calls declared hooks.
- Tab code imports only `core/tab_api.py` from Kairos.
- Data is per account: `data_dir` is `tab-data/<slug>/` in the current account. Old-format tabs (a `tabs` folder of routes, services and views in the data folder) read fixed paths, so they open only in the first admin's account unless their routes module sets `TAB_PER_ACCOUNT = True` (core/custom_tabs.py).
- Tests: `scripts/test_crm.py`, `scripts/test_tabs.py`.
