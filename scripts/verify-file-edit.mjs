import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const fixture = "Canvas Drawing Lab.canvas";
const fixturePath = path.join(vaultRoot, fixture);
const artifactDirectory = path.resolve("artifacts", "file-edit");
const receiptPath = path.join(artifactDirectory, "receipt.json");
const screenshotPath = path.join(artifactDirectory, "loaded.png");
const obsidianCommandTimeoutMs = 30_000;

assert.equal(
  vault,
  "Canvas Drawing Lab",
  "External-file proof is restricted to Canvas Drawing Lab."
);
assert.equal(
  path.basename(vaultRoot),
  "Canvas Drawing Lab",
  "Refusing to patch a vault outside Canvas Drawing Lab."
);

await mkdir(artifactDirectory, { recursive: true });
const backup = await readFile(fixturePath, "utf8");
const beforeJson = JSON.parse(backup);
const suffix = randomBytes(8).toString("hex");
const nodeId = suffix;
const edgeId = randomBytes(8).toString("hex");
const drawingId = `draw:file:${suffix}`;
assert.ok(Array.isArray(beforeJson.nodes), "The Lab Canvas nodes array is unavailable.");
assert.ok(Array.isArray(beforeJson.edges), "The Lab Canvas edges array is unavailable.");
const existingSourceNode = beforeJson.nodes.find(
  (candidate) =>
    typeof candidate?.id === "string" &&
    typeof candidate?.x === "number" &&
    typeof candidate?.y === "number" &&
    typeof candidate?.width === "number"
);
const sourceNode = existingSourceNode ?? {
  id: randomBytes(8).toString("hex"),
  type: "text",
  text: "# Source\n\nExternal file changes join the ordinary Canvas.",
  x: 0,
  y: 0,
  width: 320,
  height: 220
};
const sourceCreated = existingSourceNode === undefined;
const createdNodeIds = [
  ...(sourceCreated ? [sourceNode.id] : []),
  nodeId
];
const node = {
  id: nodeId,
  type: "text",
  text: "# apply_patch\n\nOne file edit, one Canvas change.",
  x: sourceNode.x + sourceNode.width + 80,
  y: sourceNode.y,
  width: 360,
  height: 240,
  "canvas-drawing": {
    schema: 1,
    owner: nodeId,
    elements: [
      {
        id: drawingId,
        type: "svg",
        plane: "foreground",
        zIndex: 0,
        container: { kind: "native", id: nodeId },
        style: {
          stroke: "purple",
          strokeWidth: 3,
          fill: null,
          opacity: 1,
          dash: [],
          lineCap: "round",
          lineJoin: "round",
          markerStart: "none",
          markerEnd: "none",
          fontSize: 16
        },
        content: `<svg viewBox="0 0 180 104"><defs><linearGradient id="live-paint" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs><rect x="2" y="2" width="176" height="100" rx="18" fill="url(#live-paint)"/><path d="M28 66 C54 24 86 86 112 42 S154 38 160 64" fill="none" stroke="white" stroke-width="5" stroke-linecap="round"/><circle data-animation-proof="true" cx="28" cy="66" r="7" fill="white"><animate attributeName="cx" from="28" to="160" dur="2s" repeatCount="indefinite"/></circle><text x="90" y="88" fill="white" font-size="14" text-anchor="middle">same .canvas</text></svg>`,
        geometry: {
          kind: "svg",
          bounds: { x: 48, y: 72, width: 180, height: 104 },
          rotation: 0
        }
      }
    ]
  }
};
const edge = {
  id: edgeId,
  fromNode: sourceNode.id,
  fromSide: "right",
  toNode: nodeId,
  toSide: "left",
  toEnd: "arrow",
  label: "one file"
};
const result = {
  ok: false,
  vault,
  fixture,
  startedAt: new Date().toISOString(),
  ids: {
    source: sourceNode.id,
    sourceCreated,
    node: nodeId,
    edge: edgeId,
    drawing: drawingId
  }
};
let failure;
let debuggerAttached = false;
let quietWindow;
const obsidianCliRecoveries = [];

