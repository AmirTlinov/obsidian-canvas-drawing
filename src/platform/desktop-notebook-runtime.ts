import { FileSystemAdapter, type App } from "obsidian";

import { JupyterServerCoordinator } from "../notebook/jupyter-server";
import { ProjectEnvironmentManager } from "../notebook/project-environment";

import type { NotebookRuntimeHost } from "../notebook/runtime-host";

export function createDesktopNotebookRuntimeHost(
  app: App
): NotebookRuntimeHost {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) {
    throw new Error("The desktop notebook runtime needs a filesystem vault.");
  }
  const vaultRoot = adapter.getBasePath();
  const server = new JupyterServerCoordinator({
    vaultRoot,
    secretStore: app.secretStorage
  });
  const environments = new ProjectEnvironmentManager({ vaultRoot });
  return {
    vaultRoot,
    server,
    environments,
    createServerSettings: (_server, defaults) => defaults
  };
}
