import type {
  DrawingDocument,
  DrawingWorkspace,
  NativeCanvasNode
} from "../core/drawing-document";
import type { CardinalSide, Point, Rect } from "../core/geometry";
import type { JsonObject } from "../core/drawing-element";
import { NATIVE_CARD_DRAWING_KEY } from "./native-card-drawing-storage";

export const CANVAS_DRAWING_METADATA_KEY = NATIVE_CARD_DRAWING_KEY;

export type DrawingPlane = "background" | "foreground";

export interface NativeCanvasSelection {
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
}

/**
 * The stable, public projection of one native Canvas connection point.
 * Private DOM selectors and runtime node objects remain inside the host.
 */
export interface NativeCanvasConnectionHandle {
  readonly id: string;
  readonly bounds: Rect;
  readonly anchor: CardinalSide;
}

/**
 * Stable projections of native cards that own a content area. Card content,
 * runtime objects and native DOM stay owned by Obsidian and the concrete host.
 */
interface NativeCanvasContentNodeBase {
  readonly id: string;
  readonly bounds: Rect;
}

export interface NativeCanvasFileNode
  extends NativeCanvasContentNodeBase {
  readonly type: "file";
  readonly file: string;
}

export interface NativeCanvasTextNode
  extends NativeCanvasContentNodeBase {
  readonly type: "text";
  readonly text: string;
}

/** Native card kinds whose content area can host an embedded surface. */
export type NativeCanvasContentNode =
  | NativeCanvasFileNode
  | NativeCanvasTextNode;

export type NativeCanvasContentPresentation = "card" | "widget";

/**
 * One ordinary JSON Canvas edge together with its namespaced extensions.
 * The concrete host keeps this projection synchronized from authoritative
 * loaded/native snapshots so consumers never have to sample transient private
 * Canvas runtime state.
 */
export interface NativeCanvasEdgeData {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly data: JsonObject;
}

/**
 * A stable, view-local root inside a native card's content area.
 * Multiple leases for the same node share `parent`; the host moves that same
 * root across native DOM rerenders and removes it after the final release.
 */
export interface NativeCanvasContentNodeMount {
  readonly node: NativeCanvasContentNode;
  readonly parent: HTMLElement;
  /**
   * Lets embedded content own pointer input without teaching feature code
   * about Obsidian's private content blocker. Leases compose: the blocker is
   * restored only after every interactive lease releases ownership.
   */
  setInteractive(interactive: boolean): void;
  /** Keeps native geometry and chrome ownership while changing content presentation. */
  setPresentation(presentation: NativeCanvasContentPresentation): void;
  release(): void;
}

/**
 * A stable SVG surface physically owned by one native card. Its local user
 * coordinates match the card's own Canvas units, so native move, resize,
 * stacking and clipping apply without a parallel animation loop.
 */
export interface NativeCanvasDrawingMount {
  readonly parent: SVGSVGElement;
  release(): void;
}

export type NativeCanvasContentNodeListener = (
  nodes: readonly NativeCanvasContentNode[]
) => void;

export type CanvasToolbarPlacement = "left-rail";

/**
 * The view-local root for the left drawing rail. The host owns its lease;
 * the toolbar owns and removes the controls it appends to `parent`.
 */
export interface CanvasToolbarMount {
  readonly parent: HTMLElement;
  readonly placement: CanvasToolbarPlacement;
  release(): void;
}

export interface CanvasHostSnapshot {
  readonly workspace: DrawingWorkspace;
  readonly revision: string;
}

/** Exact pixels of the visible Canvas owned by the live Obsidian view. */
export interface CanvasHostViewportImage {
  readonly png: Uint8Array;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly viewport: Rect;
}

/** Native camera state shared between open Canvas views. */
export interface CanvasHostViewportState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export type CanvasHistoryDirection = "undo" | "redo";

export interface CanvasHostCommitOptions {
  /**
   * Reject the commit if the live canvas no longer matches the state that the
   * caller inspected. Omit only for a synchronous human gesture that started
   * from the same host instance.
   */
  readonly expectedRevision?: string;
  readonly transactionId?: string;
}

export interface CanvasHostCommitReceipt {
  readonly transactionId?: string;
  readonly filePath: string;
  readonly previousRevision: string;
  readonly revision: string;
  readonly drawingChanged: boolean;
  readonly nativeNodeIds: readonly string[];
  readonly createdNativeEdgeIds: readonly string[];
  readonly updatedNativeEdgeIds: readonly string[];
  readonly deletedNativeEdgeIds: readonly string[];
  readonly historyRecorded: boolean;
  /**
   * `true` means Obsidian accepted the save request and its own Canvas view was
   * asked to cross the native persistence boundary immediately.
   */
  readonly saveRequested: boolean;
}

export interface CanvasHostFileAccessReceipt {
  readonly filePath: string;
  /** Logical revision shared by the live host and persisted `.canvas`. */
  readonly revision: string;
}

export type CanvasHostDiagnosticCode =
  | "advanced_canvas_missing"
  | "advanced_canvas_version_mismatch"
  | "advanced_canvas_events_missing"
  | "canvas_contract_missing"
  | "canvas_dom_detached"
  | "canvas_metadata_missing"
  | "drawing_decode_failed"
  | "host_disposed"
  | "commit_indeterminate";

export interface CanvasHostDiagnostic {
  readonly code: CanvasHostDiagnosticCode;
  readonly message: string;
  readonly capability?: string;
}

