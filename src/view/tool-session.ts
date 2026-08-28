import {
  DEFAULT_ELEMENT_STYLE,
  MARKER_INK,
  createBoundsShapeElement,
  defaultCylinderCapRatio,
  elementHasBindings,
  getElementAnchorPoint,
  getRectAnchorPoint,
  isKnownDrawingElement
} from "../core/index";
import {
  ADORNER_SCREEN_METRICS,
  adornerFor,
  hitVertexHandle,
  isVertexEditableElement,
  moveVertex
} from "./adorner";
import {
  SELECTION_HIT_TOLERANCE,
  boundsShapeLabelGrabOffset,
  boundsShapeLabelPositionAt,
  elementsInRect,
  hitDrawingResizeBoundary,
  hitBoundsShapeLabel,
  hitRectResizeBoundary,
  hitTestDrawingResizeBoundary,
  hitTestDrawing,
  resizeRotatedBoundsFromHandle,
  scaleGeometry,
  selectionBounds,
  selectionHandles,
  translateGeometry
} from "./selection";

import type {
  AngleElement,
  BoundsShapeElement,
  BoundsShapeKind,
  ConnectorElement,
  ConnectorEndpoint,
  DimensionElement,
  DrawingDocument,
  DrawingOperation,
  DrawingPlane,
  ElementBinding,
  ElementGeometry,
  ElementStyle,
  KnownDrawingElement,
  LabelPosition,
  Point,
  PolylineShapeElement,
  Rect,
  ShapeElement,
  StrokeElement,
  StrokePoint
} from "../core/index";
import type { DrawingPreview } from "../render/svg-scene";
import type { VertexEditableDrawingElement } from "./adorner";
import type { LiveStrokeGesture } from "./live-stroke";
import type {
  BoundsResizeElement,
  ElementHit,
  LabelPaintInsets,
  ResizeHandle,
  SelectionHandle
} from "./selection";
import type {
  SnapGuide,
  SnapRequest,
  SnapResult
} from "./snap-engine";
import type { NativeCanvasConnectionHandle } from "../host/index";
import {
  createPlacedElementOperations,
  duplicateDrawingElements
} from "./duplicate-elements";

const SHAPE_TOOL_IDS = [
  "rectangle",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "parallelogram",
  "cylinder",
  "cycle",
  "axis",
  "wave",
  "arc",
  "brace"
] as const satisfies readonly BoundsShapeKind[];

export const TOOL_IDS = [
  "select",
  "pen",
  "marker",
  "eraser",
  ...SHAPE_TOOL_IDS,
  "line",
  "polyline",
  "arrow",
  "connector",
  "dimension",
  "angle"
] as const;

export type ToolId = (typeof TOOL_IDS)[number];
export type ToolStyle = ElementStyle;

export const DEFAULT_PEN_STYLE: ToolStyle = {
  ...DEFAULT_ELEMENT_STYLE,
  strokeWidth: 3,
  fill: null
};

export const DEFAULT_MARKER_STYLE: ToolStyle = {
  ...DEFAULT_ELEMENT_STYLE,
  stroke: MARKER_INK,
  strokeWidth: 18,
  fill: null,
  opacity: 0.35
};

export const DEFAULT_SHAPE_STYLE: ToolStyle = {
  ...DEFAULT_ELEMENT_STYLE,
  fill: null
};

export interface ToolPointerInput {
  readonly pointerId: number;
  readonly client: Point;
  readonly pressure?: number;
  readonly pointerType?: string;
  readonly shiftKey?: boolean;
  readonly primaryButton?: boolean;
  readonly clickCount?: number;
  /** Monotonic PointerEvent time used to discard overlapping coalesced batches. */
  readonly sampleTime?: number;
  /** Ctrl or Option/Alt: native-style drag duplication. */
  readonly duplicateKey?: boolean;
}

export interface ToolKeyboardInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
}

export interface NativeDrawingTarget {
  readonly id: string;
  readonly bounds: Rect;
}

export type ResizeBoundaryHover =
  | {
      readonly kind: "drawing";
      readonly id: string;
      readonly handle: ResizeHandle;
      readonly cursor: SelectionHandle["cursor"];
    }
  | {
      readonly kind: "selection";
      readonly bounds: Rect;
      readonly handle: ResizeHandle;
      readonly cursor: SelectionHandle["cursor"];
    };

export type ResizeBoundaryTarget =
  | { readonly kind: "drawing"; readonly id: string }
  | { readonly kind: "selection"; readonly bounds: Rect };

interface ResizeInteractionHit {
  readonly kind: "drawing" | "selection";
  readonly id?: string;
  readonly handle: ResizeHandle;
}

export interface ToolSessionOptions {
  readonly surface: HTMLElement;
  /** Resolved display document used for hit-testing and gesture geometry. */
  readonly getDocument: () => DrawingDocument;
  /**
   * Persisted source document used to retain untouched fallback points and
   * bindings when a resolved linear element is edited.
   */
  readonly getPersistedDocument?: () => DrawingDocument;
  readonly clientToWorld: (client: Point) => Point;
  readonly onCommit: (operations: readonly DrawingOperation[]) => boolean;
  readonly onPreview: (preview: DrawingPreview | null) => void;
  readonly onLiveStroke?: (stroke: LiveStrokeGesture) => void;
  readonly onSelectionChange?: (
    ids: readonly string[],
    mode: SelectionChangeMode
  ) => void;
  readonly onEditLabel?: (id: string) => void;
  readonly onResizeBoundaryHover?: (
    hover: ResizeBoundaryHover | null
  ) => void;
  /** Cursor of the active captured resize gesture, not hover state. */
  readonly onActiveResizeCursor?: (
    cursor: SelectionHandle["cursor"] | null
  ) => void;
  readonly onToolChange?: (tool: ToolId) => void;
  readonly isCanvasChromeTarget?: (target: EventTarget | null) => boolean;
  readonly isNativeCanvasTarget?: (target: EventTarget | null) => boolean;
  readonly getNativeNodeTarget?: (
    target: EventTarget | null
  ) => NativeDrawingTarget | null;
  readonly getNativeConnectionHandle?: (
    target: EventTarget | null
  ) => NativeCanvasConnectionHandle | null;
  readonly canEdit?: () => boolean;
  readonly hitNativeTarget?: (
    point: Point,
    tolerance?: number
  ) => NativeDrawingTarget | null;
  /** True while Obsidian owns a real card or edge selection. */
  readonly hasNativeSelection?: () => boolean;
  /** Exact extents of the currently rendered SVG label, including its halo. */
  readonly getLabelPaintInsets?: (id: string) => LabelPaintInsets | null;
  readonly snapPoint?: (request: ToolSnapRequest) => SnapResult;
  readonly createId?: (kind: ToolId) => string;
  /**
   * Hit tolerances for adorner handles are screen distances; without this the
   * grab radius silently grows and shrinks with canvas zoom.
   */
  readonly worldUnitsPerScreenPixel?: () => number;
  /**
   * Opt-in because native Canvas owns blank-space marquee and panning. The
   * default controller only captures direct interactions with drawing objects.
   */
  readonly captureEmptySelection?: boolean;
  /** On a tablet, touch stays with native Canvas while Pencil/mouse draw. */
  readonly drawingPointerMode?: "all" | "pen-or-mouse";
}

export type SelectionChangeMode =
  | "exclusive"
  | "native-sync";

export interface ToolSnapRequest extends SnapRequest {
  readonly tool: ToolId;
}

export type StyledToolId = Exclude<ToolId, "select" | "eraser">;

interface GestureBase {
  readonly pointerId: number;
  /** Tool that owns this gesture, independent of later toolbar state. */
  readonly tool: ToolId;
  readonly start: Point;
  current: Point;
}

interface StrokeGesture extends GestureBase {
  readonly kind: "stroke";
  readonly element: StrokeElement;
  readonly points: StrokePoint[];
  predictedPoints: StrokePoint[];
  lastSampleTime: number | null;
}

interface ShapeGesture extends GestureBase {
  readonly kind: "shape";
  readonly element: BoundsShapeElement;
}

interface PolylineGesture extends GestureBase {
  readonly kind: "polyline";
  readonly element: PolylineShapeElement;
  readonly points: Point[];
}

interface ConnectorGesture extends GestureBase {
  readonly kind: "connector";
  readonly tool: "line" | "arrow" | "connector";
  readonly bindsEndpoints: boolean;
  readonly element: ConnectorElement;
  readonly pointerStart: Point;
  pointerCurrent: Point;
  end: ConnectorEndpoint;
}

interface DimensionGesture extends GestureBase {
  readonly kind: "dimension";
  readonly element: DimensionElement;
}

interface AngleGesture extends GestureBase {
  readonly kind: "angle";
  readonly element: AngleElement;
}

interface EraserGesture extends GestureBase {
  readonly kind: "eraser";
  readonly ids: Set<string>;
}

interface MoveGesture extends GestureBase {
  readonly kind: "move";
  readonly elements: readonly KnownDrawingElement[];
  readonly originalBounds: Rect;
  readonly duplicateIds: ReadonlyMap<string, string> | null;
}

interface LabelMoveGesture extends GestureBase {
  readonly kind: "label";
  readonly element: BoundsShapeElement;
  readonly paintInsets: LabelPaintInsets | null;
  readonly grabOffset: Point;
  readonly centerSnapDistance: number;
}

interface ResizeGesture extends GestureBase {
  readonly kind: "resize";
  readonly elements: readonly KnownDrawingElement[];
  readonly originalBounds: Rect;
  readonly rotation: number;
  readonly handle: ResizeHandle;
}

type DirectResizeTarget =
  | {
      readonly kind: "drawing";
      readonly element: BoundsResizeElement;
      readonly handle: SelectionHandle;
    }
  | {
      readonly kind: "selection";
      readonly elements: readonly KnownDrawingElement[];
      readonly bounds: Rect;
      readonly handle: SelectionHandle;
    };

type DirectResizePreparation =
  | {
      readonly kind: "drawing";
      readonly element: BoundsResizeElement;
    }
  | {
      readonly kind: "selection";
      readonly elements: readonly KnownDrawingElement[];
      readonly bounds: Rect;
    };

interface VertexGesture extends GestureBase {
  readonly kind: "vertex";
  readonly element: VertexEditableDrawingElement;
  readonly persistedElement: VertexEditableDrawingElement;
  readonly handleId: string;
  readonly rebinds: boolean;
}

interface MarqueeGesture extends GestureBase {
  readonly kind: "marquee";
  readonly delegatedToNative: boolean;
  readonly additive: boolean;
  readonly initialSelection: ReadonlySet<string>;
}

type Gesture =
  | StrokeGesture
  | ShapeGesture
  | PolylineGesture
  | ConnectorGesture
  | DimensionGesture
  | AngleGesture
  | EraserGesture
  | MoveGesture
  | LabelMoveGesture
  | ResizeGesture
  | VertexGesture
  | MarqueeGesture;

