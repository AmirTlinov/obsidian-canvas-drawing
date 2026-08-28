import { execFileSync } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  RELEASE_FILES,
  assertExactEntries,
  listArchiveEntries,
  sha256
} from "./package-release.mjs";
import { isObsidianRunning as detectObsidianRunning } from "./obsidian-process.mjs";

const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const ADVANCED_CANVAS_ID = "advanced-canvas";
const ADVANCED_CANVAS_VERSION = "6.5.0";
const PLUGIN_ID = "canvas-drawing";

export async function installProduction({
  root = defaultRoot,
  vault,
  confirm = false,
  isObsidianRunning = detectObsidianRunning
}) {
  if (typeof vault !== "string" || !path.isAbsolute(vault) || !confirm) {
    throw new Error(
      "Production installation requires an absolute vault path and explicit confirmation."
    );
  }
  if (
    typeof isObsidianRunning !== "function" ||
    isObsidianRunning()
  ) {
    throw new Error(
      "Quit Obsidian before installing Canvas Drawing into a production vault."
    );
  }

  const obsidian = path.join(vault, ".obsidian");
  await assertDirectory(vault, "Production vault");
  await assertDirectory(obsidian, "Production .obsidian directory");

  const manifest = await readJson(path.join(root, "manifest.json"));
  assertPluginManifest(manifest);
  const receiptPath = path.join(root, "release", "receipt.json");
  const receipt = await readJson(receiptPath);
  const release = await verifyRelease(root, manifest, receipt);

  const communityPluginsPath = path.join(obsidian, "community-plugins.json");
  const enabled = await readStringArray(communityPluginsPath);
  await assertAdvancedCanvas(obsidian, enabled);
  const nextEnabled = enabled.includes(PLUGIN_ID)
    ? enabled
    : [...enabled, PLUGIN_ID];

  const plugins = path.join(obsidian, "plugins");
  const target = path.join(plugins, PLUGIN_ID);
  await mkdir(plugins, { recursive: true });
  const currentTarget = await optionalLstat(target);
  if (
    currentTarget !== null &&
    !currentTarget.isDirectory()
  ) {
    throw new Error(
      `Existing plugin target "${target}" must be a regular directory.`
    );
  }

  const token = `${String(process.pid)}-${Date.now().toString(36)}`;
  const staging = path.join(plugins, `.${PLUGIN_ID}-installing-${token}`);
  const communityTemporary = `${communityPluginsPath}.${PLUGIN_ID}-${token}.tmp`;
  const backups = path.join(obsidian, "plugin-backups");
  const backup =
    currentTarget === null
      ? null
      : path.join(
          backups,
          `${PLUGIN_ID}-${new Date().toISOString().replace(/[:.]/gu, "-")}`
        );

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  let settingsPreserved = false;
  try {
    execFileSync("/usr/bin/unzip", ["-qq", release.archive, "-d", staging], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    await verifyStaging(staging, manifest, receipt);
    settingsPreserved = await inspectPluginSettings(
      currentTarget,
      target
    );
    if (backup !== null) {
      await mkdir(backups, { recursive: true });
      await cp(target, backup, {
        recursive: true,
        errorOnExist: true,
        force: false
      });
    }
    if (nextEnabled.length !== enabled.length) {
      await writeFile(
        communityTemporary,
        `${JSON.stringify(nextEnabled, null, 2)}\n`,
        { flag: "wx" }
      );
    }

    const targetCreated = currentTarget === null;
    try {
      if (targetCreated) {
        await mkdir(target);
      }
      await installStagedFilesInPlace(staging, target);
      await removeReplacedPluginEntries(target, settingsPreserved);
      if (nextEnabled.length !== enabled.length) {
        await rename(communityTemporary, communityPluginsPath);
      }
    } catch (error) {
      try {
        await restorePluginTarget(target, backup, targetCreated);
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          `Canvas Drawing installation and rollback both failed for "${target}".`
        );
      }
      throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(communityTemporary, { force: true });
  }

  return {
    vault,
    installed: target,
    backup,
    enabled: true,
    release: {
      archive: release.archive,
      sha256: receipt.sha256,
      version: manifest.version
    },
    settingsPreserved,
    reloadRequired: true
  };
}

async function inspectPluginSettings(currentTarget, target) {
  if (currentTarget === null || !currentTarget.isDirectory()) {
    return false;
  }
  const source = path.join(target, "data.json");
  const sourceStat = await optionalLstat(source);
  if (sourceStat === null) {
    return false;
  }
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error(`Existing plugin settings "${source}" are not a regular file.`);
  }
  return true;
}

/** Keeps the cloud-visible plugin directory stable and publishes its manifest last. */
async function installStagedFilesInPlace(staging, target) {
  const manifest = "manifest.json";
  const installOrder = [
    ...RELEASE_FILES.filter((file) => file !== manifest),
    manifest
  ];
  for (const file of installOrder) {
    await rename(path.join(staging, file), path.join(target, file));
  }
}

async function removeReplacedPluginEntries(target, settingsPreserved) {
  const retained = new Set([
    ...RELEASE_FILES,
    ...(settingsPreserved ? ["data.json"] : [])
  ]);
  for (const entry of await readdir(target)) {
    if (!retained.has(entry)) {
      await rm(path.join(target, entry), { recursive: true, force: true });
    }
  }
}

