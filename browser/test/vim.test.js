const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { ConfigStore } = require("shared");
const {
  VIM_SHORTCUT_GROUPS,
  VimController,
  hintStrings,
  parentUrl,
  rootUrl,
  vimKey,
} = require("../dist/vim/controller.js");

const keyEvent = (key, overrides = {}) => ({
  key,
  kind: overrides.kind ?? "press",
  text: overrides.text,
  mods: {
    super: false,
    ctrl: false,
    alt: false,
    shift: false,
    ...overrides.mods,
  },
});

const kittyShift = (lower, upper = lower.toUpperCase()) =>
  keyEvent(lower, { text: upper, mods: { shift: true } });

const kittyFlag1Shift = (lower) => keyEvent(lower, { mods: { shift: true } });

const legacyUpper = (ch) => keyEvent(ch, { text: ch, mods: { shift: false } });

function createRig() {
  const calls = [];
  const state = {
    enabled: true,
    tabSwitchAllowed: true,
    hasActiveFind: false,
    tabs: [
      { id: 1, url: "https://example.com/docs/guide/intro?tab=1#top" },
      { id: 2, url: "https://example.com/second" },
      { id: 3, url: "https://example.com/third" },
    ],
    activeId: 1,
    lastActiveId: 0,
    clipboard: "example.org/hello",
    asyncClipboard: null,
    editable: false,
    hints: false,
  };

  const page = {
    get editable() {
      return state.editable;
    },
    get hints() {
      return state.hints;
    },
    scroll(command, count = 1) {
      calls.push(["scroll", command, count]);
    },
    startHints(mode) {
      state.hints = true;
      calls.push(["startHints", mode]);
    },
    hintKey(key) {
      calls.push(["hintKey", key]);
    },
    cancelHints() {
      if (!state.hints) return;
      state.hints = false;
      calls.push(["cancelHints"]);
    },
    blurActive() {
      state.editable = false;
      calls.push(["blurActive"]);
    },
    focusInput(count) {
      state.editable = true;
      calls.push(["focusInput", count]);
    },
  };

  let controller;
  const activate = (id) => {
    if (!state.tabSwitchAllowed || !state.tabs.some((t) => t.id === id)) return false;
    if (id !== state.activeId) state.lastActiveId = state.activeId;
    state.activeId = id;
    controller.reset();
    calls.push(["activateTab", id]);
    return true;
  };

  const host = {
    get enabled() {
      return state.enabled;
    },
    get tabSwitchAllowed() {
      return state.tabSwitchAllowed;
    },
    get hasActiveFind() {
      return state.hasActiveFind;
    },
    get activeUrl() {
      return state.tabs.find((t) => t.id === state.activeId)?.url ?? null;
    },
    get page() {
      return page;
    },
    runCommand(id) {
      if ((id === "tab.new" || id === "tab.close") && !state.tabSwitchAllowed) return;
      if (id === "tab.close") {
        const idx = state.tabs.findIndex((t) => t.id === state.activeId);
        if (idx < 0) return;
        const [removed] = state.tabs.splice(idx, 1);
        if (state.lastActiveId === removed.id) state.lastActiveId = 0;
        calls.push(["runCommand", id, removed.id]);
        const fallback = state.tabs[Math.min(idx, state.tabs.length - 1)];
        if (fallback) activate(fallback.id);
        return;
      }
      calls.push(["runCommand", id]);
    },
    activateAdjacentTab(step) {
      if (!state.tabSwitchAllowed || state.tabs.length < 2) return;
      const at = state.tabs.findIndex((t) => t.id === state.activeId);
      const next = (((at + step) % state.tabs.length) + state.tabs.length) % state.tabs.length;
      activate(state.tabs[next].id);
    },
    activateEdgeTab(edge) {
      const tab = edge === "first" ? state.tabs[0] : state.tabs[state.tabs.length - 1];
      if (tab) activate(tab.id);
    },
    activatePreviousTab() {
      if (state.lastActiveId && state.lastActiveId !== state.activeId) {
        activate(state.lastActiveId);
      }
    },
    duplicateTab() {
      if (!state.tabSwitchAllowed || !host.activeUrl) return;
      const id = Math.max(0, ...state.tabs.map((t) => t.id)) + 1;
      state.tabs.push({ id, url: host.activeUrl });
      calls.push(["duplicateTab", host.activeUrl]);
      activate(id);
    },
    openTab(url, shouldActivate) {
      const id = Math.max(0, ...state.tabs.map((t) => t.id)) + 1;
      state.tabs.push({ id, url });
      calls.push(["openTab", url, shouldActivate]);
      if (shouldActivate) activate(id);
    },
    navigate(url) {
      const active = state.tabs.find((t) => t.id === state.activeId);
      if (active) active.url = url;
      controller.reset();
      calls.push(["navigate", url]);
    },
    repeatFind(forward) {
      calls.push(["repeatFind", forward]);
    },
    clearFind() {
      state.hasActiveFind = false;
      calls.push(["clearFind"]);
    },
    copyText(text, toastMessage) {
      state.clipboard = text;
      calls.push(["copyText", text, toastMessage]);
    },
    readClipboard() {
      return state.asyncClipboard ?? state.clipboard;
    },
    resolveClipboardUrl(text) {
      return text.startsWith("http") ? text : `https://${text}`;
    },
    toggleHelp() {
      calls.push(["toggleHelp"]);
    },
    toast(text) {
      calls.push(["toast", text]);
    },
  };

  controller = new VimController(host);
  return { controller, state, calls };
}

