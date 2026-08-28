import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { installProduction } from "../../scripts/install-production.mjs";
import {
  RELEASE_FILES,
  listArchiveEntries,
  packageRelease,
  sha256
} from "../../scripts/package-release.mjs";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "canvas-drawing-release-")
  );
  temporaryDirectories.push(directory);
  return directory;
}

async function makeRelease(): Promise<{
  root: string;
  source: Readonly<Record<string, string>>;
}> {
  const sandbox = await makeTemporaryDirectory();
  const root = path.join(sandbox, "project");
  const source = {
    "main.js": "console.log('verified release');\n",
    "manifest.json": `${JSON.stringify({
      id: "canvas-drawing",
      name: "Canvas Drawing",
      version: "0.1.0",
      minAppVersion: "1.12.7"
    })}\n`,
    "styles.css": ".canvas-drawing-plane { pointer-events: none; }\n"
  };
  await mkdir(root);
  await Promise.all(
    Object.entries(source).map(async ([file, contents]) => {
      await mkdir(path.dirname(path.join(root, file)), {
        recursive: true
      });
      await writeFile(path.join(root, file), contents);
    })
  );
  await packageRelease({ root });
  return { root, source };
}

async function makeVault(
  root: string,
  {
    communityPlugins = ["existing-plugin", "advanced-canvas"],
    advancedCanvasVersion = "6.5.0"
  }: {
    readonly communityPlugins?: unknown;
    readonly advancedCanvasVersion?: string;
  } = {}
): Promise<{ vault: string; existingPlugin: string; communityPath: string }> {
  const vault = path.join(path.dirname(root), "vault");
  const obsidian = path.join(vault, ".obsidian");
  const plugins = path.join(obsidian, "plugins");
  const advancedCanvas = path.join(plugins, "advanced-canvas");
  const existingPlugin = path.join(plugins, "canvas-drawing");
  const communityPath = path.join(obsidian, "community-plugins.json");
  await mkdir(advancedCanvas, { recursive: true });
  await mkdir(existingPlugin);
  await writeFile(
    path.join(advancedCanvas, "manifest.json"),
    `${JSON.stringify({
      id: "advanced-canvas",
      version: advancedCanvasVersion
    })}\n`
  );
  await writeFile(
    communityPath,
    `${JSON.stringify(communityPlugins, null, 2)}\n`
  );
  await writeFile(path.join(existingPlugin, "old.txt"), "previous plugin\n");
  await writeFile(
    path.join(existingPlugin, "data.json"),
    '{"runtimeHost":{"hostId":"stable-mac"}}\n'
  );
  return { vault, existingPlugin, communityPath };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    })
  );
});

describe("release package", () => {
  it("records the exact archive and per-file SHA-256 values", async () => {
    const { root, source } = await makeRelease();
    const receipt = JSON.parse(
      await readFile(path.join(root, "release", "receipt.json"), "utf8")
    ) as {
      readonly archive: string;
      readonly bytes: number;
      readonly sha256: string;
      readonly files: readonly string[];
      readonly fileSha256: Readonly<Record<string, string>>;
    };
    const archive = path.join(root, receipt.archive);
    const archiveBytes = await readFile(archive);

    expect(receipt.files).toEqual(RELEASE_FILES);
    expect(listArchiveEntries(archive).sort()).toEqual(
      [...RELEASE_FILES].sort()
    );
    expect(receipt.bytes).toBe(archiveBytes.byteLength);
    expect(receipt.sha256).toBe(sha256(archiveBytes));
    for (const file of RELEASE_FILES) {
      expect(receipt.fileSha256[file]).toBe(
        sha256(Buffer.from(source[file] ?? "", "utf8"))
      );
    }
  });
});

