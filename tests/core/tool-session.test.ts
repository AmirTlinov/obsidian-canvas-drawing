import { describe, expect, it, vi } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  createBoundsShapeElement,
  type BoundsShapeKind
} from "../../src/core/index";
import { selectionBounds } from "../../src/view/selection";
import { SnapEngine } from "../../src/view/snap-engine";
import { ToolSession } from "../../src/view/tool-session";
import { svg } from "./fixtures";

import type {
  ConnectorElement,
  DrawingDocument,
  DrawingOperation,
  ShapeElement,
  StrokeElement
} from "../../src/core/index";
import type {
  ToolPointerInput,
  ToolSessionOptions
} from "../../src/view/tool-session";
import type { LiveStrokeGesture } from "../../src/view/live-stroke";

class FakeSurface {
  private readonly listeners = new Map<
    string,
    Set<EventListenerOrEventListenerObject>
  >();
  private readonly captures = new Set<number>();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject
  ): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: object): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") {
        listener(event as Event);
      } else {
        listener.handleEvent(event as Event);
      }
    }
  }

  setPointerCapture(pointerId: number): void {
    this.captures.add(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.losePointerCapture(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.captures.has(pointerId);
  }

  losePointerCapture(
    pointerId: number,
    event: Partial<PointerEvent> = {}
  ): void {
    if (!this.captures.delete(pointerId)) {
      return;
    }
    this.dispatch("lostpointercapture", {
      pointerId,
      buttons: 0,
      ...event
    });
  }

  focus(): void {}
}

const pointer = (
  x: number,
  y: number,
  overrides: Partial<ToolPointerInput> = {}
): ToolPointerInput => ({
  pointerId: 1,
  client: { x, y },
  primaryButton: true,
  ...overrides
});

const shapeElement = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number
): ShapeElement => ({
  id,
  type: "shape",
  shape: "rectangle",
  plane: "foreground",
  zIndex: 0,
  style: DEFAULT_ELEMENT_STYLE,
  geometry: {
    kind: "shape",
    bounds: { x, y, width, height },
    rotation: 0,
    cornerRadius: 0
  }
});

const createHarness = (
  document: DrawingDocument,
  canEdit: () => boolean = () => true,
  snapPoint?: ToolSessionOptions["snapPoint"],
  options: Partial<Pick<
    ToolSessionOptions,
    | "captureEmptySelection"
    | "drawingPointerMode"
    | "getNativeConnectionHandle"
    | "getLabelPaintInsets"
    | "getNativeNodeTarget"
    | "getPersistedDocument"
    | "hasNativeSelection"
    | "hitNativeTarget"
    | "isCanvasChromeTarget"
    | "isNativeCanvasTarget"
    | "onCommit"
    | "onActiveResizeCursor"
    | "onEditLabel"
    | "onResizeBoundaryHover"
    | "worldUnitsPerScreenPixel"
  >> = {}
) => {
  const commits: (readonly DrawingOperation[])[] = [];
  const previews: ToolSessionOptions["onPreview"] extends (
    preview: infer Preview
  ) => void
    ? Preview[]
    : never = [];
  const selections: (readonly string[])[] = [];
  const selectionModes: string[] = [];
  const toolChanges: (string | null)[] = [];
  const liveStrokes: LiveStrokeGesture[] = [];
  let nextId = 1;
  const surface = new FakeSurface();
  const session = new ToolSession({
    surface: surface as unknown as HTMLElement,
    getDocument: () => document,
    clientToWorld: (point) => point,
    onCommit: (operations) => {
      commits.push(operations);
      return true;
    },
    onPreview: (preview) => previews.push(preview),
    onSelectionChange: (ids, mode) => {
      selections.push(ids);
      selectionModes.push(mode);
    },
    onToolChange: (tool) => toolChanges.push(tool),
    onLiveStroke: (stroke) => liveStrokes.push(stroke),
    canEdit,
    ...options,
    ...(snapPoint === undefined ? {} : { snapPoint }),
    createId: (kind) => `draw:${kind}:${String(nextId++)}`
  });
  return {
    session,
    surface,
    commits,
    previews,
    selections,
    selectionModes,
    toolChanges,
    liveStrokes
  };
};

const domPointer = (
  target: object,
  overrides: Partial<PointerEvent> = {}
): PointerEvent =>
  ({
    pointerId: 7,
    clientX: 10,
    clientY: 20,
    pointerType: "mouse",
    pressure: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    button: 0,
    isPrimary: true,
    detail: 1,
    target,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    stopImmediatePropagation: () => undefined,
    ...overrides
  }) as PointerEvent;

const targetElement = (tagName: string): EventTarget =>
  ({
    tagName: tagName.toUpperCase(),
    isContentEditable: false,
    closest: (selector: string) =>
      selector
        .split(",")
        .some((part) => part.trim().toLowerCase() === tagName.toLowerCase())
        ? {}
        : null
  }) as unknown as EventTarget;

const resizeTarget = (
  kind: "drawing" | "native" | "selection",
  handle: string,
  id?: string
): EventTarget => {
  const attributes = new Map<string, string>([
    ["data-selection-resize-hit", "true"],
    ["data-resize-kind", kind],
    ["data-resize-handle", handle],
    ...(id === undefined ? [] : [["data-resize-id", id] as const])
  ]);
  const hit = {
    getAttribute: (name: string) => attributes.get(name) ?? null
  };
  return {
    tagName: "PATH",
    isContentEditable: false,
    closest: (selector: string) =>
      selector.includes("data-selection-resize-hit") ? hit : null
  } as unknown as EventTarget;
};

