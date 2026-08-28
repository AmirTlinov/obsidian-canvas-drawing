import {
  Modal,
  Notice,
  Platform,
  Plugin,
  Setting,
  type WorkspaceLeaf
} from "obsidian";

import {
  WORKSPACE_AGENT_VIEW_TYPE,
  WorkspaceAgentFeature,
  WorkspaceAgentView
} from "./agent/index";
import {
  AdvancedCanvasHostRegistry,
  type AdvancedCanvasHost,
  type CanvasHost
} from "./host/index";
import {
  CANVAS_NOTEBOOK_VIEW_TYPE,
  CanvasNotebookFileView
} from "./notebook/notebook-view";
import { NotebookFeatureLoader } from "./notebook/notebook-loader";
import { registerNotebookCommands } from "./notebook/notebook-commands";
import { createRemoteNotebookRuntimeHost } from "./compute/remote-jupyter-runtime";
import {
  CanvasDrawingSettingTab,
  DEFAULT_CANVAS_DRAWING_SETTINGS,
  loadCanvasDrawingSettings,
  type CanvasDrawingSettings
} from "./settings";
import {
  CanvasSession,
  ObsidianCanvasFileLinkSource,
  registerCanvasCommands
} from "./view/index";
import { CanvasWebFeature } from "./web-embed/index";
import {
  MobileComputeConnector,
  RemoteCodexClient,
  RemoteWorkspaceAgentFiles
} from "./compute/mobile-client";
import {
  CANVAS_FILE_APPLY_METHOD,
  CanvasFileSynchronizer
} from "./compute/canvas-file-sync";
import {
  CanvasPeerPublisher,
  CanvasPeerReceiver
} from "./compute/canvas-peer";
import { getWorkspaceRevision } from "./core/index";

import type { CodexClient } from "./agent/codex-app-server-client";
import type { WorkspaceAgentFileHost } from "./agent/workspace-agent-feature";
import type { MacComputeHost } from "./compute/mac-host";
import type {
  CanvasNativeGestureFrame,
  CanvasPeerFrame,
  CanvasPeerPresenceFrame
} from "./compute/canvas-peer";
import type { DesktopWorkspaceAdapters } from "./platform/desktop-adapters";
import type { NotebookRuntimeHost } from "./notebook/runtime-host";
import type {
  DrawingTransaction,
  DrawingWorkspace,
  KnownDrawingElement,
  NativeCanvasNode,
  StrokeElement
} from "./core/index";
import type { CanvasHostChangeEvent } from "./host/index";

interface PeerSessionState {
  readonly publisher: CanvasPeerPublisher;
  readonly unsubscribeHost: () => void;
  settledWorkspace: DrawingWorkspace;
  settledRevision: string;
  nativeGestureActive: boolean;
  revisionCache: {
    readonly workspace: DrawingWorkspace;
    readonly revision: string;
  };
}

const desktopAdaptersModule = Platform.isDesktopApp
  ? import("./platform/desktop-adapters")
  : null;
const desktopNotebookVendorModule = Platform.isDesktopApp
  ? import("./platform/desktop-notebook-vendor")
  : null;
const macComputeHostModule = Platform.isDesktopApp
  ? import("./compute/mac-host")
  : null;
const desktopNotebookRuntimeModule = Platform.isDesktopApp
  ? import("./platform/desktop-notebook-runtime")
  : null;
const FOLLOW_PEER_SECRET_ID = "canvas-drawing-follow-peer";

interface WorkspaceAdapters {
  readonly codex: CodexClient;
  readonly files: WorkspaceAgentFileHost;
  openExternal(url: string): Promise<void>;
}

