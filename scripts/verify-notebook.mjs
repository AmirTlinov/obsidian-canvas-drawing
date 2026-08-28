import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment
} from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  assertObsidianRunning,
  beginQuietObsidianWindow
} from "./live-window.mjs";

const vault =
  process.env.CANVAS_DRAWING_DEV_VAULT_NAME ?? "Canvas Drawing Lab";
const vaultRoot =
  process.env.CANVAS_DRAWING_DEV_VAULT ??
  path.join(os.homedir(), "Documents", "Obsidian Vault", "Canvas Drawing Lab");
const runId = `${String(process.pid)}-${String(Date.now())}`;
const fixtureRoot = `Canvas Drawing Notebook Proof ${runId}`;
const notebook = `${fixtureRoot}/Shared Research.ipynb`;
const canvas = `Notebook Vertical Proof ${runId}.canvas`;
const notebookPath = path.join(vaultRoot, notebook);
const canvasPath = path.join(vaultRoot, canvas);
const fixtureRootPath = path.join(vaultRoot, fixtureRoot);
const expectedKernelSpecName =
  `canvas-research-${sha256(Buffer.from(path.resolve(fixtureRootPath))).slice(0, 12)}`;
const dataSourceFixtures = Object.freeze([
  {
    path: `${fixtureRoot}/data/observations.csv`,
    kind: "csv",
    bytes: Buffer.from("sample,value\nalpha,42\nbeta,17\n")
  },
  {
    path: `${fixtureRoot}/data/settings.json`,
    kind: "json",
    bytes: Buffer.from(
      `${JSON.stringify(
        {
          study: "canvas-notebook-proof",
          threshold: 0.95,
          enabled: true
        },
        null,
        2
      )}\n`
    )
  },
  {
    path: `${fixtureRoot}/data/workbook.xlsx`,
    kind: "xlsx",
    bytes: Buffer.from(
      "UEsDBBQAAAAIALCM/lxuYbgN/gAAAC0CAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RzU7DMBCEX8XytYqdckAIJe2BnyNwKA+w2JvEiv/kdUv69jhp4YAKXDit7JnZb2Q328lZdsBEJviWr0XNGXoVtPF9y193j9UNZ5TBa7DBY8uPSHy7aXbHiMRK1lPLh5zjrZSkBnRAIkT0RelCcpDLMfUyghqhR3lV19dSBZ/R5yrPO/imuccO9jazh6lcn3oktMTZ3ck4s1oOMVqjIBddHrz+RqnOBFGSi4cGE2lVDFxeJMzKz4Bz7rk8TDIa2Quk/ASuuORk5XtI41sIo/h9yYWWoeuMQh3U3pWIoJgQNA2I2VmxTOHA+NXf/MVMchnrfy7ytf+zh1y+e/MBUEsDBBQAAAAIALCM/lyY2uuLrgAAACcBAAALAAAAX3JlbHMvLnJlbHONz8EOgjAMBuBXWXqXgQdjDIOLMeFq8AHmVgYB1mWbCm/vjmI8eGz69/vTsl7miT3Rh4GsgCLLgaFVpAdrBNzay+4ILERptZzIooAVA9RVecVJxnQS+sEFlgwbBPQxuhPnQfU4y5CRQ5s2HflZxjR6w51UozTI93l+4P7TgK3JGi3AN7oA1q4O/7Gp6waFZ1KPGW38UfGVSLL0BqOAZeIv8uOdaMwSCrwq+ebB6g1QSwMEFAAAAAgAsIz+XFpVuxq8AAAAIQEAAA8AAAB4bC93b3JrYm9vay54bWyNT81OhEAMfpVJ7zKsB2MIsJfNJpy86AMMTIEJTEvaEfXtHUXuntrm6/dXXz/janYUDUwNXIoSDNLAPtDUwNvr/eEZjCZH3q1M2MAXKlzb+oNl6ZkXk+mkDcwpbZW1OswYnRa8IWVkZIku5VMmq5ug8zojprjax7J8stEFgkOhkv9o8DiGAW88vEekdIgIri7l8DqHTaGtfx30bxpyMYd+6RVlP95ynR+k87ktGKlCXqTzF7BtbU+yPfu131BLAwQUAAAACACwjP5cWv2Ca7EAAAAoAQAAGgAAAHhsL19yZWxzL3dvcmtib29rLnhtbC5yZWxzjc/JCsJADAbgVxlyt2k9iEinXkToVeoDDNN0oZ2Fybj07R08iAUPnkLyky+kPD7NLO4UeHRWQpHlIMhq1462l3Btzps9CI7Ktmp2liQsxHCsygvNKqYVHkbPIhmWJQwx+gMi64GM4sx5sinpXDAqpjb06JWeVE+4zfMdhm8D1qaoWwmhbgsQzeLpH9t13ajp5PTNkI0/TuDDhYkHophQFXqKEj4jxncpsqQCViWuPqxeUEsDBBQAAAAIALCM/lyusXnU0AAAAHQBAAAYAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sdZBhTsMwDIWvEuU/c1dNCKEkE2jiAsABrNas0RInSkwHtyedUDUh9s9+1veebbP/ikHNVKpPbPV202lFPKTR89Hq97eXuwetqiCPGBKT1d9U9d6ZcyqnOhGJajxXqyeR/AhQh4ki1k3KxG3ykUpEaW05Qs2FcLxAMUDfdfcQ0bN25qIdUNCZks6qtD2aOizF01Yrsdpz8EyvUpruqzPiKsYcyIA4A4sCwy/xfIuYMXz+AaDFrZn9mtnfcMCQJ/wvckFnt+sNzNfGcHUYrB9zP1BLAQIUAxQAAAAIALCM/lxuYbgN/gAAAC0CAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAsIz+XJja64uuAAAAJwEAAAsAAAAAAAAAAAAAAIABLwEAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgAsIz+XFpVuxq8AAAAIQEAAA8AAAAAAAAAAAAAAIABBgIAAHhsL3dvcmtib29rLnhtbFBLAQIUAxQAAAAIALCM/lxa/YJrsQAAACgBAAAaAAAAAAAAAAAAAACAAe8CAAB4bC9fcmVscy93b3JrYm9vay54bWwucmVsc1BLAQIUAxQAAAAIALCM/lyusXnU0AAAAHQBAAAYAAAAAAAAAAAAAACAAdgDAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWxQSwUGAAAAAAUABQBFAQAA3gQAAAAA",
      "base64"
    )
  }
]);
const dataSourcePaths = dataSourceFixtures.map((fixture) => fixture.path);
const dataSourceAbsolutePaths = dataSourceFixtures.map((fixture) =>
  path.join(vaultRoot, fixture.path)
);
const expectedDataSourceDescriptors = dataSourceFixtures
  .map((fixture) => ({
    path: fixture.path,
    kind: fixture.kind,
    bytes: fixture.bytes.byteLength,
    sha256: sha256(fixture.bytes)
  }))
  .sort((left, right) => left.path.localeCompare(right.path));
const artifactDir = path.resolve("artifacts", "notebook");
const screenshotPath = path.join(artifactDir, "notebook.png");
const receiptPath = path.join(artifactDir, "receipt.json");
const agentNotebookName = `canvas-drawing-proof-${runId}`;
const nodeId = "notebook-proof-node";
const sharedCellId = "shared-computation";
const richOutputCellId = "rich-output";
const widgetCellId = "live-widget";
const plotlyCellId = "plotly-figure";
const untrustedWidgetCellId = "persisted-untrusted-widget";
const widgetMime = "application/vnd.jupyter.widget-view+json";
const plotlyMime = "application/vnd.plotly.v1+json";
const richMimeTypes = [
  "text/markdown",
  "image/svg+xml",
  "text/html",
  "text/latex",
  "application/json"
];
const mcpExecutable =
  process.env.JUPYTER_MCP_EXECUTABLE ??
  path.join(
    os.homedir(),
    ".local",
    "share",
    "jupyter-mcp",
    "venv",
    "bin",
    "jupyter-mcp-server"
  );
