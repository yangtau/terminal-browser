import type { EngineKeyEvent } from "@zenbu-labs/pixel";

export type ScrollCommand =
  | "down"
  | "up"
  | "left"
  | "right"
  | "halfPageDown"
  | "halfPageUp"
  | "top"
  | "bottom";

export type HintMode = "click" | "bg-tab" | "copy";

export type VimBrowserCommand =
  | "tab.new"
  | "tab.close"
  | "url.edit"
  | "find"
  | "page.reload"
  | "page.back"
  | "page.forward";

export interface VimPagePort {
  readonly editable: boolean;
  readonly hints: boolean;
  scroll(command: ScrollCommand, count?: number): void;
  startHints(mode: HintMode): void;
  hintKey(key: string): void;
  cancelHints(): void;
  blurActive(): void;
  focusInput(count: number): void;
}

export interface VimHost {
  readonly enabled: boolean;
  readonly tabSwitchAllowed: boolean;
  readonly hasActiveFind: boolean;
  readonly activeUrl: string | null;
  readonly page: VimPagePort | null;
  runCommand(id: VimBrowserCommand): void;
  activateAdjacentTab(step: number): void;
  activateEdgeTab(edge: "first" | "last"): void;
  activatePreviousTab(): void;
  duplicateTab(): void;
  openTab(url: string, activate: boolean): void;
  navigate(url: string): void;
  repeatFind(forward: boolean): void;
  clearFind(): void;
  copyText(text: string, toastMessage: string): void;
  readClipboard(): Promise<string> | string;
  resolveClipboardUrl(text: string): string;
  toggleHelp(): void;
  toast(text: string): void;
}

export interface VimShortcutGroup {
  readonly title: string;
  readonly items: readonly { readonly keys: readonly string[]; readonly label: string }[];
}

export const VIM_SHORTCUT_GROUPS: readonly VimShortcutGroup[] = [
  {
    title: "Navigating the page",
    items: [
      { keys: ["j", "k"], label: "Scroll down / up" },
      { keys: ["h", "l"], label: "Scroll left / right" },
      { keys: ["d", "u"], label: "Scroll half page down / up" },
      { keys: ["gg", "G"], label: "Scroll to top / bottom" },
      { keys: ["f"], label: "Open link or click element" },
      { keys: ["F"], label: "Open link in background tab" },
      { keys: ["yf"], label: "Copy link URL" },
      { keys: ["gi"], label: "Focus text input" },
    ],
  },
  {
    title: "Manipulating tabs",
    items: [
      { keys: ["t", "O"], label: "Open URL, search, or app in tab" },
      { keys: ["J", "gT"], label: "Go one tab left" },
      { keys: ["K", "gt"], label: "Go one tab right" },
      { keys: ["g0", "g$"], label: "Go to first / last tab" },
      { keys: ["^"], label: "Visit previously active tab" },
      { keys: ["yt"], label: "Duplicate current tab" },
      { keys: ["x"], label: "Close current tab" },
    ],
  },
  {
    title: "Navigation & clipboard",
    items: [
      { keys: ["o"], label: "Edit current URL" },
      { keys: ["H", "L"], label: "Go back / forward in history" },
      { keys: ["r"], label: "Reload page" },
      { keys: ["gu", "gU"], label: "Go up path / to site root" },
      { keys: ["yy"], label: "Copy current page URL" },
      { keys: ["p"], label: "Open clipboard URL here" },
      { keys: ["P"], label: "Open clipboard URL in new tab" },
    ],
  },
  {
    title: "Find & modes",
    items: [
      { keys: ["/"], label: "Open find bar" },
      { keys: ["n", "N"], label: "Next / previous find match" },
      { keys: ["i"], label: "Enter insert mode" },
      { keys: ["Esc"], label: "Exit mode, blur input, or clear find" },
      { keys: ["?"], label: "Toggle this help dialog" },
    ],
  },
];

export const HINT_CHARS = "sadfjklewcmpgh";

const MAX_COUNT = 100;

export function hintStrings(count: number, chars = "sadfjklewcmpgh"): string[] {
  if (count <= 0) return [];
  const labels = chars.split("");
  if (count <= labels.length) return labels.slice(0, count);
  let cursor = 0;
  while (labels.length - cursor < count) {
    const prefix = labels[cursor++]!;
    for (const ch of chars) {
      labels.push(prefix + ch);
      if (labels.length - cursor >= count) break;
    }
  }
  return labels.slice(cursor, cursor + count);
}

