import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  assertObsidianRunning,
  beginQuietObsidianWindow
} from "./live-window.mjs";

const vault = process.env.CANVAS_DRAWING_DEV_VAULT_NAME ?? "Canvas Drawing Lab";
const vaultRoot =
  process.env.CANVAS_DRAWING_DEV_VAULT ??
  path.join(os.homedir(), "Documents", "Obsidian Vault", "Canvas Drawing Lab");
const fixture = "Canvas Web Routes Proof.canvas";
const fixturePath = path.join(vaultRoot, fixture);
const sourcePaths = {
  html: path.join(vaultRoot, "Demos/canvas-web-routes-proof.html"),
  css: path.join(vaultRoot, "Demos/styles/canvas-web-routes-proof.css"),
  asset: path.join(vaultRoot, "Demos/styles/assets/grid.svg"),
  script: path.join(vaultRoot, "Demos/canvas-web-routes-proof.ts")
};
const artifactDirectory = path.resolve("artifacts", "web");
const receiptPath = path.join(artifactDirectory, "receipt.json");
const screenshotPath = path.join(artifactDirectory, "routes.png");

assert.equal(vault, "Canvas Drawing Lab", "Web proof is restricted to Canvas Drawing Lab.");
assert.equal(
  path.basename(vaultRoot),
  "Canvas Drawing Lab",
  "Refusing to mutate a vault outside Canvas Drawing Lab."
);

const controlsId = "web-routes-controls";
const chartId = "web-routes-chart";
const storyId = "web-routes-story";
const chartEdgeId = "web-routes-control-chart";
const storyEdgeId = "web-routes-control-story";
const baseline = `${JSON.stringify(
  {
    nodes: [],
    edges: [],
    metadata: { version: "1.0-1.0", frontmatter: {} }
  },
  null,
  "\t"
)}\n`;
const nodes = [
  {
    id: controlsId,
    type: "text",
    text: "Interactive observation order",
    x: 0,
    y: 80,
    width: 420,
    height: 360,
    "canvas-web": {
      schema: 1,
      source: {
        kind: "inline",
        html: "<main><p class=eyebrow>OBSERVATION ORDER</p><h1>1,000,000 pixels / second</h1><input id=order type=range min=0 max=6 value=4><p id=preview>Waiting for the frame...</p></main>",
        css: "body{display:grid;min-height:100vh;place-items:center;background:linear-gradient(145deg,var(--background-primary),var(--background-secondary))}main{display:grid;width:min(82%,360px);gap:18px}h1,p{margin:0}.eyebrow{color:var(--interactive-accent);font-size:11px;font-weight:750;letter-spacing:.14em}input{width:100%;accent-color:var(--interactive-accent)}#preview{color:var(--text-muted)}",
        script: `const order=document.querySelector("#order");
const preview=document.querySelector("#preview");
const rates=[1,10,100,1000,1000000,30000000,60000000];
const publish=()=>{
  const value=Number(order.value);
  canvasWeb.emit("selection",{order:value,pixelsPerSecond:rates[value]});
  canvasWeb.emit("range",{from:0,to:value});
};
order.addEventListener("input",publish);
canvasWeb.on("preview",(value)=>{
  preview.textContent=\`Chart returned frame \${value.frame}\`;
  canvasWeb.emit("previewed",value);
});
publish();`,
        language: "javascript"
      }
    }
  },
  {
    id: chartId,
    type: "file",
    file: "Demos/canvas-web-routes-proof.html",
    x: 560,
    y: 0,
    width: 620,
    height: 500,
    "canvas-web": {
      schema: 1,
      source: {
        kind: "files",
        css: ["Demos/styles/canvas-web-routes-proof.css"],
        script: {
          file: "Demos/canvas-web-routes-proof.ts",
          language: "typescript"
        }
      }
    }
  },
  {
    id: storyId,
    type: "text",
    text: "Range closes into a story",
    x: 0,
    y: -300,
    width: 420,
    height: 260,
    "canvas-web": {
      schema: 1,
      source: {
        kind: "inline",
        html: "<main><p class=eyebrow>NEXT ORDER</p><h1 id=story>Waiting for frames</h1><p>Separate arrivals become one readable continuation.</p></main>",
        css: "body{display:grid;min-height:100vh;place-items:center;background:var(--background-primary)}main{display:grid;width:78%;gap:16px}h1,p{margin:0}.eyebrow{color:var(--interactive-accent);font-size:11px;font-weight:750;letter-spacing:.14em}main>p:last-child{color:var(--text-muted)}",
        script: `const story=document.querySelector("#story");
canvasWeb.on("range",(value)=>{
  story.textContent=\`Orders 0-\${value.to} now read as one history\`;
  canvasWeb.emit("narrated",value);
});`,
        language: "javascript"
      }
    }
  }
];
const edges = [
  {
    id: chartEdgeId,
    fromNode: controlsId,
    fromSide: "right",
    toNode: chartId,
    toSide: "left",
    toEnd: "arrow",
    label: "selection becomes frame",
    "canvas-web": {
      schema: 1,
      routes: [
        {
          source: { end: "from", port: "selection" },
          target: { end: "to", port: "filter" },
          delivery: "state"
        },
        {
          source: { end: "to", port: "hover" },
          target: { end: "from", port: "preview" },
          delivery: "event"
        }
      ]
    }
  },
  {
    id: storyEdgeId,
    fromNode: controlsId,
    fromSide: "right",
    toNode: storyId,
    toSide: "left",
    toEnd: "arrow",
    label: "range becomes story",
    "canvas-web": {
      schema: 1,
      routes: [
        {
          source: { end: "from", port: "range" },
          target: { end: "to", port: "range" },
          delivery: "state"
        }
      ]
    }
  }
];

