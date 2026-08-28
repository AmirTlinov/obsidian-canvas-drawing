import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  TransactionError,
  applyTransaction as applyDrawingTransaction,
  decodeSvgDocument,
  encodeDrawingDocument,
  getWorkspaceRevision,
  isKnownDrawingElement,
  resolveWorkspaceBindings,
  translateElementGeometry
} from "../core/index";
import { SvgScene } from "../render/index";
import { CanvasHostError } from "../host/index";
import { DrawingToolbar } from "./toolbar";
import { TouchHistoryGesture } from "./touch-history-gesture";
import { ToolSession } from "./tool-session";
import { SelectionInspector } from "./selection-inspector";
import { InlineLabelEditor } from "./inline-label-editor";
import { DrawingClipboard } from "./drawing-clipboard";
import type { CanvasFileLinkSource } from "./canvas-file-links";
import { renderDrawingSelection } from "./drawing-export";
import {
  createPlacedElementOperations,
  duplicateDrawingElements
} from "./duplicate-elements";
import {
  SnapEngine,
  snapTargetsFromWorkspace
} from "./snap-engine";
import {
  selectionBounds,
  visualElementBounds
} from "./selection";

import type {
  AlignableTarget,
  DrawingOperation,
  DrawingPlane,
  DrawingTransaction,
  DrawingWorkspace,
  ElementStyle,
  KnownDrawingElement,
  Rect,
  StrokeElement,
  TransactionResult
} from "../core/index";
import type {
  CanvasHost,
  CanvasHostChangeEvent,
  CanvasHostViewportState,
  NativeCanvasSelection
} from "../host/index";
import type { DrawingPreview } from "../render/index";
import type {
  SelectionArrangeAction,
  SelectionStyleContext,
  ToolSettingsDisclosure
} from "./toolbar";
import type {
  SelectionChangeMode,
  ToolId
} from "./tool-session";
import type { LiveStrokeGesture } from "./live-stroke";

export interface CanvasSessionOptions {
  readonly onError: (message: string, error: unknown) => void;
  readonly onChange?: (session: CanvasSession) => void;
  readonly onLiveStroke?: (stroke: LiveStrokeGesture) => void;
  readonly onDrawingPreview?: (
    elements: readonly KnownDrawingElement[] | null
  ) => void;
  readonly onTransaction?: (
    transaction: DrawingTransaction,
    revision: string
  ) => void;
  readonly initialFollowPeer?: boolean;
  readonly onFollowPeerChange?: (enabled: boolean) => void;
  readonly fileLinks?: CanvasFileLinkSource;
  readonly initialFileLinksVisible?: boolean;
  readonly onFileLinksVisibleChange?: (visible: boolean) => void;
  readonly drawingPointerMode?: "all" | "pen-or-mouse";
  readonly touchHistoryGestures?: boolean;
  readonly toolSettingsDisclosure?: ToolSettingsDisclosure;
}

export type PeerActionAcceptance =
  | "applied"
  | "already-applied"
  | "conflict";

const SNAP_THRESHOLD_SCREEN_PX = 8;
const ACTIVE_RESIZE_CURSOR_PROPERTY =
  "--canvas-drawing-active-resize-cursor";

/**
 * One live Canvas view from host snapshot to pixels and pointer gestures.
 * Human gestures enter through applyTransaction(); externally edited file
 * versions arrive through the host's ordinary Canvas load lifecycle.
 */
export class CanvasSession {
  private workspace: DrawingWorkspace;
  private readonly surface: HTMLElement;
  private readonly scene: SvgScene;
  private readonly tools: ToolSession;
  private readonly labelEditor: InlineLabelEditor;
  private readonly toolbar: DrawingToolbar;
  private readonly inspector: SelectionInspector;
  private readonly unsubscribeHost: () => void;
  private readonly cleanup: (() => void)[];
  private snapEngine: SnapEngine;
  /** Direct manipulation owns the preview while a pointer gesture is active. */
  private pendingToolPreview: DrawingPreview | null = null;
  /** Exact-property scrubbing is an independent, lower-priority producer. */
  private pendingInspectorPreview: DrawingPreview | null = null;
  private previewFrame: number | null = null;
  /**
   * A direct label edit keeps Exact properties closed through the transaction
   * refresh. The next ordinary selection gesture releases this preference.
   */
  private inlineLabelSelectionId: string | null = null;
  private readonly acceptedPeerTransactions = new Set<string>();
  private disposed = false;