test("keyboard.vim defaults off, persists on, and rejects invalid values", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-vim-cfg-"));
  const store = new ConfigStore({
    settings: path.join(dir, "settings.json"),
    shortcuts: path.join(dir, "shortcuts.json"),
  });
  assert.equal(store.load().settings["keyboard.vim"], "off");
  store.setSetting("keyboard.vim", "on");
  assert.equal(store.load().settings["keyboard.vim"], "on");
  fs.writeFileSync(store.files.settings, JSON.stringify({ "keyboard.vim": "maybe" }));
  const broken = store.load();
  assert.equal(broken.settings["keyboard.vim"], "off");
  assert.equal(broken.errors.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("vimKey normalizes Kitty shifted, Kitty flag-1, and legacy PTY uppercase/symbol events", () => {
  assert.equal(vimKey(keyEvent("k")), "k");
  assert.equal(vimKey(kittyShift("k", "K")), "K");
  assert.equal(vimKey(kittyFlag1Shift("k")), "K");
  assert.equal(vimKey(legacyUpper("K")), "K");

  assert.equal(vimKey(kittyShift("4", "$")), "$");
  assert.equal(vimKey(kittyFlag1Shift("4")), "$");
  assert.equal(vimKey(legacyUpper("$")), "$");

  assert.equal(vimKey(kittyShift("6", "^")), "^");
  assert.equal(vimKey(kittyFlag1Shift("6")), "^");
  assert.equal(vimKey(legacyUpper("^")), "^");

  assert.equal(vimKey(kittyShift("/", "?")), "?");
  assert.equal(vimKey(kittyFlag1Shift("/")), "?");
  assert.equal(vimKey(legacyUpper("?")), "?");

  assert.equal(vimKey(keyEvent("k", { mods: { ctrl: true } })), null);
  assert.equal(vimKey(keyEvent("t", { mods: { super: true } })), null);
  assert.equal(vimKey(keyEvent("f", { mods: { alt: true } })), null);
  assert.equal(vimKey(keyEvent("j", { kind: "release" })), null);
});

test("hintStrings produces strictly prefix-free labels across sizes", () => {
  for (const count of [1, 5, 14, 15, 28, 75, 220]) {
    const labels = hintStrings(count);
    assert.equal(labels.length, count);
    assert.equal(new Set(labels).size, count);
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < labels.length; j++) {
        if (i === j) continue;
        assert.equal(
          labels[j].startsWith(labels[i]),
          false,
          `label "${labels[i]}" should not be a prefix of "${labels[j]}" (count=${count})`,
        );
      }
    }
  }
});

test("parentUrl and rootUrl navigate path hierarchies cleanly", () => {
  assert.equal(
    parentUrl("https://example.com/docs/guide/intro?tab=1#top", 1),
    "https://example.com/docs/guide/",
  );
  assert.equal(
    parentUrl("https://example.com/docs/guide/intro", 2),
    "https://example.com/docs/",
  );
  assert.equal(parentUrl("https://example.com/?q=test", 1), "https://example.com/");
  assert.equal(parentUrl("https://example.com/", 1), null);
  assert.equal(parentUrl("terminal-browser://start", 1), null);
  assert.equal(rootUrl("https://example.com/docs/guide/intro?tab=1"), "https://example.com/");
  assert.equal(rootUrl("https://example.com/"), null);
});

test("scroll, count prefixes, g/y prefixes, and URL hierarchy commands work in Kitty and legacy PTY", () => {
  const { controller, calls } = createRig();

  assert.equal(controller.handleKey(keyEvent("j")), true);
  assert.equal(controller.handleKey(keyEvent("3")), true);
  assert.equal(controller.handleKey(keyEvent("k")), true);
  assert.equal(controller.handleKey(keyEvent("2")), true);
  assert.equal(controller.handleKey(keyEvent("d")), true);
  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(legacyUpper("G")), true);
  assert.equal(controller.handleKey(kittyFlag1Shift("g")), true);

  assert.equal(controller.handleKey(keyEvent("2")), true);
  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(keyEvent("u")), true);

  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(legacyUpper("U")), true);

  assert.equal(controller.handleKey(keyEvent("y")), true);
  assert.equal(controller.handleKey(keyEvent("y")), true);

  assert.deepEqual(calls, [
    ["scroll", "down", 1],
    ["scroll", "up", 3],
    ["scroll", "halfPageDown", 2],
    ["scroll", "top", 1],
    ["scroll", "bottom", 1],
    ["scroll", "bottom", 1],
    ["navigate", "https://example.com/docs/"],
    ["navigate", "https://example.com/"],
    ["copyText", "https://example.com/", "Copied URL"],
  ]);
});

