import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { packageRelease } from "../../scripts/package-release.mjs";
import {
  assertLiveVaultIdentity,
  verifyInstalledBuild
} from "../../scripts/verify-production.mjs";

const temporaryDirectories: string[] = [];
async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "canvas-drawing-production-proof-")
  );
  temporaryDirectories.push(directory);
  return directory;
}

async function makeInstalledRelease(): Promise<{
  root: string;
  vaultRoot: string;
  receiptPath: string;
  installedDirectory: string;
}> {
  const sandbox = await makeTemporaryDirectory();
  const root = path.join(sandbox, "project");
  const vaultRoot = path.join(sandbox, "Production Vault");
  const installedDirectory = path.join(
    vaultRoot,
    ".obsidian",
    "plugins",
    "canvas-drawing"
  );
  const files = {
    "main.js": "console.log('bound build');\n",
    "manifest.json": `${JSON.stringify({
      id: "canvas-drawing",
      name: "Canvas Drawing",
      version: "0.1.0",
      minAppVersion: "1.12.7"
    })}\n`,
    "styles.css": ".canvas-drawing-plane { pointer-events: none; }\n"
  };
  await mkdir(root);
  await mkdir(installedDirectory, { recursive: true });
  await Promise.all(
    Object.entries(files).flatMap(([file, contents]) => [
      mkdir(path.dirname(path.join(root, file)), { recursive: true }).then(
        () => writeFile(path.join(root, file), contents)
      ),
      mkdir(path.dirname(path.join(installedDirectory, file)), {
        recursive: true
      }).then(() =>
        writeFile(path.join(installedDirectory, file), contents)
      )
    ])
  );
  await packageRelease({ root });
  return {
    root,
    vaultRoot,
    receiptPath: path.join(root, "release", "receipt.json"),
    installedDirectory
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

describe("production proof boundary", () => {
  it("binds the CLI vault name and canonical filesystem path", async () => {
    const root = await makeTemporaryDirectory();
    const vaultRoot = path.join(root, "Production Vault");
    const alias = path.join(root, "Vault Alias");
    const other = path.join(root, "Other Vault");
    await mkdir(vaultRoot);
    await mkdir(other);
    await symlink(vaultRoot, alias, "dir");

    await expect(
      assertLiveVaultIdentity({
        expectedVaultRoot: vaultRoot,
        expectedVaultName: "Production Vault",
        identity: {
          name: "Production Vault",
          basePath: alias
        }
      })
    ).resolves.toEqual({
      name: "Production Vault",
      basePath: await realpath(vaultRoot)
    });
    await expect(
      assertLiveVaultIdentity({
        expectedVaultRoot: vaultRoot,
        expectedVaultName: "Production Vault",
        identity: {
          name: "Production Vault",
          basePath: other
        }
      })
    ).rejects.toThrow(/does not match/u);
  });

  it("binds the installed plugin bytes to the verified release archive", async () => {
    const fixture = await makeInstalledRelease();
    const verified = await verifyInstalledBuild({
      vaultRoot: fixture.vaultRoot,
      releaseReceiptPath: fixture.receiptPath
    });
    const receipt = JSON.parse(
      await readFile(fixture.receiptPath, "utf8")
    ) as { readonly sha256: string };

    expect(verified).toMatchObject({
      archiveSha256: receipt.sha256,
      version: "0.1.0",
      installedDirectory: path.join(
        await realpath(fixture.vaultRoot),
        ".obsidian",
        "plugins",
        "canvas-drawing"
      )
    });

    await writeFile(
      path.join(fixture.installedDirectory, "main.js"),
      "console.log('different build');\n"
    );
    await expect(
      verifyInstalledBuild({
        vaultRoot: fixture.vaultRoot,
        releaseReceiptPath: fixture.receiptPath
      })
    ).rejects.toThrow(/does not match the packaged build/u);
  });
});
