import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { Event, IpcMainEvent, Session, WebContents } from "electron";
import type { HintMode, ScrollCommand, VimPagePort } from "./controller";
import { buildVimPageScript, VIM_CHANNEL } from "./page-script";

export interface VimPageHooks {
  openBackgroundTab(url: string): void;
  copy(text: string): void;
  toast(text: string): void;
}

type RendererMessage =
  | { type: "state"; editable: boolean; hints: boolean }
  | { type: "action"; action: "open-bg-tab"; url: string }
  | { type: "action"; action: "copy"; text: string }
  | { type: "action"; action: "toast"; text: string };

let preloadPath: string | null = null;
const registeredSessions = new WeakSet<Session>();

export function ensureVimPreload(ses: Session): void {
  if (registeredSessions.has(ses)) return;
  registeredSessions.add(ses);
  if (!preloadPath) {
    preloadPath = path.join(app.getPath("userData"), "terminal-browser-vim-preload.js");
    fs.writeFileSync(preloadPath, `${buildVimPageScript(VIM_CHANNEL)}\n`);
  }
  ses.registerPreloadScript({ type: "frame", filePath: preloadPath });
}

export class VimPage implements VimPagePort {
  private _editable = false;
  private _hints = false;
  private disposed = false;

  private readonly onIpc = (event: IpcMainEvent, message: RendererMessage) => {
    if (this.disposed || event.senderFrame !== this.contents.mainFrame) return;
    if (!message || typeof message !== "object") return;
    if (message.type === "state") {
      this._editable = Boolean(message.editable);
      this._hints = Boolean(message.hints);
      return;
    }
    if (message.type === "action") {
      switch (message.action) {
        case "open-bg-tab":
          if (message.url) this.hooks.openBackgroundTab(message.url);
          return;
        case "copy":
          if (message.text) this.hooks.copy(message.text);
          return;
        case "toast":
          if (message.text) this.hooks.toast(message.text);
          return;
      }
    }
  };

  private readonly onDidStartNavigation = (
    _event: Event,
    _url: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    if (isMainFrame && !isInPlace) {
      this._editable = false;
      this._hints = false;
    }
  };

  constructor(
    private readonly contents: WebContents,
    private readonly hooks: VimPageHooks,
  ) {
    this.contents.ipc.on(VIM_CHANNEL, this.onIpc);
    this.contents.on("did-start-navigation", this.onDidStartNavigation);
    this.send({ type: "sync" });
  }

  get editable(): boolean {
    return this._editable;
  }

  get hints(): boolean {
    return this._hints;
  }

  scroll(command: ScrollCommand, count = 1): void {
    this.send({ type: "scroll", command, count });
  }

  startHints(mode: HintMode): void {
    this._hints = true;
    this.send({ type: "hints-start", mode });
  }

  hintKey(key: string): void {
    this.send({ type: "hints-key", key });
  }

  cancelHints(): void {
    if (!this._hints) return;
    this._hints = false;
    this.send({ type: "hints-cancel" });
  }

  blurActive(): void {
    this._editable = false;
    this.send({ type: "blur" });
  }

  focusInput(count: number): void {
    this._editable = true;
    this.send({ type: "focus-input", count });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      if (!this.contents.isDestroyed()) {
        if (this._hints) this.send({ type: "hints-cancel" });
        this.contents.ipc.removeListener(VIM_CHANNEL, this.onIpc);
        this.contents.removeListener("did-start-navigation", this.onDidStartNavigation);
      }
    } catch {}
    this._editable = false;
    this._hints = false;
  }

  private send(payload: Record<string, unknown>): void {
    try {
      if (!this.contents.isDestroyed()) this.contents.send(VIM_CHANNEL, payload);
    } catch {}
  }
}