test("insert mode, editable focus, gi, and hints mode transition cleanly", () => {
  const { controller, state, calls } = createRig();

  assert.equal(controller.handleKey(keyEvent("2")), true);
  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(keyEvent("i")), true);
  assert.equal(state.editable, true);
  assert.equal(controller.mode, "insert");

  assert.equal(controller.handleKey(keyEvent("j")), false);
  assert.equal(controller.handleKey(keyEvent("x")), false);
  assert.equal(controller.handleKey(legacyUpper("K")), false);

  assert.equal(controller.handleKey(keyEvent("escape")), true);
  assert.equal(state.editable, false);
  assert.equal(controller.mode, "normal");

  assert.equal(controller.handleKey(keyEvent("i")), true);
  assert.equal(controller.mode, "insert");
  assert.equal(controller.handleKey(keyEvent("f")), false);
  assert.equal(controller.handleKey(keyEvent("escape")), true);
  assert.equal(controller.mode, "normal");

  assert.equal(controller.handleKey(keyEvent("y")), true);
  assert.equal(controller.handleKey(keyEvent("f")), true);
  assert.equal(controller.mode, "hints");
  assert.equal(controller.handleKey(legacyUpper("S")), true);
  assert.equal(controller.handleKey(keyEvent("backspace")), true);
  assert.equal(controller.handleKey(keyEvent("escape")), true);
  assert.equal(controller.mode, "normal");

  assert.deepEqual(calls, [
    ["focusInput", 2],
    ["blurActive"],
    ["toast", "Insert mode — Esc to exit"],
    ["startHints", "copy"],
    ["hintKey", "s"],
    ["hintKey", "backspace"],
    ["cancelHints"],
  ]);
});

test("tab switching, g0/g$/^, duplicate, close, clipboard paste, and review guard work", async () => {
  const { controller, state, calls } = createRig();

  assert.equal(controller.handleKey(legacyUpper("K")), true);
  assert.equal(state.activeId, 2);
  assert.equal(controller.handleKey(kittyShift("4", "$")), false);
  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(kittyFlag1Shift("4")), true);
  assert.equal(state.activeId, 3);

  assert.equal(controller.handleKey(legacyUpper("^")), true);
  assert.equal(state.activeId, 2);
  assert.equal(controller.handleKey(kittyFlag1Shift("6")), true);
  assert.equal(state.activeId, 3);

  assert.equal(controller.handleKey(keyEvent("g")), true);
  assert.equal(controller.handleKey(keyEvent("0")), true);
  assert.equal(state.activeId, 1);

  state.asyncClipboard = Promise.resolve("  example.net/ssh  ");
  assert.equal(controller.handleKey(keyEvent("2")), true);
  assert.equal(controller.handleKey(legacyUpper("P")), true);
  await state.asyncClipboard;
  assert.equal(state.tabs.length, 5);
  assert.equal(state.tabs[4].url, "https://example.net/ssh");

  const activeBeforeReview = state.activeId;
  const countBeforeReview = state.tabs.length;
  state.tabSwitchAllowed = false;
  assert.equal(controller.handleKey(legacyUpper("J")), true);
  assert.equal(controller.handleKey(legacyUpper("K")), true);
  assert.equal(controller.handleKey(keyEvent("x")), true);
  assert.equal(controller.handleKey(keyEvent("t")), true);
  assert.equal(controller.handleKey(keyEvent("y")), true);
  assert.equal(controller.handleKey(keyEvent("t")), true);
  assert.equal(state.activeId, activeBeforeReview);
  assert.equal(state.tabs.length, countBeforeReview);

  calls.length = 0;
  assert.equal(controller.handleKey(keyEvent("j")), true);
  assert.deepEqual(calls, [["scroll", "down", 1]]);
});

test("live toggle disables vim immediately and clears transient/hints state", () => {
  const { controller, state, calls } = createRig();

  assert.equal(controller.handleKey(keyEvent("f")), true);
  assert.equal(state.hints, true);

  state.enabled = false;
  controller.reset();
  assert.equal(state.hints, false);
  assert.equal(controller.handleKey(keyEvent("j")), false);
  assert.equal(controller.handleKey(keyEvent("x")), false);

  state.enabled = true;
  calls.length = 0;
  assert.equal(controller.handleKey(keyEvent("j")), true);
  assert.equal(controller.handleKey(legacyUpper("?")), true);
  assert.equal(controller.handleKey(kittyFlag1Shift("/")), true);
  assert.deepEqual(calls, [["scroll", "down", 1], ["toggleHelp"], ["toggleHelp"]]);
  assert.equal(VIM_SHORTCUT_GROUPS.length, 4);
});
