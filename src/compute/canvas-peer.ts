import {
  CURRENT_DRAWING_SCHEMA,
  decodeDrawingDocument,
  isKnownDrawingElement
} from "../core/index";
import {
  decodeCanvasFilePath,
  isCanvasRevision
} from "./canvas-file-sync";

import type {
  DrawingTransaction,
  KnownDrawingElement,
  NativeCanvasNode,
  NativeElementContainer,
  Rect,
  StrokeElement,
  StrokePoint
} from "../core/index";
import type {
  CanvasHostViewportState,
  NativeCanvasSelection
} from "../host/index";
import type { LiveStrokeGesture } from "../view/live-stroke";

export const CANVAS_PEER_CHANNEL_LABEL =
  "canvas-drawing-peer" as const;

const MAX_FRAME_BYTES = 256 * 1024;
const MAX_BUFFERED_BYTES = 64 * 1024;
const MAX_SNAPSHOT_POINTS = 16_384;
const MAX_APPEND_POINTS = 4_096;
const MAX_PREVIEW_ELEMENTS = 1_024;
const MAX_TRANSACTION_OPERATIONS = 4_096;
const MAX_NATIVE_NODES = 10_000;
const MAX_SELECTION_IDS = 10_000;
const DEFAULT_EXPIRY_MS = 5_000;
const HEARTBEAT_MS = 2_000;
const PRESENCE_HEARTBEAT_MS = 1_000;

interface CanvasInkFrameBase {
  readonly path: string;
  readonly baseRevision: string;
  readonly strokeId: string;
  readonly sequence: number;
}

export type CanvasInkFrame =
  | (CanvasInkFrameBase & {
      readonly kind: "snapshot";
      readonly stroke: StrokeElement;
    })
  | (CanvasInkFrameBase & {
      readonly kind: "finish";
      readonly stroke: StrokeElement;
    })
  | (CanvasInkFrameBase & {
      readonly kind: "append";
      readonly from: number;
      readonly points: readonly StrokePoint[];
      readonly plane: StrokeElement["plane"];
      readonly container?: NativeElementContainer;
    })
  | (CanvasInkFrameBase & {
      readonly kind: "cancel";
    });

interface CanvasDrawingPreviewFrame {
  readonly kind: "drawing-preview";
  readonly path: string;
  readonly baseRevision: string;
  readonly gestureId: string;
  readonly sequence: number;
  readonly elements: readonly KnownDrawingElement[];
}

interface CanvasDrawingPreviewCancelFrame {
  readonly kind: "drawing-preview-cancel";
  readonly path: string;
  readonly gestureId: string;
  readonly sequence: number;
}

interface CanvasDrawingTransactionFrame {
  readonly kind: "drawing-transaction";
  readonly path: string;
  readonly gestureId: string | null;
  readonly sequence: number;
  readonly transaction: DrawingTransaction;
  readonly revision: string;
}

interface CanvasNativeGestureFrameBase {
  readonly path: string;
  readonly baseRevision: string;
  readonly gestureId: string;
  readonly sequence: number;
  readonly nodes: readonly NativeCanvasNode[];
}

export type CanvasNativeGestureFrame =
  | (CanvasNativeGestureFrameBase & {
      readonly kind: "native-preview";
    })
  | (CanvasNativeGestureFrameBase & {
      readonly kind: "native-commit";
      readonly revision: string;
    });

interface CanvasNativePreviewCancelFrame {
  readonly kind: "native-preview-cancel";
  readonly path: string;
  readonly gestureId: string;
  readonly sequence: number;
}

export interface CanvasPeerPresenceFrame {
  readonly kind: "presence";
  readonly path: string;
  readonly presenceId: string;
  readonly sequence: number;
  readonly heartbeat: boolean;
  readonly viewport: CanvasHostViewportState;
  readonly drawingSelection: readonly string[];
  readonly nativeSelection: NativeCanvasSelection;
}

export type CanvasPeerFrame =
  | CanvasInkFrame
  | CanvasDrawingPreviewFrame
  | CanvasDrawingPreviewCancelFrame
  | CanvasDrawingTransactionFrame
  | CanvasNativeGestureFrame
  | CanvasNativePreviewCancelFrame
  | CanvasPeerPresenceFrame;

export type CanvasInkGesture = LiveStrokeGesture;

interface CanvasInkPublisherOptions {
  readonly path: string;
  readonly baseRevision: () => string;
  readonly send: (frame: CanvasInkFrame) => boolean;
}

interface PublishedStrokeState {
  readonly id: string;
  readonly baseRevision: string;
  sequence: number;
  sentPoints: number;
  element: StrokeElement;
  presentation: string;
}

