import { createHash } from "node:crypto";
import {
  readFile,
  readdir,
  realpath,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { isObsidianRunning } from "./obsidian-process.mjs";

export const PROTECTED_CANVAS_BASELINE_FORMAT =
  "canvas-drawing-protected-baseline/v2";

export async function captureProtectedCanvasBaseline({
  vaultRoot,
  excluded = []
}) {
  assertAbsoluteVault(vaultRoot);
  const canonicalVaultRoot = await realpath(vaultRoot);
  await assertVault(canonicalVaultRoot);
  const normalizedExcluded = normalizeExcluded(excluded);
  return {
    format: PROTECTED_CANVAS_BASELINE_FORMAT,
    vaultRoot: canonicalVaultRoot,
    excluded: normalizedExcluded,
    capturedAt: new Date().toISOString(),
    canvases: await snapshotProtectedCanvases(
      canonicalVaultRoot,
      normalizedExcluded
    )
  };
}

export async function readProtectedCanvasBaseline(target) {
  const value = JSON.parse(await readFile(target, "utf8"));
  assertBaseline(value);
  return value;
}

export async function assertProtectedCanvasBaseline(
  baseline,
  { vaultRoot, excluded = [] }
) {
  assertBaseline(baseline);
  assertAbsoluteVault(vaultRoot);
  const canonicalVaultRoot = await realpath(vaultRoot);
  await assertVault(canonicalVaultRoot);
  const normalizedExcluded = normalizeExcluded(excluded);
  if (baseline.vaultRoot !== canonicalVaultRoot) {
    throw new Error(
      `Protected Canvas baseline belongs to "${baseline.vaultRoot}", not "${canonicalVaultRoot}".`
    );
  }
  if (
    JSON.stringify(baseline.excluded) !== JSON.stringify(normalizedExcluded)
  ) {
    throw new Error(
      `Protected Canvas exclusions ${JSON.stringify(baseline.excluded)} do not match ${JSON.stringify(normalizedExcluded)}.`
    );
  }

  const current = await snapshotProtectedCanvases(
    canonicalVaultRoot,
    normalizedExcluded
  );
  const changes = diffSnapshots(baseline.canvases, current);
  if (
    changes.added.length > 0 ||
    changes.removed.length > 0 ||
    changes.changed.length > 0
  ) {
    throw new Error(
      `Protected Canvas baseline changed: ${JSON.stringify(changes)}`
    );
  }
  return snapshotHashes(current);
}

export async function assertProtectedCanvasExactBytes(
  baseline,
  options
) {
  return assertProtectedCanvasBaseline(baseline, options);
}

export async function assertProtectedCanvasExactBytesFromFile({
  baselinePath,
  vaultRoot,
  excluded = []
}) {
  if (
    typeof baselinePath !== "string" ||
    !path.isAbsolute(baselinePath)
  ) {
    throw new Error(
      "Post-quit exact-byte assertion requires an absolute baseline path."
    );
  }
  return assertProtectedCanvasExactBytes(
    await readProtectedCanvasBaseline(baselinePath),
    { vaultRoot, excluded }
  );
}

export async function hashProtectedCanvases(vaultRoot, excluded = []) {
  assertAbsoluteVault(vaultRoot);
  const canonicalVaultRoot = await realpath(vaultRoot);
  await assertVault(canonicalVaultRoot);
  return snapshotHashes(
    await snapshotProtectedCanvases(canonicalVaultRoot, excluded)
  );
}

export async function assertProtectedCanvasQuietWindow(
  baseline,
  {
    vaultRoot,
    excluded = [],
    quietMs = 750
  }
) {
  if (!Number.isInteger(quietMs) || quietMs < 0 || quietMs > 30_000) {
    throw new Error("Protected Canvas quiet window must be 0-30000 ms.");
  }
  const startedAt = new Date().toISOString();
  const before = await assertProtectedCanvasBaseline(baseline, {
    vaultRoot,
    excluded
  });
  await delay(quietMs);
  const after = await assertProtectedCanvasBaseline(baseline, {
    vaultRoot,
    excluded
  });
  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: quietMs,
    canvases: after,
    unchanged: JSON.stringify(after) === JSON.stringify(before)
  };
}

