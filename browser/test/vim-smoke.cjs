const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const pixel = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
  const executable =
    process.platform === "darwin"
      ? path.join(pixel, "electron/dist/Electron.app/Contents/MacOS/pixel")
      : path.join(pixel, "electron/dist/pixel");
  const env = { ...process.env, NODE_ENV: "production" };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(executable, [__filename], { env, stdio: "inherit", timeout: 60000 });
  if (result.error) console.error(result.error);
  process.exit(result.status ?? 1);
}

const { app, BrowserWindow, session } = require("electron");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-browser-vim-smoke-"));
app.setPath("userData", profile);
app.on("window-all-closed", () => {});

const { registerScheme, servePages } = require("../dist/pages/scheme.js");
registerScheme();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, message, attempts = 120) {
  for (let i = 0; i < attempts; i++) {
    if (await check()) return;
    await sleep(35);
  }
  throw new Error(`Timed out: ${message}`);
}

const press = (key, overrides = {}) => ({
  key,
  kind: "press",
  text: "text" in overrides ? overrides.text : key.length === 1 ? key : undefined,
  mods: {
    super: false,
    ctrl: false,
    alt: false,
    shift: false,
    ...overrides.mods,
  },
});

async function run() {
  await app.whenReady();
  app.dock?.hide();

  const pixelDir = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
  const { PageInput } = require(path.join(pixelDir, "dist/web/input.js"));
  const { TabManager } = require("../dist/session/tabs.js");
  const { normalizeUrl, searchUrlFor } = require("../dist/url.js");
  const { VimController, hintStrings } = require("../dist/vim/controller.js");
  const { VimPage, ensureVimPreload } = require("../dist/vim/page.js");

  servePages(() => ({ cwd: profile, theme: null }));
  ensureVimPreload(session.defaultSession);

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/autofocus") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html>
        <input id="auto" autofocus>
        <div style="height:4000px">Tall autofocus page</div>
        <script>
          window.__lastShift = null;
          document.getElementById("auto").addEventListener("keydown", (e) => {
            window.__lastShift = { key: e.key, shiftKey: e.shiftKey };
          });
        </script>`);
      return;
    }
    if (pathname === "/nested") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html>
        <style>html, body { margin: 0; height: 100%; overflow: hidden; }</style>
        <div id="scroller" style="height: 300px; width: 600px; overflow-y: auto;">
          <div style="height: 3000px;">Nested scrollable content</div>
        </div>`);
      return;
    }
    if (pathname === "/many-links") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const links = Array.from(
        { length: 18 },
        (_, i) => `<a id="link-${i}" href="/picked-${i}" style="display:inline-block;margin:6px;padding:4px;">Link ${i}</a>`,
      ).join("");
      res.end(`<!doctype html><div>${links}</div>`);
      return;
    }
    if (pathname === "/strict-csp") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'none'");
      res.end(`<!doctype html><a href="/linked">Strict CSP link</a>${"<p>Strict line</p>".repeat(120)}`);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html>
      <title>Page ${pathname}</title>
      <a id="nav-link" href="/linked">Navigate link</a>
      <a id="bg-link" href="/bg-target">Background link</a>
      <input id="entry1" placeholder="First">
      <div id="shadow-host"></div>
      <div style="height:5000px">Tall body ${pathname}</div>
      <script>
        const host = document.getElementById("shadow-host");
        const sr = host.attachShadow({ mode: "open" });
        sr.innerHTML = '<button id="shadow-btn">Shadow Action</button><input id="shadow-input">';
        window.__shadowClicked = 0;
        sr.getElementById("shadow-btn").addEventListener("click", () => { window.__shadowClicked++; });
      </script>`);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const windows = new Map();
  const inputs = new Map();
  const vimPages = new Map();
  let vimEnabled = true;
  let reviewing = false;
  let helpOpen = false;
  let clipboardText = "";
  const toasts = [];

  let vim;
  let manager;
  let rendering = false;

  const syncWindows = () => {
    if (rendering) return;
    rendering = true;
    queueMicrotask(() => {
      rendering = false;
      for (const [id, win] of windows) {
        if (!manager.has(id)) {
          vimPages.get(id)?.dispose();
          vimPages.delete(id);
          inputs.delete(id);
          if (!win.isDestroyed()) win.destroy();
          windows.delete(id);
        }
      }
      for (const tab of manager.all()) {
        if (windows.has(tab.id)) continue;
        const win = new BrowserWindow({
          show: false,
          width: 1000,
          height: 700,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
          },
        });
        windows.set(tab.id, win);
        win.webContents.debugger.attach("1.3");
        const focusWin = () => {
          win.focus();
          win.webContents.focus();
          return win.webContents.debugger
            .sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true })
            .catch(() => {});
        };
        if (manager.active?.id === tab.id) void focusWin();
        const input = new PageInput({
          contents: () => win.webContents,
          scale: () => 1,
          focus: focusWin,
          cdp: (method, params) => win.webContents.debugger.sendCommand(method, params),
        });
        inputs.set(tab.id, input);
        const handle = {
          webContents: win.webContents,
          state: tab.state,
          pageFocused: true,
          focus: () => void focusWin(),
          blur: () => {},
          loadURL: (u) => void win.loadURL(u),
          back: () => win.webContents.navigationHistory.canGoBack() && win.webContents.navigationHistory.goBack(),
          forward: () => win.webContents.navigationHistory.canGoForward() && win.webContents.navigationHistory.goForward(),
          reload: () => win.webContents.reload(),
        };
        const syncTabUrl = () => {
          if (win.isDestroyed()) return;
          const currentUrl = win.webContents.getURL();
          if (currentUrl) manager.stateChanged(tab.id, { ...tab.state, url: currentUrl, loading: win.webContents.isLoading() });
        };
        win.webContents.on("did-navigate", syncTabUrl);
        win.webContents.on("did-navigate-in-page", syncTabUrl);
        win.webContents.on("did-stop-loading", syncTabUrl);
        tab.mountRef(handle);
        void win.loadURL(tab.url);
      }
    });
  };

  manager = new TabManager(
    {
      onActivated() {
        vim?.reset();
      },
      onActiveState(_state, urlChanged) {
        if (urlChanged) vim?.reset();
      },
      onTabMounted(tab, handle) {
        vimPages.get(tab.id)?.dispose();
        vimPages.delete(tab.id);
        if (!handle) return;
        vimPages.set(
          tab.id,
          new VimPage(handle.webContents, {
            openBackgroundTab: (u) => {
              if (!reviewing) manager.create(u, false);
            },
            copy: (text) => {
              clipboardText = text;
            },
            toast: (text) => toasts.push(text),
          }),
        );
      },
      onPageMenu() {},
      onTabsChanged() {
        for (const [id, page] of [...vimPages]) {
          if (manager.has(id)) continue;
          page.dispose();
          vimPages.delete(id);
        }
        syncWindows();
      },
      onTabOpened() {},
      tabSwitchAllowed: () => !reviewing,
      requestRender: syncWindows,
    },
    `${baseUrl}/home`,
  );

  const search = searchUrlFor("https://duckduckgo.com/?q=%s");
  vim = new VimController({
    get enabled() {
      return vimEnabled;
    },
    get tabSwitchAllowed() {
      return !reviewing;
    },
    hasActiveFind: false,
    get activeUrl() {
      const tab = manager.active;
      return tab ? tab.state.url || tab.url : null;
    },
    get page() {
      const tab = manager.active;
      return tab ? vimPages.get(tab.id) ?? null : null;
    },
    runCommand: (id) => {
      switch (id) {
        case "tab.new":
          if (!reviewing) manager.create(`${baseUrl}/new-modal-tab`, true);
          return;
        case "tab.close":
          if (manager.active && !reviewing) manager.close(manager.active.id);
          return;
        case "page.back":
          manager.activeHandle?.back();
          return;
        case "page.forward":
          manager.activeHandle?.forward();
          return;
        case "page.reload":
          manager.activeHandle?.reload();
          return;
      }
    },
    activateAdjacentTab: (step) => manager.activateAdjacent(step),
    activateEdgeTab: (edge) => manager.activateEdge(edge),
    activatePreviousTab: () => manager.activatePrevious(),
    duplicateTab: () => manager.duplicateActive(),
    openTab: (u, activate) => manager.create(u, activate),
    navigate: (u) => manager.activeHandle?.loadURL(u),
    repeatFind() {},
    clearFind() {},
    copyText: (text) => {
      clipboardText = text;
    },
    readClipboard: () => Promise.resolve(clipboardText),
    resolveClipboardUrl: (text) => normalizeUrl(text, profile, search),
    toggleHelp: () => {
      helpOpen = !helpOpen;
    },
    toast: (text) => toasts.push(text),
  });

  const activeContents = () => windows.get(manager.active.id)?.webContents;
  const evalInActive = (js) => activeContents().executeJavaScript(js);
  const waitLoaded = async (tab = manager.active, prefix = "") => {
    await until(() => windows.has(tab.id), "window created");
    const wc = windows.get(tab.id).webContents;
    await until(
      () => !wc.isLoading() && wc.getURL() !== "" && (!prefix || wc.getURL().startsWith(prefix)),
      `tab ${tab.id} load ${prefix}`,
    );
  };

  const sendKey = (event) => {
    if (vim.handleKey(event)) return true;
    const input = inputs.get(manager.active.id);
    input.key(event);
    input.key({ ...event, kind: "release" });
    return false;
  };

  const first = manager.create(`${baseUrl}/main`);
  await waitLoaded(first, `${baseUrl}/main`);

  sendKey(press("?", { text: "?", mods: { shift: false } }));
  assert.equal(helpOpen, true);
  sendKey(press("/", { text: undefined, mods: { shift: true } }));
  assert.equal(helpOpen, false);

  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) === 60, "j scrolls 60px");
  sendKey(press("k"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "k scrolls back to 0");
  sendKey(press("d"));
  await until(async () => (await evalInActive("window.scrollY")) >= 300, "d half-page down");
  sendKey(press("u"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "u half-page up");
  sendKey(press("G", { text: "G", mods: { shift: false } }));
  await until(async () => (await evalInActive("window.scrollY")) > 3500, "G scrolls to bottom");
  sendKey(press("g"));
  sendKey(press("g"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "gg scrolls to top");

  sendKey(press("g"));
  sendKey(press("i"));
  await until(async () => (await evalInActive("document.activeElement?.id")) === "entry1", "gi focuses #entry1");
  for (const ch of "jkfx") sendKey(press(ch));
  await until(async () => (await evalInActive('document.getElementById("entry1").value')) === "jkfx", "typed jkfx into #entry1");
  assert.equal(await evalInActive("window.scrollY"), 0);
  assert.equal(manager.count, 1);

  sendKey(press("escape", { text: undefined }));
  await until(async () => (await evalInActive("document.activeElement?.tagName")) === "BODY", "Esc blurs #entry1");

  sendKey(press("2"));
  sendKey(press("g"));
  sendKey(press("i"));
  await until(
    async () =>
      (await evalInActive('document.getElementById("shadow-host").shadowRoot.activeElement?.id')) === "shadow-input",
    "2gi focuses shadow input",
  );
  for (const ch of "vim") sendKey(press(ch));
  await until(
    async () => (await evalInActive('document.getElementById("shadow-host").shadowRoot.getElementById("shadow-input").value')) === "vim",
    "typed into shadow input",
  );
  sendKey(press("escape", { text: undefined }));
  await until(
    async () => (await evalInActive('document.getElementById("shadow-host").shadowRoot.activeElement')) === null,
    "Esc blurs shadow input",
  );

  sendKey(press("y"));
  sendKey(press("f"));
  sendKey(press("a"));
  await until(() => clipboardText === `${baseUrl}/bg-target`, "yf copies second link URL");

  sendKey(press("y"));
  sendKey(press("y"));
  assert.equal(clipboardText, `${baseUrl}/main`);

  sendKey(press("F", { text: "F", mods: { shift: false } }));
  sendKey(press("a"));
  await until(() => manager.count === 2, "F opens background tab");
  assert.equal(manager.active.id, first.id);
  const bgTab = manager.all()[1];
  await waitLoaded(bgTab, `${baseUrl}/bg-target`);

  sendKey(press("f"));
  sendKey(press("f"));
  await until(async () => (await evalInActive("window.__shadowClicked")) === 1, "f clicks button in ShadowRoot");

  sendKey(press("f"));
  sendKey(press("s"));
  await waitLoaded(first, `${baseUrl}/linked`);

  sendKey(press("H", { text: "H", mods: { shift: false } }));
  await waitLoaded(first, `${baseUrl}/main`);

  const manyTab = manager.create(`${baseUrl}/many-links`, true);
  await waitLoaded(manyTab, `${baseUrl}/many-links`);
  const labels18 = hintStrings(18);
  const twoCharIdx = labels18.findIndex((l) => l.length === 2);
  const targetLabel = labels18[twoCharIdx];
  sendKey(press("f"));
  sendKey(press(targetLabel[0]));
  sendKey(press("backspace", { text: undefined }));
  sendKey(press(targetLabel[0]));
  sendKey(press(targetLabel[1]));
  await waitLoaded(manyTab, `${baseUrl}/picked-${twoCharIdx}`);

  const nestedTab = manager.create(`${baseUrl}/nested`, true);
  await waitLoaded(nestedTab, `${baseUrl}/nested`);
  sendKey(press("j"));
  await until(
    async () => (await evalInActive('document.getElementById("scroller").scrollTop')) === 60,
    "j scrolls nested container",
  );
  sendKey(press("G", { text: "G", mods: { shift: false } }));
  await until(
    async () => (await evalInActive('document.getElementById("scroller").scrollTop')) > 2000,
    "G scrolls nested container to bottom",
  );
  sendKey(press("g"));
  sendKey(press("g"));
  await until(
    async () => (await evalInActive('document.getElementById("scroller").scrollTop')) === 0,
    "gg scrolls nested container to top",
  );

  const autoTab = manager.create(`${baseUrl}/autofocus`, true);
  await waitLoaded(autoTab, `${baseUrl}/autofocus`);
  await until(() => vimPages.get(autoTab.id)?.editable === true, "autofocus detected immediately");
  for (const ch of "jkfx") sendKey(press(ch));
  sendKey(press("K", { text: "K", mods: { shift: false } }));
  await until(
    async () => (await evalInActive('document.getElementById("auto").value')) === "jkfxK",
    "autofocus input receives jkfxK without triggering Vim",
  );
  const lastShift = await evalInActive("window.__lastShift");
  assert.equal(lastShift.shiftKey, true);
  assert.equal(await evalInActive("window.scrollY"), 0);
  sendKey(press("escape", { text: undefined }));
  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) === 60, "j scrolls after Esc blurs autofocus input");

  sendKey(press("g"));
  sendKey(press("0"));
  assert.equal(manager.active.id, first.id);

  sendKey(press("g"));
  sendKey(press("4", { text: undefined, mods: { shift: true } }));
  assert.equal(manager.active.id, autoTab.id);

  sendKey(press("6", { text: undefined, mods: { shift: true } }));
  assert.equal(manager.active.id, first.id);

  sendKey(press("K", { text: "K", mods: { shift: false } }));
  assert.equal(manager.active.id, bgTab.id);
  sendKey(press("J", { text: "J", mods: { shift: false } }));
  assert.equal(manager.active.id, first.id);

  sendKey(press("y"));
  sendKey(press("t"));
  const dupTab = manager.active;
  assert.notEqual(dupTab.id, first.id);
  await waitLoaded(dupTab, `${baseUrl}/main`);
  sendKey(press("x"));
  assert.equal(manager.has(dupTab.id), false);
  manager.activate(first.id);

  const countBefore = manager.count;
  reviewing = true;
  sendKey(press("K", { text: "K", mods: { shift: false } }));
  sendKey(press("x"));
  assert.equal(manager.active.id, first.id);
  assert.equal(manager.count, countBefore);
  reviewing = false;

  vimEnabled = false;
  vim.reset();
  const scrollBefore = await evalInActive("window.scrollY");
  assert.equal(vim.handleKey(press("j")), false);
  assert.equal(await evalInActive("window.scrollY"), scrollBefore);
  vimEnabled = true;
  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) > scrollBefore, "j scrolls after live re-enable");

  manager.activate(autoTab.id);
  sendKey(press("x"));
  assert.equal(manager.has(autoTab.id), false);

  const mdFile = path.join(profile, "preview.md");
  const filler = Array.from({ length: 120 }, (_, i) => `Paragraph line ${i}\n`).join("\n");
  fs.writeFileSync(mdFile, `# Markdown Preview\n\n[Open Target](${baseUrl}/from-md)\n\n${filler}`);
  const mdUrl = normalizeUrl(mdFile, profile, search);
  assert.equal(mdUrl.startsWith("terminal-browser-file://"), true);

  const mdTab = manager.create(mdUrl, true);
  await waitLoaded(mdTab, "terminal-browser-file://");
  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) > 0, "j scrolls local .md preview");
  sendKey(press("g"));
  sendKey(press("g"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "gg returns .md preview to top");
  sendKey(press("f"));
  sendKey(press("s"));
  await waitLoaded(mdTab, `${baseUrl}/from-md`);

  const htmlFile = path.join(profile, "local.html");
  fs.writeFileSync(
    htmlFile,
    `<!doctype html><a href="${baseUrl}/from-file">File Link</a><div style="height:4000px">File body</div>`,
  );
  const fileTab = manager.create(pathToFileURL(htmlFile).toString(), true);
  await waitLoaded(fileTab, "file://");
  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) === 60, "j scrolls file:// page");
  sendKey(press("k"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "k returns file:// page to top");
  sendKey(press("f"));
  sendKey(press("s"));
  await waitLoaded(fileTab, `${baseUrl}/from-file`);

  const strictTab = manager.create(`${baseUrl}/strict-csp`, true);
  await waitLoaded(strictTab, `${baseUrl}/strict-csp`);
  sendKey(press("j"));
  await until(async () => (await evalInActive("window.scrollY")) === 60, "j scrolls strict-CSP page");
  sendKey(press("k"));
  await until(async () => (await evalInActive("window.scrollY")) === 0, "k returns strict-CSP page to top");
  sendKey(press("f"));
  sendKey(press("s"));
  await waitLoaded(strictTab, `${baseUrl}/linked`);

  manager.stopAll();
  for (const [, page] of vimPages) page.dispose();
  vimPages.clear();
  for (const [, win] of windows) {
    if (!win.isDestroyed()) win.destroy();
  }
  windows.clear();
  await new Promise((resolve) => server.close(resolve));
  console.log(
    "Vim smoke passed: tall & nested scroll, autofocus + legacy uppercase shift, gi + shadow DOM input, f/F/yf/yy hints & clipboard, 2-char prefix-free hints + Backspace, tabs (J/K/g0/g$/^/yt/x), review guard, live toggle, MARKDOWN_CSP .md preview, file://, and strict-CSP",
  );
}

run().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
process.on("exit", () => fs.rmSync(profile, { recursive: true, force: true }));
