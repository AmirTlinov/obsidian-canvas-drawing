import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Platform: { isDesktop: true } }));

import { NodeJupyterProcessPort } from "../../src/notebook/jupyter-server";
import { NodeKernelRegistrationPort } from "../../src/notebook/project-environment";
import { createResearchCommandEnvironment } from "../../src/notebook/research-command-environment";

describe("research command environment", () => {
  it("restores conventional macOS user-local and Homebrew command paths", () => {
    const environment = createResearchCommandEnvironment({
      inheritedEnvironment: {
        PATH: "/usr/bin:/bin:/usr/local/bin",
        OBSIDIAN_ENV: "preserved"
      },
      overrides: { JUPYTER_TOKEN: "secret" },
      homeDirectory: "/Users/researcher",
      platform: "darwin"
    });

    expect(environment).toMatchObject({
      OBSIDIAN_ENV: "preserved",
      JUPYTER_TOKEN: "secret",
      PATH: [
        "/Users/researcher/.local/bin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin"
      ].join(":")
    });
  });

  it("keeps the native executable path key and delimiter on Windows", () => {
    const environment = createResearchCommandEnvironment({
      inheritedEnvironment: {
        Path: "C:\\Windows\\System32;C:\\Tools"
      },
      homeDirectory: "C:\\Users\\Researcher",
      platform: "win32"
    });

    expect(environment.Path).toBe(
      "C:\\Users\\Researcher\\.local\\bin;C:\\Windows\\System32;C:\\Tools"
    );
    expect(environment.PATH).toBeUndefined();
  });
});

const posixIt = process.platform === "win32" ? it.skip : it;

describe("Node research command ports", () => {
  let temporaryRoot: string | undefined;
  let previousHome: string | undefined;
  let previousPath: string | undefined;

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(
      path.join(os.tmpdir(), "canvas-research-command-")
    );
    previousHome = process.env.HOME;
    previousPath = process.env.PATH;
    process.env.HOME = path.join(temporaryRoot, "home");
    process.env.PATH = "/usr/bin:/bin";

    const executableDirectory = path.join(
      process.env.HOME,
      ".local",
      "bin"
    );
    await mkdir(executableDirectory, { recursive: true });
    const executablePath = path.join(
      executableDirectory,
      "canvas-research-path-probe"
    );
    await writeFile(
      executablePath,
      "#!/bin/sh\nprintf '%s' \"${PROBE_VALUE:-resolved}\" > \"$1\"\n",
      "utf8"
    );
    await chmod(executablePath, 0o755);
  });

  afterEach(async () => {
    restoreEnvironmentVariable("HOME", previousHome);
    restoreEnvironmentVariable("PATH", previousPath);
    if (temporaryRoot !== undefined) {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  posixIt("is shared by Jupyter commands and kernel registration", async () => {
    if (temporaryRoot === undefined) {
      throw new Error("The command environment fixture was not initialized.");
    }
    const jupyterRunMarker = path.join(temporaryRoot, "jupyter-run.txt");
    const jupyterSpawnMarker = path.join(temporaryRoot, "jupyter-spawn.txt");
    const kernelMarker = path.join(temporaryRoot, "kernel-register.txt");
    const jupyter = new NodeJupyterProcessPort();
    const kernels = new NodeKernelRegistrationPort();
    const pythonPath = path.join(temporaryRoot, "project-python");
    await writeFile(
      pythonPath,
      `#!/bin/sh\nprintf '%s' "$*" > "${kernelMarker}"\n`,
      "utf8"
    );
    await chmod(pythonPath, 0o755);

    const runResult = await jupyter.run(
      "canvas-research-path-probe",
      [jupyterRunMarker],
      { cwd: temporaryRoot }
    );
    const spawned = jupyter.spawn(
      "canvas-research-path-probe",
      [jupyterSpawnMarker],
      {
        cwd: temporaryRoot,
        environment: { PROBE_VALUE: "spawned" }
      }
    );
    const spawnResult = await spawned.exited;
    await kernels.register({
      projectRoot: temporaryRoot,
      pyprojectPath: path.join(temporaryRoot, "pyproject.toml"),
      lockPath: path.join(temporaryRoot, "uv.lock"),
      pythonPath,
      kernelName: "canvas-research-test",
      kernelDisplayName: "Canvas Research (test)",
      lockHash: "lock"
    });

    expect(runResult.exitCode).toBe(0);
    expect(spawnResult).toEqual({ exitCode: 0, signal: null });
    await expect(readFile(jupyterRunMarker, "utf8")).resolves.toBe("resolved");
    await expect(readFile(jupyterSpawnMarker, "utf8")).resolves.toBe("spawned");
    await expect(readFile(kernelMarker, "utf8")).resolves.toBe(
      "-m ipykernel install --user --name canvas-research-test --display-name Canvas Research (test)"
    );
  });
});

function restoreEnvironmentVariable(
  key: "HOME" | "PATH",
  value: string | undefined
): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, key);
  } else {
    process.env[key] = value;
  }
}