const SHAPE_TOOLS = new Set<ToolId>(SHAPE_TOOL_IDS);
const STROKE_TOOLS = new Set<ToolId>(["pen", "marker"]);
const MINIMUM_GESTURE_DISTANCE = 1;
const LABEL_CENTER_SNAP_SCREEN_PX = 8;
const TOOL_SHORTCUTS: Readonly<Record<string, ToolId>> = {
  v: "select",
  p: "pen",
  m: "marker",
  e: "eraser",
  r: "rectangle",
  o: "ellipse",
  d: "diamond",
  l: "line",
  y: "polyline",
  a: "arrow",
  c: "connector",
  i: "dimension",
  g: "angle"
};

/**
 * Local pointer controller for one open Canvas view. It never listens on
 * window/document and never writes DrawingDocument itself: a completed human
 * gesture emits one absolute operation batch for the transaction core.
 */
export class ToolSession {
  private tool: ToolId = "select";
  private plane: DrawingPlane = "foreground";
  private selectedIds = new Set<string>();
  /**
   * A group is normally one direct-manipulation target. Entering it keeps the
   * same persisted groupId while letting one member own selection and editing.
   */
  private activeGroupId: string | null = null;
  private groupFocusId: string | null = null;
  private gesture: Gesture | null = null;
  private snapGuides: readonly SnapGuide[] = [];
  private readonly styles = new Map<StyledToolId, ToolStyle>();
  private readonly createId: (kind: ToolId) => string;
  private resizeBoundaryHover: ResizeBoundaryHover | null = null;
  private activeResizeCursor: SelectionHandle["cursor"] | null = null;
  private expectedCaptureRelease: number | null = null;
  private duplicateContextMenu:
    | { readonly client: Point; readonly expiresAt: number }
    | null = null;

  constructor(private readonly options: ToolSessionOptions) {
    this.createId =
      options.createId ??
      ((kind) => `draw:${kind}:${globalThis.crypto.randomUUID()}`);
    for (const tool of TOOL_IDS) {
      if (tool !== "select" && tool !== "eraser") {
        this.styles.set(tool, defaultStyleForTool(tool));
      }
    }

    options.surface.addEventListener("pointerdown", this.onPointerDown, true);
    options.surface.addEventListener("pointermove", this.onPointerMove, true);
    options.surface.addEventListener("pointerup", this.onPointerUp, true);
    options.surface.addEventListener("pointercancel", this.onPointerCancel, true);
    options.surface.addEventListener("pointerleave", this.onPointerLeave, true);
    options.surface.addEventListener(
      "lostpointercapture",
      this.onLostPointerCapture,
      true
    );
    options.surface.addEventListener("dblclick", this.onDoubleClick, true);
    options.surface.addEventListener("contextmenu", this.onContextMenu, true);
  }

  get activeTool(): ToolId {
    return this.tool;
  }

  get selection(): readonly string[] {
    return [...this.selectedIds];
  }

  get activeGroup(): string | null {
    return this.activeGroupId;
  }

  /** The selected owner, prepared before hover only when selection exists. */
  get resizeBoundaryTarget(): ResizeBoundaryTarget | null {
    if (this.options.canEdit?.() === false) {
      return null;
    }
    const preparation = this.selectedResizePreparation(
      this.options.getDocument()
    );
    if (preparation === null) {
      return null;
    }
    if (preparation.kind === "drawing") {
      return { kind: preparation.kind, id: preparation.element.id };
    }
    return {
      kind: preparation.kind,
      bounds: { ...preparation.bounds }
    };
  }

  get isDelegatingNativeMarquee(): boolean {
    return (
      this.gesture?.kind === "marquee" &&
      this.gesture.delegatedToNative
    );
  }

  /**
   * Executes drawing-owned keyboard semantics. CanvasSession is the sole DOM
   * keyboard listener and claims the original event when this returns true.
   */
  handleKeyboardInput(input: ToolKeyboardInput): boolean {
    if (
      input.key === "Enter" &&
      this.gesture?.kind === "polyline" &&
      this.finishPolyline()
    ) {
      return true;
    }
    if (input.key === "Escape" && this.gesture !== null) {
      this.cancel();
      return true;
    }
    if (input.key === "Enter" && this.enterSelectedGroup()) {
      return true;
    }
    if (input.key === "Escape" && this.exitActiveGroup()) {
      return true;
    }
    if (input.metaKey || input.ctrlKey || input.altKey) {
      return false;
    }
    const tool = TOOL_SHORTCUTS[input.key.toLowerCase()];
    if (
      tool === undefined ||
      (tool !== "select" && this.options.canEdit?.() === false)
    ) {
      return false;
    }
    this.setTool(tool);
    return true;
  }

  setTool(tool: ToolId | null): void {
    const nextTool = tool ?? "select";
    if (
      nextTool !== "select" &&
      this.options.canEdit?.() === false
    ) {
      return;
    }
    if (this.tool === nextTool) {
      return;
    }
    this.setResizeBoundaryHover(null);
    this.cancel();
    this.tool = nextTool;
    const releasedSelection =
      nextTool !== "select" && this.selectedIds.size > 0;
    if (releasedSelection) {
      this.selectedIds.clear();
      this.activeGroupId = null;
      this.groupFocusId = null;
    }
    this.options.onToolChange?.(nextTool);
    if (releasedSelection) {
      this.emitSelection();
    }
  }

  setPlane(plane: DrawingPlane): void {
    this.plane = plane;
  }

  setToolStyle(tool: StyledToolId, style: ToolStyle): void {
    this.styles.set(tool, { ...style, dash: [...style.dash] });
  }

  getToolStyle(tool: StyledToolId): ToolStyle {
    return this.styles.get(tool) ?? defaultStyleForTool(tool);
  }

  setSelection(
    ids: readonly string[],
    mode: SelectionChangeMode = "exclusive"
  ): void {
    const next = new Set(ids);
    if (next.size === 0) {
      this.activeGroupId = null;
      this.groupFocusId = null;
    } else if (this.activeGroupId !== null) {
      const active = this.activeGroupId;
      const document = this.options.getDocument();
      const staysInside = [...next].every((id) =>
        document.elements.some(
          (element) =>
            isKnownDrawingElement(element) &&
            element.id === id &&
            element.groupId === active
        )
      );
      if (!staysInside) {
        this.activeGroupId = null;
      }
    }
    if (next.size === 1) {
      this.groupFocusId = [...next][0] ?? null;
    } else if (
      this.groupFocusId !== null &&
      !next.has(this.groupFocusId)
    ) {
      this.groupFocusId = null;
    }
    if (
      next.size !== this.selectedIds.size ||
      [...next].some((id) => !this.selectedIds.has(id))
    ) {
      this.setResizeBoundaryHover(null);
    }
    this.selectedIds = next;
    this.emitSelection(mode);
  }

  /** Enters the one complete selected group and focuses its last-hit member. */
  enterSelectedGroup(): boolean {
    if (this.activeGroupId !== null || this.selectedIds.size === 0) {
      return false;
    }
    const document = this.options.getDocument();
    const groupId = completeSelectedGroupId(document, this.selectedIds);
    if (groupId === null) {
      return false;
    }
    const members = drawingGroupMemberIds(document, groupId);
    const focus =
      this.groupFocusId !== null && members.includes(this.groupFocusId)
        ? this.groupFocusId
        : members[0];
    if (focus === undefined) {
      return false;
    }
    this.activeGroupId = groupId;
    this.groupFocusId = focus;
    this.selectedIds = new Set([focus]);
    this.setResizeBoundaryHover(null);
    this.emitSelection();
    return true;
  }

  /** Leaves member editing and restores the group as one selected whole. */
  exitActiveGroup(): boolean {
    const groupId = this.activeGroupId;
    if (groupId === null) {
      return false;
    }
    const members = drawingGroupMemberIds(
      this.options.getDocument(),
      groupId
    );
    this.activeGroupId = null;
    this.groupFocusId = members[0] ?? null;
    this.selectedIds = new Set(members);
    this.setResizeBoundaryHover(null);
    this.emitSelection();
    return true;
  }

  /**
   * Pure-event entry point used by both DOM listeners and contract tests.
  * Returns whether the input belongs to the drawing layer.
  */
  pointerDown(input: ToolPointerInput): boolean {
    return this.pointerDownResolved(input);
  }