  constructor(
    readonly host: CanvasHost,
    private readonly options: CanvasSessionOptions
  ) {
    const cleanup: (() => void)[] = [];
    this.workspace = host.readWorkspace();
    this.surface = host.interactionElement();
    this.snapEngine = this.createSnapEngine();
    try {
      this.scene = new SvgScene({
        background: host.mountLayer("background"),
        foreground: host.mountLayer("foreground"),
        acquireNativeContainer: (id) =>
          host.acquireNativeDrawingMount(id)
      });
      cleanup.push(() => this.scene.dispose());
      cleanup.push(() => {
        if (this.previewFrame !== null) {
          globalThis.cancelAnimationFrame(this.previewFrame);
          this.previewFrame = null;
        }
      });
      this.scene.setScale(this.worldUnitsPerScreenPixel());
      this.scene.setWorkspace(this.workspace);
      this.scene.setFileLinksVisible(
        options.initialFileLinksVisible ?? true
      );
      if (options.fileLinks !== undefined) {
        cleanup.push(
          options.fileLinks.subscribe(() => {
            if (!this.disposed) {
              this.refreshFileLinks();
            }
          })
        );
        cleanup.push(
          host.observeNativeContentNodes(() => {
            if (!this.disposed) {
              this.refreshFileLinks();
            }
          })
        );
      }

      this.labelEditor = new InlineLabelEditor({
        parent: this.surface,
        getPlacement: (id) => this.scene.getLabelClientPlacement(id),
        onCommit: (id, label) => {
          this.commitHumanOperations([{ type: "set_label", id, label }]);
        },
        onEditingChange: (id) => this.scene.setLabelEditing(id)
      });
      cleanup.push(() => this.labelEditor.destroy());

      this.surface.classList.add("canvas-drawing-host");
      reflectActiveTool(this.surface, "select");
      reflectEditable(this.surface, !host.readonly);
      cleanup.push(() => {
        this.surface.classList.remove("canvas-drawing-host");
        delete this.surface.dataset.canvasDrawingTool;
        delete this.surface.dataset.canvasDrawingEditable;
        delete this.surface.dataset.canvasDrawingResizeSelection;
        delete this.surface.dataset.canvasDrawingGroupResize;
        delete this.surface.dataset.canvasDrawingActiveResize;
        this.surface.style.removeProperty(ACTIVE_RESIZE_CURSOR_PROPERTY);
      });

      this.tools = new ToolSession({
        surface: this.surface,
        getDocument: () => resolveWorkspaceBindings(this.workspace),
        getPersistedDocument: () => this.workspace.document,
        clientToWorld: (point) => host.clientToWorld(point),
        snapPoint: (request) => this.snapEngine.snap(request),
        canEdit: () => !host.readonly,
        captureEmptySelection: true,
        drawingPointerMode: options.drawingPointerMode ?? "all",
        worldUnitsPerScreenPixel: () => this.worldUnitsPerScreenPixel(),
        onCommit: (operations) => this.commitHumanOperations(operations),
        onPreview: (preview) => this.scheduleToolPreview(preview),
        onLiveStroke: (stroke) => this.options.onLiveStroke?.(stroke),
        onSelectionChange: (ids, mode) =>
          this.showDrawingSelection(ids, mode),
        onEditLabel: (id) => {
          const element = this.knownElement(id);
          if (element !== null && this.labelEditor.open(element)) {
            this.inlineLabelSelectionId = id;
            this.updateInspector(this.tools.selection);
          }
        },
        onResizeBoundaryHover: (hover) => {
          this.scene.setResizeHover(
            hover === null
              ? null
              : hover.kind === "selection"
                ? {
                    kind: hover.kind,
                    bounds: hover.bounds,
                    handle: hover.handle
                  }
                : {
                    kind: hover.kind,
                    id: hover.id,
                    handle: hover.handle
                  }
          );
        },
        onActiveResizeCursor: (cursor) => {
          if (cursor === null) {
            delete this.surface.dataset.canvasDrawingActiveResize;
            this.surface.style.removeProperty(
              ACTIVE_RESIZE_CURSOR_PROPERTY
            );
          } else {
            this.surface.dataset.canvasDrawingActiveResize = "true";
            this.surface.style.setProperty(
              ACTIVE_RESIZE_CURSOR_PROPERTY,
              cursor
            );
          }
        },
        onToolChange: (tool) => {
          reflectActiveTool(this.surface, tool);
          this.toolbar.setActiveTool(tool);
        },
        isCanvasChromeTarget: (target) => host.isCanvasChromeTarget(target),
        isNativeCanvasTarget: (target) => host.isNativeCanvasTarget(target),
        getNativeNodeTarget: (target) => host.getNativeNodeTarget(target),
        getNativeConnectionHandle: (target) =>
          host.getNativeConnectionHandle(target),
        hitNativeTarget: (point, tolerance) =>
          host.hitNativeNode(point, tolerance),
        hasNativeSelection: () => {
          const selection = host.getNativeSelection();
          return selection.nodeIds.length > 0 || selection.edgeIds.length > 0;
        },
        getLabelPaintInsets: (id) => this.scene.getLabelPaintInsets(id)
      });
      cleanup.push(() => this.tools.dispose());

      if (options.touchHistoryGestures === true) {
        const historyGesture = new TouchHistoryGesture({
          surface: this.surface,
          isExcludedTarget: (target) => host.isCanvasChromeTarget(target),
          onAction: (direction) => {
            this.tools.cancel();
            try {
              return host.stepHistory(direction);
            } catch (error) {
              this.options.onError(
                `Canvas ${direction === "undo" ? "Undo" : "Redo"} failed`,
                error
              );
              return false;
            }
          }
        });
        cleanup.push(() => historyGesture.dispose());
      }

      const clipboard = new DrawingClipboard({
        surface: this.surface,
        readSelection: () => this.selectedKnownElements(),
        canClaimSelection: () => {
          const native = this.host.getNativeSelection();
          return native.nodeIds.length === 0 && native.edgeIds.length === 0;
        },
        canEdit: () => !this.host.readonly,
        onCut: () => {
          this.deleteSelection();
        },
        onPaste: (elements) => {
          if (
            this.commitHumanOperations(
              elements.flatMap(createPlacedElementOperations)
            )
          ) {
            this.tools.setSelection(elements.map((element) => element.id));
          }
        }
      });
      cleanup.push(() => clipboard.dispose());

      const toolbarMount = host.acquireToolbarMount();
      cleanup.push(() => toolbarMount.release());
      this.toolbar = new DrawingToolbar({
        parent: toolbarMount.parent,
        toolSettingsDisclosure: options.toolSettingsDisclosure ?? "always",
        initialFollowPeer: options.initialFollowPeer ?? false,
        initialFileLinksVisible: options.initialFileLinksVisible ?? true,
        onToolChange: (tool) => this.setTool(tool),
        onDrawingPlaneChange: (plane) => this.tools.setPlane(plane),
        onSelectionPlaneChange: (plane) => this.setSelectionPlane(plane),
        onToolStyleChange: (tool, style) =>
          this.tools.setToolStyle(tool, style),
        onSelectionStyleChange: (patch) => this.patchSelectionStyle(patch),
        onDuplicateSelection: () => {
          this.duplicateSelection();
        },
        onDeleteSelection: () => {
          this.deleteSelection();
        },
        onArrangeSelection: (action) => {
          this.arrangeSelection(action);
        },
        onFollowPeerChange: (enabled) =>
          this.options.onFollowPeerChange?.(enabled),
        onFileLinksVisibleChange: (visible) => {
          this.scene.setFileLinksVisible(visible);
          this.options.onFileLinksVisibleChange?.(visible);
        }
      });
      cleanup.push(() => this.toolbar.destroy());
      this.toolbar.element.dataset.placement = toolbarMount.placement;
      this.toolbar.setDisabled(host.readonly);

      this.inspector = new SelectionInspector({
        parent: this.toolbar.propertiesMount,
        onCommit: (operations) => this.commitHumanOperations(operations),
        onPreview: (operations) =>
          this.previewInspectorOperations(operations)
      });
      cleanup.push(() => this.inspector.destroy());
      this.inspector.update(this.workspace, [], host.readonly);

      this.unsubscribeHost = host.subscribe(this.onHostChange);
      cleanup.push(() => this.unsubscribeHost());
      // Obsidian owns a capture listener on Window and stops Canvas commands
      // before they descend into the canvas wrapper. Listen on that same
      // boundary, then accept only events whose target belongs to this view.
      const keyboardTarget =
        this.surface.ownerDocument.defaultView ?? this.surface;
      const keyboardListener: EventListener = (event) => {
        this.onKeyDown(event as KeyboardEvent);
      };
      keyboardTarget.addEventListener("keydown", keyboardListener, true);
      cleanup.push(() => {
        keyboardTarget.removeEventListener("keydown", keyboardListener, true);
      });
    } catch (error) {
      cleanupSession(cleanup);
      throw error;
    }
    this.cleanup = cleanup;
  }