async function restorePluginTarget(target, backup, targetCreated) {
  if (targetCreated) {
    await rm(target, { recursive: true, force: true });
    return;
  }
  if (backup === null) {
    throw new Error(`Canvas Drawing backup is unavailable for "${target}".`);
  }
  for (const entry of await readdir(target)) {
    await rm(path.join(target, entry), { recursive: true, force: true });
  }
  for (const entry of await readdir(backup)) {
    await cp(path.join(backup, entry), path.join(target, entry), {
      recursive: true,
      errorOnExist: true,
      force: false
    });
  }
}

async function verifyRelease(root, manifest, receipt) {
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    receipt.format !== 1 ||
    receipt.plugin !== PLUGIN_ID ||
    receipt.version !== manifest.version ||
    typeof receipt.archive !== "string" ||
    typeof receipt.sha256 !== "string" ||
    typeof receipt.bytes !== "number" ||
    !Array.isArray(receipt.files) ||
    receipt.files.some((file) => typeof file !== "string") ||
    receipt.fileSha256 === null ||
    typeof receipt.fileSha256 !== "object"
  ) {
    throw new Error("Release receipt is invalid or does not match manifest.json.");
  }
  assertExactEntries(receipt.files, RELEASE_FILES);
  const releaseDir = path.resolve(root, "release");
  const archive = path.resolve(root, receipt.archive);
  if (
    path.dirname(archive) !== releaseDir ||
    path.basename(archive) !== `${PLUGIN_ID}-${manifest.version}.zip`
  ) {
    throw new Error("Release receipt points outside the canonical release path.");
  }
  const bytes = await readFile(archive);
  if (bytes.byteLength !== receipt.bytes || sha256(bytes) !== receipt.sha256) {
    throw new Error("Release archive failed SHA-256 integrity verification.");
  }
  assertExactEntries(listArchiveEntries(archive), RELEASE_FILES);
  return { archive };
}

async function verifyStaging(staging, manifest, receipt) {
  const entries = [];
  for (const file of RELEASE_FILES) {
    const target = path.join(staging, file);
    const targetStat = await lstat(target);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
      throw new Error(`Release entry "${file}" is not a regular file.`);
    }
    entries.push(file);
    const expected = receipt.fileSha256[file];
    if (
      typeof expected !== "string" ||
      sha256(await readFile(target)) !== expected
    ) {
      throw new Error(`Release entry "${file}" failed SHA-256 verification.`);
    }
  }
  assertExactEntries(entries, RELEASE_FILES);
  const installedManifest = await readJson(
    path.join(staging, "manifest.json")
  );
  if (
    installedManifest.id !== PLUGIN_ID ||
    installedManifest.version !== manifest.version
  ) {
    throw new Error("Release manifest does not match the verified receipt.");
  }
}

async function assertAdvancedCanvas(obsidian, enabled) {
  if (!enabled.includes(ADVANCED_CANVAS_ID)) {
    throw new Error("Advanced Canvas must be enabled before Canvas Drawing.");
  }
  const manifestPath = path.join(
    obsidian,
    "plugins",
    ADVANCED_CANVAS_ID,
    "manifest.json"
  );
  const manifest = await readJson(manifestPath);
  if (
    manifest.id !== ADVANCED_CANVAS_ID ||
    manifest.version !== ADVANCED_CANVAS_VERSION
  ) {
    throw new Error(
      `Advanced Canvas ${ADVANCED_CANVAS_VERSION} is required for production installation.`
    );
  }
}

async function assertDirectory(target, label) {
  const targetStat = await stat(target);
  if (!targetStat.isDirectory()) {
    throw new Error(`${label} "${target}" is not a directory.`);
  }
}

async function readJson(target) {
  try {
    return JSON.parse(await readFile(target, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read valid JSON from "${target}".`, {
      cause: error
    });
  }
}

async function readStringArray(target) {
  const value = await readJson(target);
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`"${target}" must contain an array of plugin IDs.`);
  }
  return value;
}

async function optionalLstat(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function assertPluginManifest(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.id !== PLUGIN_ID ||
    typeof value.version !== "string" ||
    value.version.length === 0
  ) {
    throw new Error("manifest.json does not describe Canvas Drawing.");
  }
}

function parseOptions(arguments_) {
  const result = new Map();
  for (const argument of arguments_) {
    // pnpm 10 forwards the conventional script separator to Node.
    if (argument === "--") {
      continue;
    }
    if (argument === "--confirm") {
      result.set("confirm", true);
      continue;
    }
    const match = /^--([^=]+)=(.*)$/u.exec(argument);
    if (match === null) {
      throw new Error(`Unknown option: ${argument}`);
    }
    result.set(match[1], match[2]);
  }
  return result;
}

function isMainModule() {
  const entry = process.argv[1];
  return (
    typeof entry === "string" &&
    pathToFileURL(path.resolve(entry)).href === import.meta.url
  );
}

if (isMainModule()) {
  const options = parseOptions(process.argv.slice(2));
  const result = await installProduction({
    vault: options.get("vault"),
    confirm: options.get("confirm") === true
  });
  console.log(JSON.stringify(result, null, 2));
}
