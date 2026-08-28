import {
  Component,
  MarkdownRenderer,
  TFile
} from "obsidian";

import { JupyterDocumentProvider } from "./jupyter-document-provider";
import {
  JupyterRuntime,
  jupyterServerPath
} from "./jupyter-runtime";
import {
  NotebookCanvasMountRegistry,
  renderNotebookMountError
} from "./notebook-canvas-mount";
import {
  NotebookPathLifecycle
} from "./notebook-path-lifecycle";
import {
  NotebookSessionRegistry
} from "./notebook-session";
import {
  NotebookResearchRegistry
} from "./notebook-research-coordinator";
import { NotebookSurface } from "./notebook-surface";
import { createObsidianLatexTypesetter } from "./obsidian-latex";
import {
  isResearchDataSourcePath,
  researchDataSourceRenamePaths
} from "./research-provenance";
import { RichOutputRenderer } from "./rich-output";
import { createJupyterServerSettings } from "./server-settings";
import { KernelWidgetManagerRegistry } from "./widget-manager";

import type { App, EventRef } from "obsidian";
import type { YNotebook } from "@jupyter/ydoc";
import type { CanvasHost } from "../host/index";
import type { JupyterProjectLease } from "./jupyter-runtime";
import type {
  JupyterRuntimeEnvironmentPort,
  JupyterRuntimeServerPort
} from "./jupyter-runtime";
import type { NotebookRuntimeEnvironmentPort, NotebookRuntimeHost } from "./runtime-host";
import type { JupyterServerConnection } from "./jupyter-server";
import type { ServerConnection } from "@jupyterlab/services";
import type {
  NotebookSurfaceMount
} from "./notebook-canvas-mount";
import type {
  NotebookDocumentConnection,
  NotebookDocumentProvider,
  NotebookSession,
  NotebookSessionLease
} from "./notebook-session";
import type {
  NotebookMarkdownLease
} from "./notebook-surface";
import type {
  NotebookResearchLease
} from "./notebook-research-coordinator";
import type { ResearchProvenancePorts } from "./research-provenance";
import type { KernelWidgetManagerRegistry as WidgetRegistry } from "./widget-manager";

export interface NotebookFeatureOptions {
  readonly app: App;
  readonly onError: (message: string, error: unknown) => void;
  readonly keepKernelsAlive: () => boolean;
  readonly runtimeHost: NotebookRuntimeHost;
}

interface MountedSurfaceState {
  readonly path: string;
  readonly sessionLease: NotebookSessionLease;
  readonly researchLease: NotebookResearchLease;
  readonly surface: NotebookSurface;
  readonly unsubscribeResearchSummary: () => void;
  widgetLease: (Awaited<
    ReturnType<WidgetRegistry["acquire"]>
  >) | null;
  runtimeTail: Promise<void>;
  disposed: boolean;
}

/**
 * Composition owner for notebook cards. Canvas host mounting, the canonical
 * YNotebook, one Jupyter runtime/kernel and the human surface meet here, while
 * their individual invariants remain in their own modules.
 */
export class NotebookFeature {
  private readonly vaultRoot: string;
  private readonly server: JupyterRuntimeServerPort;
  private readonly environments: NotebookRuntimeEnvironmentPort;
  private readonly runtime: JupyterRuntime;
  private readonly documentProvider: RuntimeNotebookDocumentProvider;
  private readonly sessions: NotebookSessionRegistry;
  private readonly paths: NotebookPathLifecycle;
  private readonly research: NotebookResearchRegistry;
  private readonly widgets = new KernelWidgetManagerRegistry();
  private readonly canvasMounts: NotebookCanvasMountRegistry;
  private readonly surfaces = new Set<MountedSurfaceState>();
  private readonly vaultRefs: readonly EventRef[];
  private activeSurface: NotebookSurface | null = null;
  private disposed = false;