const paths = [fixturePath, ...Object.values(sourcePaths)];
const backups = new Map();
for (const target of paths) backups.set(target, await readOptional(target));
await mkdir(path.dirname(sourcePaths.html), { recursive: true });
await mkdir(path.dirname(sourcePaths.asset), { recursive: true });
await mkdir(artifactDirectory, { recursive: true });
await writeFile(fixturePath, baseline);
await writeFile(
  sourcePaths.html,
  "<!doctype html><html><head><meta charset=utf-8><title>Frame closure</title></head><body><main><p class=eyebrow>FRAME CLOSURE</p><h1 id=title>Waiting for an order</h1><div id=pixels></div><p id=detail>Separate pixels</p></main></body></html>\n"
);
await writeFile(sourcePaths.css, chartCss());
await writeFile(
  sourcePaths.asset,
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="3" cy="3" r="1" fill="#8b5cf6" fill-opacity=".22"/></svg>\n'
);
await writeFile(sourcePaths.script, chartScript(1));

const result = {
  ok: false,
  vault,
  fixture,
  startedAt: new Date().toISOString(),
  ids: {
    nodes: [controlsId, chartId, storyId],
    edges: [chartEdgeId, storyEdgeId]
  }
};
let failure;
let debuggerAttached = false;
let quietWindow;
let originalThemeDark = null;

function obsidian(...arguments_) {
  return execFileSync("obsidian", [`vault=${vault}`, ...arguments_], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024
  }).trim();
}

function parseEval(output) {
  const raw = output.startsWith("=>") ? output.slice(2).trim() : output.trim();
  const outer = JSON.parse(raw);
  return typeof outer === "string" ? JSON.parse(outer) : outer;
}

