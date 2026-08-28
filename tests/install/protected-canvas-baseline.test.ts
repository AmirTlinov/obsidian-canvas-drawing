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

import {
  PROTECTED_CANVAS_BASELINE_FORMAT,
  assertProtectedCanvasBaseline,
  assertProtectedCanvasExactBytes,
  assertProtectedCanvasExactBytesFromFile,
  assertProtectedCanvasQuietWindow,
  captureProtectedCanvasBaseline,
  readProtectedCanvasBaseline,
  resolveProtectedCanvasBaselineOutput
} from "../../scripts/protected-canvas-baseline.mjs";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

describe("protected production Canvas baseline", () => {
  it("captures exact recovery bytes and detects protected Canvas drift", async () => {
    const vaultRoot = await makeTemporaryDirectory(
      "canvas-drawing-baseline-"
    );
    await mkdir(path.join(vaultRoot, ".obsidian"));
    await mkdir(path.join(vaultRoot, "Research"));
    const protectedContents = '{"nodes":[],"edges":[]}\r\n';
    await writeFile(
      path.join(vaultRoot, "Research", "Mechanism.canvas"),
      protectedContents
    );
    await writeFile(
      path.join(vaultRoot, "Canvas Drawing Proof.canvas"),
      '{"owned":true}'
    );

    const baseline = await captureProtectedCanvasBaseline({
      vaultRoot,
      excluded: ["Canvas Drawing Proof.canvas"]
    });
    expect(baseline.canvases).toEqual({
      "Research/Mechanism.canvas": {
        sha256:
          "4d74c73ed8190f8b2b380444594b199fbf37fce5f8bf9c5212ea1efc25ba0c15",
        bytes: Buffer.byteLength(protectedContents),
        contentsBase64: Buffer.from(protectedContents).toString("base64")
      }
    });
    await expect(
      assertProtectedCanvasBaseline(baseline, {
        vaultRoot,
        excluded: ["Canvas Drawing Proof.canvas"]
      })
    ).resolves.toEqual({
      "Research/Mechanism.canvas":
        baseline.canvases["Research/Mechanism.canvas"]?.sha256
    });
    await expect(
      assertProtectedCanvasExactBytes(baseline, {
        vaultRoot,
        excluded: ["Canvas Drawing Proof.canvas"]
      })
    ).resolves.toEqual({
      "Research/Mechanism.canvas":
        baseline.canvases["Research/Mechanism.canvas"]?.sha256
    });
    expect(
      Buffer.from(
        baseline.canvases["Research/Mechanism.canvas"]?.contentsBase64 ?? "",
        "base64"
      )
    ).toEqual(Buffer.from(protectedContents));

    await writeFile(
      path.join(vaultRoot, "Research", "Mechanism.canvas"),
      '{"nodes":[],"edges":[],"metadata":{"canvas-drawing":{"schema":1,"elements":[]}}}'
    );
    await expect(
      assertProtectedCanvasBaseline(baseline, {
        vaultRoot,
        excluded: ["Canvas Drawing Proof.canvas"]
      })
    ).rejects.toThrow(/Research\/Mechanism\.canvas/u);
  });

  it("round-trips a validated baseline receipt", async () => {
    const root = await makeTemporaryDirectory(
      "canvas-drawing-baseline-receipt-"
    );
    const vaultRoot = path.join(root, "Vault");
    const receipt = path.join(root, "baseline.json");
    await mkdir(path.join(vaultRoot, ".obsidian"), { recursive: true });
    const baseline = await captureProtectedCanvasBaseline({ vaultRoot });
    await writeFile(receipt, `${JSON.stringify(baseline, null, 2)}\n`);

    await expect(readProtectedCanvasBaseline(receipt)).resolves.toEqual(
      baseline
    );
    await expect(
      assertProtectedCanvasExactBytesFromFile({
        baselinePath: receipt,
        vaultRoot
      })
    ).resolves.toEqual({});
    expect(await readFile(receipt, "utf8")).toContain(
      PROTECTED_CANVAS_BASELINE_FORMAT
    );
  });

  it("rejects a v1 hash-only receipt and recovery bytes that do not match their digest", async () => {
    const root = await makeTemporaryDirectory(
      "canvas-drawing-baseline-invalid-"
    );
    const vaultRoot = path.join(root, "Vault");
    const receipt = path.join(root, "baseline.json");
    await mkdir(path.join(vaultRoot, ".obsidian"), { recursive: true });
    await writeFile(path.join(vaultRoot, "Protected.canvas"), "exact bytes\n");
    const baseline = await captureProtectedCanvasBaseline({ vaultRoot });

    await writeFile(
      receipt,
      `${JSON.stringify({
        ...baseline,
        format: "canvas-drawing-protected-baseline/v1",
        canvases: { "Protected.canvas": baseline.canvases["Protected.canvas"]?.sha256 }
      })}\n`
    );
    await expect(readProtectedCanvasBaseline(receipt)).rejects.toThrow(
      /baseline is invalid/u
    );

    await writeFile(
      receipt,
      `${JSON.stringify({
        ...baseline,
        canvases: {
          "Protected.canvas": {
            ...baseline.canvases["Protected.canvas"],
            contentsBase64: Buffer.from("different bytes\n").toString("base64")
          }
        }
      })}\n`
    );
    await expect(readProtectedCanvasBaseline(receipt)).rejects.toThrow(
      /baseline is invalid/u
    );
  });

  it("requires an unchanged bounded window before live production mutation", async () => {
    const vaultRoot = await makeTemporaryDirectory(
      "canvas-drawing-baseline-quiet-"
    );
    await mkdir(path.join(vaultRoot, ".obsidian"));
    await writeFile(path.join(vaultRoot, "Protected.canvas"), "stable\n");
    const baseline = await captureProtectedCanvasBaseline({ vaultRoot });

    await expect(
      assertProtectedCanvasQuietWindow(baseline, {
        vaultRoot,
        quietMs: 1
      })
    ).resolves.toMatchObject({
      durationMs: 1,
      unchanged: true,
      canvases: {
        "Protected.canvas":
          baseline.canvases["Protected.canvas"]?.sha256
      }
    });
  });

  it("rejects in-vault output names beginning with dots and symlinked parents", async () => {
    const root = await makeTemporaryDirectory(
      "canvas-drawing-baseline-output-"
    );
    const vaultRoot = path.join(root, "Vault");
    const outside = path.join(root, "Outside");
    await mkdir(path.join(vaultRoot, ".obsidian"), { recursive: true });
    await mkdir(outside);

    await expect(
      resolveProtectedCanvasBaselineOutput({
        vaultRoot,
        output: path.join(vaultRoot, "..baseline.json")
      })
    ).rejects.toThrow(/outside the vault/u);

    const disguisedParent = path.join(outside, "disguised-parent");
    await symlink(vaultRoot, disguisedParent, "dir");
    await expect(
      resolveProtectedCanvasBaselineOutput({
        vaultRoot,
        output: path.join(disguisedParent, "baseline.json")
      })
    ).rejects.toThrow(/outside the vault/u);

    await expect(
      resolveProtectedCanvasBaselineOutput({
        vaultRoot,
        output: path.join(outside, "..baseline.json")
      })
    ).resolves.toEqual({
      vaultRoot: await realpath(vaultRoot),
      output: path.join(await realpath(outside), "..baseline.json")
    });
  });

  it("rejects symlinked Canvas files instead of silently omitting them", async () => {
    const root = await makeTemporaryDirectory(
      "canvas-drawing-baseline-symlink-"
    );
    const vaultRoot = path.join(root, "Vault");
    const externalCanvas = path.join(root, "External.canvas");
    await mkdir(path.join(vaultRoot, ".obsidian"), { recursive: true });
    await writeFile(externalCanvas, '{"nodes":[],"edges":[]}');
    await symlink(
      externalCanvas,
      path.join(vaultRoot, "Linked.canvas"),
      "file"
    );

    await expect(
      captureProtectedCanvasBaseline({ vaultRoot })
    ).rejects.toThrow(/symbolic link/u);
  });
});
