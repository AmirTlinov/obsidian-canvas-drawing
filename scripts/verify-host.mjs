import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertObsidianRunning,
  beginQuietObsidianWindow
} from "./live-window.mjs";

const vault = process.env.CANVAS_DRAWING_DEV_VAULT_NAME ?? "Canvas Drawing Lab";
const fixture = "Canvas Drawing Lab.canvas";
const artifactDir = path.resolve("artifacts", "host");
const screenshotPath = path.join(artifactDir, "host.png");
const receiptPath = path.join(artifactDir, "receipt.json");
const obsidianCommandTimeoutMs = 30_000;

assert.equal(
  vault,
  "Canvas Drawing Lab",
  "Host proof is restricted to the Canvas Drawing Lab vault."
);
await mkdir(artifactDir, { recursive: true });
assertObsidianRunning();

function obsidian(...args) {
  return execFileSync("obsidian", [`vault=${vault}`, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    timeout: obsidianCommandTimeoutMs,
    killSignal: "SIGKILL"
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

function cdp(method, params = {}) {
  const response = JSON.parse(
    obsidian(
      "dev:cdp",
      `method=${method}`,
      `params=${JSON.stringify(params)}`
    )
  );
  if (response.error !== undefined) {
    throw new Error(`Obsidian CDP ${method} failed: ${JSON.stringify(response.error)}`);
  }
  return response;
}

function sameZoom(left, right, tolerance = 1e-6) {
  return (
    Math.abs(left.width - right.width) <= tolerance &&
    Math.abs(left.height - right.height) <= tolerance
  );
}

function viewportMoved(left, right, tolerance = 0.1) {
  return (
    Math.abs(left.x - right.x) > tolerance ||
    Math.abs(left.y - right.y) > tolerance
  );
}

function assertCleanDeveloperOutput(errors, consoleErrors, consoleWarnings) {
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
}

obsidian("dev:debug", "on");
const quietWindow = beginQuietObsidianWindow(evaluateJson, "host");
obsidian("dev:errors", "clear");
obsidian("dev:console", "clear");
obsidian("open", `path=${fixture}`);
obsidian("plugin:reload", "id=canvas-drawing");
const windowState = quietWindow.state;
assert.equal(
  windowState.backgroundThrottling,
  false,
  "The background Lab renderer remained throttled."
);

const probe = evaluateJson(`
  const plugin = app.plugins.getPlugin("canvas-drawing");
  const advanced = app.plugins.getPlugin("advanced-canvas");
  const leaf = app.workspace.getMostRecentLeaf();
  const canvas = leaf?.view?.canvas;
  if (!plugin || !canvas) throw new Error("Canvas Drawing host is unavailable");

  const observed = [];
  const ref = app.workspace.on(
    "advanced-canvas:data-requested",
    (candidate) => {
      if (candidate === canvas) observed.push("advanced-canvas:data-requested");
    }
  );
  const data = canvas.getData();
  app.workspace.offref(ref);

  const session = [...plugin.sessions.values()]
    .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
  if (!session) throw new Error("Live CanvasSession was not created");
  const client = {
    x: canvas.canvasRect.left + canvas.canvasRect.width / 2,
    y: canvas.canvasRect.top + canvas.canvasRect.height / 2
  };
  const nativeWorld = canvas.posFromClient(client);
  const hostWorld = session.host.clientToWorld(client);
  const viewportImage = await session.host.captureViewportImage();
  const planes = [...canvas.canvasEl.querySelectorAll(
    ":scope > svg.canvas-drawing-plane"
  )];

  return {
    host: plugin.getHostDiagnostics(),
    session: plugin.getSessionDiagnostics(),
    advancedCanvasVersion: advanced?.manifest?.version ?? null,
    file: leaf.view.file?.path ?? null,
    metadataVersion: data.metadata?.version ?? null,
    observed,
    methods: {
      getData: typeof canvas.getData,
      importData: typeof canvas.importData,
      pushHistory: typeof canvas.pushHistory,
      requestSave: typeof canvas.requestSave,
      posFromClient: typeof canvas.posFromClient,
      hitTestNode: typeof canvas.hitTestNode,
      getViewportBBox: typeof canvas.getViewportBBox
    },
    collections: {
      nodes: canvas.nodes instanceof Map,
      edges: canvas.edges instanceof Map,
      selection: canvas.selection instanceof Set,
      history:
        Number.isSafeInteger(canvas.history?.current) &&
        Array.isArray(canvas.history?.data) &&
        canvas.history.data[canvas.history.current] !== undefined
    },
    coordinates: {
      nativeWorld,
      hostWorld,
      viewport: session.host.getViewportBounds()
    },
    viewportImage: viewportImage === null ? null : {
      pixelWidth: viewportImage.pixelWidth,
      pixelHeight: viewportImage.pixelHeight,
      viewport: viewportImage.viewport,
      bytes: viewportImage.png.byteLength,
      signature: [...viewportImage.png.slice(0, 8)]
    },
    planes: planes.map((plane) => ({
      plane: plane.dataset.canvasDrawingPlane,
      parentIsWorld: plane.parentElement === canvas.canvasEl,
      connected: plane.isConnected
    })),
    notebookFeatureLoaded: plugin.notebooks?.peek?.() !== null
  };
`);

assert.equal(probe.host.ok, true, JSON.stringify(probe.host));
assert.equal(probe.host.activeHostCount, 1);
assert.equal(probe.host.activeHost?.target.obsidian, "1.12.7");
assert.equal(probe.host.activeHost?.target.advancedCanvas, "6.5.0");
assert.equal(probe.advancedCanvasVersion, "6.5.0");
assert.equal(probe.file, fixture);
assert.equal(probe.metadataVersion, "1.0-1.0");
assert.deepEqual(probe.observed, ["advanced-canvas:data-requested"]);
assert.deepEqual(Object.values(probe.methods), Array(7).fill("function"));
assert.deepEqual(probe.collections, {
  nodes: true,
  edges: true,
  selection: true,
  history: true
});
assert.deepEqual(
  probe.coordinates.hostWorld,
  probe.coordinates.nativeWorld,
  "CanvasHost must delegate client-to-world conversion to native Canvas."
);
assert.deepEqual(
  probe.viewportImage?.signature,
  [137, 80, 78, 71, 13, 10, 26, 10],
  "CanvasHost must return a real PNG of the live Canvas viewport."
);
assert.equal((probe.viewportImage?.pixelWidth ?? 0) > 0, true);
assert.equal((probe.viewportImage?.pixelHeight ?? 0) > 0, true);
assert.equal((probe.viewportImage?.bytes ?? 0) > 8, true);
assert.deepEqual(
  probe.viewportImage?.viewport,
  probe.coordinates.viewport,
  "The captured pixels and reported Canvas viewport must describe one sample."
);
assert.deepEqual(
  probe.planes.map((plane) => plane.plane).sort(),
  ["background", "foreground"]
);
assert.equal(
  probe.planes.every((plane) => plane.parentIsWorld && plane.connected),
  true
);
assert.equal(probe.session.active, fixture);
assert.equal(probe.session.sessions.length, 1);
assert.equal(
  probe.notebookFeatureLoaded,
  false,
  "An ordinary Canvas eagerly loaded the notebook feature."
);

const gestureStart = evaluateJson(`
  const plugin = app.plugins.getPlugin("canvas-drawing");
  const leaf = app.workspace.getLeavesOfType("canvas")
    .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
  const canvas = leaf?.view?.canvas;
  const session = [...(plugin?.sessions?.values?.() ?? [])]
    .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
  if (!canvas || !session) throw new Error("Gesture proof Canvas is unavailable");
  const rect = session.host.interactionElement().getBoundingClientRect();
  const candidates = [
    [0.5, 0.5], [0.25, 0.5], [0.75, 0.5],
    [0.5, 0.25], [0.5, 0.75], [0.2, 0.2], [0.8, 0.8]
  ];
  const client = candidates
    .map(([x, y]) => ({ x: rect.left + rect.width * x, y: rect.top + rect.height * y }))
    .find((point) => {
      const target = document.elementFromPoint(point.x, point.y);
      return target instanceof Element &&
        target.closest(".canvas-node") === null &&
        target.closest(".canvas-drawing-toolbar, .canvas-drawing-inspector") === null;
    });
  if (!client) throw new Error("No blank Canvas point is available for gesture proof");
  return {
    client,
    viewport: structuredClone(session.host.getViewportBounds())
  };
`);
cdp("Input.dispatchMouseEvent", {
  type: "mouseWheel",
  x: gestureStart.client.x,
  y: gestureStart.client.y,
  deltaX: 0,
  deltaY: 140,
  modifiers: 0,
  pointerType: "mouse"
});
await delay(250);
const afterWheel = evaluateJson(`
  const plugin = app.plugins.getPlugin("canvas-drawing");
  const session = [...(plugin?.sessions?.values?.() ?? [])]
    .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
  return structuredClone(session.host.getViewportBounds());
`);
assert.equal(
  viewportMoved(gestureStart.viewport, afterWheel),
  true,
  "An ordinary wheel gesture did not pan native Canvas."
);
assert.equal(
  sameZoom(gestureStart.viewport, afterWheel),
  true,
  "An ordinary wheel gesture changed native Canvas zoom."
);
const pinchPoint = evaluateJson(`
  const plugin = app.plugins.getPlugin("canvas-drawing");
  const session = [...(plugin?.sessions?.values?.() ?? [])]
    .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
  const rect = session.host.interactionElement().getBoundingClientRect();
  const candidates = [
    [0.5, 0.5], [0.25, 0.5], [0.75, 0.5],
    [0.5, 0.25], [0.5, 0.75], [0.2, 0.2], [0.8, 0.8]
  ];
  const point = candidates
    .map(([x, y]) => ({ x: rect.left + rect.width * x, y: rect.top + rect.height * y }))
    .find((candidate) => {
      const target = document.elementFromPoint(candidate.x, candidate.y);
      return target instanceof Element &&
        target.closest(".canvas-node") === null &&
        target.closest(".canvas-drawing-toolbar, .canvas-drawing-inspector") === null;
    });
  if (!point) throw new Error("No blank Canvas point is available for pinch proof");
  return point;
`);
cdp("Input.synthesizePinchGesture", {
  x: pinchPoint.x,
  y: pinchPoint.y,
  scaleFactor: 1.2,
  relativeSpeed: 800,
  gestureSourceType: "touch"
});
await delay(250);
const afterPinch = evaluateJson(`
  const plugin = app.plugins.getPlugin("canvas-drawing");
  const leaf = app.workspace.getLeavesOfType("canvas")
    .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
  const canvas = leaf?.view?.canvas;
  const session = [...(plugin?.sessions?.values?.() ?? [])]
    .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
  const viewport = structuredClone(session.host.getViewportBounds());
  canvas.zoomToFit();
  return viewport;
`);
assert.equal(
  sameZoom(afterWheel, afterPinch),
  false,
  "A native pinch gesture did not change Canvas zoom."
);
const gestures = {
  ordinaryWheel: { before: gestureStart.viewport, after: afterWheel },
  pinch: { before: afterWheel, after: afterPinch }
};

const reloadProofKey = "obsidian-canvas-drawing.reload-proof";
let reloads;
try {
  const setup = evaluateJson(`
    const key = Symbol.for(${JSON.stringify(reloadProofKey)});
    const previous = globalThis[key];
    previous?.restore?.();
    const prototype = EventTarget.prototype;
    const addDescriptor = Object.getOwnPropertyDescriptor(prototype, "addEventListener");
    const removeDescriptor = Object.getOwnPropertyDescriptor(prototype, "removeEventListener");
    if (!addDescriptor || !removeDescriptor) {
      throw new Error("EventTarget listener descriptors are unavailable");
    }
    const originalAdd = addDescriptor.value;
    const originalRemove = removeDescriptor.value;
    const records = [];
    const captureOf = (options) =>
      typeof options === "boolean" ? options : options?.capture === true;
    Object.defineProperty(prototype, "addEventListener", {
      ...addDescriptor,
      value(type, listener, options) {
        if (
          (type === "visibilitychange" || type === "pagehide") &&
          listener != null &&
          !records.some(
            (record) =>
              record.target === this &&
              record.type === type &&
              record.listener === listener &&
              record.capture === captureOf(options)
          )
        ) {
          records.push({
            target: this,
            type,
            listener,
            capture: captureOf(options)
          });
        }
        return originalAdd.call(this, type, listener, options);
      }
    });
    Object.defineProperty(prototype, "removeEventListener", {
      ...removeDescriptor,
      value(type, listener, options) {
        const capture = captureOf(options);
        for (let index = records.length - 1; index >= 0; index -= 1) {
          const record = records[index];
          if (
            record.target === this &&
            record.type === type &&
            record.listener === listener &&
            record.capture === capture
          ) {
            records.splice(index, 1);
          }
        }
        return originalRemove.call(this, type, listener, options);
      }
    });
    const state = {
      records,
      weakPlugins: [],
      weakSessions: [],
      identity: null,
      constructor: null,
      snapshots: [],
      restore() {
        Object.defineProperty(prototype, "addEventListener", addDescriptor);
        Object.defineProperty(prototype, "removeEventListener", removeDescriptor);
      }
    };
    globalThis[key] = state;
    let plugin = app.plugins.getPlugin("canvas-drawing");
    if (!plugin) throw new Error("Reload proof plugin is unavailable");
    await plugin.notebooks.load();
    const vendor = globalThis[
      Symbol.for("obsidian-canvas-drawing.notebook-vendor")
    ];
    if (!vendor?.api?.NOTEBOOK_VENDOR_IDENTITY || !vendor.api.NotebookFeature) {
      throw new Error("Notebook vendor identity is unavailable");
    }
    state.identity = vendor.api.NOTEBOOK_VENDOR_IDENTITY;
    state.constructor = vendor.api.NotebookFeature;
    const result = {
      vendorLoaded: true,
      counts: {
        visibilitychange: records.filter((record) => record.type === "visibilitychange").length,
        pagehide: records.filter((record) => record.type === "pagehide").length
      }
    };
    plugin = null;
    return result;
  `);
  const snapshots = [];
  for (let index = 0; index < 5; index += 1) {
    evaluateJson(`
      const state = globalThis[Symbol.for(${JSON.stringify(reloadProofKey)})];
      let plugin = app.plugins.getPlugin("canvas-drawing");
      if (!state || !plugin) throw new Error("Reload proof state is unavailable");
      state.weakPlugins.push(new WeakRef(plugin));
      state.weakSessions.push(
        [...plugin.sessions.values()].map((session) => new WeakRef(session))
      );
      return { captured: true };
    `);
    obsidian("plugin:reload", "id=canvas-drawing");
    await delay(450);
    const snapshot = evaluateJson(`
      const state = globalThis[Symbol.for(${JSON.stringify(reloadProofKey)})];
      let plugin = app.plugins.getPlugin("canvas-drawing");
      if (!state || !plugin) throw new Error("Reloaded plugin is unavailable");
      await plugin.notebooks.load();
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve();
        };
        const timeout = setTimeout(finish, 500);
        requestAnimationFrame(finish);
      });
      const vendor = globalThis[
        Symbol.for("obsidian-canvas-drawing.notebook-vendor")
      ];
      const counts = {
        visibilitychange: state.records.filter(
          (record) => record.type === "visibilitychange"
        ).length,
        pagehide: state.records.filter(
          (record) => record.type === "pagehide"
        ).length
      };
      state.snapshots.push(counts);
      const result = {
        index: ${index + 1},
        counts,
        identityStable: vendor?.api?.NOTEBOOK_VENDOR_IDENTITY === state.identity,
        constructorStable: vendor?.api?.NotebookFeature === state.constructor,
        sessionCount: plugin.sessions.size,
        agentLeafCount: app.workspace.getLeavesOfType(
          "canvas-drawing-agent"
        ).length,
        focused: electronWindow.isFocused?.() ?? null,
        visibility: document.visibilityState
      };
      plugin = null;
      return result;
    `);
    snapshots.push(snapshot);
  }
  assert.equal(setup.vendorLoaded, true);
  assert.equal(snapshots.length, 5);
  for (const snapshot of snapshots) {
    assert.equal(snapshot.identityStable, true, "Notebook vendor identity changed after reload.");
    assert.equal(snapshot.constructorStable, true, "Notebook constructor universe changed after reload.");
    assert.equal(snapshot.focused, false, "A reload focused the Lab window.");
    assert.equal(snapshot.agentLeafCount, 1, "A reload duplicated or removed the Codex chat leaf.");
    assert.deepEqual(
      snapshot.counts,
      snapshots[0].counts,
      "visibilitychange/pagehide listener counts drifted across reloads."
    );
    assert.equal(snapshot.sessionCount, 1, "A reload duplicated the active Canvas session.");
  }
  let garbageCollection;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    cdp("HeapProfiler.collectGarbage");
    await delay(300);
    garbageCollection = evaluateJson(`
      const state = globalThis[Symbol.for(${JSON.stringify(reloadProofKey)})];
      if (!state) throw new Error("Reload proof state vanished before GC check");
      return {
        pluginAlive: state.weakPlugins.map((reference) => reference.deref() !== undefined),
        sessionAlive: state.weakSessions.map((group) =>
          group.map((reference) => reference.deref() !== undefined)
        )
      };
    `);
    if (
      garbageCollection.pluginAlive.every((alive) => alive === false) &&
      garbageCollection.sessionAlive.flat().every((alive) => alive === false)
    ) {
      break;
    }
  }
  assert.notEqual(garbageCollection, undefined);
  assert.deepEqual(
    garbageCollection.pluginAlive,
    Array(5).fill(false),
    "A reloaded plugin instance remained strongly reachable."
  );
  assert.equal(
    garbageCollection.sessionAlive.flat().every((alive) => alive === false),
    true,
    "A reloaded Canvas session remained strongly reachable."
  );
  reloads = { setup, snapshots, garbageCollection };
} finally {
  try {
    evaluateJson(`
      const key = Symbol.for(${JSON.stringify(reloadProofKey)});
      const state = globalThis[key];
      state?.restore?.();
      delete globalThis[key];
      return { restored: true };
    `);
  } catch {
    // The verifier still reports the original failure; restarting Obsidian
    // restores native EventTarget methods if the renderer became unavailable.
  }
}

obsidian("dev:screenshot", `path=${screenshotPath}`);
const errors = obsidian("dev:errors");
const consoleErrors = obsidian("dev:console", "level=error");
const consoleWarnings = obsidian("dev:console", "level=warn");
assertCleanDeveloperOutput(errors, consoleErrors, consoleWarnings);
const quietWindowResult = quietWindow.finish();

const receipt = {
  ok: true,
  vault,
  fixture,
  checkedAt: new Date().toISOString(),
  window: windowState,
  quietWindow: quietWindowResult,
  probe,
  gestures,
  reloads,
  developerOutput: { errors, consoleErrors, consoleWarnings },
  screenshot: screenshotPath
};
await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
obsidian("dev:debug", "off");

console.log(`Host contract verified: ${fixture}`);
console.log(`Receipt: ${receiptPath}`);
console.log(`Screenshot: ${screenshotPath}`);