  private pointerDownResolved(
    input: ToolPointerInput,
    directResizeOverride?: DirectResizeTarget | null
  ): boolean {
    if (
      input.primaryButton === false ||
      !this.acceptsDrawingPointer(input)
    ) {
      return false;
    }
    const rawPoint = this.options.clientToWorld(input.client);
    if (this.gesture !== null) {
      if (
        this.gesture.kind !== "polyline" ||
        this.tool !== "polyline" ||
        this.gesture.pointerId !== input.pointerId
      ) {
        return false;
      }
      const snapped = this.snapPoint(rawPoint, this.gesture.tool);
      this.gesture.current = snapped.point;
      this.snapGuides = snapped.guides;
      this.emitGesturePreview();
      return true;
    }
    const document = this.options.getDocument();
    let point = rawPoint;
    const zIndex = nextZIndex(document, this.plane);
    const canEdit = this.options.canEdit?.() ?? true;
    const adorner = canEdit
      ? adornerFor(document, this.selectedIds)
      : null;
    const vertex =
      adorner === null
        ? null
        : hitVertexHandle(adorner, point, this.handleTolerance());
    const directResize =
      vertex === null &&
      canEdit &&
      (this.tool === "select" ||
        (this.selectedIds.size > 0 && !STROKE_TOOLS.has(this.tool)))
        ? directResizeOverride === undefined
          ? this.directResizeTargetAt(document, point)
          : directResizeOverride
        : null;
    const handle = directResize?.handle ?? null;
    if (directResize === null) {
      this.setResizeBoundaryHover(null);
    }

    // Pen and Marker own every drawing-surface contact so hatching can cross
    // existing geometry. Other creation tools may yield an explicit handle to
    // Select because their gestures start from empty canvas space.
    if (
      this.tool !== "select" &&
      !STROKE_TOOLS.has(this.tool) &&
      (vertex !== null || handle !== null)
    ) {
      this.setTool("select");
    }

    if (this.tool === "select") {
      if (vertex !== null) {
        const element = selectedKnownElements(document, this.selectedIds)[0];
        if (element === undefined || !isVertexEditableElement(element)) {
          return false;
        }
        this.gesture = {
          kind: "vertex",
          pointerId: input.pointerId,
          tool: "select",
          start: point,
          current: point,
          element,
          persistedElement: this.persistedVertexElement(element),
          handleId: vertex.id,
          rebinds:
            vertex.role === "endpoint" &&
            (element.type === "connector" || element.type === "dimension")
        };
        this.emitGesturePreview();
        return true;
      }

      if (
        handle !== null &&
        directResize !== null
      ) {
        if (!this.selectDirectResizeTarget(directResize)) {
          return false;
        }
        this.setResizeBoundaryHover(resizeBoundaryHoverForTarget(directResize));
        const elements = directResize.kind === "selection"
          ? directResize.elements
          : [directResize.element];
        const originalBounds =
          directResize.kind === "selection"
            ? directResize.bounds
            : directResize.element.geometry.bounds;
        this.gesture = {
          kind: "resize",
          pointerId: input.pointerId,
          tool: "select",
          start: point,
          current: point,
          elements,
          originalBounds,
          rotation:
            directResize.kind === "drawing"
              ? directResize.element.geometry.rotation
              : 0,
          handle: handle.id
        };
        this.setActiveResizeCursor(handle.cursor);
        return true;
      }

      const hit = this.selectableDrawingAt(document, point);
      if (hit !== null) {
        const directMember =
          hit.element.groupId === undefined ||
          hit.element.groupId === this.activeGroupId;
        const labelElement =
          hit.element.type === "shape" && hit.element.shape !== "polyline"
            ? hit.element
            : null;
        const labelPaintInsets =
          labelElement === null
            ? null
            : this.options.getLabelPaintInsets?.(hit.id) ?? null;
        if (
          canEdit &&
          input.shiftKey !== true &&
          input.duplicateKey !== true &&
          directMember &&
          labelElement !== null &&
          hitBoundsShapeLabel(
            labelElement,
            point,
            0,
            labelPaintInsets ?? undefined
          )
        ) {
          if (this.selectedIds.size !== 1 || !this.selectedIds.has(hit.id)) {
            this.selectedIds = new Set([hit.id]);
            this.emitSelection();
          }
          this.gesture = {
            kind: "label",
            pointerId: input.pointerId,
            tool: "select",
            start: point,
            current: point,
            element: labelElement,
            paintInsets: labelPaintInsets,
            grabOffset: boundsShapeLabelGrabOffset(labelElement, point),
            centerSnapDistance: this.screenDistance(
              LABEL_CENTER_SNAP_SCREEN_PX
            )
          };
          return true;
        }
        if (
          this.activeGroupId !== null &&
          hit.element.groupId !== this.activeGroupId
        ) {
          this.activeGroupId = null;
        }
        const hitIds =
          hit.element.groupId === undefined ||
          hit.element.groupId === this.activeGroupId
            ? [hit.id]
            : drawingGroupMemberIds(document, hit.element.groupId);
        this.groupFocusId = hit.id;
        if (input.shiftKey === true) {
          if (hitIds.every((id) => this.selectedIds.has(id))) {
            for (const id of hitIds) {
              this.selectedIds.delete(id);
            }
            this.emitSelection();
            return true;
          }
          for (const id of hitIds) {
            this.selectedIds.add(id);
          }
        } else if (
          this.selectedIds.size !== hitIds.length ||
          hitIds.some((id) => !this.selectedIds.has(id))
        ) {
          this.selectedIds = new Set(hitIds);
        }
        this.emitSelection();
        if (!canEdit) {
          return true;
        }
        const elements = selectedKnownElements(document, this.selectedIds);
        const duplicateIds =
          input.duplicateKey === true
            ? new Map(
                elements.map((element) => [
                  element.id,
                  `draw:duplicate:${globalThis.crypto.randomUUID()}`
                ])
              )
            : null;
        this.gesture = {
          kind: "move",
          pointerId: input.pointerId,
          tool: "select",
          start: point,
          current: point,
          elements,
          duplicateIds,
          originalBounds:
            selectionBounds(document, this.selectedIds) ??
            { x: point.x, y: point.y, width: 0, height: 0 }
        };
        return true;
      }

      // A drawing marquee owns genuinely empty space, not native Canvas
      // content. Let the native controller receive the same pointer sequence
      // when the click lands on one of its nodes.
      if (this.options.hitNativeTarget?.(point) != null) {
        this.activeGroupId = null;
        this.groupFocusId = null;
        if (this.selectedIds.size > 0) {
          this.selectedIds.clear();
          this.emitSelection("native-sync");
        }
        return false;
      }

      if (input.shiftKey !== true) {
        this.activeGroupId = null;
        this.groupFocusId = null;
        this.selectedIds.clear();
        this.emitSelection();
      }
      if (this.options.captureEmptySelection !== true || !canEdit) {
        return false;
      }
      this.gesture = {
        kind: "marquee",
        pointerId: input.pointerId,
        tool: "select",
        start: point,
        current: point,
        delegatedToNative: false,
        additive: input.shiftKey === true,
        initialSelection: new Set(this.selectedIds)
      };
      return true;
    }

    if (!canEdit) {
      return false;
    }

    if (this.tool === "eraser") {
      const hit = this.selectableDrawingAt(document, point);
      const ids = new Set<string>();
      if (hit !== null) {
        ids.add(hit.id);
      }
      this.gesture = {
        kind: "eraser",
        pointerId: input.pointerId,
        tool: "eraser",
        start: point,
        current: point,
        ids
      };
      return true;
    }

    if (this.tool === "pen" || this.tool === "marker") {
      if (this.selectedIds.size > 0) {
        this.activeGroupId = null;
        this.groupFocusId = null;
        this.selectedIds.clear();
        this.emitSelection();
      }
      const element: StrokeElement = {
        id: this.createId(this.tool),
        type: "stroke",
        brush: this.tool,
        plane: this.plane,
        zIndex,
        style: this.getToolStyle(this.tool),
        geometry: {
          kind: "stroke",
          points: [strokePoint(input, point)]
        }
      };
      this.gesture = {
        kind: "stroke",
        pointerId: input.pointerId,
        tool: this.tool,
        start: point,
        current: point,
        element,
        points: [...element.geometry.points],
        predictedPoints: [],
        lastSampleTime: input.sampleTime ?? null
      };
      this.emitGesturePreview();
      return true;
    }

    const snapped = this.snapPoint(rawPoint, this.tool);
    point = snapped.point;
    this.snapGuides = snapped.guides;

    if (this.tool === "polyline") {
      const element: PolylineShapeElement = {
        id: this.createId("polyline"),
        type: "shape",
        shape: "polyline",
        plane: this.plane,
        zIndex,
        style: this.getToolStyle("polyline"),
        geometry: {
          kind: "polyline",
          points: [point],
          closed: false
        }
      };
      this.gesture = {
        kind: "polyline",
        pointerId: input.pointerId,
        tool: "polyline",
        start: point,
        current: point,
        element,
        points: [point]
      };
      this.emitGesturePreview();
      return true;
    }

    if (SHAPE_TOOLS.has(this.tool)) {
      const shape = this.tool as BoundsShapeKind;
      const element = createBoundsShapeElement(
        {
          id: this.createId(this.tool),
          plane: this.plane,
          zIndex,
          style: this.getToolStyle(this.tool)
        },
        shape,
        { x: point.x, y: point.y, width: 1, height: 1 }
      );
      this.gesture = {
        kind: "shape",
        pointerId: input.pointerId,
        tool: this.tool,
        start: point,
        current: point,
        element
      };
      this.emitGesturePreview();
      return true;
    }

    if (
      this.tool === "line" ||
      this.tool === "arrow" ||
      this.tool === "connector"
    ) {
      const style = this.getToolStyle(this.tool);
      const element: ConnectorElement = {
        id: this.createId(this.tool),
        type: "connector",
        routing: this.tool === "connector" ? "orthogonal" : "straight",
        plane: this.plane,
        zIndex,
        style: {
          ...style,
          fill: null,
          markerEnd: this.tool === "line" ? "none" : "arrow"
        },
        geometry: {
          kind: "connector",
          start:
            this.tool === "connector"
              ? this.endpointAt(document, point)
              : { point },
          end: { point },
          waypoints: []
        }
      };
      this.gesture = {
        kind: "connector",
        pointerId: input.pointerId,
        start: point,
        current: point,
        element,
        tool: this.tool,
        bindsEndpoints: this.tool === "connector",
        pointerStart: rawPoint,
        pointerCurrent: rawPoint,
        end: { point }
      };
      this.emitGesturePreview();
      return true;
    }

    if (this.tool === "dimension") {
      const style = this.getToolStyle("dimension");
      const element: DimensionElement = {
        id: this.createId("dimension"),
        type: "dimension",
        plane: this.plane,
        zIndex,
        style: { ...style, fill: null },
        geometry: {
          kind: "dimension",
          start: endpointAt(point, this.bindingAt(document, point)),
          end: { point },
          offset: 0
        },
        unit: "",
        scale: 1,
        precision: 1
      };
      this.gesture = {
        kind: "dimension",
        pointerId: input.pointerId,
        tool: "dimension",
        start: point,
        current: point,
        element
      };
    } else {
      const radius = 1;
      const element: AngleElement = {
        id: this.createId("angle"),
        type: "angle",
        plane: this.plane,
        zIndex,
        style: { ...this.getToolStyle("angle"), fill: null },
        geometry: {
          kind: "angle",
          vertex: { point },
          start: { point: { x: point.x + radius, y: point.y } },
          end: { point },
          radius
        },
        unit: "degrees",
        precision: 1
      };
      this.gesture = {
        kind: "angle",
        pointerId: input.pointerId,
        tool: "angle",
        start: point,
        current: point,
        element
      };
    }
    this.emitGesturePreview();
    return true;
  }

  pointerMove(input: ToolPointerInput): boolean {
    return this.pointerMoveResolved(input, true);
  }

  private pointerMoveResolved(
    input: ToolPointerInput,
    emitPreview: boolean
  ): boolean {
    const gesture = this.gesture;
    if (gesture === null) {
      this.updateResizeBoundaryHover(input);
      return false;
    }
    if (gesture.pointerId !== input.pointerId) {
      return false;
    }
    const rawPoint = this.options.clientToWorld(input.client);

    if (gesture.kind === "stroke") {
      if (
        input.sampleTime !== undefined &&
        gesture.lastSampleTime !== null &&
        input.sampleTime <= gesture.lastSampleTime
      ) {
        return true;
      }
      gesture.current = rawPoint;
      this.snapGuides = [];
      gesture.predictedPoints = [];
      const next = strokePoint(input, rawPoint);
      const last = gesture.points.at(-1);
      if (last === undefined || distance(last, next) >= 0.25) {
        gesture.points.push(next);
      }
      if (input.sampleTime !== undefined) {
        gesture.lastSampleTime = input.sampleTime;
      }
    } else if (gesture.kind === "eraser") {
      gesture.current = rawPoint;
      this.snapGuides = [];
      const hit = this.selectableDrawingAt(
        this.options.getDocument(),
        rawPoint
      );
      if (hit !== null) {
        gesture.ids.add(hit.id);
      }
    } else if (gesture.kind === "marquee") {
      gesture.current = rawPoint;
      this.snapGuides = [];
      if (gesture.delegatedToNative) {
        return true;
      }
      const bounds = rectFromDrag(gesture.start, rawPoint);
      this.options.onPreview({ marquee: bounds });
      return true;
    } else if (gesture.kind === "label") {
      gesture.current = rawPoint;
      this.snapGuides = [];
    } else {
      const snapped = this.snapPointForGesture(gesture, rawPoint);
      gesture.current = snapped.point;
      this.snapGuides = snapped.guides;
      if (gesture.kind === "connector") {
        gesture.pointerCurrent = rawPoint;
        gesture.end = gesture.bindsEndpoints
          ? this.endpointAt(this.options.getDocument(), gesture.current)
          : { point: gesture.current };
      }
    }

    this.updateActiveResizeBoundary(gesture);
    if (emitPreview) {
      this.emitGesturePreview();
    }
    return true;
  }