/** Converts growing gesture state into bounded, ordered point deltas. */
export class CanvasInkPublisher {
  private readonly path: string;
  private active: PublishedStrokeState | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: CanvasInkPublisherOptions) {
    this.path = decodeCanvasFilePath(options.path);
  }

  get activeStrokeId(): string | null {
    return this.active?.id ?? null;
  }

  update(gesture: CanvasInkGesture): void {
    if (gesture.phase === "cancel") {
      this.cancel(gesture.id);
      return;
    }
    const element = gesture.element;
    let state = this.active;
    if (state === null || state.id !== element.id) {
      if (state !== null) {
        this.sendCancel(state);
      }
      const baseRevision = this.options.baseRevision();
      if (!isCanvasRevision(baseRevision)) {
        return;
      }
      state = {
        id: element.id,
        baseRevision,
        sequence: 0,
        sentPoints: 0,
        element,
        presentation: strokePresentation(element)
      };
      this.active = state;
      this.startHeartbeat();
    } else {
      state.element = element;
    }

    const finishing = gesture.phase === "finish";
    const presentation = strokePresentation(element);
    const points = element.geometry.points;
    let frame: CanvasInkFrame | null = null;
    if (finishing) {
      if (points.length <= MAX_SNAPSHOT_POINTS) {
        frame = {
          kind: "finish",
          path: this.path,
          baseRevision: state.baseRevision,
          strokeId: element.id,
          sequence: state.sequence + 1,
          stroke: element
        };
      }
    } else if (
      state.sentPoints === 0 ||
      points.length < state.sentPoints ||
      points.length > MAX_SNAPSHOT_POINTS
    ) {
      if (points.length <= MAX_SNAPSHOT_POINTS) {
        frame = {
          kind: "snapshot",
          path: this.path,
          baseRevision: state.baseRevision,
          strokeId: element.id,
          sequence: state.sentPoints === 0
            ? state.sequence
            : state.sequence + 1,
          stroke: element
        };
      }
    } else {
      const appended = points.slice(state.sentPoints);
      if (
        appended.length > 0 ||
        presentation !== state.presentation
      ) {
        if (appended.length <= MAX_APPEND_POINTS) {
          frame = {
            kind: "append",
            path: this.path,
            baseRevision: state.baseRevision,
            strokeId: element.id,
            sequence: state.sequence + 1,
            from: state.sentPoints,
            points: appended,
            plane: element.plane,
            ...(element.container === undefined
              ? {}
              : { container: { ...element.container } })
          };
        }
      }
    }

    if (frame !== null && this.options.send(frame)) {
      state.sequence = frame.sequence;
      state.sentPoints = points.length;
      state.presentation = presentation;
    }
    if (finishing) {
      this.active = null;
      this.stopHeartbeat();
    }
  }

  dispose(): void {
    const state = this.active;
    this.active = null;
    this.stopHeartbeat();
    if (state !== null) {
      this.sendCancel(state);
    }
  }

  private cancel(id: string): void {
    const state = this.active;
    if (state === null || state.id !== id) {
      return;
    }
    this.active = null;
    this.stopHeartbeat();
    this.sendCancel(state);
  }

  private startHeartbeat(): void {
    if (this.heartbeat !== null) {
      return;
    }
    this.heartbeat = globalThis.setInterval(() => {
      const state = this.active;
      if (
        state === null ||
        state.element.geometry.points.length > MAX_SNAPSHOT_POINTS
      ) {
        return;
      }
      const frame: CanvasInkFrame = {
        kind: "snapshot",
        path: this.path,
        baseRevision: state.baseRevision,
        strokeId: state.id,
        sequence: state.sentPoints === 0
          ? state.sequence
          : state.sequence + 1,
        stroke: state.element
      };
      if (this.options.send(frame)) {
        state.sequence = frame.sequence;
        state.sentPoints = state.element.geometry.points.length;
        state.presentation = strokePresentation(state.element);
      }
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) {
      globalThis.clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private sendCancel(state: PublishedStrokeState): void {
    this.options.send({
      kind: "cancel",
      path: this.path,
      baseRevision: state.baseRevision,
      strokeId: state.id,
      sequence: state.sequence + 1
    });
  }
}

interface PublishedPreviewState {
  readonly gestureId: string;
  readonly baseRevision: string;
  sequence: number;
}

interface PublishedDrawingState extends PublishedPreviewState {
  elements: readonly KnownDrawingElement[];
}

interface PublishedNativeState extends PublishedPreviewState {
  nodes: readonly NativeCanvasNode[];
}

interface CanvasPeerPublisherOptions {
  readonly path: string;
  readonly baseRevision: () => string;
  readonly send: (frame: CanvasPeerFrame) => boolean;
}

/**
 * One view-local producer for every low-latency Canvas gesture. Transient
 * frames are replaceable; completed transactions and native commits are
 * self-contained and reliable on the ordered peer channel.
 */
export class CanvasPeerPublisher {
  private readonly path: string;
  private readonly ink: CanvasInkPublisher;
  private drawing: PublishedDrawingState | null = null;
  private native: PublishedNativeState | null = null;
  private transientHeartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly presenceId =
    `peer:presence:${globalThis.crypto.randomUUID()}`;
  private readonly presenceHeartbeat: ReturnType<typeof setInterval>;
  private presenceSequence = 0;
  private lastPresence = "";
  private presenceValue: {
    readonly viewport: CanvasPeerPresenceFrame["viewport"];
    readonly drawingSelection: readonly string[];
    readonly nativeSelection: NativeCanvasSelection;
  } | null = null;

  constructor(private readonly options: CanvasPeerPublisherOptions) {
    this.path = decodeCanvasFilePath(options.path);
    this.ink = new CanvasInkPublisher({
      path: this.path,
      baseRevision: options.baseRevision,
      send: (frame) => options.send(frame)
    });
    this.presenceHeartbeat = globalThis.setInterval(() => {
      this.flushPresence(true);
    }, PRESENCE_HEARTBEAT_MS);
  }

  updateInk(gesture: CanvasInkGesture): void {
    this.ink.update(gesture);
  }

  updateDrawingPreview(
    elements: readonly KnownDrawingElement[] | null
  ): void {
    const visible = elements?.filter(
      (element) => element.id !== this.ink.activeStrokeId
    ) ?? [];
    if (visible.length === 0) {
      this.cancelDrawingPreview();
      return;
    }
    let state = this.drawing;
    if (state === null) {
      const baseRevision = this.options.baseRevision();
      if (!isCanvasRevision(baseRevision)) {
        return;
      }
      state = {
        gestureId: `peer:drawing:${globalThis.crypto.randomUUID()}`,
        baseRevision,
        sequence: 0,
        elements: visible
      };
      this.drawing = state;
      this.startTransientHeartbeat();
    } else {
      state.elements = visible;
    }
    this.sendDrawingPreview(state);
  }

  publishTransaction(
    transaction: DrawingTransaction,
    revision: string
  ): boolean {
    if (!isCanvasRevision(revision)) {
      return false;
    }
    const state = this.drawing;
    this.drawing = null;
    this.stopTransientHeartbeatIfIdle();
    const sent = this.options.send({
      kind: "drawing-transaction",
      path: this.path,
      gestureId: state?.gestureId ?? null,
      sequence: state?.sequence ?? 0,
      transaction,
      revision
    });
    if (!sent && state !== null) {
      this.sendDrawingPreviewCancel(state);
    }
    return sent;
  }

  previewNative(
    baseRevision: string,
    nodes: readonly NativeCanvasNode[]
  ): void {
    if (!isCanvasRevision(baseRevision)) {
      return;
    }
    let state = this.native;
    if (state === null) {
      state = {
        gestureId: `peer:native:${globalThis.crypto.randomUUID()}`,
        baseRevision,
        sequence: 0,
        nodes: nativeBoundsProjection(nodes)
      };
      this.native = state;
      this.startTransientHeartbeat();
    } else {
      state.nodes = nativeBoundsProjection(nodes);
    }
    this.sendNativePreview(state);
  }

  commitNative(
    baseRevision: string,
    revision: string,
    nodes: readonly NativeCanvasNode[]
  ): boolean {
    if (!isCanvasRevision(baseRevision) || !isCanvasRevision(revision)) {
      return false;
    }
    if (nodes.length === 0) {
      const state = this.native;
      this.native = null;
      this.stopTransientHeartbeatIfIdle();
      return state === null || this.sendNativePreviewCancel(state);
    }
    const state = this.native ?? {
      gestureId: `peer:native:${globalThis.crypto.randomUUID()}`,
      baseRevision,
      sequence: 0,
      nodes: nativeBoundsProjection(nodes)
    };
    this.native = null;
    this.stopTransientHeartbeatIfIdle();
    const sent = this.options.send({
      kind: "native-commit",
      path: this.path,
      baseRevision: state.baseRevision,
      gestureId: state.gestureId,
      sequence: state.sequence,
      nodes: nativeBoundsProjection(nodes),
      revision
    });
    if (!sent) {
      this.sendNativePreviewCancel(state);
    }
    return sent;
  }

  publishPresence(
    viewport: CanvasPeerPresenceFrame["viewport"],
    drawingSelection: readonly string[],
    nativeSelection: NativeCanvasSelection
  ): void {
    this.presenceValue = {
      viewport,
      drawingSelection: [...drawingSelection],
      nativeSelection: {
        nodeIds: [...nativeSelection.nodeIds],
        edgeIds: [...nativeSelection.edgeIds]
      }
    };
    this.flushPresence(false);
  }

  private flushPresence(force: boolean): void {
    const presence = this.presenceValue;
    if (presence === null) {
      return;
    }
    const value = JSON.stringify([
      presence.viewport,
      presence.drawingSelection,
      presence.nativeSelection
    ]);
    if (!force && value === this.lastPresence) {
      return;
    }
    const frame: CanvasPeerPresenceFrame = {
      kind: "presence",
      path: this.path,
      presenceId: this.presenceId,
      sequence: this.presenceSequence,
      heartbeat: force,
      viewport: presence.viewport,
      drawingSelection: presence.drawingSelection,
      nativeSelection: presence.nativeSelection
    };
    if (this.options.send(frame)) {
      this.presenceSequence += 1;
      this.lastPresence = value;
    }
  }

  dispose(): void {
    globalThis.clearInterval(this.presenceHeartbeat);
    this.ink.dispose();
    this.cancelDrawingPreview();
    this.cancelNativePreview();
  }

  private cancelDrawingPreview(): void {
    const state = this.drawing;
    this.drawing = null;
    this.stopTransientHeartbeatIfIdle();
    if (state !== null) {
      this.sendDrawingPreviewCancel(state);
    }
  }

  private cancelNativePreview(): void {
    const state = this.native;
    this.native = null;
    this.stopTransientHeartbeatIfIdle();
    if (state !== null) {
      this.sendNativePreviewCancel(state);
    }
  }

  private startTransientHeartbeat(): void {
    if (this.transientHeartbeat !== null) {
      return;
    }
    this.transientHeartbeat = globalThis.setInterval(() => {
      if (this.drawing !== null) {
        this.sendDrawingPreview(this.drawing);
      }
      if (this.native !== null) {
        this.sendNativePreview(this.native);
      }
    }, HEARTBEAT_MS);
  }

  private stopTransientHeartbeatIfIdle(): void {
    if (
      this.transientHeartbeat !== null &&
      this.drawing === null &&
      this.native === null
    ) {
      globalThis.clearInterval(this.transientHeartbeat);
      this.transientHeartbeat = null;
    }
  }

  private sendDrawingPreview(state: PublishedDrawingState): void {
    const frame: CanvasDrawingPreviewFrame = {
      kind: "drawing-preview",
      path: this.path,
      baseRevision: state.baseRevision,
      gestureId: state.gestureId,
      sequence: state.sequence,
      elements: state.elements
    };
    if (this.options.send(frame)) {
      state.sequence += 1;
    }
  }

  private sendNativePreview(state: PublishedNativeState): void {
    const frame: CanvasNativeGestureFrame = {
      kind: "native-preview",
      path: this.path,
      baseRevision: state.baseRevision,
      gestureId: state.gestureId,
      sequence: state.sequence,
      nodes: state.nodes
    };
    if (this.options.send(frame)) {
      state.sequence += 1;
    }
  }

  private sendDrawingPreviewCancel(state: PublishedPreviewState): void {
    this.options.send({
      kind: "drawing-preview-cancel",
      path: this.path,
      gestureId: state.gestureId,
      sequence: state.sequence
    });
  }

  private sendNativePreviewCancel(state: PublishedNativeState): boolean {
    return this.options.send({
      kind: "native-preview-cancel",
      path: this.path,
      gestureId: state.gestureId,
      sequence: state.sequence
    });
  }
}

interface ReceivedStrokeState {
  readonly element: StrokeElement;
  readonly baseRevision: string;
  readonly lastSequence: number;
  readonly expiresAt: number;
}

interface CanvasInkReceiverOptions {
  readonly onChange: (
    path: string,
    strokes: readonly StrokeElement[]
  ) => void;
  readonly onFinish?: (
    path: string,
    stroke: StrokeElement
  ) => void;
  readonly expiryMs?: number;
  readonly now?: () => number;
}

/** Owns already-decoded transient strokes until the Canvas commit replaces them. */
export class CanvasInkReceiver {
  private readonly states = new Map<string, Map<string, ReceivedStrokeState>>();
  private readonly now: () => number;
  private readonly expiryMs: number;
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private readonly options: CanvasInkReceiverOptions) {
    this.now = options.now ?? Date.now;
    this.expiryMs = options.expiryMs ?? DEFAULT_EXPIRY_MS;
  }

  receive(frame: CanvasInkFrame): void {
    if (this.disposed) {
      return;
    }
    const byId = this.states.get(frame.path) ??
      new Map<string, ReceivedStrokeState>();
    const current = byId.get(frame.strokeId);
    if (
      current !== undefined &&
      frame.sequence <= current.lastSequence
    ) {
      return;
    }
    if (frame.kind === "cancel") {
      if (byId.delete(frame.strokeId)) {
        this.publish(frame.path, byId);
      }
      return;
    }

    let element: StrokeElement;
    if (frame.kind === "snapshot" || frame.kind === "finish") {
      element = frame.stroke;
    } else {
      if (
        current === undefined ||
        current.baseRevision !== frame.baseRevision ||
        frame.from > current.element.geometry.points.length
      ) {
        return;
      }
      const withoutContainer = omitStrokeContainer(current.element);
      element = {
        ...(frame.container === undefined
          ? withoutContainer
          : current.element),
        plane: frame.plane,
        ...(frame.container === undefined
          ? {}
          : { container: { ...frame.container } }),
        geometry: {
          kind: "stroke",
          points: [
            ...current.element.geometry.points.slice(0, frame.from),
            ...frame.points
          ]
        }
      };
    }
    const received: ReceivedStrokeState = {
      baseRevision: frame.baseRevision,
      element,
      lastSequence: frame.sequence,
      expiresAt: this.now() + this.expiryMs
    };
    byId.set(frame.strokeId, received);
    this.states.set(frame.path, byId);
    this.publish(frame.path, byId);
    if (frame.kind === "finish") {
      this.options.onFinish?.(frame.path, received.element);
    }
    this.scheduleSweep();
  }

  reconcile(pathValue: string, persistedIds: readonly string[]): void {
    const path = decodeCanvasFilePath(pathValue);
    const byId = this.states.get(path);
    if (byId === undefined) {
      return;
    }
    let changed = false;
    for (const id of persistedIds) {
      changed = byId.delete(id) || changed;
    }
    if (changed) {
      this.publish(path, byId);
    }
  }

  previews(pathValue: string): readonly StrokeElement[] {
    const path = decodeCanvasFilePath(pathValue);
    return this.readPreviews(this.states.get(path));
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.sweepTimer !== null) {
      globalThis.clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.states.clear();
  }

  private publish(
    path: string,
    byId: Map<string, ReceivedStrokeState>
  ): void {
    if (byId.size === 0) {
      this.states.delete(path);
    }
    this.options.onChange(path, this.readPreviews(byId));
  }

  private readPreviews(
    byId: Map<string, ReceivedStrokeState> | undefined
  ): readonly StrokeElement[] {
    return [...(byId?.values() ?? [])]
      .sort((left, right) => left.element.zIndex - right.element.zIndex)
      .map((state) => state.element);
  }

  private scheduleSweep(): void {
    if (this.sweepTimer !== null || this.disposed) {
      return;
    }
    this.sweepTimer = globalThis.setTimeout(() => {
      this.sweepTimer = null;
      this.sweepExpired();
    }, this.expiryMs);
  }

  private sweepExpired(): void {
    const now = this.now();
    let hasFuture = false;
    for (const [path, byId] of this.states) {
      let changed = false;
      for (const [id, state] of byId) {
        if (state.expiresAt <= now) {
          byId.delete(id);
          changed = true;
        } else {
          hasFuture = true;
        }
      }
      if (changed) {
        this.publish(path, byId);
      }
    }
    if (hasFuture) {
      this.scheduleSweep();
    }
  }
}

interface ReceivedDrawingPreviewState {
  readonly baseRevision: string;
  readonly lastSequence: number;
  readonly elements: readonly KnownDrawingElement[];
  readonly updatedAt: number;
  readonly expiresAt: number;
}

interface ReceivedNativePreviewState {
  readonly baseRevision: string;
  readonly lastSequence: number;
  readonly nodes: readonly NativeCanvasNode[];
  readonly updatedAt: number;
  readonly expiresAt: number;
}

interface ReceivedPresenceState {
  readonly frame: CanvasPeerPresenceFrame;
  readonly lastSeenAt: number;
}

interface CanvasPeerReceiverOptions {
  /** Complete transient drawing projection for one Canvas file. */
  readonly onDrawingPreview: (
    path: string,
    elements: readonly KnownDrawingElement[]
  ) => void;
  readonly onInkFinish?: (
    path: string,
    stroke: StrokeElement
  ) => void;
  readonly onDrawingTransaction?: (
    path: string,
    transaction: DrawingTransaction,
    revision: string
  ) => void;
  /** `null` restores the native geometry that existed before peer preview. */
  readonly onNativePreview?: (
    path: string,
    nodes: readonly NativeCanvasNode[] | null
  ) => void;
  readonly onNativeCommit?: (
    path: string,
    frame: Extract<CanvasNativeGestureFrame, { readonly kind: "native-commit" }>
  ) => void;
  readonly onPresence?: (
    path: string,
    frame: CanvasPeerPresenceFrame
  ) => void;
  readonly expiryMs?: number;
  readonly now?: () => number;
}

/**
 * Owns ordering and expiry for decoded peer projections. Final drawing
 * operations are handed back to CanvasSession; final native bounds are handed
 * back to CanvasHost.
 */
export class CanvasPeerReceiver {
  private readonly ink: CanvasInkReceiver;
  private readonly drawing = new Map<
    string,
    Map<string, ReceivedDrawingPreviewState>
  >();
  private readonly native = new Map<
    string,
    Map<string, ReceivedNativePreviewState>
  >();
  private readonly presences = new Map<
    string,
    Map<string, ReceivedPresenceState>
  >();
  private readonly activePresence = new Map<string, string>();
  private readonly now: () => number;
  private readonly expiryMs: number;
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private readonly options: CanvasPeerReceiverOptions) {
    this.now = options.now ?? Date.now;
    this.expiryMs = options.expiryMs ?? DEFAULT_EXPIRY_MS;
    this.ink = new CanvasInkReceiver({
      onChange: (path) => this.publishDrawingPreview(path),
      ...(options.onInkFinish === undefined
        ? {}
        : { onFinish: options.onInkFinish }),
      expiryMs: this.expiryMs,
      now: this.now
    });
  }

  receive(frame: CanvasPeerFrame): void {
    if (this.disposed) {
      return;
    }
    switch (frame.kind) {
      case "snapshot":
      case "append":
      case "finish":
      case "cancel":
        this.ink.receive(frame);
        return;
      case "drawing-preview":
        this.receiveDrawingPreview(frame);
        return;
      case "drawing-preview-cancel":
        this.removeDrawingPreview(
          frame.path,
          frame.gestureId,
          frame.sequence
        );
        return;
      case "drawing-transaction":
        if (frame.gestureId !== null) {
          this.removeDrawingPreview(
            frame.path,
            frame.gestureId,
            frame.sequence
          );
        }
        this.options.onDrawingTransaction?.(
          frame.path,
          frame.transaction,
          frame.revision
        );
        return;
      case "native-preview":
        this.receiveNativePreview(frame);
        return;
      case "native-preview-cancel":
        this.removeNativePreview(
          frame.path,
          frame.gestureId,
          frame.sequence
        );
        return;
      case "native-commit":
        this.removeNativePreview(
          frame.path,
          frame.gestureId,
          frame.sequence
        );
        this.options.onNativeCommit?.(frame.path, frame);
        return;
      case "presence":
        this.receivePresence(frame);
    }
  }

  reconcile(pathValue: string, persistedIds: readonly string[]): void {
    this.ink.reconcile(pathValue, persistedIds);
  }

  previews(pathValue: string): readonly KnownDrawingElement[] {
    const path = decodeCanvasFilePath(pathValue);
    return this.readDrawingPreview(path);
  }

  presence(pathValue: string): CanvasPeerPresenceFrame | null {
    const path = decodeCanvasFilePath(pathValue);
    const activeId = this.activePresence.get(path);
    const state = activeId === undefined
      ? undefined
      : this.presences.get(path)?.get(activeId);
    return state !== undefined &&
      state.lastSeenAt + this.expiryMs > this.now()
      ? state.frame
      : null;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.ink.dispose();
    if (this.sweepTimer !== null) {
      globalThis.clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.drawing.clear();
    this.native.clear();
    this.presences.clear();
    this.activePresence.clear();
  }

  private receiveDrawingPreview(frame: CanvasDrawingPreviewFrame): void {
    const byGesture = this.drawing.get(frame.path) ??
      new Map<string, ReceivedDrawingPreviewState>();
    const current = byGesture.get(frame.gestureId);
    if (
      current !== undefined &&
      (
        frame.baseRevision !== current.baseRevision ||
        frame.sequence <= current.lastSequence
      )
    ) {
      return;
    }
    const now = this.now();
    byGesture.set(frame.gestureId, {
      baseRevision: frame.baseRevision,
      lastSequence: frame.sequence,
      elements: frame.elements,
      updatedAt: now,
      expiresAt: now + this.expiryMs
    });
    this.drawing.set(frame.path, byGesture);
    this.publishDrawingPreview(frame.path);
    this.scheduleSweep();
  }

  private removeDrawingPreview(
    path: string,
    gestureId: string,
    sequence: number
  ): void {
    const byGesture = this.drawing.get(path);
    const current = byGesture?.get(gestureId);
    if (
      byGesture === undefined ||
      current === undefined ||
      sequence < current.lastSequence
    ) {
      return;
    }
    byGesture.delete(gestureId);
    if (byGesture.size === 0) {
      this.drawing.delete(path);
    }
    this.publishDrawingPreview(path);
  }

  private publishDrawingPreview(path: string): void {
    this.options.onDrawingPreview(path, this.readDrawingPreview(path));
  }

  private readDrawingPreview(path: string): readonly KnownDrawingElement[] {
    const elements = new Map<string, KnownDrawingElement>();
    const drawingStates = [...(this.drawing.get(path)?.values() ?? [])]
      .sort((left, right) => left.updatedAt - right.updatedAt);
    for (const state of drawingStates) {
      for (const element of state.elements) {
        elements.set(element.id, element);
      }
    }
    for (const preview of this.ink.previews(path)) {
      elements.set(preview.id, preview);
    }
    return [...elements.values()].sort(
      (left, right) => left.zIndex - right.zIndex
    );
  }

  private receiveNativePreview(frame: CanvasNativeGestureFrame): void {
    const byGesture = this.native.get(frame.path) ??
      new Map<string, ReceivedNativePreviewState>();
    const current = byGesture.get(frame.gestureId);
    if (
      current !== undefined &&
      (
        frame.baseRevision !== current.baseRevision ||
        frame.sequence <= current.lastSequence
      )
    ) {
      return;
    }
    const now = this.now();
    byGesture.set(frame.gestureId, {
      baseRevision: frame.baseRevision,
      lastSequence: frame.sequence,
      nodes: frame.nodes,
      updatedAt: now,
      expiresAt: now + this.expiryMs
    });
    this.native.set(frame.path, byGesture);
    this.publishNativePreview(frame.path);
    this.scheduleSweep();
  }

  private removeNativePreview(
    path: string,
    gestureId: string,
    sequence: number
  ): void {
    const byGesture = this.native.get(path);
    const current = byGesture?.get(gestureId);
    if (
      byGesture === undefined ||
      current === undefined ||
      sequence < current.lastSequence
    ) {
      return;
    }
    byGesture.delete(gestureId);
    if (byGesture.size === 0) {
      this.native.delete(path);
    }
    this.publishNativePreview(path);
  }

  private publishNativePreview(path: string): void {
    const nodes = new Map<string, NativeCanvasNode>();
    const states = [...(this.native.get(path)?.values() ?? [])]
      .sort((left, right) => left.updatedAt - right.updatedAt);
    for (const state of states) {
      for (const node of state.nodes) {
        nodes.set(node.id, node);
      }
    }
    this.options.onNativePreview?.(
      path,
      nodes.size === 0 ? null : [...nodes.values()]
    );
  }

  private receivePresence(frame: CanvasPeerPresenceFrame): void {
    const byId = this.presences.get(frame.path) ??
      new Map<string, ReceivedPresenceState>();
    const current = byId.get(frame.presenceId);
    if (
      current !== undefined &&
      frame.sequence <= current.frame.sequence
    ) {
      return;
    }
    const now = this.now();
    byId.set(frame.presenceId, {
      frame,
      lastSeenAt: now
    });
    this.presences.set(frame.path, byId);
    const activeId = this.activePresence.get(frame.path);
    const active = activeId === undefined ? undefined : byId.get(activeId);
    const activeExpired =
      active === undefined || active.lastSeenAt + this.expiryMs <= now;
    if (!frame.heartbeat || activeExpired) {
      this.activePresence.set(frame.path, frame.presenceId);
    } else if (activeId !== frame.presenceId) {
      this.scheduleSweep();
      return;
    }
    this.options.onPresence?.(frame.path, frame);
    this.scheduleSweep();
  }

  private scheduleSweep(): void {
    if (this.sweepTimer !== null || this.disposed) {
      return;
    }
    this.sweepTimer = globalThis.setTimeout(() => {
      this.sweepTimer = null;
      this.sweepExpired();
    }, this.expiryMs);
  }

  private sweepExpired(): void {
    const now = this.now();
    let hasFuture = false;
    for (const [path, byGesture] of this.drawing) {
      let changed = false;
      for (const [id, state] of byGesture) {
        if (state.expiresAt <= now) {
          byGesture.delete(id);
          changed = true;
        } else {
          hasFuture = true;
        }
      }
      if (byGesture.size === 0) {
        this.drawing.delete(path);
      }
      if (changed) {
        this.publishDrawingPreview(path);
      }
    }
    for (const [path, byGesture] of this.native) {
      let changed = false;
      for (const [id, state] of byGesture) {
        if (state.expiresAt <= now) {
          byGesture.delete(id);
          changed = true;
        } else {
          hasFuture = true;
        }
      }
      if (byGesture.size === 0) {
        this.native.delete(path);
      }
      if (changed) {
        this.publishNativePreview(path);
      }
    }
    for (const [path, byId] of this.presences) {
      for (const [id, state] of byId) {
        if (state.lastSeenAt + this.expiryMs <= now) {
          byId.delete(id);
          if (this.activePresence.get(path) === id) {
            this.activePresence.delete(path);
          }
        } else {
          hasFuture = true;
        }
      }
      if (byId.size === 0) {
        this.presences.delete(path);
      }
    }
    if (hasFuture) {
      this.scheduleSweep();
    }
  }
}

export interface CanvasPeerDataChannel {
  readonly readyState: string;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "message",
    listener: (event: { readonly data: unknown }) => void
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: { readonly data: unknown }) => void
  ): void;
}

