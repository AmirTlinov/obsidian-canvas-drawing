import type { CanvasHistoryDirection } from "../host/index";

export interface TouchHistoryGestureOptions {
  readonly surface: HTMLElement;
  readonly onAction: (action: CanvasHistoryDirection) => boolean;
  readonly isExcludedTarget?: (target: EventTarget | null) => boolean;
}

type FingerCount = 2 | 3;

interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

interface TouchChord {
  fingerCount: FingerCount;
  pointerIds: Set<number>;
  starts: Map<number, TouchPoint>;
  startedAt: number;
  released: boolean;
  held: boolean;
}

const TAP_MAX_DURATION_MS = 260;
const HOLD_DELAY_MS = 420;
const HOLD_REPEAT_MS = 120;
const MOVEMENT_TOLERANCE_PX = 12;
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

/**
 * Recognizes the iPad drawing vocabulary while native Canvas keeps ownership
 * of ordinary finger navigation: two stationary fingers step Undo, three step
 * Redo, and a held chord repeats that same native-history action.
 */
export class TouchHistoryGesture {
  private readonly activeTouches = new Map<number, TouchPoint>();
  private chord: TouchChord | null = null;
  private holdTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private repeatTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private blocked = false;
  private disposed = false;

  constructor(private readonly options: TouchHistoryGestureOptions) {
    const { surface } = options;
    surface.addEventListener("pointerdown", this.onPointerDown, true);
    surface.addEventListener("pointermove", this.onPointerMove, true);
    surface.addEventListener("pointerup", this.onPointerUp, true);
    surface.addEventListener("pointercancel", this.onPointerCancel, true);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const { surface } = this.options;
    surface.removeEventListener("pointerdown", this.onPointerDown, true);
    surface.removeEventListener("pointermove", this.onPointerMove, true);
    surface.removeEventListener("pointerup", this.onPointerUp, true);
    surface.removeEventListener("pointercancel", this.onPointerCancel, true);
    this.clearTimers();
    this.activeTouches.clear();
    this.chord = null;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || this.disposed) {
      return;
    }
    if (this.activeTouches.size === 0) {
      this.blocked = false;
    }
    this.activeTouches.set(event.pointerId, pointFromEvent(event));
    if (
      isInteractiveTarget(event.target) ||
      this.options.isExcludedTarget?.(event.target) === true
    ) {
      this.blockCurrentSequence();
      return;
    }
    if (this.blocked) {
      return;
    }

    const touchCount = this.activeTouches.size;
    if (touchCount > 3) {
      this.blockCurrentSequence();
      return;
    }
    if (this.chord === null) {
      if (touchCount === 2 || touchCount === 3) {
        this.beginChord(touchCount);
      }
      return;
    }
    if (
      touchCount === 3 &&
      this.chord.fingerCount === 2 &&
      !this.chord.released &&
      !this.chord.held
    ) {
      this.beginChord(3);
      return;
    }
    if (!this.chord.pointerIds.has(event.pointerId)) {
      this.blockCurrentSequence();
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (
      event.pointerType !== "touch" ||
      !this.activeTouches.has(event.pointerId)
    ) {
      return;
    }
    this.activeTouches.set(event.pointerId, pointFromEvent(event));
    if (this.chord !== null && this.chordMoved(this.chord)) {
      this.blockCurrentSequence();
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (
      event.pointerType !== "touch" ||
      !this.activeTouches.has(event.pointerId)
    ) {
      return;
    }
    this.activeTouches.set(event.pointerId, pointFromEvent(event));
    if (this.chord !== null && this.chordMoved(this.chord)) {
      this.blockCurrentSequence();
    }
    this.activeTouches.delete(event.pointerId);

    const chord = this.chord;
    if (chord !== null) {
      chord.released = true;
      this.clearTimers();
      const chordFinished = [...chord.pointerIds].every(
        (pointerId) => !this.activeTouches.has(pointerId)
      );
      if (chordFinished) {
        this.chord = null;
        if (
          !this.blocked &&
          !chord.held &&
          Date.now() - chord.startedAt <= TAP_MAX_DURATION_MS
        ) {
          this.options.onAction(actionFor(chord.fingerCount));
        }
      }
    }
    this.resetFinishedSequence();
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (
      event.pointerType !== "touch" ||
      !this.activeTouches.has(event.pointerId)
    ) {
      return;
    }
    this.activeTouches.delete(event.pointerId);
    this.blockCurrentSequence();
    this.resetFinishedSequence();
  };

  private beginChord(fingerCount: FingerCount): void {
    this.clearTimers();
    const pointerIds = new Set(this.activeTouches.keys());
    this.chord = {
      fingerCount,
      pointerIds,
      starts: new Map(
        [...pointerIds].map((pointerId) => [
          pointerId,
          this.activeTouches.get(pointerId) ?? { x: 0, y: 0 }
        ])
      ),
      startedAt: Date.now(),
      released: false,
      held: false
    };
    const chord = this.chord;
    this.holdTimer = globalThis.setTimeout(() => {
      this.holdTimer = null;
      if (
        this.chord !== chord ||
        this.blocked ||
        chord.released ||
        this.chordMoved(chord) ||
        !this.chordIsDown(chord)
      ) {
        return;
      }
      chord.held = true;
      this.repeatAction(chord);
    }, HOLD_DELAY_MS);
  }

  private repeatAction(chord: TouchChord): void {
    if (
      this.chord !== chord ||
      this.blocked ||
      chord.released ||
      !this.chordIsDown(chord) ||
      !this.options.onAction(actionFor(chord.fingerCount))
    ) {
      return;
    }
    this.repeatTimer = globalThis.setTimeout(() => {
      this.repeatTimer = null;
      this.repeatAction(chord);
    }, HOLD_REPEAT_MS);
  }

  private chordMoved(chord: TouchChord): boolean {
    for (const pointerId of chord.pointerIds) {
      const start = chord.starts.get(pointerId);
      const current = this.activeTouches.get(pointerId);
      if (
        start !== undefined &&
        current !== undefined &&
        Math.hypot(current.x - start.x, current.y - start.y) >
          MOVEMENT_TOLERANCE_PX
      ) {
        return true;
      }
    }
    return false;
  }

  private chordIsDown(chord: TouchChord): boolean {
    return (
      this.activeTouches.size === chord.fingerCount &&
      [...chord.pointerIds].every((pointerId) =>
        this.activeTouches.has(pointerId)
      )
    );
  }

  private blockCurrentSequence(): void {
    this.blocked = true;
    this.chord = null;
    this.clearTimers();
  }

  private resetFinishedSequence(): void {
    if (this.activeTouches.size === 0) {
      this.blocked = false;
      this.chord = null;
      this.clearTimers();
    }
  }

  private clearTimers(): void {
    if (this.holdTimer !== null) {
      globalThis.clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    if (this.repeatTimer !== null) {
      globalThis.clearTimeout(this.repeatTimer);
      this.repeatTimer = null;
    }
  }
}

const actionFor = (fingerCount: FingerCount): CanvasHistoryDirection =>
  fingerCount === 2 ? "undo" : "redo";

const pointFromEvent = (event: PointerEvent): TouchPoint => ({
  x: event.clientX,
  y: event.clientY
});

const isInteractiveTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element>;
  return (
    typeof element.closest === "function" &&
    element.closest(INTERACTIVE_TARGET_SELECTOR) !== null
  );
};