export default class CanvasDrawingPlugin extends Plugin {
  readonly sessions = new Map<CanvasHost, CanvasSession>();
  private hosts: AdvancedCanvasHostRegistry | null = null;
  private agent: WorkspaceAgentFeature | null = null;
  private notebooks: NotebookFeatureLoader | null = null;
  private web: CanvasWebFeature | null = null;
  private settings: CanvasDrawingSettings = DEFAULT_CANVAS_DRAWING_SETTINGS;
  private unavailableNoticeShown = false;
  private mobile = false;
  private computeHost: MacComputeHost | null = null;
  private computeConnector: MobileComputeConnector | null = null;
  private canvasFileSynchronizer: CanvasFileSynchronizer | null = null;
  private readonly peerSessions = new Map<CanvasHost, PeerSessionState>();
  private readonly peerReceiver = new CanvasPeerReceiver({
    onDrawingPreview: (path, elements) => {
      this.renderPeerDrawing(path, elements);
    },
    onInkFinish: (path, stroke) => {
      this.acceptRemoteStroke(path, stroke);
    },
    onDrawingTransaction: (path, transaction, revision) => {
      this.acceptPeerDrawingTransaction(path, transaction, revision);
    },
    onNativePreview: (path, nodes) => {
      this.renderPeerNativePreview(path, nodes);
    },
    onNativeCommit: (path, frame) => {
      this.acceptPeerNativeCommit(path, frame);
    },
    onPresence: (path, frame) => {
      this.receivePeerPresence(path, frame);
    }
  });
  private unsubscribeMobileCanvasPeer: (() => void) | null = null;
  private followPeer = false;
  private readonly applyingPeerPresence = new Set<CanvasHost>();
  private notebookRuntimeHost: NotebookRuntimeHost | null = null;
  private notebookRuntimeSettings: { keepKernelsAlive: boolean } | null = null;

  override async onload(): Promise<void> {
    this.register(() => this.disposeRuntime());
    try {
      await this.loadRuntime();
    } catch (error) {
      new Notice(
        `Canvas Drawing could not start. ${error instanceof Error ? error.message : String(error)}`,
        15_000
      );
      this.unload();
      throw error;
    }
  }

  private async loadRuntime(): Promise<void> {
    this.mobile = isMobileRuntime(this.app);
    this.followPeer =
      this.app.secretStorage.getSecret(FOLLOW_PEER_SECRET_ID) === "true";
    this.settings = await loadCanvasDrawingSettings(this);
    const adapters = await this.createWorkspaceAdapters();
    const agent = this.startAgent(adapters);
    const web = new CanvasWebFeature(this.app);
    this.web = web;

    this.addSettingTab(
      new CanvasDrawingSettingTab(
        this.app,
        this,
        () => this.settings,
        async (settings) => this.updateSettings(settings)
      )
    );

    const hosts = new AdvancedCanvasHostRegistry(this.app, {
      onHostOpened: (host) => this.openSession(host),
      onHostClosed: (host) => this.closeSession(host),
      onHostUnavailable: (capabilities) => {
        if (this.unavailableNoticeShown) {
          return;
        }
        this.unavailableNoticeShown = true;
        const reason = capabilities.diagnostics[0]?.message ??
          "Advanced Canvas host capabilities are unavailable.";
        new Notice(
          `Canvas Drawing is disabled for this view. ${reason}`,
          8_000
        );
      }
    });
    this.hosts = hosts;

    registerCanvasCommands(this, {
      getActiveSession: () => this.getActiveSession(),
      readClipboardText
    });
    this.addCommand({
      id: "open-codex-chat",
      name: "Open Codex chat",
      callback: () => {
        void this.openWorkspaceAgent();
      }
    });
    this.addCommand({
      id: "show-status",
      name: "Show integration status",
      callback: () => this.showStatus()
    });
    this.addCommand({
      id: "toggle-follow-peer",
      name: "Toggle follow peer view",
      callback: () => this.setFollowPeer(!this.followPeer)
    });

    await this.startNotebooks();
    hosts.start();
    agent.start();
  }

  private disposeRuntime(): void {
    this.app.workspace.detachLeavesOfType(WORKSPACE_AGENT_VIEW_TYPE);
    for (const state of this.peerSessions.values()) {
      state.publisher.dispose();
      state.unsubscribeHost();
    }
    this.peerSessions.clear();
    this.applyingPeerPresence.clear();
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
    this.peerReceiver.dispose();
    this.hosts?.stop();
    this.hosts = null;
    this.app.workspace.detachLeavesOfType(CANVAS_NOTEBOOK_VIEW_TYPE);
    this.notebooks?.dispose();
    this.notebooks = null;
    void this.notebookRuntimeHost?.server.dispose();
    this.notebookRuntimeHost = null;
    this.notebookRuntimeSettings = null;
    this.agent?.dispose();
    this.agent = null;
    this.computeConnector?.handle(CANVAS_FILE_APPLY_METHOD, null);
    this.unsubscribeMobileCanvasPeer?.();
    this.unsubscribeMobileCanvasPeer = null;
    this.canvasFileSynchronizer?.dispose();
    this.canvasFileSynchronizer = null;
    this.computeConnector?.dispose();
    this.computeConnector = null;
    this.computeHost?.dispose();
    this.computeHost = null;
    this.web?.dispose();
    this.web = null;
  }

