import type { App, EventRef, WorkspaceLeaf } from "obsidian";
import {
  createEmptyDrawingDocument,
  type DrawingDocument,
  type DrawingWorkspace,
  type NativeCanvasEdge,
  type NativeCanvasNode
} from "../core/drawing-document";
import {
  decodeDrawingDocument,
  encodeDrawingDocument,
  getWorkspaceRevision,
  inferNativeEdgeSides,
  normalizeWorkspace,
  stableStringify
} from "../core/drawing-codec";
import type { JsonObject, JsonValue } from "../core/drawing-element";
import { rectEquals, unionRects } from "../core/geometry";
import type { CardinalSide, Point, Rect } from "../core/geometry";
import {
  CANVAS_DRAWING_METADATA_KEY,
  CanvasHostError,
  type CanvasHost,
  type CanvasHostCapabilities,
  type CanvasHostChangeEvent,
  type CanvasHostChangeSource,
  type CanvasHostCommitOptions,
  type CanvasHostCommitReceipt,
  type CanvasHostDiagnostic,
  type CanvasHostFileAccessReceipt,
  type CanvasHostListener,
  type CanvasHistoryDirection,
  type CanvasHostSnapshot,
  type CanvasHostViewportImage,
  type CanvasHostViewportState,
  type CanvasToolbarMount,
  type CanvasToolbarPlacement,
  type DrawingPlane,
  type NativeCanvasConnectionHandle,
  type NativeCanvasContentNode,
  type NativeCanvasContentNodeListener,
  type NativeCanvasContentNodeMount,
  type NativeCanvasEdgeData,
  type NativeCanvasDrawingMount,
  type NativeCanvasSelection
} from "./canvas-host";
import {
  decodeDrawingStorage,
  encodeDrawingStorage,
  mergeDrawingDocumentEnvelope,
  writeNativeCardDrawingStorage
} from "./native-card-drawing-storage";

export const ADVANCED_CANVAS_TARGET_VERSION = "6.5.0" as const;
export const ADVANCED_JSON_CANVAS_TARGET_VERSION = "1.0-1.0" as const;
const NATIVE_CONNECTION_POINT_CLASS = "canvas-node-connection-point";
const NATIVE_CONTENT_NODE_CLASS = "canvas-node-content";
const NATIVE_CONTENT_NODE_BLOCKER_CLASS =
  "canvas-node-content-blocker";
const NATIVE_CONTENT_NODE_INTERACTIVE_BLOCKER_CLASS =
  "canvas-drawing-native-content-blocker--interactive";
const NATIVE_CONTENT_NODE_MOUNT_CLASS =
  "canvas-drawing-native-content-node-mount";
const NATIVE_WIDGET_NODE_CLASS = "canvas-drawing-native-widget-node";
const NATIVE_WIDGET_CONTAINER_CLASS =
  "canvas-drawing-native-widget-container";
const NATIVE_WIDGET_CONTENT_CLASS =
  "canvas-drawing-native-widget-content";
const NATIVE_WIDGET_GRIP_CLASS = "canvas-drawing-native-widget-grip";
const NATIVE_WIDGET_GRIP_ATTRIBUTE = "data-canvas-drawing-widget-grip";
const NATIVE_WIDGET_DRAGGING_ATTRIBUTE =
  "data-canvas-drawing-widget-dragging";
const NATIVE_CONTENT_NODE_MOUNT_ATTRIBUTE =
  "data-canvas-drawing-native-content-node";
const NATIVE_NODE_CONTAINER_CLASS = "canvas-node-container";
const NATIVE_DRAWING_MOUNT_CLASS = "canvas-drawing-native-card-plane";
const NATIVE_DUMMY_NODE_CLASS = "is-dummy";
const NATIVE_IMPORT_SETTLE_TIMEOUT_MS = 2_000;
const NATIVE_FOLDER_GROUP_PADDING = 20;

const ADVANCED_CANVAS_EVENTS = Object.freeze({
  canvasChanged: "advanced-canvas:canvas-changed",
  canvasViewUnloaded: "advanced-canvas:canvas-view-unloaded:before",
  canvasMetadataChanged: "advanced-canvas:canvas-metadata-changed",
  viewportChanged: "advanced-canvas:viewport-changed:after",
  draggingStateChanged: "advanced-canvas:dragging-state-changed",
  nodeMoved: "advanced-canvas:node-moved",
  nodeResized: "advanced-canvas:node-resized",
  nodeAdded: "advanced-canvas:node-added",
  nodeRemoved: "advanced-canvas:node-removed",
  nodeChanged: "advanced-canvas:node-changed",
  nodeTextContentChanged: "advanced-canvas:node-text-content-changed",
  nodeEditingStateChanged: "advanced-canvas:node-editing-state-changed",
  edgeAdded: "advanced-canvas:edge-added",
  edgeChanged: "advanced-canvas:edge-changed",
  edgeRemoved: "advanced-canvas:edge-removed",
  selectionChanged: "advanced-canvas:selection-changed",
  readonlyChanged: "advanced-canvas:readonly-changed",
  undo: "advanced-canvas:undo",
  redo: "advanced-canvas:redo",
  dataRequested: "advanced-canvas:data-requested",
  dataLoadedAfter: "advanced-canvas:data-loaded:after"
});

type UnknownRecord = Record<string, unknown>;

interface RawCanvasData extends UnknownRecord {
  nodes: UnknownRecord[];
  edges: UnknownRecord[];
  metadata: UnknownRecord;
}

interface RuntimeCanvasView {
  readonly file?: { readonly path?: unknown };
  readonly canvas?: unknown;
  saveImmediately?: () => void | Promise<void>;
}

interface ElectronCapturedImage {
  getSize(): { readonly width: number; readonly height: number };
  toPNG(): Uint8Array;
}

interface ElectronWebContents {
  capturePage(bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): Promise<ElectronCapturedImage>;
}

interface RuntimeCanvasElement {
  readonly id?: unknown;
  readonly nodeEl?: Element;
  readonly contentEl?: Element;
  readonly contentBlockerEl?: Element;
  readonly isEditing?: unknown;
  readonly isFocused?: unknown;
  setIsEditing?: (editing: boolean) => void;
  blur?: () => void;
  readonly labelEl?: Element;
  readonly lineGroupEl?: Element;
  readonly lineEndGroupEl?: Element;
  readonly labelElement?: {
    readonly wrapperEl?: Element;
    readonly textareaEl?: Element;
  };
  getData?: () => unknown;
}

interface RuntimeCanvasNode extends RuntimeCanvasElement {
  id: string;
  nodeEl: HTMLElement;
  initialized: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  aspectRatio: number;
  destroyed: boolean;
  readonly rect: Rect;
  readonly isAttached: boolean;
  getBBox(): {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
  render(): void;
  attach(): void;
  detach(): void;
  destroy(): void;
  moveTo(position: Point): void;
  moveAndResize(bounds: Rect): void;
  setColor(color: string, render?: boolean): void;
  focus(): void;
  blur(): void;
  select(): void;
  deselect(): void;
  getData(): unknown;
}

interface RuntimeCanvasHistory {
  readonly current: number;
  readonly data: readonly unknown[];
}

interface RuntimeCanvasNodeInteractionLayer {
  readonly interactionEl?: HTMLElement;
  readonly target?: RuntimeCanvasElement | null;
}

interface RuntimeCanvasGroupCreationOptions {
  readonly pos: Point;
  readonly size?: {
    readonly width: number;
    readonly height: number;
  };
  readonly label?: string;
  readonly save?: boolean;
  readonly focus?: boolean;
}

interface RuntimeCanvas {
  readonly app?: {
    readonly dragManager?: {
      readonly draggable?: unknown;
    };
  };
  readonly view: RuntimeCanvasView;
  readonly canvasEl: HTMLElement;
  readonly wrapperEl: HTMLElement;
  readonly cardMenuEl?: HTMLElement;
  readonly nodes: Map<string, RuntimeCanvasElement>;
  readonly edges: Map<string, RuntimeCanvasElement>;
  readonly selection: Set<RuntimeCanvasElement>;
  readonly history: RuntimeCanvasHistory;
  readonly nodeInteractionLayer?: RuntimeCanvasNodeInteractionLayer;
  readonly readonly: boolean;
  readonly isDragging: boolean;
  readonly x?: number;
  readonly y?: number;
  readonly zoom?: number;
  readonly data?: unknown;
  readonly menu?: {
    readonly menuEl?: HTMLElement;
    readonly selection?: { readonly selectionEl?: HTMLElement };
  };
  getData(): unknown;
  importData(data: unknown, clearCanvas?: boolean, silent?: boolean): void;
  createFileNodes?: (
    files: readonly unknown[],
    position: Point
  ) => RuntimeCanvasNode[];
  createGroupNode?: (
    options: RuntimeCanvasGroupCreationOptions
  ) => RuntimeCanvasNode;
  undo(): void;
  redo(): void;
  pushHistory(data: unknown): void;
  requestPushHistory: {
    run(): void;
  };
  requestSave(addHistory?: boolean): void;
  posFromClient(point: Point): Point;
  hitTestNode(
    point: Point,
    tolerance?: number
  ): RuntimeCanvasElement | null;
  getViewportBBox(): {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
  setViewport?(x: number, y: number, zoom: number): void;
  deselectAll(): void;
  updateSelection(update: () => void): void;
}

interface HostProbe {
  readonly canvas: RuntimeCanvas | null;
  readonly data: RawCanvasData | null;
  readonly capabilities: CanvasHostCapabilities;
}

interface ToolbarMountState {
  readonly parent: HTMLElement;
  readonly placement: CanvasToolbarPlacement;
  leases: number;
}

interface PendingCanvasImport {
  readonly data: RawCanvasData;
  readonly revision: string;
  readonly expiresAt: number;
}

interface NativeContentNodeMountState {
  readonly id: string;
  readonly parent: HTMLElement;
  node: NativeCanvasContentNode;
  leases: number;
  interactiveLeases: number;
  widgetLeases: number;
  presentationRuntime: NativeWidgetPresentationRuntime | null;
  interactionRuntime: {
    readonly element: RuntimeCanvasElement;
    readonly wasEditing: boolean;
    readonly wasFocused: boolean;
    blocker: {
      readonly element: HTMLElement;
    } | null;
  } | null;
}

interface NativeWidgetPresentationRuntime {
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly content: HTMLElement;
  readonly grip: HTMLElement;
  dragPointerId: number | null;
  releaseGripListeners(): void;
}

interface NativeDrawingMountState {
  readonly id: string;
  readonly parent: SVGSVGElement;
  leases: number;
}

interface MutationObserverHandle {
  observe(
    target: Node,
    options?: MutationObserverInit
  ): void;
  disconnect(): void;
}

export interface AdvancedCanvasHostLifecycle {
  readonly onHostOpened?: (host: AdvancedCanvasHost) => void;
  readonly onHostClosed?: (host: AdvancedCanvasHost) => void;
  readonly onHostUnavailable?: (capabilities: CanvasHostCapabilities) => void;
}

export interface AdvancedCanvasHostRegistryDiagnostics {
  readonly ok: boolean;
  readonly running: boolean;
  readonly activeHostCount: number;
  readonly activeHost:
    | CanvasHostCapabilities
    | null;
  readonly unavailable: readonly CanvasHostCapabilities[];
}

/**
 * Owns the workspace-event lifecycle and creates exactly one host per live
 * Canvas instance. Advanced Canvas remains the only patcher of Obsidian's
 * private Canvas implementation.
 */
export class AdvancedCanvasHostRegistry {
  private readonly hosts = new Map<object, AdvancedCanvasHost>();
  private readonly failures = new Map<object, CanvasHostCapabilities>();
  private readonly eventRefs: EventRef[] = [];
  private running = false;

  constructor(
    private readonly app: App,
    private readonly lifecycle: AdvancedCanvasHostLifecycle = {}
  ) {}

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.registerWorkspaceEvents();

    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const canvas = getCanvasFromLeaf(leaf);
      if (canvas !== null) {
        this.openCanvas(canvas);
      }
    }
  }

  stop(): void {
    if (!this.running) {
      return;
    }
    this.running = false;

    for (const ref of this.eventRefs.splice(0)) {
      this.app.workspace.offref(ref);
    }
    for (const host of [...this.hosts.values()]) {
      this.closeHost(host);
    }
    this.failures.clear();
  }

  getActiveHost(): AdvancedCanvasHost | null {
    const canvas = getCanvasFromLeaf(this.app.workspace.getMostRecentLeaf());
    return canvas === null ? null : (this.hosts.get(canvas) ?? null);
  }

  getHosts(): readonly AdvancedCanvasHost[] {
    return [...this.hosts.values()];
  }

  getDiagnostics(): AdvancedCanvasHostRegistryDiagnostics {
    const activeHost = this.getActiveHost();
    return {
      ok:
        this.running &&
        activeHost !== null &&
        activeHost.getCapabilities().ok,
      running: this.running,
      activeHostCount: this.hosts.size,
      activeHost:
        activeHost === null ? null : activeHost.getCapabilities(),
      unavailable: [...this.failures.values()]
    };
  }

  private registerWorkspaceEvents(): void {
    this.listen(ADVANCED_CANVAS_EVENTS.canvasChanged, (canvas) => {
      if (isObject(canvas)) {
        this.openCanvas(canvas);
      }
    });
    this.listen(ADVANCED_CANVAS_EVENTS.canvasViewUnloaded, (view) => {
      for (const host of this.hosts.values()) {
        if (host.belongsToView(view)) {
          this.closeHost(host);
          break;
        }
      }
      for (const candidate of this.failures.keys()) {
        const runtime = asRuntimeCanvas(candidate);
        if (runtime?.view === view) {
          this.failures.delete(candidate);
        }
      }
    });
    this.listen(ADVANCED_CANVAS_EVENTS.dataRequested, (canvas, data) => {
      this.hostFor(canvas)?.handleDataRequested(data);
    });
    this.listen(ADVANCED_CANVAS_EVENTS.dataLoadedAfter, (canvas, data) => {
      this.hostFor(canvas)?.handleDataLoaded(data);
    });
    this.listen(ADVANCED_CANVAS_EVENTS.undo, (canvas) => {
      this.hostFor(canvas)?.handleHistory("undo");
    });
    this.listen(ADVANCED_CANVAS_EVENTS.redo, (canvas) => {
      this.hostFor(canvas)?.handleHistory("redo");
    });
    this.listen(ADVANCED_CANVAS_EVENTS.viewportChanged, (canvas) => {
      this.hostFor(canvas)?.handleViewportChanged();
    });
    this.listen(ADVANCED_CANVAS_EVENTS.selectionChanged, (canvas) => {
      this.hostFor(canvas)?.emitChange("selection");
    });
    this.listen(ADVANCED_CANVAS_EVENTS.readonlyChanged, (canvas) => {
      this.hostFor(canvas)?.emitChange("readonly");
    });

    this.listen(
      ADVANCED_CANVAS_EVENTS.draggingStateChanged,
      (canvas, dragging) => {
        if (dragging === false) {
          this.hostFor(canvas)?.handleNativeGestureSettled();
        }
      }
    );

    for (const event of [
      ADVANCED_CANVAS_EVENTS.canvasMetadataChanged,
      ADVANCED_CANVAS_EVENTS.nodeMoved,
      ADVANCED_CANVAS_EVENTS.nodeResized,
      ADVANCED_CANVAS_EVENTS.nodeAdded,
      ADVANCED_CANVAS_EVENTS.nodeRemoved,
      ADVANCED_CANVAS_EVENTS.nodeChanged,
      ADVANCED_CANVAS_EVENTS.nodeTextContentChanged
    ]) {
      this.listen(event, (canvas) => {
        this.hostFor(canvas)?.handleNativeChanged();
      });
    }
    this.listen(
      ADVANCED_CANVAS_EVENTS.nodeEditingStateChanged,
      (canvas, _node, editing) => {
        if (editing === false) {
          this.hostFor(canvas)?.handleNativeGestureSettled();
        }
      }
    );
    this.listen(ADVANCED_CANVAS_EVENTS.edgeAdded, (canvas, edge) => {
      this.hostFor(canvas)?.handleNativeEdgeAdded(edge);
    });
    this.listen(ADVANCED_CANVAS_EVENTS.edgeChanged, (canvas, edge) => {
      this.hostFor(canvas)?.handleNativeEdgeChanged(edge);
    });
    this.listen(ADVANCED_CANVAS_EVENTS.edgeRemoved, (canvas, edge) => {
      this.hostFor(canvas)?.handleNativeEdgeRemoved(edge);
    });
  }