describe("production installer", () => {
  it("installs only the verified archive and backs up the prior plugin", async () => {
    const { root, source } = await makeRelease();
    const { vault, existingPlugin, communityPath } = await makeVault(root);
    const directoryBefore = await stat(existingPlugin);

    const result = await installProduction({
      root,
      vault,
      confirm: true,
      isObsidianRunning: () => false
    });

    expect(result.installed).toBe(existingPlugin);
    expect((await stat(existingPlugin)).ino).toBe(directoryBefore.ino);
    expect(result.backup).not.toBeNull();
    expect(await readdir(existingPlugin)).toEqual([
      "data.json",
      "main.js",
      "manifest.json",
      "styles.css"
    ]);
    for (const file of RELEASE_FILES) {
      expect(await readFile(path.join(existingPlugin, file), "utf8")).toBe(
        source[file]
      );
    }
    expect(result.settingsPreserved).toBe(true);
    expect(await readFile(path.join(existingPlugin, "data.json"), "utf8")).toBe(
      '{"runtimeHost":{"hostId":"stable-mac"}}\n'
    );
    expect(
      await readFile(path.join(result.backup ?? "", "old.txt"), "utf8")
    ).toBe("previous plugin\n");
    expect(JSON.parse(await readFile(communityPath, "utf8"))).toEqual([
      "existing-plugin",
      "advanced-canvas",
      "canvas-drawing"
    ]);
  });

  it("rejects a corrupt archive before changing the installed plugin", async () => {
    const { root } = await makeRelease();
    const { vault, existingPlugin, communityPath } = await makeVault(root);
    const receipt = JSON.parse(
      await readFile(path.join(root, "release", "receipt.json"), "utf8")
    ) as { readonly archive: string };
    await appendFile(path.join(root, receipt.archive), "corruption");
    const communityBefore = await readFile(communityPath, "utf8");

    await expect(
      installProduction({
        root,
        vault,
        confirm: true,
        isObsidianRunning: () => false
      })
    ).rejects.toThrow("SHA-256 integrity verification");
    expect(await readFile(path.join(existingPlugin, "old.txt"), "utf8")).toBe(
      "previous plugin\n"
    );
    expect(await readFile(communityPath, "utf8")).toBe(communityBefore);
  });

  it("restores the existing directory when an in-place file switch fails", async () => {
    const { root } = await makeRelease();
    const { vault, existingPlugin, communityPath } = await makeVault(root);
    const directoryBefore = await stat(existingPlugin);
    const blockingTarget = path.join(existingPlugin, "main.js");
    await mkdir(blockingTarget);
    await writeFile(path.join(blockingTarget, "owner.txt"), "old runtime\n");
    const communityBefore = await readFile(communityPath, "utf8");

    await expect(
      installProduction({
        root,
        vault,
        confirm: true,
        isObsidianRunning: () => false
      })
    ).rejects.toThrow();

    expect((await stat(existingPlugin)).ino).toBe(directoryBefore.ino);
    expect(await readFile(path.join(existingPlugin, "old.txt"), "utf8")).toBe(
      "previous plugin\n"
    );
    expect(await readFile(path.join(blockingTarget, "owner.txt"), "utf8")).toBe(
      "old runtime\n"
    );
    expect(await readFile(communityPath, "utf8")).toBe(communityBefore);
  });

  it.each([
    {
      name: "invalid community plugin registry",
      setup: { communityPlugins: { "advanced-canvas": true } },
      message: "must contain an array of plugin IDs"
    },
    {
      name: "incompatible Advanced Canvas",
      setup: { advancedCanvasVersion: "6.4.0" },
      message: "Advanced Canvas 6.5.0 is required"
    }
  ])("rejects $name before switching the plugin", async ({ setup, message }) => {
    const { root } = await makeRelease();
    const { vault, existingPlugin, communityPath } = await makeVault(
      root,
      setup
    );
    const communityBefore = await readFile(communityPath, "utf8");

    await expect(
      installProduction({
        root,
        vault,
        confirm: true,
        isObsidianRunning: () => false
      })
    ).rejects.toThrow(message);
    expect(await readFile(path.join(existingPlugin, "old.txt"), "utf8")).toBe(
      "previous plugin\n"
    );
    expect(await readFile(communityPath, "utf8")).toBe(communityBefore);
  });

  it("refuses to replace a production plugin while Obsidian is running", async () => {
    const { root } = await makeRelease();
    const { vault, existingPlugin } = await makeVault(root);

    await expect(
      installProduction({
        root,
        vault,
        confirm: true,
        isObsidianRunning: () => true
      })
    ).rejects.toThrow(/Quit Obsidian/u);
    expect(await readdir(existingPlugin)).toEqual(["data.json", "old.txt"]);
  });
});