  override async onExternalSettingsChange(): Promise<void> {
    this.settings = await loadCanvasDrawingSettings(this);
    for (const session of this.sessions.values()) {
      session.setFileLinksVisible(this.settings.showFileLinks);
    }
    if (this.notebookRuntimeSettings !== null) {
      this.notebookRuntimeSettings.keepKernelsAlive =
        this.settings.keepNotebookKernelsAlive;
    }
    this.computeConnector?.updateDescriptor(this.settings.runtimeHost);
  }

  getHostDiagnostics(): ReturnType<
    AdvancedCanvasHostRegistry["getDiagnostics"]
  > {
    return this.hosts?.getDiagnostics() ?? {
      ok: false,
      running: false,
      activeHostCount: 0,
      activeHost: null,
      unavailable: []
    };
  }

  getSessionDiagnostics(): {
    readonly active: string | null;
    readonly sessions: readonly {
      readonly file: string;
      readonly readonly: boolean;
      readonly revision: string;
      readonly elements: number;
      readonly selection: readonly string[];
    }[];
  } {
    const active = this.getActiveSession();
    return {
      active: active?.filePath ?? null,
      sessions: [...this.sessions.values()].map((session) => ({
        file: session.filePath,
        readonly: session.readonly,
        revision: this.getRevision(session),
        elements: session.readWorkspace().document.elements.length,
        selection: session.getSelection()
      }))
    };
  }

  getComputeDiagnostics(): {
    readonly platform: "mac" | "mobile";
    readonly status: string;
    readonly hostId: string | null;
    readonly connections: number;
    readonly sessions: number;
    readonly error: string | null;
  } {
    if (this.mobile) {
      return {
        platform: "mobile",
        status: this.computeConnector?.status ?? "idle",
        hostId: this.computeConnector?.info?.hostId ??
          this.settings.runtimeHost?.hostId ?? null,
        connections: this.computeConnector?.status === "ready" ? 1 : 0,
        sessions: this.computeConnector?.status === "ready" ? 1 : 0,
        error: this.computeConnector?.error?.message ?? null
      };
    }
    const diagnostics = this.computeHost?.getDiagnostics();
    return {
      platform: "mac",
      status: diagnostics?.running === true ? "ready" : "unavailable",
      hostId: diagnostics?.descriptor?.hostId ?? null,
      connections: diagnostics?.connections ?? 0,
      sessions: diagnostics?.sessions ?? 0,
      error: null
    };
  }

  get notebookLoader(): NotebookFeatureLoader | null {
    return this.notebooks;
  }

  private async createWorkspaceAdapters(): Promise<WorkspaceAdapters> {
    if (!this.mobile) {
      const { createDesktopWorkspaceAdapters } =
        await requireDesktopModule(desktopAdaptersModule);
      const adapters = createDesktopWorkspaceAdapters(this.app);
      const runtimeModule = await requireDesktopModule(
        desktopNotebookRuntimeModule
      );
      this.notebookRuntimeHost =
        runtimeModule.createDesktopNotebookRuntimeHost(this.app);
      await this.startMacComputeHost(adapters);
      return adapters;
    }
    const connector = new MobileComputeConnector({
      secrets: this.app.secretStorage,
      deviceName: Platform.isIosApp ? "iPad" : "Mobile device",
      descriptor: this.settings.runtimeHost
    });
    this.computeConnector = connector;
    this.unsubscribeMobileCanvasPeer = connector.subscribeCanvasPeer((frame) => {
      this.peerReceiver.receive(frame);
    });
    const synchronizer = new CanvasFileSynchronizer({
      app: this.app,
      send: (version) => connector.request(CANVAS_FILE_APPLY_METHOD, version),
      onError: (message, error) => {
        console.error(`Canvas Drawing: ${message}`, error);
        new Notice(`${message} ${errorMessage(error)}`, 8_000);
      }
    });
    this.canvasFileSynchronizer = synchronizer;
    const synchronizerReady = synchronizer.start();
    connector.handle(CANVAS_FILE_APPLY_METHOD, async (version) => {
      await synchronizerReady;
      return synchronizer.receive(version);
    });
    connector.maintainConnection();
    this.notebookRuntimeHost = createRemoteNotebookRuntimeHost(connector);
    return {
      codex: new RemoteCodexClient(connector),
      files: new RemoteWorkspaceAgentFiles(connector),
      openExternal: (url) => {
        globalThis.open(url, "_blank", "noopener");
        return Promise.resolve();
      }
    };
  }

