import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  readFile,
  writeFile
} from "node:fs/promises";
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
const artifactDir = path.resolve("artifacts", "human");
const screenshotPath = path.join(artifactDir, "human.png");
const receiptPath = path.join(artifactDir, "receipt.json");
const nativeArrowSourceId = "1000000000000001";
const nativeArrowTargetId = "1000000000000002";
const obsidianCommandTimeoutMs = 12_000;

assert.equal(
  vault,
  "Canvas Drawing Lab",
  "Human live proof is restricted to the Canvas Drawing Lab vault."
);
assert.equal(
  path.basename(vaultRoot),
  "Canvas Drawing Lab",
  "Refusing to mutate a vault outside Canvas Drawing Lab."
);

await mkdir(artifactDir, { recursive: true });
const fixtureBackup = await readFile(fixturePath, "utf8");
const result = {
  ok: false,
  vault,
  fixture,
  startedAt: new Date().toISOString()
};
let failure;
let attachedDebugger = false;
let quietWindow;
const obsidianCliRecoveries = [];

function obsidian(...args) {
  return obsidianWithTimeout(obsidianCommandTimeoutMs, ...args);
}

function obsidianWithTimeout(timeoutMs, ...args) {
  try {
    return execFileSync("obsidian", [`vault=${vault}`, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: timeoutMs,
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

    // Obsidian CLI occasionally emits the complete IPC response but keeps its
    // process alive. In that state the command has completed authoritatively;
    // terminate the stale transport and consume the response it already sent.
    if (
      error?.code === "ETIMEDOUT" &&
      error?.signal === "SIGKILL" &&
      stdout !== ""
    ) {
      obsidianCliRecoveries.push({
        command: args[0] ?? null,
        timeoutMs,
        stderr
      });
      return stdout;
    }

    const diagnostic = [
      `Obsidian CLI command failed: ${String(args[0] ?? "<missing>")}`,
      `code=${String(error?.code ?? null)}`,
      `status=${String(error?.status ?? null)}`,
      `signal=${String(error?.signal ?? null)}`,
      `stdout=${JSON.stringify(stdout)}`,
      `stderr=${JSON.stringify(stderr)}`
    ].join("; ");
    throw new Error(diagnostic, { cause: error });
  }
}

function parseCdpEvaluation(output) {
  let response;
  try {
    response = JSON.parse(output);
  } catch {
    throw new Error(`Obsidian CDP evaluation was not JSON: ${output}`);
  }
  if (response.exceptionDetails !== undefined) {
    const detail =
      response.exceptionDetails.exception?.description ??
      response.exceptionDetails.text ??
      JSON.stringify(response.exceptionDetails);
    throw new Error(`Obsidian CDP evaluation failed: ${detail}`);
  }
  if (typeof response.result?.value !== "string") {
    throw new Error(
      `Obsidian CDP evaluation returned no value: ${JSON.stringify(response)}`
    );
  }
  return JSON.parse(response.result.value);
}

function evaluateJson(body, { timeoutMs = obsidianCommandTimeoutMs } = {}) {
  const expression = `(async()=>JSON.stringify(await(async()=>{${body}})()))()`;
  const params = {
    expression,
    awaitPromise: true,
    returnByValue: true
  };
  return parseCdpEvaluation(
    obsidianWithTimeout(
      timeoutMs,
      "dev:cdp",
      "method=Runtime.evaluate",
      `params=${JSON.stringify(params)}`
    )
  );
}

function dispatchMouse(type, point, options = {}) {
  const pressed = type === "mousePressed";
  const released = type === "mouseReleased";
  const params = {
    type,
    x: point.x,
    y: point.y,
    buttons: released ? 0 : (options.buttons ?? (pressed ? 1 : 0)),
    ...(type === "mouseMoved"
      ? {}
      : {
          button: "left",
          clickCount: 1
        })
  };
  obsidian(
    "dev:cdp",
    "method=Input.dispatchMouseEvent",
    `params=${JSON.stringify(params)}`
  );
}

async function clickAt(point) {
  dispatchMouse("mouseMoved", point);
  await delay(60);
  dispatchMouse("mousePressed", point);
  await delay(24);
  dispatchMouse("mouseReleased", point);
}

async function dragBetween(start, end) {
  dispatchMouse("mouseMoved", start);
  // Canvas materializes and retargets its interaction layer from hover. A
  // human necessarily sees that frame before pressing; preserve the same
  // event order instead of racing a stale native DOM target.
  await delay(80);
  dispatchMouse("mousePressed", start);
  await delay(24);
  for (let step = 1; step <= 4; step += 1) {
    const ratio = step / 4;
    dispatchMouse(
      "mouseMoved",
      {
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio
      },
      { buttons: 1 }
    );
    await delay(16);
  }
  dispatchMouse("mouseReleased", end);
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function settleObsidianWindow() {
  return evaluateJson(`
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    return {
      visible: electronWindow.isVisible?.() ?? null,
      focused: electronWindow.isFocused?.() ?? null,
      visibility: document.visibilityState,
      backgroundThrottling:
        electronWindow.webContents?.getBackgroundThrottling?.() ?? null
    };
  `);
}

function revealNativeNodes(ids) {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!leaf || !canvas) throw new Error("Native Canvas is unavailable");
    const nodes = ${JSON.stringify(ids)}.map((id) => canvas.nodes.get(id));
    if (nodes.some((node) => !node)) {
      throw new Error("One or more native cards are unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    canvas.selectAll(new Set(nodes));
    canvas.zoomToSelection();
    canvas.deselectAll();
    return { ids: nodes.map((node) => node.id), requested: true };
  `);
}

async function waitForLiveState(
  probe,
  predicate,
  description,
  timeoutMs = 5_000
) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await probe();
    if (predicate(lastValue)) {
      return lastValue;
    }
    await delay(75);
  }
  throw new Error(
    `${description} did not become observable before timeout: ${JSON.stringify(lastValue)}`
  );
}

async function waitForSavedDrawing(ids, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Obsidian's debounced save leaves a short window where the file on disk is
    // truncated. A poll that lands inside it is not a failed save; retry.
    let data;
    try {
      data = JSON.parse(await readFile(fixturePath, "utf8"));
    } catch {
      await delay(100);
      continue;
    }
    const present = new Set(
      (data.metadata?.["canvas-drawing"]?.elements ?? []).map(
        (element) => element.id
      )
    );
    if (ids.every((id) => present.has(id))) {
      return;
    }
    await delay(100);
  }
  throw new Error("Human drawing gestures were not persisted before timeout.");
}

function readNativeArrowState(connectorId) {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) {
      return { available: false };
    }
    const rawData = canvas.getData();
    let workspace;
    let snapshot;
    try {
      workspace = session.readWorkspace();
      snapshot = session.host.readSnapshot();
    } catch (error) {
      return {
        available: false,
        reason: "native-canvas-settling",
        error: error instanceof Error ? error.message : String(error),
        rawNodeIds: (rawData.nodes ?? []).map((node) => node.id),
        rawEdges: structuredClone(rawData.edges ?? [])
      };
    }
    const rawConnector = workspace.document.elements.find(
      (element) => element.id === ${JSON.stringify(connectorId)}
    ) ?? null;
    const resolvedConnector = session.readResolvedDrawing().elements.find(
      (element) => element.id === ${JSON.stringify(connectorId)}
    ) ?? null;
    const interactionLayer = canvas.nodeInteractionLayer;
    return {
      available: true,
      revision: snapshot.revision,
      drawingIds: workspace.document.elements.map((element) => element.id),
      drawingDocument: structuredClone(workspace.document),
      rawConnector: rawConnector === null
        ? null
        : structuredClone(rawConnector),
      resolvedConnector: structuredClone(resolvedConnector),
      sourceBounds: structuredClone(
        workspace.nativeNodes.find(
          (node) => node.id === ${JSON.stringify(nativeArrowSourceId)}
        )?.bounds ?? null
      ),
      targetBounds: structuredClone(
        workspace.nativeNodes.find(
          (node) => node.id === ${JSON.stringify(nativeArrowTargetId)}
        )?.bounds ?? null
      ),
      rawNativeEdges: structuredClone(rawData.edges ?? []),
      nativeEdges: structuredClone(workspace.nativeEdges),
      activeTool: session.tools.activeTool,
      drawingSelection: [...session.tools.selection],
      nativeSelection: structuredClone(session.host.getNativeSelection()),
      viewport: structuredClone(session.getViewportBounds()),
      history: {
        current: canvas.history.current,
        length: canvas.history.data.length
      },
      interactionLayer: {
        connected: interactionLayer?.interactionEl?.isConnected === true,
        targetId: interactionLayer?.target?.id ?? null,
        attachedCount: canvas.canvasEl.querySelectorAll(
          ":scope > .canvas-node-interaction-layer"
        ).length,
        attachedPointCount: canvas.canvasEl.querySelectorAll(
          ":scope > .canvas-node-interaction-layer .canvas-node-connection-point"
        ).length,
        ownedPointCount: interactionLayer?.interactionEl?.querySelectorAll(
          ".canvas-node-connection-point"
        ).length ?? 0
      }
    };
  `);
}

function nativeNodeBodyGeometry(nodeId, delta = { x: 0, y: 0 }) {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const node = canvas?.nodes?.get(${JSON.stringify(nodeId)});
    const data = node?.getData?.();
    const surface = session?.host?.interactionElement?.();
    if (!canvas || !session || !node || !data || !surface) {
      throw new Error("Native card body geometry is unavailable");
    }
    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }
    function inside(rect, point, margin = 8) {
      return (
        point.x >= rect.left + margin &&
        point.x <= rect.right - margin &&
        point.y >= rect.top + margin &&
        point.y <= rect.bottom - margin
      );
    }
    const surfaceRect = surface.getBoundingClientRect();
    const workspace = session.readWorkspace();
    const candidates = [
      [0.5, 0.5],
      [0.3, 0.5],
      [0.7, 0.5],
      [0.5, 0.3],
      [0.5, 0.7],
      [0.25, 0.25],
      [0.75, 0.75]
    ];
    for (const [xRatio, yRatio] of candidates) {
      const world = {
        x: data.x + data.width * xRatio,
        y: data.y + data.height * yRatio
      };
      const client = clientAt(world);
      const endWorld = {
        x: world.x + ${JSON.stringify(delta.x)},
        y: world.y + ${JSON.stringify(delta.y)}
      };
      const endClient = clientAt(endWorld);
      if (
        !inside(surfaceRect, client) ||
        !inside(surfaceRect, endClient)
      ) {
        continue;
      }
      const target = document.elementFromPoint(client.x, client.y);
      const drawingId = session.scene.getElementAt(world, 2);
      const drawing = workspace.document.elements.find(
        (element) => element.id === drawingId
      );
      if (
        !(target instanceof Element) ||
        !node.nodeEl?.contains?.(target) ||
        !session.host.isNativeCanvasTarget(target) ||
        drawing?.plane === "foreground"
      ) {
        continue;
      }
      return {
        nodeId: ${JSON.stringify(nodeId)},
        world,
        client,
        endWorld,
        endClient,
        target: {
          tag: target.tagName,
          className: [...target.classList].join(" "),
          blocker:
            target.closest(".canvas-node-content-blocker") !== null,
          node: target.closest(".canvas-node") === node.nodeEl
        }
      };
    }
    throw new Error("No unobstructed native card body point is visible");
  `);
}

function readNativeHandleGeometry({
  sourceId = nativeArrowSourceId,
  targetId = nativeArrowTargetId,
  sourceSide = "right",
  targetSide = "left",
  targetRatio = 0.5
} = {}) {
  assert.ok(
    ["top", "right", "bottom", "left"].includes(sourceSide),
    `Unsupported native source side: ${sourceSide}`
  );
  assert.ok(
    ["top", "right", "bottom", "left"].includes(targetSide),
    `Unsupported native target side: ${targetSide}`
  );
  assert.ok(
    targetRatio > 0 && targetRatio < 1,
    `Unsupported native target ratio: ${String(targetRatio)}`
  );
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const source = canvas?.nodes?.get(${JSON.stringify(sourceId)});
    const target = canvas?.nodes?.get(${JSON.stringify(targetId)});
    const layer = canvas?.nodeInteractionLayer;
    if (!canvas || !session || !source || !target || !layer) {
      return { ready: false, reason: "runtime-unavailable" };
    }
    const point = layer.interactionEl?.querySelector(
      '.canvas-node-connection-point[data-side=${JSON.stringify(sourceSide)}]'
    );
    if (
      layer.target !== source ||
      !(point instanceof HTMLElement) ||
      !point.isConnected
    ) {
      return {
        ready: false,
        reason: "source-layer-detached",
        targetId: layer.target?.id ?? null,
        connected: layer.interactionEl?.isConnected === true
      };
    }
    const pointRect = point.getBoundingClientRect();
    const sourceClient = {
      x: pointRect.left + pointRect.width / 2,
      y: pointRect.top + pointRect.height / 2
    };
    const sourceHit = document.elementFromPoint(
      sourceClient.x,
      sourceClient.y
    );
    const owner = session.host.getNativeConnectionHandle(sourceHit);
    const targetRect = target.nodeEl?.getBoundingClientRect?.();
    if (!targetRect) {
      return { ready: false, reason: "target-rect-unavailable" };
    }
    const inset = Math.min(
      12,
      targetRect.width / 8,
      targetRect.height / 8
    );
    const targetClient = (() => {
      const ratio = ${JSON.stringify(targetRatio)};
      switch (${JSON.stringify(targetSide)}) {
        case "top":
          return {
            x: targetRect.left + targetRect.width * ratio,
            y: targetRect.top + inset
          };
        case "right":
          return {
            x: targetRect.right - inset,
            y: targetRect.top + targetRect.height * ratio
          };
        case "bottom":
          return {
            x: targetRect.left + targetRect.width * ratio,
            y: targetRect.bottom - inset
          };
        default:
          return {
            x: targetRect.left + inset,
            y: targetRect.top + targetRect.height * ratio
          };
      }
    })();
    const targetHit = document.elementFromPoint(
      targetClient.x,
      targetClient.y
    );
    const ready =
      sourceHit instanceof Element &&
      sourceHit.closest(".canvas-node-connection-point") === point &&
      owner?.id === ${JSON.stringify(sourceId)} &&
      owner?.anchor === ${JSON.stringify(sourceSide)} &&
      targetHit instanceof Element &&
      target.nodeEl?.contains?.(targetHit) === true;
    return {
      ready,
      reason: ready ? null : "dom-owner-mismatch",
      sourceClient,
      targetClient,
      sourceTarget: {
        tag: sourceHit?.tagName ?? null,
        className:
          sourceHit instanceof Element
            ? [...sourceHit.classList].join(" ")
            : null
      },
      targetTarget: {
        tag: targetHit?.tagName ?? null,
        className:
          targetHit instanceof Element
            ? [...targetHit.classList].join(" ")
            : null
      },
      owner,
      layerTargetId: layer.target?.id ?? null,
      attachedLayers: canvas.canvasEl.querySelectorAll(
        ":scope > .canvas-node-interaction-layer"
      ).length,
      points: [...layer.interactionEl.querySelectorAll(
        ".canvas-node-connection-point"
      )].map((candidate) => candidate.getAttribute("data-side"))
    };
  `);
}

function readConnectorCurveHandleGeometry(connectorId, handleId, targetWorld) {
  return evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!canvas || !session) {
      return { ready: false, reason: "runtime-unavailable" };
    }
    const handle = canvas.canvasEl.querySelector(
      '[data-selection-vertex="' + CSS.escape(${JSON.stringify(handleId)}) + '"]'
    );
    const owner = canvas.canvasEl.querySelector(
      '[data-drawing-id="' + CSS.escape(${JSON.stringify(connectorId)}) + '"]'
    );
    const path = owner?.querySelector("path");
    if (
      !(handle instanceof SVGCircleElement) ||
      !(path instanceof SVGPathElement)
    ) {
      return { ready: false, reason: "curve-handle-unavailable" };
    }
    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }
    const rect = handle.getBoundingClientRect();
    return {
      ready: true,
      id: handle.dataset.selectionVertex,
      role: handle.dataset.selectionVertexRole,
      roleFill: handle.getAttribute("fill"),
      world: {
        x: Number(handle.getAttribute("cx")),
        y: Number(handle.getAttribute("cy"))
      },
      client: {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      },
      targetWorld: ${JSON.stringify(targetWorld)},
      targetClient: clientAt(${JSON.stringify(targetWorld)}),
      path: path.getAttribute("d"),
      handles: [...canvas.canvasEl.querySelectorAll(
        '[data-selection-vertex^="curve"]'
      )].map((candidate) => ({
        id: candidate.getAttribute("data-selection-vertex"),
        role: candidate.getAttribute("data-selection-vertex-role"),
        x: Number(candidate.getAttribute("cx")),
        y: Number(candidate.getAttribute("cy"))
      }))
    };
  `);
}

function cardinalPoint(bounds, side) {
  assert.ok(bounds, `Native ${side} anchor bounds are unavailable.`);
  switch (side) {
    case "left":
      return { x: bounds.x, y: bounds.y + bounds.height / 2 };
    case "right":
      return {
        x: bounds.x + bounds.width,
        y: bounds.y + bounds.height / 2
      };
    case "top":
      return { x: bounds.x + bounds.width / 2, y: bounds.y };
    case "bottom":
      return {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height
      };
    default:
      throw new Error(`Unsupported cardinal side: ${String(side)}`);
  }
}

function projectNativeEdges(edges) {
  return edges.map((edge) => ({
    id: edge.id,
    fromNode: edge.fromNode,
    toNode: edge.toNode,
    ...(edge.fromSide === undefined ? {} : { fromSide: edge.fromSide }),
    ...(edge.toSide === undefined ? {} : { toSide: edge.toSide }),
    ...(edge.label === undefined ? {} : { label: edge.label })
  }));
}

function assertNativeArrow(
  state,
  connectorId,
  expectedRawConnector = undefined
) {
  assert.equal(state.available, true, "Native arrow session is unavailable.");
  const raw = state.rawConnector;
  const resolved = state.resolvedConnector;
  assert.ok(raw, "Raw native-card arrow is unavailable.");
  assert.ok(resolved, "Resolved native-card arrow is unavailable.");
  assert.equal(raw.id, connectorId);
  assert.equal(raw.type, "connector");
  assert.equal(raw.routing, "straight");
  assert.equal(raw.style.markerEnd, "arrow");
  assert.deepEqual(raw.geometry.start.binding, {
    target: { kind: "native", id: nativeArrowSourceId },
    anchor: "right"
  });
  assert.deepEqual(raw.geometry.end.binding, {
    target: { kind: "native", id: nativeArrowTargetId },
    anchor: "left"
  });
  assert.deepEqual(raw.geometry.waypoints, []);
  assert.deepEqual(
    resolved.geometry.start.point,
    cardinalPoint(state.sourceBounds, "right"),
    "Resolved arrow start did not follow the source card."
  );
  assert.deepEqual(
    resolved.geometry.end.point,
    cardinalPoint(state.targetBounds, "left"),
    "Resolved arrow end did not remain on the target card."
  );
  if (expectedRawConnector !== undefined) {
    assert.deepEqual(
      raw,
      expectedRawConnector,
      "Native movement rewrote raw arrow bindings or fallback geometry."
    );
  }
}

async function restoreFixture() {
  let detachRequested = null;
  let remainingBeforeWrite = null;
  let remainingAfterWrite = null;
  let recoveredLateWrites = 0;
  let stableForMs = 0;
  let closeFailure;
  try {
    const detach = evaluateJson(`
      const leaves = app.workspace.getLeavesOfType("canvas")
        .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)})
      if (leaves.length > 0) {
        const keeper = app.workspace.getLeaf("tab");
        await keeper.setViewState({ type: "empty", active: true });
      }
      for (const leaf of leaves) leaf.detach();
      return { requested: leaves.length };
    `);
    detachRequested = detach.requested;
    await delay(250);
    const closedBeforeWrite = evaluateJson(`
      return {
        remaining: app.workspace.getLeavesOfType("canvas")
          .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)})
          .length
      };
    `);
    remainingBeforeWrite = closedBeforeWrite.remaining;
    assert.equal(
      remainingBeforeWrite,
      0,
      "Target Canvas remained open before fixture restoration."
    );
  } catch (error) {
    closeFailure = error;
  }

  // Restore bytes even when the close proof itself failed. In that case the
  // receipt remains red because a still-open view could write again later.
  await writeFile(fixturePath, fixtureBackup);
  // requestSave is debounced independently from leaf teardown. Keep the view
  // closed and absorb any already-scheduled final flush until the exact bytes
  // have remained quiet, rather than declaring success at one lucky instant.
  const quietWindowMs = 1_500;
  const restoreDeadline = Date.now() + 6_000;
  let stableSince = Date.now();
  while (Date.now() < restoreDeadline) {
    await delay(100);
    if ((await readFile(fixturePath, "utf8")) !== fixtureBackup) {
      await writeFile(fixturePath, fixtureBackup);
      recoveredLateWrites += 1;
      stableSince = Date.now();
      continue;
    }
    stableForMs = Date.now() - stableSince;
    if (stableForMs >= quietWindowMs) {
      break;
    }
  }
  try {
    const closedAfterWrite = evaluateJson(`
      return {
        remaining: app.workspace.getLeavesOfType("canvas")
          .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)})
          .length
      };
    `);
    remainingAfterWrite = closedAfterWrite.remaining;
    assert.equal(
      remainingAfterWrite,
      0,
      "Target Canvas reopened while the fixture was being restored."
    );
  } catch (error) {
    closeFailure ??= error;
  }
  const bytesExact =
    (await readFile(fixturePath, "utf8")) === fixtureBackup;
  const restoreState = {
    detachRequested,
    remainingBeforeWrite,
    remainingAfterWrite,
    recoveredLateWrites,
    stableForMs,
    bytesExact
  };
  if (!bytesExact) {
    throw Object.assign(
      new Error("Fixture bytes were not restored exactly."),
      { restoreState }
    );
  }
  if (closeFailure !== undefined) {
    throw Object.assign(
      new Error("Fixture bytes were restored, but closed-view stability was not proven.", {
        cause: closeFailure
      }),
      { restoreState }
    );
  }
  if (stableForMs < quietWindowMs) {
    throw Object.assign(
      new Error("Fixture bytes were restored, but no closed-view quiet window was proven."),
      { restoreState }
    );
  }
  return restoreState;
}

assertObsidianRunning();

try {
  const consoleProbe = obsidian("dev:console", "level=error");
  if (/Debugger not attached/i.test(consoleProbe)) {
    obsidian("dev:debug", "on");
    attachedDebugger = true;
    await delay(250);
  }
  quietWindow = beginQuietObsidianWindow(evaluateJson, "human");
  obsidian("dev:errors", "clear");
  obsidian("dev:console", "clear");
  result.window = quietWindow.state;
  result.preflight = await restoreFixture();
  obsidian("dev:errors", "clear");
  obsidian("dev:console", "clear");
  obsidian("open", `path=${fixture}`);
  obsidian("plugin:reload", "id=canvas-drawing");
  result.window = settleObsidianWindow();
  assert.equal(
    result.window.backgroundThrottling,
    false,
    "The background Lab renderer remained throttled."
  );
  await delay(500);

  const proof = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) {
      throw new Error("Target Canvas Drawing session is unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    canvas.zoomToFit();
    canvas.setViewport(canvas.tx, canvas.ty, canvas.tZoom);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const tools = session.tools;
    const surface = session.host.interactionElement();
    if (!tools || !surface) throw new Error("Human tool controller is unavailable");

    const toolbar = session.toolbar?.element;
    if (!(toolbar instanceof HTMLElement)) {
      throw new Error("Canvas Drawing toolbar is unavailable");
    }
    const toolbarParent = toolbar.parentElement;
    const toolRail = toolbar.querySelector(".canvas-drawing-toolbar__tools");
    const toolbarRect = toolbar.getBoundingClientRect();
    const surfaceRect = surface.getBoundingClientRect();
    const toolbarStyle = getComputedStyle(toolbar);
    const toolRailStyle =
      toolRail instanceof HTMLElement ? getComputedStyle(toolRail) : null;
    const leftOffset = toolbarRect.left - surfaceRect.left;
    const centerOffset =
      toolbarRect.top + toolbarRect.height / 2 -
      (surfaceRect.top + surfaceRect.height / 2);
    if (
      toolbar.dataset.placement !== "left-rail" ||
      toolbarParent !== surface ||
      !(toolRail instanceof HTMLElement) ||
      toolbarStyle.position !== "absolute" ||
      toolbarStyle.flexDirection !== "column" ||
      toolRailStyle?.flexDirection !== "column" ||
      Math.abs(toolbarRect.width - 34) > 2 ||
      toolbarRect.height <= toolbarRect.width * 4 ||
      leftOffset < 8 ||
      leftOffset > 32 ||
      Math.abs(centerOffset) > 2
    ) {
      throw new Error("Toolbar did not become the view-local left Canvas rail");
    }
    const railProof = {
      placement: toolbar.dataset.placement,
      parentIsCanvasWrapper: toolbarParent === surface,
      position: toolbarStyle.position,
      flexDirection: toolRailStyle.flexDirection,
      rect: {
        width: toolbarRect.width,
        expectedWidth: 34,
        widthTolerance: 2,
        height: toolbarRect.height,
        leftOffset,
        centerOffset
      }
    };

    const beforeIds = new Set(
      session.readWorkspace().document.elements.map((element) => element.id)
    );
    const historyBefore = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    const viewport = session.getViewportBounds();
    const nativeBoundsAtStart = session.readWorkspace().nativeNodes.map(
      (node) => node.bounds
    );
    const baseEnvelope = { left: 280, right: 360, top: 160, bottom: 180 };
    const base = [0.25, 0.45, 0.65, 0.8].flatMap((yRatio) =>
      [0.25, 0.45, 0.65, 0.8].map((xRatio) => ({
        x: viewport.x + viewport.width * xRatio,
        y: viewport.y + viewport.height * yRatio
      }))
    ).find((candidate) => {
      const area = {
        x: candidate.x - baseEnvelope.left,
        y: candidate.y - baseEnvelope.top,
        width: baseEnvelope.left + baseEnvelope.right,
        height: baseEnvelope.top + baseEnvelope.bottom
      };
      return (
        area.x >= viewport.x &&
        area.y >= viewport.y &&
        area.x + area.width <= viewport.x + viewport.width &&
        area.y + area.height <= viewport.y + viewport.height &&
        nativeBoundsAtStart.every(
          (bounds) =>
            area.x + area.width < bounds.x ||
            bounds.x + bounds.width < area.x ||
            area.y + area.height < bounds.y ||
            bounds.y + bounds.height < area.y
        )
      );
    });
    if (base === undefined) {
      throw new Error("No visible native-free area is available for drawing proof");
    }

    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
        throw new Error("Canvas client/world transform is not invertible");
      }
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }

    function pointer(world, pointerId, pressure = 0.5, clickCount = 1) {
      return {
        pointerId,
        client: clientAt(world),
        pressure,
        pointerType: "pen",
        primaryButton: true,
        clickCount
      };
    }

    function directToolButton(id) {
      const button = toolbar.querySelector('[data-tool="' + id + '"]');
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error('Toolbar button "' + id + '" is missing');
      }
      return button;
    }

    function activateDirectTool(id) {
      const button = directToolButton(id);
      if (tools.activeTool !== id) button.click();
      if (tools.activeTool !== id || button.getAttribute("aria-pressed") !== "true") {
        throw new Error('Toolbar did not activate "' + id + '"');
      }
      return button;
    }

    function visibleElementsWithin(container, selector) {
      if (!(container instanceof HTMLElement)) return [];
      return [...container.querySelectorAll(selector)].filter((candidate) => {
        if (!(candidate instanceof HTMLElement)) {
          return false;
        }
        let current = candidate;
        while (current instanceof HTMLElement) {
          const style = getComputedStyle(current);
          if (
            current.hidden ||
            style.display === "none" ||
            style.visibility === "hidden"
          ) {
            return false;
          }
          if (current === container) {
            break;
          }
          current = current.parentElement;
        }
        return current === container;
      });
    }

    async function choosePicker(
      picker,
      title,
      tool,
      typePickerActivation = "pointer"
    ) {
      const primary = toolbar.querySelector(
        '[data-tool-picker-primary="' + picker + '"]'
      );
      const mainDisclosure = toolbar.querySelector(
        '[data-tool-picker-disclosure="' + picker + '"]'
      );
      if (
        !(primary instanceof HTMLButtonElement) ||
        mainDisclosure !== null ||
        primary.parentElement?.querySelectorAll(":scope > button").length !== 1
      ) {
        throw new Error(
          'Toolbar family "' + picker + '" is not one primary button'
        );
      }
      const rememberedBefore = primary.dataset.tool;
      if (rememberedBefore === undefined) {
        throw new Error('Toolbar family "' + picker + '" remembers no tool');
      }
      if (tools.activeTool !== rememberedBefore) {
        primary.click();
      }
      if (
        tools.activeTool !== rememberedBefore ||
        primary.getAttribute("aria-pressed") !== "true"
      ) {
        throw new Error(
          'Toolbar family "' + picker + '" did not activate its remembered tool'
        );
      }

      const typePicker = toolbar.querySelector(
        '[data-tool-type-picker="' + picker + '"]'
      );
      const ownerDocument = typePicker?.ownerDocument;
      const ownerWindow = ownerDocument?.defaultView;
      if (
        !ownerDocument ||
        !ownerWindow ||
        ownerDocument !== toolbar.ownerDocument ||
        !(typePicker instanceof ownerWindow.HTMLButtonElement)
      ) {
        throw new Error(
          'Contextual tool type picker "' + picker + '" is missing'
        );
      }
      const contextualTray = typePicker.closest(
        ".canvas-drawing-toolbar__style"
      );
      const typePickerGroup = typePicker.closest(
        ".canvas-drawing-toolbar__group"
      );
      const visibleTypePickers = visibleElementsWithin(
        toolbar,
        "[data-tool-type-picker]"
      );
      const visibleContextGroups =
        contextualTray instanceof ownerWindow.HTMLElement
          ? visibleElementsWithin(
              contextualTray,
              ":scope > .canvas-drawing-toolbar__group"
            )
          : [];
      const contextualRect = contextualTray?.getBoundingClientRect();
      const typePickerRect = typePicker.getBoundingClientRect();
      const mainRailRect = toolbar.getBoundingClientRect();
      if (
        !(contextualTray instanceof ownerWindow.HTMLElement) ||
        !(typePickerGroup instanceof ownerWindow.HTMLElement) ||
        contextualTray.hidden ||
        visibleTypePickers.length !== 1 ||
        visibleTypePickers[0] !== typePicker ||
        visibleContextGroups[0] !== typePickerGroup ||
        typePickerGroup.querySelectorAll(":scope > button").length !== 1 ||
        typePicker.dataset.value !== rememberedBefore ||
        typePicker.getAttribute("aria-haspopup") !== "menu" ||
        contextualRect.left <= mainRailRect.right ||
        typePickerRect.left < contextualRect.left ||
        typePickerRect.right > contextualRect.right
      ) {
        throw new Error(
          'Toolbar family "' +
            picker +
            '" did not expose one aligned contextual type button'
        );
      }

      const menuSection = typePicker.dataset.canvasDrawingMenuSection;
      if (
        typeof menuSection !== "string" ||
        !/^canvas-drawing-picker-[0-9]+-(draw|shape|connector)$/.test(menuSection)
      ) {
        throw new Error(
          'Contextual tool type picker "' + picker + '" has no menu owner'
        );
      }
      if (typePickerActivation === "keyboard") {
        typePicker.focus();
        typePicker.dispatchEvent(
          new ownerWindow.KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true
          })
        );
      } else {
        typePicker.dispatchEvent(
          new ownerWindow.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: typePickerRect.x + typePickerRect.width / 2,
            clientY: typePickerRect.y + typePickerRect.height / 2,
            view: ownerWindow
          })
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (typePicker.getAttribute("aria-expanded") !== "true") {
        throw new Error(
          'Contextual tool type picker "' + picker + '" did not open'
        );
      }
      const ownedItems = [
        ...ownerDocument.querySelectorAll(
          '.menu-item[data-section="' + menuSection + '"]'
        )
      ];
      const ownedMenus = [
        ...new Set(
          ownedItems
            .map((candidate) => candidate.closest(".menu"))
            .filter((candidate) => {
              if (!(candidate instanceof ownerWindow.HTMLElement)) return false;
              const style = ownerWindow.getComputedStyle(candidate);
              return (
                candidate.isConnected &&
                style.display !== "none" &&
                style.visibility !== "hidden"
              );
            })
        )
      ];
      if (ownedMenus.length !== 1) {
        throw new Error(
          'Picker "' + picker + '" did not expose one owned DOM menu'
        );
      }
      const ownedMenu = ownedMenus[0];
      const matchingItems = ownedItems.filter((candidate) => {
        if (
          !(candidate instanceof ownerWindow.HTMLElement) ||
          candidate.closest(".menu") !== ownedMenu
        ) {
          return false;
        }
        const itemTitle = candidate.querySelector(".menu-item-title");
        return itemTitle?.textContent?.trim() === title;
      });
      const item = matchingItems[0];
      if (
        matchingItems.length !== 1 ||
        !(item instanceof ownerWindow.HTMLElement)
      ) {
        throw new Error(
          'Picker menu item "' + title + '" was not uniquely clickable'
        );
      }
      const itemTitles = ownedItems
        .filter((candidate) => candidate.closest(".menu") === ownedMenu)
        .map((candidate) => {
          const itemTitle = candidate.querySelector(".menu-item-title");
          return itemTitle?.textContent?.trim() ?? "";
        });
      item.click();
      await new Promise((resolve) => setTimeout(resolve, 50));

      if (
        primary.dataset.tool !== tool ||
        primary.getAttribute("aria-pressed") !== "true" ||
        tools.activeTool !== tool ||
        typePicker.dataset.value !== tool ||
        typePicker.getAttribute("aria-expanded") !== "false"
      ) {
        throw new Error('Picker did not activate and remember "' + title + '"');
      }
      return {
        picker,
        title,
        tool,
        activation: "menu-item",
        familyActivation: {
          rememberedBefore,
          pressed: primary.getAttribute("aria-pressed")
        },
        typePickerActivation,
        ownerDocument: ownerDocument === toolbar.ownerDocument,
        contextual: {
          picker: typePicker.dataset.toolTypePicker,
          value: typePicker.dataset.value,
          firstVisibleGroup: visibleContextGroups[0] === typePickerGroup,
          opensRight: contextualRect.left > mainRailRect.right
        },
        menuSection,
        menuClass: ownedMenu?.className ?? null,
        menuItems: itemTitles,
        remembered: primary.dataset.tool,
        pressed: primary.getAttribute("aria-pressed")
      };
    }

    function currentElements() {
      return session.readWorkspace().document.elements;
    }

    function createdElement(predicate) {
      const matches = currentElements().filter(
        (element) => !beforeIds.has(element.id) && predicate(element)
      );
      const element = matches.at(-1);
      if (!element) throw new Error("Expected human-created element is missing");
      beforeIds.add(element.id);
      return element;
    }

    const drawPrimary = toolbar.querySelector(
      '[data-tool-picker-primary="draw"]'
    );
    const directPen = toolRail.querySelector(':scope > button[data-tool="pen"]');
    const directMarker = toolRail.querySelector(
      ':scope > button[data-tool="marker"]'
    );
    if (
      !(drawPrimary instanceof HTMLButtonElement) ||
      drawPrimary.dataset.tool !== "pen" ||
      drawPrimary.parentElement?.querySelectorAll(":scope > button").length !== 1 ||
      directPen !== null ||
      directMarker !== null
    ) {
      throw new Error(
        "Pen and Marker did not collapse into one remembered Draw family"
      );
    }
    drawPrimary.click();
    if (
      tools.activeTool !== "pen" ||
      drawPrimary.getAttribute("aria-pressed") !== "true"
    ) {
      throw new Error("Draw family primary did not activate Pen");
    }
    drawPrimary.click();
    if (
      tools.activeTool !== "select" ||
      drawPrimary.getAttribute("aria-pressed") !== "false"
    ) {
      throw new Error("Clicking the active Pen did not return to Select");
    }
    const historyAfterToggleOff = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    const toggleOffProof = {
      activeTool: tools.activeTool,
      pressed: drawPrimary.getAttribute("aria-pressed"),
      history: historyAfterToggleOff
    };
    drawPrimary.click();
    if (
      tools.activeTool !== "pen" ||
      drawPrimary.getAttribute("aria-pressed") !== "true" ||
      historyAfterToggleOff.current !== historyBefore.current ||
      historyAfterToggleOff.length !== historyBefore.length ||
      canvas.history.current !== historyBefore.current ||
      canvas.history.data.length !== historyBefore.length
    ) {
      throw new Error("Pen toggle changed history or did not reactivate");
    }
    const toolTray = toolbar.querySelector(
      ".canvas-drawing-toolbar__style"
    );
    const toolScope = toolbar.querySelector(
      ".canvas-drawing-toolbar__scope"
    );
    const toolTrayRect = toolTray?.getBoundingClientRect();
    const toolTypePickerIds = visibleElementsWithin(
      toolTray,
      "[data-tool-type-picker]"
    ).map((button) => button.dataset.toolTypePicker);
    if (
      !(toolTray instanceof HTMLElement) ||
      toolTray.hidden ||
      !(toolScope instanceof HTMLElement) ||
      !toolScope.hidden ||
      toolScope.textContent?.trim() !== "" ||
      JSON.stringify(toolTypePickerIds) !== JSON.stringify(["draw"]) ||
      toolTrayRect.width > 36
    ) {
      throw new Error(
        "Draw context did not expose one compact type picker without a repeated tool name"
      );
    }
    const toolContextProof = {
      trayWidth: toolTrayRect.width,
      maxTrayWidth: 36,
      scopeHidden: toolScope.hidden,
      scopeText: toolScope.textContent?.trim() ?? null,
      toolTypePickerIds
    };

    tools.pointerDown(pointer({ x: base.x - 240, y: base.y - 80 }, 91, 0.2));
    tools.pointerMove(pointer({ x: base.x - 190, y: base.y - 104 }, 91, 0.55));
    tools.pointerMove(pointer({ x: base.x - 128, y: base.y - 72 }, 91, 0.86));
    tools.pointerUp(pointer({ x: base.x - 72, y: base.y - 92 }, 91, 0.4));
    const pen = createdElement(
      (element) => element.type === "stroke" && element.brush === "pen"
    );

    drawPrimary.click();
    drawPrimary.click();
    const drawPicker = await choosePicker("draw", "Marker", "marker");
    tools.pointerDown(pointer({ x: base.x - 240, y: base.y - 18 }, 92, 0.45));
    tools.pointerMove(pointer({ x: base.x - 146, y: base.y - 22 }, 92, 0.65));
    tools.pointerUp(pointer({ x: base.x - 58, y: base.y - 16 }, 92, 0.52));
    const marker = createdElement(
      (element) => element.type === "stroke" && element.brush === "marker"
    );

    const shapePicker = await choosePicker(
      "shape",
      "Cylinder",
      "cylinder",
      "keyboard"
    );
    tools.pointerDown(pointer(base, 93));
    tools.pointerMove(pointer({ x: base.x + 140, y: base.y + 90 }, 93));
    tools.pointerUp(pointer({ x: base.x + 140, y: base.y + 90 }, 93));
    const cylinder = createdElement(
      (element) => element.type === "shape" && element.shape === "cylinder"
    );
    const createdBounds = structuredClone(cylinder.geometry.bounds);
    const center = {
      x: createdBounds.x + createdBounds.width / 2,
      y: createdBounds.y + createdBounds.height / 2
    };
    const togglePoint = [
      [0.5, 0.5],
      [0.5, 0.12],
      [0.88, 0.5],
      [0.5, 0.88],
      [0.12, 0.5]
    ].map(([xRatio, yRatio]) => ({
      x: createdBounds.x + createdBounds.width * xRatio,
      y: createdBounds.y + createdBounds.height * yRatio
    })).find(
      (candidate) =>
        session.scene.getElementAt(candidate, 8) === cylinder.id &&
        session.host.hitNativeNode(candidate) === null
    );
    if (togglePoint === undefined) {
      throw new Error(
        "Created cylinder has no visible non-native point for toggle-off proof"
      );
    }
    const shapePrimary = toolbar.querySelector(
      '[data-tool-picker-primary="shape"]'
    );
    const historyBeforeShapeToggle = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    if (
      !(shapePrimary instanceof HTMLButtonElement) ||
      !tools.selection.includes(cylinder.id)
    ) {
      throw new Error("Created cylinder is not selected for toggle-off proof");
    }
    shapePrimary.click();
    const selectClaimedPointer = tools.pointerDown(pointer(togglePoint, 94));
    tools.pointerUp(pointer(togglePoint, 94));
    if (
      tools.activeTool !== "select" ||
      tools.selection.length !== 1 ||
      tools.selection[0] !== cylinder.id ||
      shapePrimary.getAttribute("aria-pressed") !== "false" ||
      surface.dataset.canvasDrawingTool !== "select" ||
      !selectClaimedPointer ||
      canvas.history.current !== historyBeforeShapeToggle.current ||
      canvas.history.data.length !== historyBeforeShapeToggle.length
    ) {
      throw new Error(
        "Tool toggle-off did not return selection ownership to Select: " + JSON.stringify({
          activeTool: tools.activeTool,
          selection: [...tools.selection],
          pressed: shapePrimary.getAttribute("aria-pressed"),
          reflectedTool: surface.dataset.canvasDrawingTool,
          pointerClaimed: selectClaimedPointer,
          historyBefore: historyBeforeShapeToggle,
          historyAfter: {
            current: canvas.history.current,
            length: canvas.history.data.length
          },
          container: cylinder.container ?? null,
          center,
          togglePoint
        })
      );
    }
    const shapeToggleOffProof = {
      activeTool: tools.activeTool,
      selection: [...tools.selection],
      pressed: shapePrimary.getAttribute("aria-pressed"),
      pointerClaimed: selectClaimedPointer,
      history: historyBeforeShapeToggle
    };

    activateDirectTool("select");
    const historyBeforeMarquee = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    const marqueeStart = {
      x: viewport.x - viewport.width - 2_000,
      y: viewport.y - viewport.height - 2_000
    };
    const marqueeEnd = {
      x: createdBounds.x + createdBounds.width + 20,
      y: createdBounds.y + createdBounds.height + 20
    };
    tools.pointerDown(pointer(marqueeStart, 95));
    tools.pointerMove(pointer(marqueeEnd, 95));
    tools.pointerUp(pointer(marqueeEnd, 95));
    const marqueeSelection = [...tools.selection];
    if (!marqueeSelection.includes(cylinder.id)) {
      throw new Error("Blank-space marquee did not select the cylinder");
    }

    tools.pointerDown(pointer(marqueeStart, 96));
    tools.pointerUp(pointer(marqueeStart, 96));
    if (tools.selection.length !== 0) {
      throw new Error("Blank click did not clear the marquee selection");
    }

    tools.pointerDown(pointer(togglePoint, 97));
    tools.pointerUp(pointer(togglePoint, 97));
    if (
      tools.selection.length !== 1 ||
      tools.selection[0] !== cylinder.id ||
      canvas.history.current !== historyBeforeMarquee.current ||
      canvas.history.data.length !== historyBeforeMarquee.length
    ) {
      throw new Error("Direct selection did not isolate the cylinder without history");
    }

    // The drawing owner positions one listener-bearing contextual row from
    // the rendered selection contour on the next frame.
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );

    let contextualTray = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = surface.querySelector(
        '.canvas-drawing-toolbar > .canvas-drawing-toolbar__style[data-scope="selection"]'
      );
      if (
        candidate instanceof HTMLElement &&
        candidate.isConnected &&
        candidate.getBoundingClientRect().width > 0
      ) {
        contextualTray = candidate;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const drawingToolbar = contextualTray?.parentElement ?? null;
    const propertiesTrigger = contextualTray?.querySelector(
      '[data-selection-properties="trigger"]'
    );
    const propertiesMount = contextualTray?.querySelector(
      '[data-selection-properties="panel"]'
    );
    const inspector = session.inspector?.element;
    const standaloneInspectors = [
      ...surface.querySelectorAll(".canvas-drawing-inspector")
    ].filter(
      (candidate) =>
        !(contextualTray instanceof HTMLElement) ||
        !contextualTray.contains(candidate)
    );
    const exactFields =
      inspector instanceof HTMLElement
        ? [...inspector.querySelectorAll("input, select")].map((control) =>
            control.getAttribute("aria-label")
          )
        : [];
    const requiredExactFields = [
      "Label",
      "X",
      "Y",
      "Width",
      "Height",
      "Rotation",
      "Tick spacing",
      "Cycles",
      "Phase",
      "Arc start",
      "Arc sweep",
      "Brace style",
      "Unit",
      "Angle unit",
      "Scale",
      "Precision"
    ];
    const stylePickerIds =
      contextualTray instanceof HTMLElement
        ? [...contextualTray.querySelectorAll("[data-style-picker]")].map(
            (button) => button.dataset.stylePicker
          )
        : [];
    const selectionToolTypePickerIds = visibleElementsWithin(
      contextualTray,
      "[data-tool-type-picker]"
    ).map((button) => button.dataset.toolTypePicker);
    const styleGroups =
      contextualTray instanceof HTMLElement
        ? [
            ...contextualTray.querySelectorAll(
              ".canvas-drawing-toolbar__group"
            )
          ]
        : [];
    const contextualTrayRect = contextualTray?.getBoundingClientRect();
    const selectionAdorner = surface.querySelector(
      'g[data-selection-contour]'
    );
    const selectionAdornerRect = selectionAdorner?.getBoundingClientRect();
    const selectionPlacement =
      !contextualTrayRect || !selectionAdornerRect
        ? undefined
        : contextualTrayRect.bottom <= selectionAdornerRect.top + 1
          ? "above"
          : contextualTrayRect.top >= selectionAdornerRect.bottom - 1
            ? "below"
            : undefined;
    const selectionActions = visibleElementsWithin(
      contextualTray,
      "[data-selection-action]"
    ).map((button) => button.dataset.selectionAction);
    const trayInsideSurface =
      contextualTrayRect &&
      contextualTrayRect.left >= surfaceRect.left - 1 &&
      contextualTrayRect.right <= surfaceRect.right + 1;
    const trayAgainstSelection =
      !contextualTrayRect || !selectionAdornerRect
        ? false
        : selectionPlacement === "above"
        ? contextualTrayRect.bottom <= selectionAdornerRect.top + 1
        : selectionPlacement === "below"
          ? contextualTrayRect.top >= selectionAdornerRect.bottom - 1
          : false;
    if (
      !(contextualTray instanceof HTMLElement) ||
      contextualTray.hidden ||
      !(drawingToolbar instanceof HTMLElement) ||
      !drawingToolbar.classList.contains("canvas-drawing-toolbar") ||
      contextualTray.parentElement !== drawingToolbar ||
      !(selectionAdorner instanceof SVGGElement) ||
      !(propertiesTrigger instanceof HTMLButtonElement) ||
      !(propertiesMount instanceof HTMLElement) ||
      !(inspector instanceof HTMLElement) ||
      inspector.hidden ||
      inspector.parentElement !== propertiesMount ||
      !contextualTray.contains(inspector) ||
      propertiesMount.parentElement !== contextualTray ||
      contextualTray.querySelectorAll(".canvas-drawing-inspector").length !== 1 ||
      contextualTray.querySelectorAll('[data-selection-properties="trigger"]').length !== 1 ||
      contextualTray.querySelectorAll('[data-selection-properties="panel"]').length !== 1 ||
      standaloneInspectors.length !== 0 ||
      getComputedStyle(contextualTray).position !== "absolute" ||
      getComputedStyle(contextualTray).flexDirection !== "row" ||
      contextualTray.dataset.scope !== "selection" ||
      contextualTray.dataset.positioned !== "true" ||
      !trayInsideSurface ||
      !trayAgainstSelection ||
      contextualTrayRect.width <= contextualTrayRect.height * 3 ||
      JSON.stringify(stylePickerIds) !==
        JSON.stringify(["ink", "width", "dash", "fill", "opacity", "plane"]) ||
      selectionToolTypePickerIds.length !== 0 ||
      JSON.stringify(selectionActions) !==
        JSON.stringify(["arrange", "duplicate", "delete"]) ||
      styleGroups.some(
        (group) =>
          group.querySelectorAll(":scope > button").length !==
          (group.classList.contains(
            "canvas-drawing-toolbar__selection-actions"
          )
            ? 3
            : 1)
      ) ||
      propertiesTrigger.getAttribute("aria-haspopup") !== "dialog" ||
      propertiesTrigger.getAttribute("aria-expanded") !== "false" ||
      propertiesTrigger.getAttribute("aria-controls") !== propertiesMount.id ||
      !propertiesMount.hidden ||
      requiredExactFields.some((field) => !exactFields.includes(field))
    ) {
      throw new Error(
        "Selection parameters did not form one drawing-owned contextual row: " +
          JSON.stringify({
            contextualTray: contextualTray instanceof HTMLElement,
            nativeSelection: session.host.getNativeSelection(),
            hidden: contextualTray?.hidden ?? null,
            drawingToolbar: drawingToolbar instanceof HTMLElement,
            drawingParent:
              contextualTray?.parentElement === drawingToolbar,
            selectionContour: selectionAdorner instanceof SVGGElement,
            propertiesTrigger: propertiesTrigger instanceof HTMLButtonElement,
            propertiesMount: propertiesMount instanceof HTMLElement,
            inspector: inspector instanceof HTMLElement,
            inspectorHidden: inspector?.hidden ?? null,
            inspectorParent:
              inspector?.parentElement === propertiesMount,
            trayContainsInspector:
              contextualTray?.contains(inspector ?? null) ?? false,
            propertiesParent:
              propertiesMount?.parentElement === contextualTray,
            inspectorCount:
              contextualTray?.querySelectorAll(
                ".canvas-drawing-inspector"
              ).length ?? null,
            triggerCount:
              contextualTray?.querySelectorAll(
                '[data-selection-properties="trigger"]'
              ).length ?? null,
            panelCount:
              contextualTray?.querySelectorAll(
                '[data-selection-properties="panel"]'
              ).length ?? null,
            standaloneInspectors: standaloneInspectors.length,
            position:
              contextualTray instanceof HTMLElement
                ? getComputedStyle(contextualTray).position
                : null,
            direction:
              contextualTray instanceof HTMLElement
                ? getComputedStyle(contextualTray).flexDirection
                : null,
            scope: contextualTray?.dataset.scope ?? null,
            positioned: contextualTray?.dataset.positioned ?? null,
            trayInsideSurface,
            trayAgainstSelection,
            trayRect: contextualTrayRect,
            contourRect: selectionAdornerRect,
            stylePickerIds,
            selectionToolTypePickerIds,
            selectionActions,
            groupButtonCounts: styleGroups.map(
              (group) =>
                group.querySelectorAll(":scope > button").length
            ),
            triggerPopup:
              propertiesTrigger?.getAttribute("aria-haspopup") ?? null,
            triggerExpanded:
              propertiesTrigger?.getAttribute("aria-expanded") ?? null,
            triggerControls:
              propertiesTrigger?.getAttribute("aria-controls") ?? null,
            propertiesId: propertiesMount?.id ?? null,
            propertiesHidden: propertiesMount?.hidden ?? null,
            missingFields: requiredExactFields.filter(
              (field) => !exactFields.includes(field)
            )
          })
      );
    }

    const trayWidthBeforeOpen = contextualTrayRect.width;
    const historyBeforeExactOpen = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    propertiesTrigger.click();
    const openTrayRect = contextualTray.getBoundingClientRect();
    const propertiesRect = propertiesMount.getBoundingClientRect();
    const flyoutAgainstTray =
      selectionPlacement === "above"
        ? propertiesRect.bottom <= openTrayRect.top + 1
        : propertiesRect.top >= openTrayRect.bottom - 1;
    const flyoutInsideSurface =
      propertiesRect.left >= surfaceRect.left - 1 &&
      propertiesRect.right <= surfaceRect.right + 1 &&
      propertiesRect.top >= surfaceRect.top - 1 &&
      propertiesRect.bottom <= surfaceRect.bottom + 1;
    const exactInputs = new Map(
      [...inspector.querySelectorAll("input, select")].map((control) => [
        control.getAttribute("aria-label"),
        control
      ])
    );
    if (
      propertiesTrigger.getAttribute("aria-expanded") !== "true" ||
      propertiesMount.hidden ||
      propertiesMount.dataset.open !== "true" ||
      getComputedStyle(propertiesMount).position !== "absolute" ||
      getComputedStyle(propertiesMount).display === "none" ||
      !flyoutAgainstTray ||
      !flyoutInsideSurface ||
      Math.abs(openTrayRect.width - trayWidthBeforeOpen) > 0.5 ||
      Math.abs(openTrayRect.height - contextualTrayRect.height) > 0.5 ||
      ["Label", "X", "Y", "Width", "Height"].some((field) => {
        const control = exactInputs.get(field);
        return !(control instanceof HTMLInputElement) || control.disabled;
      }) ||
      canvas.history.current !== historyBeforeExactOpen.current ||
      canvas.history.data.length !== historyBeforeExactOpen.length
    ) {
      throw new Error(
        "Exact properties did not open from the stable selection row: " +
          JSON.stringify({
            expanded: propertiesTrigger.getAttribute("aria-expanded"),
            hidden: propertiesMount.hidden,
            open: propertiesMount.dataset.open,
            position: getComputedStyle(propertiesMount).position,
            display: getComputedStyle(propertiesMount).display,
            flyoutAgainstTray,
            flyoutInsideSurface,
            placement: selectionPlacement,
            trayBefore: contextualTrayRect,
            trayOpen: openTrayRect,
            propertiesRect,
            surfaceRect,
            historyBeforeExactOpen,
            history: {
              current: canvas.history.current,
              length: canvas.history.data.length
            }
          })
      );
    }

    const exactBefore = structuredClone(
      currentElements().find((element) => element.id === cylinder.id)
    );
    if (exactBefore?.type !== "shape" || exactBefore.geometry.kind !== "shape") {
      throw new Error("Cylinder is unavailable before exact-property editing");
    }
    const labelInput = exactInputs.get("Label");
    const xInput = exactInputs.get("X");
    const yInput = exactInputs.get("Y");
    const widthInput = exactInputs.get("Width");
    const heightInput = exactInputs.get("Height");
    if (
      !(labelInput instanceof HTMLInputElement) ||
      !(xInput instanceof HTMLInputElement) ||
      !(yInput instanceof HTMLInputElement) ||
      !(widthInput instanceof HTMLInputElement) ||
      !(heightInput instanceof HTMLInputElement)
    ) {
      throw new Error("Exact Label/X/Y/Width/Height inputs are unavailable");
    }
    labelInput.value = "Exact cylinder";
    labelInput.dispatchEvent(new Event("change", { bubbles: true }));
    const exactTargetBounds = {
      x: exactBefore.geometry.bounds.x + 11,
      y: exactBefore.geometry.bounds.y + 7,
      width: exactBefore.geometry.bounds.width + 13,
      height: exactBefore.geometry.bounds.height + 9
    };
    xInput.value = String(exactTargetBounds.x);
    yInput.value = String(exactTargetBounds.y);
    widthInput.value = String(exactTargetBounds.width);
    heightInput.value = String(exactTargetBounds.height);
    heightInput.dispatchEvent(new Event("change", { bubbles: true }));
    const exactEdited = currentElements().find(
      (element) => element.id === cylinder.id
    );
    if (
      exactEdited?.type !== "shape" ||
      exactEdited.geometry.kind !== "shape" ||
      exactEdited.label !== "Exact cylinder" ||
      JSON.stringify(exactEdited.geometry.bounds) !==
        JSON.stringify(exactTargetBounds) ||
      canvas.history.current !== historyBeforeExactOpen.current + 2 ||
      propertiesMount.hidden ||
      propertiesTrigger.getAttribute("aria-expanded") !== "true"
    ) {
      throw new Error(
        "Exact fields did not commit through the selected element owner"
      );
    }

    canvas.undo();
    await new Promise((resolve) => setTimeout(resolve, 250));
    canvas.undo();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const exactRestored = currentElements().find(
      (element) => element.id === cylinder.id
    );
    if (
      JSON.stringify(exactRestored) !== JSON.stringify(exactBefore) ||
      canvas.history.current !== historyBeforeExactOpen.current ||
      propertiesMount.hidden ||
      propertiesTrigger.getAttribute("aria-expanded") !== "true" ||
      tools.selection.length !== 1 ||
      tools.selection[0] !== cylinder.id
    ) {
      throw new Error(
        "Undo did not restore exact fields while keeping the same target open: " +
          JSON.stringify({
            restored: exactRestored,
            expected: exactBefore,
            history: {
              current: canvas.history.current,
              expected: historyBeforeExactOpen.current
            },
            propertiesHidden: propertiesMount.hidden,
            expanded: propertiesTrigger.getAttribute("aria-expanded"),
            selection: [...tools.selection],
            target: cylinder.id,
            nativeSelection: session.host.getNativeSelection(),
            trayConnected: contextualTray.isConnected,
            trayParent: contextualTray.parentElement?.className ?? null
          })
      );
    }

    const historyBeforeExactClose = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    const documentBeforeExactClose = JSON.stringify(
      session.readWorkspace().document
    );
    propertiesTrigger.click();
    if (
      propertiesTrigger.getAttribute("aria-expanded") !== "false" ||
      !propertiesMount.hidden ||
      propertiesMount.dataset.open !== "false" ||
      canvas.history.current !== historyBeforeExactClose.current ||
      canvas.history.data.length !== historyBeforeExactClose.length ||
      JSON.stringify(session.readWorkspace().document) !==
        documentBeforeExactClose ||
      tools.selection.length !== 1 ||
      tools.selection[0] !== cylinder.id
    ) {
      throw new Error("Closing exact properties changed the Canvas");
    }

    propertiesTrigger.click();
    tools.setSelection([pen.id]);
    const strokeStylePickerIds = visibleElementsWithin(
      contextualTray,
      "[data-style-picker]"
    ).map((button) => button.dataset.stylePicker);
    if (
      propertiesTrigger.getAttribute("aria-expanded") !== "false" ||
      !propertiesMount.hidden ||
      contextualTray.dataset.positioned !== "true" ||
      JSON.stringify(strokeStylePickerIds) !==
        JSON.stringify(["ink", "width", "opacity", "plane"])
    ) {
      throw new Error(
        "Freehand selection did not expose its applicable anchored parameters: " +
          JSON.stringify({
            expanded: propertiesTrigger.getAttribute("aria-expanded"),
            propertiesHidden: propertiesMount.hidden,
            positioned: contextualTray.dataset.positioned,
            strokeStylePickerIds
          })
      );
    }
    tools.setSelection([cylinder.id]);
    const contextualTrayProof = {
      inspectorParent: propertiesMount.className,
      standaloneInspectors: standaloneInspectors.length,
      trayPosition: getComputedStyle(contextualTray).position,
      trayDirection: getComputedStyle(contextualTray).flexDirection,
      anchor: {
        adorner: {
          left: selectionAdornerRect.left,
          top: selectionAdornerRect.top,
          right: selectionAdornerRect.right,
          bottom: selectionAdornerRect.bottom
        },
        placement: selectionPlacement,
        insideSurface: trayInsideSurface,
        againstSelection: trayAgainstSelection
      },
      traySize: {
        beforeOpen: trayWidthBeforeOpen,
        whileOpen: openTrayRect.width,
        height: openTrayRect.height
      },
      toolTypePickerIds: selectionToolTypePickerIds,
      selectionActions,
      stylePickerIds,
      strokeStylePickerIds,
      compactStyleGroups: true,
      trigger: {
        data: propertiesTrigger.dataset.selectionProperties,
        controls: propertiesTrigger.getAttribute("aria-controls"),
        expandedAfterClose: propertiesTrigger.getAttribute("aria-expanded")
      },
      flyout: {
        data: propertiesMount.dataset.selectionProperties,
        position: getComputedStyle(propertiesMount).position,
        againstTray: flyoutAgainstTray,
        insideSurface: flyoutInsideSurface
      },
      fields: exactFields,
      exactEdit: {
        label: "Exact cylinder",
        bounds: exactTargetBounds,
        commits: 2,
        undoRestored: true,
        sameTargetStayedOpen: true,
        closeWasReadOnly: true,
        targetChangeClosed: true
      }
    };

    const trayBeforeMove = contextualTray.getBoundingClientRect();
    const adornerBeforeMove = surface
      .querySelector('g[data-selection-contour]')
      ?.getBoundingClientRect();
    if (!adornerBeforeMove) {
      throw new Error("Selection contour disappeared before move");
    }
    tools.pointerDown(pointer(togglePoint, 98));
    tools.pointerMove(
      pointer({ x: togglePoint.x + 73, y: togglePoint.y - 47 }, 98)
    );
    tools.pointerUp(
      pointer({ x: togglePoint.x + 73, y: togglePoint.y - 47 }, 98)
    );
    const moved = currentElements().find((element) => element.id === cylinder.id);
    if (moved?.type !== "shape" || moved.geometry.kind !== "shape") {
      throw new Error("Moved cylinder is unavailable");
    }
    const movedBounds = structuredClone(moved.geometry.bounds);
    if (movedBounds.x === createdBounds.x && movedBounds.y === createdBounds.y) {
      throw new Error("Select tool did not move the rectangle");
    }
    const movedAdorner = surface.querySelector(
      'g[data-selection-contour]'
    );
    const movedAdornerRect = movedAdorner?.getBoundingClientRect();
    if (!(movedAdorner instanceof SVGGElement) || !movedAdornerRect) {
      throw new Error("Selection contour disappeared after move");
    }
    const trayAfterMove = contextualTray.getBoundingClientRect();
    const menuMove = {
      x:
        trayAfterMove.left +
        trayAfterMove.width / 2 -
        (trayBeforeMove.left + trayBeforeMove.width / 2),
      y:
        trayAfterMove.top +
        trayAfterMove.height / 2 -
        (trayBeforeMove.top + trayBeforeMove.height / 2)
    };
    const adornerMove = {
      x:
        movedAdornerRect.left +
        movedAdornerRect.width / 2 -
        (adornerBeforeMove.left + adornerBeforeMove.width / 2),
      y:
        movedAdornerRect.top +
        movedAdornerRect.height / 2 -
        (adornerBeforeMove.top + adornerBeforeMove.height / 2)
    };
    if (
      contextualTray.dataset.positioned !== "true" ||
      Math.hypot(menuMove.x, menuMove.y) <= 1 ||
      Math.abs(menuMove.x - adornerMove.x) > 2 ||
      Math.abs(menuMove.y - adornerMove.y) > 2
    ) {
      throw new Error("Drawing selection row did not follow the moved contour");
    }
    const selectionToolbarFollow = {
      menuMove,
      adornerMove,
      tolerance: 2
    };

    const resizeStart = {
      x: movedBounds.x + movedBounds.width,
      y: movedBounds.y + movedBounds.height
    };
    tools.pointerDown(pointer(resizeStart, 99));
    tools.pointerMove(
      pointer({ x: resizeStart.x + 58, y: resizeStart.y + 36 }, 99)
    );
    tools.pointerUp(
      pointer({ x: resizeStart.x + 58, y: resizeStart.y + 36 }, 99)
    );
    const resized = currentElements().find((element) => element.id === cylinder.id);
    if (resized?.type !== "shape" || resized.geometry.kind !== "shape") {
      throw new Error("Resized cylinder is unavailable");
    }
    const resizedBounds = structuredClone(resized.geometry.bounds);
    if (
      resizedBounds.width <= movedBounds.width ||
      resizedBounds.height <= movedBounds.height
    ) {
      throw new Error("Selection handle did not enlarge the rectangle");
    }

    const historyAfterResize = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    canvas.undo();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const undoElement = currentElements().find(
      (element) => element.id === cylinder.id
    );
    if (undoElement?.type !== "shape" || undoElement.geometry.kind !== "shape") {
      throw new Error("Undo cylinder is unavailable");
    }
    const undoBounds = structuredClone(undoElement.geometry.bounds);
    if (
      undoBounds.x !== movedBounds.x ||
      undoBounds.y !== movedBounds.y ||
      undoBounds.width !== movedBounds.width ||
      undoBounds.height !== movedBounds.height
    ) {
      throw new Error("One Undo did not restore the pre-resize bounds");
    }

    canvas.redo();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const redoElement = currentElements().find(
      (element) => element.id === cylinder.id
    );
    if (redoElement?.type !== "shape" || redoElement.geometry.kind !== "shape") {
      throw new Error("Redo cylinder is unavailable");
    }
    const redoBounds = structuredClone(redoElement.geometry.bounds);
    if (
      redoBounds.x !== resizedBounds.x ||
      redoBounds.y !== resizedBounds.y ||
      redoBounds.width !== resizedBounds.width ||
      redoBounds.height !== resizedBounds.height
    ) {
      throw new Error("One Redo did not restore the resize");
    }

    const connectorPicker = await choosePicker(
      "connector",
      "Polyline",
      "polyline"
    );
    const polylinePoints = [
      { x: base.x + 210, y: base.y - 80 },
      { x: base.x + 300, y: base.y - 25 },
      { x: base.x + 235, y: base.y + 45 }
    ];
    for (const point of polylinePoints) {
      tools.pointerDown(pointer(point, 100));
      tools.pointerUp(pointer(point, 100));
    }
    surface.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    const polyline = createdElement(
      (element) => element.type === "shape" && element.shape === "polyline"
    );
    const polylineStylePickerIds = visibleElementsWithin(
      contextualTray,
      "[data-style-picker]"
    ).map((button) => button.dataset.stylePicker);
    if (
      tools.selection.length !== 1 ||
      tools.selection[0] !== polyline.id ||
      contextualTray.dataset.positioned !== "true" ||
      JSON.stringify(polylineStylePickerIds) !==
        JSON.stringify(["ink", "width", "dash", "opacity", "plane"])
    ) {
      throw new Error(
        "Linear selection did not expose its applicable anchored parameters"
      );
    }

    const historyAfter = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    if (historyAfter.current !== historyBefore.current + 6) {
      throw new Error(
        "Six human commits must add exactly six native history states: " +
          JSON.stringify({ before: historyBefore, after: historyAfter })
      );
    }

    return {
      ids: {
        pen: pen.id,
        marker: marker.id,
        cylinder: cylinder.id,
        polyline: polyline.id
      },
      tools: ["pen", "marker", "cylinder", "select", "polyline"],
      rail: railProof,
      pickers: {
        draw: drawPicker,
        shape: shapePicker,
        connector: connectorPicker
      },
      toggleOff: toggleOffProof,
      toolContext: toolContextProof,
      shapeToggleOff: shapeToggleOffProof,
      marqueeSelection,
      contextualTray: contextualTrayProof,
      polylineStylePickerIds,
      selectionToolbarFollow,
      bounds: {
        created: createdBounds,
        moved: movedBounds,
        resized: resizedBounds,
        undo: undoBounds,
        redo: redoBounds
      },
      history: {
        before: historyBefore,
        beforeMarquee: historyBeforeMarquee,
        afterResize: historyAfterResize,
        after: historyAfter
      },
      selection: tools.selection
    };
  `, { timeoutMs: 60_000 });
  result.proof = proof;

  await waitForLiveState(
    () =>
      evaluateJson(`
        const leaf = app.workspace.getLeavesOfType("canvas")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
        const canvas = leaf?.view?.canvas;
        return {
          available: canvas !== undefined,
          edgeCount: canvas?.edges?.size ?? 0
        };
      `),
    (value) => value.available === true && value.edgeCount > 0,
    "Native semantic edge runtime after drawing history"
  );

  const domSetup = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) {
      throw new Error("DOM ownership proof session is unavailable");
    }
    const surface = session.host.interactionElement();
    const tools = session.tools;
    session.setTool("select");
    tools.setSelection([]);

    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }
    function descriptor(target) {
      return {
        tag: target?.tagName ?? null,
        className:
          target instanceof Element
            ? [...target.classList].join(" ")
            : null,
        drawingHit:
          target instanceof Element &&
          target.closest("[data-drawing-hit]") !== null,
        pluginUi:
          target instanceof Element &&
          target.closest(
            ".canvas-drawing-toolbar, .canvas-drawing-inspector"
          ) !== null,
        canvasNode:
          target instanceof Element &&
          target.closest(".canvas-node") !== null
      };
    }
    function inside(rect, point, margin = 8) {
      return (
        point.x >= rect.left + margin &&
        point.x <= rect.right - margin &&
        point.y >= rect.top + margin &&
        point.y <= rect.bottom - margin
      );
    }
    function nativeInteractionState() {
      return {
        selection: session.host.getNativeSelection(),
        viewport: session.getViewportBounds(),
        history: {
          current: canvas.history.current,
          length: canvas.history.data.length
        }
      };
    }

    const workspace = session.readWorkspace();
    const cylinder = workspace.document.elements.find(
      (element) => element.id === ${JSON.stringify(proof.ids.cylinder)}
    );
    if (cylinder?.type !== "shape" || cylinder.geometry.kind !== "shape") {
      throw new Error("DOM ownership cylinder is unavailable");
    }
    const bounds = cylinder.geometry.bounds;
    const surfaceRect = surface.getBoundingClientRect();
    const viewport = session.getViewportBounds();
    const selectionHitTolerance =
      8 * (
        surface.clientWidth > 0
          ? viewport.width / surface.clientWidth
          : 1
      );
    const selectionPointRatios = [
      [0.5, 0.5],
      [0.5, 0.12],
      [0.88, 0.5],
      [0.5, 0.88],
      [0.12, 0.5]
    ];
    let center = null;
    let centerClient = null;
    for (const [xRatio, yRatio] of selectionPointRatios) {
      const candidate = {
        x: bounds.x + bounds.width * xRatio,
        y: bounds.y + bounds.height * yRatio
      };
      const client = clientAt(candidate);
      const target = document.elementFromPoint(client.x, client.y);
      if (
        inside(surfaceRect, client) &&
        session.scene.getElementAt(
          candidate,
          selectionHitTolerance
        ) === cylinder.id &&
        session.host.hitNativeNode(candidate) === null &&
        !session.host.isNativeCanvasTarget(target)
      ) {
        center = candidate;
        centerClient = client;
        break;
      }
    }
    if (center === null || centerClient === null) {
      throw new Error(
        "DOM ownership cylinder has no visible non-native selection point"
      );
    }
    const ratios = [
      [0.03, 0.03],
      [0.97, 0.03],
      [0.97, 0.82],
      [0.03, 0.82],
      [0.15, 0.15],
      [0.85, 0.15],
      [0.85, 0.75],
      [0.15, 0.75]
    ];
    let marquee = null;
    for (const [xRatio, yRatio] of ratios) {
      const start = {
        x: viewport.x + viewport.width * xRatio,
        y: viewport.y + viewport.height * yRatio
      };
      const xSide =
        start.x < bounds.x - 12
          ? "left"
          : start.x > bounds.x + bounds.width + 12
            ? "right"
            : null;
      const ySide =
        start.y < bounds.y - 12
          ? "top"
          : start.y > bounds.y + bounds.height + 12
            ? "bottom"
            : null;
      if (
        xSide === null ||
        ySide === null ||
        session.scene.getElementAt(
          start,
          selectionHitTolerance
        ) !== null ||
        workspace.nativeNodes.some(
          (node) =>
            start.x >= node.bounds.x &&
            start.x <= node.bounds.x + node.bounds.width &&
            start.y >= node.bounds.y &&
            start.y <= node.bounds.y + node.bounds.height
        )
      ) {
        continue;
      }
      const end = {
        x:
          xSide === "left"
            ? bounds.x + bounds.width + 12
            : bounds.x - 12,
        y:
          ySide === "top"
            ? bounds.y + bounds.height + 12
            : bounds.y - 12
      };
      const startClient = clientAt(start);
      const endClient = clientAt(end);
      const startTarget = document.elementFromPoint(
        startClient.x,
        startClient.y
      );
      const marqueeBounds = {
        minX: Math.min(start.x, end.x),
        minY: Math.min(start.y, end.y),
        maxX: Math.max(start.x, end.x),
        maxY: Math.max(start.y, end.y)
      };
      const expectedNativeIds = workspace.nativeNodes
        .filter(
          (node) =>
            node.bounds.x <= marqueeBounds.maxX &&
            node.bounds.x + node.bounds.width >= marqueeBounds.minX &&
            node.bounds.y <= marqueeBounds.maxY &&
            node.bounds.y + node.bounds.height >= marqueeBounds.minY
        )
        .map((node) => node.id)
        .sort();
      // Canvas auto-pans a native marquee near the viewport rim. Keep both
      // ends in the stable interior so drawing and native owners observe the
      // same world rectangle for the entire real pointer sequence.
      if (
        inside(surfaceRect, startClient, 96) &&
        inside(surfaceRect, endClient, 96) &&
        expectedNativeIds.length > 0 &&
        !session.host.isNativeCanvasTarget(startTarget) &&
        !session.host.isCanvasChromeTarget(startTarget) &&
        !(
          startTarget instanceof Element &&
          startTarget.closest(
            ".canvas-drawing-toolbar, .canvas-drawing-inspector"
          ) !== null
        )
      ) {
        marquee = {
          start,
          end,
          startClient,
          endClient,
          expectedNativeIds,
          startTarget: descriptor(startTarget)
        };
        break;
      }
    }
    if (marquee === null) {
      throw new Error("No visible blank origin is available for DOM marquee proof");
    }

    let native = null;
    for (const node of workspace.nativeNodes) {
      const world = {
        x: node.bounds.x + node.bounds.width / 2,
        y: node.bounds.y + node.bounds.height / 2
      };
      const client = clientAt(world);
      if (!inside(surfaceRect, client)) continue;
      const target = document.elementFromPoint(client.x, client.y);
      if (
        target instanceof Element &&
        target.closest(".canvas-node") !== null
      ) {
        native = {
          id: node.id,
          world,
          client,
          target: descriptor(target)
        };
        break;
      }
    }
    if (native === null) {
      throw new Error("No visible native node is available for click-through proof");
    }

    let semanticEdge = null;
    const semanticDiagnostics = [];
    for (const [id, edge] of canvas.edges) {
      const path = edge.lineGroupEl?.querySelector?.(
        ".canvas-interaction-path"
      );
      if (!(path instanceof SVGPathElement)) {
        continue;
      }
      const ratios = [0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9];
      const samples =
        typeof path.getTotalLength === "function"
          ? (() => {
              const length = path.getTotalLength();
              return ratios.map((ratio) => {
                const sampled = path.getPointAtLength(length * ratio);
                const world = { x: sampled.x, y: sampled.y };
                return { ratio, world, client: clientAt(world) };
              });
            })()
          : (() => {
              const rect = path.getBoundingClientRect();
              return ratios.map((ratio) => {
                const client =
                  rect.width >= rect.height
                    ? {
                        x: rect.left + rect.width * ratio,
                        y: rect.top + rect.height / 2
                      }
                    : {
                        x: rect.left + rect.width / 2,
                        y: rect.top + rect.height * ratio
                      };
                return {
                  ratio,
                  client,
                  world: canvas.posFromClient(client)
                };
              });
            })();
      for (const { ratio, world, client } of samples) {
        if (!inside(surfaceRect, client)) continue;
        const drawingId = session.scene.getElementAt(
          world,
          selectionHitTolerance
        );
        const drawing = workspace.document.elements.find(
          (element) => element.id === drawingId
        );
        if (drawing?.plane === "foreground") continue;
        const target = document.elementFromPoint(client.x, client.y);
        semanticDiagnostics.push({
          id,
          ratio,
          world,
          client,
          drawingId,
          target: descriptor(target),
          nativeTarget: session.host.isNativeCanvasTarget(target)
        });
        if (
          target instanceof Element &&
          session.host.isNativeCanvasTarget(target)
        ) {
          semanticEdge = {
            id,
            world,
            client,
            target: descriptor(target)
          };
          break;
        }
      }
      if (semanticEdge !== null) break;
    }
    return {
      center,
      centerClient,
      centerTarget: descriptor(
        document.elementFromPoint(centerClient.x, centerClient.y)
      ),
      marquee,
      native,
      semanticEdge,
      semanticDiagnostics,
      hitTargets: surface.querySelectorAll("[data-drawing-hit]").length,
      nativeState: nativeInteractionState()
    };
  `);
  assert.equal(
    domSetup.hitTargets,
    0,
    "Persistent drawing hit targets still block native Canvas content."
  );
  assert.equal(
    domSetup.centerTarget.drawingHit,
    false,
    "Foreground drawing still owns DOM hit-testing instead of wrapper geometry."
  );

  await clickAt(domSetup.centerClient);
  await delay(150);
  const domClick = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    return {
      selection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection(),
      viewport: session.getViewportBounds(),
      nativeHistory: {
        current: canvas.history.current,
        length: canvas.history.data.length
      }
    };
  `);
  assert.deepEqual(
    domClick.selection,
    [proof.ids.cylinder],
    "A real surface click did not select the foreground drawing."
  );
  assert.deepEqual(
    domClick.nativeSelection,
    { nodeIds: [], edgeIds: [] },
    "Drawing click did not clear native Canvas selection."
  );
  assert.deepEqual(
    domClick.viewport,
    domSetup.nativeState.viewport,
    "Drawing click changed the native Canvas viewport."
  );
  assert.deepEqual(
    domClick.nativeHistory,
    domSetup.nativeState.history,
    "Drawing click changed native Canvas history."
  );

  const beforeMarquee = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    session.tools.setSelection([]);
    return {
      drawingSelection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection(),
      viewport: session.getViewportBounds(),
      nativeHistory: {
        current: canvas.history.current,
        length: canvas.history.data.length
      }
    };
  `);
  assert.deepEqual(
    beforeMarquee.drawingSelection,
    [],
    "Drawing selection did not clear before marquee proof."
  );
  await dragBetween(
    domSetup.marquee.startClient,
    domSetup.marquee.endClient
  );
  await delay(150);
  const domMarquee = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    return {
      selection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection(),
      viewport: session.getViewportBounds(),
      nativeHistory: {
        current: canvas.history.current,
        length: canvas.history.data.length
      }
    };
  `);
  result.domOwnershipDebug = {
    setup: domSetup,
    drawingClick: domClick,
    beforeMarquee,
    marquee: domMarquee
  };
  assert.deepEqual(
    domMarquee.selection,
    [],
    "A marquee containing native cards did not release drawing selection."
  );
  assert.deepEqual(
    [...domMarquee.nativeSelection.nodeIds].sort(),
    domSetup.marquee.expectedNativeIds,
    "The native marquee owner did not select the enclosed Canvas cards."
  );
  assert.deepEqual(
    domMarquee.nativeSelection.edgeIds,
    [],
    "Native blank-space marquee unexpectedly selected semantic edges."
  );
  assert.deepEqual(
    {
      width: domMarquee.viewport.width,
      height: domMarquee.viewport.height
    },
    {
      width: beforeMarquee.viewport.width,
      height: beforeMarquee.viewport.height
    },
    "Native marquee changed the Canvas zoom."
  );
  assert.deepEqual(
    domMarquee.nativeHistory,
    beforeMarquee.nativeHistory,
    "Native marquee changed Canvas history."
  );

  const exclusiveSelectionOwners = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!canvas || !session) {
      throw new Error("Exclusive selection owner proof is unavailable");
    }
    return {
      drawingSelection: [...session.tools.selection],
      nativeSelection: structuredClone(session.host.getNativeSelection()),
      transientDrawingNodeCount: canvas.canvasEl.querySelectorAll(
        ".canvas-node.canvas-drawing-native-selection"
      ).length,
      pluginNativeResizeSurfaceCount: canvas.canvasEl.querySelectorAll(
        ".canvas-drawing-native-resize-surface"
      ).length,
      nativeResizeHandleCount: canvas.canvasEl.querySelectorAll(
        ".canvas-node-resizer"
      ).length
    };
  `);
  assert.deepEqual(
    exclusiveSelectionOwners.drawingSelection,
    [],
    "A marquee containing native cards did not give selection ownership to Obsidian."
  );
  assert.deepEqual(
    [...exclusiveSelectionOwners.nativeSelection.nodeIds].sort(),
    domSetup.marquee.expectedNativeIds,
    "Obsidian did not retain the native cards selected by its marquee."
  );
  assert.equal(
    exclusiveSelectionOwners.transientDrawingNodeCount,
    0,
    "Drawing selection still creates transient native Canvas cards."
  );
  assert.equal(
    exclusiveSelectionOwners.pluginNativeResizeSurfaceCount,
    0,
    "Canvas Drawing still mounts a second native-card resize surface."
  );
  proof.exclusiveSelectionOwners = exclusiveSelectionOwners;

  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session.setTool(null);
    return {
      tool: session.tools.activeTool,
      selection: [...session.tools.selection]
    };
  `);
  await clickAt(domSetup.marquee.startClient);
  await delay(100);
  const nativeOcclusionProbeId = "draw:live-native-occlusion-probe";
  const nativeOcclusionSetup = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const source = session?.readWorkspace().document.elements.find(
      (element) => element.id === ${JSON.stringify(proof.ids.cylinder)}
    );
    if (
      !session ||
      source?.type !== "shape" ||
      source.geometry.kind !== "shape"
    ) {
      throw new Error("Native occlusion proof source is unavailable");
    }
    const world = ${JSON.stringify(domSetup.native.world)};
    const existing = session.readWorkspace().document.elements.some(
      (element) => element.id === ${JSON.stringify(nativeOcclusionProbeId)}
    );
    if (existing) {
      throw new Error("Native occlusion proof element already exists");
    }
    const zIndex = Math.max(
      0,
      ...session.readWorkspace().document.elements.map(
        (element) => element.zIndex
      )
    ) + 1;
    const element = {
      ...structuredClone(source),
      id: ${JSON.stringify(nativeOcclusionProbeId)},
      plane: "foreground",
      zIndex,
      style: {
        ...source.style,
        fill: "#ff4d8d",
        opacity: 0.2
      },
      geometry: {
        kind: "shape",
        bounds: {
          x: world.x - 48,
          y: world.y - 36,
          width: 96,
          height: 72
        },
        rotation: 0,
        capRatio: source.geometry.capRatio,
        levels: source.geometry.levels
      }
    };
    if (!session.applyOperations([{ type: "create_shape", element }])) {
      throw new Error("Native occlusion proof element was not created");
    }
    session.tools.setSelection([]);
    return {
      id: element.id,
      drawingAtCardCenter: session.scene.getElementAt(world, 0),
      drawingSelection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection()
    };
  `);
  assert.equal(
    nativeOcclusionSetup.drawingAtCardCenter,
    nativeOcclusionProbeId,
    "Foreground drawing did not cover the native card proof point."
  );
  await clickAt(domSetup.native.client);
  await delay(150);
  const nativeClick = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    const client = ${JSON.stringify(domSetup.native.client)};
    const world = ${JSON.stringify(domSetup.native.world)};
    const target = document.elementFromPoint(client.x, client.y);
    return {
      tool: session.tools.activeTool,
      drawingSelection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection(),
      nativeHit: session.host.hitNativeNode(world, 0)?.id ?? null,
      actualWorld: canvas?.posFromClient(client) ?? null,
      actualWorldHit:
        canvas === undefined
          ? null
          : session.host.hitNativeNode(canvas.posFromClient(client), 0)?.id ?? null,
      domTarget: {
        tag: target?.tagName ?? null,
        classes:
          target instanceof Element ? [...target.classList] : [],
        nativeNode: session.host.getNativeNodeTarget(target)?.id ?? null
      },
      resizeAtPoint: session.tools.resizeBoundaryHoverAt({
        pointerId: 999,
        client,
        pointerType: "mouse",
        primaryButton: true,
        clickCount: 1
      }),
      drawingAtCardCenter: session.scene.getElementAt(
        ${JSON.stringify(domSetup.native.world)},
        0
      )
    };
  `);
  assert.equal(
    nativeClick.tool,
    "select",
    "An empty tool request did not preserve Select during a native click."
  );
  assert.deepEqual(
    nativeClick.drawingSelection,
    [],
    "Select native click recreated drawing selection: " +
      JSON.stringify(nativeClick)
  );
  assert.ok(
    nativeClick.nativeSelection.nodeIds.includes(domSetup.native.id),
    "Select did not pass a real click through to the native Canvas node."
  );
  assert.equal(
    nativeClick.drawingAtCardCenter,
    nativeOcclusionProbeId,
    "Native-card proof did not retain the overlapping foreground drawing."
  );
  const nativeOcclusionCleanup = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!session?.applyOperations([
      {
        type: "delete_elements",
        ids: [${JSON.stringify(nativeOcclusionProbeId)}]
      }
    ])) {
      throw new Error("Native occlusion proof element was not deleted");
    }
    return {
      retained: session.readWorkspace().document.elements.some(
        (element) => element.id === ${JSON.stringify(nativeOcclusionProbeId)}
      ),
      nativeSelection: session.host.getNativeSelection()
    };
  `);
  assert.equal(
    nativeOcclusionCleanup.retained,
    false,
    "Native occlusion proof element remained after cleanup."
  );

  const drawingFocus = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session.setTool("select");
    session.tools.setSelection([${JSON.stringify(proof.ids.cylinder)}]);
    return {
      tool: session.tools.activeTool,
      selection: [...session.tools.selection],
      nativeSelection: session.host.getNativeSelection()
    };
  `);
  assert.deepEqual(
    drawingFocus.nativeSelection,
    { nodeIds: [], edgeIds: [] },
    "Selecting a drawing did not release the prior native Canvas selection."
  );
  let semanticEdgeClick = {
    skipped: true,
    reason: "baseline native edge has no live interaction path"
  };
  if (domSetup.semanticEdge !== null) {
    await clickAt(domSetup.semanticEdge.client);
    await delay(150);
    semanticEdgeClick = evaluateJson(`
      const plugin = app.plugins.getPlugin("canvas-drawing");
      const session = [...(plugin?.sessions?.values?.() ?? [])]
        .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
      return {
        skipped: false,
        tool: session.tools.activeTool,
        drawingSelection: [...session.tools.selection],
        nativeSelection: session.host.getNativeSelection()
      };
    `);
    assert.deepEqual(
      semanticEdgeClick.drawingSelection,
      [],
      "Native semantic-edge click did not release the prior drawing selection."
    );
    assert.ok(
      semanticEdgeClick.nativeSelection.edgeIds.includes(
        domSetup.semanticEdge.id
      ),
      "Select did not delegate a real click to the native semantic edge."
    );
  }
  proof.domOwnership = {
    drawingClick: domClick,
    marquee: domMarquee,
    nativeClick,
    nativeOcclusion: {
      setup: nativeOcclusionSetup,
      cleanup: nativeOcclusionCleanup
    },
    drawingFocus,
    semanticEdgeClick,
    targets: {
      drawing: domSetup.centerTarget,
      native: domSetup.native.target,
      semanticEdge: domSetup.semanticEdge?.target ?? null
    },
    hitTargets: domSetup.hitTargets
  };
  proof.interactionIsolation = {
    drawingClick: {
      before: domSetup.nativeState,
      after: {
        selection: domClick.nativeSelection,
        viewport: domClick.viewport,
        history: domClick.nativeHistory
      },
      unchanged: true
    },
    nativeMarquee: {
      before: {
        selection: beforeMarquee.nativeSelection,
        viewport: beforeMarquee.viewport,
        history: beforeMarquee.nativeHistory
      },
      after: {
        selection: domMarquee.nativeSelection,
        viewport: domMarquee.viewport,
        history: domMarquee.nativeHistory
      },
      nativeCardsSelected: true,
      drawingSelectionReleased: true,
      viewportAndHistoryUnchanged: true
    }
  };
  delete result.domOwnershipDebug;

  settleObsidianWindow();
  revealNativeNodes([nativeArrowSourceId, nativeArrowTargetId]);
  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session?.setTool("select");
    return { activeTool: session?.tools?.activeTool ?? null };
  `);
  // Setting the tool can rebuild the drawing surface. Read live card geometry
  // after that owner has settled so the CDP click follows the visible card.
  await delay(250);
  const sourceBody = nativeNodeBodyGeometry(nativeArrowSourceId);
  const neutralSourceBody = nativeNodeBodyGeometry(nativeArrowTargetId);
  const missingArrowId = "__canvas-drawing-native-arrow-pending__";

  await clickAt(neutralSourceBody.client);
  dispatchMouse("mouseMoved", {
    x: neutralSourceBody.client.x + 1,
    y: neutralSourceBody.client.y
  });
  const neutralHandle = await waitForLiveState(
    () =>
      readNativeHandleGeometry({
        sourceId: nativeArrowTargetId,
        targetId: nativeArrowSourceId,
        sourceSide: "right",
        targetSide: "top"
      }),
    (value) => value.ready === true,
    "Select-mode native connection handle"
  );
  const neutralBaseline = readNativeArrowState(missingArrowId);
  assert.equal(
    neutralBaseline.activeTool,
    "select",
    "Native connection delegation did not begin in Select mode."
  );
  assert.equal(neutralHandle.owner.id, nativeArrowTargetId);
  assert.equal(neutralHandle.owner.anchor, "right");

  await dragBetween(neutralHandle.sourceClient, neutralHandle.targetClient);
  await waitForLiveState(
    () => readNativeArrowState(missingArrowId),
    (value) =>
      value.available === true &&
      value.activeTool === "select" &&
      value.nativeEdges.length === neutralBaseline.nativeEdges.length + 1,
    "Select native semantic-edge topology"
  );
  const neutralHistoryFlush = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!canvas) throw new Error("Native history canvas is unavailable");
    canvas.requestPushHistory.run?.();
    return {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
  `);
  const neutralCreated = await waitForLiveState(
    () => readNativeArrowState(missingArrowId),
    (value) =>
      value.available === true &&
      value.activeTool === "select" &&
      value.history.current === neutralBaseline.history.current + 1 &&
      value.nativeEdges.length === neutralBaseline.nativeEdges.length + 1,
    "Select native semantic-edge creation"
  );
  const baselineNativeEdgeIds = new Set(
    neutralBaseline.nativeEdges.map((edge) => edge.id)
  );
  const createdNativeEdges = neutralCreated.nativeEdges.filter(
    (edge) => !baselineNativeEdgeIds.has(edge.id)
  );
  assert.equal(
    createdNativeEdges.length,
    1,
    "Select native drag did not create exactly one semantic edge."
  );
  const delegatedNativeEdge = createdNativeEdges[0];
  assert.equal(delegatedNativeEdge.fromNode, nativeArrowTargetId);
  assert.equal(delegatedNativeEdge.fromSide, "right");
  assert.equal(delegatedNativeEdge.toNode, nativeArrowSourceId);
  assert.equal(delegatedNativeEdge.toSide, "top");
  assert.deepEqual(
    neutralCreated.drawingDocument,
    neutralBaseline.drawingDocument,
    "Select native drag mutated the visual drawing document."
  );
  assert.equal(
    neutralCreated.rawConnector,
    null,
    "Select native drag also created a visual connector."
  );
  assert.deepEqual(
    neutralCreated.viewport,
    neutralBaseline.viewport,
    "Select native drag changed the Canvas viewport."
  );

  evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!canvas) throw new Error("Native history canvas is unavailable");
    canvas.undo();
    return {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
  `);
  const neutralUndone = await waitForLiveState(
    () => readNativeArrowState(missingArrowId),
    (value) =>
      value.available === true &&
      value.history.current === neutralBaseline.history.current &&
      JSON.stringify(value.nativeEdges) ===
        JSON.stringify(neutralBaseline.nativeEdges),
    "Undo of delegated native semantic edge"
  );
  assert.deepEqual(
    neutralUndone.drawingDocument,
    neutralBaseline.drawingDocument,
    "Undo of delegated native edge changed the drawing document."
  );
  assert.ok(
    !neutralUndone.nativeEdges.some(
      (edge) => edge.id === delegatedNativeEdge.id
    ),
    "Undo retained the delegated native semantic edge."
  );
  proof.nativePortDelegation = {
    activeTool: "select",
    sourceHandle: {
      id: neutralHandle.owner.id,
      anchor: neutralHandle.owner.anchor
    },
    targetSide: delegatedNativeEdge.toSide,
    createdEdge: delegatedNativeEdge,
    history: {
      before: neutralBaseline.history,
      created: neutralCreated.history,
      undone: neutralUndone.history,
      flush: neutralHistoryFlush
    },
    visualDocumentUnchanged: true,
    viewportUnchanged: true,
    undoRestoredNativeProjection: true
  };

  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session?.setTool("select");
    return { activeTool: session?.tools?.activeTool ?? null };
  `);
  // Travel through empty Canvas before entering the next card. Native Canvas
  // transfers its one hover-owned interaction layer on this real route.
  dispatchMouse("mouseMoved", domSetup.marquee.startClient);
  await delay(100);
  const selectedSourceBody = nativeNodeBodyGeometry(nativeArrowSourceId);
  await clickAt(selectedSourceBody.client);
  dispatchMouse("mouseMoved", {
    x: selectedSourceBody.client.x + 1,
    y: selectedSourceBody.client.y
  });
  const handle = await waitForLiveState(
    () => readNativeHandleGeometry(),
    (value) => value.ready === true,
    "Native source-card connection handle"
  );
  assert.equal(handle.layerTargetId, nativeArrowSourceId);
  assert.equal(handle.attachedLayers, 1);
  assert.deepEqual(
    [...handle.points].sort(),
    ["bottom", "left", "right", "top"]
  );

  const arrowBaseline = readNativeArrowState(missingArrowId);
  assert.equal(arrowBaseline.available, true);
  assert.equal(arrowBaseline.rawConnector, null);
  assert.ok(
    arrowBaseline.nativeSelection.nodeIds.includes(nativeArrowSourceId),
    "A real native-card click did not select the source card."
  );
  assert.deepEqual(
    handle.owner,
    {
      id: nativeArrowSourceId,
      bounds: arrowBaseline.sourceBounds,
      anchor: "right"
    },
    "The exact DOM connection point was not projected through CanvasHost."
  );

  await clickAt(handle.sourceClient);
  const afterHandleClick = readNativeArrowState(missingArrowId);
  assert.deepEqual(
    afterHandleClick.drawingIds,
    arrowBaseline.drawingIds,
    "A no-move click on a native connection point created a drawing."
  );
  assert.deepEqual(
    afterHandleClick.history,
    arrowBaseline.history,
    "A no-move click on a native connection point changed history."
  );
  assert.deepEqual(
    afterHandleClick.rawNativeEdges,
    arrowBaseline.rawNativeEdges,
    "A no-move native connection-point click changed native edges."
  );
  assert.deepEqual(
    afterHandleClick.nativeSelection,
    arrowBaseline.nativeSelection,
    "A no-move native connection-point click changed native selection."
  );
  assert.deepEqual(
    afterHandleClick.viewport,
    arrowBaseline.viewport,
    "A no-move native connection-point click changed the viewport."
  );

  // Leave the cancelled native connection hotspot before asking Canvas to
  // expose it again. This is the real pointer lifecycle: the interaction
  // layer is hover-owned and is intentionally detached while the pointer is
  // still sitting on the just-released port.
  dispatchMouse("mouseMoved", domSetup.marquee.startClient);
  await delay(100);

  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session?.setTool("arrow");
    return { activeTool: session?.tools?.activeTool ?? null };
  `);
  const arrowSourceBody = nativeNodeBodyGeometry(nativeArrowSourceId);
  dispatchMouse("mouseMoved", arrowSourceBody.client);
  dispatchMouse("mouseMoved", {
    x: arrowSourceBody.client.x + 1,
    y: arrowSourceBody.client.y
  });
  const dragHandle = await waitForLiveState(
    () => readNativeHandleGeometry({ targetRatio: 0.22 }),
    (value) => value.ready === true,
    "Native source-card connection handle after no-move click"
  );
  await dragBetween(dragHandle.sourceClient, dragHandle.targetClient);
  const createdArrow = await waitForLiveState(
    () =>
      evaluateJson(`
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const session = [...(plugin?.sessions?.values?.() ?? [])]
          .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
        const leaf = app.workspace.getLeavesOfType("canvas")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
        const canvas = leaf?.view?.canvas;
        if (!session || !canvas) return { ready: false };
        const before = new Set(${JSON.stringify(arrowBaseline.drawingIds)});
        return {
          ready: true,
          ids: session.readWorkspace().document.elements
            .map((element) => element.id)
            .filter((id) => !before.has(id)),
          history: {
            current: canvas.history.current,
            length: canvas.history.data.length
          }
        };
      `),
    (value) =>
      value.ready === true &&
      value.ids.length === 1 &&
      value.history.current === arrowBaseline.history.current + 1,
    "Explicit Arrow-tool native-handle creation"
  );
  const nativeArrowId = createdArrow.ids[0];
  assert.equal(typeof nativeArrowId, "string");
  proof.ids.nativeArrow = nativeArrowId;

  const afterArrowCreate = readNativeArrowState(nativeArrowId);
  assertNativeArrow(afterArrowCreate, nativeArrowId);
  const rawNativeArrow = structuredClone(afterArrowCreate.rawConnector);
  assert.equal(
    afterArrowCreate.history.current,
    arrowBaseline.history.current + 1,
    "One explicit Arrow drag must add exactly one history state."
  );
  assert.equal(
    afterArrowCreate.history.length,
    afterArrowCreate.history.current + 1,
    "Native-handle arrow creation did not replace the undone native branch."
  );
  assert.deepEqual(
    afterArrowCreate.rawNativeEdges,
    arrowBaseline.rawNativeEdges,
    "Visual arrow creation changed raw native Canvas edges."
  );
  assert.deepEqual(
    afterArrowCreate.nativeEdges,
    arrowBaseline.nativeEdges,
    "Visual arrow creation changed projected native Canvas edges."
  );
  assert.deepEqual(
    afterArrowCreate.nativeSelection,
    { nodeIds: [], edgeIds: [] },
    "Visual arrow selection did not release the native source-card selection."
  );
  assert.deepEqual(
    afterArrowCreate.viewport,
    arrowBaseline.viewport,
    "Visual arrow creation changed the Canvas viewport."
  );
  assert.deepEqual(afterArrowCreate.sourceBounds, arrowBaseline.sourceBounds);
  assert.deepEqual(afterArrowCreate.targetBounds, arrowBaseline.targetBounds);
  assert.deepEqual(afterArrowCreate.drawingSelection, [nativeArrowId]);

  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session?.setTool("select");
    return { activeTool: session?.tools?.activeTool ?? null };
  `);
  const moveGeometry = nativeNodeBodyGeometry(nativeArrowSourceId, {
    x: 0,
    y: 96
  });
  await dragBetween(moveGeometry.client, moveGeometry.endClient);
  await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      JSON.stringify(value.sourceBounds) !==
        JSON.stringify(afterArrowCreate.sourceBounds),
    "Real native source-card movement topology"
  );
  const moveHistoryFlush = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!canvas) throw new Error("Native history canvas is unavailable");
    canvas.requestPushHistory.run?.();
    return {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
  `);
  const afterNativeMove = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.history.current === afterArrowCreate.history.current + 1 &&
      JSON.stringify(value.sourceBounds) !==
        JSON.stringify(afterArrowCreate.sourceBounds),
    "Real native source-card movement"
  );
  assertNativeArrow(afterNativeMove, nativeArrowId, rawNativeArrow);
  assert.equal(
    afterNativeMove.history.length,
    afterArrowCreate.history.length + 1,
    "One native card drag must add exactly one native history state."
  );
  assert.deepEqual(
    afterNativeMove.targetBounds,
    afterArrowCreate.targetBounds,
    "Moving the source card changed the target card."
  );
  assert.deepEqual(
    afterNativeMove.rawNativeEdges,
    arrowBaseline.rawNativeEdges,
    "Moving a bound card changed raw native edges."
  );
  assert.deepEqual(
    afterNativeMove.nativeEdges,
    arrowBaseline.nativeEdges,
    "Moving a bound card changed projected native edges."
  );
  assert.deepEqual(
    afterNativeMove.drawingSelection,
    [],
    "Native card selection retained the prior visual arrow selection."
  );
  assert.ok(
    afterNativeMove.nativeSelection.nodeIds.includes(nativeArrowSourceId),
    "Native card drag did not make the card the sole selection focus."
  );
  assert.deepEqual(
    afterNativeMove.viewport,
    afterArrowCreate.viewport,
    "Native card drag unexpectedly changed the viewport."
  );

  function invokeNativeHistory(direction) {
    return evaluateJson(`
      const leaf = app.workspace.getLeavesOfType("canvas")
        .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
      const canvas = leaf?.view?.canvas;
      if (!canvas) throw new Error("Native history canvas is unavailable");
      canvas[${JSON.stringify(direction)}]();
      return {
        invoked: true,
        current: canvas.history.current,
        length: canvas.history.data.length
      };
    `);
  }

  async function waitForArrowHistory(
    expectedCurrent,
    predicate,
    description
  ) {
    return await waitForLiveState(
      () => readNativeArrowState(nativeArrowId),
      (value) =>
        value.available === true &&
        value.history.current === expectedCurrent &&
        predicate(value),
      description
    );
  }

  invokeNativeHistory("undo");
  const undoMove = await waitForArrowHistory(
    afterArrowCreate.history.current,
    (value) =>
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterArrowCreate.sourceBounds),
    "Undo of native card movement"
  );
  assertNativeArrow(undoMove, nativeArrowId, rawNativeArrow);
  assert.deepEqual(undoMove.nativeEdges, arrowBaseline.nativeEdges);

  invokeNativeHistory("redo");
  const redoMove = await waitForArrowHistory(
    afterNativeMove.history.current,
    (value) =>
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterNativeMove.sourceBounds),
    "Redo of native card movement"
  );
  assertNativeArrow(redoMove, nativeArrowId, rawNativeArrow);
  assert.deepEqual(redoMove.nativeEdges, arrowBaseline.nativeEdges);

  invokeNativeHistory("undo");
  const undoMoveAgain = await waitForArrowHistory(
    afterArrowCreate.history.current,
    (value) =>
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterArrowCreate.sourceBounds),
    "Second undo of native card movement"
  );
  assertNativeArrow(undoMoveAgain, nativeArrowId, rawNativeArrow);

  invokeNativeHistory("undo");
  const undoCreate = await waitForArrowHistory(
    arrowBaseline.history.current,
    (value) =>
      value.rawConnector === null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(arrowBaseline.sourceBounds),
    "Undo of native-handle arrow creation"
  );
  assert.equal(undoCreate.rawConnector, null);
  assert.ok(!undoCreate.drawingIds.includes(nativeArrowId));
  assert.deepEqual(undoCreate.nativeEdges, arrowBaseline.nativeEdges);

  invokeNativeHistory("redo");
  const redoCreate = await waitForArrowHistory(
    afterArrowCreate.history.current,
    (value) =>
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterArrowCreate.sourceBounds),
    "Redo of native-handle arrow creation"
  );
  assertNativeArrow(redoCreate, nativeArrowId, rawNativeArrow);
  assert.deepEqual(redoCreate.nativeEdges, arrowBaseline.nativeEdges);

  invokeNativeHistory("redo");
  const redoFinalMove = await waitForArrowHistory(
    afterNativeMove.history.current,
    (value) =>
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterNativeMove.sourceBounds),
    "Final redo of native card movement"
  );
  assertNativeArrow(redoFinalMove, nativeArrowId, rawNativeArrow);
  assert.deepEqual(redoFinalMove.nativeEdges, arrowBaseline.nativeEdges);

  const curveStart = redoFinalMove.resolvedConnector.geometry.start.point;
  const curveEnd = redoFinalMove.resolvedConnector.geometry.end.point;
  const curveDelta = {
    x: curveEnd.x - curveStart.x,
    y: curveEnd.y - curveStart.y
  };
  const curveLength = Math.hypot(curveDelta.x, curveDelta.y);
  assert.ok(curveLength > 0, "Bound arrow has no editable chord.");
  const curveTargetAt = (parameter, normalOffset) => ({
    x:
      curveStart.x +
      curveDelta.x * parameter -
      (curveDelta.y / curveLength) * normalOffset,
    y:
      curveStart.y +
      curveDelta.y * parameter +
      (curveDelta.x / curveLength) * normalOffset
  });
  const rootCurveTarget = curveTargetAt(0.5, 96);
  const quarterCurveTarget = curveTargetAt(0.25, -72);
  const eighthCurveTarget = curveTargetAt(0.125, 64);
  const curveSelection = evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!session) throw new Error("Curve selection session is unavailable");
    session.setTool("select");
    session.tools.setSelection([${JSON.stringify(nativeArrowId)}]);
    return {
      activeTool: session.tools.activeTool,
      selection: [...session.tools.selection]
    };
  `);
  assert.equal(curveSelection.activeTool, "select");
  assert.deepEqual(curveSelection.selection, [nativeArrowId]);

  const rootHandleBefore = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve-insert:1:1",
        rootCurveTarget
      ),
    (value) =>
      value.ready === true &&
      value.id === "curve-insert:1:1" &&
      value.role === "subdivision",
    "Straight arrow root curve handle"
  );
  assert.match(
    rootHandleBefore.path,
    /\bL\b/u,
    "Straight arrow did not expose a linear SVG path before refinement."
  );
  await dragBetween(rootHandleBefore.client, rootHandleBefore.targetClient);
  const rootCurvedArrow = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.history.current === redoFinalMove.history.current + 1 &&
      value.rawConnector?.geometry?.curve?.controls?.length === 1 &&
      Math.abs(
        value.rawConnector.geometry.curve.controls[0]?.amplitude ?? 0
      ) > 20,
    "Root 1/2 curve refinement"
  );
  const rootCurve = rootCurvedArrow.rawConnector.geometry.curve;
  const rawRootCurvedArrow = {
    ...rawNativeArrow,
    geometry: {
      ...rawNativeArrow.geometry,
      curve: rootCurve
    }
  };
  assertNativeArrow(rootCurvedArrow, nativeArrowId, rawRootCurvedArrow);
  assert.equal(
    rootCurvedArrow.history.length,
    redoFinalMove.history.length + 1,
    "One root-control drag must add exactly one history state."
  );
  assert.deepEqual(
    rootCurvedArrow.resolvedConnector.geometry.start,
    redoFinalMove.resolvedConnector.geometry.start,
    "Root refinement changed the resolved start endpoint."
  );
  assert.deepEqual(
    rootCurvedArrow.resolvedConnector.geometry.end,
    redoFinalMove.resolvedConnector.geometry.end,
    "Root refinement changed the resolved end endpoint."
  );
  const rootHandleAfter = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve:1:1",
        rootCurveTarget
      ),
    (value) =>
      value.ready === true &&
      /\bC\b/u.test(value.path ?? "") &&
      value.handles.some((handle) => handle.id === "curve-insert:2:1") &&
      value.handles.some((handle) => handle.id === "curve-insert:2:3"),
    "Curved arrow root and quarter handles"
  );
  assert.equal(rootHandleAfter.id, "curve:1:1");

  const quarterHandleBefore = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve-insert:2:1",
        quarterCurveTarget
      ),
    (value) =>
      value.ready === true &&
      value.id === "curve-insert:2:1" &&
      value.role === "subdivision",
    "First-quarter curve handle"
  );
  await dragBetween(quarterHandleBefore.client, quarterHandleBefore.targetClient);
  const quarterCurvedArrow = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.history.current === rootCurvedArrow.history.current + 1 &&
      value.rawConnector?.geometry?.curve?.controls?.some(
        (control) =>
          control.level === 2 &&
          control.index === 1 &&
          Math.abs(control.amplitude) > 20
      ) === true,
    "Local 1/4 curve refinement"
  );
  const quarterCurve = quarterCurvedArrow.rawConnector.geometry.curve;
  const rawQuarterCurvedArrow = {
    ...rawNativeArrow,
    geometry: { ...rawNativeArrow.geometry, curve: quarterCurve }
  };
  assertNativeArrow(
    quarterCurvedArrow,
    nativeArrowId,
    rawQuarterCurvedArrow
  );
  const quarterHandleAfter = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve:2:1",
        quarterCurveTarget
      ),
    (value) =>
      value.ready === true &&
      value.handles.some((handle) => handle.id === "curve-insert:3:1") &&
      value.handles.some((handle) => handle.id === "curve-insert:3:3"),
    "Quarter refinement revealing eighth handles"
  );

  const eighthHandleBefore = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve-insert:3:1",
        eighthCurveTarget
      ),
    (value) =>
      value.ready === true && value.id === "curve-insert:3:1",
    "First-eighth curve handle"
  );
  await dragBetween(eighthHandleBefore.client, eighthHandleBefore.targetClient);
  const waveArrow = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.history.current === quarterCurvedArrow.history.current + 1 &&
      value.rawConnector?.geometry?.curve?.controls?.some(
        (control) =>
          control.level === 3 &&
          control.index === 1 &&
          Math.abs(control.amplitude) > 20
      ) === true,
    "Local 1/8 curve refinement"
  );
  const waveCurve = waveArrow.rawConnector.geometry.curve;
  const rawWaveArrow = {
    ...rawNativeArrow,
    geometry: { ...rawNativeArrow.geometry, curve: waveCurve }
  };
  assertNativeArrow(waveArrow, nativeArrowId, rawWaveArrow);
  assert.equal(
    waveArrow.history.length,
    redoFinalMove.history.length + 3,
    "Three dyadic refinements must add exactly three history states."
  );
  const eighthHandleAfter = await waitForLiveState(
    () =>
      readConnectorCurveHandleGeometry(
        nativeArrowId,
        "curve:3:1",
        eighthCurveTarget
      ),
    (value) => value.ready === true && /\bC\b/u.test(value.path ?? ""),
    "Completed multiscale wave SVG"
  );

  invokeNativeHistory("undo");
  const undoCurve = await waitForArrowHistory(
    quarterCurvedArrow.history.current,
    (value) =>
      JSON.stringify(value.rawConnector?.geometry?.curve) ===
      JSON.stringify(quarterCurve),
    "Undo of 1/8 refinement"
  );
  assertNativeArrow(undoCurve, nativeArrowId, rawQuarterCurvedArrow);

  invokeNativeHistory("redo");
  const redoCurve = await waitForArrowHistory(
    waveArrow.history.current,
    (value) =>
      JSON.stringify(value.rawConnector?.geometry?.curve) ===
      JSON.stringify(waveCurve),
    "Redo of 1/8 refinement"
  );
  assertNativeArrow(redoCurve, nativeArrowId, rawWaveArrow);

  const curvedMoveGeometry = nativeNodeBodyGeometry(nativeArrowSourceId, {
    x: 64,
    y: 0
  });
  await dragBetween(curvedMoveGeometry.client, curvedMoveGeometry.endClient);
  await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      JSON.stringify(value.sourceBounds) !==
        JSON.stringify(waveArrow.sourceBounds),
    "Bound-card movement after multiscale curve"
  );
  const curvedMoveHistoryFlush = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!canvas) throw new Error("Native history canvas is unavailable");
    canvas.requestPushHistory.run?.();
    return {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
  `);
  const afterCurvedMove = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.history.current === waveArrow.history.current + 1 &&
      JSON.stringify(value.sourceBounds) !==
        JSON.stringify(waveArrow.sourceBounds),
    "Bound-card movement after arrow wave"
  );
  assertNativeArrow(afterCurvedMove, nativeArrowId, rawWaveArrow);

  invokeNativeHistory("undo");
  const undoCurvedMove = await waitForArrowHistory(
    waveArrow.history.current,
    (value) =>
      JSON.stringify(value.rawConnector?.geometry?.curve) ===
        JSON.stringify(waveCurve) &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(waveArrow.sourceBounds),
    "Undo of bound-card movement with a curved arrow"
  );
  assertNativeArrow(undoCurvedMove, nativeArrowId, rawWaveArrow);

  invokeNativeHistory("redo");
  const redoCurvedMove = await waitForArrowHistory(
    afterCurvedMove.history.current,
    (value) =>
      JSON.stringify(value.rawConnector?.geometry?.curve) ===
        JSON.stringify(waveCurve) &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(afterCurvedMove.sourceBounds),
    "Redo of bound-card movement with a curved arrow"
  );
  assertNativeArrow(redoCurvedMove, nativeArrowId, rawWaveArrow);

  const explicitSave = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    if (!canvas) throw new Error("Native save canvas is unavailable");
    const before = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    canvas.requestSave(false);
    return {
      before,
      after: {
        current: canvas.history.current,
        length: canvas.history.data.length
      }
    };
  `);
  assert.deepEqual(
    explicitSave.after,
    explicitSave.before,
    "Explicit persistence request added a native history snapshot."
  );
  const persistedArrow = await waitForLiveState(
    async () => {
      try {
        const data = JSON.parse(await readFile(fixturePath, "utf8"));
        const element =
          data.metadata?.["canvas-drawing"]?.elements?.find(
            (candidate) => candidate.id === nativeArrowId
          ) ?? null;
        const source =
          data.nodes?.find(
            (candidate) => candidate.id === nativeArrowSourceId
          ) ?? null;
        return {
          ready: true,
          element,
          sourceBounds:
            source === null
              ? null
              : {
                  x: source.x,
                  y: source.y,
                  width: source.width,
                  height: source.height
                },
          edges: data.edges ?? []
        };
      } catch {
        return { ready: false };
      }
    },
    (value) =>
      value.ready === true &&
      value.element !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(redoCurvedMove.sourceBounds),
    "Sticky native arrow save"
  );
  assert.deepEqual(persistedArrow.element, rawWaveArrow);
  assert.deepEqual(
    projectNativeEdges(persistedArrow.edges),
    arrowBaseline.nativeEdges,
    "Saved sticky arrow changed native Canvas edges."
  );

  evaluateJson(`
    const leaves = app.workspace.getLeavesOfType("canvas")
      .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
    if (leaves.length > 0) {
      const keeper = app.workspace.getLeaf("tab");
      await keeper.setViewState({ type: "empty", active: true });
    }
    for (const leaf of leaves) leaf.detach();
    return { detached: leaves.length };
  `);
  await delay(250);
  obsidian("open", `path=${fixture}`);
  settleObsidianWindow();
  const reopenedArrow = await waitForLiveState(
    () => readNativeArrowState(nativeArrowId),
    (value) =>
      value.available === true &&
      value.rawConnector !== null &&
      JSON.stringify(value.sourceBounds) ===
        JSON.stringify(redoCurvedMove.sourceBounds),
    "Sticky native arrow reopen"
  );
  assertNativeArrow(reopenedArrow, nativeArrowId, rawWaveArrow);
  assert.deepEqual(reopenedArrow.nativeEdges, arrowBaseline.nativeEdges);
  assert.equal(
    reopenedArrow.interactionLayer.ownedPointCount,
    4,
    "Reopened Canvas did not retain one canonical four-port interaction layer."
  );
  assert.ok(
    reopenedArrow.interactionLayer.attachedCount <= 1,
    "Reopen duplicated the native Canvas interaction layer."
  );

  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    session?.setTool("select");
    return { activeTool: session?.tools?.activeTool ?? null };
  `);
  settleObsidianWindow();
  revealNativeNodes([nativeArrowSourceId, nativeArrowTargetId]);
  await delay(250);
  const reopenedSourceBody = nativeNodeBodyGeometry(nativeArrowSourceId);
  await clickAt(reopenedSourceBody.client);
  dispatchMouse("mouseMoved", {
    x: reopenedSourceBody.client.x + 1,
    y: reopenedSourceBody.client.y
  });
  const reopenedHandle = await waitForLiveState(
    () => readNativeHandleGeometry(),
    (value) => value.ready === true,
    "Reopened native source-card connection handle"
  );
  const reopenedWithHandle = readNativeArrowState(nativeArrowId);
  assert.equal(reopenedHandle.attachedLayers, 1);
  assert.equal(reopenedWithHandle.interactionLayer.attachedCount, 1);
  assert.equal(reopenedWithHandle.interactionLayer.attachedPointCount, 4);
  assertNativeArrow(reopenedWithHandle, nativeArrowId, rawWaveArrow);
  assert.deepEqual(
    reopenedWithHandle.history,
    reopenedArrow.history,
    "Reopen or ephemeral handle attachment changed native history."
  );

  proof.nativeArrowHandle = {
    id: nativeArrowId,
    sourceId: nativeArrowSourceId,
    targetId: nativeArrowTargetId,
    cdp: {
      sourceBody,
      sourceHandle: dragHandle.sourceTarget,
      targetDrop: dragHandle.targetTarget,
      noMoveClick: {
        drawingIdsUnchanged: true,
        historyUnchanged: true,
        nativeSelectionUnchanged: true,
        nativeEdgesUnchanged: true
      },
      cardMove: moveGeometry.target
    },
    connector: rawWaveArrow,
    history: {
      before: arrowBaseline.history,
      created: afterArrowCreate.history,
      moved: afterNativeMove.history,
      moveFlush: moveHistoryFlush,
      rootCurve: rootCurvedArrow.history,
      quarterCurve: quarterCurvedArrow.history,
      eighthCurve: waveArrow.history,
      movedWhileCurved: redoCurvedMove.history,
      curvedMoveFlush: curvedMoveHistoryFlush,
      reopened: reopenedWithHandle.history
    },
    isolation: {
      rawNativeEdgesUnchangedBeforeHistory: true,
      projectedNativeEdgesUnchangedThroughHistoryAndReopen: true,
      visualSelectionReleasedNativeCard: true,
      nativeCardSelectionReleasedVisualArrow: true,
      viewportUnchanged: true
    },
    stickyMove: {
      before: afterArrowCreate.sourceBounds,
      after: afterNativeMove.sourceBounds,
      resolvedStart: afterNativeMove.resolvedConnector.geometry.start.point,
      rawConnectorUnchanged: true
    },
    curve: {
      controls: waveCurve.controls,
      targets: {
        half: rootCurveTarget,
        quarter: quarterCurveTarget,
        eighth: eighthCurveTarget
      },
      handles: {
        rootBefore: rootHandleBefore.world,
        rootAfter: rootHandleAfter.world,
        quarterBefore: quarterHandleBefore.world,
        quarterAfter: quarterHandleAfter.world,
        eighthBefore: eighthHandleBefore.world,
        eighthAfter: eighthHandleAfter.world
      },
      revealed: {
        quarters: rootHandleAfter.handles
          .filter((handle) => handle.id.startsWith("curve-insert:2:"))
          .map((handle) => handle.id),
        eighths: quarterHandleAfter.handles
          .filter((handle) => handle.id.startsWith("curve-insert:3:"))
          .map((handle) => handle.id)
      },
      pathBefore: rootHandleBefore.path,
      pathAfter: eighthHandleAfter.path,
      bindingsAndFallbacksUnchanged:
        JSON.stringify(rawWaveArrow.geometry.start) ===
          JSON.stringify(rawNativeArrow.geometry.start) &&
        JSON.stringify(rawWaveArrow.geometry.end) ===
          JSON.stringify(rawNativeArrow.geometry.end),
      undoRemovedOnlyEighth:
        JSON.stringify(undoCurve.rawConnector.geometry.curve) ===
        JSON.stringify(quarterCurve),
      redoRestoredWave:
        JSON.stringify(redoCurve.rawConnector.geometry.curve) ===
        JSON.stringify(waveCurve),
      cardMovePreservedCurve:
        JSON.stringify(redoCurvedMove.rawConnector.geometry.curve) ===
        JSON.stringify(waveCurve),
      cardMove: {
        before: waveArrow.sourceBounds,
        after: redoCurvedMove.sourceBounds,
        undo: undoCurvedMove.sourceBounds,
        historyFlush: curvedMoveHistoryFlush,
        resolvedStart:
          redoCurvedMove.resolvedConnector.geometry.start.point
      }
    },
    undoRedo: {
      undoMove: undoMove.sourceBounds,
      redoMove: redoMove.sourceBounds,
      undoCreateRemovedArrow: undoCreate.rawConnector === null,
      redoCreateRestoredExact: true,
      redoMoveRestoredFinal: true
    },
    persistence: {
      explicitSave,
      historyUnchangedBySave: true,
      savedRawExact: true,
      reopenedRawExact: true,
      reopenedResolvedStart:
        reopenedWithHandle.resolvedConnector.geometry.start.point,
      attachedInteractionLayers: reopenedHandle.attachedLayers,
      attachedConnectionPoints:
        reopenedWithHandle.interactionLayer.attachedPointCount
    }
  };

  const containmentProof = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!canvas || !session) {
      throw new Error("Containment proof session is unavailable");
    }
    const tools = session.tools;
    const surface = session.host.interactionElement();
    const sourceId = ${JSON.stringify(nativeArrowSourceId)};
    const sourceNode = () => canvas.nodes.get(sourceId);
    const pause = (milliseconds = 100) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));
    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }
    function input(world, pointerId, extra = {}) {
      return {
        pointerId,
        client: clientAt(world),
        pointerType: "mouse",
        primaryButton: true,
        clickCount: 1,
        ...extra
      };
    }
    function workspace() {
      return session.readWorkspace();
    }
    function rawElement(id) {
      return workspace().document.elements.find((element) => element.id === id);
    }
    function inspected(id) {
      return session.readResolvedDrawing().elements.find(
        (element) => element.id === id
      ) ?? null;
    }
    function centerOf(element) {
      if (element?.type !== "shape" || element.geometry.kind !== "shape") {
        throw new Error("Containment shape geometry is unavailable");
      }
      return {
        x: element.geometry.bounds.x + element.geometry.bounds.width / 2,
        y: element.geometry.bounds.y + element.geometry.bounds.height / 2
      };
    }
    function findOutside(card) {
      const candidates = [
        { x: card.x - 180, y: card.y + card.height + 90 },
        { x: card.x + card.width + 120, y: card.y + card.height + 90 },
        { x: card.x - 180, y: card.y - 120 },
        { x: card.x + card.width + 120, y: card.y - 120 }
      ];
      return candidates.find((point) => session.host.hitNativeNode(point) === null) ??
        candidates[0];
    }

    const sourceBefore = structuredClone(sourceNode()?.getData?.());
    if (!sourceBefore) throw new Error("Containment source card is unavailable");
    const outside = findOutside(sourceBefore);
    const beforeIds = new Set(
      workspace().document.elements.map((element) => element.id)
    );
    session.setTool("rectangle");
    tools.pointerDown(input(outside, 701));
    tools.pointerMove(input({ x: outside.x + 72, y: outside.y + 48 }, 701));
    tools.pointerUp(input({ x: outside.x + 72, y: outside.y + 48 }, 701));
    const created = workspace().document.elements.find(
      (element) =>
        !beforeIds.has(element.id) &&
        element.type === "shape" &&
        element.shape === "rectangle"
    );
    if (!created || created.container !== undefined) {
      throw new Error("Human rectangle was not created as a free element");
    }

    session.setTool("select");
    const freeWorld = await inspected(created.id);
    const freeCenter = centerOf(freeWorld);
    const target = {
      x: sourceBefore.x + sourceBefore.width * 0.68,
      y: sourceBefore.y + sourceBefore.height * 0.68
    };
    tools.pointerDown(input(freeCenter, 702));
    tools.pointerMove(input(target, 702));
    const highlighted = structuredClone(
      session.pendingToolPreview?.containerHighlight ?? null
    );
    tools.pointerUp(input(target, 702));
    await pause();
    const attachedRaw = rawElement(created.id);
    const attachedWorld = await inspected(created.id);
    if (
      attachedRaw?.type !== "shape" ||
      attachedRaw.geometry.kind !== "shape" ||
      attachedRaw.container?.id !== sourceId ||
      attachedWorld?.container?.id !== sourceId
    ) {
      throw new Error("Human drop did not attach the drawing to the card");
    }
    if (
      !highlighted ||
      highlighted.x !== sourceBefore.x ||
      highlighted.y !== sourceBefore.y ||
      highlighted.width !== sourceBefore.width ||
      highlighted.height !== sourceBefore.height
    ) {
      throw new Error("Card hover did not expose the containment highlight");
    }
    const expectedLocal = {
      x: attachedWorld.geometry.bounds.x - sourceBefore.x,
      y: attachedWorld.geometry.bounds.y - sourceBefore.y
    };
    if (
      Math.abs(attachedRaw.geometry.bounds.x - expectedLocal.x) > 1e-6 ||
      Math.abs(attachedRaw.geometry.bounds.y - expectedLocal.y) > 1e-6
    ) {
      throw new Error("Contained geometry was not persisted card-locally");
    }
    const sourceMount = sourceNode()?.nodeEl?.querySelector(
      'svg[data-canvas-drawing-native-card="' + sourceId + '"]'
    );
    const mountedElement = sourceMount?.querySelector(
      '[data-drawing-id="' + created.id + '"]'
    );
    if (
      !(sourceMount instanceof SVGSVGElement) ||
      !(mountedElement instanceof SVGElement) ||
      !sourceNode()?.nodeEl?.querySelector(".canvas-node-container")?.contains(sourceMount) ||
      getComputedStyle(sourceMount).overflow !== "hidden"
    ) {
      throw new Error("Contained drawing did not mount inside the native card");
    }
    const mountProof = {
      parentClass: sourceMount.parentElement?.className ?? null,
      overflow: getComputedStyle(sourceMount).overflow
    };

    const beforeMoveWorld = await inspected(created.id);
    sourceNode().moveTo({
      x: sourceBefore.x + 44,
      y: sourceBefore.y + 28
    });
    canvas.requestSave();
    await pause(180);
    const movedData = structuredClone(sourceNode().getData());
    const afterMoveWorld = await inspected(created.id);
    if (
      Math.abs(
        afterMoveWorld.geometry.bounds.x - beforeMoveWorld.geometry.bounds.x - 44
      ) > 1e-6 ||
      Math.abs(
        afterMoveWorld.geometry.bounds.y - beforeMoveWorld.geometry.bounds.y - 28
      ) > 1e-6
    ) {
      throw new Error("Native card move did not carry its drawing child");
    }
    sourceNode().resize({
      width: Math.max(96, Math.round(sourceBefore.width * 0.55)),
      height: Math.max(72, Math.round(sourceBefore.height * 0.55))
    });
    canvas.requestSave();
    await pause(120);
    const resizedMount = sourceNode()?.nodeEl?.querySelector(
      'svg[data-canvas-drawing-native-card="' + sourceId + '"]'
    );
    const resizedContainer = sourceNode()?.nodeEl?.querySelector(
      ".canvas-node-container"
    );
    if (
      !(resizedMount instanceof SVGSVGElement) ||
      !(resizedContainer instanceof HTMLElement) ||
      resizedMount.parentElement !== resizedContainer ||
      getComputedStyle(resizedMount).overflow !== "hidden"
    ) {
      throw new Error("Native resize did not retain card-owned clipping");
    }
    sourceNode().resize({
      width: sourceBefore.width,
      height: sourceBefore.height
    });
    canvas.requestSave();
    await pause(120);

    const currentWorld = await inspected(created.id);
    const currentCenter = centerOf(currentWorld);
    const detachedTarget = findOutside(sourceNode().getData());
    tools.setSelection([created.id]);
    tools.pointerDown(input(currentCenter, 703));
    tools.pointerMove(input(detachedTarget, 703));
    tools.pointerUp(input(detachedTarget, 703));
    await pause();
    const detached = rawElement(created.id);
    if (!detached || detached.type === "opaque" || detached.container !== undefined) {
      throw new Error("Dragging outside did not detach the drawing child");
    }

    const detachedWorld = await inspected(created.id);
    const detachedCenter = centerOf(detachedWorld);
    const reattachTarget = {
      x: movedData.x + movedData.width * 0.45,
      y: movedData.y + movedData.height * 0.58
    };
    tools.setSelection([created.id]);
    tools.pointerDown(input(detachedCenter, 704));
    tools.pointerMove(input(reattachTarget, 704));
    tools.pointerUp(input(reattachTarget, 704));
    await pause();
    if (rawElement(created.id)?.container?.id !== sourceId) {
      throw new Error("Dragging back did not reattach the drawing child");
    }

    const originalBeforeDuplicate = structuredClone(await inspected(created.id));
    const duplicateStart = centerOf(originalBeforeDuplicate);
    tools.setSelection([created.id]);
    tools.pointerDown(input(duplicateStart, 705, { duplicateKey: true }));
    tools.pointerMove(
      input({ x: duplicateStart.x + 22, y: duplicateStart.y + 18 }, 705, {
        duplicateKey: true
      })
    );
    tools.pointerUp(
      input({ x: duplicateStart.x + 22, y: duplicateStart.y + 18 }, 705, {
        duplicateKey: true
      })
    );
    await pause();
    const dragDuplicateId = tools.selection[0];
    if (
      dragDuplicateId === created.id ||
      rawElement(dragDuplicateId)?.container?.id !== sourceId ||
      JSON.stringify(await inspected(created.id)) !==
        JSON.stringify(originalBeforeDuplicate)
    ) {
      throw new Error("Modifier drag did not copy without moving the original");
    }

    const duplicateEvent = new KeyboardEvent("keydown", {
      key: "d",
      metaKey: true,
      bubbles: true,
      cancelable: true
    });
    surface.dispatchEvent(duplicateEvent);
    await pause();
    const commandDuplicateId = tools.selection[0];
    if (
      !duplicateEvent.defaultPrevented ||
      commandDuplicateId === dragDuplicateId ||
      rawElement(commandDuplicateId)?.container?.id !== sourceId
    ) {
      throw new Error("Cmd+D did not duplicate the contained selection");
    }
    const commandBeforeNudge = await inspected(commandDuplicateId);
    const commandRawBeforeNudge = structuredClone(
      rawElement(commandDuplicateId)
    );
    if (
      commandRawBeforeNudge?.type !== "shape" ||
      commandRawBeforeNudge.geometry.kind !== "shape"
    ) {
      throw new Error("Contained duplicate has no persisted nudge geometry");
    }
    const nudgeEvent = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true
    });
    surface.dispatchEvent(nudgeEvent);
    await pause();
    const commandAfterNudge = await inspected(commandDuplicateId);
    const commandRawAfterNudge = rawElement(commandDuplicateId);
    const nativeNudgeDelta =
      commandRawAfterNudge?.type === "shape" &&
      commandRawAfterNudge.geometry.kind === "shape"
        ? commandRawAfterNudge.geometry.bounds.x -
          commandRawBeforeNudge.geometry.bounds.x
        : null;
    if (
      !nudgeEvent.defaultPrevented ||
      commandRawAfterNudge?.type !== "shape" ||
      commandRawAfterNudge.geometry.kind !== "shape" ||
      nativeNudgeDelta === null ||
      nativeNudgeDelta <= 0 ||
      Math.abs(
        commandRawAfterNudge.geometry.bounds.y -
          commandRawBeforeNudge.geometry.bounds.y
      ) > 1e-6
    ) {
      throw new Error(
        "Arrow key did not nudge the contained selection: " +
          JSON.stringify({
            defaultPrevented: nudgeEvent.defaultPrevented,
            localBeforeX: commandRawBeforeNudge.geometry.bounds.x,
            localAfterX:
              commandRawAfterNudge?.type === "shape" &&
              commandRawAfterNudge.geometry.kind === "shape"
                ? commandRawAfterNudge.geometry.bounds.x
                : null,
            worldBeforeX: commandBeforeNudge.geometry.bounds.x,
            worldAfterX: commandAfterNudge.geometry.bounds.x,
            nativeNudgeDelta,
            selection: tools.selection,
            nativeSelection: session.host.getNativeSelection(),
            raw: commandRawAfterNudge
          })
      );
    }

    tools.setSelection([commandDuplicateId]);
    const transfer = new DataTransfer();
    const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copyEvent, "clipboardData", { value: transfer });
    surface.dispatchEvent(copyEvent);
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", { value: transfer });
    surface.dispatchEvent(pasteEvent);
    await pause();
    const pastedId = tools.selection[0];
    if (
      !copyEvent.defaultPrevented ||
      !pasteEvent.defaultPrevented ||
      pastedId === commandDuplicateId ||
      rawElement(pastedId)?.container !== undefined
    ) {
      throw new Error("Drawing clipboard did not paste a portable world element");
    }
    const deleteEvent = new KeyboardEvent("keydown", {
      key: "Delete",
      bubbles: true,
      cancelable: true
    });
    surface.dispatchEvent(deleteEvent);
    await pause();
    if (!deleteEvent.defaultPrevented || rawElement(pastedId) !== undefined) {
      throw new Error("Delete did not remove the pasted drawing element");
    }
    canvas.undo();
    await pause(180);
    if (rawElement(pastedId) === undefined) {
      throw new Error("Undo did not restore the keyboard-deleted drawing");
    }
    canvas.redo();
    await pause(180);
    if (rawElement(pastedId) !== undefined) {
      throw new Error("Redo did not remove the drawing again");
    }

    const sourceChildrenBeforeClone = workspace().document.elements
      .filter(
        (element) =>
          element.type !== "opaque" && element.container?.id === sourceId
      )
      .map((element) => element.id)
      .sort();
    const nativeSelectionData = canvas.getSelectionData(
      new Set([sourceNode()])
    );
    const nativeCloneData = canvas.cloneData(nativeSelectionData, {
      x: sourceBefore.width + 160,
      y: 0
    });
    const cloneNodeId = nativeCloneData.nodes?.[0]?.id;
    if (typeof cloneNodeId !== "string") {
      throw new Error("Native cloneData did not create a card ID");
    }
    const imported = canvas.importData(nativeCloneData, false);
    canvas.selectAll(imported);
    canvas.zoomToSelection();
    canvas.requestSave();
    await pause(220);
    const cloneChildren = workspace().document.elements
      .filter(
        (element) =>
          element.type !== "opaque" && element.container?.id === cloneNodeId
      )
      .map((element) => element.id)
      .sort();
    if (
      cloneChildren.length !== sourceChildrenBeforeClone.length ||
      cloneChildren.some((id) => sourceChildrenBeforeClone.includes(id))
    ) {
      throw new Error("Native card duplication did not clone independent children");
    }
    let cloneMount = canvas.nodes.get(cloneNodeId)?.nodeEl?.querySelector(
      'svg[data-canvas-drawing-native-card="' + cloneNodeId + '"]'
    );
    for (let attempt = 0; attempt < 20 && !(cloneMount instanceof SVGSVGElement); attempt += 1) {
      await pause(50);
      cloneMount = canvas.nodes.get(cloneNodeId)?.nodeEl?.querySelector(
        'svg[data-canvas-drawing-native-card="' + cloneNodeId + '"]'
      );
    }
    if (!(cloneMount instanceof SVGSVGElement)) {
      throw new Error("Visible native card copy did not receive a drawing mount");
    }
    const cloneOwner = canvas.getData().nodes
      ?.find((node) => node.id === cloneNodeId)
      ?.['canvas-drawing']?.owner ?? null;
    if (cloneOwner !== cloneNodeId) {
      throw new Error("Native card copy was not canonicalized to its new owner");
    }
    canvas.requestPushHistory.run?.();
    await pause(80);

    canvas.selectOnly(canvas.nodes.get(cloneNodeId));
    canvas.deleteSelection();
    await pause(180);
    if (
      workspace().nativeNodes.some((node) => node.id === cloneNodeId) ||
      workspace().document.elements.some(
        (element) =>
          element.type !== "opaque" && element.container?.id === cloneNodeId
      )
    ) {
      throw new Error("Native delete left drawing children behind");
    }
    canvas.requestPushHistory.run?.();
    await pause(80);
    canvas.undo();
    await pause(220);
    const restoredCloneChildren = workspace().document.elements
      .filter(
        (element) =>
          element.type !== "opaque" && element.container?.id === cloneNodeId
      )
      .map((element) => element.id)
      .sort();
    if (JSON.stringify(restoredCloneChildren) !== JSON.stringify(cloneChildren)) {
      throw new Error(
        "Native Undo did not restore the card-child whole: " +
          JSON.stringify({
            expected: cloneChildren,
            actual: restoredCloneChildren,
            rawNode: canvas.getData().nodes?.find(
              (node) => node.id === cloneNodeId
            ) ?? null,
            workspaceNode: workspace().nativeNodes.find(
              (node) => node.id === cloneNodeId
            ) ?? null
          })
      );
    }
    canvas.requestSave(false);

    return {
      sourceId,
      elementId: created.id,
      dragDuplicateId,
      commandDuplicateId,
      sourceChildren: sourceChildrenBeforeClone,
      cloneNodeId,
      cloneChildren,
      highlight: highlighted,
      localBounds: structuredClone(attachedRaw.geometry.bounds),
      worldBeforeMove: structuredClone(beforeMoveWorld.geometry.bounds),
      worldAfterMove: structuredClone(afterMoveWorld.geometry.bounds),
      cardMove: { x: 44, y: 28 },
      mount: {
        ...mountProof,
        clippingRetainedAfterResize: true
      },
      gestures: {
        attach: true,
        detach: true,
        reattach: true,
        modifierDuplicate: true
      },
      commands: {
        duplicate: duplicateEvent.defaultPrevented,
        nudge: nudgeEvent.defaultPrevented,
        nudgeDistance: nativeNudgeDelta,
        copy: copyEvent.defaultPrevented,
        paste: pasteEvent.defaultPrevented,
        deleteUndoRedo: true
      },
      nativeLifecycle: {
        cloneOwner,
        deleteRemovedChildren: true,
        undoRestoredExactChildren: true
      }
    };
  `, { timeoutMs: 45_000 });

  const persistedContainment = await waitForLiveState(
    async () => {
      try {
        return JSON.parse(await readFile(fixturePath, "utf8"));
      } catch {
        return null;
      }
    },
    (data) => {
      const source = data?.nodes?.find(
        (node) => node.id === containmentProof.sourceId
      );
      const clone = data?.nodes?.find(
        (node) => node.id === containmentProof.cloneNodeId
      );
      return (
        source?.["canvas-drawing"]?.owner === containmentProof.sourceId &&
        clone?.["canvas-drawing"]?.owner === containmentProof.cloneNodeId &&
        containmentProof.sourceChildren.every((id) =>
          source["canvas-drawing"].elements.some(
            (element) => element.id === id
          )
        ) &&
        containmentProof.cloneChildren.every((id) =>
          clone["canvas-drawing"].elements.some(
            (element) => element.id === id
          )
        )
      );
    },
    "Card-owned drawing persistence"
  );
  evaluateJson(`
    const leaves = app.workspace.getLeavesOfType("canvas")
      .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
    if (leaves.length > 0) {
      const keeper = app.workspace.getLeaf("tab");
      await keeper.setViewState({ type: "empty", active: true });
    }
    for (const leaf of leaves) leaf.detach();
    return { detached: leaves.length };
  `);
  await delay(250);
  obsidian("open", `path=${fixture}`);
  settleObsidianWindow();
  const reopenedContainment = await waitForLiveState(
    () =>
      evaluateJson(`
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const session = [...(plugin?.sessions?.values?.() ?? [])]
          .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
        const leaf = app.workspace.getLeavesOfType("canvas")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
        const canvas = leaf?.view?.canvas;
        if (!session || !canvas) return { ready: false };
        const workspace = session.readWorkspace();
        const sourceChildren = workspace.document.elements
          .filter(
            (element) =>
              element.type !== "opaque" &&
              element.container?.id === ${JSON.stringify(containmentProof.sourceId)}
          )
          .map((element) => element.id)
          .sort();
        const cloneChildren = workspace.document.elements
          .filter(
            (element) =>
              element.type !== "opaque" &&
              element.container?.id === ${JSON.stringify(containmentProof.cloneNodeId)}
          )
          .map((element) => element.id)
          .sort();
        return {
          ready: true,
          sourceChildren,
          cloneChildren,
          mounts: workspace.nativeNodes
            .filter((node) =>
              [
                ${JSON.stringify(containmentProof.sourceId)},
                ${JSON.stringify(containmentProof.cloneNodeId)}
              ].includes(node.id)
            )
            .map((node) => ({
              id: node.id,
              mounted: canvas.nodes.get(node.id)?.nodeEl?.querySelector(
                'svg[data-canvas-drawing-native-card="' + node.id + '"]'
              ) instanceof SVGSVGElement
            }))
        };
      `),
    (value) =>
      value.ready === true &&
      JSON.stringify(value.sourceChildren) ===
        JSON.stringify(containmentProof.sourceChildren) &&
      JSON.stringify(value.cloneChildren) ===
        JSON.stringify(containmentProof.cloneChildren) &&
      value.mounts.every((mount) => mount.mounted),
    "Card-owned drawing reopen"
  );
  proof.containment = {
    ...containmentProof,
    persistedNodeCount: persistedContainment.nodes.length,
    reopened: reopenedContainment
  };

  const shapeProof = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
    const canvas = leaf?.view?.canvas;
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!leaf || !canvas || !session) {
      throw new Error("Parametric shape live proof session is unavailable");
    }
    const tools = session.tools;
    const toolbar = session.toolbar?.element;
    const inspector = session.inspector?.element;
    if (!(toolbar instanceof HTMLElement) || !(inspector instanceof HTMLElement)) {
      throw new Error("Shape toolbar or exact properties are unavailable");
    }
    canvas.zoomToFit();
    canvas.setViewport(canvas.tx, canvas.ty, canvas.tZoom);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const viewport = session.getViewportBounds();
    const nativeBounds = session.readWorkspace().nativeNodes.map(
      (node) => node.bounds
    );
    const envelope = { left: 250, right: 300, top: 80, bottom: 180 };
    const base = [0.2, 0.4, 0.6, 0.8].flatMap((yRatio) =>
      [0.2, 0.4, 0.6, 0.8].map((xRatio) => ({
        x: viewport.x + viewport.width * xRatio,
        y: viewport.y + viewport.height * yRatio
      }))
    ).find((candidate) => {
      const area = {
        x: candidate.x - envelope.left,
        y: candidate.y - envelope.top,
        width: envelope.left + envelope.right,
        height: envelope.top + envelope.bottom
      };
      return (
        area.x >= viewport.x &&
        area.y >= viewport.y &&
        area.x + area.width <= viewport.x + viewport.width &&
        area.y + area.height <= viewport.y + viewport.height &&
        nativeBounds.every(
          (bounds) =>
            area.x + area.width < bounds.x ||
            bounds.x + bounds.width < area.x ||
            area.y + area.height < bounds.y ||
            bounds.y + bounds.height < area.y
        )
      );
    });
    if (!base) throw new Error("No native-free area is visible for parametric shapes");

    function clientAt(world) {
      const origin = canvas.posFromClient({ x: 0, y: 0 });
      const xStep = canvas.posFromClient({ x: 1, y: 0 });
      const yStep = canvas.posFromClient({ x: 0, y: 1 });
      const ax = xStep.x - origin.x;
      const ay = xStep.y - origin.y;
      const bx = yStep.x - origin.x;
      const by = yStep.y - origin.y;
      const determinant = ax * by - ay * bx;
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      return {
        x: (dx * by - dy * bx) / determinant,
        y: (ax * dy - ay * dx) / determinant
      };
    }
    function pointer(world, pointerId) {
      return {
        pointerId,
        client: clientAt(world),
        pointerType: "mouse",
        primaryButton: true,
        clickCount: 1
      };
    }
    function elements() {
      return session.readWorkspace().document.elements;
    }
    function boundsShape(id, shape) {
      const element = elements().find((candidate) => candidate.id === id);
      if (
        element?.type !== "shape" ||
        element.shape !== shape ||
        element.geometry.kind !== "shape"
      ) {
        throw new Error('Scientific shape "' + shape + '" is unavailable');
      }
      return element;
    }
    const beforeIds = new Set(elements().map((element) => element.id));
    function draw(shape, start, end, pointerId) {
      tools.setSelection([]);
      session.setTool(shape);
      tools.pointerDown(pointer(start, pointerId));
      tools.pointerMove(pointer(end, pointerId));
      tools.pointerUp(pointer(end, pointerId));
      const created = elements().find(
        (element) =>
          !beforeIds.has(element.id) &&
          element.type === "shape" &&
          element.shape === shape
      );
      if (!created) throw new Error('Scientific tool "' + shape + '" created nothing');
      beforeIds.add(created.id);
      return created;
    }
    function dragHandle(id, start, end, pointerId) {
      session.setTool("select");
      tools.setSelection([id]);
      if (!tools.pointerDown(pointer(start, pointerId))) {
        throw new Error("Scientific handle did not claim pointer down");
      }
      tools.pointerMove(pointer(end, pointerId));
      tools.pointerUp(pointer(end, pointerId));
    }
    async function dragVisibleHandle(id, handleId, target, pointerId) {
      session.setTool("select");
      tools.setSelection([id]);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const handle = leaf.view.containerEl.querySelector(
        '[data-selection-vertex="' + handleId + '"]'
      );
      if (!(handle instanceof SVGCircleElement)) {
        throw new Error('Direct shape handle "' + handleId + '" is unavailable');
      }
      const start = {
        x: Number(handle.getAttribute("cx")),
        y: Number(handle.getAttribute("cy"))
      };
      dragHandle(id, start, target, pointerId);
      return start;
    }
    async function editExact(id, values) {
      tools.setSelection([id]);
      await new Promise((resolve) => setTimeout(resolve, 30));
      let changed = null;
      for (const [label, value] of Object.entries(values)) {
        const control = inspector.querySelector('[aria-label="' + label + '"]');
        if (
          !(control instanceof HTMLInputElement) &&
          !(control instanceof HTMLSelectElement)
        ) {
          throw new Error('Exact shape control "' + label + '" is unavailable');
        }
        control.value = String(value);
        changed = control;
      }
      if (changed === null) throw new Error("Exact shape edit was empty");
      changed.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }

    tools.setSelection([]);
    session.setTool("axis");
    const primary = toolbar.querySelector(
      '[data-tool-picker-primary="shape"]'
    );
    const typePicker = toolbar.querySelector(
      '[data-tool-type-picker="shape"]'
    );
    if (
      !(primary instanceof HTMLButtonElement) ||
      !(typePicker instanceof HTMLButtonElement) ||
      primary.parentElement?.querySelectorAll(":scope > button").length !== 1
    ) {
      throw new Error("Parametric forms are not owned by the Shape family");
    }
    const menuSection = typePicker.dataset.canvasDrawingMenuSection;
    const menuFamily = typePicker.dataset.toolTypePicker;
    if (menuFamily !== "shape") {
      throw new Error("Parametric forms do not share the Shape menu owner");
    }
    typePicker.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const menuItems = [
      ...typePicker.ownerDocument.querySelectorAll(
        '.menu-item[data-section="' + menuSection + '"]'
      )
    ];
    const menuTitles = menuItems.map(
      (item) => item.querySelector(".menu-item-title")?.textContent?.trim() ?? ""
    );
    const expectedShapeMenu = [
      "Rectangle",
      "Ellipse",
      "Diamond",
      "Triangle",
      "Hexagon",
      "Parallelogram",
      "Cylinder",
      "Cycle",
      "Axis",
      "Wave",
      "Arc",
      "Brace"
    ];
    if (JSON.stringify(menuTitles) !== JSON.stringify(expectedShapeMenu)) {
      throw new Error("Shape menu did not include the complete parametric vocabulary");
    }
    const waveMenuItem = menuItems.find(
      (item) => item.querySelector(".menu-item-title")?.textContent?.trim() === "Wave"
    );
    if (!(waveMenuItem instanceof HTMLElement)) {
      throw new Error("Wave menu item is unavailable");
    }
    waveMenuItem.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (tools.activeTool !== "wave" || primary.dataset.tool !== "wave") {
      throw new Error("Shape family did not remember Wave");
    }

    const historyBefore = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    const wave = draw(
      "wave",
      { x: base.x - 240, y: base.y + 20 },
      { x: base.x - 40, y: base.y + 80 },
      801
    );
    const axis = draw(
      "axis",
      { x: base.x - 240, y: base.y + 110 },
      { x: base.x - 100, y: base.y + 180 },
      802
    );
    const arc = draw(
      "arc",
      { x: base.x + 20, y: base.y + 20 },
      { x: base.x + 120, y: base.y + 90 },
      803
    );
    const brace = draw(
      "brace",
      { x: base.x + 150, y: base.y + 30 },
      { x: base.x + 195, y: base.y + 250 },
      804
    );

    const ordinaryPlacements = [
      ["rectangle", "rectangle", 0, 0],
      ["ellipse", "ellipse", 2, 0],
      ["diamond", "diamond", 0, 1],
      ["triangle", "triangle", 1, 1],
      ["hexagon", "hexagon", 2, 1],
      ["parallelogram", "parallelogram", 0, 2],
      ["cylinder", "cylinder", 1, 2],
      ["cycle", "cycle", 2, 2]
    ];
    const ordinary = {};
    for (const [key, shape, column, row] of ordinaryPlacements) {
      const start = {
        x: base.x - 230 + column * 80,
        y: base.y - 60 + row * 80
      };
      ordinary[key] = draw(
        shape,
        start,
        { x: start.x + 60, y: start.y + 50 },
        820 + row * 3 + column
      );
    }

    const cornerTarget = (bounds, ratio) => {
      const distance = Math.min(bounds.width, bounds.height) *
        (0.08 + ratio / 0.5 * 0.34);
      return { x: bounds.x + distance, y: bounds.y + distance };
    };
    const rectangleBounds = ordinary.rectangle.geometry.bounds;
    await dragVisibleHandle(
      ordinary.rectangle.id,
      "shape:corner-radius",
      cornerTarget(rectangleBounds, 0.2),
      830
    );
    await editExact(ordinary.ellipse.id, { Rings: 4 });
    const ellipseBounds = ordinary.ellipse.geometry.bounds;
    await dragVisibleHandle(
      ordinary.ellipse.id,
      "shape:inner-radius",
      {
        x: ellipseBounds.x + ellipseBounds.width * 0.75,
        y: ellipseBounds.y + ellipseBounds.height / 2
      },
      832
    );
    const diamondBounds = ordinary.diamond.geometry.bounds;
    await dragVisibleHandle(
      ordinary.diamond.id,
      "shape:waist",
      {
        x: diamondBounds.x + diamondBounds.width * 0.75,
        y: diamondBounds.y + diamondBounds.height * 0.7
      },
      833
    );
    await editExact(ordinary.diamond.id, { Corners: 20 });
    const triangleBounds = ordinary.triangle.geometry.bounds;
    const triangleCenter = {
      x: triangleBounds.x + triangleBounds.width / 2,
      y: triangleBounds.y + triangleBounds.height / 2
    };
    const triangleTarget = (x, y) => {
      const world = {
        x: triangleBounds.x + triangleBounds.width * x,
        y: triangleBounds.y + triangleBounds.height * y
      };
      return {
        x: world.x * 0.82 + triangleCenter.x * 0.18,
        y: world.y * 0.82 + triangleCenter.y * 0.18
      };
    };
    await dragVisibleHandle(
      ordinary.triangle.id,
      "shape:triangle-point:0",
      triangleTarget(0.3, 0.15),
      834
    );
    await dragVisibleHandle(
      ordinary.triangle.id,
      "shape:triangle-point:1",
      triangleTarget(0.85, 0.9),
      839
    );
    await dragVisibleHandle(
      ordinary.triangle.id,
      "shape:triangle-point:2",
      triangleTarget(0.1, 0.8),
      840
    );
    await editExact(ordinary.triangle.id, { Corners: 20 });
    const hexagonBounds = ordinary.hexagon.geometry.bounds;
    await dragVisibleHandle(
      ordinary.hexagon.id,
      "shape:inset",
      {
        x: hexagonBounds.x + hexagonBounds.width * 0.35,
        y: hexagonBounds.y
      },
      835
    );
    await editExact(ordinary.hexagon.id, { Sides: 9, Corners: 18 });
    const parallelogramBounds = ordinary.parallelogram.geometry.bounds;
    await dragVisibleHandle(
      ordinary.parallelogram.id,
      "shape:skew",
      {
        x: parallelogramBounds.x + parallelogramBounds.width * 0.25,
        y: parallelogramBounds.y + parallelogramBounds.height * 0.2
      },
      836
    );
    await editExact(ordinary.parallelogram.id, {
      Vertical: -20,
      Corners: 15
    });
    const cylinderBounds = ordinary.cylinder.geometry.bounds;
    await dragVisibleHandle(
      ordinary.cylinder.id,
      "shape:cap-ratio",
      {
        x: cylinderBounds.x,
        y: cylinderBounds.y + cylinderBounds.height * 0.2
      },
      837
    );
    await editExact(ordinary.cylinder.id, { Levels: 4 });
    const cycleBounds = ordinary.cycle.geometry.bounds;
    await dragVisibleHandle(
      ordinary.cycle.id,
      "shape:cycle-gap",
      {
        x:
          cycleBounds.x + cycleBounds.width / 2 +
          Math.cos(-Math.PI / 6) * cycleBounds.width / 2,
        y:
          cycleBounds.y + cycleBounds.height / 2 +
          Math.sin(-Math.PI / 6) * cycleBounds.height / 2
      },
      838
    );
    await editExact(ordinary.cycle.id, {
      "Cycle direction": "counterclockwise"
    });

    const editedOrdinary = Object.fromEntries(
      ordinaryPlacements.map(([key, shape]) => [
        key,
        boundsShape(ordinary[key].id, shape)
      ])
    );
    const ordinaryParameters = {
      rectangle: editedOrdinary.rectangle.geometry.cornerRadius,
      ellipse: {
        innerRadius: editedOrdinary.ellipse.geometry.innerRadius,
        rings: editedOrdinary.ellipse.geometry.rings
      },
      diamond: {
        waist: editedOrdinary.diamond.geometry.waist,
        cornerRadius: editedOrdinary.diamond.geometry.cornerRadius
      },
      triangle: {
        vertices: structuredClone(editedOrdinary.triangle.geometry.vertices),
        cornerRadius: editedOrdinary.triangle.geometry.cornerRadius
      },
      hexagon: {
        inset: editedOrdinary.hexagon.geometry.inset,
        sides: editedOrdinary.hexagon.geometry.sides,
        cornerRadius: editedOrdinary.hexagon.geometry.cornerRadius
      },
      parallelogram: {
        skew: editedOrdinary.parallelogram.geometry.skew,
        verticalSkew: editedOrdinary.parallelogram.geometry.verticalSkew,
        cornerRadius: editedOrdinary.parallelogram.geometry.cornerRadius
      },
      cylinder: {
        capRatio: editedOrdinary.cylinder.geometry.capRatio,
        levels: editedOrdinary.cylinder.geometry.levels
      },
      cycle: {
        gapAngle: editedOrdinary.cycle.geometry.gapAngle,
        direction: editedOrdinary.cycle.geometry.direction
      }
    };
    const expectedTriangle = [
      { x: 0.3, y: 0.15 },
      { x: 0.85, y: 0.9 },
      { x: 0.1, y: 0.8 }
    ];
    const triangleExact = ordinaryParameters.triangle.vertices.every(
      (vertex, index) =>
        Math.abs(vertex.x - expectedTriangle[index].x) < 1e-5 &&
        Math.abs(vertex.y - expectedTriangle[index].y) < 1e-5
    );
    if (
      Math.abs(ordinaryParameters.rectangle - 0.2) > 1e-5 ||
      ordinaryParameters.ellipse.rings !== 4 ||
      Math.abs(ordinaryParameters.ellipse.innerRadius - 0.5) > 1e-5 ||
      Math.abs(ordinaryParameters.diamond.waist - 0.7) > 1e-5 ||
      Math.abs(ordinaryParameters.diamond.cornerRadius - 0.2) > 1e-5 ||
      !triangleExact ||
      Math.abs(ordinaryParameters.triangle.cornerRadius - 0.2) > 1e-5 ||
      ordinaryParameters.hexagon.sides !== 9 ||
      Math.abs(ordinaryParameters.hexagon.inset - 0.35) > 1e-5 ||
      Math.abs(ordinaryParameters.hexagon.cornerRadius - 0.18) > 1e-5 ||
      Math.abs(ordinaryParameters.parallelogram.skew + 0.25) > 1e-5 ||
      Math.abs(ordinaryParameters.parallelogram.verticalSkew + 0.2) > 1e-5 ||
      Math.abs(ordinaryParameters.parallelogram.cornerRadius - 0.15) > 1e-5 ||
      Math.abs(ordinaryParameters.cylinder.capRatio - 0.4) > 1e-5 ||
      ordinaryParameters.cylinder.levels !== 4 ||
      Math.abs(ordinaryParameters.cycle.gapAngle - 30) > 1e-5 ||
      ordinaryParameters.cycle.direction !== "counterclockwise"
    ) {
      throw new Error("Ordinary smart-shape parameters diverged from their controls");
    }

    const axisBounds = structuredClone(axis.geometry.bounds);
    await dragVisibleHandle(
      axis.id,
      "scientific:axis-x",
      {
        x: axisBounds.x + axisBounds.width + 40,
        y: axisBounds.y + axisBounds.height
      },
      841
    );
    await dragVisibleHandle(
      axis.id,
      "scientific:axis-y",
      { x: axisBounds.x, y: axisBounds.y - 30 },
      842
    );
    await dragVisibleHandle(
      axis.id,
      "scientific:tick-step",
      { x: axisBounds.x + 25, y: axisBounds.y + axisBounds.height },
      805
    );
    const editedAxis = boundsShape(axis.id, "axis");
    if (
      Math.abs(editedAxis.geometry.tickStep - 25) > 1e-5 ||
      Math.abs(editedAxis.geometry.bounds.width - axisBounds.width - 40) > 1e-5 ||
      Math.abs(editedAxis.geometry.bounds.height - axisBounds.height - 30) > 1e-5 ||
      Math.abs(editedAxis.geometry.bounds.y - axisBounds.y + 30) > 1e-5
    ) {
      throw new Error("Axis X/Y ends and tick spacing did not stay independent");
    }

    const waveBounds = structuredClone(wave.geometry.bounds);
    const waveCenterY = waveBounds.y + waveBounds.height / 2;
    dragHandle(
      wave.id,
      {
        x: waveBounds.x + waveBounds.width / wave.geometry.cycles,
        y: waveCenterY
      },
      { x: waveBounds.x + waveBounds.width / 5, y: waveCenterY },
      806
    );
    dragHandle(
      wave.id,
      { x: waveBounds.x + waveBounds.width * 0.05, y: waveCenterY },
      { x: waveBounds.x + waveBounds.width * 0.1, y: waveCenterY },
      807
    );
    dragHandle(
      wave.id,
      {
        x: waveBounds.x + waveBounds.width,
        y: waveBounds.y + waveBounds.height
      },
      {
        x: waveBounds.x + waveBounds.width,
        y: waveBounds.y + waveBounds.height + 20
      },
      808
    );
    const resizedWave = boundsShape(wave.id, "wave");
    const resizedWaveBounds = resizedWave.geometry.bounds;
    const waveDetailLevel = inspector.querySelector(
      '[aria-label="Detail level"]'
    );
    const waveDetailStrength = inspector.querySelector(
      '[aria-label="Detail strength"]'
    );
    const waveDetailShift = inspector.querySelector(
      '[aria-label="Detail shift"]'
    );
    if (
      !(waveDetailLevel instanceof HTMLInputElement) ||
      !(waveDetailStrength instanceof HTMLInputElement) ||
      !(waveDetailShift instanceof HTMLInputElement)
    ) {
      throw new Error("Per-level wave controls are unavailable");
    }
    const configureDetail = (label, amplitude, shift) => {
      const level = inspector.querySelector(
        '[aria-label="Detail level: ' + label + '"]'
      );
      if (!(level instanceof HTMLButtonElement)) {
        throw new Error("Wave level " + label + " is unavailable");
      }
      level.click();
      waveDetailStrength.value = String(amplitude * 100);
      waveDetailShift.value = String(shift);
      waveDetailShift.dispatchEvent(new Event("change", { bubbles: true }));
    };
    configureDetail("1/2", 0.3, 60);
    configureDetail("1/4", 0.18, -45);
    configureDetail("1/8", 0.08, 120);

    const firstLevel = inspector.querySelector(
      '[aria-label="Detail level: 1/2"]'
    );
    if (!(firstLevel instanceof HTMLButtonElement)) {
      throw new Error("First wave detail level is unavailable");
    }
    firstLevel.click();
    const configuredWave = boundsShape(wave.id, "wave");
    const detailNode = leaf.view.containerEl.querySelector(
      '[data-selection-vertex="scientific:detail:0"]'
    );
    if (!(detailNode instanceof SVGCircleElement)) {
      throw new Error("Direct 1/2 wave handle is unavailable");
    }
    const detailStart = {
      x: Number(detailNode.getAttribute("cx")),
      y: Number(detailNode.getAttribute("cy"))
    };
    const detailParameter =
      (detailStart.x - resizedWaveBounds.x) / resizedWaveBounds.width;
    const components = [
      { frequency: 1, amplitude: 1, shift: 0 },
      ...configuredWave.geometry.details.map((detail, index) => ({
        frequency: 2 ** (index + 1),
        amplitude: detail.amplitude,
        shift: detail.shift * Math.PI / 180
      }))
    ].filter((component) => component.amplitude > 0);
    const baseAngle =
      Math.PI * 2 * configuredWave.geometry.cycles * detailParameter +
      configuredWave.geometry.phase * Math.PI / 180;
    const normalizedValue =
      components.reduce(
        (sum, component) =>
          sum + component.amplitude * Math.sin(
            baseAngle * component.frequency - component.shift
          ),
        0
      ) / components.reduce((sum, component) => sum + component.amplitude, 0);
    const expectedDetailY =
      resizedWaveBounds.y + resizedWaveBounds.height / 2 -
      resizedWaveBounds.height / 2 * normalizedValue;
    if (Math.abs(detailStart.y - expectedDetailY) > 1e-5) {
      throw new Error("Wave detail handle did not remain on the visible wave");
    }
    const detailShiftDelta =
      resizedWaveBounds.width /
      configuredWave.geometry.cycles /
      2 /
      12;
    dragHandle(
      wave.id,
      detailStart,
      { x: detailStart.x + detailShiftDelta, y: detailStart.y },
      809
    );

    const editedWave = boundsShape(wave.id, "wave");
    if (
      editedWave.geometry.cycles !== 5 ||
      Math.abs(editedWave.geometry.phase - 270) > 1e-5 ||
      Math.abs(editedWave.geometry.details[0].amplitude - 0.3) > 1e-5 ||
      Math.abs(editedWave.geometry.details[0].shift - 90) > 1e-5 ||
      Math.abs(editedWave.geometry.details[1].amplitude - 0.18) > 1e-5 ||
      Math.abs(editedWave.geometry.details[1].shift + 45) > 1e-5 ||
      Math.abs(editedWave.geometry.details[2].amplitude - 0.08) > 1e-5 ||
      Math.abs(editedWave.geometry.details[2].shift - 120) > 1e-5 ||
      waveDetailLevel.value !== "0" ||
      waveDetailStrength.value !== "30" ||
      waveDetailShift.value !== "90" ||
      Math.abs(editedWave.geometry.bounds.height - waveBounds.height - 20) > 1e-5
    ) {
      throw new Error(
        "Wave did not keep independent strength and shift for every level"
      );
    }

    await editExact(arc.id, { "Arc rings": 3 });
    const arcBounds = structuredClone(arc.geometry.bounds);
    dragHandle(
      arc.id,
      {
        x: arcBounds.x + arcBounds.width / 2,
        y: arcBounds.y + arcBounds.height
      },
      {
        x: arcBounds.x + arcBounds.width,
        y: arcBounds.y + arcBounds.height / 2
      },
      810
    );
    await dragVisibleHandle(
      arc.id,
      "scientific:arc-inner",
      {
        x: arcBounds.x + arcBounds.width / 2 + arcBounds.width / 2 * 0.4,
        y: arcBounds.y + arcBounds.height / 2
      },
      843
    );
    const editedArc = boundsShape(arc.id, "arc");
    if (
      Math.abs(editedArc.geometry.sweepAngle - 150) > 1e-5 ||
      editedArc.geometry.rings !== 3 ||
      Math.abs(editedArc.geometry.innerRadius - 0.4) > 1e-5
    ) {
      throw new Error("Arc endpoints and concentric arcs diverged");
    }

    tools.setSelection([brace.id]);
    const braceStyle = inspector.querySelector('[aria-label="Brace style"]');
    const braceOrientation = inspector.querySelector(
      '[aria-label="Brace orientation"]'
    );
    const braceDepth = inspector.querySelector('[aria-label="Brace depth"]');
    const braceCenter = inspector.querySelector('[aria-label="Brace center"]');
    if (
      !(braceStyle instanceof HTMLSelectElement) ||
      !(braceOrientation instanceof HTMLSelectElement) ||
      !(braceDepth instanceof HTMLInputElement) ||
      !(braceCenter instanceof HTMLInputElement) ||
      boundsShape(brace.id, "brace").geometry.orientation !== "vertical" ||
      braceOrientation.value !== "vertical"
    ) {
      throw new Error("Brace exact controls are unavailable");
    }
    braceStyle.value = "square";
    braceDepth.value = "40";
    braceCenter.value = "65";
    braceStyle.dispatchEvent(new Event("change", { bubbles: true }));
    const editedBrace = boundsShape(brace.id, "brace");
    if (
      editedBrace.geometry.variant !== "square" ||
      editedBrace.geometry.orientation !== "vertical" ||
      Math.abs(editedBrace.geometry.depth - 0.4) > 1e-5 ||
      Math.abs(editedBrace.geometry.center - 0.65) > 1e-5
    ) {
      throw new Error("Brace style and proportions did not share one geometry owner");
    }

    const expectedBrace = structuredClone(editedBrace.geometry);
    canvas.undo();
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (boundsShape(brace.id, "brace").geometry.variant !== "curly") {
      throw new Error("Undo did not remove only the brace exact edit");
    }
    canvas.redo();
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (
      JSON.stringify(boundsShape(brace.id, "brace").geometry) !==
      JSON.stringify(expectedBrace)
    ) {
      throw new Error("Redo did not restore the exact brace geometry");
    }
    const historyAfter = {
      current: canvas.history.current,
      length: canvas.history.data.length
    };
    if (historyAfter.current !== historyBefore.current + 42) {
      throw new Error(
        "Parametric shape gestures created " +
        String(historyAfter.current - historyBefore.current) +
        " history states instead of 42"
      );
    }
    canvas.requestSave(false);

    return {
      ids: {
        rectangle: ordinary.rectangle.id,
        ellipse: ordinary.ellipse.id,
        diamond: ordinary.diamond.id,
        triangle: ordinary.triangle.id,
        hexagon: ordinary.hexagon.id,
        parallelogram: ordinary.parallelogram.id,
        cylinder: ordinary.cylinder.id,
        cycle: ordinary.cycle.id,
        axis: axis.id,
        wave: wave.id,
        arc: arc.id,
        brace: brace.id
      },
      menu: {
        family: menuFamily,
        titles: menuTitles,
        remembered: primary.dataset.tool,
        onePrimaryButton: true
      },
      ordinary: {
        parameters: ordinaryParameters,
        directConstructionControls: true
      },
      axis: {
        tickStep: editedAxis.geometry.tickStep,
        bounds: structuredClone(editedAxis.geometry.bounds)
      },
      wave: {
        cycles: editedWave.geometry.cycles,
        phase: editedWave.geometry.phase,
        details: structuredClone(editedWave.geometry.details),
        bounds: structuredClone(editedWave.geometry.bounds)
      },
      arc: {
        startAngle: editedArc.geometry.startAngle,
        sweepAngle: editedArc.geometry.sweepAngle,
        rings: editedArc.geometry.rings,
        innerRadius: editedArc.geometry.innerRadius,
        bounds: structuredClone(editedArc.geometry.bounds)
      },
      brace: {
        variant: editedBrace.geometry.variant,
        orientation: editedBrace.geometry.orientation,
        depth: editedBrace.geometry.depth,
        center: editedBrace.geometry.center,
        bounds: structuredClone(editedBrace.geometry.bounds)
      },
      history: {
        before: historyBefore,
        after: historyAfter,
        undoRedoExact: true
      }
    };
  `, { timeoutMs: 30_000 });
  Object.assign(proof.ids, shapeProof.ids);
  proof.shapes = shapeProof;
  await waitForSavedDrawing(Object.values(shapeProof.ids));

  evaluateJson(`
    const leaves = app.workspace.getLeavesOfType("canvas")
      .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
    if (leaves.length > 0) {
      const keeper = app.workspace.getLeaf("tab");
      await keeper.setViewState({ type: "empty", active: true });
    }
    for (const leaf of leaves) leaf.detach();
    return { detached: leaves.length };
  `);
  await delay(250);
  obsidian("open", `path=${fixture}`);
  settleObsidianWindow();
  proof.shapes.reopened = await waitForLiveState(
    () =>
      evaluateJson(`
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const session = [...(plugin?.sessions?.values?.() ?? [])]
          .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
        if (!session) return { ready: false };
        const byId = new Map(
          session.readWorkspace().document.elements.map((element) => [element.id, element])
        );
        const ids = ${JSON.stringify(shapeProof.ids)};
        const values = Object.fromEntries(
          Object.entries(ids).map(([shape, id]) => [shape, structuredClone(byId.get(id) ?? null)])
        );
        return {
          ready: Object.values(values).every((element) => element?.type === "shape"),
          values
        };
      `),
    (value) =>
      value.ready === true &&
      Math.abs(value.values.rectangle?.geometry?.cornerRadius - 0.2) < 1e-5 &&
      Math.abs(value.values.ellipse?.geometry?.innerRadius - 0.5) < 1e-5 &&
      value.values.ellipse?.geometry?.rings === 4 &&
      Math.abs(value.values.diamond?.geometry?.waist - 0.7) < 1e-5 &&
      Math.abs(value.values.diamond?.geometry?.cornerRadius - 0.2) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[0]?.x - 0.3) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[0]?.y - 0.15) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[1]?.x - 0.85) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[1]?.y - 0.9) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[2]?.x - 0.1) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.vertices?.[2]?.y - 0.8) < 1e-5 &&
      Math.abs(value.values.triangle?.geometry?.cornerRadius - 0.2) < 1e-5 &&
      Math.abs(value.values.hexagon?.geometry?.inset - 0.35) < 1e-5 &&
      value.values.hexagon?.geometry?.sides === 9 &&
      Math.abs(value.values.hexagon?.geometry?.cornerRadius - 0.18) < 1e-5 &&
      Math.abs(value.values.parallelogram?.geometry?.skew + 0.25) < 1e-5 &&
      Math.abs(value.values.parallelogram?.geometry?.verticalSkew + 0.2) < 1e-5 &&
      Math.abs(value.values.parallelogram?.geometry?.cornerRadius - 0.15) < 1e-5 &&
      Math.abs(value.values.cylinder?.geometry?.capRatio - 0.4) < 1e-5 &&
      value.values.cylinder?.geometry?.levels === 4 &&
      Math.abs(value.values.cycle?.geometry?.gapAngle - 30) < 1e-5 &&
      value.values.cycle?.geometry?.direction === "counterclockwise" &&
      value.values.axis?.geometry?.tickStep !== undefined &&
      value.values.wave?.geometry?.cycles === 5 &&
      value.values.wave?.geometry?.phase > 269.99 &&
      Math.abs(value.values.wave?.geometry?.details?.[0]?.amplitude - 0.3) < 1e-5 &&
      Math.abs(value.values.wave?.geometry?.details?.[0]?.shift - 90) < 1e-5 &&
      Math.abs(value.values.wave?.geometry?.details?.[1]?.amplitude - 0.18) < 1e-5 &&
      Math.abs(value.values.wave?.geometry?.details?.[1]?.shift + 45) < 1e-5 &&
      Math.abs(value.values.wave?.geometry?.details?.[2]?.amplitude - 0.08) < 1e-5 &&
      Math.abs(value.values.wave?.geometry?.details?.[2]?.shift - 120) < 1e-5 &&
      value.values.arc?.geometry?.sweepAngle > 149.99 &&
      value.values.arc?.geometry?.rings === 3 &&
      Math.abs(value.values.arc?.geometry?.innerRadius - 0.4) < 1e-5 &&
      value.values.brace?.geometry?.variant === "square" &&
      value.values.brace?.geometry?.orientation === "vertical" &&
      Math.abs(value.values.brace?.geometry?.depth - 0.4) < 1e-5 &&
      Math.abs(value.values.brace?.geometry?.center - 0.65) < 1e-5,
    "Parametric shape reopen"
  );

  const ids = Object.values(proof.ids);
  await waitForSavedDrawing(ids);
  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const session = [...(plugin?.sessions?.values?.() ?? [])]
      .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
    if (!session) throw new Error("Screenshot selection session is unavailable");
    session.setTool("select");
    session.tools.setSelection([${JSON.stringify(proof.ids.wave)}]);
    return {
      activeTool: session.tools.activeTool,
      selection: [...session.tools.selection]
    };
  `);
  await delay(100);
  obsidian("dev:screenshot", `path=${screenshotPath}`);
  const errors = obsidian("dev:errors");
  const consoleErrors = obsidian("dev:console", "level=error");
  const consoleWarnings = obsidian("dev:console", "level=warn");
  result.developerOutput = { errors, consoleErrors, consoleWarnings };
  result.screenshot = screenshotPath;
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

  result.proof = proof;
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
    result.fixtureRestore = await restoreFixture();
    result.fixtureRestored = true;
  } catch (error) {
    result.fixtureRestored = false;
    result.cleanupFailure = {
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
      ...(typeof error === "object" &&
      error !== null &&
      "restoreState" in error
        ? { restoreState: error.restoreState }
        : {})
    };
    failure ??= error;
  }
  if (attachedDebugger) {
    try {
      obsidian("dev:debug", "off");
      result.debuggerRestored = true;
    } catch (error) {
      result.debuggerRestored = false;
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
  result.ok = result.ok && result.fixtureRestored === true && failure === undefined;
  await writeFile(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
}

if (failure !== undefined) {
  throw failure;
}

console.log(`Human tool workflow verified and fixture restored: ${fixture}`);
console.log(`Receipt: ${receiptPath}`);
console.log(`Screenshot: ${screenshotPath}`);