/** Decodes each message once at the low-latency WebRTC channel boundary. */
export class CanvasPeerChannel {
  private disposed = false;

  constructor(
    private readonly channel: CanvasPeerDataChannel,
    private readonly onFrame: (frame: CanvasPeerFrame) => void
  ) {
    channel.addEventListener("message", this.receive);
  }

  send(frame: CanvasPeerFrame): boolean {
    if (
      this.disposed ||
      this.channel.readyState !== "open" ||
      (
        this.channel.bufferedAmount > MAX_BUFFERED_BYTES &&
        !isReliablePeerFrame(frame)
      )
    ) {
      return false;
    }
    const encoded = JSON.stringify(frame);
    if (new TextEncoder().encode(encoded).byteLength > MAX_FRAME_BYTES) {
      return false;
    }
    try {
      this.channel.send(encoded);
      return true;
    } catch {
      return false;
    }
  }

  dispose(close = false): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.channel.removeEventListener("message", this.receive);
    if (close) {
      this.channel.close();
    }
  }

  private readonly receive = (event: { readonly data: unknown }): void => {
    if (this.disposed || typeof event.data !== "string") {
      return;
    }
    if (new TextEncoder().encode(event.data).byteLength > MAX_FRAME_BYTES) {
      return;
    }
    let frame: CanvasPeerFrame;
    try {
      frame = decodeCanvasPeerFrame(JSON.parse(event.data) as unknown);
    } catch {
      return;
    }
    this.onFrame(frame);
  };
}