  private listen(
    event: string,
    listener: (...args: unknown[]) => void
  ): void {
    this.eventRefs.push(onWorkspaceEvent(this.app, event, listener));
  }

  private hostFor(value: unknown): AdvancedCanvasHost | undefined {
    return isObject(value) ? this.hosts.get(value) : undefined;
  }

  private openCanvas(candidate: object): void {
    const existing = this.hosts.get(candidate);
    if (existing !== undefined) {
      existing.handleCanvasReloaded();
      return;
    }

    const probe = probeAdvancedCanvas(this.app, candidate);
    if (probe.canvas === null || probe.data === null) {
      this.failures.set(candidate, probe.capabilities);
      this.lifecycle.onHostUnavailable?.(probe.capabilities);
      return;
    }

    this.failures.delete(candidate);
    const host = new AdvancedCanvasHost(
      probe.canvas,
      probe.data,
      probe.capabilities,
      this.app.vault
    );
    this.hosts.set(candidate, host);
    this.lifecycle.onHostOpened?.(host);
  }

  private closeHost(host: AdvancedCanvasHost): void {
    this.hosts.delete(host.runtimeIdentity);
    host.dispose();
    this.lifecycle.onHostClosed?.(host);
  }
}

/**
 * Per-view host session. This is the only file that names Advanced Canvas
 * runtime fields; the rest of the product consumes CanvasHost.
 */
export class AdvancedCanvasHost implements CanvasHost {
  private readonly listeners = new Set<CanvasHostListener>();
  private readonly nativeContentNodeListeners =
    new Set<NativeCanvasContentNodeListener>();
  private readonly layers = new Map<DrawingPlane, SVGSVGElement>();
  private nativeContentNodes = new Map<string, NativeCanvasContentNode>();
  private nativeContentNodeData = new Map<string, JsonObject>();
  private nativeEdgeData = new Map<string, NativeCanvasEdgeData>();
  private nativeContentNodeTargets = new Map<string, HTMLElement | null>();
  private readonly nativeContentNodeMounts =
    new Map<string, NativeContentNodeMountState>();
  private readonly nativeDrawingMounts =
    new Map<string, NativeDrawingMountState>();
  private nativeContentNodeDomObserver: MutationObserverHandle | null = null;
  private viewportDomObserver: MutationObserverHandle | null = null;
  private viewportNotificationScheduled = false;
  private viewportNotificationFrame: number | null = null;
  private readonly baseCapabilities: CanvasHostCapabilities;
  private globalDrawing: DrawingDocument | null = null;
  private rawGlobalDrawing: unknown;
  private drawingMetadataPresent = false;
  private drawingDiagnostic: CanvasHostDiagnostic | null = null;
  private fatalDiagnostic: CanvasHostDiagnostic | null = null;
  private disposed = false;
  private pendingLoadNotification = 0;
  private pendingNativeNotification = 0;
  private pendingImmediateSave = 0;
  private reportedImmediateSaveError: string | null = null;
  /**
   * Canvas accepts importData() synchronously, but its runtime nodes can be
   * rebuilt over later microtasks. Keep only the accepted transaction
   * envelope until getData() observes the same revision, so a second action
   * cannot read a half-materialized graph.
   */
  private pendingImport: PendingCanvasImport | null = null;
  private readonly transientNativeEdgeIds = new Set<string>();
  /** Original card bounds held while a peer gesture is only a visual preview. */
  private readonly peerNativePreviewOriginals = new Map<string, Rect>();
  private peerNativePreviewBaseRevision: string | null = null;
  private peerNativeSuppressedRevision: string | null = null;
  private peerNativeMutationDepth = 0;
  private peerViewportTarget: Pick<CanvasHostViewportState, "x" | "y" | "zoom"> | null = null;
  private peerSelectionTarget: NativeCanvasSelection | null = null;
  private committing = false;
  private toolbarMount: ToolbarMountState | null = null;
  private restoreNativeFolderDrop: (() => void) | null = null;

  constructor(
    private readonly canvas: RuntimeCanvas,
    initialData: RawCanvasData,
    capabilities: CanvasHostCapabilities,
    private readonly vault: App["vault"] | null = null
  ) {
    this.baseCapabilities = capabilities;
    this.rawGlobalDrawing = encodeDrawingStorage(
      createEmptyDrawingDocument(),
      []
    ).globalValue;
    this.syncDrawingFromData(initialData);
    this.materializeLoadedNativeNodes();
    this.reconcileNativeContentNodes(initialData, false);
    this.reconcileNativeEdgeData(initialData);
    this.nativeContentNodeDomObserver =
      observeElementMutations(this.canvas.canvasEl, () => {
        this.reconcileNativeContentNodeTargets(true);
        this.reconcileNativeDrawingMounts();
      });
    // Advanced Canvas 6.5.0 emits its viewport event from
    // markViewportChanged(), while native wheel panning updates this root
    // transform without calling that hook. Observe the adapter-owned runtime
    // boundary as the fallback so screen-space chrome follows both paths.
    this.viewportDomObserver = observeElementMutations(
      this.canvas.canvasEl,
      () => this.handleViewportChanged(),
      { attributes: true, attributeFilter: ["style"] }
    );
    this.restoreNativeFolderDrop = installNativeFolderDropGrouping(this.canvas);
  }

  get runtimeIdentity(): object {
    return this.canvas;
  }

  get filePath(): string {
    return getCanvasFilePath(this.canvas) ?? "";
  }

  get readonly(): boolean {
    return this.canvas.readonly;
  }

  getCapabilities(): CanvasHostCapabilities {
    const diagnostics = [
      ...this.baseCapabilities.diagnostics,
      ...(this.drawingDiagnostic === null ? [] : [this.drawingDiagnostic]),
      ...(this.fatalDiagnostic === null ? [] : [this.fatalDiagnostic]),
      ...(this.disposed
        ? [
            {
              code: "host_disposed" as const,
              message: "The Canvas host session has been disposed."
            }
          ]
        : [])
    ];
    return {
      ...this.baseCapabilities,
      ok:
        this.baseCapabilities.ok &&
        this.drawingDiagnostic === null &&
        this.fatalDiagnostic === null &&
        !this.disposed,
      diagnostics
    };
  }

  readSnapshot(): CanvasHostSnapshot {
    const workspace = this.readWorkspace();
    return {
      workspace,
      revision: getWorkspaceRevision(workspace)
    };
  }

  readWorkspace(): DrawingWorkspace {
    this.assertAvailable();
    const data = this.readRawCanvasData();
    return workspaceFromData(data, this.requireDrawing(data));
  }

  readDrawing(): DrawingDocument {
    this.assertAvailable();
    const data = this.readRawCanvasData();
    return decodeDrawingDocument(encodeDrawingDocument(this.requireDrawing(data)));
  }

  stepHistory(direction: CanvasHistoryDirection): boolean {
    if (this.disposed || this.canvas.readonly) {
      return false;
    }
    const { current, data } = this.canvas.history;
    const target = direction === "undo" ? current - 1 : current + 1;
    if (target < 0 || target >= data.length) {
      return false;
    }
    this.canvas[direction]();
    return true;
  }

  async prepareExternalFileAccess(): Promise<CanvasHostFileAccessReceipt> {
    this.assertAvailable();
    const snapshot = this.readSnapshot();
    if (!this.canvas.readonly) {
      // Preserve a pending native gesture before the agent reads the file.
      this.canvas.requestPushHistory.run();
      this.requestImmediateSave();
    }
    const vault = this.vault;
    if (vault === null) {
      throw new CanvasHostError(
        "host_unavailable",
        "Canvas persisted-file verification is unavailable."
      );
    }
    const file = vault.getFileByPath(this.filePath);
    if (file === null) {
      throw new CanvasHostError(
        "host_unavailable",
        `Canvas file "${this.filePath}" is unavailable in the vault.`
      );
    }

    const deadline = Date.now() + 5_000;
    let observedRevision: string | null = null;
    let lastError: unknown = null;
    while (Date.now() < deadline) {
      try {
        const value: unknown = JSON.parse(await vault.read(file));
        if (isRawCanvasData(value)) {
          observedRevision = getWorkspaceRevision(
            workspaceFromData(value, this.requireDrawing(value))
          );
          if (observedRevision === snapshot.revision) {
            return {
              filePath: this.filePath,
              revision: snapshot.revision
            };
          }
        }
      } catch (error) {
        lastError = error;
      }
      await delay(40);
    }
    throw new CanvasHostError(
      "host_unavailable",
      `Canvas file did not reach live revision ${snapshot.revision}; persisted revision is ${observedRevision ?? "unreadable"}.${
        lastError === null ? "" : ` ${errorMessage(lastError)}`
      }`
    );
  }

  commitWorkspace(
    workspace: DrawingWorkspace,
    options: CanvasHostCommitOptions = {}
  ): CanvasHostCommitReceipt {
    this.assertAvailable();
    if (this.canvas.readonly) {
      throw new CanvasHostError(
        "readonly",
        `Canvas "${this.filePath}" is read-only.`
      );
    }
    if (this.committing) {
      throw new CanvasHostError(
        "host_unavailable",
        "A Canvas host commit is already in progress."
      );
    }
    const beforeData = cloneJson(this.readRawCanvasData());
    const beforeWorkspace = workspaceFromData(
      beforeData,
      this.requireDrawing(beforeData)
    );
    const previousRevision = getWorkspaceRevision(beforeWorkspace);
    if (
      options.expectedRevision !== undefined &&
      options.expectedRevision !== previousRevision
    ) {
      throw new CanvasHostError(
        "stale_revision",
        `Canvas changed since inspection: expected ${options.expectedRevision}, found ${previousRevision}.`
      );
    }

    const normalized = normalizeWorkspace(workspace);
    const revision = getWorkspaceRevision(normalized);
    const changes = diffWorkspace(beforeWorkspace, normalized);
    if (revision === previousRevision) {
      return makeCommitReceipt({
        options,
        filePath: this.filePath,
        previousRevision,
        revision,
        changes,
        historyRecorded: false,
        saveRequested: false
      });
    }

    const storage = encodeDrawingStorage(
      normalized.document,
      normalized.nativeNodes.map((node) => node.id)
    );
    const nextData = buildNextCanvasData(
      beforeData,
      beforeWorkspace,
      normalized
    );
    nextData.nodes = writeNativeCardDrawingStorage(
      nextData.nodes,
      storage.cards
    );
    const previousRawDrawing = this.rawGlobalDrawing;
    const previousDrawing = this.globalDrawing;
    const previousDrawingMetadataPresent = this.drawingMetadataPresent;
    const globalDrawingChanged =
      previousDrawing === null ||
      encodeDrawingDocument(previousDrawing) !==
        encodeDrawingDocument(storage.globalDocument);
    // A card-local edit and a native-only transaction have their own storage
    // owners. Do not let either operation canonicalize an otherwise untouched
    // global block as a side effect.
    this.rawGlobalDrawing = globalDrawingChanged
      ? mergeDrawingDocumentEnvelope(
          previousRawDrawing,
          storage.globalValue
        )
      : previousRawDrawing;
    this.globalDrawing = storage.globalDocument;
    this.drawingMetadataPresent =
      previousDrawingMetadataPresent || changes.drawingChanged;
    if (this.drawingMetadataPresent) {
      nextData.metadata[CANVAS_DRAWING_METADATA_KEY] = cloneJson(
        this.rawGlobalDrawing
      );
    }

    this.committing = true;
    let historyRecorded = false;
    try {
      // Preserve a pending native human gesture as the state immediately
      // before this transaction. Obsidian's requestSave(true) debounces this
      // push; run() is a no-op when no push is pending.
      this.canvas.requestPushHistory.run();
      this.pendingImport = {
        data: cloneJson(nextData),
        revision,
        expiresAt: Date.now() + NATIVE_IMPORT_SETTLE_TIMEOUT_MS
      };
      this.canvas.importData(nextData, true);

      // importData() returning without throwing is the native acceptance
      // boundary. Reading getData() here is not a valid verification because
      // Canvas can transiently omit nodes that are still materializing.
      this.canvas.pushHistory(nextData);
      historyRecorded = true;
      // Obsidian 1.12.7 defaults requestSave(addHistory = true). We already
      // pushed the atomic snapshot synchronously above, so true would enqueue
      // the same final state again and make the first undo a no-op.
      this.requestImmediateSave();

      this.cancelPendingLoadNotification();
      this.reconcileNativeContentNodes(nextData, true);
      this.reconcileNativeEdgeData(nextData);
      this.emitChange("committed");
      return makeCommitReceipt({
        options,
        filePath: this.filePath,
        previousRevision,
        revision,
        changes,
        historyRecorded: true,
        saveRequested: true
      });
    } catch (error) {
      if (!historyRecorded) {
        this.rawGlobalDrawing = previousRawDrawing;
        this.globalDrawing = previousDrawing;
        this.drawingMetadataPresent = previousDrawingMetadataPresent;
        try {
          this.pendingImport = {
            data: cloneJson(beforeData),
            revision: previousRevision,
            expiresAt: Date.now() + NATIVE_IMPORT_SETTLE_TIMEOUT_MS
          };
          this.canvas.importData(beforeData, true);
          this.cancelPendingLoadNotification();
        } catch (rollbackError) {
          this.markCommitIndeterminate(error, rollbackError);
          throw new CanvasHostError(
            "commit_indeterminate",
            this.fatalDiagnostic?.message ??
              "Canvas commit and rollback both failed."
          );
        }
        if (error instanceof CanvasHostError) {
          throw error;
        }
        throw new CanvasHostError(
          "host_unavailable",
          `Canvas commit failed before history was recorded: ${errorMessage(error)}`
        );
      }

      this.markCommitIndeterminate(error);
      throw new CanvasHostError(
        "commit_indeterminate",
        this.fatalDiagnostic?.message ??
          "Canvas may have changed after history was recorded."
      );
    } finally {
      this.committing = false;
    }
  }