function evaluateJson(body) {
  const code = `(async()=>JSON.stringify(await(async()=>{${body}})()))()`;
  return parseEval(obsidian("eval", `code=${code}`));
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function installMessageRecorder() {
  return evaluateJson(`
    if (window.__canvasWebProofListener) {
      window.removeEventListener("message", window.__canvasWebProofListener, true);
    }
    window.__canvasWebProofMessages = [];
    window.__canvasWebProofListener = (event) => {
      const message = event.data;
      if (!message || message.channel !== "canvas-web" || message.schema !== 1) return;
      let value = null;
      if (typeof message.json === "string") {
        try { value = JSON.parse(message.json); } catch {}
      }
      window.__canvasWebProofMessages.push({
        kind: message.kind,
        nodeId: message.nodeId,
        port: message.port ?? null,
        value
      });
      if (window.__canvasWebProofMessages.length > 500) {
        window.__canvasWebProofMessages.shift();
      }
    };
    window.addEventListener("message", window.__canvasWebProofListener, true);
    return { installed: true };
  `);
}

function liveState() {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) return { available: false };
    const data = canvas.getData();
    const surfaces = [...canvas.canvasEl.querySelectorAll(".canvas-web")];
    return {
      available: true,
      hostOk: plugin.getHostDiagnostics().ok,
      nodeIds: data.nodes.map((node) => node.id),
      edges: data.edges.map((edge) => ({
        id: edge.id,
        routes: edge["canvas-web"]?.routes ?? []
      })),
      surfaces: surfaces.map((surface) => ({
        nodeId: surface.dataset.canvasWebNode,
        state: surface.dataset.state,
        connected: surface.isConnected,
        sandbox: surface.querySelector("iframe")?.getAttribute("sandbox") ?? null
      })),
      history: {
        current: canvas.history.current,
        length: canvas.history.data.length
      },
      messages: structuredClone(window.__canvasWebProofMessages ?? [])
    };
  `);
}

async function waitFor(predicate, description, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let value = null;
  while (Date.now() < deadline) {
    value = liveState();
    if (predicate(value)) return value;
    await delay(100);
  }
  throw new Error(`${description}: ${JSON.stringify(value)}`);
}

function applyCanvasPatch() {
  const patch = [
    "*** Begin Patch",
    `*** Update File: ${fixturePath}`,
    "@@",
    '-\t"nodes": [],',
    '-\t"edges": [],',
    `+\t"nodes": ${JSON.stringify(nodes)},`,
    `+\t"edges": ${JSON.stringify(edges)},`,
    "*** End Patch",
    ""
  ].join("\n");
  const output = execFileSync("apply_patch", [], {
    input: patch,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"]
  }).trim();
  return { patch, output };
}

function revealWebNodes() {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!leaf || !canvas) throw new Error("Canvas web proof is unavailable");
    const nodes = ${JSON.stringify([controlsId, chartId, storyId])}
      .map((id) => canvas.nodes.get(id));
    if (nodes.some((node) => !node)) {
      throw new Error("One or more Canvas web cards are unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    canvas.selectAll(new Set(nodes));
    canvas.zoomToSelection();
    return { nodeIds: nodes.map((node) => node.id), requested: true };
  `);
}

function setProofTheme(dark) {
  return evaluateJson(`
    document.body.classList.toggle("theme-dark", ${String(dark)});
    document.body.classList.toggle("theme-light", ${String(!dark)});
    app.workspace.trigger("css-change");
    return { dark: document.body.classList.contains("theme-dark") };
  `);
}

