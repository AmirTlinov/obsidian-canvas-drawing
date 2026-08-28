import {
  cp,
  lstat,
  mkdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const defaultVault =
  process.env.CANVAS_DRAWING_DEV_VAULT ??
  path.join(os.homedir(), "Documents", "Obsidian Vault", "Canvas Drawing Lab");
const defaultAdvancedCanvasSource =
  process.env.ADVANCED_CANVAS_PLUGIN_DIR;

const PLUGIN_ID = "canvas-drawing";
const ADVANCED_CANVAS_ID = "advanced-canvas";
const ADVANCED_CANVAS_VERSION = "6.5.0";
const REQUIRED_PLUGINS = Object.freeze([ADVANCED_CANVAS_ID, PLUGIN_ID]);
const FIXTURES = Object.freeze({
  "Notes/Hypothesis.md":
    "# Hypothesis\n\nA stable causal relation should survive a changed future contact.\n",
  "Notes/Mechanism.md":
    "# Mechanism\n\nThe intervention changes a later observable relation.\n",
  "Canvas Drawing Lab.canvas": `${JSON.stringify(
    {
      nodes: [
        {
          id: "1000000000000001",
          type: "file",
          file: "Notes/Hypothesis.md",
          x: 0,
          y: 0,
          width: 320,
          height: 220
        },
        {
          id: "1000000000000002",
          type: "file",
          file: "Notes/Mechanism.md",
          x: 560,
          y: 0,
          width: 320,
          height: 220
        }
      ],
      edges: [
        {
          id: "2000000000000001",
          fromNode: "1000000000000001",
          fromSide: "right",
          toNode: "1000000000000002",
          toSide: "left",
          toEnd: "arrow",
          label: "tests"
        }
      ],
      metadata: {
        version: "1.0-1.0",
        frontmatter: {}
      }
    },
    null,
    "\t"
  )}\n`
});

export async function installDevelopment({
  root = defaultRoot,
  vault = defaultVault,
  advancedCanvasSource = defaultAdvancedCanvasSource
} = {}) {
  assertAbsolutePath(root, "Project root");
  assertAbsolutePath(vault, "Development vault");
  if (advancedCanvasSource !== undefined) {
    assertAbsolutePath(advancedCanvasSource, "Advanced Canvas source");
  }
  if (path.basename(vault) !== "Canvas Drawing Lab") {
    throw new Error(
      `Development installation is restricted to a vault named "Canvas Drawing Lab", not "${vault}".`
    );
  }
  await assertCanvasDrawingRoot(root);

  const obsidian = path.join(vault, ".obsidian");
  const plugins = path.join(obsidian, "plugins");
  const pluginLink = path.join(plugins, PLUGIN_ID);
  const advancedCanvasTarget = path.join(plugins, ADVANCED_CANVAS_ID);
  const communityPluginsPath = path.join(obsidian, "community-plugins.json");

  const existingLink = await optionalLstat(pluginLink);
  if (existingLink !== null) {
    if (!existingLink.isSymbolicLink()) {
      throw new Error(
        `${pluginLink} exists and is not a symlink. Refusing to replace it.`
      );
    }
    const currentTarget = path.resolve(
      path.dirname(pluginLink),
      await readlink(pluginLink)
    );
    if (currentTarget !== root) {
      throw new Error(
        `${pluginLink} points to ${currentTarget}, not ${root}. Refusing to replace it.`
      );
    }
  }

  const existingAdvancedCanvas = await optionalLstat(advancedCanvasTarget);
  if (existingAdvancedCanvas === null) {
    if (advancedCanvasSource === undefined) {
      throw new Error(
        `Advanced Canvas ${ADVANCED_CANVAS_VERSION} is absent from the development vault. Install it there or set ADVANCED_CANVAS_PLUGIN_DIR to an existing ${ADVANCED_CANVAS_VERSION} plugin directory.`
      );
    }
    await assertAdvancedCanvas(advancedCanvasSource, "source");
  } else {
    await assertAdvancedCanvas(advancedCanvasTarget, "installed plugin");
  }

  const enabled = await readOptionalStringArray(communityPluginsPath);
  const nextEnabled = [...new Set([...enabled, ...REQUIRED_PLUGINS])];
  const communityPluginsChanged =
    nextEnabled.length !== enabled.length ||
    nextEnabled.some((plugin, index) => plugin !== enabled[index]);

  await mkdir(plugins, { recursive: true });

  const token = `${String(process.pid)}-${Date.now().toString(36)}`;
  const advancedCanvasStaging = path.join(
    plugins,
    `.${ADVANCED_CANVAS_ID}-installing-${token}`
  );
  try {
    if (existingAdvancedCanvas === null) {
      await cp(advancedCanvasSource, advancedCanvasStaging, {
        recursive: true,
        errorOnExist: true,
        force: false
      });
      await assertAdvancedCanvas(advancedCanvasStaging, "staged plugin");
      await rename(advancedCanvasStaging, advancedCanvasTarget);
    }

    if (existingLink === null) {
      await symlink(root, pluginLink, "dir");
    }

    if (communityPluginsChanged) {
      await writeJsonAtomically(communityPluginsPath, nextEnabled, token);
    }

    const createdFixtures = [];
    for (const [relativePath, contents] of Object.entries(FIXTURES)) {
      const target = path.join(vault, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      if (await writeFileIfAbsent(target, contents)) {
        createdFixtures.push(relativePath);
      }
    }

    return {
      vault,
      pluginLink,
      advancedCanvas: advancedCanvasTarget,
      enabled: nextEnabled,
      createdFixtures
    };
  } finally {
    await rm(advancedCanvasStaging, { recursive: true, force: true });
  }
}

async function assertCanvasDrawingRoot(root) {
  const manifestPath = path.join(root, "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read Canvas Drawing manifest from "${manifestPath}".`,
      { cause: error }
    );
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    manifest.id !== PLUGIN_ID
  ) {
    throw new Error(`"${root}" is not the Canvas Drawing project root.`);
  }
}

async function assertAdvancedCanvas(pluginDirectory, label) {
  const manifestPath = path.join(pluginDirectory, "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read Advanced Canvas manifest from ${label} "${manifestPath}".`,
      { cause: error }
    );
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    manifest.id !== ADVANCED_CANVAS_ID ||
    manifest.version !== ADVANCED_CANVAS_VERSION
  ) {
    throw new Error(
      `Advanced Canvas ${ADVANCED_CANVAS_VERSION} is required; ${label} "${pluginDirectory}" is incompatible.`
    );
  }
}

