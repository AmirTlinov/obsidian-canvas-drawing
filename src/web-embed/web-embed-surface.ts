import type { NativeCanvasContentNode } from "../host/index";
import type {
  CanvasWebNodeBridge,
  CanvasWebRuntimeAddress
} from "./web-embed-broker";
import type { LoadedCanvasWebDocument } from "./web-embed-source";
import type { CanvasWebPresentation } from "./web-embed-document";

const CANVAS_WEB_CARD_DEFAULT_STYLE = `
html,
body {
  box-sizing: border-box;
  width: 100%;
  min-height: 100%;
  margin: 0;
  color: var(--text-normal);
  background: var(--background-primary);
  font-family: var(--font-interface);
}

*,
*::before,
*::after {
  box-sizing: inherit;
}

input,
select,
textarea,
button {
  color-scheme: var(--canvas-web-color-scheme);
}
`;

const CANVAS_WEB_WIDGET_DEFAULT_STYLE = `
html,
body {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  margin: 0;
  color: var(--text-normal);
  background: transparent;
  font-family: var(--font-interface);
}

html {
  background: transparent !important;
}

*,
*::before,
*::after {
  box-sizing: inherit;
}

input,
select,
textarea,
button {
  color-scheme: var(--canvas-web-color-scheme);
}
`;

const CANVAS_WEB_THEME_PROPERTIES = [
  "--background-primary",
  "--background-secondary",
  "--background-modifier-border",
  "--text-normal",
  "--text-muted",
  "--interactive-accent",
  "--interactive-accent-hover",
  "--font-interface",
  "--radius-s",
  "--radius-m"
] as const;
const CANVAS_WEB_FRAME_PAINTED_CLASS = "canvas-web__frame--painted";

interface CanvasWebTheme {
  readonly colorScheme: "dark" | "light";
  readonly properties: Readonly<Record<string, string>>;
}

export class CanvasWebSurface {
  readonly element: HTMLElement;
  readonly frame: HTMLIFrameElement;
  private readonly status: HTMLElement;
  private address: CanvasWebRuntimeAddress | null = null;
  private readonly widgetResizeObserver: ResizeObserver | null;
  private widgetPaintFrame: number | null = null;
  private widgetPaintTimeout: number | null = null;
  private loadToken = 0;
  private loading = false;
  private disposed = false;

  constructor(
    parent: HTMLElement,
    node: NativeCanvasContentNode,
    private readonly bridge: CanvasWebNodeBridge,
    readonly presentation: CanvasWebPresentation = "card"
  ) {
    const ownerDocument = parent.ownerDocument;
    this.element = ownerDocument.createElement("section");
    this.element.className = "canvas-web";
    this.element.dataset.canvasWebNode = node.id;
    this.element.dataset.canvasWebPresentation = presentation;
    this.element.classList.toggle(
      "canvas-web--widget",
      presentation === "widget"
    );

    this.frame = ownerDocument.createElement("iframe");
    this.frame.className = "canvas-web__frame";
    this.frame.title =
      node.type === "file" ? node.file : compactTitle(node.text);
    this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.setAttribute("referrerpolicy", "no-referrer");

    this.status = ownerDocument.createElement("div");
    this.status.className = "canvas-web__status";
    this.status.setAttribute("role", "status");
    this.element.append(this.frame, this.status);
    parent.replaceChildren(this.element);
    bridge.attach(this.frame);
    const ResizeObserverConstructor = ownerDocument.defaultView?.ResizeObserver;
    this.widgetResizeObserver =
      presentation === "widget" && ResizeObserverConstructor !== undefined
        ? new ResizeObserverConstructor(() => this.scheduleWidgetPaint())
        : null;
    this.widgetResizeObserver?.observe(this.element);
  }

  showLoading(): void {
    if (this.disposed) {
      return;
    }
    this.loadToken += 1;
    this.loading = true;
    this.element.dataset.state = "loading";
    this.status.classList.remove("canvas-web__status--error");
    this.status.textContent = "Loading web surface...";
    this.status.hidden = false;
    this.frame.setAttribute("aria-busy", "true");
  }