  constructor(private readonly options: NotebookFeatureOptions) {
    this.vaultRoot = options.runtimeHost.vaultRoot;
    this.server = options.runtimeHost.server;
    this.environments = options.runtimeHost.environments;
    this.runtime = new JupyterRuntime({
      servers: this.server,
      environments: this.environments,
      createServerSettings: (server) =>
        runtimeServerSettings(options.runtimeHost, server),
      ...(options.runtimeHost.servicesFactory === undefined
        ? {}
        : { servicesFactory: options.runtimeHost.servicesFactory })
    });
    this.documentProvider = new RuntimeNotebookDocumentProvider(
      this.server,
      this.environments,
      (server) => runtimeServerSettings(options.runtimeHost, server)
    );
    this.sessions = new NotebookSessionRegistry({
      readSnapshot: (notebookPath) => this.readNotebook(notebookPath),
      provider: this.documentProvider,
      onSaveError: (notebookPath, error) => {
        this.options.onError(
          `Notebook ${notebookPath} could not be saved through Jupyter.`,
          error
        );
      }
    });
    this.paths = new NotebookPathLifecycle({
      detachSurfaces: (notebookPath) => {
        this.detachNotebookSurfaces(notebookPath);
      },
      closeSession: (notebookPath) =>
        this.sessions.close(notebookPath),
      stopRuntime: (notebookPath) =>
        this.runtime.stopNotebook(notebookPath),
      onError: this.options.onError
    });
    this.research = new NotebookResearchRegistry({
      provenance: this.provenancePorts(),
      environments: this.environments,
      onError: this.options.onError
    });
    this.canvasMounts = new NotebookCanvasMountRegistry(this);
    this.vaultRefs = [
      options.app.vault.on("modify", (file) => {
        if (isResearchDataSourcePath(file.path)) {
          this.research.notifyDataSourceChanged(file.path);
        } else if (file.name === "uv.lock") {
          this.research.notifyEnvironmentChanged();
        }
      }),
      options.app.vault.on("rename", (file, oldPath) => {
        void this.paths.retireIfNotebook(oldPath);
        for (const changedPath of researchDataSourceRenamePaths(
          oldPath,
          file.path
        )) {
          this.research.notifyDataSourceChanged(changedPath);
        }
        if (isUvLockPath(oldPath) || isUvLockPath(file.path)) {
          this.research.notifyEnvironmentChanged();
        }
      }),
      options.app.vault.on("delete", (file) => {
        void this.paths.retireIfNotebook(file.path);
        if (isResearchDataSourcePath(file.path)) {
          this.research.notifyDataSourceChanged(file.path);
        }
        if (isUvLockPath(file.path)) {
          this.research.notifyEnvironmentChanged();
        }
      })
    ];
  }

  openHost(host: CanvasHost): void {
    this.canvasMounts.openHost(host);
  }

  closeHost(host: CanvasHost): void {
    this.canvasMounts.closeHost(host);
  }

  async mount(
    parent: HTMLElement,
    notebookPath: string
  ): Promise<NotebookSurfaceMount> {
    this.assertLive();
    const loading = parent.ownerDocument.createElement("div");
    loading.className = "canvas-notebook-loading";
    loading.textContent = "Opening Jupyter notebook...";
    parent.replaceChildren(loading);

    let sessionLease: NotebookSessionLease;
    try {
      sessionLease = await this.sessions.acquire(notebookPath);
    } catch (error) {
      renderNotebookMountError(parent, error);
      throw error;
    }
    loading.remove();
    const session = sessionLease.session;
    const canonicalPath = session.path;

    let researchLease: NotebookResearchLease | null = null;
    let surface: NotebookSurface | null = null;
    let unsubscribeResearchSummary: (() => void) | null = null;
    try {
      researchLease = this.research.acquire(session);
      const research = researchLease.coordinator;
      surface = new NotebookSurface({
        parent,
        session,
        runtime: this.runtime,
        renderMarkdown: (source, target) =>
          this.renderMarkdown(source, target, canonicalPath),
        outputRenderer: this.baseOutputRenderer(),
        onDataDrop: (drop) =>
          research.attachDataSources(this.dataSourcePaths(drop.dataTransfer)),
        prepareCleanRun: () => research.prepareCleanRun(),
        onPrepareEnvironment: () =>
          this.prepareRuntime(canonicalPath),
        onRuntimeReady: () =>
          this.integrateRuntime(canonicalPath),
        onTrustNotebook: async () => {
          await session.trust();
        },
        onStopRuntime: async () => {
          await this.stopRuntime(canonicalPath);
        },
        onActivate: (active) => {
          this.activeSurface = active;
        },
        onError: this.options.onError
      });
      const mountedSurface = surface;
      unsubscribeResearchSummary = research.subscribe((summary) => {
        mountedSurface.setResearchSummary(summary);
      });
      const state: MountedSurfaceState = {
        path: canonicalPath,
        sessionLease,
        researchLease,
        surface,
        unsubscribeResearchSummary,
        widgetLease: null,
        runtimeTail: Promise.resolve(),
        disposed: false
      };
      this.surfaces.add(state);
      this.queueRuntimeRefresh(state);

      let released = false;
      return {
        surface,
        release: () => {
          if (released) {
            return;
          }
          released = true;
          this.releaseSurface(state);
        }
      };
    } catch (error) {
      unsubscribeResearchSummary?.();
      surface?.dispose();
      researchLease?.release();
      sessionLease.release();
      renderNotebookMountError(parent, error);
      throw error;
    }
  }