  get filePath(): string {
    return this.host.filePath;
  }

  get readonly(): boolean {
    return this.host.readonly;
  }

  readWorkspace(): DrawingWorkspace {
    return this.workspace;
  }

  readResolvedDrawing(): ReturnType<typeof resolveWorkspaceBindings> {
    return resolveWorkspaceBindings(this.workspace);
  }

  exportSelection(
    ids: readonly string[],
    format: "svg" | "png"
  ): Promise<string> {
    return renderDrawingSelection(this.workspace, ids, format);
  }

  getSelection(): readonly string[] {
    return this.tools.selection;
  }

  getViewportBounds(): Rect {
    return this.host.getViewportBounds();
  }

  setFollowPeer(enabled: boolean): void {
    if (!this.disposed) {
      this.toolbar.setFollowPeer(enabled);
    }
  }

  setFileLinksVisible(visible: boolean): void {
    if (!this.disposed) {
      this.scene.setFileLinksVisible(visible);
      this.toolbar.setFileLinksVisible(visible);
    }
  }

  /** Applies one peer presentation without touching the Canvas document. */
  applyPeerPresence(
    viewport: CanvasHostViewportState,
    drawingSelection: readonly string[],
    nativeSelection: NativeCanvasSelection
  ): void {
    this.assertLive();
    this.host.setPeerViewport(viewport);
    const validDrawingIds = new Set(
      resolveWorkspaceBindings(this.workspace).elements
        .filter(isKnownDrawingElement)
        .map((element) => element.id)
    );
    const drawingIds = drawingSelection.filter((id) =>
      validDrawingIds.has(id)
    );
    if (drawingIds.length > 0) {
      const native = this.host.getNativeSelection();
      if (native.nodeIds.length > 0 || native.edgeIds.length > 0) {
        this.host.setNativeSelection({ nodeIds: [], edgeIds: [] });
      }
      if (!sameIds(this.tools.selection, drawingIds)) {
        this.tools.setSelection(drawingIds, "native-sync");
      }
    } else {
      if (this.tools.selection.length > 0) {
        this.tools.setSelection([], "native-sync");
      }
      const currentNative = this.host.getNativeSelection();
      if (
        !sameIds(currentNative.nodeIds, nativeSelection.nodeIds) ||
        !sameIds(currentNative.edgeIds, nativeSelection.edgeIds)
      ) {
        this.host.setNativeSelection(nativeSelection);
      }
    }
  }

