// Real native tabs and the production Browse-window preload and renderer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ipcMain, Menu } = require("electron");
const { createBrowse } = require("../electron/browser-browse");
const { installBrowseIpc } = require("../electron/browser-ipc");
const { createBrowseProfiles } = require("../electron/browser-profiles");
const { openBrowseWindow } = require("../electron/browser-window");

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function until(label, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

module.exports = async function checkBrowseWindows({ check, root, host }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kairos-browse-windows-"));
  const opened = [];
  const sent = [];
  const settings = { auth_enabled: false, username: "test" };
  const shell = http.createServer((req, res) => {
    const route = new URL(req.url, "http://localhost").pathname;
    if (route.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(route === "/api/auth/status" ? settings : []));
      return;
    }
    const file = path.resolve(root, "." + route);
    if (!file.startsWith(path.join(root, "static") + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2" };
    res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });
  const requests = [];
  const icon = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=", "base64");
  const serveSite = (req, res) => {
    requests.push([req.headers.host, req.url, req.headers.cookie]);
    if (req.url === "/favicon.ico") { res.writeHead(404).end(); return; }
    if (req.url === "/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(icon); return; }
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><head><title>Test tab</title><link rel="icon" href="/site.png"></head><h1>Test tab</h1><input value="Original">`);
  };
  const site = http.createServer(serveSite);
  const pinnedSite = http.createServer(serveSite);
  const backendOrigin = await listen(shell);
  const base = await listen(site);
  const pinnedBase = await listen(pinnedSite);
  let account = "alpha";
  const profiles = createBrowseProfiles({
    fetchProfile: async () => account,
    open: (profile) => createBrowse({
      host: () => host, backendOrigin, reservedPorts: [shell.address().port],
      partition: `persist:browse-windows-check-${profile}`, folder: path.join(dir, profile),
      send: (channel, payload) => sent.push([channel, payload]),
      downloadsFolder: () => dir, shell: {},
      createWindow(saved) {
        const result = openBrowseWindow(backendOrigin, saved);
        opened.push(result);
        return result;
      },
    }),
  });
  installBrowseIpc({ ipcMain, fromAppWindow: (e) => e.sender === host.webContents,
    getBrowse: profiles.get, resolveBrowse: profiles.resolve });
  const run = (record, code) => record.win.webContents.executeJavaScript(code);
  const forWindow = (record) => {
    const sender = record.win.webContents;
    return profiles.get().forSender({ sender, senderFrame: sender.mainFrame });
  };

  let browse, initial, detached, tabId, wc, scratch;
  try {
    await check("browse windows: legacy session, separate native window, live tab reparenting", async () => {
      browse = await profiles.resolve();
      browse.store.saveSession([{ url: base + "/legacy", title: "Legacy", pinned: true }]);
      assert.equal(browse.list().tabs[0].url, base + "/legacy");
      initial = browse.tabs.list().activeId;
      tabId = browse.tabs.open(base + "/first").id;
      wc = browse.tabs.webContentsOf(tabId);
      await until("first page", () => wc.getURL() === base + "/first" && !wc.isLoading());
      browse.tabs.navigate(tabId, base + "/second");
      await until("second page", () => wc.getURL() === base + "/second" && !wc.isLoading());
      await wc.executeJavaScript('document.querySelector("input").value = "Still here"; document.cookie = "signed_in=example; Path=/"');
      assert.equal((await browse.newWindow(tabId)).ok, true);
      detached = opened.at(-1);
      await until("detached window shows", () => detached.win.isVisible());
      assert.deepEqual(browse.tabs.list().tabs.map(t => t.id), [initial]);
      assert.equal(forWindow(detached).tabs.webContentsOf(tabId), wc);
      assert.equal(await wc.executeJavaScript('document.querySelector("input").value'), "Still here");
      assert.ok(wc.navigationHistory.canGoBack());
      assert.equal(await wc.executeJavaScript("typeof window.jarvis"), "undefined");
      await until("detached chrome", () => run(detached, 'document.querySelector(".browse-address")?.value.includes("127.0.0.1")'));
      assert.deepEqual(await run(detached, "Object.keys(window.jarvis)"), ["browse", "platform", "setTitleBar"]);
      await run(detached, 'import("/static/js/appearance.js").then(({ updateAppearance }) => updateAppearance({ mode: "glass", glassWallpaper: "lagoon" }))');
      const chrome = await run(detached, `(() => {
        const strip = document.querySelector("#window-drag");
        const glass = document.querySelector("#app-glass");
        const body = document.querySelector("#browse-window");
        const address = document.querySelector(".browse-address");
        const control = document.querySelector(".browse-top .browse-icon-btn:not(:disabled)");
        return {
          // 2026-11-24: no title bar. The window is dragged by an empty strip along the top edge, and a control that reaches
          // into it stays clickable (no-drag).
          noTitleBar: !document.querySelector(".titlebar, .titlebar-tab, #browse-wordmark"),
          drag: getComputedStyle(strip).webkitAppRegion,
          stripAtTop: strip.getBoundingClientRect().top === 0 && strip.getBoundingClientRect().height > 20,
          backToKairos: !!document.querySelector(".browse-bottom [aria-label='Back to Kairos']"),
          controlClickable: getComputedStyle(control).webkitAppRegion === "no-drag",
          foreground: +getComputedStyle(body).zIndex > +getComputedStyle(glass).zIndex,
          addressAbovePage: address.getBoundingClientRect().right < document.querySelector(".browse-viewport").getBoundingClientRect().left,
        };
      })()`);
      assert.deepEqual(chrome, { noTitleBar: true, drag: "drag", stripAtTop: true, backToKairos: true, controlClickable: true, foreground: true, addressAbovePage: true });
      assert.deepEqual(await run(detached, `window.jarvis.browse.navigate(${initial}, ${JSON.stringify(base + "/wrong-window")})`),
        { ok: false, reason: "That tab is closed." });
      const original = detached.win.webContents.getURL();
      await run(detached, `location.assign(${JSON.stringify(backendOrigin + "/wrong-shell")}); true`);
      assert.equal(detached.win.webContents.getURL(), original);
    });

    await check("browse windows: new window from the page shortcut, shared cookies and independent close", async () => {
      const before = opened.length;
      wc.sendInputEvent({ type: "keyDown", keyCode: "N", modifiers: ["control"] });
      await until("Ctrl+N created a window", () => opened.length === before + 1 && opened.at(-1).win.isVisible());
      scratch = opened.at(-1);
      await until("new window chrome", () => run(scratch, 'Boolean(document.querySelector(".browse-new-tab"))'));
      const state = await run(scratch, "window.jarvis.browse.list()");
      assert.equal(state.tabs.length, 1);
      assert.equal(state.tabs[0].url, "");
      const id = state.activeId;
      await run(scratch, `window.jarvis.browse.navigate(${id}, ${JSON.stringify(base + "/same-sign-in")})`);
      const newContents = forWindow(scratch).tabs.webContentsOf(id);
      await until("new window site loaded", () => newContents.getURL() === base + "/same-sign-in" && !newContents.isLoading());
      assert.match(await newContents.executeJavaScript("document.cookie"), /signed_in=example/);
      function countTabs() { return forWindow(scratch).tabs.list().tabs.length; }
      const button = await run(scratch, `(() => {
        const { x, y, width, height } = document.querySelector(".browse-new-tab").getBoundingClientRect();
        return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
      })()`);
      const input = scratch.win.webContents;
      input.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...button });
      forWindow(scratch).tabs.touch();
      await run(scratch, "true"); // let the tab state update arrive before releasing the button
      input.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...button });
      await until("a second tab opens with the sidebar button during a tab update", () => countTabs() === 2);
      const address = 'document.querySelector(".browse-address")';
      await until("address gets focus after New Tab", () => run(scratch, `document.activeElement === ${address}`));
      await run(scratch, `${address}.value = ${JSON.stringify(base + "/second-tab")}; ${address}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
      const secondContents = forWindow(scratch).tabs.webContentsOf();
      await until("the second tab displays its own page", () => secondContents.getURL() === base + "/second-tab" && !secondContents.isLoading());
      secondContents.sendInputEvent({ type: "keyDown", keyCode: "T", modifiers: ["control"] });
      await until("Ctrl+T opens a third tab from the page", () => countTabs() === 3);
      await until("the third tab is drawn in the sidebar", () => run(scratch, 'document.querySelectorAll(".browse-tab").length === 3'));
      assert.equal(newContents.getURL(), base + "/same-sign-in");
      assert.equal(forWindow(scratch).tabs.webContentsOf(), null, "a blank tab leaves focus in the chrome");

      assert.ok(forWindow(scratch).store.recentHistory().some((visit) => visit.url === base + "/second"));
      scratch.win.close();
      await until("scratch window closes", () => scratch.win.isDestroyed());
      assert.ok(!detached.win.isDestroyed());
      assert.equal(await wc.executeJavaScript("document.title"), "Test tab");
    });

    await check("browse windows: a tab opens a real native popup over its page", async () => {
      let popup = null, shown = false;
      const original = Menu.buildFromTemplate;
      Menu.buildFromTemplate = (template) => {
        popup = original.call(Menu, template);
        popup.once("menu-will-show", () => { shown = true; });
        return popup;
      };
      try {
        await run(detached, 'document.querySelector(".browse-tab").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); true');
        await until("the native popup is shown", () => shown);
        assert.ok(popup.items.some(item => item.label === "Move Tab to New Window"));
        assert.equal(await run(detached, 'Boolean(document.querySelector(".browse-tab-menu"))'), false);
        assert.equal(wc.getURL(), base + "/second");
      } finally {
        Menu.buildFromTemplate = original;
        popup?.closePopup(detached.win);
      }
    });

    await check("browse windows: permission goes to the owning window only", async () => {
      const started = sent.filter(([channel]) => channel === "browse:permission").length;
      const answer = wc.executeJavaScript("Notification.requestPermission()");
      await until("the permission strip", () => run(detached, 'Boolean(document.querySelector(".browse-prompt"))'));
      assert.equal(sent.filter(([channel]) => channel === "browse:permission").length, started);
      assert.equal(browse.answerPermission(1, "allow", true).ok, false);
      assert.equal((await run(detached, `window.jarvis.browse.moveToNewWindow(${tabId})`)).ok, false);
      await run(detached, '[...document.querySelectorAll(".browse-prompt button")].find(button => button.textContent === "Block").click()');
      assert.equal(await answer, "denied");
    });

    await check("browse windows: the detached shell can move its live tab again through IPC", async () => {
      const source = detached;
      assert.equal((await run(source, `window.jarvis.browse.moveToNewWindow(${tabId})`)).ok, true);
      detached = opened.at(-1);
      await until("destination is visible", () => detached.win.isVisible());
      assert.equal(forWindow(detached).tabs.webContentsOf(tabId), wc);
      source.win.close();
      await until("empty source window closes", () => source.win.isDestroyed());
      assert.equal(wc.isDestroyed(), false);
    });

    await check("browse icons: inactive pinned tabs and never-opened bookmarks fetch and keep their icons", async () => {
      const background = browse.tabs.open(base + "/inactive", { background: true, pinned: true, discarded: true }).id;
      browse.store.pin(pinnedBase + "/bookmark", "Never opened");
      const expected = `data:image/png;base64,${icon.toString("base64")}`;
      await until("the pinned site icon", () => browse.pinnedSites().find((pin) => pin.title === "Never opened")?.favicon === expected);
      await until("the inactive tab icon", () => browse.tabs.list().tabs.find((tab) => tab.id === background)?.favicon === expected);
      assert.equal(browse.tabs.webContentsOf(background), null);
      assert.ok(!requests.some(([, url]) => url === "/inactive" || url === "/bookmark"));
      assert.ok(requests.filter(([host, url]) => pinnedBase.endsWith(host) && url === "/site.png").every(([, , cookie]) => !cookie));
    });

    await check("browse windows: profile switch closes old windows and restores only that profile's saved windows", async () => {
      detached.win.setBounds({ x: 30, y: 30, width: 840, height: 560 });
      browse.tabs.open(base + "/active");
      browse.store.pin(base + "/", "Shared bookmark");
      assert.ok((await run(detached, "window.jarvis.browse.pinned()")).some((pin) => pin.title === "Shared bookmark"));
      const savedWidth = detached.win.getNormalBounds().width;
      account = "beta";
      browse = await profiles.resolve();
      await until("previous account window closes", () => detached.win.isDestroyed());
      await until("previous account tab closes", () => wc.isDestroyed());
      assert.equal(browse.store.pinned().length, 0);
      browse.restoreWindows();
      assert.equal(browse.list().tabs.length, 0);
      const before = opened.length;
      account = "alpha";
      browse = await profiles.resolve();
      browse.restoreWindows();
      assert.equal(opened.length, before + 1, "the manually closed window stays closed");
      const restored = opened.at(-1);
      await until("restored Browse chrome", () => restored.win.isVisible() &&
        run(restored, 'Boolean(document.querySelector(".browse-tab.active"))'));
      assert.equal((await run(restored, "window.jarvis.browse.list()")).tabs[0].url, base + "/second");
      const main = browse.list();
      assert.equal(main.tabs.find((tab) => tab.id === main.activeId).url, base + "/active");
      assert.match(main.tabs.find((tab) => tab.url === base + "/inactive").favicon, /^data:image\/png;base64,/);
      assert.match(browse.pinnedSites().find((pin) => pin.title === "Never opened").favicon, /^data:image\/png;base64,/);
      assert.ok(Math.abs(savedWidth - 840) <= 4, "the first window sizes to the requested width");
      assert.ok(Math.abs(restored.win.getNormalBounds().width - savedWidth) <= 4,
        "the restored window keeps its width within Windows frame and DPI rounding");
    });
  } finally {
    profiles.close();
    shell.close();
    site.close();
    pinnedSite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