// Legacy PTYs send uppercase ASCII with shift=false; Kitty flag-1 sends lowercase key with shift=true and no text.
export function vimKey(event: EngineKeyEvent): string | null {
  if (event.kind === "release") return null;
  if (event.mods.ctrl || event.mods.alt || event.mods.super) return null;
  const raw = event.key;
  if (raw === "escape" && !event.mods.shift) return "escape";
  if (raw === "backspace" && !event.mods.shift) return "backspace";
  if (event.text && event.text.length === 1 && event.text >= "!" && event.text <= "~") {
    if (event.mods.shift && /^[a-z]$/.test(event.text)) return event.text.toUpperCase();
    return event.text;
  }
  if (raw.length === 1 && raw >= "!" && raw <= "~") {
    if (/^[a-z]$/.test(raw)) return event.mods.shift ? raw.toUpperCase() : raw;
    if (event.mods.shift && raw === "4") return "$";
    if (event.mods.shift && raw === "6") return "^";
    if (event.mods.shift && raw === "/") return "?";
    return raw;
  }
  return null;
}

export function parentUrl(rawUrl: string, levels = 1): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "file:") {
    return null;
  }
  const steps = Math.max(1, levels);
  const segments = url.pathname.split("/").filter(Boolean);
  const hadQueryOrHash = Boolean(url.search || url.hash);
  url.search = "";
  url.hash = "";
  if (segments.length === 0) return hadQueryOrHash ? url.toString() : null;
  const remaining = segments.slice(0, Math.max(0, segments.length - steps));
  url.pathname = remaining.length > 0 ? `/${remaining.join("/")}/` : "/";
  const next = url.toString();
  return next !== rawUrl ? next : null;
}

export function rootUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const next = `${url.origin}/`;
  return next !== rawUrl ? next : null;
}

export class VimController {
  private prefix: "" | "g" | "y" = "";
  private count = "";
  private insertMode = false;

  constructor(private readonly host: VimHost) {}

  get mode(): "normal" | "insert" | "hints" {
    if (this.host.page?.hints) return "hints";
    if (this.insertMode || this.host.page?.editable) return "insert";
    return "normal";
  }

  reset(): void {
    this.resetTransient();
    this.insertMode = false;
    this.host.page?.cancelHints();
  }

  private resetTransient(): void {
    this.prefix = "";
    this.count = "";
  }

  private consumeRepeat(): number {
    const parsed = this.count ? Number(this.count) : 1;
    this.count = "";
    return Math.min(MAX_COUNT, Math.max(1, parsed));
  }

  handleKey(event: EngineKeyEvent): boolean {
    if (!this.host.enabled || event.kind === "release") return false;
    const page = this.host.page;

    if (page?.hints) {
      const key = vimKey(event);
      if (key === "escape") {
        page.cancelHints();
        this.resetTransient();
        return true;
      }
      if (key === "backspace") {
        page.hintKey("backspace");
        return true;
      }
      if (key && /^[a-zA-Z]$/.test(key)) {
        page.hintKey(key.toLowerCase());
        return true;
      }
      if (key !== null || event.key === "enter" || event.key === " " || event.key === "space") {
        page.cancelHints();
        this.resetTransient();
        return true;
      }
      return false;
    }

    if (this.insertMode || page?.editable) {
      if (vimKey(event) === "escape") {
        this.insertMode = false;
        this.resetTransient();
        if (page?.editable) page.blurActive();
        return true;
      }
      return false;
    }

    const key = vimKey(event);
    if (key === null) {
      this.resetTransient();
      return false;
    }

    if (key === "escape") {
      if (this.prefix || this.count) {
        this.resetTransient();
        return true;
      }
      if (this.host.hasActiveFind) {
        this.host.clearFind();
        return true;
      }
      return false;
    }

    if (this.prefix === "g") {
      this.prefix = "";
      const repeat = this.consumeRepeat();
      return this.runGCommand(key, repeat);
    }

    if (this.prefix === "y") {
      this.prefix = "";
      this.consumeRepeat();
      return this.runYCommand(key);
    }

    if (/^[1-9]$/.test(key) || (key === "0" && this.count.length > 0)) {
      if (this.count.length < 3) this.count += key;
      return true;
    }

    if (key === "g" || key === "y") {
      this.prefix = key;
      return true;
    }

    const repeat = this.consumeRepeat();
    return this.runNormalCommand(key, repeat);
  }