  /** Projects remote transient drawing without changing workspace or history. */
  setPeerDrawingPreview(elements: readonly KnownDrawingElement[]): void {
    if (!this.disposed) {
      this.scene.setPeerPreview(elements);
    }
  }

  /**
   * Applies a peer's finished semantic action through the same transaction,
   * native history and save owner used by a local gesture.
   */
  acceptPeerTransaction(
    transaction: DrawingTransaction,
    remoteRevision: string
  ): PeerActionAcceptance {
    this.assertLive();
    if (this.host.readonly) {
      return "conflict";
    }
    if (this.acceptedPeerTransactions.has(transaction.transactionId)) {
      return "already-applied";
    }
    const currentRevision = getWorkspaceRevision(this.workspace);
    if (currentRevision === remoteRevision) {
      this.rememberPeerTransaction(transaction.transactionId);
      return "already-applied";
    }
    try {
      this.applyTransaction({
        ...transaction,
        baseRevision: currentRevision
      });
      this.rememberPeerTransaction(transaction.transactionId);
      return "applied";
    } catch (error) {
      if (error instanceof TransactionError) {
        return "conflict";
      }
      throw error;
    }
  }

  /**
   * Adopts a peer's completed additive gesture through the same transaction,
   * native history and save boundary as a local stroke.
   */
  acceptRemoteStroke(
    stroke: StrokeElement
  ): PeerActionAcceptance {
    this.assertLive();
    if (this.host.readonly) {
      return "conflict";
    }
    const existing = resolveWorkspaceBindings(this.workspace).elements.find(
      (element) => element.id === stroke.id
    );
    if (existing !== undefined) {
      return existing.type === "stroke" && sameStroke(existing, stroke)
        ? "already-applied"
        : "conflict";
    }
    const currentRevision = getWorkspaceRevision(this.workspace);
    this.applyTransaction({
      baseRevision: currentRevision,
      transactionId: `peer:stroke:${globalThis.crypto.randomUUID()}`,
      operations: createPlacedElementOperations(stroke)
    });
    return "applied";
  }

  /** Inserts ordinary SVG source as one selected drawing element. */
  insertSvg(content: string): boolean {
    if (this.host.readonly) {
      return false;
    }
    const svg = decodeSvgDocument(content, "clipboard.svg");
    const viewport = this.getViewportBounds();
    const availableWidth = Math.min(
      640,
      Math.max(1, viewport.width > 0 ? viewport.width - 64 : 640)
    );
    const availableHeight = Math.min(
      480,
      Math.max(1, viewport.height > 0 ? viewport.height - 64 : 480)
    );
    const intrinsicLongEdge = Math.max(
      svg.viewBox.width,
      svg.viewBox.height
    );
    const desiredLongEdge = Math.min(
      480,
      Math.max(160, intrinsicLongEdge)
    );
    const scale = Math.min(
      desiredLongEdge / intrinsicLongEdge,
      availableWidth / svg.viewBox.width,
      availableHeight / svg.viewBox.height
    );
    const width = svg.viewBox.width * scale;
    const height = svg.viewBox.height * scale;
    const id = `draw:svg:${globalThis.crypto.randomUUID()}`;
    const resolved = this.readResolvedDrawing();
    const zIndex =
      resolved.elements.reduce(
        (highest, element) => Math.max(highest, element.zIndex),
        -1
      ) + 1;
    const inserted = this.applyOperations([
      {
        type: "create_svg",
        element: {
          id,
          type: "svg",
          plane: "foreground",
          zIndex,
          style: { ...DEFAULT_ELEMENT_STYLE, dash: [] },
          content: svg.content,
          geometry: {
            kind: "svg",
            bounds: {
              x: viewport.x + (viewport.width - width) / 2,
              y: viewport.y + (viewport.height - height) / 2,
              width,
              height
            },
            rotation: 0
          }
        }
      }
    ]);
    if (inserted) {
      this.setTool("select");
      this.tools.setSelection([id]);
    }
    return inserted;
  }

  setTool(tool: ToolId | null): void {
    const nextTool = tool ?? "select";
    if (this.host.readonly && nextTool !== "select") {
      return;
    }
    this.tools.setTool(nextTool);
    this.toolbar.setActiveTool(nextTool);
    reflectActiveTool(this.surface, nextTool);
  }

  setPlane(plane: DrawingPlane): void {
    this.tools.setPlane(plane);
    this.toolbar.setPlane(plane);
  }

