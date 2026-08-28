import { Platform } from "obsidian";

import { ProjectEnvironmentError } from "./project-environment-contract";
import { createResearchCommandEnvironment } from "./research-command-environment";

import type {
  ProjectEnvironmentIdentity,
  ProjectEnvironmentStatus
} from "./project-environment-contract";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      childProcess: require("node:child_process") as typeof import("node:child_process"),
      crypto: require("node:crypto") as typeof import("node:crypto"),
      files: require("node:fs/promises") as typeof import("node:fs/promises"),
      path: require("node:path") as typeof import("node:path"),
      util: require("node:util") as typeof import("node:util")
    }
  : null;
if (nodeModules === null) {
  throw new Error("The local Python environment is available on desktop only.");
}
const { execFile } = nodeModules.childProcess;
const { createHash } = nodeModules.crypto;
const { access, readFile } = nodeModules.files;
const { path } = nodeModules;
const { promisify } = nodeModules.util;

const execFileAsync = promisify(execFile);

export interface ProjectEnvironmentFilePort {
  exists(filePath: string): Promise<boolean>;
  readText(filePath: string): Promise<string>;
}

export interface KernelRegistrationPort {
  register(environment: ProjectEnvironmentIdentity): Promise<void>;
}

export interface ProjectEnvironmentManagerOptions {
  readonly vaultRoot: string;
  readonly files?: ProjectEnvironmentFilePort;
  readonly kernels?: KernelRegistrationPort;
}

/**
 * Connects notebooks to a Python environment prepared by the user. The plugin
 * reads pyproject.toml, uv.lock and .venv; it never creates, synchronizes or
 * changes that environment.
 */
export class ProjectEnvironmentManager {
  private readonly vaultRoot: string;
  private readonly files: ProjectEnvironmentFilePort;
  private readonly kernels: KernelRegistrationPort;
  private readonly queues = new Map<string, Promise<void>>();

  constructor(options: ProjectEnvironmentManagerOptions) {
    if (!path.isAbsolute(options.vaultRoot)) {
      throw new ProjectEnvironmentError(
        "invalid_notebook_path",
        "The Obsidian vault root must be an absolute path."
      );
    }
    this.vaultRoot = path.resolve(options.vaultRoot);
    this.files = options.files ?? new NodeProjectEnvironmentFilePort();
    this.kernels = options.kernels ?? new NodeKernelRegistrationPort();
  }

  async inspect(notebookPath: string): Promise<ProjectEnvironmentStatus> {
    const absoluteNotebookPath = this.resolveNotebookPath(notebookPath);
    const projectRoot = await this.findProjectRoot(absoluteNotebookPath);
    return this.inspectRoot(projectRoot);
  }

  async connect(notebookPath: string): Promise<ProjectEnvironmentIdentity> {
    const environment = this.requireReady(await this.inspect(notebookPath));
    return this.exclusive(environment.projectRoot, async () => {
      try {
        await this.kernels.register(environment);
      } catch (error) {
        throw new ProjectEnvironmentError(
          "kernel_registration_failed",
          `Canvas Drawing could not register the user-owned Python environment at ${environment.projectRoot} with Jupyter.`,
          { cause: error }
        );
      }
      return this.requireReady(await this.inspect(notebookPath));
    });
  }

  async refresh(notebookPath: string): Promise<ProjectEnvironmentIdentity> {
    return this.requireReady(await this.inspect(notebookPath));
  }

  resolveNotebookPath(notebookPath: string): string {
    const absolute = path.isAbsolute(notebookPath)
      ? path.resolve(notebookPath)
      : path.resolve(this.vaultRoot, notebookPath);
    if (
      !coversPath(this.vaultRoot, absolute) ||
      path.extname(absolute) !== ".ipynb"
    ) {
      throw new ProjectEnvironmentError(
        "invalid_notebook_path",
        "Notebook paths must point to an .ipynb file inside the vault."
      );
    }
    return absolute;
  }

  private async inspectRoot(
    projectRoot: string
  ): Promise<ProjectEnvironmentStatus> {
    const pyprojectPath = path.join(projectRoot, "pyproject.toml");
    const lockPath = path.join(projectRoot, "uv.lock");
    const pythonPath = path.join(projectRoot, ".venv", "bin", "python");
    const kernelName = kernelNameForProject(projectRoot);
    const kernelDisplayName = `Canvas Research (${path.basename(projectRoot)})`;
    const [hasPyproject, hasLock, hasPython] = await Promise.all([
      this.files.exists(pyprojectPath),
      this.files.exists(lockPath),
      this.files.exists(pythonPath)
    ]);

    if (hasLock && !hasPyproject) {
      throw new ProjectEnvironmentError(
        "invalid_project",
        `The research folder ${projectRoot} has uv.lock but no pyproject.toml.`
      );
    }

    const ready = hasPyproject && hasLock && hasPython;
    const lockHash = hasLock
      ? sha256(await this.files.readText(lockPath))
      : undefined;
    return {
      projectRoot,
      pyprojectPath,
      lockPath,
      pythonPath,
      kernelName,
      kernelDisplayName,
      ready,
      ...(lockHash === undefined ? {} : { lockHash })
    };
  }

  private async findProjectRoot(notebookPath: string): Promise<string> {
    let current = path.dirname(notebookPath);
    while (coversPath(this.vaultRoot, current)) {
      const [hasPyproject, hasLock] = await Promise.all([
        this.files.exists(path.join(current, "pyproject.toml")),
        this.files.exists(path.join(current, "uv.lock"))
      ]);
      if (hasPyproject || hasLock) {
        return current;
      }
      if (current === this.vaultRoot) {
        break;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
    return path.dirname(notebookPath);
  }

  private requireReady(
    status: ProjectEnvironmentStatus
  ): ProjectEnvironmentIdentity {
    if (!status.ready || status.lockHash === undefined) {
      throw new ProjectEnvironmentError(
        "environment_missing",
        `Python is not ready for ${status.projectRoot}. Prepare pyproject.toml, uv.lock and .venv yourself, including ipykernel and ipywidgets, then connect again.`
      );
    }
    return {
      projectRoot: status.projectRoot,
      pyprojectPath: status.pyprojectPath,
      lockPath: status.lockPath,
      pythonPath: status.pythonPath,
      kernelName: status.kernelName,
      kernelDisplayName: status.kernelDisplayName,
      lockHash: status.lockHash
    };
  }

  private async exclusive<T>(
    projectRoot: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.queues.get(projectRoot) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => current);
    this.queues.set(projectRoot, queued);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.queues.get(projectRoot) === queued) {
        this.queues.delete(projectRoot);
      }
    }
  }
}

class NodeProjectEnvironmentFilePort
  implements ProjectEnvironmentFilePort
{
  async exists(filePath: string): Promise<boolean> {
    try {
      await access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async readText(filePath: string): Promise<string> {
    return readFile(filePath, "utf8");
  }
}

export class NodeKernelRegistrationPort implements KernelRegistrationPort {
  async register(environment: ProjectEnvironmentIdentity): Promise<void> {
    await execFileAsync(
      environment.pythonPath,
      [
        "-m",
        "ipykernel",
        "install",
        "--user",
        "--name",
        environment.kernelName,
        "--display-name",
        environment.kernelDisplayName
      ],
      {
        cwd: environment.projectRoot,
        encoding: "utf8",
        env: createResearchCommandEnvironment(),
        maxBuffer: 8 * 1024 * 1024
      }
    );
  }
}

export function kernelNameForProject(projectRoot: string): string {
  return `canvas-research-${sha256(path.resolve(projectRoot)).slice(0, 12)}`;
}

function coversPath(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