  render(document: LoadedCanvasWebDocument): void {
    if (this.disposed) {
      return;
    }
    const token = ++this.loadToken;
    this.loading = true;
    this.element.dataset.state = "loading";
    this.status.classList.remove("canvas-web__status--error");
    this.status.textContent = "Loading web surface...";
    this.status.hidden = false;
    this.frame.setAttribute("aria-busy", "true");
    this.frame.addEventListener(
      "load",
      () => {
        if (this.disposed || token !== this.loadToken) {
          return;
        }
        this.loading = false;
        if (this.presentation === "widget") {
          this.scheduleWidgetPaint();
        } else {
          this.frame.removeAttribute("aria-busy");
        }
        this.element.dataset.state = "ready";
        this.status.hidden = true;
      },
      { once: true }
    );
    const address = this.bridge.beginDocument();
    this.address = address;
    this.frame.srcdoc = buildCanvasWebSrcdoc(
      document,
      this.element,
      address,
      this.presentation
    );
  }

  refreshTheme(): void {
    const target = this.frame.contentWindow;
    if (this.disposed || this.address === null || target === null) {
      return;
    }
    target.postMessage(
      {
        ...this.address,
        kind: "theme",
        theme: readCanvasWebTheme(this.element)
      },
      "*"
    );
  }

  showError(error: unknown): void {
    if (this.disposed) {
      return;
    }
    this.loadToken += 1;
    this.loading = false;
    this.element.dataset.state = "error";
    this.status.classList.add("canvas-web__status--error");
    this.status.textContent = `Web surface unavailable: ${
      error instanceof Error ? error.message : String(error)
    }`;
    this.status.hidden = false;
    this.frame.removeAttribute("aria-busy");
    this.bridge.suspend();
    this.address = null;
    this.frame.removeAttribute("srcdoc");
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.loadToken += 1;
    this.bridge.suspend();
    this.address = null;
    this.widgetResizeObserver?.disconnect();
    if (this.widgetPaintFrame !== null) {
      this.element.ownerDocument.defaultView?.cancelAnimationFrame(
        this.widgetPaintFrame
      );
      this.widgetPaintFrame = null;
    }
    if (this.widgetPaintTimeout !== null) {
      this.element.ownerDocument.defaultView?.clearTimeout(
        this.widgetPaintTimeout
      );
      this.widgetPaintTimeout = null;
    }
    this.element.remove();
  }

  private scheduleWidgetPaint(): void {
    if (
      this.disposed ||
      this.presentation !== "widget" ||
      this.widgetPaintFrame !== null ||
      this.widgetPaintTimeout !== null
    ) {
      return;
    }
    this.frame.setAttribute("aria-busy", "true");
    const view = this.element.ownerDocument.defaultView;
    const settle = () => {
      this.widgetPaintFrame = null;
      if (this.disposed) {
        return;
      }
      if (!this.loading) {
        this.frame.removeAttribute("aria-busy");
      }
    };
    const paint = () => {
      if (this.disposed) {
        this.widgetPaintFrame = null;
        return;
      }
      const bounds = this.element.getBoundingClientRect();
      if (!this.element.isConnected || bounds.width === 0 || bounds.height === 0) {
        this.frame.classList.remove(CANVAS_WEB_FRAME_PAINTED_CLASS);
        settle();
        return;
      }
      // Chromium creates the iframe backing canvas during navigation and
      // attachment. Setting the embedder scheme after both preserves alpha;
      // the inner document still carries Obsidian's theme tokens.
      this.frame.classList.add(CANVAS_WEB_FRAME_PAINTED_CLASS);
      if (view?.requestAnimationFrame === undefined) {
        settle();
        return;
      }
      this.scheduleWidgetPaintTick(view, settle);
    };
    if (view?.requestAnimationFrame === undefined) {
      paint();
      return;
    }
    this.scheduleWidgetPaintTick(view, paint);
  }

  private scheduleWidgetPaintTick(
    view: Window,
    callback: () => void
  ): void {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (this.widgetPaintFrame !== null) {
        view.cancelAnimationFrame(this.widgetPaintFrame);
        this.widgetPaintFrame = null;
      }
      if (this.widgetPaintTimeout !== null) {
        view.clearTimeout(this.widgetPaintTimeout);
        this.widgetPaintTimeout = null;
      }
      callback();
    };
    this.widgetPaintTimeout = view.setTimeout(finish, 50);
    this.widgetPaintFrame = view.requestAnimationFrame(finish);
  }
}

