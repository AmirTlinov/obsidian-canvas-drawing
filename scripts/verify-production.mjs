import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  assertProtectedCanvasBaseline,
  assertProtectedCanvasQuietWindow,
  readProtectedCanvasBaseline
} from "./protected-canvas-baseline.mjs";
import {
  RELEASE_FILES,
  assertExactEntries,
  listArchiveEntries,
  sha256
} from "./package-release.mjs";

const PROOF_DRAWING_IDS = Object.freeze([
  "draw:proof:boundary",
  "draw:proof:mechanism",
  "draw:proof:axes",
  "draw:proof:pen",
  "draw:proof:marker",
  "draw:proof:connector",
  "draw:proof:dimension",
  "draw:proof:angle"
]);
const PROOF_NATIVE_NODE_IDS = Object.freeze([
  "cd00000000000001",
  "cd00000000000002"
]);
const PROOF_NATIVE_EDGE = Object.freeze({
  id: "ce00000000000001",
  fromNode: "cd00000000000001",
  fromSide: "right",
  toNode: "cd00000000000002",
  toSide: "left",
  label: "semantic relation"
});
const PROOF_NATIVE_EDGE_IDS = Object.freeze([PROOF_NATIVE_EDGE.id]);
const DEFAULT_RELEASE_RECEIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "release",
  "receipt.json"
);