  commitDrawing(
    document: DrawingDocument,
    options: CanvasHostCommitOptions = {}
  ): CanvasHostCommitReceipt {
    const current = this.readWorkspace();
    return this.commitWorkspace(
      {
        ...current,
        document
      },
      options
    );
  }

  mountLayer(plane: DrawingPlane): SVGSVGElement {
    this.assertAvailable();
    const existing = this.layers.get(plane);
    if (existing !== undefined) {
      return existing;
    }

    const svg = this.canvas.canvasEl.ownerDocument.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg"
    );
    svg.classList.add(
      "canvas-drawing-plane",
      `canvas-drawing-plane--${plane}`
    );
    svg.dataset.canvasDrawingPlane = plane;
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    Object.assign(svg.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      overflow: "visible",
      pointerEvents: "none",
      zIndex: plane === "background" ? "0" : "2147483000"
    });

    if (plane === "background") {
      this.canvas.canvasEl.prepend(svg);
    } else {
      this.canvas.canvasEl.append(svg);
    }
    this.layers.set(plane, svg);
    return svg;
  }

  acquireToolbarMount(): CanvasToolbarMount {
    this.assertAvailable();
    const state = this.toolbarMount ?? this.createToolbarMount();
    this.toolbarMount = state;
    state.leases += 1;
    let released = false;
    return {
      parent: state.parent,
      placement: state.placement,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.releaseToolbarMount(state);
      }
    };
  }

  interactionElement(): HTMLElement {
    this.assertAvailable();
    return this.canvas.wrapperEl;
  }

  isCanvasChromeTarget(target: EventTarget | null): boolean {
    if (this.disposed || target === null) {
      return false;
    }
    return (
      containsTarget(this.findCardMenu(), target) ||
      containsTarget(this.canvas.menu?.menuEl ?? null, target) ||
      containsTarget(
        this.canvas.menu?.selection?.selectionEl ?? null,
        target
      ) ||
      containsTarget(
        queryElement(this.canvas.wrapperEl, ".canvas-controls"),
        target
      )
    );
  }

  isNativeCanvasTarget(target: EventTarget | null): boolean {
    if (this.disposed || target === null) {
      return false;
    }
    for (const state of this.nativeContentNodeMounts.values()) {
      if (containsTarget(state.parent, target)) {
        return true;
      }
    }
    if (
      containsTarget(
        this.canvas.nodeInteractionLayer?.interactionEl ?? null,
        target
      )
    ) {
      return true;
    }
    for (const element of [
      ...this.canvas.nodes.values(),
      ...this.canvas.edges.values()
    ]) {
      if (
        containsTarget(element.nodeEl ?? null, target) ||
        containsTarget(element.labelEl ?? null, target) ||
        containsTarget(element.lineGroupEl ?? null, target) ||
        containsTarget(element.lineEndGroupEl ?? null, target) ||
        containsTarget(element.labelElement?.wrapperEl ?? null, target) ||
        containsTarget(element.labelElement?.textareaEl ?? null, target)
      ) {
        return true;
      }
    }
    return false;
  }

  getNativeNodeTarget(target: EventTarget | null): NativeCanvasNode | null {
    if (this.disposed || target === null) {
      return null;
    }
    for (const runtime of this.canvas.nodes.values()) {
      const root = asElement(runtime.nodeEl);
      if (
        root === null ||
        !containsTarget(root, target) ||
        typeof runtime.id !== "string" ||
        this.canvas.nodes.get(runtime.id) !== runtime ||
        typeof runtime.getData !== "function"
      ) {
        continue;
      }
      const bounds = parseNodeBounds(runtime.getData());
      if (bounds !== undefined) {
        return { id: runtime.id, bounds };
      }
    }
    return null;
  }

  getNativeConnectionHandle(
    target: EventTarget | null
  ): NativeCanvasConnectionHandle | null {
    if (this.disposed || target === null) {
      return null;
    }
    const connectionPoint = closestElementWithClass(
      target,
      NATIVE_CONNECTION_POINT_CLASS
    );
    const anchor = parseCardinalSide(
      connectionPoint?.getAttribute("data-side")
    );
    if (
      connectionPoint === null ||
      anchor === null ||
      !connectionPoint.isConnected
    ) {
      return null;
    }
    const interactionLayer = this.canvas.nodeInteractionLayer;
    const node = interactionLayer?.target;
    const id = node?.id;
    if (
      node === undefined ||
      node === null ||
      interactionLayer?.interactionEl === undefined ||
      !interactionLayer.interactionEl.isConnected ||
      !containsTarget(interactionLayer.interactionEl, connectionPoint) ||
      typeof id !== "string" ||
      this.canvas.nodes.get(id) !== node ||
      typeof node.getData !== "function"
    ) {
      return null;
    }
    const bounds = parseNodeBounds(node.getData());
    return bounds === undefined ? null : { id, bounds, anchor };
  }

  listNativeContentNodes(): readonly NativeCanvasContentNode[] {
    this.assertAvailable();
    return nativeContentNodeSnapshot(this.nativeContentNodes);
  }

  observeNativeContentNodes(
    listener: NativeCanvasContentNodeListener
  ): () => void {
    this.assertAvailable();
    this.nativeContentNodeListeners.add(listener);
    this.notifyNativeContentNodeListener(
      listener,
      nativeContentNodeSnapshot(this.nativeContentNodes)
    );
    return () => {
      this.nativeContentNodeListeners.delete(listener);
    };
  }

  readNativeNodeData(id: string): JsonObject | null {
    this.assertAvailable();
    const data = this.nativeContentNodeData.get(id);
    return data === undefined ? null : cloneJson(data);
  }

  listNativeEdgeData(): readonly NativeCanvasEdgeData[] {
    this.assertAvailable();
    return nativeEdgeDataSnapshot(this.nativeEdgeData);
  }

  acquireNativeContentNodeMount(
    id: string
  ): NativeCanvasContentNodeMount | null {
    this.assertAvailable();
    const node = this.nativeContentNodes.get(id);
    if (node === undefined) {
      return null;
    }

    const existing = this.nativeContentNodeMounts.get(id);
    if (existing !== undefined) {
      const target = this.findNativeContentNodeContent(id);
      if (target === null) {
        return null;
      }
      existing.node = node;
      if (existing.parent.parentElement !== target) {
        target.append(existing.parent);
      }
      existing.leases += 1;
      return this.makeNativeContentNodeMountLease(existing);
    }

    const target = this.findNativeContentNodeContent(id);
    if (target === null) {
      return null;
    }
    const parent = createNativeContentNodeMountRoot(target, id);
    const state: NativeContentNodeMountState = {
      id,
      parent,
      node,
      leases: 1,
      interactiveLeases: 0,
      widgetLeases: 0,
      presentationRuntime: null,
      interactionRuntime: null
    };
    this.nativeContentNodeMounts.set(id, state);
    target.append(parent);
    return this.makeNativeContentNodeMountLease(state);
  }

  acquireNativeDrawingMount(id: string): NativeCanvasDrawingMount | null {
    this.assertAvailable();
    const existing = this.nativeDrawingMounts.get(id);
    if (existing !== undefined) {
      existing.leases += 1;
      this.reconcileNativeDrawingMount(existing);
      return this.makeNativeDrawingMountLease(existing);
    }

    const parent = createNativeDrawingMountRoot(
      this.canvas.canvasEl.ownerDocument,
      id
    );
    const state: NativeDrawingMountState = {
      id,
      parent,
      leases: 1
    };
    this.nativeDrawingMounts.set(id, state);
    this.reconcileNativeDrawingMount(state);
    return this.makeNativeDrawingMountLease(state);
  }

  hitNativeNode(
    point: Point,
    tolerance = 0
  ): NativeCanvasNode | null {
    if (this.disposed) {
      return null;
    }
    const safeTolerance =
      Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0;
    const node = this.canvas.hitTestNode(point, safeTolerance);
    const id = node?.id;
    if (
      node === null ||
      typeof id !== "string" ||
      this.canvas.nodes.get(id) !== node ||
      typeof node.getData !== "function"
    ) {
      return null;
    }
    const bounds = parseNodeBounds(node.getData());
    return bounds === undefined ? null : { id, bounds };
  }

  clientToWorld(point: Point): Point {
    this.assertAvailable();
    const result = this.canvas.posFromClient(point);
    if (!isFiniteNumber(result.x) || !isFiniteNumber(result.y)) {
      throw new CanvasHostError(
        "host_unavailable",
        "Advanced Canvas returned invalid world coordinates."
      );
    }
    return { x: result.x, y: result.y };
  }

  getNativeNodeBounds(id: string): Rect | undefined {
    this.assertAvailable();
    const node = this.canvas.nodes.get(id);
    if (node === undefined || typeof node.getData !== "function") {
      return undefined;
    }
    const data = node.getData();
    return parseNodeBounds(data);
  }

  getViewportBounds(): Rect {
    this.assertAvailable();
    const bounds = this.canvas.getViewportBBox();
    if (
      !isFiniteNumber(bounds.minX) ||
      !isFiniteNumber(bounds.minY) ||
      !isFiniteNumber(bounds.maxX) ||
      !isFiniteNumber(bounds.maxY) ||
      bounds.maxX < bounds.minX ||
      bounds.maxY < bounds.minY
    ) {
      throw new CanvasHostError(
        "host_unavailable",
        "Advanced Canvas returned invalid viewport bounds."
      );
    }
    return {
      x: bounds.minX,
      y: bounds.minY,
      width: bounds.maxX - bounds.minX,
      height: bounds.maxY - bounds.minY
    };
  }

  getViewportState(): CanvasHostViewportState {
    const x = this.canvas.x;
    const y = this.canvas.y;
    const zoom = this.canvas.zoom;
    if (isFiniteNumber(x) && isFiniteNumber(y)) {
      return {
        x,
        y,
        zoom: isFiniteNumber(zoom) ? zoom : 0
      };
    }
    const bounds = this.getViewportBounds();
    return {
      x: isFiniteNumber(x) ? x : bounds.x,
      y: isFiniteNumber(y) ? y : bounds.y,
      zoom: isFiniteNumber(zoom) ? zoom : 0
    };
  }

  setPeerViewport(viewport: CanvasHostViewportState): void {
    this.assertAvailable();
    if (
      !isFiniteNumber(viewport.x) ||
      !isFiniteNumber(viewport.y) ||
      !isFiniteNumber(viewport.zoom) ||
      typeof this.canvas.setViewport !== "function"
    ) {
      throw new CanvasHostError(
        "host_unavailable",
        "Advanced Canvas cannot apply the peer viewport."
      );
    }
    this.peerViewportTarget = {
      x: viewport.x,
      y: viewport.y,
      zoom: viewport.zoom
    };
    this.canvas.setViewport(viewport.x, viewport.y, viewport.zoom);
  }

  async captureViewportImage(): Promise<CanvasHostViewportImage | null> {
    this.assertAvailable();
    const document = this.canvas.wrapperEl.ownerDocument;
    const window = document.defaultView;
    if (
      window === null ||
      !(await this.waitForRenderedWorkspace(window))
    ) {
      return null;
    }
    const rect = this.canvas.wrapperEl.getBoundingClientRect();
    const left = Math.max(0, Math.floor(rect.left));
    const top = Math.max(0, Math.floor(rect.top));
    const right = Math.min(window.innerWidth, Math.ceil(rect.right));
    const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
    if (right <= left || bottom <= top) {
      return null;
    }
    const webContents = currentElectronWebContents();
    if (webContents === null) {
      return null;
    }
    try {
      const image = await webContents.capturePage({
        x: left,
        y: top,
        width: right - left,
        height: bottom - top
      });
      const size = image.getSize();
      const png = image.toPNG();
      if (
        size.width <= 0 ||
        size.height <= 0 ||
        png.byteLength === 0
      ) {
        return null;
      }
      return {
        png: Uint8Array.from(png),
        pixelWidth: size.width,
        pixelHeight: size.height,
        viewport: this.getViewportBounds()
      };
    } catch {
      return null;
    }
  }

  private async waitForRenderedWorkspace(window: Window): Promise<boolean> {
    const expected = this.readSnapshot().workspace;
    const deadline = Date.now() + 2_500;
    let stableFrames = 0;
    while (Date.now() < deadline && stableFrames < 2) {
      await nextRenderTick(window);
      stableFrames = documentFontsReady(window.document) &&
        this.renderedWorkspaceMatches(expected)
        ? stableFrames + 1
        : 0;
    }
    return stableFrames >= 2;
  }

  private renderedWorkspaceMatches(expected: DrawingWorkspace): boolean {
    const viewport = this.getViewportBounds();
    const wrapper = this.canvas.wrapperEl.getBoundingClientRect();
    if (
      viewport.width <= 0 ||
      viewport.height <= 0 ||
      wrapper.width <= 0 ||
      wrapper.height <= 0
    ) {
      return false;
    }
    const scaleX = wrapper.width / viewport.width;
    const scaleY = wrapper.height / viewport.height;
    for (const node of expected.nativeNodes) {
      const runtime = this.canvas.nodes.get(node.id);
      const data = readRuntimeElementData(runtime);
      const bounds = parseNodeBounds(data);
      if (runtime === undefined || bounds === undefined || !rectEquals(bounds, node.bounds)) {
        return false;
      }
      if (!rectsIntersect(node.bounds, viewport)) {
        continue;
      }
      const root = asElement(runtime.nodeEl);
      if (
        root === null ||
        !root.isConnected ||
        !containsTarget(this.canvas.canvasEl, root) ||
        hasPendingVisualContent(root, node)
      ) {
        return false;
      }
      const actual = root.getBoundingClientRect();
      const projected = {
        x: wrapper.left + (node.bounds.x - viewport.x) * scaleX,
        y: wrapper.top + (node.bounds.y - viewport.y) * scaleY,
        width: node.bounds.width * scaleX,
        height: node.bounds.height * scaleY
      };
      if (!screenRectsNear(actual, projected)) {
        return false;
      }
    }
    for (const edge of expected.nativeEdges) {
      const data = readRuntimeElementData(this.canvas.edges.get(edge.id));
      if (
        data === null ||
        data.fromNode !== edge.fromNode ||
        data.toNode !== edge.toNode ||
        (typeof data.label === "string" ? data.label : undefined) !== edge.label
      ) {
        return false;
      }
    }
    return true;
  }

  getNativeSelection(): NativeCanvasSelection {
    this.assertAvailable();
    const nodeIds: string[] = [];
    const edgeIds: string[] = [];
    for (const element of this.canvas.selection) {
      if (typeof element.id !== "string") {
        continue;
      }
      if (this.canvas.nodes.has(element.id)) {
        nodeIds.push(element.id);
      } else if (this.canvas.edges.has(element.id)) {
        edgeIds.push(element.id);
      }
    }
    nodeIds.sort();
    edgeIds.sort();
    return { nodeIds, edgeIds };
  }

  clearNativeSelection(): void {
    this.assertAvailable();
    this.peerSelectionTarget = null;
    if (this.canvas.selection.size > 0) {
      this.canvas.deselectAll();
    }
  }

  setNativeSelection(selection: NativeCanvasSelection): void {
    this.assertAvailable();
    const nodeIds = [...new Set(selection.nodeIds)]
      .filter((id) => this.canvas.nodes.has(id))
      .sort();
    const edgeIds = [...new Set(selection.edgeIds)]
      .filter((id) => this.canvas.edges.has(id))
      .sort();
    this.peerSelectionTarget = { nodeIds, edgeIds };
    this.canvas.updateSelection(() => {
      this.canvas.selection.clear();
      for (const id of nodeIds) {
        const node = this.canvas.nodes.get(id);
        if (node !== undefined) {
          this.canvas.selection.add(node);
        }
      }
      for (const id of edgeIds) {
        const edge = this.canvas.edges.get(id);
        if (edge !== undefined) {
          this.canvas.selection.add(edge);
        }
      }
    });
  }

  selectNativeNode(id: string): boolean {
    this.assertAvailable();
    this.peerSelectionTarget = null;
    const node = this.runtimeNativeNode(id);
    if (node === null) {
      return false;
    }
    this.canvas.updateSelection(() => {
      this.canvas.selection.clear();
      this.canvas.selection.add(node);
    });
    return true;
  }

  isNativeGestureActive(): boolean {
    this.assertAvailable();
    return this.canvas.isDragging;
  }

  setPeerNativePreview(nodes: readonly NativeCanvasNode[] | null): void {
    this.assertAvailable();
    if (this.canvas.isDragging) {
      return;
    }
    const requested = new Map(
      (nodes ?? []).map((node) => [node.id, { ...node.bounds }])
    );
    if (
      requested.size > 0 &&
      this.peerNativePreviewOriginals.size === 0
    ) {
      this.peerNativePreviewBaseRevision = this.readSnapshot().revision;
    }
    this.withPeerNativeMutation(() => {
      for (const [id, original] of this.peerNativePreviewOriginals) {
        if (requested.has(id)) {
          continue;
        }
        this.runtimeNativeNode(id)?.moveAndResize({ ...original });
        this.peerNativePreviewOriginals.delete(id);
      }
      for (const [id, bounds] of requested) {
        const runtime = this.runtimeNativeNode(id);
        if (runtime === null) {
          continue;
        }
        if (!this.peerNativePreviewOriginals.has(id)) {
          this.peerNativePreviewOriginals.set(id, { ...runtime.rect });
        }
        if (!rectEquals(runtime.rect, bounds)) {
          runtime.moveAndResize({ ...bounds });
        }
      }
    });
    if (nodes === null) {
      this.peerNativeSuppressedRevision = this.readSnapshot().revision;
      this.peerNativePreviewBaseRevision = null;
    }
  }

  commitPeerNativeBounds(
    nodes: readonly NativeCanvasNode[],
    options: CanvasHostCommitOptions = {}
  ): CanvasHostCommitReceipt {
    this.assertAvailable();
    this.setPeerNativePreview(null);
    const current = this.readSnapshot();
    const requested = new Map(nodes.map((node) => [node.id, node.bounds]));
    const workspace: DrawingWorkspace = {
      ...current.workspace,
      nativeNodes: current.workspace.nativeNodes.map((node) => {
        const bounds = requested.get(node.id);
        return bounds === undefined ? node : { ...node, bounds: { ...bounds } };
      })
    };
    const receipt = this.commitWorkspace(workspace, {
      ...options,
      expectedRevision: current.revision
    });
    this.peerNativeSuppressedRevision = receipt.revision;
    return receipt;
  }

  private runtimeNativeNode(id: string): RuntimeCanvasNode | null {
    const candidate = this.canvas.nodes.get(id);
    return candidate !== undefined &&
      candidate.id === id &&
      typeof candidate.getData === "function" &&
      typeof (candidate as Partial<RuntimeCanvasNode>).moveAndResize ===
        "function" &&
      typeof (candidate as Partial<RuntimeCanvasNode>).render === "function"
      ? (candidate as RuntimeCanvasNode)
      : null;
  }

  private withPeerNativeMutation(action: () => void): void {
    this.peerNativeMutationDepth += 1;
    try {
      action();
    } finally {
      this.peerNativeMutationDepth -= 1;
    }
  }

  /**
   * Advanced Canvas 6.5.0 can publish the first externally loaded version of
   * an empty board before its new CanvasNodes enter their native render
   * lifecycle. Such a node is absent from the spatial index, so later viewport
   * work cannot discover it. Finish the native render -> attach transition once
   * for only those uninitialized nodes; Canvas owns virtualization afterwards.
   */
  private materializeLoadedNativeNodes(): void {
    for (const candidate of this.canvas.nodes.values()) {
      const id = readRuntimeElementId(candidate);
      const node = id === null ? null : this.runtimeNativeNode(id);
      if (
        node === null ||
        node.destroyed ||
        node.initialized ||
        typeof (node as Partial<RuntimeCanvasNode>).attach !== "function"
      ) {
        continue;
      }
      node.render();
      if (!node.isAttached) {
        node.attach();
      }
    }
  }

  subscribe(listener: CanvasHostListener): () => void {
    this.assertAvailable();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    const closingEvent: CanvasHostChangeEvent = {
      source: "closed",
      host: this
    };
    for (const listener of this.listeners) {
      try {
        listener(closingEvent);
      } catch (error) {
        console.error("Canvas Drawing host close listener failed:", error);
      }
    }
    this.nativeContentNodes.clear();
    this.nativeContentNodeData.clear();
    this.nativeEdgeData.clear();
    this.nativeContentNodeTargets.clear();
    this.notifyNativeContentNodeListeners([]);
    this.disposed = true;
    this.pendingImport = null;
    this.nativeContentNodeDomObserver?.disconnect();
    this.nativeContentNodeDomObserver = null;
    this.viewportDomObserver?.disconnect();
    this.viewportDomObserver = null;
    const window = this.canvas.wrapperEl.ownerDocument.defaultView;
    if (this.viewportNotificationFrame !== null) {
      window?.cancelAnimationFrame(this.viewportNotificationFrame);
      this.viewportNotificationFrame = null;
    }
    this.viewportNotificationScheduled = false;
    this.restoreNativeFolderDrop?.();
    this.restoreNativeFolderDrop = null;
    this.cancelPendingLoadNotification();
    this.resetNativeChangeLifecycle();
    this.disposeNativeContentNodeMounts();
    this.disposeNativeDrawingMounts();
    this.disposeToolbarMount();
    for (const layer of this.layers.values()) {
      layer.remove();
    }
    this.layers.clear();
    this.listeners.clear();
    this.nativeContentNodeListeners.clear();
  }

  belongsToView(value: unknown): boolean {
    return value === this.canvas.view;
  }

  handleCanvasReloaded(): void {
    if (this.disposed) {
      return;
    }
    this.pendingImport = null;
    this.resetNativeChangeLifecycle();
    const data = this.readRawCanvasData();
    this.materializeLoadedNativeNodes();
    this.syncDrawingFromData(data);
    this.reconcileNativeContentNodes(data, true);
    this.reconcileNativeEdgeData(data);
    this.reconcileNativeDrawingMounts();
    this.emitChange("loaded");
  }

  handleDataRequested(value: unknown): void {
    if (this.disposed || !isRawCanvasData(value)) {
      return;
    }
    // Obsidian 1.12.7 returns a fresh getData() object whose metadata object is
    // still shared with the selected native history snapshot. Mutating that
    // object in place contaminates the state Undo is about to restore. Replace
    // metadata on the returned envelope instead, so every history snapshot
    // remains immutable while save/import still receive the drawing block.
    // Native card blocks must follow copied/deleted nodes, but the global raw
    // block is already owned by this host. Keep it byte-for-byte until an
    // actual drawing transaction commits, so a passive Canvas autosave cannot
    // turn codec normalization into an unsolicited file migration.
    if (
      this.globalDrawing !== null &&
      this.pendingImport === null &&
      !this.committing
    ) {
      try {
        const combined = decodeDrawingStorage(
          this.globalDrawing,
          value.nodes
        );
        const storage = encodeDrawingStorage(
          combined,
          value.nodes.flatMap((node) =>
            typeof node.id === "string" ? [node.id] : []
          )
        );
        value.nodes = writeNativeCardDrawingStorage(
          value.nodes,
          storage.cards
        );
      } catch {
        // During native Undo, getData() briefly combines the new drawing state
        // with the older selected node snapshot. Preserve that envelope here;
        // handleHistory() consumes the authoritative snapshot immediately.
      }
    }

    if (this.drawingMetadataPresent) {
      value.metadata = {
        ...value.metadata,
        [CANVAS_DRAWING_METADATA_KEY]: cloneJson(this.rawGlobalDrawing)
      };
    } else if (
      Object.prototype.hasOwnProperty.call(
        value.metadata,
        CANVAS_DRAWING_METADATA_KEY
      )
    ) {
      const metadata = { ...value.metadata };
      Reflect.deleteProperty(metadata, CANVAS_DRAWING_METADATA_KEY);
      value.metadata = metadata;
    }
  }

  handleDataLoaded(value: unknown): void {
    if (this.disposed || !isRawCanvasData(value)) {
      return;
    }
    if (!this.committing) {
      this.pendingImport = null;
    }
    this.resetNativeChangeLifecycle();
    this.materializeLoadedNativeNodes();
    this.syncDrawingFromData(value);
    this.reconcileNativeContentNodes(value, true);
    this.reconcileNativeEdgeData(value);
    this.reconcileNativeDrawingMounts();
    const loaded = cloneJson(value);
    const token = ++this.pendingLoadNotification;
    queueMicrotask(() => {
      if (
        !this.disposed &&
        !this.committing &&
        token === this.pendingLoadNotification
      ) {
        this.recordLoadedVersion(loaded);
        this.emitChange("loaded");
      }
    });
  }

  handleHistory(source: "undo" | "redo"): void {
    if (this.disposed) {
      return;
    }
    this.cancelPendingLoadNotification();
    this.pendingImport = null;
    this.resetNativeChangeLifecycle();
    const historyData = this.readCurrentHistoryData();
    if (historyData === null) {
      this.fatalDiagnostic = {
        code: "canvas_contract_missing",
        capability: "canvas.history",
        message:
          "Canvas history no longer exposes the current JSON Canvas snapshot; drawing Undo/Redo is disabled."
      };
      this.emitChange(source);
      return;
    }
    this.syncDrawingFromData(historyData);
    this.reconcileNativeContentNodes(historyData, true);
    this.reconcileNativeEdgeData(historyData);
    this.reconcileNativeDrawingMounts();
    this.emitChange(source);
    this.scheduleImmediateSave();
  }

  /**
   * Native node events can arrive while Advanced Canvas is still resolving a
   * connection dropped on empty space. Keep the last valid workspace visible
   * until the tracked edge reaches a real node or is removed.
   */
  handleNativeChanged(): void {
    if (this.disposed) {
      return;
    }
    // importData() rebuilds a newly opened Canvas through intermediate native
    // node states. Advanced Canvas emits node events during that rebuild even
    // when getData() has not restored the complete JSON Canvas envelope yet.
    // The subsequent data-loaded event is authoritative; an intermediate
    // native event must neither fail the host nor publish a stale snapshot.
    const rawData = this.canvas.getData();
    if (!isRawCanvasData(rawData)) {
      this.cancelPendingNativeNotification();
      return;
    }
    let data = this.readRawCanvasData(rawData);
    if (this.peerNativeMutationDepth > 0) {
      this.cancelPendingNativeNotification();
      this.cancelPendingImmediateSave();
      return;
    }
    if (this.peerNativePreviewOriginals.size > 0) {
      if (!this.canvas.isDragging) {
        const candidate = workspaceFromData(data, this.requireDrawing(data));
        const restored: DrawingWorkspace = {
          ...candidate,
          nativeNodes: candidate.nativeNodes.map((node) => {
            const bounds = this.peerNativePreviewOriginals.get(node.id);
            return bounds === undefined
              ? node
              : { ...node, bounds: { ...bounds } };
          })
        };
        if (
          this.peerNativePreviewBaseRevision !== null &&
          getWorkspaceRevision(restored) ===
            this.peerNativePreviewBaseRevision
        ) {
          this.cancelPendingNativeNotification();
          this.cancelPendingImmediateSave();
          return;
        }
        // A simultaneous local edit owns the durable state. Restore only the
        // peer-projected bounds, then let the local semantic change continue.
        const originals = [...this.peerNativePreviewOriginals];
        this.withPeerNativeMutation(() => {
          for (const [id, bounds] of originals) {
            this.runtimeNativeNode(id)?.moveAndResize({ ...bounds });
          }
        });
        this.peerNativePreviewOriginals.clear();
        this.peerNativePreviewBaseRevision = null;
        data = this.readRawCanvasData();
      } else {
        // A local drag has taken ownership of the visible card state.
        this.peerNativePreviewOriginals.clear();
        this.peerNativePreviewBaseRevision = null;
        this.peerNativeSuppressedRevision = null;
      }
    }
    if (this.peerNativeSuppressedRevision !== null) {
      const revision = getWorkspaceRevision(
        workspaceFromData(data, this.requireDrawing(data))
      );
      if (revision === this.peerNativeSuppressedRevision) {
        this.cancelPendingNativeNotification();
        this.cancelPendingImmediateSave();
        return;
      }
      this.peerNativeSuppressedRevision = null;
    }
    this.syncDrawingFromData(data);
    this.reconcileNativeContentNodes(data, true);
    this.reconcileNativeEdgeData(data);
    this.reconcileNativeDrawingMounts();
    if (this.transientNativeEdgeIds.size > 0) {
      this.cancelPendingNativeNotification();
      return;
    }
    this.scheduleNativeNotification();
    if (!this.canvas.isDragging) {
      this.scheduleImmediateSave();
    }
  }

  /** Completes one native direct-manipulation or text-edit gesture. */
  handleNativeGestureSettled(): void {
    if (this.disposed) {
      return;
    }
    this.handleNativeChanged();
  }

  /**
   * Advanced Canvas represents an in-progress connection with a real edge
   * whose opposite endpoint is a temporary node absent from canvas.nodes.
   * Only that gesture-owned state is withheld; the same invalid topology
   * outside a connection gesture still reaches strict workspace validation.
   */
  handleNativeEdgeAdded(value: unknown): void {
    this.handleNativeEdgeMutation(value, true);
  }

  handleNativeEdgeChanged(value: unknown): void {
    this.handleNativeEdgeMutation(value, false);
  }

  private handleNativeEdgeMutation(
    value: unknown,
    newlyAdded: boolean
  ): void {
    if (this.disposed) {
      return;
    }
    const edge = readRuntimeNativeEdge(value);
    if (edge !== null) {
      const wasTransient = this.transientNativeEdgeIds.has(edge.id);
      const hasMissingEndpoint =
        !this.canvas.nodes.has(edge.fromNode) ||
        !this.canvas.nodes.has(edge.toNode);
      const connectionActive =
        this.canvas.canvasEl.classList.contains("is-connecting");
      const belongsToLiveAddedEdge =
        newlyAdded && this.canvas.edges.get(edge.id) === value;
      if (
        hasMissingEndpoint &&
        (wasTransient ||
          (newlyAdded
            ? belongsToLiveAddedEdge &&
              (connectionActive || runtimeEdgeHasDummyEndpoint(value))
            : connectionActive))
      ) {
        this.transientNativeEdgeIds.add(edge.id);
        this.cancelPendingNativeNotification();
        return;
      }
      if (wasTransient) {
        this.transientNativeEdgeIds.delete(edge.id);
      }
    }

    if (this.transientNativeEdgeIds.size > 0) {
      this.cancelPendingNativeNotification();
      return;
    }
    this.handleNativeChanged();
  }

  handleNativeEdgeRemoved(value: unknown): void {
    if (this.disposed) {
      return;
    }
    const id = readRuntimeElementId(value);
    if (id !== null) {
      this.transientNativeEdgeIds.delete(id);
    }
    if (this.transientNativeEdgeIds.size > 0) {
      this.cancelPendingNativeNotification();
      return;
    }
    this.handleNativeChanged();
  }

  emitChange(source: CanvasHostChangeSource): void {
    if (this.disposed) {
      return;
    }
    if (source === "selection" && this.peerSelectionTarget !== null) {
      const current = this.getNativeSelection();
      if (nativeSelectionsEqual(current, this.peerSelectionTarget)) {
        return;
      }
      this.peerSelectionTarget = null;
    }
    const event: CanvasHostChangeEvent = { source, host: this };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("Canvas Drawing host listener failed:", error);
      }
    }
  }

  /** Publishes at most one screen-space refresh for each painted frame. */
  handleViewportChanged(): void {
    if (this.disposed) {
      return;
    }
    if (this.peerViewportTarget !== null) {
      const current = this.getViewportState();
      if (viewportTargetsEqual(current, this.peerViewportTarget)) {
        return;
      }
      this.peerViewportTarget = null;
    }
    if (this.viewportNotificationScheduled) {
      return;
    }
    this.viewportNotificationScheduled = true;
    const window = this.canvas.wrapperEl.ownerDocument.defaultView;
    const publish = (): void => {
      this.viewportNotificationScheduled = false;
      this.viewportNotificationFrame = null;
      if (!this.disposed) {
        this.emitChange("viewport");
      }
    };
    if (window?.requestAnimationFrame === undefined) {
      queueMicrotask(publish);
      return;
    }
    this.viewportNotificationFrame = window.requestAnimationFrame(publish);
  }

  private reconcileNativeContentNodes(
    data: RawCanvasData,
    notify: boolean
  ): void {
    if (this.disposed) {
      return;
    }
    const nextState = readNativeContentNodeState(data);
    const next = nextState.nodes;
    const descriptorChanged = !nativeContentNodeMapsEqual(
      this.nativeContentNodes,
      next
    );
    this.nativeContentNodes = next;
    this.nativeContentNodeData = nextState.data;
    const targetChanged = this.reconcileNativeContentNodeTargets(false);
    if (notify && (descriptorChanged || targetChanged)) {
      this.notifyNativeContentNodeListeners(
        nativeContentNodeSnapshot(this.nativeContentNodes)
      );
    }
  }

  private reconcileNativeEdgeData(data: RawCanvasData): void {
    if (this.disposed) {
      return;
    }
    this.nativeEdgeData = readNativeEdgeDataState(data);
  }

  private reconcileNativeContentNodeTargets(notify: boolean): boolean {
    if (this.disposed) {
      return false;
    }
    const nextTargets = new Map<string, HTMLElement | null>();
    let changed = false;

    for (const [id, node] of this.nativeContentNodes) {
      const target = this.findNativeContentNodeContent(id);
      nextTargets.set(id, target);
      if (this.nativeContentNodeTargets.get(id) !== target) {
        changed = true;
      }
      const mount = this.nativeContentNodeMounts.get(id);
      if (mount === undefined) {
        continue;
      }
      mount.node = node;
      if (target === null) {
        mount.parent.remove();
      } else if (mount.parent.parentElement !== target) {
        target.append(mount.parent);
      }
      this.syncNativeContentNodePresentation(mount);
      this.syncNativeContentNodeInteraction(mount);
    }

    for (const [id, mount] of this.nativeContentNodeMounts) {
      if (this.nativeContentNodes.has(id)) {
        continue;
      }
      mount.parent.remove();
    }
    for (const id of this.nativeContentNodeTargets.keys()) {
      if (!nextTargets.has(id)) {
        changed = true;
      }
    }

    this.nativeContentNodeTargets = nextTargets;
    if (notify && changed) {
      this.notifyNativeContentNodeListeners(
        nativeContentNodeSnapshot(this.nativeContentNodes)
      );
    }
    return changed;
  }

  private reconcileNativeDrawingMounts(): void {
    if (this.disposed) {
      return;
    }
    for (const state of this.nativeDrawingMounts.values()) {
      this.reconcileNativeDrawingMount(state);
    }
  }

  private reconcileNativeDrawingMount(state: NativeDrawingMountState): void {
    const target = this.findNativeNodeContainer(state.id);
    if (target === null) {
      state.parent.remove();
    } else if (state.parent.parentElement !== target) {
      target.prepend(state.parent);
    }
  }

  private findNativeNodeContainer(id: string): HTMLElement | null {
    const runtime = this.canvas.nodes.get(id);
    const nodeRoot = asElement(runtime?.nodeEl);
    if (
      runtime === undefined ||
      nodeRoot === null ||
      !containsTarget(this.canvas.canvasEl, nodeRoot)
    ) {
      return null;
    }
    const target = nodeRoot.querySelector(`.${NATIVE_NODE_CONTAINER_CLASS}`);
    return isHtmlElement(target) && containsTarget(nodeRoot, target)
      ? target
      : null;
  }

  private makeNativeDrawingMountLease(
    state: NativeDrawingMountState
  ): NativeCanvasDrawingMount {
    let released = false;
    return {
      parent: state.parent,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        state.leases = Math.max(0, state.leases - 1);
        if (
          state.leases === 0 &&
          this.nativeDrawingMounts.get(state.id) === state
        ) {
          state.parent.remove();
          this.nativeDrawingMounts.delete(state.id);
        }
      }
    };
  }

  private disposeNativeDrawingMounts(): void {
    for (const state of this.nativeDrawingMounts.values()) {
      state.parent.remove();
    }
    this.nativeDrawingMounts.clear();
  }

  private findNativeContentNodeContent(id: string): HTMLElement | null {
    const descriptor = this.nativeContentNodes.get(id);
    const runtime = this.canvas.nodes.get(id);
    if (
      descriptor === undefined ||
      runtime === undefined ||
      typeof runtime.getData !== "function" ||
      !runtimeMatchesContentNode(runtime, descriptor)
    ) {
      return null;
    }
    const nodeRoot = asElement(runtime.nodeEl);
    if (
      nodeRoot === null ||
      !containsTarget(this.canvas.canvasEl, nodeRoot)
    ) {
      return null;
    }
    const direct = asElement(runtime.contentEl);
    if (
      direct !== null &&
      direct.classList.contains(NATIVE_CONTENT_NODE_CLASS) &&
      containsTarget(nodeRoot, direct) &&
      isHtmlElement(direct)
    ) {
      return direct;
    }
    const content = nodeRoot.querySelector(
      `.${NATIVE_CONTENT_NODE_CLASS}`
    );
    return isHtmlElement(content) && containsTarget(nodeRoot, content)
      ? content
      : null;
  }

  private makeNativeContentNodeMountLease(
    state: NativeContentNodeMountState
  ): NativeCanvasContentNodeMount {
    let released = false;
    let interactive = false;
    let widget = false;
    return {
      get node() {
        return state.node;
      },
      parent: state.parent,
      setInteractive: (next) => {
        if (released) {
          return;
        }
        if (next === interactive) {
          if (next) {
            this.syncNativeContentNodeInteraction(state);
          }
          return;
        }
        interactive = next;
        state.interactiveLeases = Math.max(
          0,
          state.interactiveLeases + (next ? 1 : -1)
        );
        this.syncNativeContentNodeInteraction(state);
      },
      setPresentation: (presentation) => {
        const next = presentation === "widget";
        if (released || next === widget) {
          return;
        }
        widget = next;
        state.widgetLeases = Math.max(
          0,
          state.widgetLeases + (next ? 1 : -1)
        );
        this.syncNativeContentNodePresentation(state);
      },
      release: () => {
        if (released) {
          return;
        }
        released = true;
        if (interactive) {
          interactive = false;
          state.interactiveLeases = Math.max(
            0,
            state.interactiveLeases - 1
          );
          this.syncNativeContentNodeInteraction(state);
        }
        if (widget) {
          widget = false;
          state.widgetLeases = Math.max(0, state.widgetLeases - 1);
          this.syncNativeContentNodePresentation(state);
        }
        state.leases = Math.max(0, state.leases - 1);
        if (
          state.leases === 0 &&
          this.nativeContentNodeMounts.get(state.id) === state
        ) {
          this.restoreNativeContentNodeInteraction(state);
          state.parent.remove();
          this.nativeContentNodeMounts.delete(state.id);
        }
      }
    };
  }

  private disposeNativeContentNodeMounts(): void {
    for (const state of this.nativeContentNodeMounts.values()) {
      this.restoreNativeContentNodePresentation(state);
      this.restoreNativeContentNodeInteraction(state);
      state.parent.remove();
    }
    this.nativeContentNodeMounts.clear();
  }

  private syncNativeContentNodePresentation(
    state: NativeContentNodeMountState
  ): void {
    const root = asElement(this.canvas.nodes.get(state.id)?.nodeEl);
    const container = this.findNativeNodeContainer(state.id);
    const content = this.findNativeContentNodeContent(state.id);
    const current = state.presentationRuntime;
    if (
      current !== null &&
      (state.widgetLeases === 0 ||
        current.root !== root ||
        current.container !== container ||
        current.content !== content ||
        current.grip.parentElement !== current.container)
    ) {
      this.restoreNativeContentNodePresentation(state);
    }
    if (
      state.widgetLeases === 0 ||
      !isHtmlElement(root) ||
      container === null ||
      content === null ||
      state.presentationRuntime !== null
    ) {
      return;
    }
    root.classList.add(NATIVE_WIDGET_NODE_CLASS);
    container.classList.add(NATIVE_WIDGET_CONTAINER_CLASS);
    content.classList.add(NATIVE_WIDGET_CONTENT_CLASS);
    const grip = createNativeWidgetGrip(root.ownerDocument, state.id);
    container.append(grip);
    const runtime: NativeWidgetPresentationRuntime = {
      root,
      container,
      content,
      grip,
      dragPointerId: null,
      releaseGripListeners: () => undefined
    };
    state.presentationRuntime = runtime;
    runtime.releaseGripListeners = this.bindNativeWidgetGrip(state, runtime);
  }

  private restoreNativeContentNodePresentation(
    state: NativeContentNodeMountState
  ): void {
    const current = state.presentationRuntime;
    if (current === null) {
      return;
    }
    state.presentationRuntime = null;
    current.root.classList.remove(NATIVE_WIDGET_NODE_CLASS);
    current.container.classList.remove(NATIVE_WIDGET_CONTAINER_CLASS);
    current.content.classList.remove(NATIVE_WIDGET_CONTENT_CLASS);
    current.releaseGripListeners();
    current.grip.remove();
  }

  private bindNativeWidgetGrip(
    state: NativeContentNodeMountState,
    presentation: NativeWidgetPresentationRuntime
  ): () => void {
    const { grip } = presentation;
    const view = grip.ownerDocument.defaultView;
    const start = (event: PointerEvent): void => {
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        state.presentationRuntime !== presentation
      ) {
        return;
      }
      presentation.dragPointerId = event.pointerId;
      grip.setAttribute(NATIVE_WIDGET_DRAGGING_ATTRIBUTE, "true");
      const runtime = this.canvas.nodes.get(state.id);
      if (
        runtime === undefined ||
        typeof runtime.setIsEditing !== "function" ||
        runtime.isEditing !== true
      ) {
        return;
      }
      runtime.setIsEditing(false);
    };
    const restoreInteraction = (): void => {
      if (presentation.dragPointerId === null) {
        return;
      }
      presentation.dragPointerId = null;
      grip.removeAttribute(NATIVE_WIDGET_DRAGGING_ATTRIBUTE);
      queueMicrotask(() => {
        if (
          !this.disposed &&
          state.presentationRuntime === presentation
        ) {
          this.syncNativeContentNodeInteraction(state);
        }
      });
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId === presentation.dragPointerId) {
        restoreInteraction();
      }
    };
    const blur = (): void => restoreInteraction();
    grip.addEventListener("pointerdown", start);
    const windowTarget =
      typeof view?.addEventListener === "function"
        ? view
        : grip;
    windowTarget.addEventListener("pointerup", finish as EventListener, true);
    windowTarget.addEventListener(
      "pointercancel",
      finish as EventListener,
      true
    );
    view?.addEventListener("blur", blur);
    return () => {
      grip.removeEventListener("pointerdown", start);
      windowTarget.removeEventListener(
        "pointerup",
        finish as EventListener,
        true
      );
      windowTarget.removeEventListener(
        "pointercancel",
        finish as EventListener,
        true
      );
      view?.removeEventListener("blur", blur);
      presentation.dragPointerId = null;
      grip.removeAttribute(NATIVE_WIDGET_DRAGGING_ATTRIBUTE);
    };
  }

  private syncNativeContentNodeInteraction(
    state: NativeContentNodeMountState
  ): void {
    const runtime =
      state.interactiveLeases > 0
        ? (this.canvas.nodes.get(state.id) ?? null)
        : null;
    if (state.interactionRuntime?.element !== runtime) {
      this.restoreNativeContentNodeInteraction(state);
    }
    if (runtime === null) {
      return;
    }
    if (typeof state.presentationRuntime?.dragPointerId === "number") {
      this.syncNativeContentNodeInteractionBlocker(state);
      return;
    }
    const setIsEditing = runtime.setIsEditing;
    if (
      typeof runtime.isEditing !== "boolean" ||
      typeof setIsEditing !== "function"
    ) {
      throw new CanvasHostError(
        "host_unavailable",
        `Native content node "${state.id}" cannot enter embedded interaction mode.`
      );
    }
    const entering = state.interactionRuntime === null;
    if (entering) {
      state.interactionRuntime = {
        element: runtime,
        wasEditing: runtime.isEditing,
        wasFocused: runtime.isFocused === true,
        blocker: null
      };
    }
    if (!runtime.isEditing) {
      try {
        setIsEditing.call(runtime, true);
      } catch (error) {
        if (entering) {
          state.interactionRuntime = null;
        }
        throw new CanvasHostError(
          "host_unavailable",
          `Native content node "${state.id}" rejected embedded interaction mode: ${errorMessage(error)}`
        );
      }
    }
    this.syncNativeContentNodeInteractionBlocker(state);
  }

  private restoreNativeContentNodeInteraction(
    state: NativeContentNodeMountState
  ): void {
    const snapshot = state.interactionRuntime;
    if (snapshot === null) {
      return;
    }
    state.interactionRuntime = null;
    this.restoreNativeContentNodeInteractionBlocker(snapshot);
    if (
      this.canvas.nodes.get(state.id) === snapshot.element &&
      !snapshot.wasFocused &&
      snapshot.element.isFocused === true &&
      typeof snapshot.element.blur === "function"
    ) {
      snapshot.element.blur();
    }
    if (
      this.canvas.nodes.get(state.id) === snapshot.element &&
      typeof snapshot.element.setIsEditing === "function"
    ) {
      snapshot.element.setIsEditing(snapshot.wasEditing);
    }
  }

  private syncNativeContentNodeInteractionBlocker(
    state: NativeContentNodeMountState
  ): void {
    const interaction = state.interactionRuntime;
    if (interaction === null) {
      return;
    }
    const blocker = this.findNativeContentNodeBlocker(state.id);
    if (interaction.blocker?.element !== blocker) {
      this.restoreNativeContentNodeInteractionBlocker(interaction);
    }
    if (blocker === null || interaction.blocker !== null) {
      return;
    }
    interaction.blocker = {
      element: blocker
    };
    blocker.classList.add(NATIVE_CONTENT_NODE_INTERACTIVE_BLOCKER_CLASS);
  }

  private restoreNativeContentNodeInteractionBlocker(interaction: {
    blocker: {
      readonly element: HTMLElement;
    } | null;
  }): void {
    const blocker = interaction.blocker;
    if (blocker === null) {
      return;
    }
    interaction.blocker = null;
    blocker.element.classList.remove(
      NATIVE_CONTENT_NODE_INTERACTIVE_BLOCKER_CLASS
    );
  }

  private findNativeContentNodeBlocker(id: string): HTMLElement | null {
    const runtime = this.canvas.nodes.get(id);
    const nodeRoot = asElement(runtime?.nodeEl);
    if (runtime === undefined || nodeRoot === null) {
      return null;
    }
    const direct = asElement(runtime.contentBlockerEl);
    if (
      direct !== null &&
      containsTarget(nodeRoot, direct) &&
      isHtmlElement(direct)
    ) {
      return direct;
    }
    const blocker = nodeRoot.querySelector(
      `.${NATIVE_CONTENT_NODE_BLOCKER_CLASS}`
    );
    return isHtmlElement(blocker) && containsTarget(nodeRoot, blocker)
      ? blocker
      : null;
  }

  private notifyNativeContentNodeListeners(
    nodes: readonly NativeCanvasContentNode[]
  ): void {
    for (const listener of this.nativeContentNodeListeners) {
      this.notifyNativeContentNodeListener(listener, nodes);
    }
  }

  private notifyNativeContentNodeListener(
    listener: NativeCanvasContentNodeListener,
    nodes: readonly NativeCanvasContentNode[]
  ): void {
    try {
      listener(nodes);
    } catch (error) {
      console.error(
        "Canvas Drawing native content-node listener failed:",
        error
      );
    }
  }

  private readRawCanvasData(
    value: unknown = this.canvas.getData()
  ): RawCanvasData {
    if (!isRawCanvasData(value)) {
      throw new CanvasHostError(
        "host_unavailable",
        "Advanced Canvas returned data outside the expected JSON Canvas contract."
      );
    }
    const data = value;
    const pending = this.pendingImport;
    if (pending === null) {
      return data;
    }
    try {
      const observedRevision = getWorkspaceRevision(
        workspaceFromData(data, this.requireDrawing(data))
      );
      if (observedRevision === pending.revision) {
        this.pendingImport = null;
        return data;
      }
    } catch {
      // A partially rebuilt native graph can temporarily violate topology.
      // The accepted import below remains the transaction result until the
      // runtime exposes a complete revision again.
    }
    if (Date.now() >= pending.expiresAt) {
      this.pendingImport = null;
      const error = new CanvasHostError(
        "commit_indeterminate",
        `Canvas accepted revision ${pending.revision}, but its runtime did not converge.`
      );
      this.markCommitIndeterminate(error);
      throw error;
    }
    return cloneJson(pending.data);
  }

  private createToolbarMount(): ToolbarMountState {
    return {
      parent: this.canvas.wrapperEl,
      placement: "left-rail",
      leases: 0
    };
  }

  private releaseToolbarMount(state: ToolbarMountState): void {
    if (this.toolbarMount !== state) {
      return;
    }
    state.leases = Math.max(0, state.leases - 1);
    if (state.leases === 0) {
      this.toolbarMount = null;
    }
  }

  private disposeToolbarMount(): void {
    const state = this.toolbarMount;
    if (state === null) {
      return;
    }
    this.toolbarMount = null;
  }

  private findCardMenu(): HTMLElement | null {
    const direct = this.canvas.cardMenuEl;
    if (
      isHtmlElement(direct) &&
      containsTarget(this.canvas.wrapperEl, direct)
    ) {
      return direct;
    }
    return queryElement(this.canvas.wrapperEl, ".canvas-card-menu");
  }

  private readCurrentHistoryData(): RawCanvasData | null {
    const { current, data } = this.canvas.history;
    const snapshot = data[current];
    return isRawCanvasData(snapshot) ? snapshot : null;
  }

  private syncDrawingFromData(data: RawCanvasData): void {
    const raw = data.metadata[CANVAS_DRAWING_METADATA_KEY];
    this.drawingMetadataPresent = raw !== undefined;
    this.rawGlobalDrawing =
      !this.drawingMetadataPresent
        ? encodeDrawingStorage(createEmptyDrawingDocument(), []).globalValue
        : cloneJson(raw);
    try {
      const globalDrawing = decodeDrawingDocument(this.rawGlobalDrawing);
      decodeDrawingStorage(globalDrawing, data.nodes);
      this.globalDrawing = globalDrawing;
      this.drawingDiagnostic = null;
    } catch (error) {
      this.globalDrawing = null;
      this.drawingDiagnostic = {
        code: "drawing_decode_failed",
        capability: `metadata.${CANVAS_DRAWING_METADATA_KEY}`,
        message:
          `Drawing storage cannot be decoded; editing is disabled and the raw value will be preserved: ` +
          errorMessage(error)
      };
    }
  }

  private requireDrawing(data: RawCanvasData): DrawingDocument {
    if (this.globalDrawing === null) {
      throw new CanvasHostError(
        "host_unavailable",
        this.drawingDiagnostic?.message ?? "Drawing storage is unavailable."
      );
    }
    try {
      return decodeDrawingStorage(this.globalDrawing, data.nodes);
    } catch (error) {
      this.drawingDiagnostic = {
        code: "drawing_decode_failed",
        capability: `metadata.${CANVAS_DRAWING_METADATA_KEY}`,
        message:
          `Drawing storage cannot be decoded; editing is disabled and the raw value will be preserved: ` +
          errorMessage(error)
      };
      throw new CanvasHostError(
        "host_unavailable",
        this.drawingDiagnostic.message
      );
    }
  }

  private assertAvailable(): void {
    const capabilities = this.getCapabilities();
    if (!capabilities.ok) {
      throw new CanvasHostError(
        this.fatalDiagnostic?.code === "commit_indeterminate"
          ? "commit_indeterminate"
          : "host_unavailable",
        capabilities.diagnostics
          .map((diagnostic) => diagnostic.message)
          .join(" ")
      );
    }
  }

  private cancelPendingLoadNotification(): void {
    this.pendingLoadNotification += 1;
  }

  /**
   * Obsidian has already imported this file version into the open Canvas.
   * If it is not the snapshot currently selected by native history, append it
   * once. Undo/redo imports are cancelled by handleHistory before this
   * microtask runs, so they never become new history entries.
   */
  private recordLoadedVersion(data: RawCanvasData): void {
    const selected = this.readCurrentHistoryData();
    if (selected === null || canvasDataEqual(selected, data)) {
      return;
    }
    this.canvas.requestPushHistory.run();
    const afterFlush = this.readCurrentHistoryData();
    if (afterFlush !== null && canvasDataEqual(afterFlush, data)) {
      return;
    }
    this.canvas.pushHistory(cloneJson(data));
  }

  private scheduleNativeNotification(): void {
    const token = ++this.pendingNativeNotification;
    queueMicrotask(() => {
      if (
        !this.disposed &&
        !this.committing &&
        this.transientNativeEdgeIds.size === 0 &&
        token === this.pendingNativeNotification
      ) {
        this.emitChange("native");
      }
    });
  }

  private cancelPendingNativeNotification(): void {
    this.pendingNativeNotification += 1;
  }

  /**
   * Canvas already owns the accepted in-memory state. Ask its own view to
   * persist that state now, bypassing only the normal autosave wait.
   */
  private requestImmediateSave(): void {
    this.canvas.requestSave(false);
    const saveImmediately = this.canvas.view.saveImmediately;
    if (typeof saveImmediately !== "function") {
      return;
    }
    try {
      const pending = saveImmediately.call(this.canvas.view);
      void Promise.resolve(pending).then(
        () => {
          this.reportedImmediateSaveError = null;
        },
        (error: unknown) => this.reportImmediateSaveError(error)
      );
    } catch (error) {
      this.reportImmediateSaveError(error);
    }
  }

  /** Coalesces the event burst produced by one native gesture. */
  private scheduleImmediateSave(): void {
    const token = ++this.pendingImmediateSave;
    queueMicrotask(() => {
      if (
        !this.disposed &&
        !this.committing &&
        !this.canvas.isDragging &&
        this.transientNativeEdgeIds.size === 0 &&
        token === this.pendingImmediateSave
      ) {
        this.requestImmediateSave();
      }
    });
  }

  private cancelPendingImmediateSave(): void {
    this.pendingImmediateSave += 1;
  }

  private reportImmediateSaveError(error: unknown): void {
    const detail = errorMessage(error);
    if (this.reportedImmediateSaveError === detail) {
      return;
    }
    this.reportedImmediateSaveError = detail;
    console.error("Canvas Drawing immediate Canvas save failed:", error);
  }

  private resetNativeChangeLifecycle(): void {
    this.cancelPendingNativeNotification();
    this.cancelPendingImmediateSave();
    this.transientNativeEdgeIds.clear();
    this.peerNativePreviewOriginals.clear();
    this.peerNativePreviewBaseRevision = null;
    this.peerNativeSuppressedRevision = null;
  }

  private markCommitIndeterminate(
    error: unknown,
    rollbackError?: unknown
  ): void {
    this.fatalDiagnostic = {
      code: "commit_indeterminate",
      message:
        `Canvas commit became indeterminate after native state changed: ${errorMessage(error)}` +
        (rollbackError === undefined
          ? ""
          : ` Rollback also failed: ${errorMessage(rollbackError)}`)
    };
  }
}