  private async startMacComputeHost(
    adapters: DesktopWorkspaceAdapters
  ): Promise<void> {
    const { MacComputeHost } = await requireDesktopModule(macComputeHostModule);
    const host = new MacComputeHost({
      app: this.app,
      hostName: adapters.hostName,
      files: adapters.files,
      createCodexClient: () => adapters.createCodexClient(),
      notebookRuntimeHost: requireNotebookRuntimeHost(
        this.notebookRuntimeHost
      ),
      onCanvasSyncError: (message, error) => {
        console.error(`Canvas Drawing: ${message}`, error);
        new Notice(`${message} ${errorMessage(error)}`, 8_000);
      },
      onCanvasPeer: (frame) => this.peerReceiver.receive(frame),
      approveDevice: (device) => approveComputeDevice(this.app, device),
      publishDescriptor: async (runtimeHost) => {
        await this.updateSettings({ ...this.settings, runtimeHost });
      }
    });
    this.computeHost = host;
    try {
      await host.start();
    } catch (error) {
      console.error("Canvas Drawing: Mac compute host could not start.", error);
      new Notice("Canvas Drawing compute host is unavailable.", 7_000);
    }
  }

  private startAgent(adapters: WorkspaceAdapters): WorkspaceAgentFeature {
    const agent = new WorkspaceAgentFeature({
      app: this.app,
      client: adapters.codex,
      files: adapters.files,
      getActiveSession: () => this.getActiveSession(),
      getChatState: () => this.settings.workspaceAgent,
      saveChatState: (workspaceAgent) => this.updateSettings({
        ...this.settings,
        workspaceAgent
      }),
      openExternal: (url) => adapters.openExternal(url),
      onError: (message, error) => {
        console.error(`Canvas Drawing: ${message}`, error);
      }
    });
    this.agent = agent;
    this.registerView(
      WORKSPACE_AGENT_VIEW_TYPE,
      (leaf) => new WorkspaceAgentView(leaf, agent)
    );
    const owner = new WeakRef(this);
    this.app.workspace.onLayoutReady(() => {
      const current = owner.deref();
      if (current === undefined || current.agent === null) {
        return;
      }
      void current.ensureWorkspaceAgentLeaf().catch((error: unknown) => {
        console.error(
          "Canvas Drawing: Codex chat sidebar tab could not be created.",
          error
        );
      });
    });
    return agent;
  }

  private async startNotebooks(): Promise<void> {
    const loadVendor = this.mobile
      ? undefined
      : await requireDesktopModule(desktopNotebookVendorModule).then(
          (module) => module.desktopNotebookVendorLoader(
            this.app,
            this.manifest.dir
          )
        );
    const runtimeHost = this.notebookRuntimeHost;
    if (runtimeHost === null) {
      throw new Error("Notebook runtime host was not initialized.");
    }
    const runtimeSettings = {
      keepKernelsAlive: this.settings.keepNotebookKernelsAlive
    };
    this.notebookRuntimeSettings = runtimeSettings;
    const notebooks = new NotebookFeatureLoader({
      app: this.app,
      runtimeHost,
      ...(loadVendor === undefined ? {} : { loadVendor }),
      keepKernelsAlive: () => runtimeSettings.keepKernelsAlive,
      onError: (message, error) => {
        console.error(`Canvas Drawing: ${message}`, error);
        new Notice(`${message} ${errorMessage(error)}`, 12_000);
      }
    });
    this.notebooks = notebooks;
    this.registerView(
      CANVAS_NOTEBOOK_VIEW_TYPE,
      (leaf) => new CanvasNotebookFileView(leaf, notebooks)
    );
    this.registerExtensions(["ipynb"], CANVAS_NOTEBOOK_VIEW_TYPE);
    registerNotebookCommands(this, notebooks);
  }