export async function runProductionProof(
  arguments_ = process.argv.slice(2)
) {
  const options = parseOptions(arguments_);
  const requestedVaultRoot = options.get("vault");
  const vaultName = options.get("vault-name");
  const protectedBaselinePath = options.get("protected-baseline");
  const releaseReceiptPath =
    options.get("release-receipt") ?? DEFAULT_RELEASE_RECEIPT;
  if (
    typeof requestedVaultRoot !== "string" ||
    typeof vaultName !== "string" ||
    typeof protectedBaselinePath !== "string" ||
    !path.isAbsolute(protectedBaselinePath) ||
    typeof releaseReceiptPath !== "string" ||
    !path.isAbsolute(releaseReceiptPath) ||
    options.get("confirm") !== true
  ) {
    throw new Error(
      "Usage: node scripts/verify-production.mjs --vault=/absolute/vault/path --vault-name=NAME --protected-baseline=/absolute/baseline.json [--release-receipt=/absolute/release/receipt.json] --confirm"
    );
  }
  if (
    !path.isAbsolute(requestedVaultRoot) ||
    path.basename(requestedVaultRoot) !== vaultName
  ) {
    throw new Error("Production vault path and vault name do not identify the same vault.");
  }
  if (vaultName === "Canvas Drawing Lab") {
    throw new Error("Production proof cannot target the development vault.");
  }

  const vaultRoot = await realpath(requestedVaultRoot);
  if (path.basename(vaultRoot) !== vaultName) {
    throw new Error(
      "Canonical production vault path and vault name do not identify the same vault."
    );
  }
  const fixture = "Canvas Drawing Proof.canvas";
  const fixturePath = path.join(vaultRoot, fixture);
  const artifactDir = path.resolve("artifacts", "production");
  const receiptPath = path.join(artifactDir, "receipt.json");
  const proofBackupPath = path.join(artifactDir, "proof-before.canvas");
  const screenshotPath = path.join(artifactDir, "proof.png");
  const svgPath = path.join(artifactDir, "drawing.svg");
  const pngPath = path.join(artifactDir, "drawing.png");
  const requiredPlugins = [
    "advanced-canvas",
    "canvas-drawing"
  ];
  const proofDrawingIds = PROOF_DRAWING_IDS;
  const proofNativeEdgeIds = PROOF_NATIVE_EDGE_IDS;

  await mkdir(artifactDir, { recursive: true });
  const obsidianDirectory = await stat(path.join(vaultRoot, ".obsidian"));
  assert.equal(
    obsidianDirectory.isDirectory(),
    true,
    "Production vault has no .obsidian directory."
  );
  const existingProof = await readOptional(fixturePath);
  let proofSource = baseCanvas();
  if (existingProof !== null) {
    const parsed = JSON.parse(existingProof.toString("utf8"));
    assert.equal(
      parsed.metadata?.["canvas-drawing-proof"]?.owner,
      "canvas-drawing",
      `Refusing to replace unowned production file: ${fixture}`
    );
    proofSource = parsed;
  }
  const {
    drawingIds: presentProofDrawingIds,
    nativeEdges: presentProofNativeEdges
  } = readProofFixtureState(proofSource);
  const firstRun = existingProof === null;
  const protectedBaseline = await readProtectedCanvasBaseline(
    protectedBaselinePath
  );
  const result = {
    ok: false,
    vault: vaultName,
    vaultRoot,
    fixture,
    firstRun,
    protectedBaseline: {
      path: protectedBaselinePath,
      capturedAt: protectedBaseline.capturedAt
    },
    releaseReceipt: releaseReceiptPath,
    runId: randomUUID(),
    startedAt: new Date().toISOString()
  };
  let failure;
  let debuggerAttachedByProof = false;
  let proofStarted = false;
  let proofRestoredExact = existingProof === null;
  const transientBoundaryLabel =
    `Canvas Drawing production proof [${result.runId}]`;

  function obsidian(...args) {
    return execFileSync("obsidian", [`vault=${vaultName}`, ...args], {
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
    const code = `(async()=>{try{return JSON.stringify({ok:true,value:await(async()=>{${body}})()})}catch(error){return JSON.stringify({ok:false,error:{name:error?.name??"Error",message:error?.message??String(error)}})}})()`;
    const envelope = parseEval(obsidian("eval", `code=${code}`));
    if (!envelope.ok) {
      throw new Error(
        `${envelope.error?.name ?? "Error"}: ${envelope.error?.message ?? "Obsidian evaluation failed"}`
      );
    }
    return envelope.value;
  }

  function readLiveProofState() {
    return evaluateJson(`
      const plugin = app.plugins.getPlugin("canvas-drawing");
      const session = [...(plugin?.sessions?.values?.() ?? [])]
        .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
      const leaf = app.workspace.getLeavesOfType("canvas")
        .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
      const canvas = leaf?.view?.canvas;
      if (!session || !canvas) {
        return { available: false };
      }
      const snapshot = session.host.readSnapshot();
      return {
        available: true,
        revision: snapshot.revision,
        drawing: structuredClone(snapshot.workspace.document.elements),
        nativeNodes: structuredClone(snapshot.workspace.nativeNodes),
        nativeEdges: structuredClone(snapshot.workspace.nativeEdges),
        history: {
          current: canvas.history.current,
          length: canvas.history.data.length
        }
      };
    `);
  }

  async function waitForLiveProof(historyBefore, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    let state = null;
    while (Date.now() < deadline) {
      state = readLiveProofState();
      const drawingIds = new Set(
        state?.drawing?.map((element) => element.id) ?? []
      );
      const edgeIds = new Set(
        state?.nativeEdges?.map((edge) => edge.id) ?? []
      );
      const boundary = state?.drawing?.find(
        (element) => element.id === "draw:proof:boundary"
      );
      if (
        state?.available === true &&
        proofDrawingIds.every((id) => drawingIds.has(id)) &&
        proofNativeEdgeIds.every((id) => edgeIds.has(id)) &&
        boundary?.label === transientBoundaryLabel &&
        state.history.current === historyBefore.current + 1
      ) {
        return state;
      }
      await delay(100);
    }
    throw new Error(
      `Externally written proof did not become one live history snapshot: ${JSON.stringify(state)}`
    );
  }

  function renderLiveProof(format) {
    return evaluateJson(`
      const plugin = app.plugins.getPlugin("canvas-drawing");
      const session = [...(plugin?.sessions?.values?.() ?? [])]
        .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
      if (!session) throw new Error("Production proof session is unavailable");
      const data = await session.exportSelection(
        ${JSON.stringify(PROOF_DRAWING_IDS)},
        ${JSON.stringify(format)}
      );
      return { data };
    `);
  }

  function delay(milliseconds) {
    return new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    });
  }

  async function waitForProofOnDisk(timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let data;
      try {
        data = JSON.parse(await readFile(fixturePath, "utf8"));
      } catch (error) {
        if (error instanceof SyntaxError) {
          // Advanced Canvas may briefly expose its truncate/write boundary.
          // Observe the next complete snapshot instead of treating a partial
          // filesystem read as the persisted document.
          await delay(100);
          continue;
        }
        throw error;
      }
      const state = readProofFixtureState(data);
      const elements = data.metadata?.["canvas-drawing"]?.elements ?? [];
      const present = new Set(state.drawingIds);
      const presentNativeEdges = new Set(
        state.nativeEdges.map((edge) => edge.id)
      );
      const boundaryMutationPersisted =
        elements.find(
          (element) => element.id === "draw:proof:boundary"
        )?.label === transientBoundaryLabel;
      if (
        proofDrawingIds.every((id) => present.has(id)) &&
        proofNativeEdgeIds.every((id) => presentNativeEdges.has(id)) &&
        boundaryMutationPersisted
      ) {
        return data;
      }
      await delay(100);
    }
    throw new Error("Production proof was not persisted before timeout.");
  }

  function detachProofLeaves() {
    return evaluateJson(`
      const leaves = app.workspace.getLeavesOfType("canvas")
        .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
      for (const leaf of leaves) leaf.detach();
      return { detached: leaves.length };
    `);
  }

  async function restoreExistingProofExact() {
    if (existingProof === null) {
      return;
    }
    detachProofLeaves();
    await delay(350);
    const temporary =
      `${fixturePath}.restore-${String(process.pid)}-${result.runId}.tmp`;
    await rm(temporary, { force: true });
    try {
      await writeFile(temporary, existingProof, { flag: "wx" });
      await rename(temporary, fixturePath);
    } finally {
      await rm(temporary, { force: true });
    }
    await delay(500);
    const restored = await readFile(fixturePath);
    assert.equal(
      Buffer.compare(restored, existingProof),
      0,
      "Owned production proof was not restored byte-for-byte."
    );
    proofRestoredExact = true;
  }

  try {
    const installedBuild = await verifyInstalledBuild({
      vaultRoot,
      releaseReceiptPath
    });
    obsidian("dev:debug", "on");
    debuggerAttachedByProof = true;
    const liveVault = await assertLiveVaultIdentity({
      expectedVaultRoot: vaultRoot,
      expectedVaultName: vaultName,
      identity: evaluateJson(`
        return {
          name: app.vault.getName(),
          basePath: app.vault.adapter?.basePath ?? null
        };
      `)
    });
    const quietWindow = await assertProtectedCanvasQuietWindow(
      protectedBaseline,
      {
        vaultRoot,
        excluded: [fixture],
        quietMs: 750
      }
    );
    const protectedBefore = quietWindow.canvases;
    if (existingProof !== null) {
      await writeFile(proofBackupPath, existingProof);
    }
    result.installedBuild = installedBuild;
    result.liveVault = liveVault;
    result.quietWindow = quietWindow;
    result.proofBackup =
      existingProof === null
        ? null
        : {
            path: proofBackupPath,
            bytes: existingProof.byteLength,
            sha256: sha256(existingProof)
          };
    proofStarted = true;
    const manifestRefresh = evaluateJson(`
      await app.plugins.loadManifests();
      return {
        version: app.plugins.manifests["canvas-drawing"]?.version ?? null
      };
    `);
    assert.equal(
      manifestRefresh.version,
      installedBuild.version,
      "The running production vault did not discover the installed release."
    );
    obsidian("plugin:enable", "id=canvas-drawing");
    obsidian("dev:errors", "clear");
    obsidian("dev:console", "clear");

    if (firstRun) {
      // Create through the live Vault so the file is indexed before `open`.
      // A direct filesystem write races Obsidian's watcher on the first run.
      const contents = `${JSON.stringify(baseCanvas(), null, "\t")}\n`;
      const encoded = Buffer.from(contents, "utf8").toString("base64");
      evaluateJson(`
        if (app.vault.getAbstractFileByPath(${JSON.stringify(fixture)}) !== null) {
          throw new Error("Production proof file appeared during creation");
        }
        const file = await app.vault.create(
          ${JSON.stringify(fixture)},
          atob(${JSON.stringify(encoded)})
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { active: true });
        return { path: file.path };
      `);
    } else {
      obsidian("open", `path=${fixture}`);
    }
    // This is a cold-start proof of the installed build. Notebook libraries
    // live in the process-stable sidecar and remain unloaded for this ordinary
    // Canvas, while the installed-file hashes prove which release is running.
    await delay(1_250);
    evaluateJson(`
      const leaves = app.workspace.getLeavesOfType("canvas")
        .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)});
      const leaf = leaves[0];
      if (!leaf) throw new Error("Production proof Canvas did not open");
      for (const duplicate of leaves.slice(1)) duplicate.detach();
      await app.workspace.revealLeaf(leaf);
      return { activeFile: app.workspace.getActiveFile()?.path ?? null };
    `);

    const compatibility = evaluateJson(`
      return {
        activeFile: app.workspace.getActiveFile()?.path ?? null,
        plugins: ${JSON.stringify(requiredPlugins)}.map((id) => {
          const plugin = app.plugins.getPlugin(id);
          return {
            id,
            loaded: plugin != null,
            version: plugin?.manifest?.version ?? null
          };
        }),
        canvasLeaves: app.workspace.getLeavesOfType("canvas")
          .filter((leaf) => leaf.view?.file?.path === ${JSON.stringify(fixture)})
          .length
      };
    `);
    assert.equal(compatibility.activeFile, fixture);
    assert.equal(compatibility.canvasLeaves, 1);
    assert.equal(
      compatibility.plugins.every((plugin) => plugin.loaded),
      true,
      JSON.stringify(compatibility.plugins)
    );
    assert.deepEqual(
      compatibility.plugins.map((plugin) => [plugin.id, plugin.version]),
      [
        ["advanced-canvas", "6.5.0"],
        ["canvas-drawing", installedBuild.version]
      ]
    );

    const before = readLiveProofState();
    assert.equal(before.available, true, "Production proof session is unavailable.");
    const nextCanvas = createProductionProofCanvas(proofSource, result.runId);
    const presentProofDrawingIdSet = new Set(presentProofDrawingIds);
    const presentProofNativeEdgeIdSet = new Set(
      presentProofNativeEdges.map((edge) => edge.id)
    );
    const missingProofDrawingIds = proofDrawingIds.filter(
      (id) => !presentProofDrawingIdSet.has(id)
    );
    const missingProofNativeEdgeIds = proofNativeEdgeIds.filter(
      (id) => !presentProofNativeEdgeIdSet.has(id)
    );

    await writeFile(
      fixturePath,
      `${JSON.stringify(nextCanvas, null, "\t")}\n`
    );
    const applied = await waitForLiveProof(before.history);
    assert.notEqual(
      applied.revision,
      before.revision,
      "One external file edit must perform a real drawing mutation."
    );
    assert.equal(
      applied.history.current,
      before.history.current + 1,
      "One external file edit must add exactly one native history snapshot."
    );
    const saved = await waitForProofOnDisk();
    assert.equal(
      saved.metadata?.["canvas-drawing-proof"]?.owner,
      "canvas-drawing"
    );
    const boundary = saved.metadata?.["canvas-drawing"]?.elements?.find(
      (element) => element.id === "draw:proof:boundary"
    );
    assert.equal(
      boundary?.label,
      transientBoundaryLabel,
      "Production proof boundary mutation was not persisted."
    );

    evaluateJson(`
      for (const leaf of app.workspace.getLeavesOfType("canvas")) {
        if (leaf.view?.file?.path === ${JSON.stringify(fixture)}) leaf.detach();
      }
      return { detached: true };
    `);
    await delay(350);
    obsidian("open", `path=${fixture}`);
    await delay(750);
    const reopened = readLiveProofState();
    assert.equal(reopened.available, true);
    assert.equal(reopened.drawing.length, proofDrawingIds.length);
    assert.equal(reopened.nativeNodes.length, 2);
    assert.equal(reopened.nativeEdges.length, 1);
    assert.equal(reopened.revision, applied.revision);
    assert.equal(
      reopened.drawing.find(
        (element) => element.id === "draw:proof:boundary"
      )?.label,
      transientBoundaryLabel
    );

    const svg = renderLiveProof("svg");
    const png = renderLiveProof("png");
    assert.match(svg.data, /^<svg\b/u);
    assert.match(png.data, /^data:image\/png;base64,/u);
    const renderSize = readSvgSize(svg.data);
    Object.assign(svg, renderSize);
    Object.assign(png, renderSize);
    await writeFile(svgPath, svg.data);
    await writeFile(
      pngPath,
      Buffer.from(png.data.slice(png.data.indexOf(",") + 1), "base64")
    );

    const uiReady = evaluateJson(`
      const leaf = app.workspace.getLeavesOfType("canvas")
        .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(fixture)});
      if (!leaf) throw new Error("Production proof Canvas disappeared before screenshot");
      await app.workspace.revealLeaf(leaf);
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const session = [...(plugin?.sessions?.values?.() ?? [])]
          .find((candidate) => candidate.filePath === ${JSON.stringify(fixture)});
        const toolbar = session?.host?.interactionElement()
          ?.querySelector(".canvas-drawing-toolbar");
        const rect = toolbar?.getBoundingClientRect();
        if (
          app.workspace.getActiveFile()?.path === ${JSON.stringify(fixture)} &&
          rect &&
          rect.width > 0 &&
          rect.height > 0
        ) {
          return {
            activeFile: ${JSON.stringify(fixture)},
            toolbar: { width: rect.width, height: rect.height }
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("Canvas Drawing toolbar did not become visible");
    `);
    // The Canvas scene is ready before Electron composites newly mounted
    // overlay controls; wait for that final paint so the visual receipt includes
    // the human toolbar rather than only the SVG planes.
    await delay(2_000);
    obsidian("dev:screenshot", `path=${screenshotPath}`);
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
    await restoreExistingProofExact();
    const protectedAfter = await assertProtectedCanvasBaseline(
      protectedBaseline,
      {
        vaultRoot,
        excluded: [fixture]
      }
    );
    assert.deepEqual(
      protectedAfter,
      protectedBefore,
      "Production proof modified an existing Canvas."
    );

    result.compatibility = compatibility;
    result.fileEdit = {
      beforeRevision: before.revision,
      revision: applied.revision,
      presentDrawingIds: presentProofDrawingIds,
      missingDrawingIds: missingProofDrawingIds,
      presentNativeEdgeIds: [...presentProofNativeEdgeIdSet],
      missingNativeEdgeIds: missingProofNativeEdgeIds,
      history: {
        before: before.history,
        after: applied.history
      }
    };
    result.roundTrip = {
      revision: reopened.revision,
      drawing: reopened.drawing.length,
      nativeNodes: reopened.nativeNodes.length,
      nativeEdges: reopened.nativeEdges.length
    };
    result.render = {
      svg: {
        path: svgPath,
        width: svg.width,
        height: svg.height,
        bytes: Buffer.byteLength(svg.data)
      },
      png: {
        path: pngPath,
        width: png.width,
        height: png.height,
        bytes: (await stat(pngPath)).size
      }
    };
    result.uiReady = uiReady;
    result.protectedCanvases = protectedAfter;
    result.developerOutput = { errors, consoleErrors, consoleWarnings };
    result.screenshot = screenshotPath;
    result.proofRestoredExact = proofRestoredExact;
    result.ok = true;
  } catch (error) {
    failure = recordProofFailure(result, failure, error);
  } finally {
    if (
      proofStarted &&
      ((existingProof !== null && !proofRestoredExact) ||
        (existingProof === null && failure !== undefined))
    ) {
      try {
        if (existingProof === null) {
          try {
            detachProofLeaves();
            await delay(250);
            obsidian("delete", `path=${fixture}`, "permanent");
          } catch {
            await rm(fixturePath, { force: true });
          }
        } else {
          await restoreExistingProofExact();
        }
        result.proofRestoredExact = proofRestoredExact;
      } catch (error) {
        result.proofRestoredExact = false;
        result.proofCleanupError = serializeError(error);
        failure = recordProofFailure(result, failure, error);
      }
    }
    if (debuggerAttachedByProof) {
      try {
        obsidian("dev:debug", "off");
        result.debuggerDetached = true;
      } catch (error) {
        result.debuggerDetached = false;
        result.debuggerCleanupError = serializeError(error);
        failure = recordProofFailure(result, failure, error);
      }
    }
    try {
      const protectedFinal = await assertProtectedCanvasBaseline(
        protectedBaseline,
        {
          vaultRoot,
          excluded: [fixture]
        }
      );
      result.protectedCanvases = protectedFinal;
      result.protectedCanvasesUnchanged = true;
    } catch (error) {
      result.protectedCanvasesUnchanged = false;
      result.protectedCanvasFailure = serializeError(error);
      failure = recordProofFailure(result, failure, error);
    }
    result.finishedAt = new Date().toISOString();
    await writeFile(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
  }

  if (failure !== undefined) {
    throw failure;
  }

  console.log(`Production compatibility proof verified: ${fixture}`);
  console.log(`Receipt: ${receiptPath}`);
  console.log(`Screenshot: ${screenshotPath}`);
  return result;
}

