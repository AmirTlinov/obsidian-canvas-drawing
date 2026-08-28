import { FileSystemAdapter, Platform, type App } from "obsidian";
import { retainNotebookVendor } from "../notebook/notebook-loader";

import type { NotebookVendorApi } from "../notebook/notebook-loader";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      crypto: require("node:crypto") as typeof import("node:crypto"),
      files: require("node:fs/promises") as typeof import("node:fs/promises"),
      module: require("node:module") as typeof import("node:module"),
      path: require("node:path") as typeof import("node:path")
    }
  : null;
if (nodeModules === null) {
  throw new Error("The notebook vendor cache is available on desktop only.");
}
const { createHash } = nodeModules.crypto;
const { access, readFile } = nodeModules.files;
const { createRequire } = nodeModules.module;
const { path } = nodeModules;

const NOTEBOOK_VENDOR_REQUIRE_KEY = Symbol.for(
  "obsidian-canvas-drawing.notebook-vendor-require"
);

const OBSIDIAN_RUNTIME_MODULES = Object.freeze([
  "obsidian",
  "@codemirror/autocomplete",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr"
]);

/**
 * Development installs keep the heavy notebook universe process-stable across
 * plugin reloads. Community installs fall back to the same code embedded in
 * main.js because their installer only delivers the three standard files.
 */
export async function desktopNotebookVendorLoader(
  app: App,
  pluginDirectory: string | undefined
): Promise<(() => NotebookVendorApi) | undefined> {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter) || pluginDirectory === undefined) {
    return undefined;
  }
  const vendorPath = path.join(
    adapter.getBasePath(),
    pluginDirectory,
    "notebook-vendor.cjs"
  );
  try {
    await access(vendorPath);
  } catch {
    return undefined;
  }
  const buildId = createHash("sha256")
    .update(await readFile(vendorPath))
    .digest("hex");
  return () => retainNotebookVendor(buildId, () => loadVendor(vendorPath));
}

function loadVendor(vendorPath: string): NotebookVendorApi {
  const registry = globalThis as typeof globalThis & {
    [key: symbol]: NodeJS.Require | undefined;
  };
  const previousRequire = registry[NOTEBOOK_VENDOR_REQUIRE_KEY];
  const nodeRequire = createRequire(vendorPath);
  const runtimeModules = new Map(
    OBSIDIAN_RUNTIME_MODULES.map((specifier) => [specifier, require(specifier)])
  );
  registry[NOTEBOOK_VENDOR_REQUIRE_KEY] = detachedVendorRequire(
    runtimeModules,
    nodeRequire
  );
  try {
    return nodeRequire(vendorPath) as NotebookVendorApi;
  } finally {
    if (previousRequire === undefined) {
      Reflect.deleteProperty(registry, NOTEBOOK_VENDOR_REQUIRE_KEY);
    } else {
      registry[NOTEBOOK_VENDOR_REQUIRE_KEY] = previousRequire;
    }
  }
}

function detachedVendorRequire(
  runtimeModules: ReadonlyMap<string, unknown>,
  nodeRequire: NodeJS.Require
): NodeJS.Require {
  // A global lexical parent keeps the process-stable vendor from retaining the
  // plugin-scoped Obsidian require closure and its unloaded plugin instance.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- A detached global function keeps the process vendor independent from the unloaded plugin closure.
  const create = globalThis.Function(
    "runtimeModules",
    "nodeRequire",
    `"use strict";
    return function canvasDrawingNotebookRequire(specifier) {
      return runtimeModules.has(specifier)
        ? runtimeModules.get(specifier)
        : nodeRequire(specifier);
    };`
  ) as (
    modules: ReadonlyMap<string, unknown>,
    fallback: NodeJS.Require
  ) => NodeJS.Require;
  return create(runtimeModules, nodeRequire);
}