  private openSession(host: AdvancedCanvasHost): void {
    this.closeSession(host);
    try {
      const session = new CanvasSession(host, {
        drawingPointerMode: this.mobile ? "pen-or-mouse" : "all",
        touchHistoryGestures: this.mobile,
        toolSettingsDisclosure: this.mobile ? "reselect" : "always",
        initialFollowPeer: this.followPeer,
        fileLinks: new ObsidianCanvasFileLinkSource(this.app),
        initialFileLinksVisible: this.settings.showFileLinks,
        onFollowPeerChange: (enabled) => this.setFollowPeer(enabled),
        onFileLinksVisibleChange: (visible) => {
          void this.updateSettings({
            ...this.settings,
            showFileLinks: visible
          });
        },
        onLiveStroke: (gesture) => {
          this.peerSessions.get(host)?.publisher.updateInk(gesture);
        },
        onDrawingPreview: (elements) => {
          this.peerSessions.get(host)?.publisher.updateDrawingPreview(elements);
        },
        onTransaction: (transaction, revision) => {
          this.publishDrawingTransaction(host, transaction, revision);
        },
        onChange: (changed) => {
          this.reconcilePeerDrawing(changed);
          this.publishPresence(changed);
        },
        onError: (message, error) => {
          console.error(`Canvas Drawing: ${message}`, error);
          new Notice(message, 6_000);
        }
      });
      this.sessions.set(host, session);
      const publisher = new CanvasPeerPublisher({
        path: host.filePath,
        baseRevision: () => this.sessionRevision(session),
        send: (frame) => this.sendCanvasPeer(frame)
      });
      const initialWorkspace = session.readWorkspace();
      const initialRevision = getWorkspaceRevision(initialWorkspace);
      const unsubscribeHost = host.subscribe(
        (event) => this.handlePeerHostChange(host, event)
      );
      this.peerSessions.set(host, {
        publisher,
        unsubscribeHost,
        settledWorkspace: initialWorkspace,
        settledRevision: initialRevision,
        nativeGestureActive: false,
        revisionCache: {
          workspace: initialWorkspace,
          revision: initialRevision
        }
      });
      this.reconcilePeerDrawing(session);
      this.publishPresence(session);
      this.agent?.openSession(session);
      this.notebooks?.openHost(host);
      this.web?.openHost(host);
      this.unavailableNoticeShown = false;
    } catch (error) {
      this.closeSession(host);
      console.error("Canvas Drawing session failed to start:", error);
      new Notice(
        `Canvas Drawing could not start: ${errorMessage(error)}`,
        8_000
      );
    }
  }

  private closeSession(host: CanvasHost): void {
    this.web?.closeHost(host);
    this.notebooks?.closeHost(host);
    const session = this.sessions.get(host);
    const peer = this.peerSessions.get(host);
    peer?.publisher.dispose();
    peer?.unsubscribeHost();
    this.peerSessions.delete(host);
    if (session === undefined) {
      return;
    }
    this.agent?.closeSession(session);
    session.dispose();
    this.sessions.delete(host);
  }

  private sendCanvasPeer(frame: CanvasPeerFrame): boolean {
    return this.mobile
      ? (this.computeConnector?.sendCanvasPeer(frame) ?? false)
      : (this.computeHost?.sendCanvasPeer(frame) ?? false);
  }

  private reconcilePeerDrawing(session: CanvasSession): void {
    const persistedIds = session.readWorkspace().document.elements.map(
      (element) => element.id
    );
    this.peerReceiver.reconcile(session.filePath, persistedIds);
    this.renderPeerDrawing(
      session.filePath,
      this.peerReceiver.previews(session.filePath)
    );
  }