  pointerUp(input: ToolPointerInput): boolean {
    const gesture = this.gesture;
    if (gesture === null || gesture.pointerId !== input.pointerId) {
      return false;
    }
    const transformClick =
      (gesture.kind === "move" ||
        gesture.kind === "label" ||
        gesture.kind === "resize" ||
        gesture.kind === "vertex") &&
      distance(
        gesture.start,
        this.options.clientToWorld(input.client)
      ) < MINIMUM_GESTURE_DISTANCE;
    if (transformClick) {
      gesture.current = gesture.start;
      this.snapGuides = [];
    } else {
      this.pointerMove(input);
    }
    if (gesture.kind === "polyline") {
      const last = gesture.points.at(-1);
      if (
        last === undefined ||
        distance(last, gesture.current) >= MINIMUM_GESTURE_DISTANCE
      ) {
        gesture.points.push(gesture.current);
      }
      if ((input.clickCount ?? 0) >= 2) {
        this.finishPolyline();
      } else {
        this.emitGesturePreview();
      }
      return true;
    }
    const operations = this.operationsForGesture(gesture);
    this.gesture = null;
    this.snapGuides = [];
    this.setActiveResizeCursor(null);
    this.options.onPreview(null);
    if (gesture.kind === "marquee") {
      this.activeGroupId = null;
      this.groupFocusId = null;
      const ids = elementsInRect(
        this.options.getDocument(),
        rectFromDrag(gesture.start, gesture.current)
      );
      if (
        gesture.delegatedToNative &&
        this.options.hasNativeSelection?.() === true
      ) {
        this.selectedIds.clear();
        this.emitSelection("native-sync");
      } else if (gesture.delegatedToNative && gesture.additive) {
        const next = new Set(gesture.initialSelection);
        for (const id of ids) {
          if (next.has(id)) {
            next.delete(id);
          } else {
            next.add(id);
          }
        }
        this.selectedIds = next;
      } else {
        this.selectedIds =
          gesture.additive
            ? new Set([...this.selectedIds, ...ids])
            : new Set(ids);
      }
      if (
        !gesture.delegatedToNative ||
        this.options.hasNativeSelection?.() !== true
      ) {
        this.emitSelection();
      }
    } else if (operations.length > 0) {
      const committed = this.options.onCommit(operations);
      if (gesture.kind === "stroke") {
        this.options.onLiveStroke?.(
          committed
            ? {
                phase: "finish",
                element: this.liveStrokeElement(gesture)
              }
            : { phase: "cancel", id: gesture.element.id }
        );
      }
      if (!committed) {
        return true;
      }
      const created = createdElementIds(operations);
      if (created.length > 0 && gesture.kind !== "stroke") {
        this.activeGroupId = null;
        this.groupFocusId = created[0] ?? null;
        this.selectedIds = new Set(created);
        this.emitSelection();
      }
    }
    return true;
  }

  cancel(): void {
    const gesture = this.gesture;
    if (gesture === null) {
      this.setActiveResizeCursor(null);
      return;
    }
    if (this.expectedCaptureRelease === gesture.pointerId) {
      this.expectedCaptureRelease = null;
    }
    if (gesture.kind === "marquee" && gesture.delegatedToNative) {
      const nativeOwnsSelection =
        this.options.hasNativeSelection?.() === true;
      this.selectedIds = nativeOwnsSelection
        ? new Set()
        : new Set(gesture.initialSelection);
      this.emitSelection(nativeOwnsSelection ? "native-sync" : "exclusive");
    }
    if (gesture.kind === "stroke") {
      this.options.onLiveStroke?.({
        phase: "cancel",
        id: gesture.element.id
      });
    }
    this.gesture = null;
    this.snapGuides = [];
    if (
      gesture.kind === "resize" &&
      this.resizeBoundaryHover?.kind === "selection"
    ) {
      this.setResizeBoundaryHover({
        ...this.resizeBoundaryHover,
        bounds: gesture.originalBounds
      });
    }
    this.setResizeBoundaryHover(null);
    this.setActiveResizeCursor(null);
    this.options.onPreview(null);
    this.releasePointerCapture(gesture.pointerId);
  }

  dispose(): void {
    this.cancel();
    this.setResizeBoundaryHover(null);
    const { surface } = this.options;
    surface.removeEventListener("pointerdown", this.onPointerDown, true);
    surface.removeEventListener("pointermove", this.onPointerMove, true);
    surface.removeEventListener("pointerup", this.onPointerUp, true);
    surface.removeEventListener("pointercancel", this.onPointerCancel, true);
    surface.removeEventListener("pointerleave", this.onPointerLeave, true);
    surface.removeEventListener(
      "lostpointercapture",
      this.onLostPointerCapture,
      true
    );
    surface.removeEventListener("dblclick", this.onDoubleClick, true);
    surface.removeEventListener("contextmenu", this.onContextMenu, true);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    const input = pointerInputFromEvent(event);
    if (!this.acceptsDrawingPointer(input)) {
      return;
    }
    const nativeConnectionHandle =
      this.tool === "arrow"
        ? this.options.getNativeConnectionHandle?.(event.target) ?? null
        : null;
    if (
      nativeConnectionHandle !== null &&
      this.beginNativeConnection(input, nativeConnectionHandle)
    ) {
      this.claimPointerDown(event);
      return;
    }
    // Semantic edges, connection ports, cards, and their resizers remain
    // Canvas-owned. Drawing resize begins only on a plugin contour.
    if (
      this.options.isNativeCanvasTarget?.(event.target) === true &&
      this.options.getNativeNodeTarget?.(event.target) == null &&
      this.shouldDelegatePointerDown(event)
    ) {
      return;
    }
    const directResize = this.directResizeTargetFromEvent(event.target);
    if (directResize !== null) {
      this.setResizeBoundaryHover(resizeBoundaryHoverForTarget(directResize));
      if (this.pointerDownResolved(input, directResize)) {
        this.duplicateContextMenu = null;
        this.claimPointerDown(event);
        return;
      }
    }
    if (this.beginDelegatedNativeMarquee(event, input)) {
      return;
    }
    if (this.shouldDelegatePointerDown(event)) {
      return;
    }
    if (this.expectedCaptureRelease === event.pointerId) {
      // A browser must dispatch the expected lostpointercapture before the
      // pointer can begin another sequence. Clear stale synthetic-test or host
      // state here so a later, genuine loss during this gesture still cancels.
      this.expectedCaptureRelease = null;
    }
    const consumed = this.pointerDownResolved(input, null);
    if (consumed) {
      this.duplicateContextMenu =
        event.ctrlKey &&
        this.gesture?.kind === "move" &&
        this.gesture.duplicateIds !== null
          ? {
              client: { x: event.clientX, y: event.clientY },
              expiresAt: Date.now() + 1_000
            }
          : null;
      this.claimPointerDown(event);
    }
  };

  private beginDelegatedNativeMarquee(
    event: PointerEvent,
    input: ToolPointerInput
  ): boolean {
    if (
      this.tool !== "select" ||
      input.primaryButton === false ||
      this.gesture !== null ||
      this.options.captureEmptySelection !== true ||
      this.options.canEdit?.() === false ||
      isPluginUiTarget(event.target) ||
      isSelectionAdornerTarget(event.target) ||
      isDrawingUiTarget(event.target) ||
      this.options.isCanvasChromeTarget?.(event.target) === true ||
      this.options.isNativeCanvasTarget?.(event.target) === true
    ) {
      return false;
    }
    const point = this.options.clientToWorld(input.client);
    const document = this.options.getDocument();
    if (
      this.selectableDrawingAt(document, point) !== null ||
      this.options.hitNativeTarget?.(point) != null
    ) {
      return false;
    }
    const initialSelection = new Set(this.selectedIds);
    if (input.shiftKey !== true && this.selectedIds.size > 0) {
      this.selectedIds.clear();
      this.emitSelection();
    }
    this.gesture = {
      kind: "marquee",
      pointerId: input.pointerId,
      tool: "select",
      start: point,
      current: point,
      delegatedToNative: true,
      additive: input.shiftKey === true,
      initialSelection
    };
    return true;
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.gesture === null) {
      const directResize = this.directResizeTargetFromEvent(event.target);
      this.setResizeBoundaryHover(
        directResize === null
          ? null
          : resizeBoundaryHoverForTarget(directResize)
      );
      return;
    }
    const delegatedMarquee = this.isDelegatingNativeMarquee;
    let consumed = false;
    const strokeGesture = this.gesture.kind === "stroke";
    const samples = strokeGesture
      ? coalescedPointerEvents(event)
      : [event];
    for (const sample of samples) {
      consumed = this.pointerMoveResolved(
        pointerInputFromEvent(sample),
        !strokeGesture
      ) || consumed;
    }
    if (strokeGesture && this.gesture.kind === "stroke") {
      // One browser event may carry many Pencil samples. They become one
      // visual update and one WebRTC delta instead of a queue of obsolete tips.
      this.setPredictedStrokePoints(predictedPointerEvents(event));
    }
    if (consumed) {
      if (!delegatedMarquee) {
        claimEvent(event);
      }
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const delegatedMarquee = this.isDelegatingNativeMarquee;
    if (this.pointerUp(pointerInputFromEvent(event))) {
      if (!delegatedMarquee) {
        claimEvent(event);
      }
      if (this.options.surface.hasPointerCapture(event.pointerId)) {
        if (
          this.gesture?.kind === "polyline" &&
          this.gesture.pointerId === event.pointerId
        ) {
          // A polyline intentionally survives pointerup between vertices.
          // Releasing capture produces lostpointercapture; distinguish that
          // expected lifecycle event from a real loss during an active drag.
          this.expectedCaptureRelease = event.pointerId;
        }
        this.options.surface.releasePointerCapture(event.pointerId);
      }
    }
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (this.gesture?.pointerId === event.pointerId) {
      if (!this.isDelegatingNativeMarquee) {
        claimEvent(event);
      }
      this.cancel();
    }
  };

  private readonly onPointerLeave = (event: PointerEvent): void => {
    // pointerleave itself does not bubble, but a capture-phase listener still
    // observes pointerleave targeted at descendants while the pointer remains
    // inside the wrapper. Only the event targeted at the wrapper proves that
    // the active pointer actually left the drawing interaction surface.
    if (event.target === this.options.surface) {
      this.setResizeBoundaryHover(null);
    }
    if (
      event.target === this.options.surface &&
      this.gesture?.pointerId === event.pointerId &&
      !this.options.surface.hasPointerCapture(event.pointerId)
    ) {
      if (!this.isDelegatingNativeMarquee) {
        claimEvent(event);
      }
      this.cancel();
    }
  };