/**
 * Obsidian already owns folder drag-and-drop and recursively chooses the files
 * that become cards. Extend only that native factory call with one ordinary
 * group; the surrounding native drop still owns save, history and selection.
 */
function installNativeFolderDropGrouping(
  canvas: RuntimeCanvas
): (() => void) | null {
  const nativeCreateFileNodes = canvas.createFileNodes;
  const nativeCreateGroupNode = canvas.createGroupNode;
  if (
    typeof nativeCreateFileNodes !== "function" ||
    typeof nativeCreateGroupNode !== "function"
  ) {
    return null;
  }

  const ownDescriptor = Object.getOwnPropertyDescriptor(
    canvas,
    "createFileNodes"
  );
  const groupedCreateFileNodes = function (
    this: RuntimeCanvas,
    files: readonly unknown[],
    position: Point
  ): RuntimeCanvasNode[] {
    const folderName = draggedFolderName(this);
    const nodes = nativeCreateFileNodes.call(this, files, position);
    if (folderName === null) {
      return nodes;
    }

    try {
      const bounds = unionRects(
        nodes.map((node) => {
          const box = node.getBBox();
          return {
            x: box.minX,
            y: box.minY,
            width: box.maxX - box.minX,
            height: box.maxY - box.minY
          };
        })
      );
      const frame =
        bounds === null
          ? { pos: position }
          : {
              pos: {
                x: bounds.x - NATIVE_FOLDER_GROUP_PADDING,
                y: bounds.y - NATIVE_FOLDER_GROUP_PADDING
              },
              size: {
                width: bounds.width + NATIVE_FOLDER_GROUP_PADDING * 2,
                height: bounds.height + NATIVE_FOLDER_GROUP_PADDING * 2
              }
            };
      nativeCreateGroupNode.call(this, {
        ...frame,
        label: folderName,
        save: false,
        focus: false
      });
    } catch (error) {
      // The folder's cards are still the native result. Let Obsidian finish
      // its one save rather than leaving a half-finished drop gesture.
      console.error("Canvas Drawing could not group a dropped folder:", error);
    }
    return nodes;
  };

  Object.defineProperty(canvas, "createFileNodes", {
    configurable: true,
    writable: true,
    value: groupedCreateFileNodes
  });

  return () => {
    if (canvas.createFileNodes !== groupedCreateFileNodes) {
      return;
    }
    if (ownDescriptor === undefined) {
      delete canvas.createFileNodes;
    } else {
      Object.defineProperty(canvas, "createFileNodes", ownDescriptor);
    }
  };
}