  private renderPeerDrawing(
    path: string,
    elements: readonly KnownDrawingElement[]
  ): void {
    for (const session of this.sessions.values()) {
      if (session.filePath !== path) {
        continue;
      }
      session.setPeerDrawingPreview(elements);
    }
  }

  private acceptRemoteStroke(
    path: string,
    stroke: StrokeElement
  ): void {
    const session = [...this.sessions.values()].find(
      (candidate) => candidate.filePath === path && !candidate.host.readonly
    );
    if (session === undefined) {
      return;
    }
    try {
      const result = session.acceptRemoteStroke(stroke);
      if (result !== "conflict") {
        this.reconcilePeerDrawing(session);
      }
    } catch (error) {
      console.error(
        `Canvas Drawing: finished peer stroke could not enter "${path}".`,
        error
      );
    }
  }

  private publishDrawingTransaction(
    host: CanvasHost,
    transaction: DrawingTransaction,
    revision: string
  ): void {
    // Freehand has a smaller point-delta protocol and a self-contained finish
    // frame. Sending the same stroke again as a generic transaction would only
    // create a duplicate final owner.
    if (transaction.operations.some((operation) =>
      operation.type === "create_stroke"
    )) {
      return;
    }
    this.peerSessions.get(host)?.publisher.publishTransaction(
      transaction,
      revision
    );
  }

  private acceptPeerDrawingTransaction(
    path: string,
    transaction: DrawingTransaction,
    revision: string
  ): void {
    const session = this.writableSession(path);
    if (session === null) {
      return;
    }
    try {
      const result = session.acceptPeerTransaction(transaction, revision);
      if (result !== "conflict") {
        this.reconcilePeerDrawing(session);
      }
    } catch (error) {
      console.error(
        `Canvas Drawing: peer action could not enter "${path}".`,
        error
      );
    }
  }

  private renderPeerNativePreview(
    path: string,
    nodes: readonly NativeCanvasNode[] | null
  ): void {
    for (const session of this.sessions.values()) {
      if (session.filePath !== path || session.host.readonly) {
        continue;
      }
      try {
        session.host.setPeerNativePreview(nodes);
      } catch (error) {
        console.error(
          `Canvas Drawing: peer card preview could not enter "${path}".`,
          error
        );
      }
    }
  }

  private acceptPeerNativeCommit(
    path: string,
    frame: Extract<
      CanvasNativeGestureFrame,
      { readonly kind: "native-commit" }
    >
  ): void {
    const session = this.writableSession(path);
    if (session === null) {
      return;
    }
    try {
      if (this.sessionRevision(session) !== frame.revision) {
        session.host.commitPeerNativeBounds(frame.nodes, {
          transactionId: frame.gestureId
        });
      } else {
        session.host.setPeerNativePreview(null);
      }
      const workspace = session.host.readWorkspace();
      const revision = getWorkspaceRevision(workspace);
      const state = this.peerSessions.get(session.host);
      if (state !== undefined) {
        state.settledWorkspace = workspace;
        state.settledRevision = revision;
        state.nativeGestureActive = false;
        state.revisionCache = { workspace, revision };
      }
    } catch (error) {
      console.error(
        `Canvas Drawing: peer card commit could not enter "${path}".`,
        error
      );
    }
  }

  private handlePeerHostChange(
    host: CanvasHost,
    event: CanvasHostChangeEvent
  ): void {
    const session = this.sessions.get(host);
    const state = this.peerSessions.get(host);
    if (
      session === undefined ||
      state === undefined ||
      event.source === "closed"
    ) {
      return;
    }
    if (event.source === "native") {
      const workspace = session.readWorkspace();
      const revision = getWorkspaceRevision(workspace);
      const nodes = changedNativeBounds(state.settledWorkspace, workspace);
      if (host.isNativeGestureActive()) {
        state.nativeGestureActive = true;
        if (nodes.length > 0) {
          state.publisher.previewNative(state.settledRevision, nodes);
        }
      } else {
        if (state.nativeGestureActive || nodes.length > 0) {
          state.publisher.commitNative(
            state.settledRevision,
            revision,
            nodes
          );
        }
        state.settledWorkspace = workspace;
        state.settledRevision = revision;
        state.nativeGestureActive = false;
      }
      state.revisionCache = { workspace, revision };
      this.publishPresence(session);
      return;
    }
    if (
      event.source === "loaded" ||
      event.source === "committed" ||
      event.source === "undo" ||
      event.source === "redo"
    ) {
      const workspace = session.readWorkspace();
      const revision = getWorkspaceRevision(workspace);
      state.settledWorkspace = workspace;
      state.settledRevision = revision;
      state.nativeGestureActive = false;
      state.revisionCache = { workspace, revision };
    }
    if (event.source === "viewport" || event.source === "selection") {
      this.publishPresence(session);
    }
  }