const initialSource = [
  "canvas_value = 21",
  'print(f"obsidian:{canvas_value * 2}")'
].join("\n");
const agentSource = [
  "agent_value = canvas_value * 2",
  'print(f"agent:{agent_value}")'
].join("\n");
const richOutputSource = [
  "from IPython.display import display, Markdown, SVG, HTML, Latex, JSON",
  'display(Markdown("**markdown-proof**"))',
  'display(SVG("""<svg viewBox="0 0 180 32"><rect width="180" height="32" fill="#5b6cff"/><text x="8" y="21" fill="white">svg-proof</text></svg>"""))',
  'display(HTML("<div data-canvas-rich-proof=\\"html\\">html-proof</div>"))',
  'display(Latex(r"\\int_0^1 x^2 \\, dx = \\frac{1}{3}"))',
  'display(JSON({"proof": "json-proof", "value": 42}))'
].join("\n");
const widgetSource = [
  "import ipywidgets as widgets",
  "from IPython.display import display",
  'widget_proof = widgets.IntSlider(value=7, min=0, max=10, description="widget-proof")',
  "display(widget_proof)"
].join("\n");
const plotlySource = [
  "from IPython.display import display",
  "plotly_proof = {",
  '    "data": [{"type": "scatter", "mode": "lines+markers", "x": [1, 2, 3], "y": [2, 5, 3], "name": "observed"}],',
  '    "layout": {"title": {"text": "Canvas Plotly proof"}, "xaxis": {"title": {"text": "sample"}}, "yaxis": {"title": {"text": "value"}}},',
  '    "config": {"staticPlot": False}',
  "}",
  `display({${JSON.stringify(plotlyMime)}: plotly_proof, "text/plain": "plotly-proof"}, raw=True)`
].join("\n");
const initialNotebook = `${JSON.stringify(
  {
    cells: [
      {
        cell_type: "markdown",
        id: "research-question",
        metadata: {},
        source: [
          "# Shared research notebook\n",
          "\n",
          "This fixture proves that Obsidian and an external agent edit one Jupyter document and use one kernel."
        ]
      },
      {
        cell_type: "code",
        execution_count: null,
        id: sharedCellId,
        metadata: {},
        outputs: [],
        source: initialSource
      },
      {
        cell_type: "code",
        execution_count: null,
        id: richOutputCellId,
        metadata: {},
        outputs: [],
        source: richOutputSource
      },
      {
        cell_type: "code",
        execution_count: null,
        id: widgetCellId,
        metadata: {},
        outputs: [],
        source: widgetSource
      },
      {
        cell_type: "code",
        execution_count: null,
        id: plotlyCellId,
        metadata: {},
        outputs: [],
        source: plotlySource
      },
      {
        cell_type: "code",
        execution_count: null,
        id: untrustedWidgetCellId,
        metadata: { trusted: true },
        outputs: [
          {
            output_type: "display_data",
            metadata: {},
            data: {
              [widgetMime]: {
                version_major: 2,
                version_minor: 0,
                model_id: "persisted-untrusted-model"
              },
              "text/plain": "persisted-widget-fallback"
            }
          }
        ],
        source: "None"
      }
    ],
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5
  },
  null,
  2
)}\n`;
const initialCanvas = `${JSON.stringify(
  {
    nodes: [
      {
        id: nodeId,
        type: "file",
        file: notebook,
        x: 0,
        y: 0,
        width: 960,
        height: 1180
      }
    ],
    edges: [],
    metadata: {
      version: "1.0-1.0",
      frontmatter: {}
    }
  },
  null,
  "\t"
)}\n`;

assert.equal(
  vault,
  "Canvas Drawing Lab",
  "Notebook proof is restricted to the Canvas Drawing Lab vault."
);
assert.equal(
  path.basename(vaultRoot),
  "Canvas Drawing Lab",
  "Refusing to mutate a vault outside Canvas Drawing Lab."
);

const result = {
  ok: false,
  vault,
  canvas,
  notebook,
  startedAt: new Date().toISOString(),
  gates: {}
};
let transport = null;
let client = null;
let mcpPid = null;
let ownedJupyterPid = null;
let jupyterToken = null;
let runtimeIdentity = null;
let kernelProcessPids = [];
let kernelSpecName = expectedKernelSpecName;
let kernelSpecPreexisting = false;
let cleanupObsidianState = null;
let postCleanupObsidianState = null;
let attachedDebugger = false;
let quietWindow;

assert.equal(
  await pathExists(fixtureRootPath),
  false,
  "The unique notebook fixture root already exists."
);
assert.equal(
  await pathExists(canvasPath),
  false,
  "The unique Canvas fixture already exists."
);
kernelSpecPreexisting = listKernelSpecs().has(expectedKernelSpecName);
await mkdir(path.dirname(notebookPath), { recursive: true });
await mkdir(path.join(fixtureRootPath, "data"), { recursive: true });
await mkdir(artifactDir, { recursive: true });
prepareFixtureEnvironment();
const userEnvironmentBaseline = {
  pyproject: await readFile(path.join(fixtureRootPath, "pyproject.toml")),
  lock: await readFile(path.join(fixtureRootPath, "uv.lock"))
};
await writeFile(notebookPath, initialNotebook);
await writeFile(canvasPath, initialCanvas);
await Promise.all(
  dataSourceFixtures.map((fixture) =>
    writeFile(path.join(vaultRoot, fixture.path), fixture.bytes)
  )
);

function obsidian(...args) {
  return obsidianWithTimeout(30_000, ...args);
}

function obsidianWithTimeout(timeout, ...args) {
  try {
    return execFileSync("obsidian", [`vault=${vault}`, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout,
      killSignal: "SIGKILL"
    }).trim();
  } catch (error) {
    const stdout = outputString(error?.stdout);
    if (
      error?.code === "ETIMEDOUT" &&
      error?.signal === "SIGKILL" &&
      stdout.length > 0
    ) {
      return stdout;
    }
    throw error;
  }
}

function evaluateJson(body, timeout = 180_000) {
  const expression = `(async()=>JSON.stringify(await(async()=>{${body}})()))()`;
  const response = JSON.parse(obsidianWithTimeout(
    timeout,
    "dev:cdp",
    "method=Runtime.evaluate",
    `params=${JSON.stringify({
      expression,
      awaitPromise: true,
      returnByValue: true
    })}`
  ));
  if (response.exceptionDetails !== undefined) {
    const message =
      response.exceptionDetails.exception?.description ??
      response.exceptionDetails.text ??
      JSON.stringify(response.exceptionDetails);
    throw new Error(`Obsidian CDP evaluation failed: ${message}`);
  }
  if (typeof response.result?.value !== "string") {
    throw new Error(
      `Obsidian CDP returned no JSON value: ${JSON.stringify(response)}`
    );
  }
  return JSON.parse(response.result.value);
}

function notebookStateExpression(body) {
  return `
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const feature = plugin?.notebooks?.peek?.();
    const states = [...(feature?.surfaces ?? [])]
      .filter((candidate) => candidate.path === ${JSON.stringify(notebook)});
    const state = states[0];
    if (!plugin || !feature || !state) {
      throw new Error("The notebook surface is not mounted");
    }
    await state.sessionLease.session.ready;
    ${body}
  `;
}

function notebookResearchState() {
  return evaluateJson(
    notebookStateExpression(`
      await state.researchLease.coordinator.whenIdle();
      const metadata =
        state.sessionLease.session.metadata().canvas_drawing ?? null;
      return {
        dataSources: structuredClone(metadata?.dataSources ?? []),
        cleanRun: structuredClone(metadata?.cleanRun ?? null),
        surfaces: states.map((candidate) => {
          const research = candidate.surface.element.querySelector(
            ".canvas-notebook__research"
          );
          return {
            status: research?.dataset?.status ?? null,
            label: research?.textContent?.trim() ?? null
          };
        })
      };
    `)
  );
}

function modifyVaultText(filePath, contents) {
  return evaluateJson(`
    const file = app.vault.getAbstractFileByPath(
      ${JSON.stringify(filePath)}
    );
    if (!file || typeof file.extension !== "string") {
      throw new Error("Vault fixture file is unavailable");
    }
    await app.vault.modify(file, ${JSON.stringify(contents)});
    return {
      path: file.path,
      bytes: new TextEncoder().encode(${JSON.stringify(contents)}).byteLength
    };
  `);
}

async function waitFor(
  probe,
  predicate,
  description,
  timeoutMs = 20_000
) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await probe();
    if (predicate(lastValue)) {
      return lastValue;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 125);
    });
  }
  throw new Error(
    `${description} did not become observable: ${JSON.stringify(lastValue)}`
  );
}

