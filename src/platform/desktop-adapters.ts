import { FileSystemAdapter, Platform, type App } from "obsidian";

import { CodexAppServerClient } from "../agent/codex-app-server-client";

import type { CodexClient } from "../agent/codex-app-server-client";
import type { WorkspaceAgentFileHost } from "../agent/workspace-agent-feature";

declare const require: NodeJS.Require;

const desktopModules = Platform.isDesktop
  ? {
      electron: require("electron") as typeof import("electron"),
      files: require("node:fs/promises") as typeof import("node:fs/promises"),
      os: require("node:os") as typeof import("node:os"),
      path: require("node:path") as typeof import("node:path")
    }
  : null;
if (desktopModules === null) {
  throw new Error("Desktop workspace adapters require Obsidian Desktop.");
}
const { shell } = desktopModules.electron;
const { mkdtemp, rm, writeFile } = desktopModules.files;
const { os, path } = desktopModules;

export interface DesktopWorkspaceAdapters {
  readonly codex: CodexClient;
  readonly files: WorkspaceAgentFileHost;
  readonly hostName: string;
  createCodexClient(): CodexClient;
  openExternal(url: string): Promise<void>;
}

/** Node/Electron capabilities used by the otherwise portable workspace UI. */
export function createDesktopWorkspaceAdapters(
  app: App
): DesktopWorkspaceAdapters {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) {
    throw new Error("The desktop vault has no filesystem root.");
  }
  return {
    codex: new CodexAppServerClient(),
    files: new DesktopWorkspaceAgentFiles(adapter.getBasePath()),
    hostName: os.hostname(),
    createCodexClient: () => new CodexAppServerClient(),
    openExternal: async (url) => shell.openExternal(url)
  };
}

class DesktopWorkspaceAgentFiles implements WorkspaceAgentFileHost {
  private directory: Promise<string> | null = null;
  private directoryPath: string | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(readonly workspaceRoot: string) {}

  resolvePath(candidate: string): string {
    return path.resolve(
      path.isAbsolute(candidate)
        ? candidate
        : path.join(this.workspaceRoot, candidate)
    );
  }

  async writeImage(label: string, bytes: Uint8Array): Promise<string> {
    if (this.disposed) {
      throw new Error("The workspace attachment store is closed.");
    }
    const directory = await this.ensureDirectory();
    const suppliedExtension = path.extname(label);
    const extension = suppliedExtension || ".png";
    const stem = suppliedExtension.length === 0
      ? label
      : label.slice(0, -suppliedExtension.length);
    this.sequence += 1;
    const target = path.join(
      directory,
      `${String(Date.now())}-${String(this.sequence)}-${stem}${extension}`
    );
    await writeFile(target, bytes);
    return target;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.directoryPath !== null) {
      void rm(this.directoryPath, { recursive: true, force: true });
    }
  }

  private ensureDirectory(): Promise<string> {
    this.directory ??= mkdtemp(
      path.join(os.tmpdir(), "obsidian-codex-")
    ).then((directory) => {
      if (this.disposed) {
        void rm(directory, { recursive: true, force: true });
      } else {
        this.directoryPath = directory;
      }
      return directory;
    });
    return this.directory;
  }
}