  getActiveSurface(): NotebookSurface | null {
    return this.activeSurface;
  }

  getActiveNotebookPath(): string | null {
    return (
      [...this.surfaces].find(
        (state) => state.surface === this.activeSurface
      )?.path ?? null
    );
  }

  getRuntime(): JupyterRuntime {
    return this.runtime;
  }

  async createNotebook(): Promise<TFile> {
    this.assertLive();
    const active = this.options.app.workspace.getActiveFile();
    const folder = active?.parent?.path ?? "";
    const notebookPath = this.availableNotebookPath(
      folder,
      "Research notebook"
    );
    const cellId = globalThis.crypto.randomUUID();
    const source = `${JSON.stringify(
      {
        cells: [
          {
            cell_type: "markdown",
            id: cellId,
            metadata: {},
            source:
              "# Research question\n\nDescribe the question, assumptions, and evidence needed."
          }
        ],
        metadata: {},
        nbformat: 4,
        nbformat_minor: 5
      },
      null,
      2
    )}\n`;
    const file = await this.options.app.vault.create(
      notebookPath,
      source
    );
    await this.options.app.workspace.getLeaf("tab").openFile(file);
    return file;
  }

  getDiagnostics(): {
    readonly mountedNotebooks: number;
    readonly activeNotebook: string | null;
  } {
    const active = [...this.surfaces].find(
      (state) => state.surface === this.activeSurface
    );
    return {
      mountedNotebooks: this.surfaces.size,
      activeNotebook: active?.path ?? null
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const reference of this.vaultRefs) {
      this.options.app.vault.offref(reference);
    }
    await this.paths.settle();
    this.canvasMounts.dispose();
    for (const surface of [...this.surfaces]) {
      this.releaseSurface(surface);
    }
    this.research.dispose();
    await this.sessions.dispose();
    this.documentProvider.dispose();
    this.widgets.dispose();
    await this.runtime.dispose();
  }

  private async activateWidgets(
    state: MountedSurfaceState,
    project: JupyterProjectLease
  ): Promise<void> {
    await state.sessionLease.session.ready;
    if (
      state.disposed ||
      state.sessionLease.session.state !== "writable"
    ) {
      return;
    }
    try {
      const widgetLease = await this.widgets.acquire(project.kernel);
      if (!this.surfaces.has(state)) {
        widgetLease.release();
        return;
      }
      const previousWidgetLease = state.widgetLease;
      state.widgetLease = widgetLease;
      state.surface.setOutputRenderer(
        new RichOutputRenderer({
          widgetRenderer: widgetLease,
          latexTypesetter: createObsidianLatexTypesetter()
        })
      );
      previousWidgetLease?.release();
    } catch (error) {
      this.options.onError(
        "Live notebook widgets are unavailable.",
        error
      );
    }
  }

  private queueRuntimeRefresh(state: MountedSurfaceState): void {
    state.runtimeTail = state.runtimeTail
      .catch(() => undefined)
      .then(async () => {
        if (!state.disposed) {
          await this.refreshRuntime(state);
        }
      })
      .catch((error: unknown) => {
        if (!state.disposed) {
          this.options.onError(
            "Notebook runtime state could not be inspected.",
            error
          );
        }
      });
  }

  private async refreshRuntime(state: MountedSurfaceState): Promise<void> {
    const project = await this.runtime.getExistingProject(state.path);
    if (!this.surfaces.has(state)) {
      return;
    }
    if (project !== null) {
      state.surface.setRuntimeSummary({
        status: "running",
        label: `kernel ${shortRuntimeId(project.identity.kernelId)}`
      });
      await this.activateWidgets(state, project);
      return;
    }
    const environment = await this.environments.inspect(state.path);
    if (state.disposed) {
      return;
    }
    state.surface.setRuntimeSummary(
      environment.ready
        ? {
            status: "ready",
            label: "environment ready; start the kernel"
          }
        : {
            status: "unprepared",
            label: "prepare Python outside Obsidian, then connect"
          }
    );
  }

  private async prepareRuntime(notebookPath: string): Promise<void> {
    await this.runtime.ensureProject(notebookPath);
    await this.integrateRuntime(notebookPath);
  }

