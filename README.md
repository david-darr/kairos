# Kairos

An open-source AI workspace that runs on your own machine. Keep chats, notes, documents and automations in local files you own, and connect the models and services you choose. Requests to cloud models and connected services go to those providers.

This is the real product (v2). [jarvis-starter-kit](https://github.com/david-darr/jarvis-starter-kit) is the earlier clone-and-wizard v1, kept as a separate working reference.

**[Website](https://www.kairos-agents.com/)** · **[Download the latest release](https://github.com/david-darr/kairos/releases/latest)** · **[Watch the film](https://www.kairos-agents.com/#film)**

[![Kairos: not more time, the right time](docs/assets/img/og-kairos.jpg)](https://www.kairos-agents.com/)

![Kairos Home: the new-chat composer, model usage for each signed-in account, the calendar and the Vault](docs/assets/img/s-0home.webp)

*Kairos 2.3 with sample data.*

## What it does

| | |
|---|---|
| ![Choosing a model above the chat box](docs/assets/img/s-model.webp) | ![Kip's conversation page](docs/assets/img/s-kip.webp) |
| **Chat with the models you choose.** Claude Code, Codex, any OpenAI-compatible API, or a local model through Ollama or the built-in engine. Several sign-ins per account, chosen per chat, with usage for each on Home. | **Kip, your companion.** One ongoing conversation that keeps an eye on your mail and calendar (read only), writes a morning note and hands work to your other bots. |
| ![A bot's conversation with its inbox and routines](docs/assets/img/s-scout.webp) | ![The Library's Vault Map](docs/assets/img/s-map.webp) |
| **Bots that do the work.** Each bot has its own role, memory, routines, model and access. Bots form teams, report back, and ask before anything leaves Kairos. | **A Library you own.** Notes are plain Markdown in your vault, shown as a ring Map, beside documents, designs and everything your chats make. |
| ![The Studio editor with a timeline](docs/assets/img/s-editor.webp) | ![A Forge coding session](docs/assets/img/s-forge2.webp) |
| **Studio for video.** A team that researches, scripts and films, then a full editor with a timeline, keyframes and word-by-word captions. You always press Post yourself. | **Forge for code (Preview).** Coding sessions in their own Git worktree, with Review, checkpoints, an editor, a terminal and a Git panel. |
| ![Automations with a schedule and run history](docs/assets/img/s-auto.webp) | ![All tabs, with the apps grid open](docs/assets/img/s-tabs.webp) |
| **Automations.** Your own prompts or built-in jobs on a schedule, delivered where you want them. | **Window tabs and apps.** Browser-style tabs in the top bar, Ctrl+Tab to switch, and apps like School, CRM and Studio you add from the Tool Store. |

**And more**

| Area | What you get |
|---|---|
| **Accounts** | Each account is a private space with its own sign-ins, keys, bots and data. Switch in one click. |
| **Anywhere** | Reach Kairos from any browser at your own Kairos address (password, plus two-step sign-in for admins), over Tailscale, or from the paired iPhone app. |
| **Makes and sharing** | Apps and documents a chat makes open in one pane with versions, comments and remix. Share them by invitation or a view-only link. |
| **Designs** | Posters, slides, PDFs and social posts in 24 looks or your own style, edited by chat. Slides export to PowerPoint, documents to Word. |
| **Voice and calls** | One-tap calls, Open Mic and read-aloud with a free local voice, GPT-Live or ElevenLabs. Bots can reach you in the app, Telegram, Discord, WhatsApp, iMessage, Signal, SMS or a phone call. |
| **Browse** | A built-in browser with tabs, saved passwords, an ad blocker, and microphone, camera and screen sharing for video calls. |
| **Connectors** | Google, Microsoft 365, email and calendar, with several accounts per connector, a mode for each tool, and approvals before anything is sent. |
| **Computer use** | Chats and bots can drive a contained Docker browser that you can watch, stop or take over. Off by default. |
| **Tool Store** | Community tabs, skills, tools and automations, checked before install. Build your own tab by describing it. |
| **Local models** | Cookbook downloads and runs local models with no separate install. |
| **Commands** | Type `/` for commands, `@` to bring a skill, tool or document into a message, and `/demo` for a guided tour. |

Memory is a folder of Markdown notes, not a database, so it stays readable, portable and editable by you or any other tool. Checkbox items in your vault's `Active Priorities.md` sync into Notes both ways.

## Tabs

School and CRM ship as prebuilt tabs. Add or remove them in **Tool Store > Tabs**; an admin can switch them on immediately. Their cards describe what they do and which sources they read.

Use **Build a tab** in the same category to describe a name, icon, behavior and data sources, then choose a model. Kairos starts a chat with a request to follow the bundled `build-custom-tab` skill and build the folder format below. Community tabs are also listed here. **Share to store** previews your tab's files and submits them for review through GitHub sign-in.

Admins can install a `.kairostab` archive or a public GitHub folder link. Kairos checks paths, size, Python imports and the shared skill scanner before installing. Dangerous scans are refused; caution findings need explicit confirmation. Folder user tabs can also be exported from Yours.

User source lives in one `data/tabs/<slug>/` folder, reached by the model's file tools as `custom-tabs/<slug>/`. It contains `tab.json` and `routes.py`, with optional `service.py`, `hooks.py`, `view.js`, `view.css` and helpers. New builds use API version 1 and keep their endpoints under `/api/tab-<slug>/...`. Tab data lives separately in `data/tab-data/<slug>/`, so replacing or removing source keeps the saved data and app updates keep user tabs. Existing tabs in the old split layout continue working. Sidebar order belongs to **Settings > Layout**.

Installed or newly built code awaits an admin's source review in Yours. Approval is tied to the displayed fingerprint and file list; changing any file revokes it. New folder tabs can load after approval without restarting. Changed source that is already loaded needs a restart. Legacy tabs can also require a restart and share a source-tree approval. Approved code runs with Kairos's privileges, so approval is a trust decision.

Tabs use `core.tab_api` as their stable interface to Kairos: confined JSON storage, tab-owned encryption, tool-free completions, read-only mail and selected connection metadata, Library documents, backlog cards, chats and sync. Ciphertexts carry an authenticated `kairos-tab:<slug>:` prefix; a tab cannot decrypt another tab's values or app credential tokens. Core migrates old tab-owned tokens during data adoption. This interface grants no access to Kairos's stored credentials and is not a Python sandbox.

## Install

| Platform | Download |
|---|---|
| Windows 10/11 | `Kairos-Setup-<version>.exe` on the [latest release](https://github.com/david-darr/kairos/releases/latest) |
| macOS (Apple Silicon) | `Kairos-<version>-arm64.dmg` on the [latest release](https://github.com/david-darr/kairos/releases/latest) |

Download it, run it, open Kairos. **No separate Python install is needed.** The app includes its runtime and dependencies. Computer use is optional and requires Docker.

The macOS build is signed and notarized by Apple. The Windows installer is not code-signed yet, so Windows SmartScreen will warn on first run (**More info → Run anyway**). Intel Macs aren't supported yet: the macOS build is Apple Silicon only. Linux has a first beta for ordinary 64-bit PCs (x86-64), beside the 2.4.0 betas under [Releases](https://github.com/david-darr/kairos/releases): `.deb` for Ubuntu, Debian and Mint, `.rpm` for Fedora and openSUSE, and an AppImage for other systems. It has not been tried on every desktop yet, so please report what doesn't work.

First launch offers a model setup guide, then vault and optional connection setup. Claude Code is bundled. The guide can install Codex after you approve the command or download. You can also test an API key or download a local model through Cookbook. Setup can be skipped and reopened later. New chats have no default model; choose one above the chat box.

Your data stays in `%APPDATA%\JARVIS\data` (Windows), the existing JARVIS location. Kairos keeps that path so an upgrade retains your chats, notes, credentials, and encryption key.

On Windows, new versions download in the background and install when you quit. On macOS, download the new version and replace the app.

## Developing

Requirements: **Python 3.12+** and **Node 22.12+** (Node 24 recommended). The development runtime is pinned to a castlabs build of Electron 43.8.3; `npm install` in `electron/` downloads that runtime through the project's postinstall step.

**Backend:**
```
pip install --require-hashes -r requirements.lock
uvicorn app:app --host 127.0.0.1 --port 8420
```
`requirements.lock` pins every package, dependencies included, to an exact version and file hash, and is what the installer's bundled runtime is built from. To change a dependency, edit `requirements.txt` (every line needs an upper bound), regenerate the lock with the command in its header, and commit both.
Then open http://127.0.0.1:8420, or start the desktop shell, which spawns the backend for you:

**Desktop shell:**
```
cd electron
npm install
npm start
```

In dev the shell uses your `.venv`; a packaged build uses its own bundled runtime.

`npm start` runs as the real app: it uses the same data folder (`%APPDATA%\JARVIS` on Windows), instance lock and port 8420 as an installed Kairos, so the two cannot run together and anything you try touches your real data.

**Development copy:** `npm run start:dev` starts "Kairos (dev)" beside the real app, with its own data folder (`%APPDATA%\JARVIS-dev`), port 8430, no auto-update and no global Quick Entry shortcut. The sidebar shows a DEV badge. Fill its data folder first:
```
python scripts/dev_instance.py fresh     # empty
python scripts/dev_instance.py copy      # a copy of your real data
python scripts/dev_instance.py status
```
`copy` switches off everything in the copy that would act by itself or reach back into the real app: scheduled tasks and Ready cards, Discord bots, remote access, Swarm schedules, and chats' links to Claude/Codex threads. It also copies the vault and points the copy at it. Model connections and signed-in accounts are copied as they are and are the real ones. An existing copy is moved aside with `--replace`, never deleted.

**Building the installer:**
```
cd electron
npm run dist
```
`predist` runs `scripts/build_runtime.py` first, which downloads an embeddable Python (checked against a pinned SHA-256), installs `requirements.lock` into it with `--require-hashes`, and verifies the result can import the app's dependency graph. That runtime (~400MB) is what gets bundled. Installed size is roughly 620MB.

> **Windows note:** building the NSIS installer requires **Developer Mode** enabled (Settings → System → For developers), or an elevated terminal. electron-builder's signing toolchain contains macOS symlinks, and Windows blocks symlink creation for non-elevated users without it. This only affects *building* the installer: the app itself and `win-unpacked/` build fine either way.

## Access and security

- By default (`AUTH_ENABLED=false`) the app runs as a single trusted local user with no login: the sane default for a desktop app on your own machine.
- Set `AUTH_ENABLED=true` to turn on real accounts: bcrypt password hashes, session cookies, optional TOTP 2FA, and an admin/non-admin split. **Use this for any setup reachable beyond localhost.**
- **Remote access** (Settings → Remote Access) has two ways in, and both refuse to start unless a login exists:
  - **Your Kairos address** reaches Kairos from any browser through a Cloudflare tunnel. It needs your password, and every admin account must have two-step sign-in on before the address can be turned on. Pages that change the computer (installing tabs, the Forge folder and terminal settings) stay desktop-only, and Forge asks you to confirm your password and code again before it opens.
  - **Tailscale** binds only to your Tailscale interface address (never `0.0.0.0`) and serves a real Tailscale-issued TLS certificate. `scripts/run_remote.py` is the equivalent CLI path for development.
- TLS certificates are stored in your data directory, outside the app folder and packaged builds.
- Kairos's stored credentials (email passwords, API keys, bot tokens) are encrypted at rest with a key generated per install. The `data/` folder is git-ignored and excluded from packaged builds. Claude and Codex keep their sign-ins in their own vendor-managed locations.
- The packaged desktop app also uses a private per-launch access cookie when accounts are off. Use the tray's **Open in browser** to grant your browser access. A backend started without that desktop secret trusts local requests.
- Forge's terminal is admin-only and belongs to the person, not the agents. Settings > Forge can allow it over Remote Access. It runs a real shell with your machine's permissions; its filtered environment does not pass down Kairos tokens or API keys.
- Computer use requires Docker and never falls back to your desktop. Its browser cannot reach local or private network addresses. Passwords, payment details and codes require takeover. Inspected buy, send and post controls stop for the person even in Auto. An agent's optional kept browser profile can contain signed-in sessions; **Forget logins** removes it.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AUTH_ENABLED` | `false` | Turn on real accounts + login |
| `APP_PORT` | `8420` | Fallback address for helper processes (Codex's write tools) before the backend has seen a local request. The server's own port comes from its launch command (`--port`). |
| `JARVIS_DATA_DIR` | in-repo `data/` | Where all runtime state is stored. The desktop app sets this to the per-user app-data location automatically. |
| `JARVIS_BACKEND_URL` | unset | Point the Electron shell at an already-running backend instead of spawning one |

## Layout

```
app.py         FastAPI entry point: wiring only
core/          Brain, auth, sessions, scheduler, channels, event bus
routes/        HTTP API, one module per domain
services/      Domain logic: routes and agent tools are both thin adapters over this
static/        Frontend (no build step: plain ES modules + CSS)
mcp_servers/   Capability servers exposed to the agent
scripts/       Standalone CLI utilities
specs/         Living architecture docs
```

## Status

2.3.0 brings accounts, Kip, a new look with window tabs, the built-in browser, calls and voice, Studio film and the editor, sharing, the Kairos address and the iPhone app. It builds on 2.2.0's Bots and 2.0.0's Forge, Store, model setup, computer use and artifact review. Forge and Bots remain Preview while development continues. The full list is in the [release notes](https://github.com/david-darr/kairos/releases).

macOS builds are produced on GitHub's macOS runners (`.github/workflows/build-macos.yml`), since a DMG can't be built from Windows.

Not yet done: the Windows installer is not code-signed, so SmartScreen warns on first run. Intel Macs aren't built yet: the macOS runtime is fetched for the runner's own architecture, so shipping x86_64 needs a build matrix. The Linux packages are a first beta for x86-64 (`electron/linux-host.js`, `scripts/linux-ci/build.sh`); ARM isn't built yet.

## License

MIT: see [LICENSE](LICENSE).