function createProductionProofCanvas(source, runId) {
  if (
    source === null ||
    typeof source !== "object" ||
    Array.isArray(source) ||
    typeof runId !== "string" ||
    runId.length === 0
  ) {
    throw new Error("Production proof file input is invalid.");
  }
  const state = readProofFixtureState(source);
  const present = validatePresentProofDrawingIds(state.drawingIds);
  const presentNativeEdgeIds = validatePresentProofNativeState(
    state.nativeNodeIds,
    state.nativeEdges
  );
  const next = structuredClone(source);
  const existingDrawing = next.metadata?.["canvas-drawing"];
  const drawing = existingDrawing === undefined
    ? { schema: 1, elements: [] }
    : existingDrawing;
  for (const operation of proofOperations()) {
    if (!present.has(operation.element.id)) {
      drawing.elements.push(structuredClone(operation.element));
    }
  }
  const boundary = drawing.elements.find(
    (element) => element.id === "draw:proof:boundary"
  );
  if (boundary === undefined) {
    throw new Error("Production proof has no boundary element.");
  }
  boundary.label = `Canvas Drawing production proof [${runId}]`;
  next.metadata = {
    ...(next.metadata ?? {}),
    "canvas-drawing": drawing
  };
  if (!presentNativeEdgeIds.has(PROOF_NATIVE_EDGE.id)) {
    next.edges.push(structuredClone(PROOF_NATIVE_EDGE));
  }
  return next;
}