describe("ToolSession", () => {
  it("commits a rectangle drag as one absolute create operation", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");

    expect(harness.session.pointerDown(pointer(100, 80))).toBe(true);
    expect(harness.session.pointerMove(pointer(20, 10))).toBe(true);
    expect(harness.session.pointerUp(pointer(20, 10))).toBe(true);

    expect(harness.commits).toHaveLength(1);
    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_shape");
    if (operation?.type !== "create_shape") {
      throw new Error("expected create_shape");
    }
    expect(operation.element.geometry).toEqual({
      kind: "shape",
      bounds: { x: 20, y: 10, width: 80, height: 70 },
      rotation: 0,
      cornerRadius: 0
    });
    expect(harness.previews.at(-1)).toBeNull();
  });

  it.each([
    ["ellipse", { innerRadius: 0.5, rings: 0 }],
    ["diamond", { waist: 0.5, cornerRadius: 0 }],
    [
      "triangle",
      {
        vertices: [
          { x: 0.5, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 }
        ],
        cornerRadius: 0
      }
    ],
    ["hexagon", { inset: 0.25, sides: 6, cornerRadius: 0 }],
    [
      "parallelogram",
      { skew: 0.2, verticalSkew: 0, cornerRadius: 0 }
    ],
    ["cylinder", { capRatio: 0.25, levels: 0 }],
    ["cycle", { gapAngle: 15, direction: "clockwise" }]
  ] as const satisfies readonly (readonly [
    BoundsShapeKind,
    Readonly<Record<string, unknown>>
  ])[])(
    "creates the %s silhouette through the generic bounds-shape gesture",
    (shape, parameters) => {
      const harness = createHarness({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: []
      });
      harness.session.setTool(shape);

      harness.session.pointerDown(pointer(10, 20));
      harness.session.pointerMove(pointer(130, 100));
      harness.session.pointerUp(pointer(130, 100));

      expect(harness.commits[0]?.[0]).toMatchObject({
        type: "create_shape",
        element: {
          type: "shape",
          shape,
          geometry: {
            kind: "shape",
            bounds: { x: 10, y: 20, width: 120, height: 80 },
            ...parameters
          }
        }
      });
    }
  );

  it.each([
    ["axis", { tickStep: 40 }],
    [
      "wave",
      {
        cycles: 3,
        phase: 0,
        details: [
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 }
        ]
      }
    ],
    [
      "arc",
      { startAngle: 210, sweepAngle: 240, innerRadius: 0.5, rings: 0 }
    ],
    [
      "brace",
      {
        variant: "curly",
        orientation: "vertical",
        depth: 0.65,
        center: 0.5
      }
    ]
  ] as const)(
    "creates the scientific %s tool as one ordinary shape transaction",
    (shape, parameters) => {
      const harness = createHarness({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: []
      });
      harness.session.setTool(shape);

      harness.session.pointerDown(pointer(10, 20));
      harness.session.pointerMove(pointer(310, 120));
      harness.session.pointerUp(pointer(310, 120));

      expect(harness.commits[0]?.[0]).toMatchObject({
        type: "create_shape",
        element: {
          type: "shape",
          shape,
          geometry: {
            kind: "shape",
            bounds: { x: 10, y: 20, width: 300, height: 100 },
            ...parameters
          }
        }
      });
    }
  );

  it("retains stylus pressure and marker identity without gesture deltas", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("marker");
    harness.session.pointerDown(
      pointer(10, 20, { pointerType: "pen", pressure: 0.25 })
    );
    harness.session.pointerMove(
      pointer(20, 30, { pointerType: "pen", pressure: 0.8 })
    );
    harness.session.pointerUp(
      pointer(30, 40, { pointerType: "pen", pressure: 0.6 })
    );

    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_stroke");
    if (operation?.type !== "create_stroke") {
      throw new Error("expected create_stroke");
    }
    expect(operation.element.brush).toBe("marker");
    expect(operation.element.style.opacity).toBe(0.35);
    expect(operation.element.geometry.points).toEqual([
      { x: 10, y: 20, pressure: 0.25 },
      { x: 20, y: 30, pressure: 0.8 },
      { x: 30, y: 40, pressure: 0.6 }
    ]);
  });

  it("keeps touch with native Canvas in pencil-primary mode", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      { drawingPointerMode: "pen-or-mouse" }
    );
    harness.session.setTool("pen");

    expect(
      harness.session.pointerDown(
        pointer(10, 20, { pointerType: "touch" })
      )
    ).toBe(false);
    expect(
      harness.session.pointerDown(
        pointer(10, 20, { pointerType: "pen", pressure: 0.4 })
      )
    ).toBe(true);
  });

  it("cancels peer ink when the Canvas rejects the final stroke", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      { onCommit: () => false }
    );
    harness.session.setTool("pen");

    harness.session.pointerDown(pointer(10, 20));
    harness.session.pointerMove(pointer(30, 40));
    harness.session.pointerUp(pointer(30, 40));

    expect(harness.commits).toEqual([]);
    expect(harness.liveStrokes.at(-1)).toEqual({
      phase: "cancel",
      id: "draw:pen:1"
    });
    expect(harness.session.selection).toEqual([]);
  });

  it("previews predicted Pencil points but persists only real coalesced samples", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      { drawingPointerMode: "pen-or-mouse" }
    );
    const target = targetElement("div");
    harness.session.setTool("pen");
    harness.surface.dispatch(
      "pointerdown",
      domPointer(target, {
        pointerType: "pen",
        clientX: 0,
        clientY: 0,
        pressure: 0.2
      })
    );
    const sample = (x: number, pressure: number): PointerEvent =>
      domPointer(target, {
        pointerType: "pen",
        clientX: x,
        clientY: 0,
        pressure
      });
    harness.surface.dispatch(
      "pointermove",
      domPointer(target, {
        pointerType: "pen",
        clientX: 30,
        clientY: 0,
        pressure: 0.7,
        getCoalescedEvents: () => [sample(10, 0.3), sample(20, 0.5)],
        getPredictedEvents: () => [sample(40, 0.8), sample(50, 0.9)]
      })
    );

    const preview = harness.previews.at(-1);
    const previewStroke = preview?.elements?.[0];
    expect(previewStroke?.type).toBe("stroke");
    if (previewStroke?.type !== "stroke") {
      throw new Error("expected stroke preview");
    }
    expect(previewStroke.geometry.points.map((point) => point.x)).toEqual([
      0, 10, 20, 30, 40, 50
    ]);
    const liveActive = harness.liveStrokes
      .filter((stroke) => stroke.phase === "active")
      .at(-1);
    expect(
      harness.liveStrokes.filter((stroke) => stroke.phase === "active")
    ).toHaveLength(2);
    expect(liveActive?.phase).toBe("active");
    if (liveActive?.phase !== "active") {
      throw new Error("expected active live stroke");
    }
    expect(liveActive.element.geometry.points.map((point) => point.x)).toEqual([
      0, 10, 20, 30
    ]);

    harness.surface.dispatch(
      "pointerup",
      domPointer(target, {
        pointerType: "pen",
        clientX: 30,
        clientY: 0,
        pressure: 0.7
      })
    );
    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_stroke");
    if (operation?.type !== "create_stroke") {
      throw new Error("expected persisted stroke");
    }
    expect(operation.element.geometry.points.map((point) => point.x)).toEqual([
      0, 10, 20, 30
    ]);
    expect(harness.liveStrokes.at(-1)).toMatchObject({
      phase: "finish",
      element: { id: operation.element.id }
    });
    expect(harness.session.selection).toEqual([]);
  });

  it("discards samples repeated by overlapping Pencil coalesced batches", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      { drawingPointerMode: "pen-or-mouse" }
    );
    const target = targetElement("div");
    const sample = (
      x: number,
      pressure: number,
      timeStamp: number
    ): PointerEvent => domPointer(target, {
      pointerType: "pen",
      clientX: x,
      clientY: 0,
      pressure,
      timeStamp
    });
    harness.session.setTool("pen");
    harness.surface.dispatch(
      "pointerdown",
      sample(0, 0.2, 100)
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(target, {
        pointerType: "pen",
        clientX: 20,
        clientY: 0,
        pressure: 0.5,
        timeStamp: 120,
        getCoalescedEvents: () => [
          sample(10, 0.3, 110),
          sample(20, 0.5, 120)
        ]
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(target, {
        pointerType: "pen",
        clientX: 30,
        clientY: 0,
        pressure: 0.7,
        timeStamp: 130,
        getCoalescedEvents: () => [
          sample(10, 0.3, 110),
          sample(20, 0.5, 120),
          sample(30, 0.7, 130)
        ]
      })
    );
    harness.surface.dispatch("pointerup", sample(30, 0.7, 140));

    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_stroke");
    if (operation?.type !== "create_stroke") {
      throw new Error("expected persisted stroke");
    }
    expect(operation.element.geometry.points.map((point) => point.x)).toEqual([
      0, 10, 20, 30
    ]);
  });

  it("duplicates a multi-selection as one set and restores the hovered card owner", () => {
    const card = {
      id: "native:card",
      bounds: { x: 0, y: 0, width: 400, height: 300 }
    };
    const first = {
      ...shapeElement("draw:first", 20, 20, 80, 60),
      groupId: "group:pair",
      container: { kind: "native" as const, id: card.id }
    };
    const second = {
      ...shapeElement("draw:second", 140, 20, 80, 60),
      groupId: "group:pair",
      container: { kind: "native" as const, id: card.id }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [first, second] },
      () => true,
      undefined,
      { hitNativeTarget: () => card }
    );
    harness.session.setSelection([first.id, second.id]);

    harness.session.pointerDown(pointer(40, 40, { duplicateKey: true }));
    harness.session.pointerMove(pointer(60, 60, { duplicateKey: true }));
    harness.session.pointerUp(pointer(60, 60, { duplicateKey: true }));

    const operations = harness.commits[0] ?? [];
    const creates = operations.filter(
      (operation) => operation.type === "create_shape"
    );
    const placements = operations.filter(
      (operation) => operation.type === "set_container"
    );
    expect(creates).toHaveLength(2);
    expect(placements).toHaveLength(2);
    expect(
      new Set(
        creates.map((operation) => operation.element.groupId)
      ).size
    ).toBe(1);
    expect(placements).toEqual(
      expect.arrayContaining(
        creates.map((operation) => ({
          type: "set_container",
          id: operation.element.id,
          container: { kind: "native", id: card.id }
        }))
      )
    );
    expect(new Set(harness.session.selection)).toEqual(
      new Set(creates.map((operation) => operation.element.id))
    );
  });

  it("moves a selected element through absolute set_geometry", () => {
    const shape: ShapeElement = {
      id: "draw:shape",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 10, y: 10, width: 100, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [shape]
    });

    harness.session.pointerDown(pointer(50, 40));
    harness.session.pointerMove(pointer(80, 65));
    harness.session.pointerUp(pointer(80, 65));

    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]).toEqual([
      {
        type: "set_geometry",
        id: "draw:shape",
        geometry: {
          kind: "shape",
          bounds: { x: 40, y: 35, width: 100, height: 80 },
          rotation: 0,
          cornerRadius: 0
        }
      }
    ]);
  });

  it("treats a drawing group as one object until the user enters it", () => {
    const first = {
      ...shapeElement("draw:group-first", 10, 10, 80, 60),
      groupId: "group:mechanism"
    };
    const second = {
      ...shapeElement("draw:group-second", 130, 10, 80, 60),
      groupId: "group:mechanism"
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [first, second]
    });

    expect(harness.session.pointerDown(pointer(40, 40))).toBe(true);
    expect(new Set(harness.session.selection)).toEqual(
      new Set([first.id, second.id])
    );
    harness.session.pointerMove(pointer(60, 70));
    harness.session.pointerUp(pointer(60, 70));

    expect(harness.commits[0]).toEqual([
      {
        type: "set_geometry",
        id: first.id,
        geometry: {
          ...first.geometry,
          bounds: { x: 30, y: 40, width: 80, height: 60 }
        }
      },
      {
        type: "set_geometry",
        id: second.id,
        geometry: {
          ...second.geometry,
          bounds: { x: 150, y: 40, width: 80, height: 60 }
        }
      }
    ]);

    expect(harness.session.enterSelectedGroup()).toBe(true);
    expect(harness.session.activeGroup).toBe("group:mechanism");
    expect(harness.session.selection).toEqual([first.id]);

    expect(harness.session.pointerDown(pointer(160, 40))).toBe(true);
    expect(harness.session.selection).toEqual([second.id]);
    expect(harness.session.pointerUp(pointer(160, 40))).toBe(true);

    expect(harness.session.exitActiveGroup()).toBe(true);
    expect(harness.session.activeGroup).toBeNull();
    expect(new Set(harness.session.selection)).toEqual(
      new Set([first.id, second.id])
    );
  });

  it("uses the first double-click to enter a group and the next to edit its member", () => {
    const first = {
      ...shapeElement("draw:double-first", 10, 10, 80, 60),
      groupId: "group:double",
      label: "A"
    };
    const second = {
      ...shapeElement("draw:double-second", 130, 10, 80, 60),
      groupId: "group:double",
      label: "B"
    };
    const edits = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [first, second] },
      () => true,
      undefined,
      { onEditLabel: edits }
    );
    const event = {
      clientX: 40,
      clientY: 40,
      target: targetElement("div"),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn()
    };

    harness.surface.dispatch("dblclick", event);
    expect(harness.session.activeGroup).toBe("group:double");
    expect(harness.session.selection).toEqual([first.id]);
    expect(edits).not.toHaveBeenCalled();

    harness.surface.dispatch("dblclick", event);
    expect(edits).toHaveBeenCalledOnce();
    expect(edits).toHaveBeenCalledWith(first.id);
  });

  it("reserves label movement for a member after entering its group", () => {
    const first = {
      ...shapeElement("draw:group-label", 0, 0, 100, 80),
      groupId: "group:labels",
      label: "A"
    };
    const second = {
      ...shapeElement("draw:group-peer", 140, 0, 100, 80),
      groupId: "group:labels",
      label: "B"
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [first, second] },
      () => true,
      undefined,
      {
        getLabelPaintInsets: () => ({
          left: 20,
          right: 20,
          top: 12,
          bottom: 12
        })
      }
    );

    harness.session.pointerDown(pointer(50, 40));
    harness.session.pointerMove(pointer(60, 50));
    harness.session.pointerUp(pointer(60, 50));
    expect(harness.commits[0]?.map((operation) => operation.type)).toEqual([
      "set_geometry",
      "set_geometry"
    ]);

    expect(harness.session.enterSelectedGroup()).toBe(true);
    harness.session.pointerDown(pointer(50, 40));
    harness.session.pointerMove(pointer(70, 55));
    harness.session.pointerUp(pointer(70, 55));
    expect(harness.commits[1]).toEqual([
      {
        type: "set_label_position",
        id: first.id,
        position: { x: 0.7, y: 0.6875 }
      }
    ]);
  });

  it("drags a shape label within its bounds without moving the shape", () => {
    const shape = {
      ...shapeElement("draw:label", 0, 0, 200, 100),
      label: "Frame"
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      {
        getLabelPaintInsets: () => ({
          left: 30,
          right: 40,
          top: 12,
          bottom: 12
        })
      }
    );

    expect(harness.session.pointerDown(pointer(100, 50))).toBe(true);
    expect(harness.session.pointerMove(pointer(180, 80))).toBe(true);
    expect(harness.previews.at(-1)).toMatchObject({
      elements: [
        {
          id: shape.id,
          geometry: shape.geometry,
          labelPosition: { y: 0.8 }
        }
      ]
    });
    expect(harness.session.pointerUp(pointer(180, 80))).toBe(true);

    expect(harness.commits).toHaveLength(1);
    const operation = harness.commits[0]?.[0];
    expect(operation).toMatchObject({
      type: "set_label_position",
      id: shape.id,
      position: { y: 0.8 }
    });
    if (operation?.type !== "set_label_position") {
      throw new Error("label drag did not emit its own operation");
    }
    expect(operation.position).toEqual({ x: 0.8, y: 0.8 });
    expect(harness.commits[0]).not.toContainEqual(
      expect.objectContaining({ type: "set_geometry" })
    );
  });

  it("keeps the grabbed point under the pointer for the whole label drag", () => {
    const shape = {
      ...shapeElement("draw:label-grab", 0, 0, 200, 100),
      label: "Frame"
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [shape] },
      () => true,
      undefined,
      {
        getLabelPaintInsets: () => ({
          left: 30,
          right: 30,
          top: 12,
          bottom: 12
        })
      }
    );

    expect(harness.session.pointerDown(pointer(120, 50))).toBe(true);
    expect(harness.session.pointerMove(pointer(140, 70))).toBe(true);
    expect(harness.previews.at(-1)).toMatchObject({
      elements: [{ id: shape.id, labelPosition: { x: 0.6, y: 0.7 } }]
    });
    expect(harness.session.pointerUp(pointer(140, 70))).toBe(true);
    expect(harness.commits[0]).toEqual([
      {
        type: "set_label_position",
        id: shape.id,
        position: { x: 0.6, y: 0.7 }
      }
    ]);
  });

  it("magnetizes a nearby label to the exact center at screen distance", () => {
    const shape = {
      ...shapeElement("draw:label-center", 0, 0, 200, 100),
      label: "Frame",
      labelPosition: { x: 0.25, y: 0.5 }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [shape] },
      () => true,
      undefined,
      {
        getLabelPaintInsets: () => ({
          left: 30,
          right: 30,
          top: 12,
          bottom: 12
        }),
        worldUnitsPerScreenPixel: () => 2
      }
    );

    expect(harness.session.pointerDown(pointer(50, 50))).toBe(true);
    expect(harness.session.pointerMove(pointer(115, 55))).toBe(true);
    const preview = harness.previews.at(-1)?.elements?.[0];
    expect(preview?.id).toBe(shape.id);
    expect(preview).not.toHaveProperty("labelPosition");
    expect(harness.session.pointerUp(pointer(115, 55))).toBe(true);
    expect(harness.commits[0]).toEqual([
      {
        type: "set_label_position",
        id: shape.id,
        position: null
      }
    ]);
  });

  it("moves the shape when the pointer is outside the visible label", () => {
    const shape = {
      ...shapeElement("draw:label-hit", 0, 0, 200, 100),
      label: "wewewewew"
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [shape] },
      () => true,
      undefined,
      {
        getLabelPaintInsets: () => ({
          left: 30,
          right: 30,
          top: 12,
          bottom: 12
        })
      }
    );

    expect(harness.session.pointerDown(pointer(150, 50))).toBe(true);
    expect(harness.session.pointerMove(pointer(160, 60))).toBe(true);
    expect(harness.session.pointerUp(pointer(160, 60))).toBe(true);
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: shape.id,
      geometry: { bounds: { x: 10, y: 10 } }
    });
  });

  it("attaches on card hover and detaches by dragging back outside", () => {
    const loose: ShapeElement = {
      ...shapeElement("draw:loose", 10, 10, 80, 60)
    };
    const card = {
      id: "native:card",
      bounds: { x: 200, y: 200, width: 240, height: 160 }
    };
    const hitNativeTarget = (point: { readonly x: number; readonly y: number }) =>
      point.x >= card.bounds.x &&
      point.x <= card.bounds.x + card.bounds.width &&
      point.y >= card.bounds.y &&
      point.y <= card.bounds.y + card.bounds.height
        ? card
        : null;
    const attach = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [loose] },
      () => true,
      undefined,
      { hitNativeTarget }
    );

    attach.session.pointerDown(pointer(40, 40));
    attach.session.pointerMove(pointer(250, 250));
    expect(attach.previews.at(-1)).toMatchObject({
      containerHighlight: card.bounds,
      elements: [
        {
          id: loose.id,
          container: { kind: "native", id: card.id }
        }
      ]
    });
    attach.session.pointerUp(pointer(250, 250));
    expect(attach.commits[0]).toEqual([
      {
        type: "set_geometry",
        id: loose.id,
        geometry: {
          kind: "shape",
          bounds: { x: 220, y: 220, width: 80, height: 60 },
          rotation: 0,
          cornerRadius: 0
        }
      },
      {
        type: "set_container",
        id: loose.id,
        container: { kind: "native", id: card.id }
      }
    ]);

    const contained = {
      ...shapeElement("draw:inside", 220, 220, 80, 60),
      container: { kind: "native" as const, id: card.id }
    };
    const detach = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [contained] },
      () => true,
      undefined,
      { hitNativeTarget }
    );
    detach.session.pointerDown(pointer(250, 250));
    detach.session.pointerMove(pointer(500, 250));
    detach.session.pointerUp(pointer(500, 250));
    expect(detach.commits[0]).toEqual([
      {
        type: "set_geometry",
        id: contained.id,
        geometry: {
          kind: "shape",
          bounds: { x: 470, y: 220, width: 80, height: 60 },
          rotation: 0,
          cornerRadius: 0
        }
      },
      { type: "set_container", id: contained.id, container: null }
    ]);
  });

  it("creates directly into the hovered native card", () => {
    const card = {
      id: "native:card",
      bounds: { x: 0, y: 0, width: 300, height: 200 }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      { hitNativeTarget: () => card }
    );
    harness.session.setTool("rectangle");

    harness.session.pointerDown(pointer(20, 30));
    harness.session.pointerMove(pointer(140, 110));
    harness.session.pointerUp(pointer(140, 110));

    expect(harness.commits[0]).toEqual([
      expect.objectContaining({ type: "create_shape" }),
      {
        type: "set_container",
        id: "draw:rectangle:1",
        container: { kind: "native", id: card.id }
      }
    ]);
  });

  it.each([
    { name: "Ctrl", input: { duplicateKey: true } },
    { name: "Option", input: { duplicateKey: true } }
  ])("duplicates a selection during $name-drag without moving the original", ({ input }) => {
    const original = shapeElement("draw:original", 10, 10, 100, 80);
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [original]
    });

    harness.session.pointerDown(pointer(50, 40, input));
    harness.session.pointerMove(pointer(80, 70, input));
    harness.session.pointerUp(pointer(80, 70, input));

    const operations = harness.commits[0] ?? [];
    expect(operations).toHaveLength(1);
    const create = operations[0];
    expect(create?.type).toBe("create_shape");
    if (create?.type !== "create_shape") {
      throw new Error("Expected duplicate create_shape");
    }
    expect(create.element.id).not.toBe(original.id);
    expect(create.element.geometry).toMatchObject({
      bounds: { x: 40, y: 40, width: 100, height: 80 }
    });
    expect(harness.session.selection).toEqual([create.element.id]);
    expect(operations).not.toContainEqual(
      expect.objectContaining({ type: "set_geometry", id: original.id })
    );
  });

  it.each([
    { name: "Ctrl", modifier: { ctrlKey: true } },
    { name: "Option", modifier: { altKey: true } }
  ])("parses native $name-drag duplication from pointer events", ({ modifier }) => {
    const original = shapeElement("draw:original", 10, 10, 100, 80);
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [original]
    });
    const target = targetElement("div");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(target, {
        clientX: 50,
        clientY: 40,
        buttons: 1,
        ...modifier
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(target, {
        clientX: 80,
        clientY: 70,
        buttons: 1,
        ...modifier
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(target, {
        clientX: 80,
        clientY: 70,
        buttons: 0,
        ...modifier
      })
    );

    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "create_shape",
      element: {
        geometry: {
          bounds: { x: 40, y: 40, width: 100, height: 80 }
        }
      }
    });
    expect(harness.commits[0]).not.toContainEqual(
      expect.objectContaining({ type: "set_geometry", id: original.id })
    );
  });

  it("suppresses only the context menu produced by a captured Ctrl-drag", () => {
    const original = shapeElement("draw:original", 10, 10, 100, 80);
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [original]
    });
    const target = targetElement("div");
    harness.surface.dispatch(
      "pointerdown",
      domPointer(target, {
        clientX: 50,
        clientY: 40,
        buttons: 1,
        ctrlKey: true
      })
    );

    const preventDuplicateMenu = vi.fn();
    const stopDuplicateMenu = vi.fn();
    const stopImmediateDuplicateMenu = vi.fn();
    harness.surface.dispatch("contextmenu", {
      clientX: 50,
      clientY: 40,
      preventDefault: preventDuplicateMenu,
      stopPropagation: stopDuplicateMenu,
      stopImmediatePropagation: stopImmediateDuplicateMenu
    });
    expect(preventDuplicateMenu).toHaveBeenCalledOnce();
    expect(stopDuplicateMenu).toHaveBeenCalledOnce();
    expect(stopImmediateDuplicateMenu).toHaveBeenCalledOnce();

    const preventOrdinaryMenu = vi.fn();
    harness.surface.dispatch("contextmenu", {
      clientX: 50,
      clientY: 40,
      preventDefault: preventOrdinaryMenu,
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn()
    });
    expect(preventOrdinaryMenu).not.toHaveBeenCalled();
  });

  it("moves scientific parameters directly instead of snapping their handles", () => {
    const axis = createBoundsShapeElement(
      {
        id: "draw:axis",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "axis",
      { x: 0, y: 0, width: 200, height: 100 }
    );
    const snapPoint = vi.fn(() => ({
      point: { x: 10, y: 10 },
      guides: []
    }));
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [axis] },
      () => true,
      snapPoint
    );
    harness.session.setSelection([axis.id]);

    expect(harness.session.pointerDown(pointer(40, 100))).toBe(true);
    expect(harness.session.pointerMove(pointer(25, 100))).toBe(true);
    expect(harness.session.pointerUp(pointer(25, 100))).toBe(true);

    expect(snapPoint).not.toHaveBeenCalled();
    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: axis.id,
          geometry: { ...axis.geometry, tickStep: 25 }
        }
      ]
    ]);
  });

  it("commits an ordinary shape control as one exact geometry change", () => {
    const rectangle = createBoundsShapeElement(
      {
        id: "draw:smart-rectangle",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "rectangle",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const snapPoint = vi.fn(() => ({
      point: { x: 10, y: 10 },
      guides: []
    }));
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [rectangle] },
      () => true,
      snapPoint
    );
    harness.session.setSelection([rectangle.id]);

    expect(harness.session.pointerDown(pointer(8, 8))).toBe(true);
    expect(harness.session.pointerMove(pointer(28.4, 28.4))).toBe(true);
    expect(harness.session.pointerUp(pointer(28.4, 28.4))).toBe(true);

    expect(snapPoint).not.toHaveBeenCalled();
    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: rectangle.id,
          geometry: { ...rectangle.geometry, cornerRadius: 0.3 }
        }
      ]
    ]);
  });

  it("curves a selected connector from its root control in one set_geometry", () => {
    const display: ConnectorElement = {
      id: "draw:arrow",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 1,
      style: { ...DEFAULT_ELEMENT_STYLE, markerEnd: "arrow" },
      geometry: {
        kind: "connector",
        start: {
          point: { x: 0, y: 100 },
          binding: {
            target: { kind: "native", id: "native:a" },
            anchor: "right"
          }
        },
        end: {
          point: { x: 200, y: 100 },
          binding: {
            target: { kind: "native", id: "native:b" },
            anchor: "left"
          }
        },
        waypoints: []
      }
    };
    const persisted: ConnectorElement = {
      ...display,
      geometry: {
        ...display.geometry,
        start: { ...display.geometry.start, point: { x: 10, y: 20 } },
        end: { ...display.geometry.end, point: { x: 30, y: 40 } }
      }
    };
    const persistedDocument: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [persisted]
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [display] },
      () => true,
      undefined,
      { getPersistedDocument: () => persistedDocument }
    );
    harness.session.setSelection([display.id]);

    expect(harness.session.pointerDown(pointer(100, 100))).toBe(true);
    expect(harness.session.pointerMove(pointer(100, 140))).toBe(true);
    expect(harness.session.pointerUp(pointer(100, 140))).toBe(true);

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: display.id,
          geometry: {
            ...persisted.geometry,
            curve: {
              kind: "multiscale",
              controls: [{ level: 1, index: 1, amplitude: 40 }]
            }
          }
        }
      ]
    ]);
    expect(harness.previews.at(-2)?.elements?.[0]).toMatchObject({
      id: display.id,
      geometry: {
        start: { point: { x: 0, y: 100 } },
        end: { point: { x: 200, y: 100 } },
        curve: {
          kind: "multiscale",
          controls: [{ level: 1, index: 1, amplitude: 40 }]
        }
      }
    });
    expect(harness.previews.at(-1)).toBeNull();
  });

  it("straightens a curved connector when its last control returns to the chord", () => {
    const curved: ConnectorElement = {
      id: "draw:arc",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "connector",
        start: { point: { x: 0, y: 100 } },
        end: { point: { x: 200, y: 100 } },
        waypoints: [],
        curve: {
          kind: "multiscale",
          controls: [{ level: 1, index: 1, amplitude: 40 }]
        }
      }
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [curved]
    });
    harness.session.setSelection([curved.id]);

    harness.session.pointerDown(pointer(100, 140));
    harness.session.pointerMove(pointer(100, 100));
    harness.session.pointerUp(pointer(100, 100));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: curved.id,
          geometry: {
            kind: "connector",
            start: curved.geometry.start,
            end: curved.geometry.end,
            waypoints: []
          }
        }
      ]
    ]);
  });

  it("resizes a rotated shape in its own axes and keeps the opposite edge fixed", () => {
    const shape: ShapeElement = {
      id: "draw:rotated",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 100, height: 50 },
        rotation: 90,
        cornerRadius: 0
      }
    };
    const hovers = vi.fn();
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      { onResizeBoundaryHover: hovers }
    );
    harness.session.setSelection([shape.id]);

    expect(harness.session.pointerMove(pointer(50, 75))).toBe(false);
    expect(hovers).toHaveBeenLastCalledWith({
      kind: "drawing",
      id: shape.id,
      handle: "east",
      cursor: "ns-resize"
    });
    expect(harness.session.pointerDown(pointer(50, 75))).toBe(true);
    harness.session.pointerMove(pointer(50, 95));
    harness.session.pointerUp(pointer(50, 95));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: shape.id,
          geometry: {
            kind: "shape",
            bounds: { x: -10, y: 10, width: 120, height: 50 },
            rotation: 90,
            cornerRadius: 0
          }
        }
      ]
    ]);
  });

  it("reveals and drags the outer silhouette while native selection owns chrome", () => {
    const cylinder = createBoundsShapeElement(
      {
        id: "draw:silhouette-resize",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cylinder",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const hovers = vi.fn();
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [cylinder]
      },
      () => true,
      undefined,
      {
        onResizeBoundaryHover: hovers
      }
    );
    harness.session.setSelection([cylinder.id]);

    expect(harness.session.pointerMove(pointer(100, 50))).toBe(false);
    expect(hovers).toHaveBeenLastCalledWith({
      kind: "drawing",
      id: cylinder.id,
      handle: "east",
      cursor: "ew-resize"
    });
    expect(harness.session.pointerDown(pointer(100, 50))).toBe(true);
    harness.session.pointerMove(pointer(130, 50));
    harness.session.pointerUp(pointer(130, 50));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: cylinder.id,
          geometry: {
            ...cylinder.geometry,
            bounds: { x: 0, y: 0, width: 130, height: 100 }
          }
        }
      ]
    ]);
  });

  it("selects and resizes an unselected drawing in one silhouette gesture", () => {
    const ellipse = createBoundsShapeElement(
      {
        id: "draw:direct-unselected",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "ellipse",
      { x: 20, y: 30, width: 100, height: 80 }
    );
    const hovers = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [ellipse] },
      () => true,
      undefined,
      {
        onResizeBoundaryHover: hovers
      }
    );

    expect(harness.session.selection).toEqual([]);
    expect(harness.session.pointerMove(pointer(120, 70))).toBe(false);
    expect(hovers).toHaveBeenLastCalledWith({
      kind: "drawing",
      id: ellipse.id,
      handle: "east",
      cursor: "ew-resize"
    });
    expect(harness.session.pointerDown(pointer(120, 70))).toBe(true);
    expect(harness.session.selection).toEqual([ellipse.id]);
    expect(harness.selections.at(-1)).toEqual([ellipse.id]);
    harness.session.pointerMove(pointer(150, 70));
    harness.session.pointerUp(pointer(150, 70));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: ellipse.id,
          geometry: {
            ...ellipse.geometry,
            bounds: { x: 20, y: 30, width: 130, height: 80 }
          }
        }
      ]
    ]);
  });

  it("moves and resizes SVG with the same selection gesture owner", () => {
    const element = svg("draw:svg", 20, 30);
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [element]
    });

    expect(harness.session.pointerDown(pointer(100, 70))).toBe(true);
    harness.session.pointerMove(pointer(130, 90));
    harness.session.pointerUp(pointer(130, 90));
    expect(harness.commits[0]).toEqual([
      {
        type: "set_geometry",
        id: element.id,
        geometry: {
          ...element.geometry,
          bounds: { x: 50, y: 50, width: 200, height: 100 }
        }
      }
    ]);

    harness.session.setSelection([element.id]);
    expect(harness.session.pointerDown(pointer(220, 80))).toBe(true);
    harness.session.pointerMove(pointer(270, 80));
    harness.session.pointerUp(pointer(270, 80));
    expect(harness.commits[1]).toEqual([
      {
        type: "set_geometry",
        id: element.id,
        geometry: {
          ...element.geometry,
          bounds: { x: 20, y: 30, width: 250, height: 100 }
        }
      }
    ]);
  });

  it("uses the persistent DOM contour as hover, handle and active-cursor owner", () => {
    const ellipse = createBoundsShapeElement(
      {
        id: "draw:cursor-boundary",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "ellipse",
      { x: 0, y: 0, width: 100, height: 80 }
    );
    const contour = resizeTarget("drawing", "east", ellipse.id);
    const nativePort = targetElement("div");
    const semanticEdge = targetElement("path");
    const pluginUi = {
      tagName: "BUTTON",
      isContentEditable: false,
      closest: (selector: string) =>
        selector.includes(".canvas-drawing-toolbar") ? {} : null
    } as unknown as EventTarget;
    const hovers = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [ellipse] },
      () => true,
      undefined,
      {
        onResizeBoundaryHover: hovers,
        getNativeConnectionHandle: (target) =>
          target === nativePort
            ? {
                id: "native:port-owner",
                bounds: { x: 180, y: 0, width: 100, height: 80 },
                anchor: "left"
              }
            : null,
        isNativeCanvasTarget: (target) =>
          target === nativePort || target === semanticEdge,
        getNativeNodeTarget: () => null
      }
    );
    const move = (target: EventTarget, x = 100) =>
      harness.surface.dispatch(
        "pointermove",
        domPointer(target, { clientX: x, clientY: 40, buttons: 0 })
      );

    move(contour);
    expect(hovers).toHaveBeenLastCalledWith({
      kind: "drawing",
      id: ellipse.id,
      handle: "east",
      cursor: "ew-resize"
    });

    for (const nativeOwner of [nativePort, semanticEdge, pluginUi]) {
      move(nativeOwner);
      expect(hovers).toHaveBeenLastCalledWith(null);
      move(contour);
      expect(hovers).toHaveBeenLastCalledWith(
        expect.objectContaining({ cursor: "ew-resize" })
      );
    }

    harness.surface.dispatch(
      "pointerdown",
      domPointer(contour, { clientX: 100, clientY: 40, buttons: 1 })
    );
    move(nativePort, 120);
    expect(hovers).toHaveBeenLastCalledWith({
      kind: "drawing",
      id: ellipse.id,
      handle: "east",
      cursor: "ew-resize"
    });
    harness.surface.dispatch(
      "pointerup",
      domPointer(nativePort, { clientX: 120, clientY: 40, buttons: 0 })
    );
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: ellipse.id,
      geometry: { bounds: { x: 0, y: 0, width: 120, height: 80 } }
    });
  });

  it("keeps a selected drawing silhouette above the card beneath it", () => {
    const cylinder = createBoundsShapeElement(
      {
        id: "draw:silhouette-before-native-resizer",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cylinder",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [cylinder] },
      () => true,
      undefined,
      {
        isNativeCanvasTarget: () => true,
        getNativeNodeTarget: () => ({
          id: "native:resizer-owner",
          bounds: { x: 0, y: 0, width: 100, height: 100 }
        })
      }
    );
    harness.session.setSelection([cylinder.id]);
    const silhouette = resizeTarget("drawing", "east", cylinder.id);
    const preventDefault = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(silhouette, {
        clientX: 100,
        clientY: 50,
        preventDefault
      })
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
    harness.surface.dispatch(
      "pointermove",
      domPointer(silhouette, {
        clientX: 130,
        clientY: 50,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(silhouette, {
        clientX: 130,
        clientY: 50,
        buttons: 0
      })
    );

    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: cylinder.id,
      geometry: {
        bounds: { x: 0, y: 0, width: 130, height: 100 }
      }
    });
  });

  it("resizes the different contour whose cursor is under the pointer", () => {
    const selected = shapeElement("draw:selected-before-resize", 0, 0, 100, 80);
    const hovered = shapeElement("draw:hovered-resize-owner", 200, 0, 100, 80);
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [selected, hovered]
    });
    harness.session.setSelection([selected.id]);
    const contour = resizeTarget("drawing", "east", hovered.id);

    harness.surface.dispatch(
      "pointerdown",
      domPointer(contour, { clientX: 300, clientY: 40, buttons: 1 })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(contour, { clientX: 330, clientY: 40, buttons: 1 })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(contour, { clientX: 330, clientY: 40, buttons: 0 })
    );

    expect(harness.selections.at(-1)).toEqual([hovered.id]);
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: hovered.id,
      geometry: {
        bounds: { x: 200, y: 0, width: 130, height: 80 }
      }
    });
  });

  it("keeps a cylinder seam as moveable structure rather than a resize edge", () => {
    const created = createBoundsShapeElement(
      {
        id: "draw:cylinder-seam-move",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cylinder",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const cylinder = {
      ...created,
      geometry: { ...created.geometry, levels: 3 }
    };
    const hovers = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [cylinder] },
      () => true,
      undefined,
      {
        onResizeBoundaryHover: hovers
      }
    );
    harness.session.setSelection([cylinder.id]);

    harness.session.pointerMove(pointer(50, 25));
    expect(hovers).not.toHaveBeenCalled();
    harness.session.pointerDown(pointer(50, 25));
    harness.session.pointerMove(pointer(60, 35));
    harness.session.pointerUp(pointer(60, 35));

    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: cylinder.id,
      geometry: {
        bounds: { x: 10, y: 10, width: 100, height: 100 }
      }
    });
  });

  it("keeps a smart shape control above the overlapping resize boundary", () => {
    const cylinder = createBoundsShapeElement(
      {
        id: "draw:cylinder-control-priority",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cylinder",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const hovers = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [cylinder] },
      () => true,
      undefined,
      {
        onResizeBoundaryHover: hovers
      }
    );
    harness.session.setSelection([cylinder.id]);

    harness.session.pointerMove(pointer(0, 12.5));
    expect(hovers).not.toHaveBeenCalled();
    harness.session.pointerDown(pointer(0, 12.5));
    harness.session.pointerMove(pointer(0, 20));
    harness.session.pointerUp(pointer(0, 20));

    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: cylinder.id,
      geometry: {
        kind: "shape",
        bounds: cylinder.geometry.bounds,
        capRatio: 0.4
      }
    });
  });

  it("keeps a selected open shape's outer boundary above an overlapping shape", () => {
    const wave = createBoundsShapeElement(
      {
        id: "draw:selected-wave-resize",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "wave",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const hexagon = createBoundsShapeElement(
      {
        id: "draw:overlapping-hexagon",
        plane: "foreground",
        zIndex: 1,
        style: DEFAULT_ELEMENT_STYLE
      },
      "hexagon",
      { x: 70, y: 35, width: 60, height: 60 }
    );
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [wave, hexagon]
    });
    harness.session.setSelection([wave.id]);

    expect(harness.session.pointerDown(pointer(100, 100))).toBe(true);
    expect(harness.session.selection).toEqual([wave.id]);
    harness.session.pointerMove(pointer(130, 120));
    harness.session.pointerUp(pointer(130, 120));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: wave.id,
          geometry: {
            ...wave.geometry,
            bounds: { x: 0, y: 0, width: 130, height: 120 }
          }
        }
      ]
    ]);
  });

  it("does not turn one selected connector's extents into a native-card resize trap", () => {
    const connector: ConnectorElement = {
      id: "draw:connector-over-native-body",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 0,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: null },
      geometry: {
        kind: "connector",
        start: { point: { x: 0, y: 0 } },
        end: { point: { x: 200, y: 200 } },
        waypoints: []
      }
    };
    const native = {
      id: "native:under-connector-frame",
      bounds: { x: 50, y: -50, width: 100, height: 100 }
    };
    const hovers = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [connector] },
      () => true,
      undefined,
      {
        hitNativeTarget: (point) =>
          point.x >= native.bounds.x &&
          point.x <= native.bounds.x + native.bounds.width &&
          point.y >= native.bounds.y &&
          point.y <= native.bounds.y + native.bounds.height
            ? native
            : null,
        onResizeBoundaryHover: hovers
      }
    );
    harness.session.setSelection([connector.id]);

    expect(harness.session.pointerMove(pointer(100, 0))).toBe(false);
    expect(hovers).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "selection" })
    );
    expect(harness.session.pointerDown(pointer(100, 0))).toBe(false);
    expect(harness.session.selection).toEqual([]);
    expect(harness.commits).toEqual([]);
  });

  it("keeps Pen authoritative when a new stroke crosses a selected stroke handle", () => {
    const selected: StrokeElement = {
      id: "draw:selected-after-pen",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke",
        points: [
          { x: 10, y: 10 },
          { x: 100, y: 60 }
        ]
      }
    };
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [selected]
    };
    const bounds = selectionBounds(document, [selected.id]);
    if (bounds === null) {
      throw new Error("selected stroke has no visual bounds");
    }
    const harness = createHarness(document);
    harness.session.setTool("pen");
    harness.session.setSelection([selected.id]);
    const handleTarget = resizeTarget("selection", "south-east");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(handleTarget, {
        clientX: bounds.x + bounds.width,
        clientY: bounds.y + bounds.height,
        preventDefault,
        stopPropagation
      })
    );
    expect(harness.session.activeTool).toBe("pen");
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();

    harness.surface.dispatch(
      "pointermove",
      domPointer(handleTarget, {
        clientX: bounds.x + bounds.width + 30,
        clientY: bounds.y + bounds.height + 20
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(handleTarget, {
        clientX: bounds.x + bounds.width + 30,
        clientY: bounds.y + bounds.height + 20
      })
    );

    expect(harness.toolChanges).toEqual(["pen"]);
    expect(harness.session.selection).toEqual([]);
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.commits).toHaveLength(1);
    const operation = harness.commits[0]?.[0];
    expect(operation).toMatchObject({
      type: "create_stroke",
      element: {
        type: "stroke",
        brush: "pen",
        geometry: { kind: "stroke" }
      }
    });
    if (
      operation?.type !== "create_stroke"
    ) {
      throw new Error("Pen did not create a new stroke over the old stroke");
    }
    expect(operation.element.geometry.points.at(-1)?.x).toBeGreaterThan(100);
    expect(operation.element.geometry.points.at(-1)?.y).toBeGreaterThan(60);
  });

  it("does not mutate a rotated shape when its handle is only clicked", () => {
    const rotation = 37;
    const shape: ShapeElement = {
      id: "draw:rotated-click",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 10, y: 20, width: 100, height: 50 },
        rotation,
        cornerRadius: 0
      }
    };
    const radians = (rotation * Math.PI) / 180;
    const handle = {
      x: 60 + 50 * Math.cos(radians) - 25 * Math.sin(radians),
      y: 45 + 50 * Math.sin(radians) + 25 * Math.cos(radians)
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      (request) => ({
        point: {
          x: request.point.x + 20,
          y: request.point.y + 20
        },
        guides: []
      })
    );
    harness.session.setSelection([shape.id]);

    expect(harness.session.pointerDown(pointer(handle.x, handle.y))).toBe(true);
    expect(harness.session.pointerUp(pointer(handle.x, handle.y))).toBe(true);
    expect(harness.commits).toEqual([]);
  });

  it("shift-deselects a hit without moving the remaining selection", () => {
    const first: ShapeElement = {
      id: "draw:first",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const second: ShapeElement = {
      ...first,
      id: "draw:second",
      geometry: {
        kind: "shape",
        bounds: { x: 120, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [first, second]
    });
    harness.session.setSelection([first.id, second.id]);

    expect(
      harness.session.pointerDown(
        pointer(40, 30, { shiftKey: true })
      )
    ).toBe(true);
    expect(harness.session.selection).toEqual([second.id]);
    expect(harness.session.pointerMove(pointer(70, 30))).toBe(false);
    expect(harness.session.pointerUp(pointer(70, 30))).toBe(false);
    expect(harness.commits).toEqual([]);
  });

  it("cancels an in-progress gesture without a commit", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("pen");
    harness.session.pointerDown(pointer(1, 1));
    harness.session.pointerMove(pointer(10, 10));
    harness.session.cancel();

    expect(harness.commits).toEqual([]);
    expect(harness.previews.at(-1)).toBeNull();
  });

  it("leaves blank-space selection to native Canvas by default", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    expect(harness.session.pointerDown(pointer(1, 1))).toBe(false);
    expect(harness.commits).toEqual([]);
  });

  it("does not capture blank Canvas space when the host is readonly", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => false,
      undefined,
      { captureEmptySelection: true }
    );

    expect(harness.session.pointerDown(pointer(1, 1))).toBe(false);
    expect(harness.commits).toEqual([]);
  });

  it("leaves native nodes to Canvas even when drawing marquee is enabled", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        hitNativeTarget: (point) =>
          point.x >= 20 && point.x <= 100 && point.y >= 20 && point.y <= 80
            ? {
                id: "native:node",
                bounds: { x: 20, y: 20, width: 80, height: 60 }
              }
            : null
      }
    );

    expect(harness.session.pointerDown(pointer(40, 40))).toBe(false);
    expect(harness.session.pointerDown(pointer(140, 140))).toBe(true);
    expect(harness.commits).toEqual([]);
  });

  it("hands a native card the exclusive selection domain even with Shift", () => {
    const shape = (plane: "background" | "foreground"): ShapeElement => ({
      id: `draw:${plane}`,
      type: "shape",
      shape: "rectangle",
      plane,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 20, y: 20, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    });
    const nativeTarget = {
      id: "native:node",
      bounds: { x: 20, y: 20, width: 80, height: 60 }
    };
    const background = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape("background")]
      },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        hitNativeTarget: () => nativeTarget
      }
    );
    const foreground = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape("foreground")]
      },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        hitNativeTarget: () => nativeTarget
      }
    );

    expect(background.session.pointerDown(pointer(40, 40))).toBe(false);
    expect(background.session.selection).toEqual([]);
    foreground.session.setSelection(["draw:foreground"]);
    expect(
      foreground.session.pointerDown(
        pointer(40, 40, { shiftKey: true })
      )
    ).toBe(false);
    expect(foreground.session.selection).toEqual([]);
    expect(foreground.selectionModes.at(-1)).toBe("native-sync");
  });

  it("selects a contained drawing through its owning card DOM without stealing other native targets", () => {
    const nativeCard = targetElement("div");
    const contained = {
      ...shapeElement("draw:inside-card", 0, 0, 80, 60),
      container: { kind: "native" as const, id: "native:card" }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [contained] },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        isNativeCanvasTarget: (target) => target === nativeCard,
        getNativeNodeTarget: (target) =>
          target === nativeCard
            ? {
                id: "native:card",
                bounds: { x: 0, y: 0, width: 100, height: 80 }
              }
            : null,
        hitNativeTarget: () => ({
          id: "native:card",
          bounds: { x: 0, y: 0, width: 100, height: 80 }
        })
      }
    );
    const preventDefault = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(nativeCard, { preventDefault })
    );

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(harness.session.selection).toEqual([contained.id]);
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
  });

  it("does not hit the clipped part of a contained drawing outside its card", () => {
    const card = {
      id: "native:card",
      bounds: { x: 0, y: 0, width: 100, height: 80 }
    };
    const contained = {
      ...shapeElement("draw:clipped", 60, 20, 80, 40),
      container: { kind: "native" as const, id: card.id }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [contained] },
      () => true,
      undefined,
      {
        hitNativeTarget: (point) =>
          point.x >= card.bounds.x &&
          point.x <= card.bounds.x + card.bounds.width &&
          point.y >= card.bounds.y &&
          point.y <= card.bounds.y + card.bounds.height
            ? card
            : null
      }
    );

    expect(harness.session.pointerDown(pointer(80, 40))).toBe(true);
    expect(harness.session.selection).toEqual([contained.id]);
    harness.session.cancel();
    harness.session.setSelection([]);

    expect(harness.session.pointerDown(pointer(120, 40))).toBe(false);
    expect(harness.session.selection).toEqual([]);

    harness.session.setTool("eraser");
    expect(harness.session.pointerDown(pointer(120, 40))).toBe(true);
    expect(harness.session.pointerUp(pointer(120, 40))).toBe(true);
    expect(harness.commits).toEqual([]);
  });

  it("owns drawing marquee selection when the view enables it", () => {
    const first: ShapeElement = {
      id: "draw:first",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 20, y: 20, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const second: ShapeElement = {
      ...first,
      id: "draw:second",
      zIndex: 1,
      geometry: {
        kind: "shape",
        bounds: { x: 240, y: 20, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [first, second]
      },
      () => true,
      undefined,
      { captureEmptySelection: true }
    );

    expect(harness.session.pointerDown(pointer(0, 0))).toBe(true);
    harness.session.pointerMove(pointer(130, 110));
    harness.session.pointerUp(pointer(130, 110));

    expect(harness.selections.at(-1)).toEqual(["draw:first"]);
    expect(harness.commits).toEqual([]);
  });

  it("mirrors a native blank-space marquee without claiming its pointer", () => {
    const shape: ShapeElement = {
      id: "draw:inside-native-marquee",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 20, y: 20, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      { captureEmptySelection: true }
    );
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const stopImmediatePropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(harness.surface, {
        clientX: 0,
        clientY: 0,
        buttons: 1,
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(harness.surface, {
        clientX: 130,
        clientY: 110,
        buttons: 1,
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(harness.surface, {
        clientX: 130,
        clientY: 110,
        buttons: 0,
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      })
    );

    expect(harness.session.selection).toEqual([shape.id]);
    expect(harness.selectionModes.at(-1)).toBe("exclusive");
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(stopImmediatePropagation).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.previews).toEqual([null]);
  });

  it("gives a native marquee result precedence over enclosed drawings", () => {
    const shape = shapeElement("draw:inside-card-marquee", 20, 20, 80, 60);
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [shape] },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        hasNativeSelection: () => true
      }
    );

    harness.surface.dispatch(
      "pointerdown",
      domPointer(harness.surface, { clientX: 0, clientY: 0, buttons: 1 })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(harness.surface, { clientX: 130, clientY: 110, buttons: 1 })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(harness.surface, { clientX: 130, clientY: 110, buttons: 0 })
    );

    expect(harness.session.selection).toEqual([]);
    expect(harness.selectionModes.at(-1)).toBe("native-sync");
    expect(harness.commits).toEqual([]);
  });

  it("keeps thin drawing targets selectable at zoomed-out scale", () => {
    const axis: ShapeElement = {
      id: "draw:axis",
      type: "shape",
      shape: "axis",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        rotation: 0,
        tickStep: 20
      }
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [axis]
      },
      () => true,
      undefined,
      {
        captureEmptySelection: true,
        worldUnitsPerScreenPixel: () => 10
      }
    );

    expect(harness.session.pointerDown(pointer(50, 150))).toBe(true);
    expect(harness.session.selection).toEqual([axis.id]);
  });

  it("treats an empty tool request as the Select fallback", () => {
    const selected: ShapeElement = {
      id: "draw:selected",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [selected]
    });
    harness.session.pointerDown(pointer(40, 30));
    harness.session.pointerUp(pointer(40, 30));
    expect(harness.session.selection).toEqual([selected.id]);

    harness.session.setTool(null);

    expect(harness.session.activeTool).toBe("select");
    expect(harness.session.selection).toEqual([selected.id]);
    expect(harness.session.pointerDown(pointer(10, 10))).toBe(true);
    harness.session.pointerUp(pointer(10, 10));
    expect(harness.session.selection).toEqual([selected.id]);
    expect(harness.commits).toEqual([]);
  });

  it("releases selection when a drawing tool takes ownership", () => {
    const selected: ShapeElement = {
      id: "draw:selected",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [selected]
    });
    harness.session.setSelection([selected.id]);

    harness.session.setTool("rectangle");

    expect(harness.session.activeTool).toBe("rectangle");
    expect(harness.session.selection).toEqual([]);
    expect(harness.selections.at(-1)).toEqual([]);
  });

  it("creates a bounded angle annotation from one drag", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("angle");
    harness.session.pointerDown(pointer(100, 100));
    harness.session.pointerMove(pointer(100, 180));
    harness.session.pointerUp(pointer(100, 180));

    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_angle");
    if (operation?.type !== "create_angle") {
      throw new Error("expected create_angle");
    }
    expect(operation.element.geometry).toEqual({
      kind: "angle",
      vertex: { point: { x: 100, y: 100 } },
      start: { point: { x: 140, y: 100 } },
      end: { point: { x: 100, y: 180 } },
      radius: 40
    });
    expect(operation.element.unit).toBe("degrees");
  });

  it("does not start edit gestures when the host is readonly", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => false
    );
    harness.session.setTool("pen");

    expect(harness.session.activeTool).toBe("select");
    expect(harness.session.pointerDown(pointer(10, 10))).toBe(false);
    expect(harness.commits).toEqual([]);
  });

  it("snaps geometric creation and exposes transient guides", () => {
    const engine = new SnapEngine([], {
      gridSpacing: 20,
      threshold: 8
    });
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      (request) => engine.snap(request)
    );
    harness.session.setTool("rectangle");
    harness.session.pointerDown(pointer(13, 17));
    harness.session.pointerMove(pointer(56, 63));
    harness.session.pointerUp(pointer(56, 63));

    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_shape");
    if (operation?.type !== "create_shape") {
      throw new Error("expected create_shape");
    }
    expect(operation.element.geometry).toMatchObject({
      bounds: { x: 20, y: 20, width: 40, height: 40 }
    });
    expect(
      harness.previews.some(
        (preview) => (preview?.guides?.length ?? 0) === 2
      )
    ).toBe(true);
  });

  it("commits a polyline only on its finishing double-click", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("polyline");

    harness.session.pointerDown(pointer(10, 10));
    harness.session.pointerUp(pointer(10, 10));
    harness.session.pointerDown(pointer(60, 10));
    harness.session.pointerUp(pointer(60, 10));
    expect(harness.commits).toEqual([]);

    harness.session.pointerDown(pointer(60, 70, { clickCount: 2 }));
    harness.session.pointerUp(pointer(60, 70, { clickCount: 2 }));

    expect(harness.commits).toHaveLength(1);
    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_shape");
    if (operation?.type !== "create_shape") {
      throw new Error("expected create_shape");
    }
    expect(operation.element).toMatchObject({
      type: "shape",
      shape: "polyline",
      geometry: {
        kind: "polyline",
        points: [
          { x: 10, y: 10 },
          { x: 60, y: 10 },
          { x: 60, y: 70 }
        ],
        closed: false
      }
    });
  });

  it("keeps a DOM polyline across expected pointer capture releases", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("polyline");
    const canvasTarget = targetElement("div");

    const click = (x: number, y: number, detail = 1) => {
      const event = domPointer(canvasTarget, {
        clientX: x,
        clientY: y,
        detail
      });
      harness.surface.dispatch("pointerdown", event);
      expect(harness.surface.hasPointerCapture(7)).toBe(true);
      harness.surface.dispatch("pointerup", event);
      expect(harness.surface.hasPointerCapture(7)).toBe(false);
    };

    click(10, 10);
    click(60, 10);
    expect(harness.commits).toEqual([]);
    click(60, 70, 2);

    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "create_shape",
      element: {
        type: "shape",
        shape: "polyline",
        geometry: {
          kind: "polyline",
          points: [
            { x: 10, y: 10 },
            { x: 60, y: 10 },
            { x: 60, y: 70 }
          ]
        }
      }
    });
  });

  it("still cancels a drag when pointer capture is genuinely lost", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");
    const canvasTarget = targetElement("div");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(canvasTarget, { clientX: 10, clientY: 10 })
    );
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
    harness.surface.dispatch(
      "pointermove",
      domPointer(canvasTarget, { clientX: 80, clientY: 60 })
    );

    harness.surface.losePointerCapture(7);
    expect(harness.previews.at(-1)).toBeNull();

    harness.surface.dispatch(
      "pointerup",
      domPointer(canvasTarget, { clientX: 80, clientY: 60 })
    );
    expect(harness.commits).toEqual([]);
  });

  it("continues an owned drag inside the wrapper without stealing capture", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");
    const canvasTarget = targetElement("div");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(canvasTarget, { clientX: 10, clientY: 10, buttons: 1 })
    );
    harness.surface.losePointerCapture(7, { buttons: 1 });
    expect(harness.surface.hasPointerCapture(7)).toBe(false);

    harness.surface.dispatch(
      "pointermove",
      domPointer(canvasTarget, { clientX: 80, clientY: 60, buttons: 1 })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(canvasTarget, { clientX: 80, clientY: 60, buttons: 0 })
    );

    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "create_shape",
      element: {
        type: "shape",
        shape: "rectangle",
        geometry: {
          kind: "shape",
          bounds: { x: 10, y: 10, width: 70, height: 50 }
        }
      }
    });
  });

  it("keeps a marquee across descendant pointerleave after capture loss", () => {
    const shape: ShapeElement = {
      id: "draw:inside-marquee",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 20, y: 20, width: 20, height: 20 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      { captureEmptySelection: true }
    );
    const surfaceTarget = harness.surface as unknown as EventTarget;
    const nativeDescendant = targetElement("div");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(surfaceTarget, { clientX: 0, clientY: 0, buttons: 1 })
    );
    harness.surface.losePointerCapture(7, { buttons: 1 });
    harness.surface.dispatch(
      "pointerleave",
      domPointer(nativeDescendant, {
        clientX: 10,
        clientY: 10,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(nativeDescendant, {
        clientX: 60,
        clientY: 60,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(nativeDescendant, {
        clientX: 60,
        clientY: 60,
        buttons: 0
      })
    );

    expect(harness.session.selection).toEqual([shape.id]);
  });

  it("cancels a capture-lost drag when it leaves the wrapper", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");
    const canvasTarget = targetElement("div");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(canvasTarget, { clientX: 10, clientY: 10, buttons: 1 })
    );
    harness.surface.losePointerCapture(7, { buttons: 1 });
    harness.surface.dispatch(
      "pointerleave",
      domPointer(harness.surface, {
        clientX: 120,
        clientY: 90,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(canvasTarget, { clientX: 120, clientY: 90, buttons: 0 })
    );

    expect(harness.previews.at(-1)).toBeNull();
    expect(harness.commits).toEqual([]);
  });

  it("leaves native interactive controls to Obsidian drawing chrome", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(targetElement("button"), {
        preventDefault,
        stopPropagation
      })
    );

    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.previews).toEqual([]);
  });

  it("owns double-clicks on drawings without claiming native or blank space", () => {
    const shape = shapeElement("draw:double-click", 0, 0, 100, 80);
    const onEditLabel = vi.fn();
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      {
        onEditLabel,
        hitNativeTarget: (point) =>
          point.x >= 200
            ? {
                id: "native:card",
                bounds: { x: 200, y: 0, width: 100, height: 100 }
              }
            : null
      }
    );
    harness.session.setTool("line");
    const target = targetElement("div");
    const doubleClick = (x: number, y: number) => {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      const stopImmediatePropagation = vi.fn();
      harness.surface.dispatch(
        "dblclick",
        domPointer(target, {
          clientX: x,
          clientY: y,
          detail: 2,
          preventDefault,
          stopPropagation,
          stopImmediatePropagation
        })
      );
      return {
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      };
    };

    const drawing = doubleClick(50, 40);
    expect(harness.session.activeTool).toBe("select");
    expect(harness.session.selection).toEqual([shape.id]);
    expect(harness.toolChanges).toEqual(["line", "select"]);
    expect(onEditLabel).toHaveBeenCalledOnce();
    expect(onEditLabel).toHaveBeenCalledWith(shape.id);
    expect(drawing.preventDefault).toHaveBeenCalledOnce();
    expect(drawing.stopPropagation).toHaveBeenCalledOnce();
    expect(drawing.stopImmediatePropagation).toHaveBeenCalledOnce();

    for (const delegated of [doubleClick(150, 40), doubleClick(250, 40)]) {
      expect(delegated.preventDefault).not.toHaveBeenCalled();
      expect(delegated.stopPropagation).not.toHaveBeenCalled();
      expect(delegated.stopImmediatePropagation).not.toHaveBeenCalled();
    }
    expect(onEditLabel).toHaveBeenCalledOnce();
  });

  it("does not open label editing for a readonly drawing", () => {
    const shape = shapeElement("draw:readonly-double-click", 0, 0, 100, 80);
    const onEditLabel = vi.fn();
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [shape] },
      () => false,
      undefined,
      { onEditLabel }
    );
    const preventDefault = vi.fn();

    harness.surface.dispatch(
      "dblclick",
      domPointer(targetElement("div"), {
        clientX: 50,
        clientY: 40,
        detail: 2,
        preventDefault
      })
    );

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onEditLabel).not.toHaveBeenCalled();
  });

  it("creates a sticky native-handle arrow only in explicit Arrow mode", () => {
    const sourceHandle = targetElement("div");
    const background: ShapeElement = {
      id: "draw:background-boundary",
      type: "shape",
      shape: "rectangle",
      plane: "background",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 300, y: -20, width: 400, height: 200 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const source = {
      id: "native:source",
      bounds: { x: 0, y: 0, width: 200, height: 140 },
      anchor: "right" as const
    };
    const target = {
      id: "native:target",
      bounds: { x: 400, y: 0, width: 200, height: 140 }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [background] },
      () => true,
      undefined,
      {
        getNativeConnectionHandle: (candidate) =>
          candidate === sourceHandle ? source : null,
        isNativeCanvasTarget: (candidate) => candidate === sourceHandle,
        hitNativeTarget: (point) =>
          point.x >= target.bounds.x &&
          point.x <= target.bounds.x + target.bounds.width &&
          point.y >= target.bounds.y &&
          point.y <= target.bounds.y + target.bounds.height
            ? target
            : null
      }
    );
    harness.session.setTool("arrow");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const stopImmediatePropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, {
        clientX: 200,
        clientY: 70,
        buttons: 1,
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(harness.surface, {
        clientX: 420,
        clientY: 70,
        buttons: 1
      })
    );
    const boundPreview = harness.previews.at(-1);
    if (
      boundPreview === null ||
      boundPreview === undefined ||
      boundPreview.elements?.[0]?.type !== "connector"
    ) {
      throw new Error("expected bound connector preview");
    }
    expect(boundPreview.elements[0].geometry.end).toEqual({
      point: { x: 400, y: 70 },
      binding: {
        target: { kind: "native", id: target.id },
        anchor: "left"
      }
    });
    harness.surface.dispatch(
      "pointerup",
      domPointer(harness.surface, {
        clientX: 420,
        clientY: 70,
        buttons: 0
      })
    );

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(harness.commits).toHaveLength(1);
    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_connector");
    if (operation?.type !== "create_connector") {
      throw new Error("expected create_connector");
    }
    expect(operation.element).toMatchObject({
      id: "draw:arrow:1",
      type: "connector",
      routing: "straight",
      geometry: {
        kind: "connector",
        start: {
          point: { x: 200, y: 70 },
          binding: {
            target: { kind: "native", id: source.id },
            anchor: "right"
          }
        },
        end: {
          point: { x: 400, y: 70 },
          binding: {
            target: { kind: "native", id: target.id },
            anchor: "left"
          }
        },
        waypoints: []
      }
    });
    expect(operation.element.style.markerEnd).toBe("arrow");
    expect(JSON.stringify(operation.element.geometry.end)).toBe(
      JSON.stringify(boundPreview.elements[0].geometry.end)
    );
    expect(harness.session.activeTool).toBe("arrow");
    expect(harness.session.selection).toEqual(["draw:arrow:1"]);
    expect(harness.selections.at(-1)).toEqual(["draw:arrow:1"]);
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
  });

  it("binds a native-handle arrow to foreground drawing above a native card", () => {
    const sourceHandle = targetElement("div");
    const foreground: ShapeElement = {
      id: "draw:foreground-target",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 400, y: 0, width: 200, height: 140 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [foreground] },
      () => true,
      undefined,
      {
        getNativeConnectionHandle: (candidate) =>
          candidate === sourceHandle
            ? {
                id: "native:source",
                bounds: { x: 0, y: 0, width: 200, height: 140 },
                anchor: "right"
              }
            : null,
        isNativeCanvasTarget: (candidate) => candidate === sourceHandle,
        hitNativeTarget: () => ({
          id: "native:occluded-target",
          bounds: { x: 400, y: 0, width: 200, height: 140 }
        })
      }
    );
    harness.session.setTool("arrow");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, {
        clientX: 200,
        clientY: 70,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointermove",
      domPointer(harness.surface, {
        clientX: 420,
        clientY: 70,
        buttons: 1
      })
    );
    const preview = harness.previews.at(-1);
    if (
      preview === null ||
      preview === undefined ||
      preview.elements?.[0]?.type !== "connector"
    ) {
      throw new Error("expected foreground-bound connector preview");
    }
    expect(preview.elements[0].geometry.end).toEqual({
      point: { x: 400, y: 70 },
      binding: {
        target: { kind: "drawing", id: foreground.id },
        anchor: "left"
      }
    });

    harness.surface.dispatch(
      "pointerup",
      domPointer(harness.surface, {
        clientX: 420,
        clientY: 70,
        buttons: 0
      })
    );
    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_connector");
    if (operation?.type !== "create_connector") {
      throw new Error("expected create_connector");
    }
    expect(JSON.stringify(operation.element.geometry.end)).toBe(
      JSON.stringify(preview.elements[0].geometry.end)
    );
  });

  it("keeps the source binding when a native-handle arrow ends on empty canvas", () => {
    const sourceHandle = targetElement("div");
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      {
        getNativeConnectionHandle: (candidate) =>
          candidate === sourceHandle
            ? {
                id: "native:source",
                bounds: { x: 20, y: 30, width: 120, height: 80 },
                anchor: "bottom"
              }
            : null,
        isNativeCanvasTarget: (candidate) => candidate === sourceHandle,
        hitNativeTarget: () => null
      }
    );
    harness.session.setTool("arrow");

    harness.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, {
        clientX: 80,
        clientY: 110,
        buttons: 1
      })
    );
    harness.surface.dispatch(
      "pointerup",
      domPointer(harness.surface, {
        clientX: 300,
        clientY: 240,
        buttons: 0
      })
    );

    const operation = harness.commits[0]?.[0];
    expect(operation?.type).toBe("create_connector");
    if (operation?.type !== "create_connector") {
      throw new Error("expected create_connector");
    }
    expect(operation.element.geometry.start).toEqual({
      point: { x: 80, y: 110 },
      binding: {
        target: { kind: "native", id: "native:source" },
        anchor: "bottom"
      }
    });
    expect(operation.element.geometry.end).toEqual({
      point: { x: 300, y: 240 }
    });
  });

  it("does not commit a native-handle arrow after a click or pointercancel", () => {
    const sourceHandle = targetElement("div");
    const options = {
      getNativeConnectionHandle: (candidate: EventTarget | null) =>
        candidate === sourceHandle
          ? {
              id: "native:source",
              bounds: { x: 0, y: 0, width: 100, height: 80 },
              anchor: "right" as const
            }
          : null,
      isNativeCanvasTarget: (candidate: EventTarget | null) =>
        candidate === sourceHandle
    };
    const click = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      options
    );
    click.session.setTool("arrow");
    click.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, { clientX: 104, clientY: 40, buttons: 1 })
    );
    click.surface.dispatch(
      "pointerup",
      domPointer(click.surface, {
        clientX: 104,
        clientY: 40,
        buttons: 0
      })
    );

    const cancelled = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      options
    );
    cancelled.session.setTool("arrow");
    cancelled.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, { clientX: 100, clientY: 40, buttons: 1 })
    );
    cancelled.surface.dispatch(
      "pointermove",
      domPointer(cancelled.surface, {
        clientX: 300,
        clientY: 160,
        buttons: 1
      })
    );
    cancelled.surface.dispatch(
      "pointercancel",
      domPointer(cancelled.surface, {
        clientX: 300,
        clientY: 160,
        buttons: 0
      })
    );

    expect(click.commits).toEqual([]);
    expect(cancelled.commits).toEqual([]);
    expect(cancelled.previews.at(-1)).toBeNull();
    expect(cancelled.surface.hasPointerCapture(7)).toBe(false);
  });

  it("leaves native connection handles to Canvas while Select is active", () => {
    const sourceHandle = targetElement("div");
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      {
        getNativeConnectionHandle: (candidate) =>
          candidate === sourceHandle
            ? {
                id: "native:source",
                bounds: { x: 0, y: 0, width: 100, height: 80 },
                anchor: "right"
              }
            : null,
        isNativeCanvasTarget: (candidate) => candidate === sourceHandle
      }
    );
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const stopImmediatePropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, {
        preventDefault,
        stopPropagation,
        stopImmediatePropagation
      })
    );

    expect(harness.session.activeTool).toBe("select");
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(stopImmediatePropagation).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.previews).toEqual([]);
    expect(harness.commits).toEqual([]);
  });

  it("delegates a secondary pointer on a native connection handle", () => {
    const sourceHandle = targetElement("div");
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      {
        getNativeConnectionHandle: (candidate) =>
          candidate === sourceHandle
            ? {
                id: "native:source",
                bounds: { x: 0, y: 0, width: 100, height: 80 },
                anchor: "right"
              }
            : null,
        isNativeCanvasTarget: (candidate) => candidate === sourceHandle
      }
    );
    harness.session.setTool("arrow");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(sourceHandle, {
        isPrimary: false,
        preventDefault,
        stopPropagation
      })
    );

    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.previews).toEqual([]);
    expect(harness.commits).toEqual([]);
  });

  it("delegates a native card even when foreground drawing overlaps it", () => {
    const nativeCard = targetElement("div");
    const shape: ShapeElement = {
      id: "draw:foreground",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const harness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [shape]
      },
      () => true,
      undefined,
      {
        isNativeCanvasTarget: (target) => target === nativeCard,
        hitNativeTarget: () => ({
          id: "native:card",
          bounds: { x: 0, y: 0, width: 80, height: 60 }
        })
      }
    );
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    harness.session.setSelection([shape.id]);

    harness.surface.dispatch(
      "pointerdown",
      domPointer(nativeCard, { preventDefault, stopPropagation })
    );

    expect(harness.session.selection).toEqual([]);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
  });

  it("delegates private Canvas chrome detection to the host boundary", () => {
    const chromeTarget = targetElement("div");
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      {
        isCanvasChromeTarget: (target) => target === chromeTarget
      }
    );
    harness.session.setTool("rectangle");
    const preventDefault = vi.fn();

    harness.surface.dispatch(
      "pointerdown",
      domPointer(chromeTarget, { preventDefault })
    );

    expect(preventDefault).not.toHaveBeenCalled();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
  });

  it("delegates native semantic targets through overlapping drawing geometry", () => {
    const nativeEdge = targetElement("path");
    const background: ShapeElement = {
      id: "draw:background",
      type: "shape",
      shape: "rectangle",
      plane: "background",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 80, height: 60 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const options = {
      captureEmptySelection: true,
      isNativeCanvasTarget: (target: EventTarget | null) =>
        target === nativeEdge
    };
    const backgroundHarness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [background]
      },
      () => true,
      undefined,
      options
    );
    const blankHarness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => true,
      undefined,
      options
    );
    const foregroundHarness = createHarness(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          {
            ...background,
            id: "draw:foreground",
            plane: "foreground"
          }
        ]
      },
      () => true,
      undefined,
      options
    );
    const backgroundPrevent = vi.fn();
    const blankPrevent = vi.fn();
    const foregroundPrevent = vi.fn();
    backgroundHarness.session.setSelection([background.id]);

    backgroundHarness.surface.dispatch(
      "pointerdown",
      domPointer(nativeEdge, { preventDefault: backgroundPrevent })
    );
    blankHarness.surface.dispatch(
      "pointerdown",
      domPointer(nativeEdge, { preventDefault: blankPrevent })
    );
    foregroundHarness.surface.dispatch(
      "pointerdown",
      domPointer(nativeEdge, { preventDefault: foregroundPrevent })
    );

    expect(backgroundPrevent).not.toHaveBeenCalled();
    expect(backgroundHarness.session.selection).toEqual([]);
    expect(blankPrevent).not.toHaveBeenCalled();
    expect(blankHarness.session.selection).toEqual([]);
    expect(foregroundPrevent).not.toHaveBeenCalled();
    expect(foregroundHarness.session.selection).toEqual([]);
  });

  it("executes keyboard semantics only when the window owner routes them", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");

    harness.surface.dispatch("keydown", {
      key: "p",
      target: targetElement("div")
    });
    expect(harness.session.activeTool).toBe("rectangle");

    expect(harness.session.handleKeyboardInput({ key: "p" })).toBe(true);
    expect(harness.session.activeTool).toBe("pen");
  });

  it("declines unavailable drawing shortcuts in readonly mode", () => {
    const harness = createHarness(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      () => false
    );
    harness.session.setTool(null);

    expect(harness.session.handleKeyboardInput({ key: "p" })).toBe(false);
    expect(harness.session.activeTool).toBe("select");
    expect(harness.session.handleKeyboardInput({ key: "v" })).toBe(true);
    expect(harness.session.activeTool).toBe("select");
  });

  it("releases pointer capture when a gesture is cancelled or disposed", () => {
    const harness = createHarness({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: []
    });
    harness.session.setTool("rectangle");
    const canvasTarget = targetElement("div");

    harness.surface.dispatch("pointerdown", domPointer(canvasTarget));
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
    harness.session.cancel();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);

    harness.surface.dispatch("pointerdown", domPointer(canvasTarget));
    expect(harness.surface.hasPointerCapture(7)).toBe(true);
    harness.session.dispose();
    expect(harness.surface.hasPointerCapture(7)).toBe(false);
    expect(harness.previews.at(-1)).toBeNull();
  });
});
