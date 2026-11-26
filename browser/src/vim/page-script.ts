import { HINT_CHARS, hintStrings } from "./controller";

export const VIM_CHANNEL = "terminal-browser:vim";

export function buildVimPageScript(channel = VIM_CHANNEL, hintChars = HINT_CHARS): string {
  return `;(() => {
  if (!process.isMainFrame) return;
  const { ipcRenderer } = require("electron");
  const CHANNEL = ${JSON.stringify(channel)};
  const CHARS = ${JSON.stringify(hintChars)};
  const makeHintLabels = (count) => (${hintStrings.toString()})(count, CHARS);

  const NON_TEXT_INPUTS = new Set([
    "button", "checkbox", "radio", "submit", "reset",
    "file", "image", "range", "color", "hidden",
  ]);
  const CLICKABLE_ROLES = new Set([
    "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
    "option", "checkbox", "radio", "switch", "combobox", "searchbox", "textbox", "treeitem",
  ]);

  const HINT_CSS = [
    ":host { all: initial !important; position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important; }",
    ".wrap { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; overflow: hidden; }",
    ".hint { position: fixed; padding: 1px 4px; border-radius: 3px; border: 1px solid #c38a22; background: linear-gradient(180deg, #fff785 0%, #ffc542 100%); color: #111; font: 700 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.4px; text-transform: uppercase; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); white-space: nowrap; pointer-events: none; }",
    ".typed { opacity: 0.42; }",
  ].join("\\n");

  const trackedRoots = new WeakSet();
  let hasPointer = false;
  let lastX = 0;
  let lastY = 0;
  let lastEditable = null;
  let lastHints = null;
  let hintSession = null;

  function parentElementOrHost(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode && node.getRootNode();
    return root && root.host ? root.host : null;
  }

  function isComposedDescendant(ancestor, node) {
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = parentElementOrHost(cur);
    }
    return false;
  }

  function trackFocusRoot(root) {
    if (!root || trackedRoots.has(root)) return;
    trackedRoots.add(root);
    root.addEventListener("focusin", onFocusChange, true);
    root.addEventListener("focusout", onFocusChange, true);
  }

  function resolveActive() {
    let cur = document.activeElement;
    for (let depth = 0; cur && depth < 32; depth++) {
      if (cur.shadowRoot) {
        trackFocusRoot(cur.shadowRoot);
        if (cur.shadowRoot.activeElement && cur.shadowRoot.activeElement !== cur) {
          cur = cur.shadowRoot.activeElement;
          continue;
        }
      }
      if ((cur.tagName || "").toLowerCase() === "iframe") {
        try {
          const doc = cur.contentDocument;
          if (doc) {
            trackFocusRoot(doc);
            if (doc.activeElement && doc.activeElement !== cur) {
              cur = doc.activeElement;
              continue;
            }
          }
        } catch {}
      }
      break;
    }
    return cur;
  }

  function isEditable(el, includeSelect = true) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "textarea") return true;
    if (tag === "select") return includeSelect;
    if (tag === "input") return !NON_TEXT_INPUTS.has((el.type || "text").toLowerCase());
    return Boolean(el.isContentEditable);
  }

  function syncState(force = false) {
    const editable = isEditable(resolveActive(), true);
    const hints = Boolean(hintSession);
    if (!force && editable === lastEditable && hints === lastHints) return;
    lastEditable = editable;
    lastHints = hints;
    ipcRenderer.send(CHANNEL, { type: "state", editable, hints });
  }

  function onFocusChange() {
    syncState(false);
  }

  function blurActive() {
    const chain = [];
    let cur = document.activeElement;
    for (let depth = 0; cur && depth < 32; depth++) {
      chain.push(cur);
      if (cur.shadowRoot && cur.shadowRoot.activeElement && cur.shadowRoot.activeElement !== cur) {
        cur = cur.shadowRoot.activeElement;
        continue;
      }
      if ((cur.tagName || "").toLowerCase() === "iframe") {
        try {
          if (cur.contentDocument && cur.contentDocument.activeElement) {
            cur = cur.contentDocument.activeElement;
            continue;
          }
        } catch {}
      }
      break;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const el = chain[i];
      if (el && el !== document.body && el !== document.documentElement && typeof el.blur === "function") {
        try { el.blur(); } catch {}
      }
    }
    syncState(true);
  }

  function deepestElementAt(x, y) {
    let root = document;
    let found = null;
    for (let depth = 0; root && depth < 16 && typeof root.elementFromPoint === "function"; depth++) {
      const next = root.elementFromPoint(x, y);
      if (!next || next === found || (hintSession && next === hintSession.host)) break;
      found = next;
      root = next.shadowRoot;
    }
    return found;
  }

  function canScrollRoot(axis, dir) {
    const root = document.scrollingElement || document.documentElement;
    if (!root) return false;
    const view = axis === "y" ? window.innerHeight : window.innerWidth;
    const total = axis === "y" ? root.scrollHeight : root.scrollWidth;
    if (total <= view + 1) return false;
    const pos = axis === "y" ? root.scrollTop : root.scrollLeft;
    if (dir < 0 && pos <= 0) return false;
    if (dir > 0 && pos + view >= total - 1) return false;
    const prop = axis === "y" ? "overflowY" : "overflowX";
    const htmlOv = getComputedStyle(document.documentElement)[prop];
    const bodyOv = document.body ? getComputedStyle(document.body)[prop] : "visible";
    return !(htmlOv === "hidden" || (htmlOv === "visible" && bodyOv === "hidden"));
  }

  function canScrollElement(el, axis, dir) {
    if (!el || el.nodeType !== 1) return false;
    const root = document.scrollingElement || document.documentElement;
    if (el === root || el === document.documentElement || el === document.body) {
      return canScrollRoot(axis, dir);
    }
    const client = axis === "y" ? el.clientHeight : el.clientWidth;
    const total = axis === "y" ? el.scrollHeight : el.scrollWidth;
    if (client < 20 || total <= client + 2) return false;
    const pos = axis === "y" ? el.scrollTop : el.scrollLeft;
    if (dir < 0 && pos <= 0) return false;
    if (dir > 0 && pos + client >= total - 1) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility !== "visible") return false;
    const ov = axis === "y" ? style.overflowY : style.overflowX;
    return ov === "auto" || ov === "scroll" || ov === "overlay";
  }

  function walkElements(root, visit, visibleOnly = false) {
    if (!root) return;
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || node.nodeType !== 1) continue;
      if (hintSession && node === hintSession.host) continue;
      if (visibleOnly && node.hidden) continue;
      if (visit(node) === false) continue;
      if (node.shadowRoot) {
        const srChildren = node.shadowRoot.children;
        for (let i = srChildren.length - 1; i >= 0; i--) stack.push(srChildren[i]);
      }
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }

  function findScrollTarget(axis, dir) {
    const root = document.scrollingElement || document.documentElement;
    const active = resolveActive();
    const hovered = hasPointer ? deepestElementAt(lastX, lastY) : null;
    const seeds = [
      active && active !== document.body && active !== document.documentElement ? active : null,
      hovered,
    ];
    for (const seed of seeds) {
      let cur = seed;
      while (cur) {
        if (canScrollElement(cur, axis, dir)) {
          return cur === document.body || cur === document.documentElement ? root : cur;
        }
        cur = parentElementOrHost(cur);
      }
    }
    if (canScrollRoot(axis, dir)) return root;

    let best = null;
    let bestArea = 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    walkElements(document.documentElement, (el) => {
      if (!canScrollElement(el, axis, dir)) return;
      const r = el.getBoundingClientRect();
      const w = Math.min(vw, r.right) - Math.max(0, r.left);
      const h = Math.min(vh, r.bottom) - Math.max(0, r.top);
      if (w <= 0 || h <= 0) return;
      const area = w * h;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    });
    return best;
  }

  function performScroll(command, count = 1) {
    if (!document.documentElement) return;
    const axis = command === "left" || command === "right" ? "x" : "y";
    const dir = command === "top" || command === "up" || command === "left" || command === "halfPageUp" ? -1 : 1;
    const target = findScrollTarget(axis, dir);
    if (!target) return;
    if (command === "top" || command === "bottom") {
      target.scrollTo({ top: command === "top" ? 0 : target.scrollHeight, behavior: "instant" });
      return;
    }
    const root = document.scrollingElement || document.documentElement;
    const extent =
      target === root
        ? axis === "y" ? window.innerHeight : window.innerWidth
        : axis === "y" ? target.clientHeight : target.clientWidth;
    const step =
      (command === "halfPageDown" || command === "halfPageUp"
        ? Math.max(100, Math.round(extent * 0.5))
        : 60) * Math.max(1, count || 1) * dir;
    if (axis === "x") target.scrollBy({ left: step, top: 0, behavior: "instant" });
    else target.scrollBy({ left: 0, top: step, behavior: "instant" });
  }

  function hrefOf(el) {
    if (!el || el.nodeType !== 1) return null;
    const tag = (el.tagName || "").toLowerCase();
    let link = tag === "a" || tag === "area" ? el : null;
    if (!link && typeof el.closest === "function") link = el.closest("a[href], area[href]");
    const target = link || el;
    const raw = target.getAttribute && target.getAttribute("href");
    if (!raw || /^\\s*(?:javascript|vbscript|data):/i.test(raw)) return null;
    try {
      return new URL(raw, document.baseURI).href;
    } catch {
      return typeof target.href === "string" && target.href ? target.href : null;
    }
  }

  function isFastClickable(el, mode) {
    const tag = (el.tagName || "").toLowerCase();
    if (mode === "copy") {
      if (tag === "a" || tag === "area" || (el.getAttribute && (el.getAttribute("role") || "").toLowerCase() === "link")) {
        return Boolean(hrefOf(el));
      }
      return false;
    }
    if (tag === "html" || tag === "body") return false;
    if ((tag === "a" || tag === "area") && el.hasAttribute("href")) return true;
    if (tag === "button" || tag === "select" || tag === "textarea") return !el.disabled;
    if (tag === "input") return (el.type || "text").toLowerCase() !== "hidden" && !el.disabled;
    if (tag === "summary" || tag === "label") return true;
    if (el.isContentEditable) {
      const parent = parentElementOrHost(el);
      return !(parent && parent.isContentEditable);
    }
    if (el.hasAttribute("onclick")) return true;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role && CLICKABLE_ROLES.has(role)) return true;
    return el.hasAttribute("tabindex") && el.tabIndex >= 0;
  }

  function topHitAt(x, y) {
    let root = document;
    for (let depth = 0; root && depth < 16 && typeof root.elementsFromPoint === "function"; depth++) {
      const hits = root.elementsFromPoint(x, y);
      let found = null;
      for (const hit of hits) {
        if (hintSession && hit === hintSession.host) continue;
        const style = getComputedStyle(hit);
        if (style.pointerEvents === "none" || style.visibility !== "visible" || style.display === "none") continue;
        found = hit;
        break;
      }
      if (!found) return null;
      if (found.shadowRoot && found.shadowRoot !== root) {
        root = found.shadowRoot;
        continue;
      }
      return found;
    }
    return null;
  }

  function visibleRect(el, style) {
    if (style.visibility !== "visible" || parseFloat(style.opacity || "1") <= 0) return null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const list = el.getClientRects();
    const len = list.length;
    for (let i = 0; i < (len || 1); i++) {
      const r = len > 0 ? list[i] : el.getBoundingClientRect();
      const left = Math.max(0, r.left);
      const top = Math.max(0, r.top);
      const right = Math.min(vw, r.right);
      const bottom = Math.min(vh, r.bottom);
      const width = right - left;
      const height = bottom - top;
      if (width < 2 || height < 2) continue;
      const probes = [
        [left + width * 0.5, top + height * 0.5],
        [left + Math.min(8, width * 0.5), top + height * 0.5],
      ];
      for (const [px, py] of probes) {
        const hit = topHitAt(px, py);
        if (
          !hit ||
          isComposedDescendant(el, hit) ||
          ((hit.tagName || "").toLowerCase() === "label" && isComposedDescendant(hit, el))
        ) {
          return { left, top, width, height, cx: px, cy: py };
        }
      }
    }
    return null;
  }

  function clearHints() {
    if (!hintSession) return;
    try { hintSession.host.remove(); } catch {}
    hintSession = null;
  }

  function renderHints() {
    if (!hintSession) return;
    const { items, typed } = hintSession;
    for (const item of items) {
      if (!item.label.startsWith(typed)) {
        item.badge.style.display = "none";
        continue;
      }
      item.badge.style.display = "block";
      item.matchedNode.textContent = typed;
      item.restNode.textContent = item.label.slice(typed.length);
    }
  }

  function startHints(mode) {
    clearHints();
    if (!document.documentElement) {
      syncState(true);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const candidates = [];
    walkElements(document.documentElement, (el) => {
      const style = getComputedStyle(el);
      if (style.display === "none") return false;
      const bounds = el.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= vh || bounds.right <= 0 || bounds.left >= vw) return;
      let clickable = isFastClickable(el, mode);
      if (!clickable && mode !== "copy" && style.cursor === "pointer") {
        const parent = parentElementOrHost(el);
        const parentCursor = parent && parent.nodeType === 1 ? getComputedStyle(parent).cursor : "";
        clickable = parentCursor !== "pointer";
      }
      if (!clickable) return;
      if ((el.tagName || "").toLowerCase() === "label" && el.control && candidates.some((c) => c.el === el.control)) {
        return;
      }
      const rect = visibleRect(el, style);
      if (rect) candidates.push({ el, rect });
    }, true);
    if (candidates.length === 0) {
      syncState(true);
      ipcRenderer.send(CHANNEL, {
        type: "action",
        action: "toast",
        text: mode === "copy" ? "No links in view" : "No clickable elements in view",
      });
      return;
    }

    const labels = makeHintLabels(candidates.length);
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    let styled = false;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HINT_CSS);
      shadow.adoptedStyleSheets = [sheet];
      styled = true;
    } catch {}
    if (!styled) {
      const styleEl = document.createElement("style");
      styleEl.textContent = HINT_CSS;
      shadow.appendChild(styleEl);
    }
    const wrap = document.createElement("div");
    wrap.className = "wrap";
    const items = candidates.map((entry, idx) => {
      const label = labels[idx];
      const badge = document.createElement("div");
      badge.className = "hint";
      badge.style.left = Math.max(0, Math.round(entry.rect.left)) + "px";
      badge.style.top = Math.max(0, Math.round(entry.rect.top)) + "px";
      const matchedNode = document.createElement("span");
      matchedNode.className = "typed";
      const restNode = document.createElement("span");
      restNode.textContent = label;
      badge.appendChild(matchedNode);
      badge.appendChild(restNode);
      wrap.appendChild(badge);
      return { el: entry.el, rect: entry.rect, label, badge, matchedNode, restNode };
    });
    shadow.appendChild(wrap);
    document.documentElement.appendChild(host);
    hintSession = { mode, host, items, typed: "" };
    syncState(true);
  }

  function focusEditable(el) {
    try { el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" }); } catch {}
    try { el.focus({ preventScroll: true }); } catch {
      try { el.focus(); } catch {}
    }
    try {
      if (typeof el.value === "string" && typeof el.setSelectionRange === "function") {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    } catch {}
  }

  function clickElement(el, rect, newTab = false) {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: rect.cx,
      clientY: rect.cy,
      button: 0,
      ctrlKey: newTab && !navigator.platform.includes("Mac"),
      metaKey: newTab && navigator.platform.includes("Mac"),
    };
    try { el.dispatchEvent(new MouseEvent("mouseover", init)); } catch {}
    try { el.dispatchEvent(new MouseEvent("mousedown", init)); } catch {}
    try { el.focus({ preventScroll: true }); } catch {}
    try { el.dispatchEvent(new MouseEvent("mouseup", init)); } catch {}
    if (newTab || typeof el.click !== "function") {
      try { el.dispatchEvent(new MouseEvent("click", init)); } catch {}
    } else {
      try { el.click(); } catch {}
    }
  }

  function activateHint(item, mode) {
    clearHints();
    if (mode === "copy") {
      const url = hrefOf(item.el);
      syncState(true);
      if (url) ipcRenderer.send(CHANNEL, { type: "action", action: "copy", text: url });
      return;
    }
    if (mode === "bg-tab") {
      const url = hrefOf(item.el);
      syncState(true);
      if (url) ipcRenderer.send(CHANNEL, { type: "action", action: "open-bg-tab", url });
      else clickElement(item.el, item.rect, true);
      return;
    }
    if (isEditable(item.el, true)) {
      focusEditable(item.el);
      syncState(true);
      return;
    }
    clickElement(item.el, item.rect, false);
    syncState(true);
  }

  function handleHintKey(key) {
    if (!hintSession) return;
    if (key === "backspace") {
      hintSession.typed = hintSession.typed.slice(0, -1);
      renderHints();
      return;
    }
    const next = hintSession.typed + key;
    const matches = hintSession.items.filter((item) => item.label.startsWith(next));
    if (matches.length === 0) {
      clearHints();
      syncState(true);
      return;
    }
    if (matches.length === 1 && matches[0].label === next) {
      activateHint(matches[0], hintSession.mode);
      return;
    }
    hintSession.typed = next;
    renderHints();
  }

  function focusInput(count = 1) {
    if (!document.documentElement) {
      syncState(true);
      return;
    }
    const inView = [];
    const offscreen = [];
    walkElements(document.documentElement, (el) => {
      if (!isEditable(el, false)) return;
      const style = getComputedStyle(el);
      if (style.display === "none") return false;
      if (style.visibility !== "visible") return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      if (r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) {
        inView.push(el);
      } else {
        offscreen.push(el);
      }
    }, true);
    const list = inView.length > 0 ? inView : offscreen;
    if (list.length === 0) {
      syncState(true);
      ipcRenderer.send(CHANNEL, { type: "action", action: "toast", text: "No text inputs on page" });
      return;
    }
    const target = list[(Math.max(1, count || 1) - 1) % list.length];
    focusEditable(target);
    syncState(true);
  }

  function cancelHintsAndSync() {
    if (!hintSession) return;
    clearHints();
    syncState(true);
  }

  window.addEventListener("focusin", onFocusChange, true);
  window.addEventListener("focusout", onFocusChange, true);
  window.addEventListener("mousedown", (e) => {
    hasPointer = true;
    lastX = e.clientX;
    lastY = e.clientY;
    syncState(false);
  }, { capture: true, passive: true });
  window.addEventListener("mousemove", (e) => {
    hasPointer = true;
    lastX = e.clientX;
    lastY = e.clientY;
  }, { passive: true });
  window.addEventListener("wheel", cancelHintsAndSync, { passive: true });
  window.addEventListener("resize", cancelHintsAndSync, { passive: true });
  window.addEventListener("popstate", cancelHintsAndSync);
  window.addEventListener("hashchange", cancelHintsAndSync);
  window.addEventListener("DOMContentLoaded", () => syncState(true));
  window.addEventListener("load", () => syncState(true));
  window.addEventListener("pageshow", () => syncState(true));

  ipcRenderer.on(CHANNEL, (_event, message) => {
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "sync":
        syncState(true);
        break;
      case "scroll":
        performScroll(message.command, message.count);
        break;
      case "hints-start":
        startHints(message.mode);
        break;
      case "hints-key":
        handleHintKey(message.key);
        break;
      case "hints-cancel":
        clearHints();
        syncState(true);
        break;
      case "blur":
        blurActive();
        break;
      case "focus-input":
        focusInput(message.count);
        break;
    }
  });

  syncState(true);
})();`;
}