export async function assertLiveVaultIdentity({
  expectedVaultRoot,
  expectedVaultName,
  identity
}) {
  if (
    typeof expectedVaultRoot !== "string" ||
    !path.isAbsolute(expectedVaultRoot) ||
    typeof expectedVaultName !== "string" ||
    expectedVaultName.length === 0 ||
    identity === null ||
    typeof identity !== "object" ||
    identity.name !== expectedVaultName ||
    typeof identity.basePath !== "string" ||
    !path.isAbsolute(identity.basePath)
  ) {
    throw new Error(
      "Obsidian CLI selected a vault that does not match the requested production vault."
    );
  }
  const expected = await realpath(expectedVaultRoot);
  const live = await realpath(identity.basePath);
  if (live !== expected) {
    throw new Error(
      `Obsidian CLI vault path "${live}" does not match "${expected}".`
    );
  }
  return {
    name: identity.name,
    basePath: live
  };
}

export async function verifyInstalledBuild({
  vaultRoot,
  releaseReceiptPath
}) {
  if (
    typeof vaultRoot !== "string" ||
    !path.isAbsolute(vaultRoot) ||
    typeof releaseReceiptPath !== "string" ||
    !path.isAbsolute(releaseReceiptPath)
  ) {
    throw new Error(
      "Installed build verification requires absolute vault and release receipt paths."
    );
  }

  const canonicalVaultRoot = await realpath(vaultRoot);
  const canonicalReceiptPath = await realpath(releaseReceiptPath);
  const releaseDirectory = path.dirname(canonicalReceiptPath);
  const projectRoot = path.dirname(releaseDirectory);
  if (
    path.basename(canonicalReceiptPath) !== "receipt.json" ||
    path.basename(releaseDirectory) !== "release"
  ) {
    throw new Error("Production release receipt is not at release/receipt.json.");
  }

  const receipt = JSON.parse(await readFile(canonicalReceiptPath, "utf8"));
  assertReleaseReceipt(receipt);
  const archive = path.resolve(projectRoot, receipt.archive);
  if (
    path.dirname(archive) !== releaseDirectory ||
    path.basename(archive) !==
      `canvas-drawing-${receipt.version}.zip`
  ) {
    throw new Error(
      "Production release receipt points outside the canonical release path."
    );
  }
  const archiveBytes = await readFile(archive);
  if (
    archiveBytes.byteLength !== receipt.bytes ||
    sha256(archiveBytes) !== receipt.sha256
  ) {
    throw new Error("Production release archive does not match its receipt.");
  }
  assertExactEntries(listArchiveEntries(archive), RELEASE_FILES);

  const installedDirectory = path.join(
    canonicalVaultRoot,
    ".obsidian",
    "plugins",
    "canvas-drawing"
  );
  const installedDirectoryStat = await lstat(installedDirectory);
  if (
    !installedDirectoryStat.isDirectory() ||
    installedDirectoryStat.isSymbolicLink() ||
    (await realpath(installedDirectory)) !== installedDirectory
  ) {
    throw new Error(
      "Production Canvas Drawing installation is not a real plugin directory."
    );
  }

  const installedFiles = {};
  for (const file of RELEASE_FILES) {
    const archivedBytes = execFileSync(
      "/usr/bin/unzip",
      ["-p", archive, file],
      {
        encoding: null,
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024
      }
    );
    const archivedDigest = sha256(archivedBytes);
    if (archivedDigest !== receipt.fileSha256[file]) {
      throw new Error(
        `Packaged release entry "${file}" does not match its receipt.`
      );
    }
    const target = path.join(installedDirectory, file);
    const targetStat = await lstat(target);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
      throw new Error(`Installed release entry "${file}" is not a regular file.`);
    }
    const digest = sha256(await readFile(target));
    if (digest !== archivedDigest) {
      throw new Error(
        `Installed release entry "${file}" does not match the packaged build.`
      );
    }
    installedFiles[file] = digest;
  }
  const installedManifest = JSON.parse(
    await readFile(path.join(installedDirectory, "manifest.json"), "utf8")
  );
  if (
    installedManifest.id !== "canvas-drawing" ||
    installedManifest.version !== receipt.version
  ) {
    throw new Error(
      "Installed Canvas Drawing manifest does not match the packaged build."
    );
  }

  return {
    receipt: canonicalReceiptPath,
    archive,
    archiveSha256: receipt.sha256,
    version: receipt.version,
    installedDirectory,
    files: installedFiles
  };
}