export async function resolveProtectedCanvasBaselineOutput({
  vaultRoot,
  output
}) {
  assertAbsoluteVault(vaultRoot);
  if (
    typeof output !== "string" ||
    !path.isAbsolute(output) ||
    path.basename(output).length === 0
  ) {
    throw new Error("Protected Canvas baseline output must be an absolute file path.");
  }

  const canonicalVaultRoot = await realpath(vaultRoot);
  await assertVault(canonicalVaultRoot);
  const canonicalOutputParent = await realpath(path.dirname(output));
  const canonicalOutput = path.join(
    canonicalOutputParent,
    path.basename(output)
  );
  if (isInside(canonicalVaultRoot, canonicalOutput)) {
    throw new Error("Protected Canvas baseline must be stored outside the vault.");
  }
  return {
    vaultRoot: canonicalVaultRoot,
    output: canonicalOutput
  };
}

async function snapshotProtectedCanvases(vaultRoot, excluded = []) {
  const excludedSet = new Set(normalizeExcluded(excluded));
  const paths = await canvasPaths(vaultRoot);
  const snapshots = {};
  for (const relative of paths) {
    if (excludedSet.has(relative)) {
      continue;
    }
    const bytes = await readFile(path.join(vaultRoot, relative));
    snapshots[relative] = {
      sha256: digest(bytes),
      bytes: bytes.byteLength,
      contentsBase64: bytes.toString("base64")
    };
  }
  return snapshots;
}

async function canvasPaths(root) {
  const result = [];
  async function visit(directory, relativeDirectory = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".obsidian") {
        continue;
      }
      const relative = path.join(relativeDirectory, entry.name);
      const absolute = path.join(directory, entry.name);
      if (
        entry.isSymbolicLink() &&
        (entry.name.endsWith(".canvas") ||
          (await stat(absolute)).isDirectory())
      ) {
        throw new Error(
          `Vault path "${relative}" is a symbolic link that can contain Canvas data; baseline capture requires real Canvas files and directories.`
        );
      }
      if (entry.isDirectory()) {
        await visit(absolute, relative);
      } else if (entry.isFile() && entry.name.endsWith(".canvas")) {
        result.push(relative.split(path.sep).join(path.posix.sep));
      }
    }
  }
  await visit(root);
  return result.sort();
}

function diffSnapshots(before, after) {
  const beforeNames = Object.keys(before);
  const afterNames = Object.keys(after);
  return {
    added: afterNames.filter((name) => !(name in before)).sort(),
    removed: beforeNames.filter((name) => !(name in after)).sort(),
    changed: beforeNames
      .filter(
        (name) =>
          name in after &&
          (before[name].sha256 !== after[name].sha256 ||
            before[name].bytes !== after[name].bytes ||
            before[name].contentsBase64 !== after[name].contentsBase64)
      )
      .sort()
  };
}

function snapshotHashes(snapshots) {
  return Object.fromEntries(
    Object.entries(snapshots).map(([name, snapshot]) => [
      name,
      snapshot.sha256
    ])
  );
}

function normalizeExcluded(excluded) {
  if (!Array.isArray(excluded)) {
    throw new Error("Protected Canvas exclusions must be relative paths.");
  }
  const normalized = excluded.map((entry) =>
    typeof entry === "string" ? entry.replaceAll("\\", "/") : entry
  );
  if (
    normalized.some(
      (entry) =>
        typeof entry !== "string" ||
        !isCanonicalCanvasPath(entry)
    )
  ) {
    throw new Error("Protected Canvas exclusions must be relative Canvas paths.");
  }
  return [...new Set(normalized)].sort();
}