export function decodeCanvasPeerFrame(value: unknown): CanvasPeerFrame {
  const record = expectRecord(value, "Canvas peer frame");
  const kind = record.kind;
  if (
    kind === "snapshot" ||
    kind === "append" ||
    kind === "finish" ||
    kind === "cancel"
  ) {
    return decodeCanvasInkFrame(record);
  }
  const path = decodeCanvasFilePath(record.path);
  if (kind === "drawing-preview") {
    if (!isCanvasRevision(record.baseRevision)) {
      throw new Error("Canvas peer drawing base revision is invalid.");
    }
    return {
      kind,
      path,
      baseRevision: record.baseRevision,
      gestureId: boundedString(record.gestureId, 512, "gesture id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      ),
      elements: decodeKnownElements(record.elements)
    };
  }
  if (kind === "drawing-preview-cancel") {
    return {
      kind,
      path,
      gestureId: boundedString(record.gestureId, 512, "gesture id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      )
    };
  }
  if (kind === "drawing-transaction") {
    if (!isCanvasRevision(record.revision)) {
      throw new Error("Canvas peer drawing revision is invalid.");
    }
    return {
      kind,
      path,
      gestureId: decodeNullableId(record.gestureId, "gesture id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      ),
      transaction: decodeDrawingTransaction(record.transaction),
      revision: record.revision
    };
  }
  if (kind === "native-preview" || kind === "native-commit") {
    if (!isCanvasRevision(record.baseRevision)) {
      throw new Error("Canvas peer native base revision is invalid.");
    }
    const common = {
      path,
      baseRevision: record.baseRevision,
      gestureId: boundedString(record.gestureId, 512, "gesture id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      ),
      nodes: decodeNativeNodes(record.nodes)
    };
    if (kind === "native-preview") {
      return { kind, ...common };
    }
    if (!isCanvasRevision(record.revision)) {
      throw new Error("Canvas peer native revision is invalid.");
    }
    return { kind, ...common, revision: record.revision };
  }
  if (kind === "native-preview-cancel") {
    return {
      kind,
      path,
      gestureId: boundedString(record.gestureId, 512, "gesture id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      )
    };
  }
  if (kind === "presence") {
    const viewport = expectRecord(record.viewport, "Canvas peer viewport");
    const zoom = finiteNumber(viewport.zoom, "viewport zoom");
    return {
      kind,
      path,
      presenceId: boundedString(record.presenceId, 512, "presence id"),
      sequence: boundedInteger(
        record.sequence,
        0,
        Number.MAX_SAFE_INTEGER,
        "sequence"
      ),
      heartbeat: booleanValue(record.heartbeat, "presence heartbeat"),
      viewport: {
        x: finiteNumber(viewport.x, "viewport x"),
        y: finiteNumber(viewport.y, "viewport y"),
        zoom
      },
      drawingSelection: decodeIdArray(
        record.drawingSelection,
        MAX_SELECTION_IDS,
        "drawing selection"
      ),
      nativeSelection: decodeNativeSelection(record.nativeSelection)
    };
  }
  throw new Error("Canvas peer frame kind is invalid.");
}

export function decodeCanvasInkFrame(value: unknown): CanvasInkFrame {
  const record = expectRecord(value, "Canvas peer ink frame");
  const kind = record.kind;
  if (
    kind !== "snapshot" &&
    kind !== "append" &&
    kind !== "finish" &&
    kind !== "cancel"
  ) {
    throw new Error("Canvas peer ink frame kind is invalid.");
  }
  const path = decodeCanvasFilePath(record.path);
  if (!isCanvasRevision(record.baseRevision)) {
    throw new Error("Canvas peer ink base revision is invalid.");
  }
  const strokeId = boundedString(record.strokeId, 512, "stroke id");
  const sequence = boundedInteger(record.sequence, 0, Number.MAX_SAFE_INTEGER, "sequence");
  const base = { path, baseRevision: record.baseRevision, strokeId, sequence };
  if (kind === "cancel") {
    return { kind, ...base };
  }
  if (kind === "snapshot" || kind === "finish") {
    const document = decodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [record.stroke]
    });
    const element = document.elements[0];
    if (element?.type !== "stroke" || element.id !== strokeId) {
      throw new Error("Canvas peer ink snapshot is not the named stroke.");
    }
    if (element.geometry.points.length > MAX_SNAPSHOT_POINTS) {
      throw new Error("Canvas peer ink snapshot has too many points.");
    }
    return { kind, ...base, stroke: element };
  }
  const from = boundedInteger(record.from, 0, MAX_SNAPSHOT_POINTS, "point offset");
  const points = decodeStrokePoints(record.points);
  const plane = record.plane;
  if (plane !== "background" && plane !== "foreground") {
    throw new Error("Canvas peer ink plane is invalid.");
  }
  const container = decodeContainer(record.container);
  return {
    kind,
    ...base,
    from,
    points,
    plane,
    ...(container === undefined ? {} : { container })
  };
}

function decodeStrokePoints(value: unknown): readonly StrokePoint[] {
  if (!Array.isArray(value) || value.length > MAX_APPEND_POINTS) {
    throw new Error("Canvas peer ink point batch is invalid.");
  }
  return value.map((point, index) => {
    const record = expectRecord(point, `Canvas peer ink point ${String(index)}`);
    const x = finiteNumber(record.x, "x");
    const y = finiteNumber(record.y, "y");
    const pressure = record.pressure;
    if (
      pressure !== undefined &&
      (typeof pressure !== "number" ||
        !Number.isFinite(pressure) ||
        pressure < 0 ||
        pressure > 1)
    ) {
      throw new Error("Canvas peer ink pressure is invalid.");
    }
    return { x, y, ...(pressure === undefined ? {} : { pressure }) };
  });
}

const DRAWING_OPERATION_TYPES = new Set([
  "create_shape",
  "create_stroke",
  "create_connector",
  "create_dimension",
  "create_angle",
  "create_svg",
  "set_geometry",
  "set_style",
  "set_label",
  "set_label_position",
  "set_binding",
  "set_measurement",
  "set_container",
  "set_plane",
  "set_z_index",
  "delete_elements",
  "align",
  "distribute",
  "group",
  "ungroup"
]);

function decodeDrawingTransaction(value: unknown): DrawingTransaction {
  const record = expectRecord(value, "Canvas peer drawing transaction");
  if (!isCanvasRevision(record.baseRevision)) {
    throw new Error("Canvas peer transaction base revision is invalid.");
  }
  const transactionId = boundedString(
    record.transactionId,
    512,
    "transaction id"
  );
  if (
    !Array.isArray(record.operations) ||
    record.operations.length === 0 ||
    record.operations.length > MAX_TRANSACTION_OPERATIONS
  ) {
    throw new Error("Canvas peer transaction operation batch is invalid.");
  }
  for (const [index, operation] of record.operations.entries()) {
    const decoded = expectRecord(
      operation,
      `Canvas peer operation ${String(index)}`
    );
    if (
      typeof decoded.type !== "string" ||
      !DRAWING_OPERATION_TYPES.has(decoded.type)
    ) {
      throw new Error("Canvas peer drawing operation type is invalid.");
    }
  }
  return {
    baseRevision: record.baseRevision,
    transactionId,
    operations: record.operations as unknown as DrawingTransaction["operations"]
  };
}

function decodeKnownElements(value: unknown): readonly KnownDrawingElement[] {
  if (!Array.isArray(value) || value.length > MAX_PREVIEW_ELEMENTS) {
    throw new Error("Canvas peer drawing preview is invalid.");
  }
  const document = decodeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements: value
  });
  if (!document.elements.every(isKnownDrawingElement)) {
    throw new Error("Canvas peer drawing preview contains an opaque element.");
  }
  return document.elements;
}

function decodeNativeNodes(value: unknown): readonly NativeCanvasNode[] {
  if (!Array.isArray(value) || value.length > MAX_NATIVE_NODES) {
    throw new Error("Canvas peer native node batch is invalid.");
  }
  const ids = new Set<string>();
  return value.map((entry, index) => {
    const record = expectRecord(
      entry,
      `Canvas peer native node ${String(index)}`
    );
    const id = boundedString(record.id, 512, "native node id");
    if (ids.has(id)) {
      throw new Error("Canvas peer native node ids must be unique.");
    }
    ids.add(id);
    return { id, bounds: decodeRect(record.bounds, "native node bounds") };
  });
}

function decodeNativeSelection(value: unknown): NativeCanvasSelection {
  const record = expectRecord(value, "Canvas peer native selection");
  return {
    nodeIds: decodeIdArray(
      record.nodeIds,
      MAX_SELECTION_IDS,
      "native node selection"
    ),
    edgeIds: decodeIdArray(
      record.edgeIds,
      MAX_SELECTION_IDS,
      "native edge selection"
    )
  };
}

function decodeIdArray(
  value: unknown,
  maximum: number,
  label: string
): readonly string[] {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new Error(`Canvas peer ${label} is invalid.`);
  }
  const ids = value.map((id) => boundedString(id, 512, label));
  if (new Set(ids).size !== ids.length) {
    throw new Error(`Canvas peer ${label} ids must be unique.`);
  }
  return ids;
}