function assertReleaseReceipt(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.format !== 1 ||
    value.plugin !== "canvas-drawing" ||
    typeof value.version !== "string" ||
    value.version.length === 0 ||
    typeof value.archive !== "string" ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.sha256) ||
    !Array.isArray(value.files) ||
    value.fileSha256 === null ||
    typeof value.fileSha256 !== "object" ||
    Array.isArray(value.fileSha256)
  ) {
    throw new Error("Production release receipt is invalid.");
  }
  assertExactEntries(value.files, RELEASE_FILES);
  assertExactEntries(Object.keys(value.fileSha256), RELEASE_FILES);
  if (
    Object.values(value.fileSha256).some(
      (digest) =>
        typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(digest)
    )
  ) {
    throw new Error("Production release receipt file hashes are invalid.");
  }
}

function recordProofFailure(result, previous, error) {
  result.ok = false;
  if (previous === undefined) {
    result.failure = serializeError(error, true);
    return error;
  }
  return previous;
}

function serializeError(error, includeStack = false) {
  return {
    name: error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    ...(includeStack && error instanceof Error
      ? { stack: error.stack }
      : {})
  };
}

function baseCanvas() {
  return {
    nodes: [
      {
        id: "cd00000000000001",
        type: "text",
        text: "# Hypothesis\n\nNative research note",
        x: 0,
        y: 0,
        width: 300,
        height: 180
      },
      {
        id: "cd00000000000002",
        type: "text",
        text: "# Evidence\n\nNative evidence card",
        x: 700,
        y: 0,
        width: 300,
        height: 180
      }
    ],
    edges: [{ ...PROOF_NATIVE_EDGE }],
    metadata: {
      version: "1.0-1.0",
      frontmatter: {},
      "canvas-drawing-proof": {
        owner: "canvas-drawing",
        schema: 1
      }
    }
  };
}