function assertBaseline(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.format !== PROTECTED_CANVAS_BASELINE_FORMAT ||
    typeof value.vaultRoot !== "string" ||
    !path.isAbsolute(value.vaultRoot) ||
    !Array.isArray(value.excluded) ||
    typeof value.capturedAt !== "string" ||
    Number.isNaN(Date.parse(value.capturedAt)) ||
    value.canvases === null ||
    typeof value.canvases !== "object" ||
    Array.isArray(value.canvases) ||
    Object.entries(value.canvases).some(
      ([name, snapshot]) =>
        !isCanonicalCanvasPath(name) ||
        !isValidSnapshot(snapshot)
    )
  ) {
    throw new Error("Protected Canvas baseline is invalid.");
  }
  if (
    JSON.stringify(value.excluded) !==
      JSON.stringify(normalizeExcluded(value.excluded))
  ) {
    throw new Error("Protected Canvas baseline is invalid.");
  }
}

function isValidSnapshot(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.sha256) ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    typeof value.contentsBase64 !== "string"
  ) {
    return false;
  }
  const bytes = Buffer.from(value.contentsBase64, "base64");
  return (
    bytes.byteLength === value.bytes &&
    bytes.toString("base64") === value.contentsBase64 &&
    digest(bytes) === value.sha256
  );
}

function isCanonicalCanvasPath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.endsWith(".canvas") &&
    !path.isAbsolute(value) &&
    !value.includes("\\") &&
    !value.split("/").includes("..") &&
    path.posix.normalize(value) === value
  );
}

function assertAbsoluteVault(vaultRoot) {
  if (typeof vaultRoot !== "string" || !path.isAbsolute(vaultRoot)) {
    throw new Error("Protected Canvas vault must be an absolute path.");
  }
}

async function assertVault(vaultRoot) {
  const vault = await stat(vaultRoot);
  const obsidian = await stat(path.join(vaultRoot, ".obsidian"));
  if (!vault.isDirectory() || !obsidian.isDirectory()) {
    throw new Error(`"${vaultRoot}" is not an Obsidian vault.`);
  }
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative.length === 0 ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function parseOptions(arguments_) {
  const result = new Map();
  const excluded = [];
  for (const argument of arguments_) {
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
    if (match[1] === "exclude") {
      excluded.push(match[2]);
    } else {
      result.set(match[1], match[2]);
    }
  }
  result.set("excluded", excluded);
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
  const vaultRoot = options.get("vault");
  const output = options.get("output");
  const excluded = options.get("excluded");
  if (
    typeof vaultRoot !== "string" ||
    typeof output !== "string" ||
    !path.isAbsolute(output) ||
    options.get("confirm") !== true
  ) {
    throw new Error(
      "Usage: node scripts/protected-canvas-baseline.mjs --vault=/absolute/vault/path --output=/absolute/baseline.json [--exclude=relative.canvas] --confirm"
    );
  }
  if (path.basename(vaultRoot) === "Canvas Drawing Lab") {
    throw new Error("Production baseline cannot target the development vault.");
  }
  if (isObsidianRunning()) {
    throw new Error(
      "Quit Obsidian before capturing the cold-start protected Canvas baseline."
    );
  }

  const resolved = await resolveProtectedCanvasBaselineOutput({
    vaultRoot,
    output
  });
  if (path.basename(resolved.vaultRoot) === "Canvas Drawing Lab") {
    throw new Error("Production baseline cannot target the development vault.");
  }
  const baseline = await captureProtectedCanvasBaseline({
    vaultRoot: resolved.vaultRoot,
    excluded
  });
  await writeFile(resolved.output, `${JSON.stringify(baseline, null, 2)}\n`, {
    flag: "wx"
  });
  console.log(
    JSON.stringify(
      {
        output: resolved.output,
        vaultRoot: resolved.vaultRoot,
        excluded: baseline.excluded,
        protectedCanvases: Object.keys(baseline.canvases).length,
        capturedAt: baseline.capturedAt
      },
      null,
      2
    )
  );
}