function toolText(response) {
  assert.equal(
    response.isError,
    false,
    `Jupyter MCP tool failed: ${JSON.stringify(response.content)}`
  );
  return response.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

async function callTool(name, args) {
  assert.ok(client, "Jupyter MCP client is not connected.");
  result.currentStage = `jupyter-mcp:${name}`;
  return client.callTool(
    { name, arguments: args },
    undefined,
    {
      timeout: 180_000,
      resetTimeoutOnProgress: true,
      maxTotalTimeout: 240_000
    }
  );
}

async function restoreFixture() {
  try {
    cleanupObsidianState = evaluateJson(`
      const plugin = app.plugins.getPlugin("canvas-drawing");
      const feature = plugin?.notebooks?.peek?.();
      const states = [...(feature?.surfaces ?? [])]
        .filter((candidate) => candidate.path === ${JSON.stringify(notebook)});
      const state = states[0];
      if (state?.sessionLease?.session?.state === "writable") {
        await Promise.race([
          state.sessionLease.session.save().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 5_000))
        ]);
      }
      for (const leaf of app.workspace.getLeavesOfType("canvas")) {
        if (leaf.view?.file?.path === ${JSON.stringify(canvas)}) {
          leaf.detach();
        }
      }
      for (const leaf of app.workspace.getLeavesOfType(
        "canvas-drawing-notebook"
      )) {
        if (leaf.view?.file?.path === ${JSON.stringify(notebook)}) {
          leaf.detach();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      const targetSurfaceCountAfterClose = [
        ...(feature?.surfaces ?? [])
      ].filter(
        (candidate) => candidate.path === ${JSON.stringify(notebook)}
      ).length;
      return {
        closed: true,
        disposed: targetSurfaceCountAfterClose === 0,
        targetSurfaceCountBeforeDispose: states.length,
        targetSurfaceCountAfterClose
      };
    `, 25_000);
  } catch (error) {
    cleanupObsidianState = {
      closed: false,
      disposed: false,
      error: error instanceof Error ? error.message : String(error)
    };
    // Exact file restoration below remains authoritative.
  }
  for (const pid of kernelProcessPids) {
    await terminateProcess(pid);
  }
  if (ownedJupyterPid !== null) {
    await terminateProcess(ownedJupyterPid);
  }
  if (kernelSpecName !== null && !kernelSpecPreexisting) {
    removeKernelSpec(kernelSpecName);
  }
  await rm(canvasPath, { force: true });
  await rm(fixtureRootPath, { force: true, recursive: true });
  try {
    obsidianWithTimeout(30_000, "plugin:reload", "id=canvas-drawing");
    postCleanupObsidianState = evaluateJson(`
      const sharedVendor = globalThis[
        Symbol.for("obsidian-canvas-drawing.notebook-vendor")
      ];
      await sharedVendor?.api?.waitForPreviousNotebookTeardown?.();
      const plugin = app.plugins.getPlugin("canvas-drawing");
      return {
        previousTeardownSettled: true,
        targetSurfaceCount: [
          ...(plugin?.notebooks?.peek?.()?.surfaces ?? [])
        ].filter(
          (candidate) =>
            candidate.path === ${JSON.stringify(notebook)}
        ).length,
        canvasLeafCount: app.workspace
          .getLeavesOfType("canvas")
          .filter(
            (leaf) =>
              leaf.view?.file?.path === ${JSON.stringify(canvas)}
          ).length,
        notebookLeafCount: app.workspace
          .getLeavesOfType("canvas-drawing-notebook")
          .filter(
            (leaf) =>
              leaf.view?.file?.path === ${JSON.stringify(notebook)}
          ).length
      };
    `, 10_000);
  } catch (error) {
    postCleanupObsidianState = {
      previousTeardownSettled: false,
      targetSurfaceCount: null,
      canvasLeafCount: null,
      notebookLeafCount: null,
      error: error instanceof Error ? error.message : String(error)
    };
    // The restored files and terminated owned server remain authoritative.
  }
}

async function closeMcp() {
  if (!client) {
    return;
  }
  const close = client.close().catch(() => undefined);
  const closed = await Promise.race([
    close.then(() => true),
    delay(6_000).then(() => false)
  ]);
  if (mcpPid !== null && (!closed || isProcessAlive(mcpPid))) {
    await terminateProcess(mcpPid);
    const terminated = await Promise.race([
      close.then(() => true),
      delay(2_000).then(() => false)
    ]);
    if (!terminated) {
      await terminateProcess(mcpPid);
    }
  }
}

assertObsidianRunning();

try {
  const consoleProbe = obsidian("dev:console", "level=error");
  if (/Debugger not attached/iu.test(consoleProbe)) {
    obsidian("dev:debug", "on");
    attachedDebugger = true;
    await delay(250);
  }
  quietWindow = beginQuietObsidianWindow(evaluateJson, "notebook");
  evaluateJson(`
    const plugin = app.plugins.getPlugin("canvas-drawing");
    const feature = plugin?.notebooks?.peek?.();
    for (const leaf of app.workspace.getLeavesOfType("canvas")) {
      if (leaf.view?.file?.path === ${JSON.stringify(canvas)}) {
        leaf.detach();
      }
    }
    for (const leaf of app.workspace.getLeavesOfType(
      "canvas-drawing-notebook"
    )) {
      if (leaf.view?.file?.path === ${JSON.stringify(notebook)}) {
        leaf.detach();
      }
    }
    return {
      closed: true,
      loadedBeforeReload: feature !== null
    };
  `, 30_000);
  obsidian("dev:errors", "clear");
  obsidian("dev:console", "clear");
  obsidian("plugin:reload", "id=canvas-drawing");
  await delay(500);
  obsidian("open", `path=${canvas}`);
  result.gates.reveal = evaluateJson(`
    const leaf = app.workspace.getLeavesOfType("canvas")
      .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(canvas)});
    const runtime = leaf?.view?.canvas;
    const node = runtime?.nodes?.get(${JSON.stringify(nodeId)});
    if (!leaf || !runtime || !node) {
      throw new Error("Notebook proof card is unavailable");
    }
    await app.workspace.revealLeaf(leaf);
    runtime.selectOnly(node);
    runtime.zoomToSelection();
    return { nodeId: node.id, requested: true };
  `);

  const mounted = await waitFor(
    async () =>
      evaluateJson(`
        const leaf = app.workspace.getLeavesOfType("canvas")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(canvas)});
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const state = [...(plugin?.notebooks?.peek?.()?.surfaces ?? [])]
          .find((candidate) => candidate.path === ${JSON.stringify(notebook)});
        return {
          cardMounted:
            leaf?.view?.canvas?.canvasEl?.querySelector(
              ${JSON.stringify(`[data-canvas-drawing-native-content-node="${nodeId}"] .canvas-notebook`)}
            ) !== null,
          state: state?.sessionLease?.session?.state ?? null,
          readonlyReason:
            state?.sessionLease?.session?.readonlyReason ?? null,
          cellCount: state?.sessionLease?.session?.cells?.length ?? null
        };
      `),
    (value) =>
      value.cardMounted === true &&
      value.state === "writable" &&
      value.cellCount === 6,
    "Writable Jupyter notebook card"
  );
  const standaloneOpen = evaluateJson(`
    const file = app.vault.getAbstractFileByPath(${JSON.stringify(notebook)});
    if (!file || file.extension !== "ipynb") {
      throw new Error("The standalone notebook fixture is unavailable");
    }
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    return {
      opened: true,
      viewType: leaf.view?.getViewType?.() ?? null,
      path: leaf.view?.file?.path ?? null
    };
  `);
  assert.deepEqual(standaloneOpen, {
    opened: true,
    viewType: "canvas-drawing-notebook",
    path: notebook
  });

  const sharedOwners = await waitFor(
    async () =>
      evaluateJson(`
        const plugin = app.plugins.getPlugin("canvas-drawing");
        const feature = plugin?.notebooks?.peek?.();
        const states = [...(feature?.surfaces ?? [])]
          .filter((candidate) => candidate.path === ${JSON.stringify(notebook)});
        const canvasLeaf = app.workspace.getLeavesOfType("canvas")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(canvas)});
        const standaloneLeaf = app.workspace
          .getLeavesOfType("canvas-drawing-notebook")
          .find((candidate) => candidate.view?.file?.path === ${JSON.stringify(notebook)});
        const session = states[0]?.sessionLease?.session;
        const research = states[0]?.researchLease?.coordinator;
        const execution = session?.execution;
        const sessionEntry = feature?.sessions?.entries?.get(
          ${JSON.stringify(notebook)}
        );
        const researchEntry = feature?.research?.entries?.get(session);
        const uniqueElements = new Set(
          states.map((candidate) => candidate.surface.element)
        );
        return {
          stateCount: states.length,
          connectedSurfaceCount: states.filter(
            (candidate) => candidate.surface.element.isConnected
          ).length,
          uniqueElementCount: uniqueElements.size,
          cardSurfaceCount: states.filter((candidate) =>
            canvasLeaf?.view?.canvas?.canvasEl?.contains(
              candidate.surface.element
            )
          ).length,
          standaloneSurfaceCount: states.filter((candidate) =>
            standaloneLeaf?.view?.containerEl?.contains(
              candidate.surface.element
            )
          ).length,
          standaloneLeafCount: app.workspace
            .getLeavesOfType("canvas-drawing-notebook")
            .filter((candidate) =>
              candidate.view?.file?.path === ${JSON.stringify(notebook)}
            ).length,
          sameSession:
            states.length > 0 &&
            states.every(
              (candidate) => candidate.sessionLease.session === session
            ),
          sameResearchCoordinator:
            states.length > 0 &&
            states.every(
              (candidate) =>
                candidate.researchLease.coordinator === research
            ),
          sameExecutionOwner:
            states.length > 0 &&
            execution !== undefined &&
            states.every(
              (candidate) =>
                candidate.surface.options.session.execution === execution
            ),
          sessionRegistryReferences: sessionEntry?.references ?? null,
          researchRegistryReferences: researchEntry?.references ?? null,
          registryOwnsResearch:
            researchEntry?.coordinator === research,
          diagnostics: feature?.getDiagnostics?.() ?? null
        };
      `),
    (value) =>
      value.stateCount === 2 &&
      value.connectedSurfaceCount === 2 &&
      value.uniqueElementCount === 2 &&
      value.cardSurfaceCount === 1 &&
      value.standaloneSurfaceCount === 1 &&
      value.standaloneLeafCount === 1 &&
      value.sameSession === true &&
      value.sameResearchCoordinator === true &&
      value.sameExecutionOwner === true &&
      value.sessionRegistryReferences === 2 &&
      value.researchRegistryReferences === 2 &&
      value.registryOwnsResearch === true,
    "One canonical notebook owner across Canvas and standalone views"
  );
  result.gates.mounts = {
    canvasCard: mounted,
    standaloneView: standaloneOpen,
    sharedOwners
  };
  const canvasBaseline = await canvasFingerprint();
  assert.equal(
    canvasBaseline.sha256,
    sha256(Buffer.from(initialCanvas)),
    "Opening the notebook card changed the .canvas bytes."
  );

  const runtime = evaluateJson(
    notebookStateExpression(`
      await state.surface.prepareEnvironment();
      const project = await feature.getRuntime().getExistingProject(
        ${JSON.stringify(notebook)}
      );
      if (!project) {
        throw new Error("Notebook kernel did not start");
      }
      const entries = [...(feature.getRuntime().entries ?? new Map()).values()];
      return {
        identity: project.identity,
        token: project.serverSettings.token,
        runtimeEntryCount: entries.length,
        targetSurfaceCount: states.length,
        runningSurfaceCount: states.filter(
          (candidate) =>
            candidate.surface.runtimeSummary?.status === "running"
        ).length,
        sharedExecutionOwner:
          states.length === 2 &&
          states.every(
            (candidate) =>
              candidate.surface.options.session.execution ===
              state.sessionLease.session.execution
          )
      };
    `)
  );
  const environmentAfterConnect = {
    pyproject: await readFile(path.join(fixtureRootPath, "pyproject.toml")),
    lock: await readFile(path.join(fixtureRootPath, "uv.lock"))
  };
  assert.equal(
    environmentAfterConnect.pyproject.equals(userEnvironmentBaseline.pyproject),
    true,
    "Connecting the notebook changed the user-owned pyproject.toml."
  );
  assert.equal(
    environmentAfterConnect.lock.equals(userEnvironmentBaseline.lock),
    true,
    "Connecting the notebook changed the user-owned uv.lock."
  );
  result.gates.environmentOwnership = {
    owner: "live-test setup",
    pluginChangedPyproject: false,
    pluginChangedLock: false,
    projectRoot: runtime.identity.projectRoot
  };
  assert.equal(runtime.identity.notebookPath, notebookPath);
  assert.equal(runtime.identity.kernelSpecName, expectedKernelSpecName);
  assert.equal(typeof runtime.identity.kernelId, "string");
  assert.ok(runtime.identity.kernelId.length > 0);
  assert.equal(typeof runtime.token, "string");
  assert.equal(runtime.runtimeEntryCount, 1);
  assert.equal(runtime.targetSurfaceCount, 2);
  assert.equal(runtime.runningSurfaceCount, 2);
  assert.equal(runtime.sharedExecutionOwner, true);
  runtimeIdentity = runtime.identity;
  kernelSpecName = runtime.identity.kernelSpecName;
  kernelProcessPids = processIdsMatching(runtime.identity.kernelId);
  assert.ok(
    kernelProcessPids.length > 0,
    "The live Jupyter kernel process was not observable."
  );
  const liveJupyterSessions = await listJupyterSessions(
    runtime.identity.server.baseUrl,
    runtime.token
  );
  const exactSession = liveJupyterSessions.filter(
    (session) =>
      session.id === runtime.identity.sessionId &&
      session.kernel?.id === runtime.identity.kernelId &&
      normalizeServerPath(session.path) ===
        normalizeServerPath(runtime.identity.serverPath)
  );
  assert.equal(
    exactSession.length,
    1,
    "The exact notebook path must map to one live Jupyter session/kernel."
  );
  const liveJupyterKernels = await listJupyterKernels(
    runtime.identity.server.baseUrl,
    runtime.token
  );
  assert.equal(
    liveJupyterKernels.filter(
      (kernel) => kernel.id === runtime.identity.kernelId
    ).length,
    1,
    "The exact runtime must expose one Jupyter kernel."
  );
  result.gates.runtime = {
    ...runtime.identity,
    runtimeEntryCount: runtime.runtimeEntryCount,
    targetSurfaceCount: runtime.targetSurfaceCount,
    runningSurfaceCount: runtime.runningSurfaceCount,
    sharedExecutionOwner: runtime.sharedExecutionOwner,
    exactJupyterSessionCount: exactSession.length,
    exactJupyterKernelCount: 1,
    kernelProcessCount: kernelProcessPids.length
  };
  jupyterToken = runtime.token;
  ownedJupyterPid =
    runtime.identity.server.ownership === "owned"
      ? (runtime.identity.server.pid ?? null)
      : null;

  const untrustedWidget = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const session = state.sessionLease.session;
          const cell = session.cells.find(
            (candidate) => candidate.id === ${JSON.stringify(untrustedWidgetCellId)}
          );
          const element = state.surface.element.querySelector(
            ${JSON.stringify(`[data-cell-id="${untrustedWidgetCellId}"]`)}
          );
          const persistedModelId =
            cell?.type === "code"
              ? cell.outputs
                  .map((output) => output?.data?.[${JSON.stringify(widgetMime)}]?.model_id)
                  .find((modelId) => typeof modelId === "string") ?? null
              : null;
          const fallback = element?.querySelector(
            '.canvas-notebook-output[data-mime="text/plain"]'
          );
          return {
            providerTrustVerified: session.providerTrustVerified,
            cellMetadataTrusted: cell?.metadata?.trusted === true,
            viewTrusted: element?.dataset?.trusted ?? null,
            persistedModelId,
            widgetRendererAvailable: state.widgetLease !== null,
            commBackedOutputCount:
              element?.querySelectorAll(
                ${JSON.stringify(`.canvas-notebook-output[data-mime="${widgetMime}"]`)}
              ).length ?? null,
            widgetDomCount:
              element?.querySelectorAll(".jupyter-widgets").length ?? null,
            fallbackMime: fallback?.dataset?.mime ?? null,
            fallbackText: fallback?.textContent?.trim() ?? null
          };
        `)
      ),
    (value) =>
      value.providerTrustVerified === true &&
      value.cellMetadataTrusted === false &&
      value.viewTrusted === "false" &&
      value.persistedModelId === "persisted-untrusted-model" &&
      value.widgetRendererAvailable === true &&
      value.commBackedOutputCount === 0 &&
      value.widgetDomCount === 0 &&
      value.fallbackMime === "text/plain" &&
      value.fallbackText?.includes("persisted-widget-fallback"),
    "Untrusted persisted widget fallback"
  );
  result.gates.untrustedWidget = untrustedWidget;

  result.currentStage = "obsidian:drop-data-sources";
  const dropDispatched = evaluateJson(
    notebookStateExpression(`
      const transfer = new DataTransfer();
      transfer.effectAllowed = "copy";
      transfer.setData(
        "text/plain",
        ${JSON.stringify(dataSourcePaths.join("\n"))}
      );
      const init = {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer
      };
      const dragAccepted = state.surface.element.dispatchEvent(
        new DragEvent("dragover", init)
      ) === false;
      const overlayVisible =
        state.surface.element.dataset.dropTarget === "true";
      const dropAccepted = state.surface.element.dispatchEvent(
        new DragEvent("drop", init)
      ) === false;
      await state.researchLease.coordinator.whenIdle();
      return {
        dispatched: true,
        dragAccepted,
        overlayVisible,
        dropAccepted,
        overlayCleared:
          state.surface.element.dataset.dropTarget === undefined,
        transferTypes: [...transfer.types],
        paths: transfer.getData("text/plain").split("\\n")
      };
    `)
  );
  assert.equal(dropDispatched.dispatched, true);
  assert.equal(dropDispatched.dragAccepted, true);
  assert.equal(dropDispatched.overlayVisible, true);
  assert.equal(dropDispatched.dropAccepted, true);
  assert.equal(dropDispatched.overlayCleared, true);
  assert.deepEqual(dropDispatched.paths, dataSourcePaths);

  const trackedDataSources = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          await state.researchLease.coordinator.whenIdle();
          const session = state.sessionLease.session;
          const metadata = session.metadata().canvas_drawing ?? null;
          const projections = session.cells.filter(
            (cell) =>
              cell.type === "markdown" &&
              cell.metadata?.canvas_drawing?.role === "data_sources"
          );
          return {
            dataSources: structuredClone(metadata?.dataSources ?? []),
            hasCleanRun: metadata?.cleanRun !== undefined,
            projectionCount: projections.length,
            projectionSource: projections[0]?.source ?? null,
            surfaceStates: states.map((candidate) => ({
              status:
                candidate.surface.element.querySelector(
                  ".canvas-notebook__research"
                )?.dataset?.status ?? null,
              label:
                candidate.surface.element.querySelector(
                  ".canvas-notebook__research"
                )?.textContent?.trim() ?? null
            })),
            canvasNotebookCount:
              app.workspace
                .getLeavesOfType("canvas")
                .find(
                  (leaf) =>
                    leaf.view?.file?.path === ${JSON.stringify(canvas)}
                )
                ?.view?.canvas?.canvasEl?.querySelectorAll(
                  ${JSON.stringify(`[data-canvas-drawing-native-content-node="${nodeId}"] .canvas-notebook`)}
                ).length ?? null
          };
        `)
      ),
    (value) =>
      value.dataSources.length === 3 &&
      value.hasCleanRun === false &&
      value.projectionCount === 1 &&
      value.surfaceStates.length === 2 &&
      value.surfaceStates.every(
        (summary) =>
          summary.status === "none" &&
          summary.label?.includes("3 sources - no fresh run")
      ) &&
      value.canvasNotebookCount === 1,
    "CSV, JSON, and XLSX tracked through one real notebook drop"
  );
  assert.deepEqual(
    trackedDataSources.dataSources,
    expectedDataSourceDescriptors
  );
  for (const source of expectedDataSourceDescriptors) {
    assert.match(
      trackedDataSources.projectionSource,
      new RegExp(source.sha256, "u")
    );
    assert.match(
      trackedDataSources.projectionSource,
      new RegExp(escapeRegExp(source.path), "u")
    );
  }
  result.gates.dataSources = {
    drop: dropDispatched,
    tracked: trackedDataSources
  };

  result.currentStage = "obsidian:run-fresh";
  evaluateJson(
    notebookStateExpression(`
      await state.surface.runFresh();
      return { finished: true };
    `)
  );
  const humanExecution = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const cell = state.sessionLease.session.cells[1];
          return {
            source: cell?.source ?? null,
            executionCount: cell?.executionCount ?? null,
            outputs: structuredClone(cell?.outputs ?? [])
          };
        `)
      ),
    (value) =>
      value.source === initialSource &&
      JSON.stringify(value.outputs).includes("obsidian:42"),
    "Obsidian execution output"
  );
  result.gates.humanExecution = humanExecution;

  const richOutputs = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const cell = state.sessionLease.session.cells.find(
            (candidate) => candidate.id === ${JSON.stringify(richOutputCellId)}
          );
          const element = state.surface.element.querySelector(
            ${JSON.stringify(`[data-cell-id="${richOutputCellId}"]`)}
          );
          const expected = ${JSON.stringify(richMimeTypes)};
          const mimeTypes = [
            ...new Set(
              (cell?.type === "code" ? cell.outputs : [])
                .flatMap((output) =>
                  output && typeof output === "object" && "data" in output
                    ? Object.keys(output.data ?? {})
                    : []
                )
            )
          ].sort();
          const rendered = Object.fromEntries(
            expected.map((mimeType) => {
              const host = element?.querySelector(
                '.canvas-notebook-output[data-mime="' + mimeType + '"]'
              );
              return [
                mimeType,
                {
                  present: host !== null && host !== undefined,
                  failed:
                    host?.classList.contains(
                      "canvas-notebook-output--error"
                    ) ?? false,
                  text: host?.textContent?.trim() ?? "",
                  childElementCount: host?.childElementCount ?? 0,
                  hasStrong: host?.querySelector("strong") !== null,
                  hasSvgImage:
                    host?.querySelector(
                      'img[src^="data:image/svg+xml"]'
                    ) !== null,
                  hasHtmlProof:
                    host?.querySelector(
                      '[data-canvas-rich-proof="html"]'
                    ) !== null,
                  hasRenderedMath:
                    host?.querySelector(
                      ".math, mjx-container, .MathJax"
                    ) !== null,
                  hasJsonPre: host?.querySelector("pre") !== null
                }
              ];
            })
          );
          return {
            source: cell?.source ?? null,
            executionCount: cell?.executionCount ?? null,
            mimeTypes,
            rendered
          };
        `)
      ),
    (value) => {
      const rendered = value.rendered;
      return (
        value.source === richOutputSource &&
        value.executionCount !== null &&
        richMimeTypes.every((mimeType) =>
          value.mimeTypes.includes(mimeType)
        ) &&
        rendered["text/markdown"]?.present === true &&
        rendered["text/markdown"]?.failed === false &&
        rendered["text/markdown"]?.hasStrong === true &&
        rendered["text/markdown"]?.text.includes("markdown-proof") &&
        rendered["image/svg+xml"]?.present === true &&
        rendered["image/svg+xml"]?.failed === false &&
        rendered["image/svg+xml"]?.hasSvgImage === true &&
        rendered["text/html"]?.present === true &&
        rendered["text/html"]?.failed === false &&
        rendered["text/html"]?.hasHtmlProof === true &&
        rendered["text/latex"]?.present === true &&
        rendered["text/latex"]?.failed === false &&
        rendered["text/latex"]?.hasRenderedMath === true &&
        rendered["application/json"]?.present === true &&
        rendered["application/json"]?.failed === false &&
        rendered["application/json"]?.hasJsonPre === true &&
        rendered["application/json"]?.text.includes("json-proof")
      );
    },
    "Persisted and rendered rich MIME outputs",
    30_000
  );
  result.gates.richOutputs = richOutputs;

  const plotlyOutput = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const cell = state.sessionLease.session.cells.find(
            (candidate) => candidate.id === ${JSON.stringify(plotlyCellId)}
          );
          const mimeTypes = [
            ...new Set(
              (cell?.type === "code" ? cell.outputs : [])
                .flatMap((output) =>
                  output && typeof output === "object" && "data" in output
                    ? Object.keys(output.data ?? {})
                    : []
                )
            )
          ].sort();
          const surfaces = states.map((candidate) => {
            const element = candidate.surface.element.querySelector(
              ${JSON.stringify(`[data-cell-id="${plotlyCellId}"]`)}
            );
            const host = element?.querySelector(
              ${JSON.stringify(`.canvas-notebook-output[data-mime="${plotlyMime}"]`)}
            );
            const plot = host?.querySelector(
              ".canvas-notebook-plotly.js-plotly-plot"
            );
            return {
              renderedMime: host?.dataset?.mime ?? null,
              failed:
                host?.classList.contains(
                  "canvas-notebook-output--error"
                ) ?? false,
              plotlyRoot: plot !== null,
              plotContainer:
                plot?.querySelector(".plot-container") !== null,
              mainSvg: plot?.querySelector("svg.main-svg") !== null,
              traceCount:
                plot?.querySelectorAll(".scatterlayer .trace").length ??
                null,
              pointCount:
                plot?.querySelectorAll(".scatterlayer path.point").length ??
                null,
              title:
                plot?.querySelector(".gtitle")?.textContent?.trim() ??
                null
            };
          });
          return {
            source: cell?.source ?? null,
            executionCount: cell?.executionCount ?? null,
            mimeTypes,
            surfaces
          };
        `)
      ),
    (value) =>
      value.source === plotlySource &&
      value.executionCount !== null &&
      value.mimeTypes.includes(plotlyMime) &&
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.renderedMime === plotlyMime &&
          surface.failed === false &&
          surface.plotlyRoot === true &&
          surface.plotContainer === true &&
          surface.mainSvg === true &&
          surface.traceCount === 1 &&
          surface.pointCount === 3 &&
          surface.title === "Canvas Plotly proof"
      ),
    "Real Plotly DOM in Canvas and standalone notebook surfaces",
    30_000
  );
  result.gates.plotly = plotlyOutput;

  const liveWidget = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const cell = state.sessionLease.session.cells.find(
            (candidate) => candidate.id === ${JSON.stringify(widgetCellId)}
          );
          const modelId =
            cell?.type === "code"
              ? cell.outputs
                  .map((output) => output?.data?.[${JSON.stringify(widgetMime)}]?.model_id)
                  .find((candidate) => typeof candidate === "string") ?? null
              : null;
          const project = await feature.getRuntime().getExistingProject(
            ${JSON.stringify(notebook)}
          );
          const widgetManager =
            project === null
              ? null
              : feature.widgets.managers.get(project.kernel);
          const surfaces = states.map((candidate) => {
            const element = candidate.surface.element.querySelector(
              ${JSON.stringify(`[data-cell-id="${widgetCellId}"]`)}
            );
            const host = element?.querySelector(
              ${JSON.stringify(`.canvas-notebook-output[data-mime="${widgetMime}"]`)}
            );
            return {
              runtimeStatus:
                candidate.surface.runtimeSummary?.status ?? null,
              widgetRendererAvailable: candidate.widgetLease !== null,
              trusted: element?.dataset?.trusted ?? null,
              renderedMime: host?.dataset?.mime ?? null,
              sliderPresent:
                host?.querySelector(
                  ".jupyter-widgets.widget-slider"
                ) !== null,
              description:
                host?.querySelector(".widget-label")?.textContent?.trim() ??
                null,
              readout:
                host?.querySelector(".widget-readout")?.textContent?.trim() ??
                null,
              handleCount:
                host?.querySelectorAll(".noUi-handle").length ?? null
            };
          });
          return {
            source: cell?.source ?? null,
            executionCount: cell?.executionCount ?? null,
            modelId,
            kernelId: project?.identity.kernelId ?? null,
            widgetManagerCount: feature.widgets.managers.size,
            widgetManagerReferences:
              widgetManager?.references ?? null,
            surfaces
          };
        `)
      ),
    (value) =>
      value.source === widgetSource &&
      value.executionCount !== null &&
      typeof value.modelId === "string" &&
      value.modelId.length > 0 &&
      value.kernelId === runtime.identity.kernelId &&
      value.widgetManagerCount === 1 &&
      value.widgetManagerReferences === 2 &&
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.runtimeStatus === "running" &&
          surface.widgetRendererAvailable === true &&
          surface.trusted === "true" &&
          surface.renderedMime === widgetMime &&
          surface.sliderPresent === true &&
          surface.description === "widget-proof" &&
          surface.readout === "7" &&
          surface.handleCount === 1
      ),
    "Live built-in ipywidget on one shared kernel in both surfaces",
    30_000
  );
  result.gates.liveWidget = liveWidget;

  const cleanResearch = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          await state.researchLease.coordinator.whenIdle();
          const metadata =
            state.sessionLease.session.metadata().canvas_drawing ?? null;
          return {
            cleanRun: structuredClone(metadata?.cleanRun ?? null),
            dataSourceCount: metadata?.dataSources?.length ?? null,
            surfaces: states.map((candidate) => {
              const research = candidate.surface.element.querySelector(
                ".canvas-notebook__research"
              );
              return {
                status: research?.dataset?.status ?? null,
                label: research?.textContent?.trim() ?? null
              };
            })
          };
        `)
      ),
    (value) =>
      value.cleanRun?.kernelId === runtime.identity.kernelId &&
      value.cleanRun?.executedCellIds?.length === 5 &&
      value.dataSourceCount === 3 &&
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "clean" &&
          surface.label?.includes(
            "Reproducible clean run - 3 sources"
          )
      ),
    "Clean research receipt after the human run"
  );
  result.gates.researchAfterHuman = cleanResearch;

  const csvFixture = dataSourceFixtures.find(
    (fixture) => fixture.kind === "csv"
  );
  assert.ok(csvFixture, "The CSV provenance fixture is unavailable.");
  const csvPath = path.join(vaultRoot, csvFixture.path);
  const modifiedCsv = Buffer.concat([
    csvFixture.bytes,
    Buffer.from("gamma,99\n")
  ]);
  modifyVaultText(csvFixture.path, modifiedCsv.toString("utf8"));
  const staleAfterDataChange = await waitFor(
    async () => notebookResearchState(),
    (value) =>
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "stale" &&
          surface.label?.includes("data changed")
      ) &&
      value.dataSources.some(
        (source) =>
          source.path === csvFixture.path &&
          source.bytes === modifiedCsv.byteLength &&
          source.sha256 === sha256(modifiedCsv)
      ),
    "Tracked data mutation marks both notebook surfaces stale"
  );
  modifyVaultText(csvFixture.path, csvFixture.bytes.toString("utf8"));
  const cleanAfterDataRestore = await waitFor(
    async () => notebookResearchState(),
    (value) =>
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "clean" &&
          surface.label?.includes(
            "Reproducible clean run - 3 sources"
          )
      ) &&
      value.dataSources.some(
        (source) =>
          source.path === csvFixture.path &&
          source.bytes === csvFixture.bytes.byteLength &&
          source.sha256 === sha256(csvFixture.bytes)
      ),
    "Restoring tracked data bytes restores clean research state"
  );

  const uvLockPath = path.join(runtime.identity.projectRoot, "uv.lock");
  assert.equal(
    path.dirname(uvLockPath),
    fixtureRootPath,
    "The proof environment escaped its isolated fixture root."
  );
  const uvLockBytes = await readFile(uvLockPath);
  const modifiedUvLock = Buffer.concat([
    uvLockBytes,
    Buffer.from(`\n# canvas-drawing-live-proof-${runId}\n`)
  ]);
  const uvLockVaultPath = path
    .relative(vaultRoot, uvLockPath)
    .replaceAll(path.sep, "/");
  modifyVaultText(uvLockVaultPath, modifiedUvLock.toString("utf8"));
  const staleAfterEnvironmentChange = await waitFor(
    async () => notebookResearchState(),
    (value) =>
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "stale" &&
          surface.label?.includes("environment changed")
      ),
    "uv.lock mutation marks both notebook surfaces stale"
  );
  modifyVaultText(uvLockVaultPath, uvLockBytes.toString("utf8"));
  const cleanAfterEnvironmentRestore = await waitFor(
    async () => notebookResearchState(),
    (value) =>
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "clean" &&
          surface.label?.includes(
            "Reproducible clean run - 3 sources"
          )
      ),
    "Restoring uv.lock bytes restores clean research state"
  );
  assert.equal(
    Buffer.from(await readFile(csvPath)).equals(csvFixture.bytes),
    true
  );
  assert.equal(
    Buffer.from(await readFile(uvLockPath)).equals(uvLockBytes),
    true
  );
  result.gates.provenanceTransitions = {
    data: {
      before: fingerprint(csvFixture.bytes),
      modified: fingerprint(modifiedCsv),
      stale: staleAfterDataChange,
      restored: fingerprint(await readFile(csvPath)),
      clean: cleanAfterDataRestore
    },
    environment: {
      before: fingerprint(uvLockBytes),
      modified: fingerprint(modifiedUvLock),
      stale: staleAfterEnvironmentChange,
      restored: fingerprint(await readFile(uvLockPath)),
      clean: cleanAfterEnvironmentRestore
    }
  };

  const canvasAfterHuman = await canvasFingerprint();
  assert.deepEqual(
    canvasAfterHuman,
    canvasBaseline,
    "Human notebook execution changed the .canvas bytes."
  );

  transport = new StdioClientTransport({
    command: mcpExecutable,
    args: [
      "start",
      "--start-new-runtime",
      "false",
      "--jupyter-url",
      runtime.identity.server.baseUrl.replace(/\/+$/u, "")
    ],
    env: {
      ...getDefaultEnvironment(),
      JUPYTER_TOKEN: runtime.token
    },
    stderr: "inherit"
  });
  client = new Client({
    name: "canvas-drawing-notebook-proof",
    version: "1.0.0"
  });
  await client.connect(transport);
  mcpPid = transport.pid;
  assert.equal(
    typeof mcpPid,
    "number",
    "The Jupyter MCP transport did not expose its owned process."
  );
  const ownedCommands = [
    ...(mcpPid === null
      ? []
      : [{ role: "jupyter-mcp", pid: mcpPid }]),
    ...(ownedJupyterPid === null
      ? []
      : [{ role: "jupyter-server", pid: ownedJupyterPid }])
  ].map(({ role, pid }) => ({
    role,
    pid,
    command: processCommand(pid)
  }));
  for (const owned of runtime.token.length === 0 ? [] : ownedCommands) {
    assert.equal(
      owned.command.includes(runtime.token),
      false,
      `${owned.role} exposed the Jupyter token in its command line.`
    );
  }
  result.gates.secretBoundary = {
    inspectedProcesses: ownedCommands.map(({ role, pid }) => ({
      role,
      pid
    })),
    tokenInCommandLine: false
  };

  const useNotebook = toolText(
    await callTool("use_notebook", {
      notebook_name: agentNotebookName,
      notebook_path: runtime.identity.serverPath,
      mode: "connect",
      kernel_id: runtime.identity.kernelId
    })
  );
  assert.match(useNotebook, new RegExp(runtime.identity.kernelId, "u"));
  toolText(
    await callTool("overwrite_cell_source", {
      notebook_name: agentNotebookName,
      cell_index: 1,
      cell_source: agentSource
    })
  );
  const agentExecutionText = toolText(
    await callTool("execute_cell", {
      cell_index: 1,
      timeout: 30,
      stream: false
    })
  );
  assert.match(agentExecutionText, /agent:42/u);

  const sharedDocument = await waitFor(
    async () =>
      evaluateJson(
        notebookStateExpression(`
          const cell = state.sessionLease.session.cells[1];
          await state.sessionLease.session.save();
          const surfaces = states.map((candidate) => {
            const element = candidate.surface.element.querySelector(
              ${JSON.stringify(`[data-cell-id="${sharedCellId}"]`)}
            );
            return {
              sourceText:
                element?.querySelector(
                  ".canvas-notebook-cell__source"
                )?.textContent?.trim() ?? null,
              outputText:
                element?.querySelector(
                  ".canvas-notebook-cell__outputs"
                )?.textContent?.trim() ?? null
            };
          });
          return {
            source: cell?.source ?? null,
            executionCount: cell?.executionCount ?? null,
            outputs: structuredClone(cell?.outputs ?? []),
            stateCount: states.length,
            sameSession: states.every(
              (candidate) =>
                candidate.sessionLease.session ===
                state.sessionLease.session
            ),
            sameExecutionOwner: states.every(
              (candidate) =>
                candidate.surface.options.session.execution ===
                state.sessionLease.session.execution
            ),
            surfaces,
            kernelId: (
              await feature.getRuntime().getExistingProject(
                ${JSON.stringify(notebook)}
              )
            )?.identity.kernelId ?? null
          };
        `)
      ),
    (value) =>
      value.source === agentSource &&
      value.kernelId === runtime.identity.kernelId &&
      value.stateCount === 2 &&
      value.sameSession === true &&
      value.sameExecutionOwner === true &&
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.sourceText?.includes("agent_value = canvas_value * 2") &&
          surface.outputText?.includes("agent:42")
      ) &&
      JSON.stringify(value.outputs).includes("agent:42"),
    "Jupyter MCP edit and output in both Obsidian notebook surfaces"
  );
  result.gates.sharedDocument = sharedDocument;

  const staleResearch = await waitFor(
    async () => notebookResearchState(),
    (value) =>
      value.surfaces.length === 2 &&
      value.surfaces.every(
        (surface) =>
          surface.status === "stale" &&
          surface.label?.includes("notebook changed")
      ),
    "Both research surfaces become stale after the agent edit"
  );
  result.gates.researchAfterAgent = staleResearch;

  const canvasAfterMcp = await canvasFingerprint();
  assert.deepEqual(
    canvasAfterMcp,
    canvasBaseline,
    "Jupyter MCP notebook editing changed the .canvas bytes."
  );
  result.gates.canvasIsolation = {
    algorithm: "sha256",
    baseline: canvasBaseline,
    afterHuman: canvasAfterHuman,
    afterMcp: canvasAfterMcp,
    unchanged: true
  };

  result.currentStage = "notebook:persisted";
  const persisted = JSON.parse(await readFile(notebookPath, "utf8"));
  const persistedSharedCell = persisted.cells.find(
    (cell) => cell?.id === sharedCellId
  );
  const persistedRichCell = persisted.cells.find(
    (cell) => cell?.id === richOutputCellId
  );
  const persistedWidgetCell = persisted.cells.find(
    (cell) => cell?.id === widgetCellId
  );
  const persistedPlotlyCell = persisted.cells.find(
    (cell) => cell?.id === plotlyCellId
  );
  const persistedProjectionCells = persisted.cells.filter(
    (cell) =>
      cell?.cell_type === "markdown" &&
      cell?.metadata?.canvas_drawing?.role === "data_sources"
  );
  const persistedSource = multilineText(persistedSharedCell?.source);
  const persistedRichMimes = outputMimeTypes(
    persistedRichCell?.outputs
  );
  const persistedWidgetModelId = outputWidgetModelId(
    persistedWidgetCell?.outputs
  );
  const persistedPlotlyMimes = outputMimeTypes(
    persistedPlotlyCell?.outputs
  );
  assert.equal(persistedSource, agentSource);
  assert.match(
    JSON.stringify(persistedSharedCell?.outputs),
    /agent:42/u
  );
  for (const mimeType of richMimeTypes) {
    assert.ok(
      persistedRichMimes.includes(mimeType),
      `Persisted rich output is missing ${mimeType}.`
    );
  }
  assert.equal(
    persistedWidgetModelId,
    liveWidget.modelId,
    "The persisted widget output references another model."
  );
  assert.ok(
    persistedPlotlyMimes.includes(plotlyMime),
    "The persisted Plotly cell is missing its declarative MIME output."
  );
  assert.equal(persistedProjectionCells.length, 1);
  assert.deepEqual(
    persisted.metadata?.canvas_drawing?.dataSources,
    expectedDataSourceDescriptors
  );
  assert.equal(
    persisted.metadata?.canvas_drawing?.cleanRun?.kernelId,
    runtime.identity.kernelId
  );
  result.gates.persisted = {
    source: persistedSource,
    executionCount: persistedSharedCell?.execution_count,
    outputs: persistedSharedCell?.outputs,
    richMimeTypes: persistedRichMimes,
    widgetModelId: persistedWidgetModelId,
    plotlyMimeTypes: persistedPlotlyMimes,
    dataSources:
      persisted.metadata?.canvas_drawing?.dataSources ?? null,
    cleanRun:
      persisted.metadata?.canvas_drawing?.cleanRun ?? null,
    dataSourceProjectionCount: persistedProjectionCells.length
  };

  result.currentStage = "obsidian:developer-output";
  evaluateJson(
    notebookStateExpression(`
      state.surface.element.querySelector(
        ${JSON.stringify(`[data-cell-id="${plotlyCellId}"]`)}
      )?.scrollIntoView({ block: "center", inline: "nearest" });
      return { positioned: true };
    `)
  );
  await delay(250);
  obsidian("dev:screenshot", `path=${screenshotPath}`);
  const errors = obsidian("dev:errors");
  const consoleErrors = obsidian("dev:console", "level=error");
  const consoleWarnings = obsidian("dev:console", "level=warn");
  assert.match(errors, /No errors/iu, `Obsidian errors:\n${errors}`);
  assert.match(
    consoleErrors,
    /No (console )?messages/iu,
    `Obsidian console errors:\n${consoleErrors}`
  );
  assert.doesNotMatch(
    consoleWarnings,
    /Yjs was already imported/i,
    `Obsidian loaded a second Yjs constructor universe:\n${consoleWarnings}`
  );
  result.gates.developerOutput = { errors, consoleErrors, consoleWarnings };
  result.gates.mcp = {
    connectedNotebook: runtime.identity.serverPath,
    kernelId: runtime.identity.kernelId,
    output: agentExecutionText
  };
  if (runtime.token.length > 0) {
    assert.equal(
      JSON.stringify(result).includes(runtime.token),
      false,
      "The Jupyter token entered the notebook receipt."
    );
  }
  result.gates.secretBoundary.tokenInReceipt = false;
  result.ok = true;
  result.completedAt = new Date().toISOString();
} catch (error) {
  result.failure =
    error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : { name: "Error", message: String(error) };
  throw error;
} finally {
  const cleanupMcpPid = mcpPid;
  const cleanupJupyterPid = ownedJupyterPid;
  const cleanupKernelPids = [...kernelProcessPids];
  const cleanupRuntimeIdentity = runtimeIdentity;
  await closeMcp();
  client = null;
  transport = null;
  mcpPid = null;
  await restoreFixture();
  await delay(1_000);
  let teardownDeveloperOutput;
  try {
    teardownDeveloperOutput = {
      errors: obsidian("dev:errors"),
      consoleErrors: obsidian("dev:console", "level=error"),
      consoleWarnings: obsidian("dev:console", "level=warn")
    };
  } catch (error) {
    teardownDeveloperOutput = {
      errors: error instanceof Error ? error.message : String(error),
      consoleErrors: "Developer output could not be read.",
      consoleWarnings: "Developer output could not be read."
    };
  }
  const teardownDeveloperOutputClean =
    /No errors/iu.test(teardownDeveloperOutput.errors) &&
    /No (console )?messages/iu.test(
      teardownDeveloperOutput.consoleErrors
    ) &&
    !/Yjs was already imported/iu.test(
      teardownDeveloperOutput.consoleWarnings
    );
  let exactJupyterSessionStopped =
    cleanupRuntimeIdentity === null ||
    cleanupRuntimeIdentity.server.ownership === "owned";
  let exactJupyterKernelStopped = exactJupyterSessionStopped;
  if (
    cleanupRuntimeIdentity !== null &&
    cleanupRuntimeIdentity.server.ownership === "external"
  ) {
    try {
      const sessions = await listJupyterSessions(
        cleanupRuntimeIdentity.server.baseUrl,
        jupyterToken ?? ""
      );
      exactJupyterSessionStopped = sessions.every(
        (session) =>
          session.id !== cleanupRuntimeIdentity.sessionId &&
          session.kernel?.id !== cleanupRuntimeIdentity.kernelId
      );
      const kernels = await listJupyterKernels(
        cleanupRuntimeIdentity.server.baseUrl,
        jupyterToken ?? ""
      );
      exactJupyterKernelStopped = kernels.every(
        (kernel) => kernel.id !== cleanupRuntimeIdentity.kernelId
      );
    } catch {
      exactJupyterSessionStopped = false;
      exactJupyterKernelStopped = false;
    }
  }
  const dataSourcesRemoved = (
    await Promise.all(
      dataSourceAbsolutePaths.map((filePath) => pathExists(filePath))
    )
  ).every((exists) => !exists);
  const cleanupChecks = {
    mcpProcessStopped:
      cleanupMcpPid === null || !isProcessAlive(cleanupMcpPid),
    ownedJupyterServerProcessStopped:
      cleanupJupyterPid === null || !isProcessAlive(cleanupJupyterPid),
    kernelProcessesStopped:
      cleanupKernelPids.every((pid) => !isProcessAlive(pid)) &&
      (cleanupRuntimeIdentity === null ||
        processIdsMatching(cleanupRuntimeIdentity.kernelId).length === 0),
    exactJupyterSessionStopped,
    exactJupyterKernelStopped,
    externalJupyterServerPreserved:
      cleanupRuntimeIdentity === null ||
      cleanupRuntimeIdentity.server.ownership === "owned" ||
      cleanupRuntimeIdentity.server.pid === undefined ||
      isProcessAlive(cleanupRuntimeIdentity.server.pid),
    kernelSpecRestored:
      kernelSpecName === null ||
      listKernelSpecs().has(kernelSpecName) === kernelSpecPreexisting,
    fixtureRootRestored: !(await pathExists(fixtureRootPath)),
    canvasRestored: !(await pathExists(canvasPath)),
    notebookRestored: !(await pathExists(notebookPath)),
    dataSourcesRestored: dataSourcesRemoved,
    previousFeatureDisposed:
      cleanupObsidianState?.disposed === true,
    previousTeardownSettled:
      postCleanupObsidianState?.previousTeardownSettled === true,
    lateDeveloperOutputClean: teardownDeveloperOutputClean,
    noHiddenSurface:
      postCleanupObsidianState?.targetSurfaceCount === 0 &&
      postCleanupObsidianState?.canvasLeafCount === 0 &&
      postCleanupObsidianState?.notebookLeafCount === 0
  };
  result.cleanup = {
    ...cleanupChecks,
    observed: {
      mcpPid: cleanupMcpPid,
      ownedJupyterServerPid: cleanupJupyterPid,
      kernelPids: cleanupKernelPids,
      feature: cleanupObsidianState,
      afterReload: postCleanupObsidianState,
      developerOutputAfterTeardown: teardownDeveloperOutput
    }
  };
  if (
    result.ok &&
    Object.values(cleanupChecks).some((value) => value !== true)
  ) {
    result.ok = false;
    result.failure = {
      name: "CleanupError",
      message:
        "The notebook witness completed, but its owned fixtures or processes were not fully restored."
    };
    process.exitCode = 1;
  }
  if (attachedDebugger) {
    try {
      obsidian("dev:debug", "off");
      result.debuggerRestored = true;
    } catch {
      result.debuggerRestored = false;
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
      result.failure ??= result.quietWindowFailure;
      process.exitCode = 1;
    }
  }
  await writeFile(
    receiptPath,
    `${redactSecret(JSON.stringify(result, null, 2), jupyterToken)}\n`
  );
}