function draggedFolderName(canvas: RuntimeCanvas): string | null {
  const draggable = canvas.app?.dragManager?.draggable;
  if (
    !isObject(draggable) ||
    draggable.type !== "folder" ||
    !isObject(draggable.file) ||
    typeof draggable.file.name !== "string" ||
    draggable.file.name.length === 0
  ) {
    return null;
  }
  return draggable.file.name;
}

function probeAdvancedCanvas(app: App, candidate: object): HostProbe {
  const diagnostics: CanvasHostDiagnostic[] = [];
  const obsidianApiCompatible = hasObsidianWorkspaceContract(app);
  const plugin = getAdvancedCanvasPlugin(app);
  const advancedCanvasVersion = getManifestVersion(plugin);
  const runtime = asRuntimeCanvas(candidate);
  const dataEventObserved = { value: false };
  let data: RawCanvasData | null = null;

  if (plugin === null) {
    diagnostics.push({
      code: "advanced_canvas_missing",
      capability: "advanced-canvas",
      message:
        "Advanced Canvas 6.5.0 is required. Install and enable it from Settings → Community plugins, then reopen the Canvas."
    });
  }
  if (
    plugin !== null &&
    advancedCanvasVersion !== ADVANCED_CANVAS_TARGET_VERSION
  ) {
    diagnostics.push({
      code: "advanced_canvas_version_mismatch",
      capability: "advanced-canvas.version",
      message:
        `Advanced Canvas ${ADVANCED_CANVAS_TARGET_VERSION} is required; ` +
        `version ${String(advancedCanvasVersion)} is active. Update it from Settings → Community plugins.`
    });
  }
  if (!obsidianApiCompatible) {
    diagnostics.push({
      code: "canvas_contract_missing",
      capability: "obsidian.workspace",
      message:
        "Obsidian does not expose the workspace event and leaf lifecycle required by the host."
    });
  }

  if (runtime === null) {
    diagnostics.push({
      code: "canvas_contract_missing",
      capability: "runtime",
      message:
        "The active Canvas does not expose the required host methods and collections."
    });
  } else {
    const ref = onWorkspaceEvent(
      app,
      ADVANCED_CANVAS_EVENTS.dataRequested,
      (...args: unknown[]) => {
        if (args[0] === candidate) {
          dataEventObserved.value = true;
        }
      }
    );
    try {
      const value = runtime.getData();
      if (isRawCanvasData(value)) {
        data = value;
      } else {
        diagnostics.push({
          code: "canvas_contract_missing",
          capability: "getData",
          message:
            "Canvas getData() did not return nodes, edges and metadata objects."
        });
      }
    } catch (error) {
      diagnostics.push({
        code: "canvas_contract_missing",
        capability: "getData",
        message: `Canvas getData() probe failed: ${errorMessage(error)}`
      });
    } finally {
      app.workspace.offref(ref);
    }

    if (!runtime.canvasEl.isConnected || !runtime.wrapperEl.isConnected) {
      diagnostics.push({
        code: "canvas_dom_detached",
        capability: "worldSvgPlanes",
        message: "The Canvas DOM is not attached to the active workspace."
      });
    }
  }

  if (!dataEventObserved.value) {
    diagnostics.push({
      code: "advanced_canvas_events_missing",
      capability: ADVANCED_CANVAS_EVENTS.dataRequested,
      message:
        "Calling Canvas getData() did not emit Advanced Canvas data-requested; the patched event contract is unavailable."
    });
  }

  if (runtime !== null && getCanvasFilePath(runtime) === null) {
    diagnostics.push({
      code: "canvas_contract_missing",
      capability: "canvas.view.file.path",
      message: "The Canvas host has no stable vault-relative file path."
    });
  }

  if (
    runtime !== null &&
    typeof runtime.view.saveImmediately !== "function"
  ) {
    diagnostics.push({
      code: "canvas_contract_missing",
      capability: "canvas.view.saveImmediately",
      message:
        "Obsidian Canvas does not expose the immediate native save boundary required for live device propagation."
    });
  }

  const metadataVersion =
    data === null || typeof data.metadata.version !== "string"
      ? null
      : data.metadata.version;
  if (data !== null && metadataVersion !== ADVANCED_JSON_CANVAS_TARGET_VERSION) {
    diagnostics.push({
      code: "canvas_metadata_missing",
      capability: "metadata.version",
      message:
        `Advanced JSON Canvas metadata ${String(metadataVersion)} is unsupported; ` +
        `expected ${ADVANCED_JSON_CANVAS_TARGET_VERSION}.`
    });
  }

  const capabilities: CanvasHostCapabilities = {
    ok: diagnostics.length === 0,
    target: {
      obsidian: "1.12.7",
      advancedCanvas: ADVANCED_CANVAS_TARGET_VERSION,
      metadata: ADVANCED_JSON_CANVAS_TARGET_VERSION
    },
    detected: {
      obsidianApiCompatible,
      advancedCanvasActive: plugin !== null,
      advancedCanvasVersion,
      metadataVersion,
      filePath: runtime === null ? null : getCanvasFilePath(runtime)
    },
    features: {
      lifecycleEvents: plugin !== null && dataEventObserved.value,
      dataEvents: dataEventObserved.value,
      worldSvgPlanes:
        runtime !== null &&
        runtime.canvasEl.isConnected &&
        runtime.wrapperEl.isConnected,
      clientToWorld: runtime !== null,
      viewportBounds: runtime !== null,
      nativeHistory: runtime !== null,
      nativeSaveScheduling:
        runtime !== null &&
        typeof runtime.view.saveImmediately === "function",
      nativeSelection: runtime !== null,
      readonlyState: runtime !== null
    },
    diagnostics
  };

  return {
    canvas: capabilities.ok ? runtime : null,
    data: capabilities.ok ? data : null,
    capabilities
  };
}

