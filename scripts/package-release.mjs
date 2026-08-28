import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  readFile,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
export const RELEASE_FILES = Object.freeze([
  "main.js",
  "manifest.json",
  "styles.css"
]);

export async function packageRelease({ root = defaultRoot } = {}) {
  const manifest = JSON.parse(
    await readFile(path.join(root, "manifest.json"), "utf8")
  );
  assertManifest(manifest);
  const releaseDir = path.join(root, "release");
  const archiveName = `${manifest.id}-${manifest.version}.zip`;
  const archive = path.join(releaseDir, archiveName);

  const fileSha256 = {};
  for (const file of RELEASE_FILES) {
    const source = path.join(root, file);
    const sourceStat = await stat(source);
    if (!sourceStat.isFile()) {
      throw new Error(`Release input "${source}" is not a regular file.`);
    }
    fileSha256[file] = sha256(await readFile(source));
  }

  await mkdir(releaseDir, { recursive: true });
  await rm(archive, { force: true });
  execFileSync("/usr/bin/zip", ["-X", archive, ...RELEASE_FILES], {
    cwd: root,
    stdio: ["ignore", "ignore", "pipe"]
  });

  const entries = listArchiveEntries(archive);
  assertExactEntries(entries, RELEASE_FILES);
  const bytes = await readFile(archive);
  const receipt = {
    format: 1,
    plugin: manifest.id,
    version: manifest.version,
    archive: path.posix.join("release", archiveName),
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
    files: RELEASE_FILES,
    fileSha256
  };
  await writeFile(
    path.join(releaseDir, "receipt.json"),
    `${JSON.stringify(receipt, null, 2)}\n`
  );
  return receipt;
}

export function listArchiveEntries(archive) {
  return execFileSync("/usr/bin/unzip", ["-Z1", archive], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  })
    .split(/\r?\n/u)
    .filter((entry) => entry.length > 0);
}

export function assertExactEntries(actual, expected) {
  const sortedActual = [...actual].sort();
  const sortedExpected = [...expected].sort();
  if (
    sortedActual.length !== sortedExpected.length ||
    sortedActual.some((entry, index) => entry !== sortedExpected[index])
  ) {
    throw new Error(
      `Release archive entries ${JSON.stringify(sortedActual)} do not match ${JSON.stringify(sortedExpected)}.`
    );
  }
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertManifest(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.id !== "canvas-drawing" ||
    typeof value.version !== "string" ||
    value.version.length === 0
  ) {
    throw new Error("manifest.json does not describe Canvas Drawing.");
  }
}

function isMainModule() {
  const entry = process.argv[1];
  return (
    typeof entry === "string" &&
    pathToFileURL(path.resolve(entry)).href === import.meta.url
  );
}

if (isMainModule()) {
  const receipt = await packageRelease();
  console.log(JSON.stringify(receipt, null, 2));
}