function proofOperations() {
  const diagramStyle = style({
    stroke: "#315efb",
    strokeWidth: 2.5,
    fill: "#eef2ff"
  });
  const annotationStyle = style({
    stroke: "#0f766e",
    strokeWidth: 2,
    fill: null
  });
  return [
    {
      type: "create_shape",
      element: {
        id: "draw:proof:boundary",
        type: "shape",
        shape: "rectangle",
        plane: "background",
        zIndex: 0,
        label: "Canvas Drawing production proof",
        style: style({
          stroke: "#94a3b8",
          strokeWidth: 2,
          fill: "#f8fafc",
          opacity: 0.7,
          dash: [8, 6]
        }),
        geometry: {
          kind: "shape",
          bounds: { x: -80, y: -80, width: 1_160, height: 570 },
          rotation: 0,
          cornerRadius: 0
        }
      }
    },
    {
      type: "create_shape",
      element: {
        id: "draw:proof:mechanism",
        type: "shape",
        shape: "diamond",
        plane: "foreground",
        zIndex: 1,
        label: "Mechanism",
        style: diagramStyle,
        geometry: {
          kind: "shape",
          bounds: { x: 410, y: 25, width: 180, height: 130 },
          rotation: 0,
          waist: 0.5,
          cornerRadius: 0
        }
      }
    },
    {
      type: "create_shape",
      element: {
        id: "draw:proof:axes",
        type: "shape",
        shape: "axis",
        plane: "background",
        zIndex: 1,
        label: "observation space",
        style: annotationStyle,
        geometry: {
          kind: "shape",
          bounds: { x: 20, y: 275, width: 960, height: 150 },
          rotation: 0,
          tickStep: 40
        }
      }
    },
    {
      type: "create_stroke",
      element: {
        id: "draw:proof:pen",
        type: "stroke",
        brush: "pen",
        plane: "foreground",
        zIndex: 3,
        style: style({
          stroke: "#334155",
          strokeWidth: 4,
          fill: null
        }),
        geometry: {
          kind: "stroke",
          points: [
            { x: 80, y: 330, pressure: 0.25 },
            { x: 155, y: 305, pressure: 0.55 },
            { x: 225, y: 345, pressure: 0.82 },
            { x: 300, y: 315, pressure: 0.45 }
          ]
        }
      }
    },
    {
      type: "create_stroke",
      element: {
        id: "draw:proof:marker",
        type: "stroke",
        brush: "marker",
        plane: "foreground",
        zIndex: 4,
        style: style({
          stroke: "#f59e0b",
          strokeWidth: 18,
          fill: null,
          opacity: 0.38
        }),
        geometry: {
          kind: "stroke",
          points: [
            { x: 700, y: 335, pressure: 0.45 },
            { x: 790, y: 329, pressure: 0.62 },
            { x: 890, y: 338, pressure: 0.5 }
          ]
        }
      }
    },
    {
      type: "create_connector",
      element: {
        id: "draw:proof:connector",
        type: "connector",
        routing: "orthogonal",
        plane: "foreground",
        zIndex: 5,
        label: "visual mechanism",
        style: style({
          stroke: "#315efb",
          strokeWidth: 3,
          fill: null,
          markerEnd: "arrow"
        }),
        geometry: {
          kind: "connector",
          start: {
            point: { x: 300, y: 90 },
            binding: {
              target: { kind: "native", id: "cd00000000000001" },
              anchor: "right"
            }
          },
          end: {
            point: { x: 410, y: 90 },
            binding: {
              target: { kind: "drawing", id: "draw:proof:mechanism" },
              anchor: "left"
            }
          },
          waypoints: []
        }
      }
    },
    {
      type: "create_dimension",
      element: {
        id: "draw:proof:dimension",
        type: "dimension",
        plane: "foreground",
        zIndex: 6,
        style: style({
          stroke: "#0f766e",
          strokeWidth: 2,
          fill: null,
          markerStart: "arrow",
          markerEnd: "arrow"
        }),
        geometry: {
          kind: "dimension",
          start: {
            point: { x: 300, y: 90 },
            binding: {
              target: { kind: "native", id: "cd00000000000001" },
              anchor: "right"
            }
          },
          end: {
            point: { x: 700, y: 90 },
            binding: {
              target: { kind: "native", id: "cd00000000000002" },
              anchor: "left"
            }
          },
          offset: 145
        },
        unit: "m",
        scale: 0.01,
        precision: 2
      }
    },
    {
      type: "create_angle",
      element: {
        id: "draw:proof:angle",
        type: "angle",
        plane: "foreground",
        zIndex: 7,
        style: annotationStyle,
        geometry: {
          kind: "angle",
          vertex: { point: { x: 500, y: 350 } },
          start: { point: { x: 580, y: 350 } },
          end: { point: { x: 540, y: 285 } },
          radius: 52
        },
        unit: "degrees",
        precision: 1
      }
    }
  ];
}

