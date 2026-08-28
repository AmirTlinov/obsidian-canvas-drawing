import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { installDevelopment } from "../../scripts/install-dev.mjs";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "canvas-drawing-dev-install-")
  );
  temporaryDirectories.push(directory);
  return directory;
}

async function makeAdvancedCanvas(
  root: string,
  version = "6.5.0"
): Promise<string> {
  const plugin = path.join(root, "advanced-canvas-source");
  await mkdir(plugin, { recursive: true });
  await writeFile(
    path.join(plugin, "manifest.json"),
    `${JSON.stringify({
      id: "advanced-canvas",
      name: "Advanced Canvas",
      version
    })}\n`
  );
  await writeFile(path.join(plugin, "main.js"), "/* fixture */\n");
  return plugin;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    })
  );
});

describe("development installer", () => {
  it("merges prerequisites and remains idempotent without overwriting vault data", async () => {
    const sandbox = await makeTemporaryDirectory();
    const root = path.join(sandbox, "project");
    const vault = path.join(sandbox, "Canvas Drawing Lab");
    const obsidian = path.join(vault, ".obsidian");
    const advancedCanvasSource = await makeAdvancedCanvas(sandbox);
    await mkdir(root);
    await writeFile(
      path.join(root, "manifest.json"),
      '{"id":"canvas-drawing","version":"0.1.0"}\n'
    );
    await mkdir(path.join(vault, "Notes"), { recursive: true });
    await mkdir(obsidian, { recursive: true });
    await writeFile(
      path.join(obsidian, "community-plugins.json"),
      '["existing-plugin"]\n'
    );
    await writeFile(path.join(obsidian, "app.json"), '{"theme":"moonstone"}\n');
    await writeFile(
      path.join(vault, "Notes", "Hypothesis.md"),
      "user hypothesis\n"
    );
    await writeFile(
      path.join(vault, "Canvas Drawing Lab.canvas"),
      '{"nodes":[{"id":"user"}],"edges":[]}\n'
    );

    const first = await installDevelopment({
      root,
      vault,
      advancedCanvasSource
    });
    const second = await installDevelopment({
      root,
      vault,
      advancedCanvasSource
    });

    expect(first.enabled).toEqual([
      "existing-plugin",
      "advanced-canvas",
      "canvas-drawing"
    ]);
    expect(first.createdFixtures).toEqual(["Notes/Mechanism.md"]);
    expect(second.createdFixtures).toEqual([]);
    expect(
      JSON.parse(
        await readFile(path.join(obsidian, "community-plugins.json"), "utf8")
      )
    ).toEqual(["existing-plugin", "advanced-canvas", "canvas-drawing"]);
    expect(await readFile(path.join(obsidian, "app.json"), "utf8")).toBe(
      '{"theme":"moonstone"}\n'
    );
    expect(
      await readFile(path.join(vault, "Notes", "Hypothesis.md"), "utf8")
    ).toBe("user hypothesis\n");
    expect(
      await readFile(
        path.join(vault, "Canvas Drawing Lab.canvas"),
        "utf8"
      )
    ).toBe('{"nodes":[{"id":"user"}],"edges":[]}\n');
    expect(
      await readFile(path.join(vault, "Notes", "Mechanism.md"), "utf8")
    ).toContain("intervention changes");
    const pluginLink = path.join(
      obsidian,
      "plugins",
      "canvas-drawing"
    );
    expect((await lstat(pluginLink)).isSymbolicLink()).toBe(true);
    expect(
      path.resolve(path.dirname(pluginLink), await readlink(pluginLink))
    ).toBe(root);
    expect(
      JSON.parse(
        await readFile(
          path.join(
            obsidian,
            "plugins",
            "advanced-canvas",
            "manifest.json"
          ),
          "utf8"
        )
      )
    ).toMatchObject({ id: "advanced-canvas", version: "6.5.0" });
  });

  it("fails before mutation for incompatible Advanced Canvas", async () => {
    const sandbox = await makeTemporaryDirectory();
    const root = path.join(sandbox, "project");
    const vault = path.join(sandbox, "Canvas Drawing Lab");
    const obsidian = path.join(vault, ".obsidian");
    const advancedCanvasSource = await makeAdvancedCanvas(sandbox, "6.4.0");
    await mkdir(root);
    await writeFile(
      path.join(root, "manifest.json"),
      '{"id":"canvas-drawing","version":"0.1.0"}\n'
    );
    await mkdir(obsidian, { recursive: true });
    await writeFile(
      path.join(obsidian, "community-plugins.json"),
      '["existing-plugin"]\n'
    );

    await expect(
      installDevelopment({ root, vault, advancedCanvasSource })
    ).rejects.toThrow("Advanced Canvas 6.5.0 is required");
    await expect(
      lstat(path.join(obsidian, "plugins", "canvas-drawing"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readFile(path.join(obsidian, "community-plugins.json"), "utf8")
    ).toBe('["existing-plugin"]\n');
  });

  it("asks the developer to provide Advanced Canvas when the lab has none", async () => {
    const sandbox = await makeTemporaryDirectory();
    const root = path.join(sandbox, "project");
    const vault = path.join(sandbox, "Canvas Drawing Lab");
    await mkdir(root);
    await writeFile(
      path.join(root, "manifest.json"),
      '{"id":"canvas-drawing","version":"1.0.0"}\n'
    );

    await expect(
      installDevelopment({ root, vault })
    ).rejects.toThrow("set ADVANCED_CANVAS_PLUGIN_DIR");
    await expect(lstat(vault)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses to install the development link into another vault", async () => {
    const sandbox = await makeTemporaryDirectory();
    const root = path.join(sandbox, "project");
    const vault = path.join(sandbox, "production-vault");
    const advancedCanvasSource = await makeAdvancedCanvas(sandbox);
    await mkdir(root);
    await writeFile(
      path.join(root, "manifest.json"),
      '{"id":"canvas-drawing","version":"0.1.0"}\n'
    );

    await expect(
      installDevelopment({ root, vault, advancedCanvasSource })
    ).rejects.toThrow('restricted to a vault named "Canvas Drawing Lab"');
    await expect(lstat(vault)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
