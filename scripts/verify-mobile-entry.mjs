import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const nodeRequire = createRequire(import.meta.url);
const packageRequires = [
  nodeRequire,
  createRequire(import.meta.resolve("@codemirror/commands")),
  createRequire(import.meta.resolve("@codemirror/lang-markdown")),
  createRequire(import.meta.resolve("@codemirror/lang-python"))
];
function requireRuntimePackage(specifier) {
  for (const candidate of packageRequires) {
    try {
      return candidate(specifier);
    } catch (error) {
      if (error?.code !== "MODULE_NOT_FOUND") {
        throw error;
      }
    }
  }
  throw new Error(`Missing runtime package ${specifier}.`);
}

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "app://obsidian.md"
});
const emptyGradient = () => ({ addColorStop() {} });
const canvasContext = new Proxy(
  {
    measureText: (value) => ({ width: String(value).length * 7 }),
    createImageData: () => ({
      data: new Uint8ClampedArray(4),
      width: 1,
      height: 1
    }),
    getImageData: () => ({
      data: new Uint8ClampedArray(4),
      width: 1,
      height: 1
    }),
    createLinearGradient: emptyGradient,
    createRadialGradient: emptyGradient,
    createPattern: () => null
  },
  {
    get(target, property) {
      return property in target ? target[property] : () => undefined;
    },
    set() {
      return true;
    }
  }
);
dom.window.HTMLCanvasElement.prototype.getContext = () => canvasContext;
dom.window.URL.createObjectURL = () => "blob:mobile-entry";
dom.window.URL.revokeObjectURL = () => undefined;
Object.defineProperty(dom.window.navigator, "clipboard", {
  configurable: true,
  value: {
    readText: () => Promise.resolve(""),
    writeText: () => Promise.resolve()
  }
});
dom.window.requestAnimationFrame = (callback) =>
  setTimeout(() => callback(Date.now()), 0);
dom.window.cancelAnimationFrame = (handle) => clearTimeout(handle);
dom.window.matchMedia = () => ({
  matches: false,
  media: "",
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent() {
    return true;
  }
});
const source = await readFile(new URL("../main.js", import.meta.url), "utf8");
const manifest = JSON.parse(
  await readFile(new URL("../manifest.json", import.meta.url), "utf8")
);
const requested = [];
const registered = { views: [], commands: [], extensions: [], cleanups: [] };
const eventRef = Object.freeze({});

class EmptyElement {
  empty() {}
  createEl() { return new EmptyElement(); }
}
class Plugin {
  app = createApp();
  manifest = { id: manifest.id, version: manifest.version };
  registerView(type) { registered.views.push(type); }
  registerExtensions(values, type) { registered.extensions.push([values, type]); }
  addCommand(command) { registered.commands.push(command.id); }
  addSettingTab() {}
  register(cleanup) { registered.cleanups.push(cleanup); }
  loadData() { return Promise.resolve(null); }
  saveData() { return Promise.resolve(); }
}
class ItemView {}
class FileView extends ItemView {}
class Notice {}
class Modal {
  constructor(app) {
    this.app = app;
    this.contentEl = new EmptyElement();
  }
  open() {}
  close() {}
  setTitle() { return this; }
}
class PluginSettingTab {
  constructor() { this.containerEl = new EmptyElement(); }
}
class Setting {
  setName() { return this; }
  setDesc() { return this; }
  setHeading() { return this; }
  addToggle() { return this; }
  addButton() { return this; }
}
class Component {}
class TFile {}
class TFolder {}
class FileSystemAdapter {}
class DragEvent extends Event {}
class WebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  CONNECTING = 0;
  OPEN = 1;
  CLOSING = 2;
  CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  url = "";
  send() {}
  close() {}
}