if (result.ok) {
  console.log(`Notebook vertical slice verified: ${notebook}`);
  console.log(`Receipt: ${receiptPath}`);
  console.log(`Screenshot: ${screenshotPath}`);
} else {
  console.error(`Notebook vertical slice cleanup failed: ${receiptPath}`);
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function listKernelSpecs() {
  const output = execFileSync(
    "jupyter",
    ["kernelspec", "list", "--json"],
    {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024
    }
  );
  const value = JSON.parse(output);
  return new Set(Object.keys(value.kernelspecs ?? {}));
}

function prepareFixtureEnvironment() {
  execFileSync(
    "uv",
    [
      "init",
      "--bare",
      "--no-workspace",
      "--vcs",
      "none",
      "--no-pin-python",
      fixtureRootPath
    ],
    { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000 }
  );
  execFileSync(
    "uv",
    [
      "add",
      "--no-sync",
      "--project",
      fixtureRootPath,
      "ipykernel",
      "ipywidgets"
    ],
    { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000 }
  );
  execFileSync(
    "uv",
    ["sync", "--locked", "--project", fixtureRootPath],
    { stdio: ["ignore", "ignore", "pipe"], timeout: 120_000 }
  );
}

function removeKernelSpec(name) {
  try {
    execFileSync(
      "jupyter",
      ["kernelspec", "remove", "-f", name],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000
      }
    );
  } catch {
    // Cleanup checks below make a retained test-owned kernelspec observable.
  }
}