  private writableSession(path: string): CanvasSession | null {
    return [...this.sessions.values()].find(
      (candidate) => candidate.filePath === path && !candidate.host.readonly
    ) ?? null;
  }

  private publishPresence(session: CanvasSession): void {
    if (this.applyingPeerPresence.has(session.host)) {
      return;
    }
    try {
      this.peerSessions.get(session.host)?.publisher.publishPresence(
        session.host.getViewportState(),
        session.getSelection(),
        session.host.getNativeSelection()
      );
    } catch (error) {
      console.error(
        `Canvas Drawing: local presentation could not be shared for "${session.filePath}".`,
        error
      );
    }
  }

  private receivePeerPresence(
    path: string,
    frame: CanvasPeerPresenceFrame
  ): void {
    if (this.followPeer) {
      this.applyPeerPresence(path, frame);
    }
  }

  private applyPeerPresence(
    path: string,
    frame: CanvasPeerPresenceFrame
  ): void {
    for (const session of this.sessions.values()) {
      if (session.filePath !== path) {
        continue;
      }
      this.applyingPeerPresence.add(session.host);
      try {
        session.applyPeerPresence(
          frame.viewport,
          frame.drawingSelection,
          frame.nativeSelection
        );
      } catch (error) {
        console.error(
          `Canvas Drawing: peer view could not be followed for "${path}".`,
          error
        );
      } finally {
        this.applyingPeerPresence.delete(session.host);
      }
    }
  }

  private setFollowPeer(enabled: boolean): void {
    this.followPeer = enabled;
    this.app.secretStorage.setSecret(
      FOLLOW_PEER_SECRET_ID,
      enabled ? "true" : "false"
    );
    for (const session of this.sessions.values()) {
      session.setFollowPeer(enabled);
    }
    if (!enabled) {
      return;
    }
    const paths = new Set(
      [...this.sessions.values()].map((session) => session.filePath)
    );
    for (const path of paths) {
      const frame = this.peerReceiver.presence(path);
      if (frame !== null) {
        this.applyPeerPresence(path, frame);
      }
    }
  }

  private sessionRevision(session: CanvasSession): string {
    const workspace = session.readWorkspace();
    const state = this.peerSessions.get(session.host);
    if (state?.revisionCache.workspace === workspace) {
      return state.revisionCache.revision;
    }
    const revision = getWorkspaceRevision(workspace);
    if (state !== undefined) {
      state.revisionCache = { workspace, revision };
    }
    return revision;
  }

  private getActiveSession(): CanvasSession | null {
    const host = this.hosts?.getActiveHost() ?? null;
    return host === null ? null : (this.sessions.get(host) ?? null);
  }

  private getRevision(session: CanvasSession): string {
    return this.sessions.has(session.host)
      ? session.host.readSnapshot().revision
      : `closed:${String(session.readWorkspace().document.schema)}`;
  }

  private async openWorkspaceAgent(): Promise<void> {
    try {
      const leaf = await this.ensureWorkspaceAgentLeaf();
      await this.app.workspace.revealLeaf(leaf);
      if (leaf.view instanceof WorkspaceAgentView) {
        leaf.view.focusComposer();
      }
    } catch (error) {
      console.error("Canvas Drawing: Codex chat could not open.", error);
      new Notice("Codex chat could not open.");
    }
  }

  private ensureWorkspaceAgentLeaf(): Promise<WorkspaceLeaf> {
    return this.app.workspace.ensureSideLeaf(
      WORKSPACE_AGENT_VIEW_TYPE,
      "right",
      { active: false, split: false, reveal: false }
    );
  }