  private runGCommand(key: string, repeat: number): boolean {
    switch (key) {
      case "g":
        this.host.page?.scroll("top");
        return true;
      case "i":
        this.host.page?.focusInput(repeat);
        return true;
      case "t":
        this.host.activateAdjacentTab(repeat);
        return true;
      case "T":
        this.host.activateAdjacentTab(-repeat);
        return true;
      case "0":
        this.host.activateEdgeTab("first");
        return true;
      case "$":
        this.host.activateEdgeTab("last");
        return true;
      case "u": {
        const url = this.host.activeUrl;
        const next = url ? parentUrl(url, repeat) : null;
        if (next) this.host.navigate(next);
        return true;
      }
      case "U": {
        const url = this.host.activeUrl;
        const next = url ? rootUrl(url) : null;
        if (next) this.host.navigate(next);
        return true;
      }
      default:
        return true;
    }
  }

  private runYCommand(key: string): boolean {
    switch (key) {
      case "y": {
        const url = this.host.activeUrl;
        if (url) this.host.copyText(url, "Copied URL");
        return true;
      }
      case "f":
        this.host.page?.startHints("copy");
        return true;
      case "t":
        this.host.duplicateTab();
        return true;
      default:
        return true;
    }
  }

  private runNormalCommand(key: string, repeat: number): boolean {
    const page = this.host.page;
    switch (key) {
      case "j":
        page?.scroll("down", repeat);
        return true;
      case "k":
        page?.scroll("up", repeat);
        return true;
      case "h":
        page?.scroll("left", repeat);
        return true;
      case "l":
        page?.scroll("right", repeat);
        return true;
      case "d":
        page?.scroll("halfPageDown", repeat);
        return true;
      case "u":
        page?.scroll("halfPageUp", repeat);
        return true;
      case "G":
        page?.scroll("bottom");
        return true;
      case "f":
        page?.startHints("click");
        return true;
      case "F":
        if (this.host.tabSwitchAllowed) page?.startHints("bg-tab");
        return true;
      case "i":
        this.insertMode = true;
        this.host.toast("Insert mode — Esc to exit");
        return true;
      case "J":
        this.host.activateAdjacentTab(-repeat);
        return true;
      case "K":
        this.host.activateAdjacentTab(repeat);
        return true;
      case "^":
        this.host.activatePreviousTab();
        return true;
      case "t":
      case "O":
        this.host.runCommand("tab.new");
        return true;
      case "x":
        this.host.runCommand("tab.close");
        return true;
      case "o":
        this.host.runCommand("url.edit");
        return true;
      case "H":
        this.host.runCommand("page.back");
        return true;
      case "L":
        this.host.runCommand("page.forward");
        return true;
      case "r":
        this.host.runCommand("page.reload");
        return true;
      case "/":
        this.host.runCommand("find");
        return true;
      case "n":
        for (let i = 0; i < repeat; i++) this.host.repeatFind(true);
        return true;
      case "N":
        for (let i = 0; i < repeat; i++) this.host.repeatFind(false);
        return true;
      case "p":
        this.pasteUrl(false, 1);
        return true;
      case "P":
        if (this.host.tabSwitchAllowed) this.pasteUrl(true, repeat);
        return true;
      case "?":
        this.host.toggleHelp();
        return true;
      default:
        return false;
    }
  }

  private pasteUrl(newTab: boolean, repeat: number): void {
    const apply = (raw: string) => {
      const text = raw.trim();
      if (!text) return;
      const url = this.host.resolveClipboardUrl(text);
      if (!newTab) {
        this.host.navigate(url);
        return;
      }
      if (!this.host.tabSwitchAllowed) return;
      for (let i = 0; i < repeat; i++) this.host.openTab(url, true);
    };
    const value = this.host.readClipboard();
    if (typeof value === "string") apply(value);
    else void value.then(apply, () => {});
  }
}