function obsidian(...arguments_) {
  try {
    return execFileSync("obsidian", [`vault=${vault}`, ...arguments_], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: obsidianCommandTimeoutMs,
      killSignal: "SIGKILL"
    }).trim();
  } catch (error) {
    const stdout = Buffer.isBuffer(error?.stdout)
      ? error.stdout.toString("utf8").trim()
      : typeof error?.stdout === "string"
        ? error.stdout.trim()
        : "";
    const stderr = Buffer.isBuffer(error?.stderr)
      ? error.stderr.toString("utf8").trim()
      : typeof error?.stderr === "string"
        ? error.stderr.trim()
        : "";
    // Obsidian CLI can finish its IPC request, print the complete response and
    // leave only the transport process alive. The response remains the command
    // result; killing that stale process lets the live proof continue.
    if (
      error?.code === "ETIMEDOUT" &&
      error?.signal === "SIGKILL" &&
      stdout !== ""
    ) {
      obsidianCliRecoveries.push({
        command: arguments_[0] ?? null,
        timeoutMs: obsidianCommandTimeoutMs,
        stderr
      });
      return stdout;
    }
    throw error;
  }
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

function liveState() {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) return { available: false };
    const workspace = session.readWorkspace();
    const child = workspace.document.elements.find(
      (element) => element.id === ${JSON.stringify(drawingId)}
    ) ?? null;
    const mount = canvas.canvasEl.querySelector(
      ${JSON.stringify(`svg[data-canvas-drawing-native-card="${nodeId}"]`)}
    );
    const rendered = mount?.querySelector(
      ${JSON.stringify(`[data-drawing-id="${drawingId}"]`)}
    ) ?? null;
    const renderedSvg = rendered?.querySelector("svg") ?? null;
    const gradient = renderedSvg?.querySelector("linearGradient") ?? null;
    const painted = renderedSvg?.querySelector("rect") ?? null;
    const gradientId = gradient?.id ?? null;
    return {
      available: true,
      revision: session.host.readSnapshot().revision,
      nodes: workspace.nativeNodes.map((item) => item.id),
      edges: workspace.nativeEdges.map((item) => item.id),
      drawing: child === null ? null : structuredClone(child),
      renderedInsideCard:
        mount?.isConnected === true && rendered?.isConnected === true,
      svg: renderedSvg === null ? null : {
        connected: renderedSvg.isConnected,
        viewBox: renderedSvg.getAttribute("viewBox"),
        gradientId,
        fill: painted?.getAttribute("fill") ?? null,
        definitionIsolated:
          typeof gradientId === "string" &&
          gradientId.startsWith("canvas-drawing-svg-") &&
          painted?.getAttribute("fill") === "url(#" + gradientId + ")"
      },
      history: {
        current: canvas.history.current,
        length: canvas.history.data.length
      }
    };
  `);
}

function observeAnimationAndMovePreview() {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const mount = canvas?.canvasEl.querySelector(
      ${JSON.stringify(`svg[data-canvas-drawing-native-card="${nodeId}"]`)}
    );
    const rendered = mount?.querySelector(
      ${JSON.stringify(`[data-drawing-id="${drawingId}"]`)}
    );
    const root = rendered?.querySelector('[data-drawing-svg-root="true"]');
    const target = root?.querySelector('[data-animation-proof="true"]');
    const animation = target?.querySelector("animate");
    const drawing = session?.readResolvedDrawing?.().elements
      ?.find((element) => element.id === ${JSON.stringify(drawingId)});
    if (!session || !session.scene || !root || !target || !animation || drawing?.type !== "svg") {
      throw new Error("Animated SVG proof surface is unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    const baseX = root.getAttribute("x");
    const baseWidth = root.getAttribute("width");
    const readCx = () => target.cx?.animVal?.value ?? Number.NaN;
    const observeAdvance = async (minimum, timeout = 2_500) => {
      const startedAt = performance.now();
      const start = readCx();
      let end = start;
      while (performance.now() - startedAt < timeout) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        end = readCx();
        if (Number.isFinite(end) && Math.abs(end - start) > minimum) break;
      }
      return { start, end, delta: Math.abs(end - start) };
    };
    const beforePreview = await observeAdvance(2);
    const timelineBeforePreview = root.getCurrentTime();
    const preview = structuredClone(drawing);
    preview.geometry.bounds.x += 24;
    preview.geometry.bounds.width += 12;
    session.scene.setPreview({ elements: [preview], selectionIds: [preview.id] });
    const duringRoot = rendered.querySelector('[data-drawing-svg-root="true"]');
    const timelineDuringPreview = root.getCurrentTime();
    const previewX = duringRoot?.getAttribute("x") ?? null;
    const previewWidth = duringRoot?.getAttribute("width") ?? null;
    const duringPreviewMotion = await observeAdvance(1);
    session.scene.setPreview(null);
    const afterRoot = rendered.querySelector('[data-drawing-svg-root="true"]');
    const timelineAfterPreview = root.getCurrentTime();
    return {
      element: animation.localName,
      visibility: document.visibilityState,
      windowFocused: electronWindow.isFocused?.() ?? null,
      backgroundThrottling:
        electronWindow.webContents?.getBackgroundThrottling?.() ?? null,
      animationsPaused: root.animationsPaused?.() ?? null,
      first: beforePreview.start,
      second: beforePreview.end,
      previewStart: duringPreviewMotion.start,
      previewEnd: duringPreviewMotion.end,
      motionDelta: beforePreview.delta,
      previewMotionDelta: duringPreviewMotion.delta,
      timelineBeforePreview,
      timelineDuringPreview,
      timelineAfterPreview,
      sameRootDuringPreview: duringRoot === root,
      sameRootAfterPreview: afterRoot === root,
      baseX,
      baseWidth,
      previewX,
      previewWidth,
      restoredX: afterRoot?.getAttribute("x") ?? null,
      restoredWidth: afterRoot?.getAttribute("width") ?? null
    };
  `);
}