function style(overrides = {}) {
  return {
    stroke: "#1f2937",
    strokeWidth: 2,
    fill: null,
    opacity: 1,
    dash: [],
    lineCap: "round",
    lineJoin: "round",
    markerStart: "none",
    markerEnd: "none",
    fontSize: 16,
    ...overrides
  };
}

function readSvgSize(svg) {
  const match = /<svg\b[^>]*\bviewBox="([^"]+)"/u.exec(svg);
  const values = match?.[1]?.trim().split(/\s+/u).map(Number);
  if (
    values === undefined ||
    values.length !== 4 ||
    values.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("Production SVG has no finite viewBox.");
  }
  return {
    width: Math.max(1, Math.ceil(values[2])),
    height: Math.max(1, Math.ceil(values[3]))
  };
}

function readProofFixtureState(canvas) {
  const drawing = canvas?.metadata?.["canvas-drawing"];
  const elements =
    drawing === undefined
      ? []
      : drawing !== null &&
          typeof drawing === "object" &&
          !Array.isArray(drawing) &&
          drawing.schema === 1 &&
          Array.isArray(drawing.elements)
        ? drawing.elements
        : null;
  if (elements === null) {
    throw new Error("Existing production proof drawing document is invalid.");
  }
  const drawingIds = elements.map((element) => {
    if (
      element === null ||
      typeof element !== "object" ||
      Array.isArray(element) ||
      typeof element.id !== "string"
    ) {
      throw new Error(
        "Existing production proof contains an invalid drawing element."
      );
    }
    return element.id;
  });
  if (
    !Array.isArray(canvas?.nodes) ||
    !Array.isArray(canvas?.edges)
  ) {
    throw new Error("Existing production proof native Canvas is invalid.");
  }
  const nativeNodeIds = canvas.nodes.map((node) => {
    if (
      node === null ||
      typeof node !== "object" ||
      Array.isArray(node) ||
      typeof node.id !== "string"
    ) {
      throw new Error(
        "Existing production proof contains an invalid native node."
      );
    }
    return node.id;
  });
  const nativeEdges = canvas.edges.map((edge) => {
    if (
      edge === null ||
      typeof edge !== "object" ||
      Array.isArray(edge)
    ) {
      throw new Error(
        "Existing production proof contains an invalid native edge."
      );
    }
    return edge;
  });
  validatePresentProofDrawingIds(drawingIds);
  validatePresentProofNativeState(nativeNodeIds, nativeEdges);
  return { drawingIds, nativeNodeIds, nativeEdges };
}