  applyTransaction(
    transaction: DrawingTransaction
  ): TransactionResult {
    this.assertLive();
    const result = applyDrawingTransaction(this.workspace, transaction);
    const persisted = this.host.commitWorkspace(result.workspace, {
      expectedRevision: transaction.baseRevision,
      transactionId: transaction.transactionId
    });
    this.refresh();

    // Host normalization is authoritative for native details such as inferred
    // edge sides. Return the observed persisted workspace, not a pre-write
    // prediction.
    const workspace = this.workspace;
    const revision = getWorkspaceRevision(workspace);
    if (revision !== persisted.revision) {
      throw new CanvasHostError(
        "commit_indeterminate",
        `Persisted Canvas revision ${persisted.revision} was not observed after commit.`
      );
    }
    return {
      workspace,
      document: workspace.document,
      revision,
      receipt: {
        ...result.receipt,
        revision
      }
    };
  }

  align(
    alignment:
      | "left"
      | "center-x"
      | "right"
      | "top"
      | "center-y"
      | "bottom"
  ): boolean {
    if (this.host.readonly) {
      return false;
    }
    const targets = this.selectedTargets();
    if (targets.length < 2) {
      return false;
    }
    const bounds = this.selectedBounds();
    if (bounds === null) {
      return false;
    }
    const coordinate =
      alignment === "left"
        ? bounds.x
        : alignment === "center-x"
          ? bounds.x + bounds.width / 2
          : alignment === "right"
            ? bounds.x + bounds.width
            : alignment === "top"
              ? bounds.y
              : alignment === "center-y"
                ? bounds.y + bounds.height / 2
                : bounds.y + bounds.height;
    this.commitHumanOperations([
      { type: "align", targets, alignment, coordinate }
    ]);
    return true;
  }

  distribute(axis: "horizontal" | "vertical"): boolean {
    if (this.host.readonly) {
      return false;
    }
    const selected = this.selectedKnownElements()
      .map((element) => ({
        element,
        bounds: visualElementBounds(element)
      }))
      .filter(
        (
          entry
        ): entry is { element: KnownDrawingElement; bounds: Rect } =>
          entry.bounds !== null
      )
      .sort((left, right) =>
        axis === "horizontal"
          ? centerX(left.bounds) - centerX(right.bounds)
          : centerY(left.bounds) - centerY(right.bounds)
      );
    if (selected.length < 3) {
      return false;
    }
    const first = selected[0];
    const last = selected.at(-1);
    if (first === undefined || last === undefined) {
      return false;
    }
    this.commitHumanOperations([
      {
        type: "distribute",
        targets: selected.map(({ element }) => ({
          kind: "drawing" as const,
          id: element.id
        })),
        axis,
        start:
          axis === "horizontal"
            ? centerX(first.bounds)
            : centerY(first.bounds),
        end:
          axis === "horizontal"
            ? centerX(last.bounds)
            : centerY(last.bounds)
      }
    ]);
    return true;
  }

  private arrangeSelection(action: SelectionArrangeAction): void {
    if (action === "center-x" || action === "center-y") {
      this.align(action);
      return;
    }
    this.distribute(
      action === "distribute-horizontal" ? "horizontal" : "vertical"
    );
  }

  groupSelection(): boolean {
    if (this.host.readonly) {
      return false;
    }
    const ids = this.tools.selection;
    if (ids.length < 2) {
      return false;
    }
    this.commitHumanOperations([
      {
        type: "group",
        ids,
        groupId: `group:${globalThis.crypto.randomUUID()}`
      }
    ]);
    return true;
  }

  ungroupSelection(): boolean {
    if (this.host.readonly) {
      return false;
    }
    const ids = this.tools.selection;
    if (ids.length === 0) {
      return false;
    }
    this.commitHumanOperations([{ type: "ungroup", ids }]);
    return true;
  }

  setSelectionPlane(plane: DrawingPlane): boolean {
    if (this.host.readonly) {
      return false;
    }
    const ids = this.tools.selection;
    if (ids.length === 0) {
      return false;
    }
    this.commitHumanOperations([{ type: "set_plane", ids, plane }]);
    return true;
  }

  /**
   * Each element keeps the properties the patch does not mention, so changing
   * one shared property never flattens the rest of a multi-drawing selection.
   */
  patchSelectionStyle(patch: Partial<ElementStyle>): boolean {
    if (this.host.readonly) {
      return false;
    }
    const selected = this.selectedKnownElements();
    if (selected.length === 0) {
      return false;
    }
    this.commitHumanOperations(
      selected.map((element) => ({
        type: "set_style",
        id: element.id,
        style: { ...element.style, ...patch }
      }))
    );
    return true;
  }

  applyOperations(
    operations: readonly DrawingOperation[]
  ): boolean {
    if (operations.length === 0 || this.host.readonly) {
      return false;
    }
    this.commitHumanOperations(operations);
    return true;
  }

  deleteSelection(): boolean {
    if (this.host.readonly) {
      return false;
    }
    const ids = this.tools.selection;
    if (ids.length === 0) {
      return false;
    }
    if (!this.commitHumanOperations([{ type: "delete_elements", ids }])) {
      return false;
    }
    this.tools.setSelection([]);
    return true;
  }