async function readOptionalStringArray(target) {
  let contents;
  try {
    contents = await readFile(target, "utf8");
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }

  let value;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Cannot read valid JSON from "${target}".`, {
      cause: error
    });
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`"${target}" must contain an array of plugin IDs.`);
  }
  return value;
}

async function writeJsonAtomically(target, value, token) {
  const temporary = `${target}.${PLUGIN_ID}-${token}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      flag: "wx"
    });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeFileIfAbsent(target, contents) {
  try {
    await writeFile(target, contents, { flag: "wx" });
    return true;
  } catch (error) {
    if (isAlreadyPresent(error)) {
      return false;
    }
    throw error;
  }
}

async function optionalLstat(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (isMissing(error)) {
      return null;
    }
    throw error;
  }
}

function assertAbsolutePath(value, label) {
  if (typeof value !== "string" || !path.isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path.`);
  }
}

function isMissing(error) {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function isAlreadyPresent(error) {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "EEXIST"
  );
}

function isMainModule() {
  const entry = process.argv[1];
  return (
    typeof entry === "string" &&
    pathToFileURL(path.resolve(entry)).href === import.meta.url
  );
}

if (isMainModule()) {
  installDevelopment()
    .then((result) => {
      console.log(
        `Canvas Drawing development link: ${result.pluginLink} -> ${defaultRoot}`
      );
      console.log(`Development vault ready: ${result.vault}`);
      console.log(
        `Open once with: open 'obsidian://open?path=${encodeURIComponent(result.vault)}'`
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