function asRuntimeCanvas(value: unknown): RuntimeCanvas | null {
  if (!isObject(value)) {
    return null;
  }
  const candidate = value as Partial<RuntimeCanvas>;
  if (
    !isObject(candidate.view) ||
    !isHtmlElement(candidate.canvasEl) ||
    !isStringMap(candidate.nodes) ||
    !isStringMap(candidate.edges) ||
    !isSetLike(candidate.selection) ||
    !isRuntimeCanvasHistory(candidate.history) ||
    !isHtmlElement(candidate.wrapperEl) ||
    typeof candidate.readonly !== "boolean" ||
    typeof candidate.isDragging !== "boolean" ||
    typeof candidate.getData !== "function" ||
    typeof candidate.importData !== "function" ||
    typeof candidate.createFileNodes !== "function" ||
    typeof candidate.createGroupNode !== "function" ||
    typeof candidate.undo !== "function" ||
    typeof candidate.redo !== "function" ||
    typeof candidate.pushHistory !== "function" ||
    !hasRunMethod(candidate.requestPushHistory) ||
    typeof candidate.requestSave !== "function" ||
    typeof candidate.posFromClient !== "function" ||
    typeof candidate.hitTestNode !== "function" ||
    typeof candidate.getViewportBBox !== "function" ||
    typeof candidate.deselectAll !== "function" ||
    typeof candidate.updateSelection !== "function"
  ) {
    return null;
  }
  return candidate as RuntimeCanvas;
}