export interface CanvasHostCapabilities {
  readonly ok: boolean;
  readonly target: {
    readonly obsidian: "1.12.7";
    readonly advancedCanvas: "6.5.0";
    readonly metadata: "1.0-1.0";
  };
  readonly detected: {
    readonly obsidianApiCompatible: boolean;
    readonly advancedCanvasActive: boolean;
    readonly advancedCanvasVersion: string | null;
    readonly metadataVersion: string | null;
    readonly filePath: string | null;
  };
  readonly features: {
    readonly lifecycleEvents: boolean;
    readonly dataEvents: boolean;
    readonly worldSvgPlanes: boolean;
    readonly clientToWorld: boolean;
    readonly viewportBounds: boolean;
    readonly nativeHistory: boolean;
    readonly nativeSaveScheduling: boolean;
    readonly nativeSelection: boolean;
    readonly readonlyState: boolean;
  };
  readonly diagnostics: readonly CanvasHostDiagnostic[];
}

export type CanvasHostChangeSource =
  | "loaded"
  | "committed"
  | "undo"
  | "redo"
  | "native"
  | "viewport"
  | "selection"
  | "readonly"
  | "closed";

export interface CanvasHostChangeEvent {
  readonly source: CanvasHostChangeSource;
  readonly host: CanvasHost;
}

export type CanvasHostListener = (event: CanvasHostChangeEvent) => void;

export class CanvasHostError extends Error {
  constructor(
    readonly code:
      | "host_unavailable"
      | "readonly"
      | "stale_revision"
      | "invalid_native_state"
      | "commit_indeterminate",
    message: string
  ) {
    super(message);
    this.name = "CanvasHostError";
  }
}

/**
 * The complete boundary consumed by tools, rendering and agent entry points.
 * Only the concrete Advanced Canvas adapter may know Obsidian's private Canvas
 * objects. Every write is a whole-workspace transaction and therefore one
 * native history entry.
 */
export interface CanvasHost {
  readonly filePath: string;
  readonly readonly: boolean;

  getCapabilities(): CanvasHostCapabilities;
  readSnapshot(): CanvasHostSnapshot;
  readWorkspace(): DrawingWorkspace;
  readDrawing(): DrawingDocument;

  /** Moves the ordinary native Canvas history by one available snapshot. */
  stepHistory(direction: CanvasHistoryDirection): boolean;

  commitWorkspace(
    workspace: DrawingWorkspace,
    options?: CanvasHostCommitOptions
  ): CanvasHostCommitReceipt;
  commitDrawing(
    document: DrawingDocument,
    options?: CanvasHostCommitOptions
  ): CanvasHostCommitReceipt;

  /**
   * Completes the native save boundary and waits until an external reader sees
   * the same logical workspace revision as the open Canvas.
   */
  prepareExternalFileAccess(): Promise<CanvasHostFileAccessReceipt>;

  mountLayer(plane: DrawingPlane): SVGSVGElement;
  acquireToolbarMount(): CanvasToolbarMount;
  interactionElement(): HTMLElement;
  isCanvasChromeTarget(target: EventTarget | null): boolean;
  isNativeCanvasTarget(target: EventTarget | null): boolean;
  /** Returns the native card whose own DOM contains this target, if any. */
  getNativeNodeTarget(target: EventTarget | null): NativeCanvasNode | null;
  getNativeConnectionHandle(
    target: EventTarget | null
  ): NativeCanvasConnectionHandle | null;
  listNativeContentNodes(): readonly NativeCanvasContentNode[];
  /** Publishes the current snapshot immediately, then each live target change. */
  observeNativeContentNodes(
    listener: NativeCanvasContentNodeListener
  ): () => void;
  /** Returns a cloned ordinary JSON Canvas node, including extensions. */
  readNativeNodeData(id: string): JsonObject | null;
  /** Returns cloned ordinary JSON Canvas edges, including extensions. */
  listNativeEdgeData(): readonly NativeCanvasEdgeData[];
  acquireNativeContentNodeMount(
    id: string
  ): NativeCanvasContentNodeMount | null;
  acquireNativeDrawingMount(id: string): NativeCanvasDrawingMount | null;
  /**
   * Returns the native card that Obsidian itself considers visually topmost at
   * this world point. The concrete host owns private spatial-index and z-order
   * semantics; callers must not reconstruct them from serialized node order.
   */
  hitNativeNode(point: Point, tolerance?: number): NativeCanvasNode | null;
  clientToWorld(point: Point): Point;

  getViewportBounds(): Rect;
  getViewportState(): CanvasHostViewportState;
  /** Applies a peer camera without creating document history. */
  setPeerViewport(viewport: CanvasHostViewportState): void;
  /**
   * Captures the visible Canvas surface itself, excluding adjacent workspace
   * panes. The image and viewport are sampled from the same live host.
   */
  captureViewportImage(): Promise<CanvasHostViewportImage | null>;
  /**
   * Returns live geometry only while the card participates in the current
   * native scene. Children of a collapsed group remain durable Canvas data,
   * but have no live bounds until the group expands again.
   */
  getNativeNodeBounds(id: string): Rect | undefined;
  isNativeGestureActive(): boolean;
  /** Projects peer card movement without writing history or scheduling save. */
  setPeerNativePreview(nodes: readonly NativeCanvasNode[] | null): void;
  /** Restores preview state, then records peer bounds as one native commit. */
  commitPeerNativeBounds(
    nodes: readonly NativeCanvasNode[],
    options?: CanvasHostCommitOptions
  ): CanvasHostCommitReceipt;
  getNativeSelection(): NativeCanvasSelection;
  clearNativeSelection(): void;
  setNativeSelection(selection: NativeCanvasSelection): void;
  /** Makes one real node the native exclusive selection. */
  selectNativeNode(id: string): boolean;

  subscribe(listener: CanvasHostListener): () => void;
  dispose(): void;
}
