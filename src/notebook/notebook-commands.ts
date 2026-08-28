import { Notice } from "obsidian";

import type { Plugin } from "obsidian";
import type { NotebookFeatureLoader } from "./notebook-loader";
import type { NotebookSurface } from "./notebook-surface";

type SurfaceAction = (surface: NotebookSurface) => Promise<void>;

/** Registers lightweight command shells; notebook code loads on execution. */
export function registerNotebookCommands(
  plugin: Plugin,
  notebooks: NotebookFeatureLoader
): void {
  plugin.addCommand({
    id: "notebook-new-research-notebook",
    name: "Notebook: New research notebook",
    callback: () => {
      void notebooks.load()
        .then((feature) => feature.createNotebook())
        .catch((error: unknown) => {
          reportCommandFailure("Notebook creation failed.", error);
        });
    }
  });
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-connect-environment",
    "Notebook: Connect Python environment",
    (surface) => surface.prepareEnvironment()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-run-cell",
    "Notebook: Run active cell",
    (surface) => surface.runActiveCell(),
    (surface) => surface.canRunActiveCell()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-run-fresh",
    "Notebook: Run all from a fresh kernel",
    (surface) => surface.runFresh()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-interrupt",
    "Notebook: Interrupt kernel",
    (surface) => surface.interruptKernel()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-restart",
    "Notebook: Restart kernel",
    (surface) => surface.restartKernel()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-trust",
    "Notebook: Trust saved outputs",
    (surface) => surface.trustNotebook()
  );
  addSurfaceCommand(
    plugin,
    notebooks,
    "notebook-stop",
    "Notebook: Stop kernel",
    (surface) => surface.stopRuntime()
  );
  plugin.addCommand({
    id: "notebook-show-status",
    name: "Notebook: Show runtime status",
    callback: () => {
      void notebooks.load().then((feature) => {
        const diagnostics = feature.getDiagnostics();
        new Notice(
          diagnostics.activeNotebook === null
            ? `${String(diagnostics.mountedNotebooks)} notebook views are mounted; none has been focused.`
            : `The active research notebook is ${diagnostics.activeNotebook}.`
        );
      }).catch((error: unknown) => {
        reportCommandFailure("Notebook status is unavailable.", error);
      });
    }
  });
}

function addSurfaceCommand(
  plugin: Plugin,
  notebooks: NotebookFeatureLoader,
  id: string,
  name: string,
  action: SurfaceAction,
  available: (surface: NotebookSurface) => boolean = () => true
): void {
  plugin.addCommand({
    id,
    name,
    checkCallback: (checking) => {
      const surface = notebooks.peek()?.getActiveSurface() ?? null;
      if (surface === null || !available(surface)) {
        return false;
      }
      if (!checking) {
        void action(surface);
      }
      return true;
    }
  });
}

function reportCommandFailure(message: string, error: unknown): void {
  console.error(`Canvas Drawing: ${message}`, error);
  new Notice(message, 7_000);
}