  private readonly onLostPointerCapture = (event: PointerEvent): void => {
    if (this.expectedCaptureRelease === event.pointerId) {
      this.expectedCaptureRelease = null;
      return;
    }
    if (this.gesture?.pointerId === event.pointerId) {
      // Chromium can transiently reset capture while a synthetic mouse drag is
      // still physically down. Keep the gesture only while events remain
      // inside the wrapper; pointerleave cancels it. Never steal capture back
      // from another owner.
      if (event.buttons > 0) {
        return;
      }
      this.cancel();
    }
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    if (
      this.gesture?.kind === "polyline" &&
      !this.isUiTarget(event.target) &&
      this.finishPolyline()
    ) {
      claimEvent(event);
      return;
    }
    if (this.isUiTarget(event.target)) {
      return;
    }
    const hit = this.selectableDrawingAt(
      this.options.getDocument(),
      this.options.clientToWorld({
        x: event.clientX,
        y: event.clientY
      })
    );
    if (hit === null) {
      return;
    }
    if (this.tool !== "select") {
      this.setTool("select");
    }
    const entersGroup =
      hit.element.groupId !== undefined &&
      this.activeGroupId !== hit.element.groupId;
    if (entersGroup) {
      this.activeGroupId = hit.element.groupId;
    }
    this.groupFocusId = hit.id;
    if (this.selectedIds.size !== 1 || !this.selectedIds.has(hit.id)) {
      this.selectedIds = new Set([hit.id]);
      this.emitSelection();
    }
    if (entersGroup) {
      claimEvent(event);
      return;
    }
    if (this.options.canEdit?.() !== false) {
      this.options.onEditLabel?.(hit.id);
    }
    claimEvent(event);
  };