  private async integrateRuntime(notebookPath: string): Promise<void> {
    const project = await this.runtime.getExistingProject(notebookPath);
    const states = [...this.surfaces].filter(
      (state) => state.path === notebookPath && !state.disposed
    );
    const session = states[0]?.sessionLease.session;
    if (project === null || session === undefined) {
      return;
    }
    await this.applyKernelMetadata(
      session,
      project.identity.kernelSpecName,
      project.identity.kernelSpecDisplayName
    );
    await Promise.all(
      states.map(async (state) => {
        if (!this.surfaces.has(state)) {
          return;
        }
        state.surface.setRuntimeSummary({
          status: "running",
          label: `kernel ${shortRuntimeId(project.identity.kernelId)}`
        });
        await this.activateWidgets(state, project);
      })
    );
  }

  private async applyKernelMetadata(
    session: NotebookSession,
    name: string,
    displayName: string
  ): Promise<void> {
    const changed = session.updateMetadata("kernelspec", {
      name,
      display_name: displayName,
      language: "python"
    });
    if (changed) {
      await session.save();
    }
  }

  private async stopRuntime(notebookPath: string): Promise<void> {
    for (const state of this.surfaces) {
      if (state.path !== notebookPath) {
        continue;
      }
      this.releaseWidgets(state);
    }
    await this.runtime.stopNotebook(notebookPath);
    for (const state of this.surfaces) {
      if (state.path === notebookPath) {
        state.surface.setRuntimeSummary({
          status: "stopped",
          label: "kernel stopped"
        });
      }
    }
  }

  private detachNotebookSurfaces(notebookPath: string): void {
    for (const state of [...this.surfaces]) {
      if (state.path === notebookPath) {
        this.releaseSurface(state, false);
      }
    }
  }

  private releaseSurface(
    state: MountedSurfaceState,
    stopIdleRuntime = true
  ): void {
    if (state.disposed) {
      return;
    }
    state.disposed = true;
    this.surfaces.delete(state);
    if (this.activeSurface === state.surface) {
      this.activeSurface = null;
    }
    state.unsubscribeResearchSummary();
    state.surface.dispose();
    state.widgetLease?.release();
    state.widgetLease = null;
    state.researchLease.release();
    state.sessionLease.release();
    if (
      stopIdleRuntime &&
      !this.options.keepKernelsAlive() &&
      ![...this.surfaces].some(
        (candidate) => candidate.path === state.path
      )
    ) {
      void this.runtime.stopNotebook(state.path).catch((error: unknown) => {
        this.options.onError(
          "The notebook kernel could not be stopped.",
          error
        );
      });
    }
  }

  private releaseWidgets(state: MountedSurfaceState): void {
    state.surface.setOutputRenderer(this.baseOutputRenderer());
    state.widgetLease?.release();
    state.widgetLease = null;
  }

  private baseOutputRenderer(): RichOutputRenderer {
    return new RichOutputRenderer({
      latexTypesetter: createObsidianLatexTypesetter()
    });
  }

  private async readNotebook(notebookPath: string): Promise<string> {
    const file =
      this.options.app.vault.getAbstractFileByPath(notebookPath);
    if (!(file instanceof TFile)) {
      throw new Error(`Notebook file not found: ${notebookPath}`);
    }
    return this.options.app.vault.read(file);
  }

  private availableNotebookPath(folder: string, baseName: string): string {
    for (let suffix = 0; suffix < 10_000; suffix += 1) {
      const name =
        suffix === 0 ? baseName : `${baseName} ${String(suffix + 1)}`;
      const candidate =
        folder.length === 0
          ? `${name}.ipynb`
          : `${folder}/${name}.ipynb`;
      if (
        this.options.app.vault.getAbstractFileByPath(candidate) === null
      ) {
        return candidate;
      }
    }
    throw new Error("Could not allocate a new research notebook name.");
  }