  duplicateSelection(): boolean {
    if (this.host.readonly) {
      return false;
    }
    const selected = this.selectedKnownElements();
    if (selected.length === 0) {
      return false;
    }
    const idMap = new Map(
      selected.map((element) => [
        element.id,
        `draw:duplicate:${globalThis.crypto.randomUUID()}`
      ])
    );
    const duplicates = duplicateDrawingElements(selected, idMap, {
      x: 24,
      y: 24
    });
    if (
      !this.commitHumanOperations(
        duplicates.flatMap(createPlacedElementOperations)
      )
    ) {
      return false;
    }
    this.tools.setSelection(duplicates.map((element) => element.id));
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    cleanupSession(this.cleanup);
  }

  private readonly onHostChange = (
    event: CanvasHostChangeEvent
  ): void => {
    if (event.source === "closed") {
      this.dispose();
      return;
    }
    if (event.source === "readonly") {
      this.tools.cancel();
      this.toolbar.setDisabled(this.host.readonly);
      reflectEditable(this.surface, !this.host.readonly);
      this.refreshLabelEditor();
      if (this.host.readonly) {
        this.setTool("select");
      }
      this.updateInspector(this.tools.selection);
      this.options.onChange?.(this);
      return;
    }
    if (event.source === "viewport") {
      this.snapEngine = this.createSnapEngine();
      this.scene.setScale(this.worldUnitsPerScreenPixel());
      this.labelEditor.reposition();
      this.syncSelectionToolbar();
      return;
    }
    if (event.source === "selection") {
      const native = this.host.getNativeSelection();
      const hasNativeSelection =
        native.nodeIds.length > 0 || native.edgeIds.length > 0;
      if (
        hasNativeSelection &&
        this.tools.selection.length > 0 &&
        !this.tools.isDelegatingNativeMarquee
      ) {
        this.tools.setSelection([], "native-sync");
      } else {
        this.renderSelection(this.tools.selection);
        this.syncSelectionToolbar();
        this.options.onChange?.(this);
      }
      return;
    }
    try {
      this.refresh();
    } catch (error) {
      this.options.onError("Canvas Drawing could not refresh", error);
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (
      !ownsEventTarget(this.surface, event.target) ||
      isEditableTarget(event.target)
    ) {
      return;
    }
    const commandKey = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (
      this.tools.handleKeyboardInput({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey
      })
    ) {
      claimKeyboardEvent(event);
      return;
    }
    if (
      commandKey &&
      !event.altKey &&
      key === "d" &&
      this.duplicateSelection()
    ) {
      claimKeyboardEvent(event);
      return;
    }
    if (commandKey && !event.altKey && key === "a") {
      if (this.tools.selection.length === 0) {
        return;
      }
      const ids = resolveWorkspaceBindings(this.workspace).elements
        .filter(isKnownDrawingElement)
        .map((element) => element.id);
      if (ids.length > 0) {
        this.tools.setSelection(ids);
        claimKeyboardEvent(event);
      }
      return;
    }
    if (commandKey || event.altKey) {
      return;
    }
    if (event.key === "Escape" && this.tools.selection.length > 0) {
      this.tools.setSelection([]);
      claimKeyboardEvent(event);
      return;
    }
    if (
      (event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown") &&
      this.nudgeSelection(event.key, event.shiftKey ? 10 : 1)
    ) {
      claimKeyboardEvent(event);
      return;
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      this.deleteSelection()
    ) {
      claimKeyboardEvent(event);
    }
  };

  private nudgeSelection(
    key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
    distance: number
  ): boolean {
    if (this.host.readonly) {
      return false;
    }
    const delta = {
      x: key === "ArrowLeft" ? -distance : key === "ArrowRight" ? distance : 0,
      y: key === "ArrowUp" ? -distance : key === "ArrowDown" ? distance : 0
    };
    const operations: DrawingOperation[] = this.selectedKnownElements().map(
      (element) => ({
        type: "set_geometry",
        id: element.id,
        geometry: translateElementGeometry(element.geometry, delta)
      })
    );
    return operations.length > 0 && this.commitHumanOperations(operations);
  }

  private commitHumanOperations(
    operations: readonly DrawingOperation[]
  ): boolean {
    if (operations.length === 0 || this.host.readonly) {
      return false;
    }
    const transaction: DrawingTransaction = {
      baseRevision: getWorkspaceRevision(this.workspace),
      transactionId: `human:${globalThis.crypto.randomUUID()}`,
      operations
    };
    try {
      const result = this.applyTransaction(transaction);
      this.options.onTransaction?.(transaction, result.revision);
      return true;
    } catch (error) {
      const message =
        error instanceof TransactionError ||
        error instanceof CanvasHostError
          ? error.message
          : "Unexpected transaction failure";
      this.options.onError(message, error);
      this.refresh();
      return false;
    }
  }

  /**
   * Exact-property gestures project the same core transaction used by commit,
   * but only into the scene preview. This keeps validation, bindings and
   * selection chrome truthful without writing a history entry per pointer
   * movement.
   */
  private previewInspectorOperations(
    operations: readonly DrawingOperation[] | null
  ): void {
    if (
      operations === null ||
      operations.length === 0 ||
      this.host.readonly
    ) {
      this.scheduleInspectorPreview(null);
      return;
    }
    try {
      const projected = applyDrawingTransaction(this.workspace, {
        baseRevision: getWorkspaceRevision(this.workspace),
        transactionId: "preview:selection-inspector",
        operations
      }).workspace;
      this.scheduleInspectorPreview({
        elements: changedResolvedElements(this.workspace, projected),
        selectionIds: this.tools.selection
      });
    } catch {
      // A temporarily invalid typed value has no visual projection. The
      // ordinary commit path remains the sole owner of user-facing errors.
      this.scheduleInspectorPreview(null);
    }
  }

  private scheduleToolPreview(preview: DrawingPreview | null): void {
    this.pendingToolPreview = preview;
    if (preview !== null) {
      // Direct manipulation is the visible truth until it finishes. A native
      // selection refresh may reset the inspector asynchronously, but cannot
      // erase the shape already following the pointer.
      this.pendingInspectorPreview = null;
    }
    this.schedulePreviewFrame();
  }

  private scheduleInspectorPreview(preview: DrawingPreview | null): void {
    if (this.pendingToolPreview !== null) {
      if (preview === null) {
        this.pendingInspectorPreview = null;
      }
      return;
    }
    this.pendingInspectorPreview = preview;
    this.schedulePreviewFrame();
  }

  private schedulePreviewFrame(): void {
    if (this.previewFrame !== null) {
      return;
    }
    this.previewFrame = globalThis.requestAnimationFrame(() => {
      this.previewFrame = null;
      if (!this.disposed) {
        const preview =
          this.pendingToolPreview ?? this.pendingInspectorPreview;
        this.scene.setPreview(preview);
        this.options.onDrawingPreview?.(preview?.elements ?? null);
        this.syncSelectionToolbar();
      }
    });
  }

  /** Drawing and native selection are mutually exclusive ownership domains. */
  private showDrawingSelection(
    ids: readonly string[],
    mode: SelectionChangeMode = "exclusive"
  ): void {
    this.inlineLabelSelectionId = null;
    if (mode === "exclusive" && ids.length > 0) {
      this.host.clearNativeSelection();
    }
    this.renderSelection(ids);
    this.updateInspector(ids);
    this.toolbar.setSelection(this.selectionStyleContext());
    this.syncSelectionToolbar();
    this.options.onChange?.(this);
  }

  private refresh(): void {
    this.workspace = this.host.readWorkspace();
    this.snapEngine = this.createSnapEngine();
    const validIds = new Set(
      this.workspace.document.elements.map((element) => element.id)
    );
    const selection = this.tools.selection.filter((id) => validIds.has(id));
    if (selection.length !== this.tools.selection.length) {
      this.tools.setSelection(selection);
    }
    this.scene.setWorkspace(this.workspace);
    this.refreshFileLinks();
    this.refreshLabelEditor();
    this.renderSelection(selection);
    this.toolbar.setDisabled(this.host.readonly);
    this.updateInspector(selection);
    this.toolbar.setSelection(this.selectionStyleContext());
    this.syncSelectionToolbar();
    this.options.onChange?.(this);
  }

  private refreshFileLinks(): void {
    const visibleNodes = this.workspace.nativeNodes.filter(
      (node) => this.host.getNativeNodeBounds(node.id) !== undefined
    );
    this.scene.setFileLinks(
      this.options.fileLinks?.read(visibleNodes) ?? []
    );
  }

  private syncSelectionToolbar(): void {
    this.toolbar.setSelectionAnchor(this.scene.getSelectionClientRect());
  }

  private renderSelection(ids: readonly string[]): void {
    const resizeTarget = this.tools.resizeBoundaryTarget;
    if (resizeTarget === null) {
      delete this.surface.dataset.canvasDrawingResizeSelection;
      delete this.surface.dataset.canvasDrawingGroupResize;
    } else {
      this.surface.dataset.canvasDrawingResizeSelection = "true";
      if (resizeTarget.kind === "selection") {
        this.surface.dataset.canvasDrawingGroupResize = "true";
      } else {
        delete this.surface.dataset.canvasDrawingGroupResize;
      }
    }
    this.scene.setSelection(ids, {
      ...(resizeTarget?.kind === "selection"
        ? { resizeBounds: resizeTarget.bounds }
        : {})
    });
  }

  /**
   * The style row edits a selection when there is one. Fill is offered only
   * when every selected element can actually carry it.
   */
  private selectionStyleContext(): SelectionStyleContext | null {
    const selected = this.selectedKnownElements();
    const first = selected[0];
    if (first === undefined) {
      return null;
    }
    return {
      count: selected.length,
      exactTargetId: selected.length === 1 ? first.id : null,
      style: first.style,
      plane: first.plane,
      supportsStroke: selected.every((element) => element.type !== "svg"),
      supportsFill: selected.every(acceptsFill),
      supportsDash: selected.every(
        (element) => element.type !== "stroke" && element.type !== "svg"
      ),
      markerScale: selected.every(
        (element) => element.type === "stroke" && element.brush === "marker"
      )
    };
  }

  /**
   * The one place that converts Canvas zoom into world units. Snapping, adorner
   * geometry and handle hit radii all read screen distances through it.
   */
  private worldUnitsPerScreenPixel(): number {
    const viewport = this.host.getViewportBounds();
    const screenWidth = this.host.interactionElement().clientWidth;
    return screenWidth > 0 && viewport.width > 0
      ? viewport.width / screenWidth
      : 1;
  }

  private createSnapEngine(): SnapEngine {
    return new SnapEngine(snapTargetsFromWorkspace(this.workspace), {
      gridSpacing: 20,
      threshold: SNAP_THRESHOLD_SCREEN_PX * this.worldUnitsPerScreenPixel()
    });
  }

  private selectedKnownElements(): KnownDrawingElement[] {
    const selected = new Set(this.tools.selection);
    return resolveWorkspaceBindings(this.workspace).elements.filter(
      (element): element is KnownDrawingElement =>
        selected.has(element.id) && isKnownDrawingElement(element)
    );
  }

  private knownElement(id: string): KnownDrawingElement | null {
    const element = resolveWorkspaceBindings(this.workspace).elements.find(
      (candidate) => candidate.id === id
    );
    return element !== undefined && isKnownDrawingElement(element)
      ? element
      : null;
  }

  private refreshLabelEditor(): void {
    const id = this.labelEditor.activeId;
    this.labelEditor.refresh(
      id === null ? null : this.knownElement(id),
      this.host.readonly
    );
  }

  private updateInspector(selection: readonly string[]): void {
    const inlineSelection =
      selection.length === 1 &&
      selection[0] === this.inlineLabelSelectionId;
    this.inspector.update(
      this.workspace,
      inlineSelection ? [] : selection,
      this.host.readonly
    );
  }

  private selectedTargets(): AlignableTarget[] {
    return this.selectedKnownElements().map((element) => ({
      kind: "drawing",
      id: element.id
    }));
  }

  private selectedBounds(): Rect | null {
    return selectionBounds(
      resolveWorkspaceBindings(this.workspace),
      new Set(this.tools.selection)
    );
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new CanvasHostError(
        "host_unavailable",
        `Canvas session "${this.filePath}" is closed.`
      );
    }
  }

  private rememberPeerTransaction(transactionId: string): void {
    this.acceptedPeerTransactions.add(transactionId);
    if (this.acceptedPeerTransactions.size <= 256) {
      return;
    }
    const oldest = this.acceptedPeerTransactions.values().next().value;
    if (typeof oldest === "string") {
      this.acceptedPeerTransactions.delete(oldest);
    }
  }
}

const centerX = (rect: Rect): number => rect.x + rect.width / 2;
const centerY = (rect: Rect): number => rect.y + rect.height / 2;

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length &&
  left.every((id, index) => id === right[index]);

const changedResolvedElements = (
  before: DrawingWorkspace,
  after: DrawingWorkspace
): KnownDrawingElement[] => {
  const beforeById = new Map(
    resolveWorkspaceBindings(before).elements.map((element) => [
      element.id,
      JSON.stringify(element)
    ])
  );
  return resolveWorkspaceBindings(after).elements.filter(
    (element): element is KnownDrawingElement =>
      isKnownDrawingElement(element) &&
      beforeById.get(element.id) !== JSON.stringify(element)
  );
};

const acceptsFill = (element: KnownDrawingElement): boolean =>
  element.type === "shape" &&
  element.shape !== "axis" &&
  element.shape !== "cycle" &&
  element.shape !== "wave" &&
  element.shape !== "arc" &&
  element.shape !== "brace" &&
  (element.shape !== "polyline" || element.geometry.closed);

const sameStroke = (
  left: StrokeElement,
  right: StrokeElement
): boolean =>
  encodeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements: [left]
  }) === encodeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements: [right]
  });

const cleanupSession = (cleanup: (() => void)[]): void => {
  for (const release of cleanup.splice(0).reverse()) {
    try {
      release();
    } catch (error) {
      console.error("Canvas Drawing session cleanup failed:", error);
    }
  }
};

const reflectActiveTool = (
  surface: HTMLElement,
  tool: ToolId
): void => {
  surface.dataset.canvasDrawingTool = tool;
};

const reflectEditable = (
  surface: HTMLElement,
  editable: boolean
): void => {
  surface.dataset.canvasDrawingEditable = editable ? "true" : "false";
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element> & {
    readonly isContentEditable?: boolean;
  };
  return (
    element.isContentEditable === true ||
    element.matches?.("input, textarea, select, [role='textbox']") === true
  );
};

const ownsEventTarget = (
  surface: HTMLElement,
  target: EventTarget | null
): boolean => {
  if (target === surface) {
    return true;
  }
  if (typeof surface.contains !== "function") {
    // Lightweight host doubles do not model a DOM tree.
    return true;
  }
  if (target === null || typeof target !== "object") {
    return false;
  }
  try {
    return surface.contains(target as Node);
  } catch {
    return false;
  }
};

const claimKeyboardEvent = (event: KeyboardEvent): void => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};