async function waitFor(predicate, description, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  let value = null;
  while (Date.now() < deadline) {
    value = liveState();
    if (predicate(value)) return value;
    await delay(100);
  }
  throw new Error(`${description}: ${JSON.stringify(value)}`);
}

function applyFilePatch() {
  const lines = backup.split("\n");
  const nodeAdditions = [...(sourceCreated ? [sourceNode] : []), node];
  const patch = [
    "*** Begin Patch",
    `*** Update File: ${fixturePath}`,
    ...arrayInsertionPatch(lines, "nodes", nodeAdditions),
    ...arrayInsertionPatch(lines, "edges", [edge]),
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

function arrayInsertionPatch(lines, key, additions) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const emptyPattern = new RegExp(
    `^(\\s*)"${escapedKey}"\\s*:\\s*\\[\\s*\\](\\s*,?\\s*)$`,
    "u"
  );
  const emptyIndex = lines.findIndex((line) => emptyPattern.test(line));
  if (emptyIndex !== -1) {
    const original = lines[emptyIndex];
    assert.equal(typeof original, "string");
    const match = emptyPattern.exec(original);
    assert.notEqual(match, null);
    const indent = match?.[1] ?? "";
    const trailingComma = /,\s*$/u.test(original);
    return [
      "@@",
      `-${original}`,
      `+${indent}"${key}":[`,
      ...additions.map((addition, index) =>
        `+${indent}\t${JSON.stringify(addition)}${
          index === additions.length - 1 ? "" : ","
        }`
      ),
      `+${indent}]${trailingComma ? "," : ""}`
    ];
  }

  const headerIndex = lines.findIndex((line) =>
    new RegExp(`^\\s*"${escapedKey}"\\s*:\\s*\\[\\s*$`, "u").test(line)
  );
  assert.notEqual(headerIndex, -1, `Canvas ${key} array is unavailable.`);
  const header = lines[headerIndex];
  const firstItem = lines[headerIndex + 1];
  assert.equal(typeof header, "string");
  assert.equal(typeof firstItem, "string");
  const indent = /^\s*/u.exec(firstItem)?.[0] ?? "\t\t";
  return [
    "@@",
    ` ${header}`,
    ...additions.map((addition) => `+${indent}${JSON.stringify(addition)},`),
    ` ${firstItem}`
  ];
}

function revealNativeNode(id) {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const node = canvas?.nodes?.get(${JSON.stringify(id)});
    if (!leaf || !canvas || !node) {
      throw new Error("Patched native card is unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    canvas.selectOnly(node);
    canvas.zoomToSelection();
    return { id: node.id, requested: true };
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
      key: "z",
      code: "KeyZ",
      metaKey: true,
      bubbles: true,
      cancelable: true
    });
    Object.defineProperty(event, "which", { value: 90 });
    Object.defineProperty(event, "targetNode", {
      value: canvas.wrapperEl
    });
    app.keymap.onKeyEvent(event);
    return {
      before,
      after: canvas.history.current,
      defaultPrevented: event.defaultPrevented
    };
  `);
  const changed = await waitFor(
    (state) => state.history.current === invoked.before - 1,
    `Native Cmd+Z did not move history from ${String(invoked.before)} to ${String(invoked.before - 1)}`,
    2_500
  );
  return {
    before: invoked.before,
    after: changed.history.current,
    shortcut: "Cmd+Z",
    keymapAccepted: invoked.defaultPrevented
  };
}

async function restoreExact() {
  let detached = 0;
  try {
    const close = evaluateJson(`
      const leaves = app.workspace.getLeavesOfType("canvas")
        .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
      if (leaves.length > 0) {
        const keeper = app.workspace.getLeaf("tab");
        await keeper.setViewState({ type: "empty", active: true });
      }
      for (const leaf of leaves) leaf.detach();
      return { detached: leaves.length };
    `);
    detached = close.detached;
  } catch {
    // Exact bytes below are the cleanup authority even after a UI failure.
  }
  await delay(250);
  await writeFile(fixturePath, backup);
  const quietWindowMs = 1_500;
  const deadline = Date.now() + 6_000;
  let stableSince = Date.now();
  let recoveredLateWrites = 0;
  while (Date.now() < deadline) {
    await delay(100);
    if ((await readFile(fixturePath, "utf8")) !== backup) {
      await writeFile(fixturePath, backup);
      recoveredLateWrites += 1;
      stableSince = Date.now();
      continue;
    }
    if (Date.now() - stableSince >= quietWindowMs) {
      break;
    }
  }
  const closed = evaluateJson(`
    return app.workspace.getLeavesOfType("canvas")
      .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)})
      .length;
  `);
  assert.equal(closed, 0, "The restored Lab fixture remained open.");
  assert.equal(
    await readFile(fixturePath, "utf8"),
    backup,
    "The Lab fixture was not restored byte-for-byte."
  );
  const stableForMs = Date.now() - stableSince;
  assert.ok(
    stableForMs >= quietWindowMs,
    "The restored Lab fixture did not remain quiet."
  );
  return { detached, recoveredLateWrites, stableForMs };
}

assertObsidianRunning();

try {
  obsidian("dev:debug", "on");
  debuggerAttached = true;
  quietWindow = beginQuietObsidianWindow(evaluateJson, "file-edit");
  obsidian("dev:errors", "clear");
  obsidian("dev:console", "clear");
  obsidian("open", `path=${fixture}`);
  obsidian("plugin:reload", "id=canvas-drawing");
  await delay(750);

  const before = liveState();
  assert.equal(before.available, true, "Canvas Drawing session is unavailable.");
  assert.equal(createdNodeIds.some((id) => before.nodes.includes(id)), false);
  assert.equal(before.edges.includes(edgeId), false);
  assert.equal(before.drawing, null);

  const appliedPatch = applyFilePatch();
  const adopted = await waitFor(
    (state) =>
      createdNodeIds.every((id) => state.nodes.includes(id)) &&
      state.edges.includes(edgeId) &&
      state.drawing?.container?.id === nodeId &&
      state.history.current === before.history.current + 1,
    "Patched Canvas did not become one live native history state"
  );
  const reveal = revealNativeNode(nodeId);
  const loaded = await waitFor(
    (state) =>
      state.revision === adopted.revision &&
      state.renderedInsideCard === true &&
      state.drawing?.type === "svg" &&
      state.svg?.viewBox === "0 0 180 104" &&
      state.svg?.definitionIsolated === true &&
      state.history.current === adopted.history.current,
    "Visible patched card did not render its contained drawing"
  );
  assert.equal(
    loaded.history.current,
    before.history.current + 1,
    "One apply_patch must add one history state."
  );
  assert.equal(loaded.drawing.container.kind, "native");
  assert.equal(loaded.drawing.type, "svg");
  const animation = observeAnimationAndMovePreview();
  assert.equal(animation.element, "animate");
  assert.equal(animation.windowFocused, false);
  assert.equal(animation.backgroundThrottling, false);
  assert.equal(animation.animationsPaused, false);
  assert.ok(animation.motionDelta > 2, `The SVG animation did not advance in Obsidian: ${JSON.stringify(animation)}`);
  assert.ok(
    animation.previewMotionDelta > 1,
    `The SVG animation stopped or restarted during move preview: ${JSON.stringify(animation)}`
  );
  assert.equal(animation.sameRootDuringPreview, true);
  assert.equal(animation.sameRootAfterPreview, true);
  assert.ok(
    animation.timelineDuringPreview >= animation.timelineBeforePreview,
    `The SVG timeline restarted when move preview began: ${JSON.stringify(animation)}`
  );
  assert.ok(
    animation.timelineAfterPreview >= animation.timelineDuringPreview,
    `The SVG timeline restarted when move preview ended: ${JSON.stringify(animation)}`
  );
  assert.equal(Number(animation.previewX) - Number(animation.baseX), 24);
  assert.equal(Number(animation.previewWidth) - Number(animation.baseWidth), 12);
  assert.equal(animation.restoredX, animation.baseX);
  assert.equal(animation.restoredWidth, animation.baseWidth);
  obsidian("dev:screenshot", `path=${screenshotPath}`);

  const undo = await invokeNativeUndo();
  const undone = await waitFor(
    (state) =>
      createdNodeIds.every((id) => !state.nodes.includes(id)) &&
      !state.edges.includes(edgeId) &&
      state.drawing === null &&
      state.history.current === before.history.current,
    "Native Undo did not restore the pre-patch Canvas"
  );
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
    oneFileWrite: true
  };
  result.reveal = reveal;
  result.loaded = loaded;
  result.animation = animation;
  result.undo = { ...undo, state: undone };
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
    result.restore = await restoreExact();
    result.restoredExact = true;
  } catch (error) {
    result.restoredExact = false;
    result.restoreFailure = {
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error)
    };
    failure ??= error;
  }
  if (debuggerAttached) {
    try {
      obsidian("dev:debug", "off");
    } catch (error) {
      result.debuggerCleanupFailure = {
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error)
      };
      failure ??= error;
    }
  }
  if (quietWindow !== undefined) {
    try {
      result.quietWindow = quietWindow.finish();
    } catch (error) {
      result.quietWindowFailure = {
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error)
      };
      failure ??= error;
    }
  }
  result.finishedAt = new Date().toISOString();
  result.obsidianCli = {
    timeoutMs: obsidianCommandTimeoutMs,
    recoveredTimeouts: obsidianCliRecoveries.length,
    recoveries: obsidianCliRecoveries
  };
  await writeFile(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
}

if (failure !== undefined) throw failure;
console.log(`External .canvas edit verified: ${fixture}`);
console.log(`Receipt: ${receiptPath}`);