  private async renderMarkdown(
    source: string,
    parent: HTMLElement,
    sourcePath: string
  ): Promise<NotebookMarkdownLease> {
    const component = new Component();
    component.load();
    try {
      await MarkdownRenderer.render(
        this.options.app,
        source,
        parent,
        sourcePath,
        component
      );
    } catch (error) {
      component.unload();
      throw error;
    }
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        component.unload();
      }
    };
  }

  private dataSourcePaths(transfer: DataTransfer): readonly string[] {
    const candidates = new Set<string>();
    const addCandidate = (candidate: string): void => {
      if (isAbsolutePath(candidate)) {
        const relative = relativeWorkspacePath(this.vaultRoot, candidate);
        if (isInsideRoot(relative)) {
          candidates.add(relative);
        }
        return;
      }
      candidates.add(candidate.replaceAll("\\", "/"));
    };
    for (const file of Array.from(transfer.files)) {
      const absolute = electronFilePath(file);
      if (absolute !== null) {
        addCandidate(absolute);
      }
    }
    for (const type of ["text/plain", "text/uri-list"]) {
      const value = transfer.getData(type);
      for (const line of value.split(/\r?\n/u)) {
        const candidate = decodeDroppedPath(line.trim());
        if (candidate.length > 0) {
          addCandidate(candidate);
        }
      }
    }
    const paths = [...candidates]
      .filter(isResearchDataSourcePath)
      .filter(
        (candidate) =>
          this.options.app.vault.getAbstractFileByPath(candidate) instanceof
          TFile
      )
      .sort();
    if (paths.length === 0) {
      throw new Error(
        "Drop a vault-local CSV, XLSX, or JSON file onto the notebook."
      );
    }
    return paths;
  }

  private provenancePorts(): ResearchProvenancePorts {
    return {
      readBytes: async (sourcePath) => {
        const file =
          this.options.app.vault.getAbstractFileByPath(sourcePath);
        if (!(file instanceof TFile)) {
          throw new Error(`Data source not found: ${sourcePath}`);
        }
        return new Uint8Array(
          await this.options.app.vault.readBinary(file)
        );
      },
      sha256: async (bytes) => {
        const copy = new Uint8Array(bytes);
        const digest = await globalThis.crypto.subtle.digest(
          "SHA-256",
          copy.buffer
        );
        return [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
      },
      now: () => new Date()
    };
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("NotebookFeature is disposed.");
    }
  }
}

function runtimeServerSettings(
  runtimeHost: NotebookRuntimeHost,
  server: JupyterServerConnection
): ServerConnection.ISettings {
  return runtimeHost.createServerSettings(
    server,
    createJupyterServerSettings(server)
  );
}

class RuntimeNotebookDocumentProvider
  implements NotebookDocumentProvider
{
  private provider: JupyterDocumentProvider | null = null;
  private serverUrl: string | null = null;

  constructor(
    private readonly server: JupyterRuntimeServerPort,
    private readonly environments: JupyterRuntimeEnvironmentPort,
    private readonly createServerSettings: (
      server: JupyterServerConnection
    ) => ServerConnection.ISettings
  ) {}

  async connect(
    notebookPath: string,
    model: YNotebook
  ): Promise<NotebookDocumentConnection> {
    const absolutePath =
      this.environments.resolveNotebookPath(notebookPath);
    const server = await this.server.ensureServer();
    const serverSettings = this.createServerSettings(server);
    const serverPath = jupyterServerPath(
      server.identity.rootDir,
      absolutePath
    );
    const serverUrl = server.identity.baseUrl;
    if (this.provider === null) {
      this.provider = new JupyterDocumentProvider({
        serverSettings
      });
      this.serverUrl = serverUrl;
    } else if (this.serverUrl !== serverUrl) {
      throw new Error(
        "The Jupyter server changed while notebook documents were open."
      );
    }
    return this.provider.connect(serverPath, model);
  }

  dispose(): void {
    this.provider?.dispose();
    this.provider = null;
    this.serverUrl = null;
  }
}

const electronFilePath = (file: File): string | null => {
  const candidate: unknown = (
    file as unknown as { readonly path?: unknown }
  ).path;
  return typeof candidate === "string" && isAbsolutePath(candidate)
    ? candidate
    : null;
};

const decodeDroppedPath = (value: string): string => {
  if (value.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(value).pathname);
    } catch {
      return "";
    }
  }
  return value.replace(/^["']|["']$/gu, "").replaceAll("\\", "/");
};

const isInsideRoot = (relativePath: string): boolean =>
  relativePath.length > 0 &&
  !relativePath.startsWith("..") &&
  !isAbsolutePath(relativePath);

const isAbsolutePath = (value: string): boolean =>
  value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value);

const relativeWorkspacePath = (root: string, candidate: string): string => {
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/+$/u, "");
  const normalizedCandidate = candidate.replaceAll("\\", "/");
  return normalizedCandidate.startsWith(`${normalizedRoot}/`)
    ? normalizedCandidate.slice(normalizedRoot.length + 1)
    : `../${normalizedCandidate}`;
};

const isUvLockPath = (filePath: string): boolean =>
  filePath.split("/").at(-1) === "uv.lock";

const shortRuntimeId = (id: string): string =>
  id.length <= 8 ? id : id.slice(0, 8);