async function invokeNativeUndo() {
  const invoked = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!leaf || !canvas) throw new Error("Target Canvas is unavailable");
    await app.workspace.revealLeaf(leaf);
    canvas.wrapperEl?.focus?.();
    const before = canvas.history.current;
    const event = new KeyboardEvent("keydown", {
      key: "z", code: "KeyZ", metaKey: true, bubbles: true, cancelable: true
    });
    Object.defineProperty(event, "which", { value: 90 });
    Object.defineProperty(event, "targetNode", { value: canvas.wrapperEl });
    app.keymap.onKeyEvent(event);
    return { before, defaultPrevented: event.defaultPrevented };
  `);
  const undone = await waitFor(
    (state) =>
      state.history.current === invoked.before - 1 &&
      state.nodeIds.length === 0 &&
      state.edges.length === 0 &&
      state.surfaces.length === 0,
    "Native Cmd+Z did not restore the route-free Canvas",
    4_000
  );
  return {
    before: invoked.before,
    after: undone.history.current,
    shortcut: "Cmd+Z",
    keymapAccepted: invoked.defaultPrevented,
    state: undone
  };
}

assertObsidianRunning();

try {
  obsidian("dev:debug", "on");
  debuggerAttached = true;
  quietWindow = beginQuietObsidianWindow(evaluateJson, "web");
  obsidian("dev:errors", "clear");
  obsidian("dev:console", "clear");
  obsidian("open", `path=${fixture}`);
  obsidian("plugin:reload", "id=canvas-drawing");
  await delay(800);
  installMessageRecorder();

  const before = liveState();
  assert.equal(before.available, true, "Canvas web proof host is unavailable.");
  assert.equal(before.hostOk, true, "Canvas web proof host is not ready.");
  assert.deepEqual(before.nodeIds, []);
  assert.deepEqual(before.edges, []);

  const appliedPatch = applyCanvasPatch();
  const adopted = await waitFor(
    (state) =>
      state.nodeIds.length === 3 &&
      state.edges.length === 2 &&
      state.history.current === before.history.current + 1,
    "Patched Canvas did not adopt the web nodes and routes"
  );
  const reveal = revealWebNodes();
  const connected = await waitFor(
    (state) =>
      state.history.current === adopted.history.current &&
      state.nodeIds.length === 3 &&
      state.edges.length === 2 &&
      state.surfaces.length === 3 &&
      state.surfaces.every(
        (surface) =>
          surface.connected &&
          surface.state === "ready" &&
          surface.sandbox === "allow-scripts"
      ) &&
      hasEmission(state, chartId, "applied", (value) => value?.generation === 1) &&
      hasEmission(state, storyId, "narrated") &&
      hasEmission(state, controlsId, "previewed") &&
      state.history.current === before.history.current + 1,
    "Patched Canvas did not form the three-surface routed interface"
  );
  assert.deepEqual(
    connected.edges.map((edge) => edge.routes.length).sort(),
    [1, 2]
  );
  assert.equal(
    connected.messages.find(
      (message) =>
        message.kind === "emit" &&
        message.nodeId === chartId &&
        message.port === "applied"
    )?.value?.pixelDisplay,
    "grid",
    "The file-backed stylesheet did not style the chart."
  );
  assert.match(
    connected.messages.find(
      (message) =>
        message.kind === "emit" &&
        message.nodeId === chartId &&
        message.port === "applied"
    )?.value?.assetBackground ?? "",
    /Demos\/styles\/assets\/grid\.svg/u,
    "A CSS url() did not resolve from the stylesheet's own directory."
  );
  const beforeReloadCounts = messageCounts(connected.messages);
  const historyBeforeReload = connected.history.current;

  await writeFile(sourcePaths.script, chartScript(2));
  const reloaded = await waitFor(
    (state) =>
      hasEmission(state, chartId, "applied", (value) => value?.generation === 2) &&
      state.history.current === historyBeforeReload,
    "Chart hot reload did not receive replayed state"
  );
  const afterReloadCounts = messageCounts(reloaded.messages);
  assert.equal(
    afterReloadCounts[`${controlsId}:selection`],
    beforeReloadCounts[`${controlsId}:selection`],
    "State replay must not depend on controls emitting again."
  );
  assert.equal(
    afterReloadCounts[`${controlsId}:ready`],
    beforeReloadCounts[`${controlsId}:ready`],
    "Chart source edit must not reload controls."
  );
  assert.equal(
    afterReloadCounts[`${storyId}:ready`],
    beforeReloadCounts[`${storyId}:ready`],
    "Chart source edit must not reload the narrative."
  );
  assert.equal(
    afterReloadCounts[`${chartId}:ready`],
    (beforeReloadCounts[`${chartId}:ready`] ?? 0) + 1,
    "Chart source edit must reload exactly the chart surface."
  );

  const beforeAssetCounts = afterReloadCounts;
  await writeFile(
    sourcePaths.asset,
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="2" fill="#8b5cf6" fill-opacity=".3"/></svg>\n'
  );
  const assetReloaded = await waitFor(
    (state) => {
      const counts = messageCounts(state.messages);
      return (
        counts[`${chartId}:ready`] ===
          (beforeAssetCounts[`${chartId}:ready`] ?? 0) + 1 &&
        state.history.current === historyBeforeReload
      );
    },
    "A CSS asset edit did not reload its dependent surface"
  );
  const afterAssetCounts = messageCounts(assetReloaded.messages);
  assert.equal(
    afterAssetCounts[`${controlsId}:ready`],
    beforeAssetCounts[`${controlsId}:ready`],
    "CSS asset edit must not reload controls."
  );
  assert.equal(
    afterAssetCounts[`${storyId}:ready`],
    beforeAssetCounts[`${storyId}:ready`],
    "CSS asset edit must not reload the narrative."
  );

  originalThemeDark = evaluateJson(`
    return document.body.classList.contains("theme-dark");
  `);
  const targetTheme = originalThemeDark ? "light" : "dark";
  setProofTheme(!originalThemeDark);
  const themeChanged = await waitFor(
    (state) =>
      hasEmission(
        state,
        chartId,
        "theme",
        (value) => value?.scheme === targetTheme
      ) &&
      state.history.current === historyBeforeReload,
    "A live web surface did not adopt the changed Obsidian theme"
  );
  const themeCounts = messageCounts(themeChanged.messages);
  assert.equal(
    themeCounts[`${chartId}:ready`],
    afterAssetCounts[`${chartId}:ready`],
    "Theme changes must not reload the web surface."
  );
  setProofTheme(originalThemeDark);
  const originalTheme = originalThemeDark ? "dark" : "light";
  const themeRestored = await waitFor(
    (state) =>
      hasEmission(
        state,
        chartId,
        "theme",
        (value) => value?.scheme === originalTheme
      ),
    "The original Obsidian theme did not return to the web surface"
  );
  originalThemeDark = null;

  obsidian("dev:screenshot", `path=${screenshotPath}`);
  const undo = await invokeNativeUndo();
  const errors = obsidian("dev:errors");
  const consoleErrors = obsidian("dev:console", "level=error");
  const consoleWarnings = obsidian("dev:console", "level=warn");
  assert.match(errors, /No errors/i, `Obsidian developer errors:\n${errors}`);
  assert.match(
    consoleErrors,
    /No (console )?messages/i,
    `Obsidian console errors:\n${consoleErrors}`
  );
  assert.doesNotMatch(
    consoleWarnings,
    /Yjs was already imported/i,
    `Obsidian loaded a second Yjs constructor universe:\n${consoleWarnings}`
  );

  result.patch = {
    diff: appliedPatch.patch,
    output: appliedPatch.output,
    oneCanvasWrite: true
  };
  result.reveal = reveal;
  result.connected = connected;
  result.hotReload = {
    beforeCounts: beforeReloadCounts,
    afterCounts: afterReloadCounts,
    state: reloaded,
    asset: {
      beforeCounts: beforeAssetCounts,
      afterCounts: afterAssetCounts,
      state: assetReloaded
    }
  };
  result.theme = {
    changedTo: targetTheme,
    noSurfaceReload: true,
    restoredTo: originalTheme,
    state: themeRestored
  };
  result.undo = undo;
  result.developerOutput = { errors, consoleErrors, consoleWarnings };
  result.screenshot = screenshotPath;
  result.ok = true;
} catch (error) {
  failure = error;
  result.failure = {
    name: error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined
  };
} finally {
  try {
    if (originalThemeDark !== null) {
      setProofTheme(originalThemeDark);
      originalThemeDark = null;
    }
    evaluateJson(`
      if (window.__canvasWebProofListener) {
        window.removeEventListener("message", window.__canvasWebProofListener, true);
      }
      delete window.__canvasWebProofListener;
      delete window.__canvasWebProofMessages;
      for (const leaf of app.workspace.getLeavesOfType("canvas")) {
        if (leaf.view?.file?.path === ${JSON.stringify(fixture)}) leaf.detach();
      }
      return { detached: true };
    `);
  } catch {
    // Filesystem restoration below remains authoritative.
  }
  await delay(300);
  for (const [target, contents] of backups) {
    if (contents === null) {
      await rm(target, { force: true });
    } else {
      await writeFile(target, contents);
    }
  }
  if (debuggerAttached) {
    try {
      obsidian("dev:debug", "off");
    } catch {
      // Receipt and exact file restoration are already complete.
    }
  }
  if (quietWindow !== undefined) {
    try {
      result.quietWindow = quietWindow.finish();
    } catch (error) {
      result.ok = false;
      result.quietWindowFailure = {
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error)
      };
      failure ??= error;
    }
  }
  result.finishedAt = new Date().toISOString();
  await writeFile(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
}

if (failure !== undefined) throw failure;

console.log(`Canvas web routes verified: ${fixture}`);
console.log(`Receipt: ${receiptPath}`);
console.log(`Screenshot: ${screenshotPath}`);

function chartCss() {
  return `body{display:grid;min-height:100vh;place-items:center;background:radial-gradient(circle at 80% 15%,color-mix(in srgb,var(--interactive-accent) 18%,transparent),transparent 42%),var(--background-primary)}main{display:grid;width:84%;gap:18px;background-image:url("./assets/grid.svg")}.eyebrow,h1,#detail{margin:0}.eyebrow{color:var(--interactive-accent);font-size:11px;font-weight:750;letter-spacing:.14em}#pixels{display:grid;grid-template-columns:repeat(16,1fr);gap:4px;min-height:170px}#pixels span{border-radius:3px;background:var(--background-modifier-border)}#pixels span.active{background:var(--interactive-accent)}#detail{color:var(--text-muted)}\n`;
}