  private readonly onContextMenu = (event: MouseEvent): void => {
    const pending = this.duplicateContextMenu;
    this.duplicateContextMenu = null;
    if (
      pending === null ||
      Date.now() > pending.expiresAt ||
      Math.hypot(
        event.clientX - pending.client.x,
        event.clientY - pending.client.y
      ) > 8
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  private releasePointerCapture(pointerId: number): void {
    if (this.options.surface.hasPointerCapture(pointerId)) {
      this.options.surface.releasePointerCapture(pointerId);
    }
  }

  private beginNativeConnection(
    input: ToolPointerInput,
    handle: NativeCanvasConnectionHandle
  ): boolean {
    if (
      input.primaryButton === false ||
      this.tool !== "arrow" ||
      this.gesture !== null ||
      this.options.canEdit?.() === false
    ) {
      return false;
    }
    if (this.expectedCaptureRelease === input.pointerId) {
      this.expectedCaptureRelease = null;
    }

    const point = getRectAnchorPoint(handle.bounds, handle.anchor);
    const pointerPoint = this.options.clientToWorld(input.client);
    const document = this.options.getDocument();
    const element: ConnectorElement = {
      id: this.createId("arrow"),
      type: "connector",
      routing: "straight",
      plane: this.plane,
      zIndex: nextZIndex(document, this.plane),
      style: {
        ...this.getToolStyle("arrow"),
        fill: null,
        markerEnd: "arrow"
      },
      geometry: {
        kind: "connector",
        start: endpointAt(point, {
          target: { kind: "native", id: handle.id },
          anchor: handle.anchor
        }),
        end: { point },
        waypoints: []
      }
    };
    this.gesture = {
      kind: "connector",
      pointerId: input.pointerId,
      tool: "arrow",
      bindsEndpoints: true,
      start: point,
      current: point,
      element,
      pointerStart: pointerPoint,
      pointerCurrent: pointerPoint,
      end: { point }
    };
    this.snapGuides = [];
    this.emitGesturePreview();
    return true;
  }

  private claimPointerDown(event: PointerEvent): void {
    claimEvent(event);
    if (this.gesture !== null) {
      this.options.surface.setPointerCapture(event.pointerId);
    }
    this.options.surface.focus({ preventScroll: true });
  }

  private isUiTarget(target: EventTarget | null): boolean {
    return (
      isDrawingUiTarget(target) ||
      this.options.isCanvasChromeTarget?.(target) === true
    );
  }

  private shouldDelegatePointerDown(event: PointerEvent): boolean {
    if (
      isPluginUiTarget(event.target) ||
      this.options.isCanvasChromeTarget?.(event.target) === true
    ) {
      return true;
    }
    const nativeCanvasTarget =
      this.options.isNativeCanvasTarget?.(event.target) === true;
    const interactiveTarget = isDrawingUiTarget(event.target);
    if (this.tool !== "select") {
      if (
        STROKE_TOOLS.has(this.tool) &&
        isSelectionAdornerTarget(event.target)
      ) {
        return false;
      }
      return interactiveTarget;
    }
    const nativeNode = this.options.getNativeNodeTarget?.(event.target) ?? null;
    if (
      nativeNode !== null &&
      !interactiveTarget &&
      this.selectableDrawingInContainer(
        this.options.getDocument(),
        this.options.clientToWorld({
          x: event.clientX,
          y: event.clientY
        }),
        nativeNode.id
      ) !== null
    ) {
      return false;
    }
    if (nativeCanvasTarget && this.selectedIds.size > 0) {
      this.selectedIds.clear();
      this.emitSelection("native-sync");
    }
    return nativeCanvasTarget || interactiveTarget;
  }

  private acceptsDrawingPointer(input: ToolPointerInput): boolean {
    return (
      this.options.drawingPointerMode !== "pen-or-mouse" ||
      input.pointerType !== "touch"
    );
  }

  private setPredictedStrokePoints(events: readonly PointerEvent[]): void {
    const gesture = this.gesture;
    if (gesture?.kind !== "stroke") {
      return;
    }
    const points: StrokePoint[] = [];
    let previous = gesture.points.at(-1);
    for (const event of events) {
      if (event.pointerId !== gesture.pointerId) {
        continue;
      }
      const point = strokePoint(
        pointerInputFromEvent(event),
        this.options.clientToWorld({ x: event.clientX, y: event.clientY })
      );
      if (previous === undefined || distance(previous, point) >= 0.25) {
        points.push(point);
        previous = point;
      }
    }
    gesture.predictedPoints = points;
    this.emitGesturePreview();
  }

  /**
   * A native card remains the interaction owner throughout its bounds. Drawing
   * geometry crossing that card can still be selected from its visible,
   * non-native span without replacing the card's own pointer lifecycle.
   */
  private selectableDrawingAt(
    document: DrawingDocument,
    point: Point
  ): ElementHit | null {
    const native = this.options.hitNativeTarget?.(point) ?? null;
    return native === null
      ? hitTestDrawing(
          {
            ...document,
            elements: document.elements.filter(
              (element) =>
                !isKnownDrawingElement(element) ||
                element.container === undefined
            )
          },
          point,
          this.elementHitTolerance()
        )
      : this.selectableDrawingInContainer(document, point, native.id);
  }

  private selectableDrawingInContainer(
    document: DrawingDocument,
    point: Point,
    containerId: string
  ): ElementHit | null {
    return hitTestDrawing(
      {
        ...document,
        elements: document.elements.filter(
          (element) =>
            isKnownDrawingElement(element) &&
            element.container?.id === containerId
        )
      },
      point,
      this.elementHitTolerance()
    );
  }

  private finishPolyline(): boolean {
    const gesture = this.gesture;
    if (gesture?.kind !== "polyline" || gesture.points.length < 2) {
      return false;
    }
    const element: PolylineShapeElement = {
      ...gesture.element,
      geometry: {
        kind: "polyline",
        points: [...gesture.points],
        closed: false
      }
    };
    const committed = this.options.onCommit(
      this.placeCreatedElement(
        { type: "create_shape", element },
        element,
        gesture.current
      )
    );
    if (committed) {
      this.selectedIds = new Set([element.id]);
      this.emitSelection();
    }
    this.gesture = null;
    this.snapGuides = [];
    this.options.onPreview(null);
    return true;
  }

  private operationsForGesture(
    gesture: Gesture
  ): readonly DrawingOperation[] {
    if (gesture.kind === "stroke") {
      if (gesture.points.length === 0) {
        return [];
      }
      const element: StrokeElement = {
        ...gesture.element,
        geometry: { kind: "stroke", points: [...gesture.points] }
      };
      return this.placeCreatedElement(
        { type: "create_stroke", element },
        element,
        gesture.current
      );
    }

    if (
      gesture.kind === "shape" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const element = withShapeBounds(
        gesture.element,
        rectFromDrag(gesture.start, gesture.current)
      );
      return this.placeCreatedElement(
        {
          type: "create_shape",
          element
        },
        element,
        gesture.current
      );
    }

    if (
      gesture.kind === "connector" &&
      distance(gesture.pointerStart, gesture.pointerCurrent) >=
        MINIMUM_GESTURE_DISTANCE
    ) {
      const element: ConnectorElement = {
        ...gesture.element,
        geometry: {
          ...gesture.element.geometry,
          end: gesture.end
        }
      };
      return this.placeCreatedElement(
        {
          type: "create_connector",
          element
        },
        element,
        gesture.current
      );
    }

    if (
      gesture.kind === "dimension" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const document = this.options.getDocument();
      const element: DimensionElement = {
        ...gesture.element,
        geometry: {
          ...gesture.element.geometry,
          end: endpointAt(
            gesture.current,
            this.bindingAt(document, gesture.current)
          )
        }
      };
      return this.placeCreatedElement(
        {
          type: "create_dimension",
          element
        },
        element,
        gesture.current
      );
    }

    if (
      gesture.kind === "angle" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const element = angleElementAtCurrent(gesture);
      return this.placeCreatedElement(
        {
          type: "create_angle",
          element
        },
        element,
        gesture.current
      );
    }

    if (gesture.kind === "eraser" && gesture.ids.size > 0) {
      return [{ type: "delete_elements", ids: [...gesture.ids].sort() }];
    }

    if (
      gesture.kind === "label" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const position = labelPositionForGesture(gesture);
      return [
        {
          type: "set_label_position",
          id: gesture.element.id,
          position: isCenteredLabelPosition(position) ? null : position
        }
      ];
    }

    if (
      gesture.kind === "move" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const delta = {
        x: gesture.current.x - gesture.start.x,
        y: gesture.current.y - gesture.start.y
      };
      if (gesture.duplicateIds !== null) {
        const duplicates = duplicateDrawingElements(
          gesture.elements,
          gesture.duplicateIds,
          delta
        );
        const target = this.containerTarget(duplicates, gesture.current);
        return duplicates.flatMap((element) =>
          createPlacedElementOperations(
            withPreviewContainer(element, target?.id ?? null)
          )
        );
      }
      const target = this.containerTarget(gesture.elements, gesture.current);
      return gesture.elements.flatMap((element) => {
        const operations: DrawingOperation[] = [
          {
            type: "set_geometry",
            id: element.id,
            geometry: translateGeometry(element.geometry, delta)
          }
        ];
        if (element.container?.id !== target?.id) {
          operations.push({
            type: "set_container",
            id: element.id,
            container:
              target === null
                ? null
                : { kind: "native", id: target.id }
          });
        }
        return operations;
      });
    }

    if (
      gesture.kind === "vertex" &&
      distance(gesture.start, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      const geometry = this.vertexGeometry(gesture);
      return geometry === null
        ? []
        : [
            {
              type: "set_geometry",
              id: gesture.element.id,
              geometry
            }
          ];
    }

    if (
      gesture.kind === "resize" &&
      distance(gesture.start, gesture.current) >=
        MINIMUM_GESTURE_DISTANCE
    ) {
      const resized = resizeRotatedBoundsFromHandle(
        gesture.originalBounds,
        gesture.rotation,
        gesture.handle,
        gesture.current
      );
      if (
        resized.x === gesture.originalBounds.x &&
        resized.y === gesture.originalBounds.y &&
        resized.width === gesture.originalBounds.width &&
        resized.height === gesture.originalBounds.height
      ) {
        return [];
      }
      return gesture.elements.map((element) => ({
        type: "set_geometry" as const,
        id: element.id,
        geometry: scaleGeometry(
          element.geometry,
          gesture.originalBounds,
          resized
        )
      }));
    }

    return [];
  }

  private emitGesturePreview(): void {
    const gesture = this.gesture;
    if (gesture === null) {
      this.options.onPreview(null);
      return;
    }
    let elements = previewElements(gesture);
    const placementPoint = placementPointForGesture(gesture);
    const target =
      placementPoint === null
        ? null
        : this.containerTarget(elements, placementPoint);
    if (placementPoint !== null) {
      elements = elements.map((element) =>
        withPreviewContainer(element, target?.id ?? null)
      );
    }
    if (
      elements.length === 0 &&
      this.snapGuides.length === 0
    ) {
      this.options.onPreview(null);
      return;
    }
    const preview: DrawingPreview = {
      ...(elements.length === 0 ? {} : { elements }),
      ...(this.snapGuides.length === 0
        ? {}
        : { guides: this.snapGuides }),
      ...(target === null
        ? {}
        : { containerHighlight: target.bounds }),
      ...(gesture.kind === "move" && gesture.duplicateIds !== null
        ? { selectionIds: [...gesture.duplicateIds.values()] }
        : {})
    };
    this.options.onPreview(preview);
    if (gesture.kind === "stroke") {
      this.options.onLiveStroke?.({
        phase: "active",
        element: this.liveStrokeElement(gesture)
      });
    }
  }

  private liveStrokeElement(gesture: StrokeGesture): StrokeElement {
    const element: StrokeElement = {
      ...gesture.element,
      geometry: { kind: "stroke", points: [...gesture.points] }
    };
    const target = this.containerTarget([element], gesture.current);
    const placed = withPreviewContainer(element, target?.id ?? null);
    if (placed.type !== "stroke") {
      throw new TypeError("Live stroke placement changed its element kind.");
    }
    return placed;
  }

  private placeCreatedElement(
    operation: DrawingOperation,
    element: KnownDrawingElement,
    point: Point
  ): readonly DrawingOperation[] {
    const target = this.containerTarget([element], point);
    return target === null
      ? [operation]
      : [
          operation,
          {
            type: "set_container",
            id: element.id,
            container: { kind: "native", id: target.id }
          }
        ];
  }

  private containerTarget(
    elements: readonly KnownDrawingElement[],
    point: Point
  ): NativeDrawingTarget | null {
    if (
      elements.length === 0 ||
      elements.some((element) => elementHasBindings(element))
    ) {
      return null;
    }
    return this.options.hitNativeTarget?.(point) ?? null;
  }

  private emitSelection(mode: SelectionChangeMode = "exclusive"): void {
    this.options.onSelectionChange?.([...this.selectedIds], mode);
  }

  /**
   * Dragging a connector or dimension endpoint re-answers the binding question
   * at the drop point: onto an element binds, into empty space detaches.
   */
  private vertexGeometry(gesture: VertexGesture): ElementGeometry | null {
    let moved: ElementGeometry | null;
    if (!gesture.rebinds) {
      moved = moveVertex(
        gesture.element,
        gesture.handleId,
        gesture.current
      );
    } else {
      const document = this.options.getDocument();
      const binding =
        this.bindingAt(
          {
            ...document,
            elements: document.elements.filter(
              (element) => element.id !== gesture.element.id
            )
          },
          gesture.current
        ) ?? null;
      moved = moveVertex(
        gesture.element,
        gesture.handleId,
        gesture.current,
        binding
      );
    }
    return moved === null
      ? null
      : retainUntouchedVertexGeometry(
          gesture.persistedElement,
          gesture.handleId,
          moved
        );
  }

  private persistedVertexElement(
    displayElement: VertexEditableDrawingElement
  ): VertexEditableDrawingElement {
    const candidate = this.options
      .getPersistedDocument?.()
      .elements.find((element) => element.id === displayElement.id);
    return candidate !== undefined &&
      isKnownDrawingElement(candidate) &&
      isVertexEditableElement(candidate) &&
      candidate.type === displayElement.type
      ? candidate
      : displayElement;
  }

  private updateResizeBoundaryHover(input: ToolPointerInput): void {
    this.setResizeBoundaryHover(this.resizeBoundaryHoverAt(input));
  }

  private updateActiveResizeBoundary(gesture: Gesture): void {
    if (
      gesture.kind !== "resize" ||
      this.resizeBoundaryHover?.kind !== "selection"
    ) {
      return;
    }
    this.setResizeBoundaryHover({
      ...this.resizeBoundaryHover,
      bounds: resizeRotatedBoundsFromHandle(
        gesture.originalBounds,
        gesture.rotation,
        gesture.handle,
        gesture.current
      )
    });
  }

  private resizeBoundaryHoverAt(
    input: ToolPointerInput
  ): ResizeBoundaryHover | null {
    if (
      this.tool !== "select" ||
      this.options.canEdit?.() === false
    ) {
      return null;
    }
    const document = this.options.getDocument();
    const point = this.options.clientToWorld(input.client);
    const adorner = adornerFor(document, this.selectedIds);
    const vertex =
      adorner === null
        ? null
        : hitVertexHandle(adorner, point, this.handleTolerance());
    const target =
      vertex === null ? this.directResizeTargetAt(document, point) : null;
    if (target === null) {
      return null;
    }
    return resizeBoundaryHoverForTarget(target);
  }

  /**
   * Real DOM input resolves from the persistent contour itself. Geometry
   * remains a programmatic contract for direct ToolSession calls, but the live
   * browser never waits for a pointermove classification before it knows the
   * cursor and handle.
   */
  private directResizeTargetFromEvent(
    eventTarget: EventTarget | null
  ): DirectResizeTarget | null {
    if (this.options.canEdit?.() === false) {
      return null;
    }
    const hit = resizeInteractionHitFromTarget(
      this.options.surface,
      eventTarget
    );
    if (hit === null) {
      return null;
    }
    const document = this.options.getDocument();
    const preparation = this.selectedResizePreparation(document);
    if (preparation !== null) {
      if (preparation.kind === "selection") {
        if (hit.kind !== "selection") {
          return null;
        }
        const handle = selectionHandles(preparation.bounds).find(
          (candidate) => candidate.id === hit.handle
        );
        return handle === undefined
          ? null
          : { ...preparation, handle };
      }
      if (
        hit.kind === "drawing" &&
        hit.id === preparation.element.id
      ) {
        return directDrawingResizeTarget(preparation.element, hit.handle);
      }
      // A different persistent contour is still a real direct-manipulation
      // target. Let the same press replace the single selection and resize
      // what the cursor actually advertises; only a prepared group perimeter
      // locks resizing to the current selection.
    }
    if (this.tool !== "select" && preparation === null) {
      return null;
    }
    if (hit.kind === "drawing" && hit.id !== undefined) {
      const element = document.elements.find(
        (candidate): candidate is BoundsResizeElement =>
          candidate.id === hit.id &&
          isKnownDrawingElement(candidate) &&
          (candidate.type === "svg" ||
            (candidate.type === "shape" &&
              candidate.shape !== "polyline"))
      );
      return element === undefined
        ? null
        : directDrawingResizeTarget(element, hit.handle);
    }
    return null;
  }

  private directResizeTargetAt(
    document: DrawingDocument,
    point: Point
  ): DirectResizeTarget | null {
    const tolerance = this.screenDistance(
      ADORNER_SCREEN_METRICS.resizeBoundaryTolerance
    );
    const selectedPreparation = this.selectedResizePreparation(document);
    const selected = this.selectedResizeTargetAt(
      selectedPreparation,
      point,
      tolerance
    );
    if (selected !== null) {
      return selected;
    }
    if (selectedPreparation !== null) {
      return null;
    }
    const native = this.options.hitNativeTarget?.(point, tolerance) ?? null;
    const resizeDocument: DrawingDocument = {
      ...document,
      elements: document.elements.filter((element) =>
        native === null
          ? !isKnownDrawingElement(element) ||
            element.container === undefined
          : isKnownDrawingElement(element) &&
            element.container?.id === native.id
      )
    };
    const drawing = hitTestDrawingResizeBoundary(
      resizeDocument,
      point,
      tolerance
    );
    if (drawing !== null) {
      const handle = selectionHandles(
        drawing.element.geometry.bounds,
        drawing.element.geometry.rotation
      ).find((candidate) => candidate.id === drawing.handle);
      return handle === undefined
        ? null
        : { kind: "drawing", element: drawing.element, handle };
    }
    return null;
  }

  private selectedResizeTargetAt(
    preparation: DirectResizePreparation | null,
    point: Point,
    tolerance: number
  ): DirectResizeTarget | null {
    if (preparation === null) {
      return null;
    }
    if (preparation.kind === "drawing") {
      const handleId = hitDrawingResizeBoundary(
        preparation.element,
        point,
        tolerance
      );
      const handle = selectionHandles(
        preparation.element.geometry.bounds,
        preparation.element.geometry.rotation
      ).find((candidate) => candidate.id === handleId);
      return handle === undefined
        ? null
        : { kind: "drawing", element: preparation.element, handle };
    }
    const handleId = hitRectResizeBoundary(
      preparation.bounds,
      point,
      tolerance
    );
    const handle = selectionHandles(preparation.bounds).find(
      (candidate) => candidate.id === handleId
    );
    return handle === undefined
      ? null
      : { ...preparation, handle };
  }

  private selectedResizePreparation(
    document: DrawingDocument
  ): DirectResizePreparation | null {
    const elements = selectedKnownElements(document, this.selectedIds);
    if (elements.length === 0) {
      return null;
    }
    if (
      elements.length > 1 &&
      elements.some(
        (element) =>
          (element.type === "svg" ||
            (element.type === "shape" && element.shape !== "polyline")) &&
          element.geometry.rotation % 360 !== 0
      )
    ) {
      return null;
    }
    if (elements.length === 1) {
      const element = elements[0];
      if (
        element?.type === "svg" ||
        (element?.type === "shape" && element.shape !== "polyline")
      ) {
        return { kind: "drawing", element };
      }
      if (element?.type !== "stroke") {
        return null;
      }
    }
    const bounds = selectionBounds(
      document,
      new Set(elements.map((element) => element.id))
    );
    if (bounds === null) {
      return null;
    }
    return {
      kind: "selection",
      elements,
      bounds
    };
  }

  private selectDirectResizeTarget(target: DirectResizeTarget): boolean {
    if (target.kind === "selection") {
      return true;
    }
    if (
      this.selectedIds.size !== 1 ||
      !this.selectedIds.has(target.element.id)
    ) {
      this.selectedIds = new Set([target.element.id]);
      this.emitSelection();
    }
    return true;
  }

  private setResizeBoundaryHover(
    hover: ResizeBoundaryHover | null
  ): void {
    if (sameResizeBoundaryHover(this.resizeBoundaryHover, hover)) {
      return;
    }
    this.resizeBoundaryHover = hover;
    this.options.onResizeBoundaryHover?.(hover);
  }

  private setActiveResizeCursor(
    cursor: SelectionHandle["cursor"] | null
  ): void {
    if (this.activeResizeCursor === cursor) {
      return;
    }
    this.activeResizeCursor = cursor;
    this.options.onActiveResizeCursor?.(cursor);
  }

  private handleTolerance(): number {
    return this.screenDistance(ADORNER_SCREEN_METRICS.hitTolerance);
  }

  private elementHitTolerance(): number {
    return this.screenDistance(SELECTION_HIT_TOLERANCE);
  }

  private screenDistance(screenPixels: number): number {
    const worldPerPixel = this.options.worldUnitsPerScreenPixel?.() ?? 1;
    return (
      screenPixels *
      (Number.isFinite(worldPerPixel) && worldPerPixel > 0
        ? worldPerPixel
        : 1)
    );
  }

  private snapPoint(point: Point, tool: ToolId): SnapResult {
    return (
      this.options.snapPoint?.({ point, tool }) ?? {
        point,
        guides: []
      }
    );
  }

  private snapPointForGesture(
    gesture: Exclude<
      Gesture,
      StrokeGesture | EraserGesture | MarqueeGesture
    >,
    point: Point
  ): SnapResult {
    if (
      gesture.kind === "vertex" &&
      gesture.element.type === "shape" &&
      gesture.element.shape !== "polyline"
    ) {
      return { point, guides: [] };
    }
    let movingBounds: Rect | undefined;
    let excludeIds: readonly string[] | undefined;
    if (gesture.kind === "move") {
      const delta = {
        x: point.x - gesture.start.x,
        y: point.y - gesture.start.y
      };
      movingBounds = {
        ...gesture.originalBounds,
        x: gesture.originalBounds.x + delta.x,
        y: gesture.originalBounds.y + delta.y
      };
      excludeIds = gesture.elements.map((element) => element.id);
    } else if (gesture.kind === "resize") {
      excludeIds = gesture.elements.map((element) => element.id);
    } else if (gesture.kind === "vertex") {
      excludeIds = [gesture.element.id];
    }
    return (
      this.options.snapPoint?.({
        point,
        tool: gesture.tool,
        ...(movingBounds === undefined ? {} : { movingBounds }),
        ...(excludeIds === undefined ? {} : { excludeIds })
      }) ?? { point, guides: [] }
    );
  }

  private bindingAt(
    document: DrawingDocument,
    point: Point
  ): ElementBinding | undefined {
    return this.bindingCandidateAt(document, point)?.binding;
  }

  private endpointAt(
    document: DrawingDocument,
    point: Point
  ): ConnectorEndpoint {
    const candidate = this.bindingCandidateAt(document, point);
    return candidate === undefined
      ? { point }
      : { point: candidate.point, binding: candidate.binding };
  }

  private bindingCandidateAt(
    document: DrawingDocument,
    point: Point
  ): { readonly point: Point; readonly binding: ElementBinding } | undefined {
    const drawing = hitTestDrawing(
      document,
      point,
      this.elementHitTolerance()
    );
    if (drawing?.element.plane === "foreground") {
      return drawingBindingCandidate(drawing, point);
    }
    const native = this.options.hitNativeTarget?.(point);
    if (native !== null && native !== undefined) {
      const anchor = nearestAnchor(native.bounds, point);
      return {
        point: getRectAnchorPoint(native.bounds, anchor),
        binding: {
          target: { kind: "native", id: native.id },
          anchor
        }
      };
    }
    return drawing === null
      ? undefined
      : drawingBindingCandidate(drawing, point);
  }
}

const directDrawingResizeTarget = (
  element: BoundsResizeElement,
  handleId: ResizeHandle
): DirectResizeTarget | null => {
  const handle = selectionHandles(
    element.geometry.bounds,
    element.geometry.rotation
  ).find((candidate) => candidate.id === handleId);
  return handle === undefined
    ? null
    : { kind: "drawing", element, handle };
};

const RESIZE_HANDLES = new Set<ResizeHandle>([
  "north-west",
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west"
]);

const resizeInteractionHitFromTarget = (
  surface: HTMLElement,
  target: EventTarget | null
): ResizeInteractionHit | null => {
  if (target === null || typeof target !== "object") {
    return null;
  }
  const candidate = target as Partial<Element>;
  if (typeof candidate.closest !== "function") {
    return null;
  }
  const hit = candidate.closest('[data-selection-resize-hit="true"]');
  if (hit === null) {
    return null;
  }
  if (
    typeof surface.contains === "function" &&
    !surface.contains(hit)
  ) {
    return null;
  }
  const kind = hit.getAttribute("data-resize-kind");
  const handle = hit.getAttribute("data-resize-handle");
  if (
    (kind !== "drawing" && kind !== "selection") ||
    !RESIZE_HANDLES.has(handle as ResizeHandle)
  ) {
    return null;
  }
  const id = hit.getAttribute("data-resize-id") ?? undefined;
  if (kind === "drawing" && id === undefined) {
    return null;
  }
  return {
    kind,
    ...(id === undefined ? {} : { id }),
    handle: handle as ResizeHandle
  };
};

const resizeBoundaryHoverForTarget = (
  target: DirectResizeTarget
): ResizeBoundaryHover => {
  if (target.kind === "drawing") {
    return {
      kind: "drawing",
      id: target.element.id,
      handle: target.handle.id,
      cursor: target.handle.cursor
    };
  }
  return {
    kind: "selection",
    bounds: target.bounds,
    handle: target.handle.id,
    cursor: target.handle.cursor
  };
};

const sameResizeBoundaryHover = (
  left: ResizeBoundaryHover | null,
  right: ResizeBoundaryHover | null
): boolean => {
  if (left === null || right === null) {
    return left === right;
  }
  if (
    left.kind !== right.kind ||
    left.handle !== right.handle ||
    left.cursor !== right.cursor
  ) {
    return false;
  }
  if (left.kind === "selection" && right.kind === "selection") {
    return (
      left.bounds.x === right.bounds.x &&
      left.bounds.y === right.bounds.y &&
      left.bounds.width === right.bounds.width &&
      left.bounds.height === right.bounds.height
    );
  }
  return (
    left.kind !== "selection" &&
    right.kind !== "selection" &&
    left.id === right.id
  );
};

const drawingGroupMemberIds = (
  document: DrawingDocument,
  groupId: string
): string[] =>
  document.elements
    .filter(
      (element): element is KnownDrawingElement =>
        isKnownDrawingElement(element) && element.groupId === groupId
    )
    .map((element) => element.id);

const completeSelectedGroupId = (
  document: DrawingDocument,
  selectedIds: ReadonlySet<string>
): string | null => {
  const selected = document.elements.filter(
    (element): element is KnownDrawingElement =>
      isKnownDrawingElement(element) && selectedIds.has(element.id)
  );
  const groupId = selected[0]?.groupId;
  if (
    groupId === undefined ||
    selected.length !== selectedIds.size ||
    selected.some((element) => element.groupId !== groupId)
  ) {
    return null;
  }
  const members = drawingGroupMemberIds(document, groupId);
  return members.length === selectedIds.size &&
    members.every((id) => selectedIds.has(id))
    ? groupId
    : null;
};

/**
 * Direct manipulation changes only the degree of freedom named by its handle.
 * The display element may contain resolved binding points, while the persisted
 * element owns the untouched fallback points that must survive the edit.
 */
const retainUntouchedVertexGeometry = (
  persisted: VertexEditableDrawingElement,
  handleId: string,
  moved: ElementGeometry
): ElementGeometry => {
  switch (persisted.type) {
    case "connector": {
      if (moved.kind !== "connector") {
        return moved;
      }
      if (handleId === "start" || handleId === "end") {
        return { ...persisted.geometry, [handleId]: moved[handleId] };
      }
      if (
        handleId.startsWith("curve:") ||
        handleId.startsWith("curve-insert:")
      ) {
        const { curve: omitted, ...straight } = persisted.geometry;
        void omitted;
        return moved.curve === undefined
          ? straight
          : { ...straight, curve: moved.curve };
      }
      return handleId.startsWith("waypoint:")
        ? { ...persisted.geometry, waypoints: moved.waypoints }
        : moved;
    }
    case "dimension":
      if (moved.kind !== "dimension") {
        return moved;
      }
      if (handleId === "start" || handleId === "end") {
        return { ...persisted.geometry, [handleId]: moved[handleId] };
      }
      return handleId === "offset"
        ? { ...persisted.geometry, offset: moved.offset }
        : moved;
    case "angle":
      if (moved.kind !== "angle") {
        return moved;
      }
      if (
        handleId === "vertex" ||
        handleId === "start" ||
        handleId === "end"
      ) {
        return { ...persisted.geometry, [handleId]: moved[handleId] };
      }
      return handleId === "radius"
        ? { ...persisted.geometry, radius: moved.radius }
        : moved;
    case "shape":
      return moved;
  }
};

const previewElements = (gesture: Gesture): readonly KnownDrawingElement[] => {
  if (gesture.kind === "stroke") {
    return [
      {
        ...gesture.element,
        geometry: {
          kind: "stroke",
          points: [...gesture.points, ...gesture.predictedPoints]
        }
      }
    ];
  }
  if (gesture.kind === "shape") {
    return [
      withShapeBounds(
        gesture.element,
        rectFromDrag(gesture.start, gesture.current)
      )
    ];
  }
  if (gesture.kind === "polyline") {
    const points = [...gesture.points];
    const last = points.at(-1);
    if (
      last === undefined ||
      distance(last, gesture.current) >= MINIMUM_GESTURE_DISTANCE
    ) {
      points.push(gesture.current);
    }
    return [
      {
        ...gesture.element,
        geometry: {
          kind: "polyline",
          points,
          closed: false
        }
      }
    ];
  }
  if (gesture.kind === "connector") {
    return [
      {
        ...gesture.element,
        geometry: {
          ...gesture.element.geometry,
          end: gesture.end
        }
      }
    ];
  }
  if (gesture.kind === "dimension") {
    return [
      {
        ...gesture.element,
        geometry: {
          ...gesture.element.geometry,
          end: { point: gesture.current }
        }
      }
    ];
  }
  if (gesture.kind === "angle") {
    return [angleElementAtCurrent(gesture)];
  }
  if (gesture.kind === "label") {
    return [
      withShapeLabelPosition(
        gesture.element,
        labelPositionForGesture(gesture)
      )
    ];
  }
  if (gesture.kind === "move") {
    const delta = {
      x: gesture.current.x - gesture.start.x,
      y: gesture.current.y - gesture.start.y
    };
    if (gesture.duplicateIds !== null) {
      return duplicateDrawingElements(
        gesture.elements,
        gesture.duplicateIds,
        delta
      );
    }
    return gesture.elements.map((element) =>
      withGeometry(element, translateGeometry(element.geometry, delta))
    );
  }
  if (gesture.kind === "resize") {
    const resized = resizeRotatedBoundsFromHandle(
      gesture.originalBounds,
      gesture.rotation,
      gesture.handle,
      gesture.current
    );
    return gesture.elements.map((element) =>
      withGeometry(
        element,
        scaleGeometry(element.geometry, gesture.originalBounds, resized)
      )
    );
  }
  if (gesture.kind === "vertex") {
    // Bindings are resolved on commit; the preview follows the raw pointer.
    const geometry = moveVertex(
      gesture.element,
      gesture.handleId,
      gesture.current
    );
    return geometry === null
      ? []
      : [withGeometry(gesture.element, geometry)];
  }
  return [];
};

const labelPositionForGesture = (
  gesture: LabelMoveGesture
): LabelPosition =>
  boundsShapeLabelPositionAt(
    gesture.element,
    gesture.current,
    {
      paintInsets: gesture.paintInsets,
      grabOffset: gesture.grabOffset,
      centerSnapDistance: gesture.centerSnapDistance
    }
  );

const isCenteredLabelPosition = (position: LabelPosition): boolean =>
  position.x === 0.5 && position.y === 0.5;

const withShapeLabelPosition = (
  element: BoundsShapeElement,
  position: LabelPosition
): BoundsShapeElement => {
  if (!isCenteredLabelPosition(position)) {
    return { ...element, labelPosition: position };
  }
  const { labelPosition: omitted, ...centered } = element;
  void omitted;
  return centered;
};

const placementPointForGesture = (gesture: Gesture): Point | null => {
  switch (gesture.kind) {
    case "stroke":
    case "shape":
    case "polyline":
    case "connector":
    case "dimension":
    case "angle":
    case "move":
      return gesture.current;
    case "eraser":
    case "label":
    case "resize":
    case "vertex":
    case "marquee":
      return null;
  }
};

const withPreviewContainer = (
  element: KnownDrawingElement,
  nativeId: string | null
): KnownDrawingElement => {
  if (nativeId !== null) {
    return {
      ...element,
      plane: "foreground",
      container: { kind: "native", id: nativeId }
    };
  }
  const { container: omitted, ...detached } = element;
  void omitted;
  return detached;
};

const withShapeBounds = (
  element: BoundsShapeElement,
  bounds: Rect
): BoundsShapeElement => {
  if (element.shape === "cylinder") {
    return {
      ...element,
      geometry: {
        ...element.geometry,
        bounds,
        capRatio: defaultCylinderCapRatio(bounds)
      }
    };
  }
  return {
    ...element,
    geometry: { ...element.geometry, bounds }
  } as BoundsShapeElement;
};

const withGeometry = (
  element: KnownDrawingElement,
  geometry: ElementGeometry
): KnownDrawingElement => {
  switch (element.type) {
    case "stroke":
      if (geometry.kind !== "stroke") {
        throw new TypeError("Stroke preview requires stroke geometry.");
      }
      return { ...element, geometry };
    case "shape":
      if (
        (element.shape === "polyline" && geometry.kind !== "polyline") ||
        (element.shape !== "polyline" && geometry.kind !== "shape")
      ) {
        throw new TypeError("Shape preview requires matching shape geometry.");
      }
      return { ...element, geometry } as ShapeElement;
    case "connector":
      if (geometry.kind !== "connector") {
        throw new TypeError("Connector preview requires connector geometry.");
      }
      return { ...element, geometry };
    case "dimension":
      if (geometry.kind !== "dimension") {
        throw new TypeError("Dimension preview requires dimension geometry.");
      }
      return { ...element, geometry };
    case "angle":
      if (geometry.kind !== "angle") {
        throw new TypeError("Angle preview requires angle geometry.");
      }
      return { ...element, geometry };
    case "svg":
      if (geometry.kind !== "svg") {
        throw new TypeError("SVG preview requires SVG geometry.");
      }
      return { ...element, geometry };
  }
};

const selectedKnownElements = (
  document: DrawingDocument,
  ids: ReadonlySet<string>
): readonly KnownDrawingElement[] =>
  document.elements.filter(
    (element): element is KnownDrawingElement =>
      ids.has(element.id) && isKnownDrawingElement(element)
  );

const endpointAt = (
  point: Point,
  binding?: ElementBinding
): ConnectorElement["geometry"]["start"] =>
  binding === undefined ? { point } : { point, binding };

const nearestAnchor = (bounds: Rect | null, point: Point): ElementBinding["anchor"] => {
  if (bounds === null) {
    return "center";
  }
  const candidates = [
    {
      anchor: "top" as const,
      distance: Math.abs(point.y - bounds.y)
    },
    {
      anchor: "right" as const,
      distance: Math.abs(point.x - (bounds.x + bounds.width))
    },
    {
      anchor: "bottom" as const,
      distance: Math.abs(point.y - (bounds.y + bounds.height))
    },
    {
      anchor: "left" as const,
      distance: Math.abs(point.x - bounds.x)
    }
  ];
  candidates.sort((left, right) => left.distance - right.distance);
  return candidates[0]?.anchor ?? "center";
};

const nearestDrawingAnchor = (
  element: KnownDrawingElement,
  point: Point
): ElementBinding["anchor"] => {
  const candidates = (
    ["top", "right", "bottom", "left"] as const
  ).map((anchor) => {
    const anchorPoint = getElementAnchorPoint(element, anchor);
    return {
      anchor,
      distance:
        anchorPoint === null
          ? Number.POSITIVE_INFINITY
          : distance(anchorPoint, point)
    };
  });
  candidates.sort((left, right) => left.distance - right.distance);
  return candidates[0]?.anchor ?? "center";
};

const drawingBindingCandidate = (
  drawing: ElementHit,
  point: Point
): { readonly point: Point; readonly binding: ElementBinding } => {
  const anchor = nearestDrawingAnchor(drawing.element, point);
  return {
    point: getElementAnchorPoint(drawing.element, anchor) ?? point,
    binding: {
      target: { kind: "drawing", id: drawing.id },
      anchor
    }
  };
};

const createdElementIds = (
  operations: readonly DrawingOperation[]
): readonly string[] =>
  operations.flatMap((operation) =>
    operation.type === "create_shape" ||
    operation.type === "create_stroke" ||
    operation.type === "create_connector" ||
    operation.type === "create_dimension" ||
    operation.type === "create_angle"
      ? [operation.element.id]
      : []
  );

const nextZIndex = (
  document: DrawingDocument,
  plane: DrawingPlane
): number =>
  document.elements.reduce(
    (maximum, element) =>
      element.plane === plane ? Math.max(maximum, element.zIndex) : maximum,
    -1
  ) + 1;

const defaultStyleForTool = (tool: StyledToolId): ToolStyle => {
  if (tool === "pen") {
    return { ...DEFAULT_PEN_STYLE, dash: [...DEFAULT_PEN_STYLE.dash] };
  }
  if (tool === "marker") {
    return { ...DEFAULT_MARKER_STYLE, dash: [...DEFAULT_MARKER_STYLE.dash] };
  }
  return {
    ...DEFAULT_SHAPE_STYLE,
    dash: [...DEFAULT_SHAPE_STYLE.dash],
    markerEnd:
      tool === "arrow" || tool === "connector" ? "arrow" : "none"
  };
};

const pointerInputFromEvent = (event: PointerEvent): ToolPointerInput => ({
  pointerId: event.pointerId,
  client: { x: event.clientX, y: event.clientY },
  ...(event.pointerType.length === 0
    ? {}
    : { pointerType: event.pointerType }),
  ...(event.pressure === 0 ? {} : { pressure: event.pressure }),
  shiftKey: event.shiftKey,
  duplicateKey: event.ctrlKey || event.altKey,
  primaryButton: event.isPrimary && event.button === 0,
  clickCount: event.detail,
  ...(Number.isFinite(event.timeStamp)
    ? { sampleTime: event.timeStamp }
    : {})
});

const coalescedPointerEvents = (event: PointerEvent): readonly PointerEvent[] => {
  const getCoalescedEvents = (
    event as unknown as {
      readonly getCoalescedEvents?: () => readonly PointerEvent[];
    }
  ).getCoalescedEvents;
  const coalesced = getCoalescedEvents?.call(event) ?? [];
  if (coalesced.length === 0) {
    return [event];
  }
  const last = coalesced.at(-1);
  return last?.clientX === event.clientX &&
    last.clientY === event.clientY &&
    last.pressure === event.pressure
    ? coalesced
    : [...coalesced, event];
};

const predictedPointerEvents = (event: PointerEvent): readonly PointerEvent[] =>
  (
    event as unknown as {
      readonly getPredictedEvents?: () => readonly PointerEvent[];
    }
  ).getPredictedEvents?.call(event) ?? [];

const claimEvent = (event: Event): void => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};

const strokePoint = (
  input: ToolPointerInput,
  point: Point
): StrokePoint => {
  if (input.pointerType !== "pen") {
    return { ...point };
  }
  return {
    ...point,
    pressure:
      input.pressure === undefined || input.pressure === 0
        ? 0.5
        : Math.max(0, Math.min(1, input.pressure))
  };
};

const rectFromDrag = (start: Point, end: Point): Rect => ({
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
  width: Math.max(1, Math.abs(end.x - start.x)),
  height: Math.max(1, Math.abs(end.y - start.y))
});

const distance = (left: Point, right: Point): number =>
  Math.hypot(left.x - right.x, left.y - right.y);

const angleElementAtCurrent = (
  gesture: AngleGesture
): AngleElement => {
  const length = distance(gesture.start, gesture.current);
  const radius = Math.max(1, Math.min(length, 40));
  return {
    ...gesture.element,
    geometry: {
      ...gesture.element.geometry,
      start: {
        point: {
          x: gesture.start.x + radius,
          y: gesture.start.y
        }
      },
      end: { point: gesture.current },
      radius
    }
  };
};

const isDrawingUiTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element>;
  return (
    typeof element.closest === "function" &&
    element.closest(INTERACTIVE_TARGET_SELECTOR) !== null
  );
};

const isSelectionAdornerTarget = (
  target: EventTarget | null
): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element>;
  return (
    typeof element.closest === "function" &&
    element.closest("[data-selection-vertex]") !== null
  );
};

const isPluginUiTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element>;
  return (
    typeof element.closest === "function" &&
    element.closest(
      ".canvas-drawing-toolbar, .canvas-drawing-inspector"
    ) !== null
  );
};

const INTERACTIVE_TARGET_SELECTOR = [
  ".canvas-drawing-toolbar",
  ".canvas-drawing-inspector",
  "button",
  "input",
  "select",
  "textarea",
  "a[href]",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='slider']",
  "[role='textbox']",
  "[role='combobox']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='tab']"
].join(", ");