function validatePresentProofDrawingIds(ids) {
  const present = new Set();
  for (const id of ids) {
    if (
      typeof id !== "string" ||
      !PROOF_DRAWING_IDS.includes(id) ||
      present.has(id)
    ) {
      throw new Error(
        "Existing production proof drawing IDs are not a unique subset of the current proof."
      );
    }
    present.add(id);
  }
  return present;
}

function validatePresentProofNativeState(nodeIds, edges) {
  const nodes = new Set();
  for (const id of nodeIds) {
    if (
      typeof id !== "string" ||
      !PROOF_NATIVE_NODE_IDS.includes(id) ||
      nodes.has(id)
    ) {
      throw new Error(
        "Existing production proof native node IDs must be the unique current proof pair."
      );
    }
    nodes.add(id);
  }
  if (
    nodes.size !== PROOF_NATIVE_NODE_IDS.length ||
    !PROOF_NATIVE_NODE_IDS.every((id) => nodes.has(id))
  ) {
    throw new Error(
      "Existing production proof native node IDs must be the unique current proof pair."
    );
  }

  const edgeIds = new Set();
  for (const edge of edges) {
    if (
      edge === null ||
      typeof edge !== "object" ||
      Array.isArray(edge) ||
      typeof edge.id !== "string" ||
      !PROOF_NATIVE_EDGE_IDS.includes(edge.id) ||
      edgeIds.has(edge.id)
    ) {
      throw new Error(
        "Existing production proof native edge IDs are not a unique subset of the current proof."
      );
    }
    if (
      edge.fromNode !== PROOF_NATIVE_EDGE.fromNode ||
      edge.fromSide !== PROOF_NATIVE_EDGE.fromSide ||
      edge.toNode !== PROOF_NATIVE_EDGE.toNode ||
      edge.toSide !== PROOF_NATIVE_EDGE.toSide ||
      edge.toEnd !== undefined ||
      edge.label !== PROOF_NATIVE_EDGE.label
    ) {
      throw new Error(
        `Existing production proof native edge "${edge.id}" is not canonical.`
      );
    }
    edgeIds.add(edge.id);
  }
  return edgeIds;
}

async function readOptional(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function parseOptions(arguments_) {
  const parsed = new Map();
  for (const argument of arguments_) {
    // pnpm 10 forwards the conventional script separator to Node.
    if (argument === "--") {
      continue;
    }
    if (argument === "--confirm") {
      parsed.set("confirm", true);
      continue;
    }
    const match = /^--([^=]+)=(.*)$/u.exec(argument);
    if (match === null) {
      throw new Error(`Unknown option: ${argument}`);
    }
    parsed.set(match[1], match[2]);
  }
  return parsed;
}

function isMainModule() {
  const entry = process.argv[1];
  return (
    typeof entry === "string" &&
    pathToFileURL(path.resolve(entry)).href === import.meta.url
  );
}

if (isMainModule()) {
  await runProductionProof();
}