function createApp() {
  const workspace = {
    on: () => eventRef,
    offref: () => undefined,
    onLayoutReady: (callback) => callback(),
    getLeavesOfType: () => [],
    getMostRecentLeaf: () => null,
    getActiveFile: () => null,
    detachLeavesOfType: () => undefined,
    ensureSideLeaf: () => Promise.resolve({ view: {} }),
    revealLeaf: () => Promise.resolve()
  };
  const vault = {
    adapter: {},
    on: () => eventRef,
    offref: () => undefined,
    getAbstractFileByPath: () => null,
    getResourcePath: () => "app://vault/file",
    cachedRead: () => Promise.resolve("")
  };
  return {
    isMobile: false,
    workspace,
    vault,
    secretStorage: {
      getSecret: () => null,
      setSecret: () => undefined,
      listSecrets: () => []
    }
  };
}

const obsidian = {
  Component,
  FileSystemAdapter,
  FileView,
  ItemView,
  MarkdownRenderer: { render: () => Promise.resolve() },
  Modal,
  Notice,
  Platform: {
    isDesktopApp: false,
    isMobileApp: true,
    isIosApp: true,
    isAndroidApp: false
  },
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  requestUrl: () => Promise.reject(new Error("unexpected request")),
  setIcon: () => undefined
};

const module = { exports: {} };
const context = vm.createContext({
  module,
  exports: module.exports,
  console,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  Blob,
  File,
  Event,
  EventTarget,
  MessageEvent,
  WebSocket,
  Headers,
  Request,
  Response,
  crypto: webcrypto,
  btoa,
  atob,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  requestAnimationFrame: dom.window.requestAnimationFrame,
  cancelAnimationFrame: dom.window.cancelAnimationFrame,
  window: dom.window,
  self: dom.window,
  document: dom.window.document,
  navigator: {
    platform: "iPad",
    userAgent: "Mobile Safari",
    clipboard: {
      readText: () => Promise.resolve(""),
      writeText: () => Promise.resolve()
    }
  },
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  Document: dom.window.Document,
  DocumentFragment: dom.window.DocumentFragment,
  ShadowRoot: dom.window.ShadowRoot,
  CustomEvent: dom.window.CustomEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  MouseEvent: dom.window.MouseEvent,
  FocusEvent: dom.window.FocusEvent,
  DragEvent,
  customElements: dom.window.customElements,
  performance: dom.window.performance,
  HTMLCanvasElement: dom.window.HTMLCanvasElement,
  HTMLImageElement: dom.window.HTMLImageElement,
  SVGElement: dom.window.SVGElement,
  CSSStyleSheet: dom.window.CSSStyleSheet,
  Node: dom.window.Node,
  DOMParser: dom.window.DOMParser,
  XMLSerializer: dom.window.XMLSerializer,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  open: () => null,
  WeakRef,
  require(specifier) {
    requested.push(specifier);
    if (specifier === "obsidian") {
      return obsidian;
    }
    if (
      specifier.startsWith("@codemirror/") ||
      specifier.startsWith("@lezer/")
    ) {
      return requireRuntimePackage(specifier);
    }
    throw new Error(`Mobile entry requested ${specifier}.`);
  }
});

new vm.Script(source, { filename: "main.js" }).runInContext(context);
const exported = module.exports;
const PluginClass = exported.default ?? exported;
assert.equal(typeof PluginClass, "function");
const plugin = new PluginClass();
await plugin.onload();
await plugin.notebookLoader.load();

assert.equal(requested.includes("electron"), false);
assert.equal(requested.some((name) => name.startsWith("node:")), false);
assert(registered.views.includes("canvas-drawing-agent"));
assert(registered.commands.includes("open-codex-chat"));
assert(registered.commands.includes("tool-pen"));
assert.deepEqual(
  [...registered.views].sort(),
  ["canvas-drawing-agent", "canvas-drawing-notebook"]
);

for (const cleanup of registered.cleanups.reverse()) {
  cleanup();
}

console.log(JSON.stringify({
  ok: true,
  views: registered.views,
  commandCount: registered.commands.length,
  runtimeModules: [...new Set(requested)]
}));