export function buildCanvasWebSrcdoc(
  source: LoadedCanvasWebDocument,
  themeRoot: HTMLElement,
  address: CanvasWebRuntimeAddress,
  presentation: CanvasWebPresentation = "card"
): string {
  const DOMParserConstructor = themeRoot.ownerDocument.defaultView?.DOMParser;
  if (DOMParserConstructor === undefined) {
    throw new Error("The Obsidian document cannot parse embedded HTML.");
  }
  const parsed = new DOMParserConstructor().parseFromString(
    source.html,
    "text/html"
  );
  const head = parsed.head;
  if (source.baseUrl !== undefined && head.querySelector("base") === null) {
    const base = parsed.createElement("base");
    base.href = source.baseUrl;
    head.prepend(base);
  }
  if (head.querySelector("meta[charset]") === null) {
    const charset = parsed.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    head.prepend(charset);
  }
  applyTheme(parsed.documentElement, themeRoot, presentation);

  const runtime = parsed.createElement("script");
  runtime.dataset.canvasWebRuntime = "true";
  runtime.textContent = escapeClosingTag(
    buildCanvasWebRuntimeSource(address, presentation),
    "script"
  );
  const firstSourceScript = head.querySelector("script");
  if (firstSourceScript === null) {
    head.append(runtime);
  } else {
    firstSourceScript.before(runtime);
  }

  const defaults = parsed.createElement("style");
  defaults.dataset.canvasWebDefaults = "true";
  defaults.textContent = presentation === "widget"
    ? CANVAS_WEB_WIDGET_DEFAULT_STYLE
    : CANVAS_WEB_CARD_DEFAULT_STYLE;
  head.append(defaults);
  if (source.css.length > 0) {
    const style = parsed.createElement("style");
    style.dataset.canvasWebStyle = "true";
    style.textContent = escapeClosingTag(source.css, "style");
    head.append(style);
  }
  if (source.script !== undefined) {
    const script = parsed.createElement("script");
    script.type = "module";
    script.dataset.canvasWebScript = "true";
    script.textContent = escapeClosingTag(source.script, "script");
    parsed.body.append(script);
  }
  return `<!doctype html>\n${parsed.documentElement.outerHTML}`;
}