function decodeRect(value: unknown, label: string): Rect {
  const record = expectRecord(value, `Canvas peer ${label}`);
  const width = finiteNumber(record.width, `${label} width`);
  const height = finiteNumber(record.height, `${label} height`);
  if (width < 0 || height < 0) {
    throw new Error(`Canvas peer ${label} size is invalid.`);
  }
  return {
    x: finiteNumber(record.x, `${label} x`),
    y: finiteNumber(record.y, `${label} y`),
    width,
    height
  };
}

function decodeNullableId(value: unknown, label: string): string | null {
  return value === null ? null : boundedString(value, 512, label);
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Canvas peer ${label} is invalid.`);
  }
  return value;
}

function decodeContainer(value: unknown): NativeElementContainer | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = expectRecord(value, "Canvas peer ink container");
  if (record.kind !== "native") {
    throw new Error("Canvas peer ink container is invalid.");
  }
  return {
    kind: "native",
    id: boundedString(record.id, 512, "container id")
  };
}

function strokePresentation(element: StrokeElement): string {
  return JSON.stringify([element.plane, element.container ?? null]);
}

function nativeBoundsProjection(
  nodes: readonly NativeCanvasNode[]
): readonly NativeCanvasNode[] {
  return nodes.map((node) => ({
    id: node.id,
    bounds: { ...node.bounds }
  }));
}

function omitStrokeContainer(element: StrokeElement): StrokeElement {
  const { container, ...withoutContainer } = element;
  void container;
  return withoutContainer;
}

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function boundedString(value: unknown, maximum: number, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`Canvas peer ${label} is invalid.`);
  }
  return value;
}

function boundedInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  label: string
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(`Canvas peer ${label} is invalid.`);
  }
  return value;
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Canvas peer ${label} is invalid.`);
  }
  return value;
}

function isReliablePeerFrame(frame: CanvasPeerFrame): boolean {
  return frame.kind === "finish" ||
    frame.kind === "cancel" ||
    frame.kind === "drawing-transaction" ||
    frame.kind === "drawing-preview-cancel" ||
    frame.kind === "native-commit" ||
    frame.kind === "native-preview-cancel";
}