function chartScript(generation) {
  return `const title=document.querySelector<HTMLElement>("#title")!;
const pixels=document.querySelector<HTMLElement>("#pixels")!;
const detail=document.querySelector<HTMLElement>("#detail")!;
new MutationObserver(()=>canvasWeb.emit("theme",{
  scheme:document.documentElement.style.colorScheme
})).observe(document.documentElement,{attributes:true,attributeFilter:["style"]});
for(let index:number=0;index<128;index+=1){pixels.append(document.createElement("span"));}
canvasWeb.on("filter",(value:any)=>{
  const order:number=Number(value.order);
  title.textContent=order>=4?"One complete frame":"Separate pixel arrivals";
  detail.textContent=\`Order \${order}: \${Number(value.pixelsPerSecond).toLocaleString()} pixels / second\`;
  const active:number=Math.round(((order+1)/7)*pixels.children.length);
  [...pixels.children].forEach((pixel,index)=>pixel.classList.toggle("active",index<active));
  canvasWeb.emit("applied",{
    generation:${String(generation)},
    order,
    pixelDisplay:getComputedStyle(pixels).display,
    assetBackground:getComputedStyle(document.querySelector("main")).backgroundImage
  });
  setTimeout(()=>canvasWeb.emit("hover",{frame:order*30}),250);
});\n`;
}

function hasEmission(state, nodeId, port, predicate = () => true) {
  return state.messages.some(
    (message) =>
      message.kind === "emit" &&
      message.nodeId === nodeId &&
      message.port === port &&
      predicate(message.value)
  );
}

function messageCounts(messages) {
  const counts = {};
  for (const message of messages) {
    const key = `${message.nodeId}:${message.kind === "ready" ? "ready" : message.port}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function readOptional(target) {
  try {
    return await readFile(target, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return null;
    throw error;
  }
}