function isRuntimeCanvasHistory(
  value: unknown
): value is RuntimeCanvasHistory {
  if (!isObject(value)) {
    return false;
  }
  const { current, data } = value;
  return (
    Number.isSafeInteger(current) &&
    (current as number) >= 0 &&
    Array.isArray(data) &&
    (current as number) < data.length &&
    isRawCanvasData(data[current as number])
  );
}

function hasRunMethod(
  value: unknown
): value is { readonly run: () => void } {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { readonly run?: unknown }).run === "function"
  );
}

function getCanvasFromLeaf(leaf: WorkspaceLeaf | null): object | null {
  if (leaf === null || !isObject(leaf.view)) {
    return null;
  }
  const view = leaf.view as unknown as RuntimeCanvasView;
  return isObject(view.canvas) ? view.canvas : null;
}

function getCanvasFilePath(canvas: RuntimeCanvas): string | null {
  const path = canvas.view.file?.path;
  return typeof path === "string" ? path : null;
}

function getAdvancedCanvasPlugin(app: App): object | null {
  const plugins = (app as unknown as { readonly plugins?: unknown }).plugins;
  if (!isObject(plugins)) {
    return null;
  }
  const getPlugin = plugins.getPlugin;
  if (typeof getPlugin !== "function") {
    return null;
  }
  const plugin = getPlugin.call(plugins, "advanced-canvas") as unknown;
  return isObject(plugin) ? plugin : null;
}

function hasObsidianWorkspaceContract(app: App): boolean {
  const workspace = app.workspace as unknown as UnknownRecord;
  return (
    typeof workspace.on === "function" &&
    typeof workspace.offref === "function" &&
    typeof workspace.getLeavesOfType === "function" &&
    typeof workspace.getMostRecentLeaf === "function"
  );
}

function currentElectronWebContents(): ElectronWebContents | null {
  try {
    const runtimeRequire = (
      globalThis as unknown as {
        readonly require?: (specifier: string) => unknown;
      }
    ).require;
    if (runtimeRequire === undefined) {
      return null;
    }
    const electron = runtimeRequire("electron") as {
      readonly remote?: {
        getCurrentWebContents?: () => ElectronWebContents;
      };
    };
    return electron.remote?.getCurrentWebContents?.() ?? null;
  } catch {
    return null;
  }
}

function nextRenderTick(window: Window): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let frame = 0;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeout);
      window.cancelAnimationFrame(frame);
      resolve();
    };
    const timeout = window.setTimeout(finish, 50);
    frame = window.requestAnimationFrame(finish);
  });
}

function rectsIntersect(left: Rect, right: Rect): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

function screenRectsNear(
  actual: DOMRect,
  expected: Rect,
  tolerance = 2
): boolean {
  return (
    Math.abs(actual.x - expected.x) <= tolerance &&
    Math.abs(actual.y - expected.y) <= tolerance &&
    Math.abs(actual.width - expected.width) <= tolerance &&
    Math.abs(actual.height - expected.height) <= tolerance
  );
}

export function hasPendingVisualContent(
  root: Element,
  node: NativeCanvasNode
): boolean {
  const renderedMath = root.querySelector(".math.is-loaded") !== null;
  const renderedText = root.textContent.trim().length > 0;
  const sourceText = node.type === "text" ? node.text?.trim() ?? "" : "";
  const expectsMath = containsObsidianMath(sourceText);
  return (
    root.getAttribute("aria-busy") === "true" ||
    root.querySelector('[aria-busy="true"]') !== null ||
    root.querySelector(".math:not(.is-loaded)") !== null ||
    (expectsMath && !renderedMath) ||
    (sourceText.length > 0 && !expectsMath && !renderedText)
  );
}

function containsObsidianMath(source: string): boolean {
  return /(?:\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]+?\$)/u.test(
    source
  );
}

export function documentFontsReady(document: Document): boolean {
  return document.fonts.status === "loaded";
}

function onWorkspaceEvent(
  app: App,
  event: string,
  listener: (...args: unknown[]) => void
): EventRef {
  const workspace = app.workspace as unknown as {
    on(name: string, callback: (...args: unknown[]) => void): EventRef;
  };
  return workspace.on(event, listener);
}

function getManifestVersion(plugin: object | null): string | null {
  if (plugin === null) {
    return null;
  }
  const manifest = (plugin as UnknownRecord).manifest;
  if (!isObject(manifest)) {
    return null;
  }
  return typeof manifest.version === "string" ? manifest.version : null;
}

function workspaceFromData(
  data: RawCanvasData,
  document: DrawingDocument
): DrawingWorkspace {
  const nativeNodes = data.nodes.map(parseNativeNode);
  const nativeEdges = data.edges.map(parseNativeEdge);
  return normalizeWorkspace({ document, nativeNodes, nativeEdges });
}

function readNativeContentNodeState(
  data: RawCanvasData
): {
  readonly nodes: Map<string, NativeCanvasContentNode>;
  readonly data: Map<string, JsonObject>;
} {
  const nodes = new Map<string, NativeCanvasContentNode>();
  const nodeData = new Map<string, JsonObject>();
  for (const value of data.nodes) {
    if (typeof value.id !== "string") {
      continue;
    }
    const bounds = parseNodeBounds(value);
    if (bounds === undefined) {
      continue;
    }
    // Every ordinary node stays available to read-only consumers. Only text
    // and file cards additionally participate in content-surface mounting.
    nodeData.set(value.id, cloneJson(value) as JsonObject);
    if (value.type === "file" && typeof value.file === "string") {
      nodes.set(value.id, Object.freeze({
        id: value.id,
        type: "file",
        bounds: Object.freeze({ ...bounds }),
        file: value.file
      }));
    } else if (value.type === "text" && typeof value.text === "string") {
      nodes.set(value.id, Object.freeze({
        id: value.id,
        type: "text",
        bounds: Object.freeze({ ...bounds }),
        text: value.text
      }));
    }
  }
  return { nodes, data: nodeData };
}

function nativeContentNodeSnapshot(
  nodes: ReadonlyMap<string, NativeCanvasContentNode>
): readonly NativeCanvasContentNode[] {
  return Object.freeze(
    [...nodes.values()].sort((left, right) =>
      left.id.localeCompare(right.id)
    )
  );
}

function readNativeEdgeDataState(
  data: RawCanvasData
): Map<string, NativeCanvasEdgeData> {
  const result = new Map<string, NativeCanvasEdgeData>();
  for (const value of data.edges) {
    if (
      typeof value.id !== "string" ||
      typeof value.fromNode !== "string" ||
      typeof value.toNode !== "string"
    ) {
      continue;
    }
    result.set(
      value.id,
      Object.freeze({
        id: value.id,
        fromNode: value.fromNode,
        toNode: value.toNode,
        data: cloneJson(value) as JsonObject
      })
    );
  }
  return result;
}

function nativeEdgeDataSnapshot(
  edges: ReadonlyMap<string, NativeCanvasEdgeData>
): readonly NativeCanvasEdgeData[] {
  return Object.freeze(
    [...edges.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((edge) =>
        Object.freeze({
          id: edge.id,
          fromNode: edge.fromNode,
          toNode: edge.toNode,
          data: cloneJson(edge.data)
        })
      )
  );
}

function nativeContentNodeMapsEqual(
  left: ReadonlyMap<string, NativeCanvasContentNode>,
  right: ReadonlyMap<string, NativeCanvasContentNode>
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [id, leftNode] of left) {
    const rightNode = right.get(id);
    if (
      rightNode === undefined ||
      leftNode.type !== rightNode.type ||
      (leftNode.type === "file"
        ? rightNode.type !== "file" || leftNode.file !== rightNode.file
        : rightNode.type !== "text" || leftNode.text !== rightNode.text) ||
      !rectEquals(leftNode.bounds, rightNode.bounds)
    ) {
      return false;
    }
  }
  return true;
}

function parseNativeNode(value: UnknownRecord, index: number): NativeCanvasNode {
  if (typeof value.id !== "string") {
    throw invalidNative(`nodes[${String(index)}].id must be a string.`);
  }
  const bounds = parseNodeBounds(value);
  if (bounds === undefined) {
    throw invalidNative(
      `nodes[${String(index)}] must have finite x, y, width and height.`
    );
  }
  return {
    id: value.id,
    bounds,
    ...(typeof value.type === "string" ? { type: value.type } : {}),
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...(typeof value.file === "string" ? { file: value.file } : {}),
    ...(typeof value.url === "string" ? { url: value.url } : {}),
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...(typeof value.color === "string" ? { color: value.color } : {})
  };
}

function parseNodeBounds(value: unknown): Rect | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { x, y, width, height } = value;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

function parseNativeEdge(value: UnknownRecord, index: number): NativeCanvasEdge {
  if (
    typeof value.id !== "string" ||
    typeof value.fromNode !== "string" ||
    typeof value.toNode !== "string"
  ) {
    throw invalidNative(
      `edges[${String(index)}] must have string id, fromNode and toNode.`
    );
  }
  const fromSide = parseCardinalSide(value.fromSide);
  const toSide = parseCardinalSide(value.toSide);
  return {
    id: value.id,
    fromNode: value.fromNode,
    toNode: value.toNode,
    ...(fromSide === null ? {} : { fromSide }),
    ...(toSide === null ? {} : { toSide }),
    ...(typeof value.label === "string" ? { label: value.label } : {})
  };
}

