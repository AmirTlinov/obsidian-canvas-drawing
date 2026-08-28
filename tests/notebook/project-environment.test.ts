import path from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Platform: { isDesktop: true } }));

import {
  ProjectEnvironmentManager,
  kernelNameForProject
} from "../../src/notebook/project-environment";

import type {
  KernelRegistrationPort,
  ProjectEnvironmentFilePort
} from "../../src/notebook/project-environment";

const VAULT = "/vault";

class MemoryFiles implements ProjectEnvironmentFilePort {
  readonly contents = new Map<string, string>();

  exists(filePath: string): Promise<boolean> {
    return Promise.resolve(this.contents.has(path.resolve(filePath)));
  }

  readText(filePath: string): Promise<string> {
    const value = this.contents.get(path.resolve(filePath));
    return value === undefined
      ? Promise.reject(new Error(`Missing fixture file: ${filePath}`))
      : Promise.resolve(value);
  }

  write(filePath: string, contents = ""): void {
    this.contents.set(path.resolve(filePath), contents);
  }
}

function readyProject(files: MemoryFiles, root = "/vault/Research"): void {
  files.write(path.join(root, "pyproject.toml"), "[project]\nname='research'\n");
  files.write(path.join(root, "uv.lock"), "locked-dependencies");
  files.write(path.join(root, ".venv", "bin", "python"), "python");
}

describe("ProjectEnvironmentManager", () => {
  it("connects a user-owned environment without changing its files", async () => {
    const files = new MemoryFiles();
    readyProject(files);
    const register = vi.fn<KernelRegistrationPort["register"]>(
      () => Promise.resolve()
    );
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: { register }
    });
    const before = new Map(files.contents);

    const environment = await manager.connect("Research/Study.ipynb");

    expect(environment.projectRoot).toBe("/vault/Research");
    expect(environment.pythonPath).toBe("/vault/Research/.venv/bin/python");
    expect(environment.kernelName).toBe(
      kernelNameForProject("/vault/Research")
    );
    expect(environment.kernelName).toMatch(/^canvas-research-[a-f0-9]{12}$/);
    expect(environment.lockHash).toMatch(/^[a-f0-9]{64}$/);
    expect(register).toHaveBeenCalledWith(environment);
    expect(files.contents).toEqual(before);
  });

  it("uses the nearest existing project ancestor", async () => {
    const files = new MemoryFiles();
    readyProject(files);
    const register = vi.fn<KernelRegistrationPort["register"]>(
      () => Promise.resolve()
    );
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: { register }
    });

    const result = await manager.connect(
      "/vault/Research/Experiments/Study.ipynb"
    );

    expect(result.projectRoot).toBe("/vault/Research");
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("refreshes lock identity without running a command", async () => {
    const files = new MemoryFiles();
    readyProject(files);
    const register = vi.fn<KernelRegistrationPort["register"]>(
      () => Promise.resolve()
    );
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: { register }
    });

    const first = await manager.refresh("Research/Study.ipynb");
    files.write("/vault/Research/uv.lock", "new-user-lock");
    const second = await manager.refresh("Research/Study.ipynb");

    expect(second.lockHash).not.toBe(first.lockHash);
    expect(register).not.toHaveBeenCalled();
  });

  it("explains that the user must prepare missing files", async () => {
    const files = new MemoryFiles();
    const register = vi.fn<KernelRegistrationPort["register"]>();
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: { register }
    });

    await expect(manager.connect("Research/Study.ipynb")).rejects.toMatchObject({
      code: "environment_missing"
    });
    await expect(manager.connect("Research/Study.ipynb")).rejects.toThrow(
      "Prepare pyproject.toml, uv.lock and .venv yourself"
    );
    expect(register).not.toHaveBeenCalled();
  });

  it("rejects paths outside the vault", async () => {
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files: new MemoryFiles(),
      kernels: { register: vi.fn() }
    });

    await expect(manager.inspect("/tmp/escape.ipynb")).rejects.toMatchObject({
      code: "invalid_notebook_path"
    });
  });

  it("treats an orphan uv.lock as an invalid project", async () => {
    const files = new MemoryFiles();
    files.write("/vault/Research/uv.lock", "orphan");
    const register = vi.fn<KernelRegistrationPort["register"]>();
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: { register }
    });

    await expect(manager.connect("Research/Study.ipynb")).rejects.toMatchObject({
      code: "invalid_project"
    });
    expect(register).not.toHaveBeenCalled();
  });

  it("turns kernel registration failure into a precise boundary", async () => {
    const files = new MemoryFiles();
    readyProject(files);
    const manager = new ProjectEnvironmentManager({
      vaultRoot: VAULT,
      files,
      kernels: {
        register: vi.fn(() => Promise.reject(new Error("ipykernel missing")))
      }
    });

    await expect(manager.connect("Research/Study.ipynb")).rejects.toMatchObject({
      code: "kernel_registration_failed"
    });
  });
});
