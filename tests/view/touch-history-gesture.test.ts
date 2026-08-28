import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TouchHistoryGesture } from "../../src/view/touch-history-gesture";

describe("TouchHistoryGesture", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps one stationary two-finger tap to Undo and three-finger tap to Redo", () => {
    const harness = createHarness();

    tap(harness.surface, [1, 2]);
    tap(harness.surface, [3, 4, 5]);

    expect(harness.actions).toEqual(["undo", "redo"]);
  });

  it("repeats the matching history step while two or three fingers stay held", () => {
    const harness = createHarness();

    down(harness.surface, 1, 10, 10);
    down(harness.surface, 2, 30, 10);
    vi.advanceTimersByTime(419);
    expect(harness.actions).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(harness.actions).toEqual(["undo"]);
    vi.advanceTimersByTime(240);
    expect(harness.actions).toEqual(["undo", "undo", "undo"]);
    up(harness.surface, 1, 10, 10);
    up(harness.surface, 2, 30, 10);
    vi.advanceTimersByTime(500);
    expect(harness.actions).toEqual(["undo", "undo", "undo"]);

    down(harness.surface, 3, 10, 10);
    down(harness.surface, 4, 30, 10);
    down(harness.surface, 5, 50, 10);
    vi.advanceTimersByTime(420);
    expect(harness.actions.at(-1)).toBe("redo");
  });

  it("leaves moving touch chords to native Canvas navigation", () => {
    const harness = createHarness();
    const first = down(harness.surface, 1, 10, 10);
    const second = down(harness.surface, 2, 30, 10);
    const movement = move(harness.surface, 2, 60, 10);

    vi.advanceTimersByTime(1_000);
    up(harness.surface, 1, 10, 10);
    up(harness.surface, 2, 60, 10);

    expect(harness.actions).toEqual([]);
    expect(first.defaultPrevented).toBe(false);
    expect(second.defaultPrevented).toBe(false);
    expect(movement.defaultPrevented).toBe(false);
  });

  it("ignores Pencil, four-finger chords and excluded controls", () => {
    const pencil = createHarness();
    down(pencil.surface, 1, 10, 10, "pen");
    down(pencil.surface, 2, 30, 10, "pen");
    up(pencil.surface, 1, 10, 10, "pen");
    up(pencil.surface, 2, 30, 10, "pen");
    expect(pencil.actions).toEqual([]);

    const four = createHarness();
    tap(four.surface, [1, 2, 3, 4]);
    expect(four.actions).toEqual([]);

    const excluded = createHarness(true);
    tap(excluded.surface, [1, 2]);
    expect(excluded.actions).toEqual([]);
  });

  it("cancels hold timers and listeners on disposal", () => {
    const harness = createHarness();
    down(harness.surface, 1, 10, 10);
    down(harness.surface, 2, 30, 10);

    harness.gesture.dispose();
    vi.advanceTimersByTime(1_000);
    tap(harness.surface, [3, 4]);

    expect(harness.actions).toEqual([]);
  });
});

function createHarness(excluded = false) {
  const surface = new EventTarget();
  const actions: ("undo" | "redo")[] = [];
  const gesture = new TouchHistoryGesture({
    surface: surface as unknown as HTMLElement,
    isExcludedTarget: () => excluded,
    onAction: (action) => {
      actions.push(action);
      return true;
    }
  });
  return { surface, actions, gesture };
}

function tap(surface: EventTarget, pointerIds: readonly number[]): void {
  pointerIds.forEach((pointerId, index) => {
    down(surface, pointerId, 10 + index * 20, 10);
  });
  pointerIds.forEach((pointerId, index) => {
    up(surface, pointerId, 10 + index * 20, 10);
  });
}

function down(
  surface: EventTarget,
  pointerId: number,
  clientX: number,
  clientY: number,
  pointerType = "touch"
): PointerEvent {
  return dispatchPointer(
    surface,
    "pointerdown",
    pointerId,
    clientX,
    clientY,
    pointerType
  );
}

function move(
  surface: EventTarget,
  pointerId: number,
  clientX: number,
  clientY: number
): PointerEvent {
  return dispatchPointer(
    surface,
    "pointermove",
    pointerId,
    clientX,
    clientY,
    "touch"
  );
}

function up(
  surface: EventTarget,
  pointerId: number,
  clientX: number,
  clientY: number,
  pointerType = "touch"
): PointerEvent {
  return dispatchPointer(
    surface,
    "pointerup",
    pointerId,
    clientX,
    clientY,
    pointerType
  );
}

function dispatchPointer(
  surface: EventTarget,
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
  pointerType: string
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    clientX: { value: clientX },
    clientY: { value: clientY }
  });
  surface.dispatchEvent(event);
  return event as PointerEvent;
}
