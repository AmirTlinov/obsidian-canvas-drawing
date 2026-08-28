import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const [manifest, packageJson, versions, main] = await Promise.all([
  readJson("manifest.json"),
  readJson("package.json"),
  readJson("versions.json"),
  readFile(path.join(root, "main.js"), "utf8")
]);

assert(manifest.id === "canvas-drawing", "Unexpected plugin id.");
assert(manifest.name === "Canvas Drawing", "Unexpected plugin name.");
assert(
  manifest.version === packageJson.version,
  "package.json and manifest.json versions differ."
);
assert(
  versions[manifest.version] === manifest.minAppVersion,
  "versions.json does not map the release to minAppVersion."
);
assert(
  process.env.GITHUB_REF_TYPE !== "tag" ||
    process.env.GITHUB_REF_NAME === manifest.version,
  "The Git tag must exactly match the manifest version."
);
assert(manifest.isDesktopOnly === false, "The portable shell must remain enabled.");

const mainBytes = (await stat(path.join(root, "main.js"))).size;
assert(mainBytes <= 8_500_000, "main.js exceeds the 8.5 MB release budget.");
assert(
  !main.includes("sourceMappingURL=data:"),
  "The release main.js contains an inline source map."
);

const sourceFiles = await sourceTypeScriptFiles(path.join(root, "src"));
for (const sourceFile of sourceFiles) {
  const source = await readFile(sourceFile, "utf8");
  assert(
    !/^import(?:\s+type)?[\s\S]*?from\s+["']node:/mu.test(source),
    `${relative(sourceFile)} statically imports a Node module.`
  );
  if (/require\(["'](?:node:|electron)/u.test(source)) {
    assert(
      source.includes("Platform.isDesktop"),
      `${relative(sourceFile)} loads a desktop module without the platform gate.`
    );
  }
}

const environmentSource = await readFile(
  path.join(root, "src/notebook/project-environment.ts"),
  "utf8"
);
for (const removedOwner of [
  "runUv",
  "applyPackageChange",
  "NodeProjectEnvironmentCommandPort"
]) {
  assert(
    !environmentSource.includes(removedOwner),
    `The removed dependency owner ${removedOwner} returned.`
  );
}

console.log(
  `Community release ${manifest.version}: ${String(mainBytes)} byte main.js, portable entry guarded, user-owned Python environment.`
);

async function readJson(file) {
  return JSON.parse(await readFile(path.join(root, file), "utf8"));
}

async function sourceTypeScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await sourceTypeScriptFiles(target));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(target);
    }
  }
  return files;
}

function relative(file) {
  return path.relative(root, file);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