function processIdsMatching(fragment) {
  const output = execFileSync(
    "ps",
    ["-axo", "pid=,command="],
    {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024
    }
  );
  return output
    .split(/\r?\n/u)
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
      if (
        match === null ||
        !match[2].includes(fragment) ||
        Number(match[1]) === process.pid
      ) {
        return [];
      }
      return [Number(match[1])];
    });
}

async function listJupyterSessions(baseUrl, token) {
  return fetchJupyterCollection(baseUrl, token, "api/sessions");
}

async function listJupyterKernels(baseUrl, token) {
  return fetchJupyterCollection(baseUrl, token, "api/kernels");
}

async function fetchJupyterCollection(baseUrl, token, endpoint) {
  const headers = new Headers();
  if (token.length > 0) {
    headers.set("Authorization", `token ${token}`);
  }
  const response = await fetch(new URL(endpoint, baseUrl), { headers });
  if (!response.ok) {
    throw new Error(
      `Jupyter ${endpoint} returned HTTP ${String(response.status)}.`
    );
  }
  const value = await response.json();
  if (!Array.isArray(value)) {
    throw new TypeError(`Jupyter ${endpoint} did not return an array.`);
  }
  return value;
}

function normalizeServerPath(value) {
  return String(value).replaceAll("\\", "/").replace(/^\/+/u, "");
}