function buildCanvasWebRuntimeSource(
  address: CanvasWebRuntimeAddress,
  presentation: CanvasWebPresentation
): string {
  const encodedAddress = JSON.stringify(address);
  const encodedThemeProperties = JSON.stringify(
    CANVAS_WEB_THEME_PROPERTIES
  );
  const encodedWidget = JSON.stringify(presentation === "widget");
  return `(() => {
  "use strict";
  const address = ${encodedAddress};
  const themeProperties = ${encodedThemeProperties};
  const widget = ${encodedWidget};
  const handlers = new Map();
  const state = new Map();

  const validPort = (port) => typeof port === "string" && port.length > 0;
  const isJson = (value, seen = new Set()) => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);
    let valid;
    if (Array.isArray(value)) {
      valid = value.every((entry) => isJson(entry, seen));
    } else {
      const prototype = Object.getPrototypeOf(value);
      valid = (prototype === Object.prototype || prototype === null) &&
        Object.values(value).every((entry) => isJson(entry, seen));
    }
    seen.delete(value);
    return valid;
  };
  const addressed = (message) =>
    message &&
    typeof message === "object" &&
    message.channel === address.channel &&
    message.schema === address.schema &&
    message.nodeId === address.nodeId &&
    message.token === address.token;
  const post = (message) => window.parent.postMessage({
    channel: address.channel,
    schema: address.schema,
    nodeId: address.nodeId,
    token: address.token,
    ...message
  }, "*");
  const invoke = (port, handler, value, context) => {
    try {
      handler(value, context);
    } catch (error) {
      console.error(\`canvasWeb handler for "\${port}" failed:\`, error);
    }
  };
  const notify = (port, value, context) => {
    for (const handler of handlers.get(port) ?? []) {
      invoke(port, handler, value, context);
    }
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || !addressed(event.data)) return;
    const message = event.data;
    if (
      message.kind === "theme" &&
      message.theme &&
      (message.theme.colorScheme === "dark" || message.theme.colorScheme === "light") &&
      message.theme.properties &&
      typeof message.theme.properties === "object"
    ) {
      document.documentElement.dataset.canvasWebTheme = message.theme.colorScheme;
      document.documentElement.style.setProperty("--canvas-web-color-scheme", message.theme.colorScheme);
      document.documentElement.style.colorScheme = widget ? "normal" : message.theme.colorScheme;
      for (const property of themeProperties) {
        const value = message.theme.properties[property];
        if (typeof value !== "string") continue;
        if (value.length === 0) document.documentElement.style.removeProperty(property);
        else document.documentElement.style.setProperty(property, value);
      }
      return;
    }
    if (message.kind === "withdraw" && typeof message.routeId === "string") {
      state.delete(message.routeId);
      return;
    }
    if (
      message.kind !== "deliver" ||
      typeof message.routeId !== "string" ||
      typeof message.edgeId !== "string" ||
      !validPort(message.port) ||
      !message.source ||
      typeof message.source.nodeId !== "string" ||
      !validPort(message.source.port) ||
      (message.delivery !== "event" && message.delivery !== "state") ||
      typeof message.json !== "string"
    ) return;
    let value;
    try {
      value = JSON.parse(message.json);
    } catch {
      return;
    }
    if (!isJson(value)) return;
    const context = Object.freeze({
      edgeId: message.edgeId,
      delivery: message.delivery,
      source: Object.freeze({
        nodeId: message.source.nodeId,
        port: message.source.port
      })
    });
    if (message.delivery === "state") {
      state.set(message.routeId, { port: message.port, value, context });
    }
    notify(message.port, value, context);
  });

  const canvasWeb = Object.freeze({
    nodeId: address.nodeId,
    emit(port, value) {
      if (!validPort(port)) throw new TypeError("canvasWeb.emit port must be a non-empty string.");
      if (!isJson(value)) throw new TypeError("canvasWeb.emit value must be JSON.");
      post({ kind: "emit", port, json: JSON.stringify(value) });
    },
    on(port, handler) {
      if (!validPort(port)) throw new TypeError("canvasWeb.on port must be a non-empty string.");
      if (typeof handler !== "function") throw new TypeError("canvasWeb.on handler must be a function.");
      let listeners = handlers.get(port);
      if (!listeners) {
        listeners = new Set();
        handlers.set(port, listeners);
      }
      listeners.add(handler);
      for (const current of state.values()) {
        if (current.port === port) invoke(port, handler, current.value, current.context);
      }
      return () => {
        const current = handlers.get(port);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) handlers.delete(port);
      };
    }
  });
  Object.defineProperty(globalThis, "canvasWeb", {
    value: canvasWeb,
    enumerable: true,
    configurable: false,
    writable: false
  });

  const ready = () => post({ kind: "ready" });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ready, { once: true });
  } else {
    queueMicrotask(ready);
  }
})();`;
}

function escapeClosingTag(source: string, tag: "script" | "style"): string {
  return source.replace(
    new RegExp(`</${tag}`, "giu"),
    `<\\/${tag}`
  );
}

function applyTheme(
  root: HTMLElement,
  source: HTMLElement,
  presentation: CanvasWebPresentation
): void {
  const theme = readCanvasWebTheme(source);
  root.dataset.canvasWebTheme = theme.colorScheme;
  root.style.setProperty("--canvas-web-color-scheme", theme.colorScheme);
  root.style.colorScheme = presentation === "widget"
    ? "normal"
    : theme.colorScheme;
  for (const [property, value] of Object.entries(theme.properties)) {
    if (value.length === 0) {
      root.style.removeProperty(property);
    } else {
      root.style.setProperty(property, value);
    }
  }
}

function readCanvasWebTheme(source: HTMLElement): CanvasWebTheme {
  const view = source.ownerDocument.defaultView;
  const computed = view?.getComputedStyle(source);
  const properties = Object.fromEntries(
    CANVAS_WEB_THEME_PROPERTIES.map((property) => [
      property,
      computed?.getPropertyValue(property).trim() ?? ""
    ])
  );
  properties["--background-primary"] ||= "transparent";
  properties["--text-normal"] ||= "CanvasText";
  properties["--font-interface"] ||= "system-ui, sans-serif";
  return {
    colorScheme: source.ownerDocument.body.classList.contains("theme-dark")
      ? "dark"
      : "light",
    properties
  };
}

function compactTitle(value: string): string {
  const compact = value.replace(/\s+/gu, " ").trim();
  return compact.length === 0
    ? "Interactive Canvas web surface"
    : compact.slice(0, 120);
}
