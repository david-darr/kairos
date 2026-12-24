# electron/

The desktop shell. It starts the backend, owns the windows and tray, and gives
the page a narrow bridge.

## Where things are

- `main.js`: windows, tray, the backend process, updates, and one
  single-instance lock per instance.
- `instance.js`: named instances (`--instance=<name>`), each with its own data
  folder, lock and port.
- `preload.js`: the only bridge the page gets (`window.jarvis`); the page never
  has Node.
- `browser.js`: the native side browser; `safeUrl` is the one gate for every
  address it loads.
- `lastAddress.js`: the main window's last page address, loaded at the next launch (real-app check: `scripts/routes-electron-checks.cjs`).
- The floating call (2.4.0 step D): `call-float.js` (a small always-on-top window shown while a call in a chat is on and
  the person is out of the Kairos window; it holds no call, the app's window publishes the state and carries out its
  asks), `call-float-preload.js`, `call-float-placement.js` (pure; `scripts/test_call_float_placement.cjs`). Its page is
  `static/call-float.html`. Real-app check: `scripts/call-float-electron-checks.cjs`. During a call the window is never hidden natively once shown (after a native
  hide and show Windows stops delivering a mouse press to its page): out of sight it is see-through and click-through, and it
  is destroyed when the call ends. Main itself reads the cursor to decide when the window takes the pointer (`call-float:pieces`),
  never Electron's forwarded movement. `scripts/test_call_float_window.cjs`.
- `call-setup.js`: what the call setup card asks of the shell (`window.jarvis.callSetup`): the system's microphone
  privacy page and the updater, both fixed actions (`scripts/test_chat_call_setup.cjs`).
- `chat-windows.js`, `forgePreview.js`, `designRender.js`, `launch-flags.js`,
  `desktop-log.js`, and the `screen-grab-*` files (Quick Entry and capture).
- Packaging: `afterPack.js`, `installer.nsh`, `package.json`, `entitlements.mac.plist`
  (the Mac's hardened-runtime exceptions; keep it short).
- `mac-host.js`: what differs on a Mac host: the backend's PATH and bytecode folder, the
  menu bar, and the question before Quit (`scripts/test_mac_host.cjs`).
- Remote accounts (another computer's Kairos in the account switcher): `remote-accounts.js` (store, keychain-kept
  token, the per-window header rule, sign-in; `scripts/test_remote_accounts.cjs`), `remote-windows.js` (one sandboxed
  window and partition per account, swapped in place), `preload-remote.js` (its small bridge) and `shell-accounts.html`
  (first launch, sign-in, Can't reach, signed out). End to end: `scripts/remote-accounts-checks.cjs`.
- `makesFrameGuard.js` and `makes-guest-preload.js`: an app a chat made runs in a
  `<webview>` guest of its own session, which reaches nothing and has no WebRTC
  and no DNS prefetch.

## Rules

- Tests start their own named instance with a temp profile and their own
  ports. Never drive the installed app or a person's own instance.
- Electron test runs take a test slot (`data/electron.lock`,
  `data/electron.lock.2`); serial-only suites take every slot. See
  `scripts/AGENTS.md`.

## Bots redesign, Phases 1 to 3

- `bot-approvals.js`.