async function terminateProcess(pid) {
  if (!isProcessAlive(pid)) {
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return;
    }
    await delay(50);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // The process exited between the liveness probe and the signal.
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function processCommand(pid) {
  return execFileSync(
    "ps",
    ["-p", String(pid), "-o", "command="],
    { encoding: "utf8" }
  ).trim();
}

function multilineText(value) {
  return Array.isArray(value) && value.every((part) => typeof part === "string")
    ? value.join("")
    : value;
}

async function canvasFingerprint() {
  const bytes = await readFile(canvasPath);
  return fingerprint(bytes);
}

function fingerprint(bytes) {
  return {
    bytes: bytes.byteLength,
    sha256: sha256(bytes)
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function outputString(value) {
  if (Buffer.isBuffer(value)) {
    return value.toString("utf8").trim();
  }
  return typeof value === "string" ? value.trim() : "";
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function redactSecret(value, secret) {
  return secret === null || secret.length === 0
    ? value
    : value.replaceAll(secret, "<redacted>");
}

function outputMimeTypes(outputs) {
  if (!Array.isArray(outputs)) {
    return [];
  }
  return [
    ...new Set(
      outputs.flatMap((output) =>
        output !== null &&
        typeof output === "object" &&
        !Array.isArray(output) &&
        output.data !== null &&
        typeof output.data === "object" &&
        !Array.isArray(output.data)
          ? Object.keys(output.data)
          : []
      )
    )
  ].sort();
}

function outputWidgetModelId(outputs) {
  if (!Array.isArray(outputs)) {
    return null;
  }
  for (const output of outputs) {
    const value = output?.data?.[widgetMime];
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      typeof value.model_id === "string"
    ) {
      return value.model_id;
    }
  }
  return null;
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