function readRuntimeNativeEdge(
  value: unknown
): {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
} | null {
  const data = readRuntimeElementData(value);
  if (data === null) {
    return null;
  }
  const id =
    typeof data.id === "string" ? data.id : readRuntimeElementId(value);
  if (
    id === null ||
    typeof data.fromNode !== "string" ||
    typeof data.toNode !== "string"
  ) {
    return null;
  }
  return {
    id,
    fromNode: data.fromNode,
    toNode: data.toNode
  };
}

function runtimeEdgeHasDummyEndpoint(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  return [value.from, value.to].some((endpoint) => {
    if (!isObject(endpoint) || !isObject(endpoint.node)) {
      return false;
    }
    const nodeElement = asElement(endpoint.node.nodeEl);
    return nodeElement?.classList.contains(NATIVE_DUMMY_NODE_CLASS) ?? false;
  });
}

function readRuntimeElementId(value: unknown): string | null {
  if (!isObject(value)) {
    return null;
  }
  if (typeof value.id === "string") {
    return value.id;
  }
  const data = readRuntimeElementData(value);
  return data !== null && typeof data.id === "string" ? data.id : null;
}

function readRuntimeElementData(value: unknown): UnknownRecord | null {
  if (!isObject(value) || typeof value.getData !== "function") {
    return null;
  }
  try {
    const data = value.getData.call(value) as unknown;
    return isObject(data) ? data : null;
  } catch {
    return null;
  }
}

function runtimeMatchesContentNode(
  runtime: RuntimeCanvasElement,
  node: NativeCanvasContentNode
): boolean {
  const data = readRuntimeElementData(runtime);
  if (data?.type !== node.type) {
    return false;
  }
  return node.type === "file" ? data.file === node.file : true;
}

function buildNextCanvasData(
  current: RawCanvasData,
  beforeWorkspace: DrawingWorkspace,
  workspace: DrawingWorkspace
): RawCanvasData {
  const next = cloneJson(current);
  const requestedNodes = new Map(
    workspace.nativeNodes.map((node) => [node.id, node] as const)
  );
  const currentNodeIds = new Set<string>();
  const nodes: UnknownRecord[] = [];
  for (const [index, raw] of next.nodes.entries()) {
    if (typeof raw.id !== "string") {
      throw invalidNative(`nodes[${String(index)}].id must be a string.`);
    }
    currentNodeIds.add(raw.id);
    const requested = requestedNodes.get(raw.id);
    if (requested === undefined) {
      continue;
    }
    nodes.push(mergeNativeNode(raw, requested));
    requestedNodes.delete(raw.id);
  }

  for (const requested of requestedNodes.values()) {
    if (currentNodeIds.has(requested.id)) {
      throw invalidNative(
        `Native node "${requested.id}" was duplicated during commit.`
      );
    }
    if (requested.type !== "text" || typeof requested.text !== "string") {
      throw invalidNative(
        `Creating native node "${requested.id}" requires a text card.`
      );
    }
    nodes.push(mergeNativeNode(undefined, requested));
  }
  next.nodes = nodes;

  const nodeById = new Map(
    workspace.nativeNodes.map((node) => [node.id, node] as const)
  );
  const requestedEdges = new Map(
    workspace.nativeEdges.map((edge) => [edge.id, edge] as const)
  );
  const previousEdges = new Map(
    beforeWorkspace.nativeEdges.map((edge) => [edge.id, edge] as const)
  );
  const currentEdges = new Map<string, UnknownRecord>();
  for (const [index, raw] of next.edges.entries()) {
    if (typeof raw.id !== "string") {
      throw invalidNative(`edges[${String(index)}].id must be a string.`);
    }
    currentEdges.set(raw.id, raw);
  }

  const edges: UnknownRecord[] = [];
  for (const raw of next.edges) {
    const id = raw.id as string;
    const requested = requestedEdges.get(id);
    if (requested === undefined) {
      continue;
    }
    const previous = previousEdges.get(id);
    edges.push(
      previous !== undefined && nativeEdgeEquals(previous, requested)
        ? raw
        : mergeNativeEdge(raw, requested, nodeById)
    );
    requestedEdges.delete(id);
  }
  for (const requested of requestedEdges.values()) {
    edges.push(mergeNativeEdge(undefined, requested, nodeById));
  }
  next.edges = edges;
  return next;
}

function mergeNativeNode(
  raw: UnknownRecord | undefined,
  node: NativeCanvasNode
): UnknownRecord {
  const merged: UnknownRecord = {
    ...(raw ?? {}),
    id: node.id,
    x: node.bounds.x,
    y: node.bounds.y,
    width: node.bounds.width,
    height: node.bounds.height
  };
  for (const key of ["type", "text", "file", "url", "label", "color"] as const) {
    const value = node[key];
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

function mergeNativeEdge(
  raw: UnknownRecord | undefined,
  edge: NativeCanvasEdge,
  nodes: ReadonlyMap<string, NativeCanvasNode>
): UnknownRecord {
  const from = nodes.get(edge.fromNode);
  const to = nodes.get(edge.toNode);
  if (from === undefined || to === undefined) {
    throw invalidNative(
      `Native edge "${edge.id}" references a missing endpoint.`
    );
  }
  const inferred = inferNativeEdgeSides(from.bounds, to.bounds);
  const merged: UnknownRecord = {
    ...(raw ?? {}),
    id: edge.id,
    fromNode: edge.fromNode,
    fromSide: edge.fromSide ?? inferred.fromSide,
    toNode: edge.toNode,
    toSide: edge.toSide ?? inferred.toSide
  };
  if (edge.label === undefined) {
    delete merged.label;
  } else {
    merged.label = edge.label;
  }
  if (raw === undefined) {
    merged.toEnd = "arrow";
  }
  return merged;
}

interface WorkspaceChanges {
  readonly drawingChanged: boolean;
  readonly nativeNodeIds: readonly string[];
  readonly createdNativeEdgeIds: readonly string[];
  readonly updatedNativeEdgeIds: readonly string[];
  readonly deletedNativeEdgeIds: readonly string[];
}

function diffWorkspace(
  before: DrawingWorkspace,
  after: DrawingWorkspace
): WorkspaceChanges {
  const beforeNodes = new Map(
    before.nativeNodes.map((node) => [node.id, node] as const)
  );
  const afterNodes = new Map(
    after.nativeNodes.map((node) => [node.id, node] as const)
  );
  const nativeNodeIds = [...new Set([
    ...after.nativeNodes
      .filter((node) => {
        const previous = beforeNodes.get(node.id);
        return previous === undefined || !nativeNodeEquals(previous, node);
      })
      .map((node) => node.id),
    ...before.nativeNodes
      .filter((node) => !afterNodes.has(node.id))
      .map((node) => node.id)
  ])].sort();

  const beforeEdges = new Map(
    before.nativeEdges.map((edge) => [edge.id, edge] as const)
  );
  const afterEdges = new Map(
    after.nativeEdges.map((edge) => [edge.id, edge] as const)
  );
  const createdNativeEdgeIds = after.nativeEdges
    .filter((edge) => !beforeEdges.has(edge.id))
    .map((edge) => edge.id);
  const updatedNativeEdgeIds = after.nativeEdges
    .filter((edge) => {
      const previous = beforeEdges.get(edge.id);
      return previous !== undefined && !nativeEdgeEquals(previous, edge);
    })
    .map((edge) => edge.id);
  const deletedNativeEdgeIds = before.nativeEdges
    .filter((edge) => !afterEdges.has(edge.id))
    .map((edge) => edge.id);

  return {
    drawingChanged:
      encodeDrawingDocument(before.document) !==
      encodeDrawingDocument(after.document),
    nativeNodeIds,
    createdNativeEdgeIds,
    updatedNativeEdgeIds,
    deletedNativeEdgeIds
  };
}

function makeCommitReceipt(input: {
  readonly options: CanvasHostCommitOptions;
  readonly filePath: string;
  readonly previousRevision: string;
  readonly revision: string;
  readonly changes: WorkspaceChanges;
  readonly historyRecorded: boolean;
  readonly saveRequested: boolean;
}): CanvasHostCommitReceipt {
  return {
    ...(input.options.transactionId === undefined
      ? {}
      : { transactionId: input.options.transactionId }),
    filePath: input.filePath,
    previousRevision: input.previousRevision,
    revision: input.revision,
    drawingChanged: input.changes.drawingChanged,
    nativeNodeIds: input.changes.nativeNodeIds,
    createdNativeEdgeIds: input.changes.createdNativeEdgeIds,
    updatedNativeEdgeIds: input.changes.updatedNativeEdgeIds,
    deletedNativeEdgeIds: input.changes.deletedNativeEdgeIds,
    historyRecorded: input.historyRecorded,
    saveRequested: input.saveRequested
  };
}

function nativeEdgeEquals(
  left: NativeCanvasEdge,
  right: NativeCanvasEdge
): boolean {
  return (
    left.id === right.id &&
    left.fromNode === right.fromNode &&
    left.toNode === right.toNode &&
    left.fromSide === right.fromSide &&
    left.toSide === right.toSide &&
    left.label === right.label
  );
}

function nativeNodeEquals(
  left: NativeCanvasNode,
  right: NativeCanvasNode
): boolean {
  return (
    left.id === right.id &&
    rectEquals(left.bounds, right.bounds) &&
    left.type === right.type &&
    left.text === right.text &&
    left.file === right.file &&
    left.url === right.url &&
    left.label === right.label &&
    left.color === right.color
  );
}

function parseCardinalSide(value: unknown): CardinalSide | null {
  return value === "top" ||
    value === "right" ||
    value === "bottom" ||
    value === "left"
    ? value
    : null;
}

function isRawCanvasData(value: unknown): value is RawCanvasData {
  return (
    isObject(value) &&
    Array.isArray(value.nodes) &&
    value.nodes.every(isObject) &&
    Array.isArray(value.edges) &&
    value.edges.every(isObject) &&
    isObject(value.metadata)
  );
}

function isObject(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function queryElement(root: HTMLElement, selector: string): HTMLElement | null {
  const match = root.querySelector(selector);
  return isHtmlElement(match) ? match : null;
}

function containsTarget(
  root: Element | null,
  target: EventTarget
): boolean {
  if (root === null) {
    return false;
  }
  if (root === target) {
    return true;
  }
  try {
    return root.contains(target as Node);
  } catch {
    return false;
  }
}

function closestElementWithClass(
  target: EventTarget,
  className: string
): Element | null {
  let current = asElement(target);
  while (current !== null) {
    if (current.classList.contains(className)) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function asElement(value: unknown): Element | null {
  return isObject(value) && value.nodeType === 1
    ? (value as unknown as Element)
    : null;
}

function createNativeContentNodeMountRoot(
  target: HTMLElement,
  id: string
): HTMLElement {
  const parent = target.ownerDocument.createElement("div");
  parent.classList.add(NATIVE_CONTENT_NODE_MOUNT_CLASS);
  parent.setAttribute(NATIVE_CONTENT_NODE_MOUNT_ATTRIBUTE, id);
  return parent;
}

function createNativeWidgetGrip(
  ownerDocument: Document,
  id: string
): HTMLDivElement {
  const grip = ownerDocument.createElement("div");
  grip.classList.add(NATIVE_WIDGET_GRIP_CLASS);
  grip.setAttribute(NATIVE_WIDGET_GRIP_ATTRIBUTE, id);
  grip.setAttribute("aria-hidden", "true");
  return grip;
}

function createNativeDrawingMountRoot(
  ownerDocument: Document,
  id: string
): SVGSVGElement {
  const parent = ownerDocument.createElementNS(
    "http://www.w3.org/2000/svg",
    "svg"
  );
  parent.classList.add(NATIVE_DRAWING_MOUNT_CLASS);
  parent.setAttribute("data-canvas-drawing-native-card", id);
  parent.setAttribute("width", "100%");
  parent.setAttribute("height", "100%");
  parent.setAttribute("preserveAspectRatio", "none");
  parent.setAttribute("aria-hidden", "true");
  Object.assign(parent.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    pointerEvents: "none"
  });
  return parent;
}

function observeElementMutations(
  root: HTMLElement,
  listener: (records: readonly MutationRecord[]) => void,
  options: MutationObserverInit = { childList: true, subtree: true }
): MutationObserverHandle | null {
  type ObserverConstructor = new (
    callback: MutationCallback
  ) => MutationObserverHandle;
  const ownerDocument = (
    root as unknown as { readonly ownerDocument?: unknown }
  ).ownerDocument;
  const documentWindow = (
    isObject(ownerDocument) ? ownerDocument.defaultView : null
  ) as
    | (Window & {
        readonly MutationObserver?: ObserverConstructor;
      })
    | null;
  const constructor =
    documentWindow?.MutationObserver ??
    (typeof MutationObserver === "undefined"
      ? undefined
      : (MutationObserver as unknown as ObserverConstructor));
  if (constructor === undefined) {
    return null;
  }
  const observer = new constructor((records) => {
    listener(records);
  });
  observer.observe(root, options);
  return observer;
}

function isHtmlElement(value: unknown): value is HTMLElement {
  if (!isObject(value)) {
    return false;
  }
  return (
    value.nodeType === 1 &&
    isObject(value.ownerDocument) &&
    typeof value.prepend === "function" &&
    typeof value.append === "function"
  );
}

function isStringMap(
  value: unknown
): value is Map<string, RuntimeCanvasElement> {
  if (!isObject(value)) {
    return false;
  }
  return (
    typeof value.get === "function" &&
    typeof value.has === "function" &&
    typeof value.keys === "function" &&
    typeof value.values === "function"
  );
}

function isSetLike(value: unknown): value is Set<RuntimeCanvasElement> {
  if (!isObject(value)) {
    return false;
  }
  return (
    typeof value.has === "function" &&
    typeof value.values === "function"
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nativeSelectionsEqual(
  left: NativeCanvasSelection,
  right: NativeCanvasSelection
): boolean {
  return left.nodeIds.length === right.nodeIds.length &&
    left.edgeIds.length === right.edgeIds.length &&
    left.nodeIds.every((id, index) => id === right.nodeIds[index]) &&
    left.edgeIds.every((id, index) => id === right.edgeIds[index]);
}

function viewportTargetsEqual(
  current: CanvasHostViewportState,
  target: Pick<CanvasHostViewportState, "x" | "y" | "zoom">
): boolean {
  const epsilon = 1e-6;
  return Math.abs(current.x - target.x) <= epsilon &&
    Math.abs(current.y - target.y) <= epsilon &&
    Math.abs(current.zoom - target.zoom) <= epsilon;
}

function canvasDataEqual(left: RawCanvasData, right: RawCanvasData): boolean {
  return (
    stableStringify(cloneJson(left) as unknown as JsonValue) ===
    stableStringify(cloneJson(right) as unknown as JsonValue)
  );
}

function cloneJson<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function invalidNative(message: string): CanvasHostError {
  return new CanvasHostError("invalid_native_state", message);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