  private showStatus(): void {
    const diagnostics = this.getHostDiagnostics();
    const compute = this.getComputeDiagnostics();
    const computeLabel = compute.platform === "mac"
      ? compute.status === "ready"
        ? `Mac workspace bridge is ready; ${String(compute.sessions)} mobile session${compute.sessions === 1 ? "" : "s"}.`
        : "Mac compute is unavailable."
      : compute.status === "ready"
        ? "Live Canvas, Codex and Jupyter are connected to this vault's Mac."
        : compute.status === "failed"
          ? `Mac compute failed: ${compute.error ?? "unknown error"}`
          : "Live Canvas, Codex and Jupyter will connect to this vault's Mac when needed.";
    new Notice(
      `${diagnostics.ok
        ? `Canvas Drawing is ready in ${diagnostics.activeHost?.detected.filePath ?? "the active Canvas"}.`
        : "Canvas Drawing host is not ready. Open a Canvas with Advanced Canvas enabled."} ${computeLabel}`
    );
  }

  private updateSettings(settings: CanvasDrawingSettings): Promise<void> {
    this.settings = settings;
    for (const session of this.sessions.values()) {
      session.setFileLinksVisible(settings.showFileLinks);
    }
    if (this.notebookRuntimeSettings !== null) {
      this.notebookRuntimeSettings.keepKernelsAlive =
        settings.keepNotebookKernelsAlive;
    }
    return this.saveData(settings);
  }
}

function isMobileRuntime(app: Plugin["app"]): boolean {
  return Platform.isMobileApp ||
    (app as typeof app & { readonly isMobile?: boolean }).isMobile === true;
}

async function readClipboardText(): Promise<string> {
  return globalThis.navigator.clipboard.readText();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function changedNativeBounds(
  before: DrawingWorkspace,
  after: DrawingWorkspace
): readonly NativeCanvasNode[] {
  const beforeById = new Map(
    before.nativeNodes.map((node) => [node.id, node.bounds])
  );
  return after.nativeNodes.filter((node) => {
    const previous = beforeById.get(node.id);
    return previous !== undefined && (
      previous.x !== node.bounds.x ||
      previous.y !== node.bounds.y ||
      previous.width !== node.bounds.width ||
      previous.height !== node.bounds.height
    );
  });
}

function requireDesktopModule<T>(value: Promise<T> | null): Promise<T> {
  return value ?? Promise.reject(
    new Error("Desktop adapters are unavailable in this Obsidian runtime.")
  );
}

function requireNotebookRuntimeHost(
  value: NotebookRuntimeHost | null
): NotebookRuntimeHost {
  if (value === null) {
    throw new Error("Notebook runtime host is unavailable.");
  }
  return value;
}

function approveComputeDevice(
  app: Plugin["app"],
  device: {
    readonly id: string;
    readonly name: string;
    readonly fingerprint: string;
  }
): Promise<boolean> {
  return new Promise((resolve) => {
    new ComputeApprovalModal(app, device, resolve).open();
  });
}

class ComputeApprovalModal extends Modal {
  private settled = false;

  constructor(
    app: Plugin["app"],
    private readonly device: {
      readonly id: string;
      readonly name: string;
      readonly fingerprint: string;
    },
    private readonly settle: (approved: boolean) => void
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle("Allow iPad compute access");
    this.contentEl.createEl("p", {
      text: `${this.device.name} asks to exchange live Canvas updates and use this Mac's Codex and Jupyter for the current vault.`
    });
    this.contentEl.createEl("code", {
      text: `${this.device.fingerprint.slice(0, 16)} · ${this.device.id.slice(0, 8)}`
    });
    new Setting(this.contentEl)
      .addButton((button) => {
        button.setButtonText("Decline").onClick(() => {
          this.finish(false);
          this.close();
        });
      })
      .addButton((button) => {
        button
          .setButtonText("Allow")
          .setCta()
          .onClick(() => {
            this.finish(true);
            this.close();
          });
      });
  }

  override onClose(): void {
    this.finish(false);
    this.contentEl.empty();
  }

  private finish(approved: boolean): void {
    if (this.settled) {
      return;
    }
    this.settled = true;
    this.settle(approved);
  }
}
