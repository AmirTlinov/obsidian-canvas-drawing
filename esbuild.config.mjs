import esbuild from "esbuild";
import process from "node:process";
import { stat } from "node:fs/promises";

const production = process.argv[2] === "production";

const external = [
  "obsidian",
  "electron",
  "@codemirror/autocomplete",
  "@codemirror/collab",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr",
  "node:*"
];

const shared = {
  bundle: true,
  platform: "node",
  loader: {
    ".svg": "text"
  },
  external,
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  legalComments: "none",
  minify: production,
  sourcemap: production ? false : "inline",
  treeShaking: true
};

const mainContext = await esbuild.context({
  ...shared,
  platform: "browser",
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  banner: {
    js: "var process = globalThis.process ?? { argv: [], env: {}, versions: {} };"
  }
});
const notebookVendorContext = await esbuild.context({
  ...shared,
  entryPoints: ["src/notebook/notebook-vendor-entry.ts"],
  outfile: "notebook-vendor.cjs",
  banner: {
    js: `require = globalThis[Symbol.for("obsidian-canvas-drawing.notebook-vendor-require")] ?? require;`
  }
});
if (production) {
  await Promise.all([mainContext.rebuild(), notebookVendorContext.rebuild()]);
  const mainBytes = (await stat("main.js")).size;
  if (mainBytes > 8_500_000) {
    throw new Error(
      `main.js is ${String(mainBytes)} bytes; the 8.5 MB release budget was exceeded.`
    );
  }
  await Promise.all([mainContext.dispose(), notebookVendorContext.dispose()]);
} else {
  await Promise.all([mainContext.watch(), notebookVendorContext.watch()]);
  console.log("Watching the Canvas Drawing Community bundle...");
}
