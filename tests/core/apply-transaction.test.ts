import { describe, expect, it } from "vitest";
import {
  applyTransaction,
  createBoundsShapeElement,
  createDefaultElementStyle,
  getWorkspaceRevision,
  resolveWorkspaceBindings,
  type DrawingOperation,
  type DrawingDocument,
  type DrawingWorkspace,
  type ElementBinding
} from "../../src/core";
import {
  angle,
  connector,
  dimension,
  nativeNode,
  shape,
  svg,
  stroke,
  workspace
} from "./fixtures";

function apply(
  state: DrawingWorkspace,
  operations: readonly DrawingOperation[],
  transactionId = "tx:test"
) {
  return applyTransaction(state, {
    baseRevision: getWorkspaceRevision(state),
    transactionId,
    operations
  });
}

const nativeBinding = (id: string): ElementBinding => ({
  target: { kind: "native", id },
  anchor: "right"
});

interface NativeBindingMutationCase {
  readonly name: string;
  readonly build: (binding: ElementBinding) => {
    readonly state: DrawingWorkspace;
    readonly operation: DrawingOperation;
  };
}

const nativeBindingMutationCases: readonly NativeBindingMutationCase[] = [
  {
    name: "create_connector",
    build(binding) {
      const source = shape("draw:source", 0, 0);
      const target = shape("draw:target", 300, 0);
      const element = connector("draw:connector", source.id, target.id);
      return {
        state: workspace([source, target]),
        operation: {
          type: "create_connector",
          element: {
            ...element,
            geometry: {
              ...element.geometry,
              start: { ...element.geometry.start, binding }
            }
          }
        }
      };
    }
  },
  {
    name: "create_dimension",
    build(binding) {
      const element = dimension("draw:dimension");
      return {
        state: workspace(),
        operation: {
          type: "create_dimension",
          element: {
            ...element,
            geometry: {
              ...element.geometry,
              start: { ...element.geometry.start, binding }
            }
          }
        }
      };
    }
  },
  {
    name: "create_angle",
    build(binding) {
      const element = angle("draw:angle");
      return {
        state: workspace(),
        operation: {
          type: "create_angle",
          element: {
            ...element,
            geometry: {
              ...element.geometry,
              vertex: { ...element.geometry.vertex, binding }
            }
          }
        }
      };
    }
  },
  {
    name: "set_geometry",
    build(binding) {
      const base = dimension("draw:dimension");
      const element = {
        ...base,
        geometry: {
          ...base.geometry,
          start: {
            ...base.geometry.start,
            binding: nativeBinding("native:previously-deleted")
          }
        }
      };
      return {
        state: workspace([element]),
        operation: {
          type: "set_geometry",
          id: element.id,
          geometry: {
            ...element.geometry,
            start: { ...element.geometry.start, binding }
          }
        }
      };
    }
  },
  {
    name: "set_binding",
    build(binding) {
      const base = dimension("draw:dimension");
      const element = {
        ...base,
        geometry: {
          ...base.geometry,
          start: {
            ...base.geometry.start,
            binding: nativeBinding("native:previously-deleted")
          }
        }
      };
      return {
        state: workspace([element]),
        operation: {
          type: "set_binding",
          id: element.id,
          endpoint: "start",
          binding
        }
      };
    }
  }
];

describe("applyTransaction", () => {
  it("creates and resizes SVG through the ordinary drawing transaction", () => {
    const element = svg("draw:svg", 10, 20);
    const created = apply(workspace(), [
      { type: "create_svg", element }
    ]);
    expect(created.receipt.created).toContainEqual({
      kind: "drawing",
      id: element.id
    });

    const resized = apply(created.workspace, [
      {
        type: "set_geometry",
        id: element.id,
        geometry: {
          kind: "svg",
          bounds: { x: 40, y: 60, width: 320, height: 180 },
          rotation: 25
        }
      }
    ]);
    expect(resized.document.elements[0]).toMatchObject({
      type: "svg",
      geometry: {
        kind: "svg",
        bounds: { x: 40, y: 60, width: 320, height: 180 },
        rotation: 25
      }
    });
  });

  it("stores contained SVG in card-local coordinates and resolves it to the board", () => {
    const card = nativeNode("native:card", 100, 200);
    const element = {
      ...svg("draw:svg:contained", 120, 230),
      container: { kind: "native" as const, id: card.id }
    };
    const result = apply(workspace([], [card]), [
      { type: "create_svg", element }
    ]);
    const persisted = result.document.elements[0];
    const resolved = resolveWorkspaceBindings(result.workspace).elements[0];

    expect(persisted?.type === "svg" ? persisted.geometry.bounds : null).toEqual(
      { x: 20, y: 30, width: 200, height: 100 }
    );
    expect(resolved?.type === "svg" ? resolved.geometry.bounds : null).toEqual(
      { x: 120, y: 230, width: 200, height: 100 }
    );
  });

  it("creates a complete drawing slice atomically with a useful receipt", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 240, 0);
    const pen = stroke("draw:ink");
    const edge = connector("draw:edge", a.id, b.id);
    const measure = dimension("draw:dimension");
    const measuredAngle = angle("draw:angle");

    const result = apply(createWorkspaceWithNativeNodes(), [
      { type: "create_shape", element: a },
      { type: "create_shape", element: b },
      { type: "create_stroke", element: pen },
      { type: "create_connector", element: edge },
      { type: "create_dimension", element: measure },
      { type: "create_angle", element: measuredAngle }
    ]);

    expect(result.document.elements).toHaveLength(6);
    expect(result.receipt.created).toEqual([
      { kind: "drawing", id: "draw:a" },
      { kind: "drawing", id: "draw:angle" },
      { kind: "drawing", id: "draw:b" },
      { kind: "drawing", id: "draw:dimension" },
      { kind: "drawing", id: "draw:edge" },
      { kind: "drawing", id: "draw:ink" }
    ]);
    expect(result.receipt.updated).toEqual([]);
    expect(result.receipt.deleted).toEqual([]);
    expect(result.receipt.affectedBounds).not.toBeNull();
    expect(result.receipt.revision).toBe(result.revision);
  });

  it("leaves the input untouched when a later operation fails", () => {
    const original = workspace();
    const snapshot = structuredClone(original);

    expect(() =>
      apply(original, [
        {
          type: "create_shape",
          element: shape("draw:created-before-failure", 0, 0)
        },
        {
          type: "set_style",
          id: "draw:missing",
          style: createDefaultElementStyle({ stroke: "#ff0000" })
        }
      ])
    ).toThrow(
      expect.objectContaining({
        code: "not_found",
        operationIndex: 1
      })
    );
    expect(original).toEqual(snapshot);
  });

  it.each(nativeBindingMutationCases)(
    "rejects a changed missing native binding in $name",
    ({ build }) => {
      const { state, operation } = build(nativeBinding("native:missing"));

      expect(() => apply(state, [operation])).toThrow(
        expect.objectContaining({
          code: "invalid_operation",
          operationIndex: 0
        })
      );
    }
  );

  it.each(nativeBindingMutationCases)(
    "accepts an existing native binding target in $name",
    ({ build }) => {
      const target = nativeNode("native:target", 500, 200);
      const { state, operation } = build(nativeBinding(target.id));
      const stateWithTarget = {
        ...state,
        nativeNodes: [...state.nativeNodes, target]
      };

      expect(() => apply(stateWithTarget, [operation])).not.toThrow();
    }
  );

  it("allows edits that preserve a detached native binding", () => {
    const binding = nativeBinding("native:deleted");
    const base = dimension("draw:detached");
    const detached = {
      ...base,
      geometry: {
        ...base.geometry,
        start: { ...base.geometry.start, binding }
      }
    };
    const initial = workspace([detached]);

    const identical = apply(initial, [
      {
        type: "set_binding",
        id: detached.id,
        endpoint: "start",
        binding
      }
    ]);
    expect(identical.revision).toBe(getWorkspaceRevision(initial));
    expect(identical.receipt.updated).toEqual([]);

    const edited = apply(
      initial,
      [
        {
          type: "set_geometry",
          id: detached.id,
          geometry: {
            ...detached.geometry,
            start: {
              ...detached.geometry.start,
              point: { x: 25, y: 30 }
            }
          }
        },
        {
          type: "set_label",
          id: detached.id,
          label: "Detached measurement"
        }
      ],
      "tx:edit-detached"
    );
    expect(edited.document.elements[0]).toMatchObject({
      id: detached.id,
      label: "Detached measurement",
      geometry: {
        start: {
          point: { x: 25, y: 30 },
          binding
        }
      }
    });
  });

  it("rejects stale revisions before applying any operation", () => {
    const state = workspace([shape("draw:a", 0, 0)]);
    expect(() =>
      applyTransaction(state, {
        baseRevision: "fnv1a64:0000000000000000",
        transactionId: "tx:stale",
        operations: [{ type: "delete_elements", ids: ["draw:a"] }]
      })
    ).toThrow(
      expect.objectContaining({ code: "stale_revision" })
    );
  });

  it("validates a label at its operation boundary", () => {
    const state = workspace([shape("draw:a", 0, 0)]);
    expect(() =>
      applyTransaction(state, {
        baseRevision: getWorkspaceRevision(state),
        transactionId: "tx:invalid-label",
        operations: [
          {
            type: "set_label",
            id: "draw:a",
            label: "x".repeat(10_001)
          }
        ]
      })
    ).toThrow(
      expect.objectContaining({
        code: "invalid_operation",
        operationIndex: 0
      })
    );
  });

  it("treats an identical create and absolute edits as idempotent", () => {
    const element = shape("draw:a", 0, 0);
    const initial = workspace([element]);
    const duplicate = apply(initial, [
      { type: "create_shape", element },
      {
        type: "set_geometry",
        id: element.id,
        geometry: element.geometry
      }
    ]);

    expect(duplicate.revision).toBe(getWorkspaceRevision(initial));
    expect(duplicate.receipt.created).toEqual([]);
    expect(duplicate.receipt.updated).toEqual([]);

    expect(() =>
      apply(initial, [
        {
          type: "create_shape",
          element: shape("draw:a", 100, 0)
        }
      ])
    ).toThrow(expect.objectContaining({ code: "conflict" }));
  });

  it("updates geometry, style, label placement, binding, plane and z-index absolutely", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 300, 0);
    const edge = connector("draw:edge", a.id, b.id);
    const style = createDefaultElementStyle({
      stroke: "#3366ff",
      fill: "#eef2ff",
      dash: [4, 2]
    });

    const result = apply(workspace([a, b, edge]), [
      {
        type: "set_geometry",
        id: a.id,
        geometry: {
          kind: "shape",
          bounds: { x: 10, y: 20, width: 150, height: 90 },
          rotation: 45,
          cornerRadius: 0
        }
      },
      { type: "set_style", id: a.id, style },
      { type: "set_label", id: a.id, label: "Hypothesis" },
      {
        type: "set_label_position",
        id: a.id,
        position: { x: 0.25, y: 0.75 }
      },
      {
        type: "set_binding",
        id: edge.id,
        endpoint: "start",
        binding: null
      },
      {
        type: "set_plane",
        ids: [a.id],
        plane: "background"
      },
      { type: "set_z_index", id: a.id, zIndex: 12 }
    ]);

    const changed = result.document.elements.find(
      (element) => element.id === a.id
    );
    expect(changed).toMatchObject({
      type: "shape",
      plane: "background",
      zIndex: 12,
      style,
      label: "Hypothesis",
      labelPosition: { x: 0.25, y: 0.75 },
      geometry: {
        bounds: { x: 10, y: 20, width: 150, height: 90 },
        rotation: 45
      }
    });
    const changedEdge = result.document.elements.find(
      (element) => element.id === edge.id
    );
    expect(changedEdge?.type).toBe("connector");
    if (changedEdge?.type === "connector") {
      expect(changedEdge.geometry.start.binding).toBeUndefined();
    }
  });

  it("rejects geometry that does not match the element kind", () => {
    expect(() =>
      apply(workspace([shape("draw:a", 0, 0)]), [
        {
          type: "set_geometry",
          id: "draw:a",
          geometry: {
            kind: "stroke",
            points: [{ x: 0, y: 0 }]
          }
        }
      ])
    ).toThrow(
      expect.objectContaining({ code: "type_mismatch", operationIndex: 0 })
    );
  });

  it("rejects geometry owned by a different scientific shape", () => {
    const wave = createBoundsShapeElement(
      {
        id: "draw:wave",
        plane: "foreground",
        zIndex: 0,
        style: createDefaultElementStyle()
      },
      "wave",
      { x: 0, y: 0, width: 240, height: 80 }
    );

    expect(() =>
      apply(workspace([wave]), [
        {
          type: "set_geometry",
          id: wave.id,
          geometry: {
            kind: "shape",
            bounds: wave.geometry.bounds,
            rotation: 0,
            startAngle: 0,
            sweepAngle: 180,
            innerRadius: 0.5,
            rings: 0
          }
        }
      ])
    ).toThrow(
      expect.objectContaining({
        code: "invalid_operation",
        operationIndex: 0
      })
    );
  });

  it("applies a connector curve through the same absolute geometry operation", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 300, 0);
    const base = connector("draw:edge", a.id, b.id);
    const straight = {
      ...base,
      routing: "straight" as const,
      geometry: { ...base.geometry, waypoints: [] }
    };

    const result = apply(workspace([a, b, straight]), [
      {
        type: "set_geometry",
        id: straight.id,
        geometry: {
          ...straight.geometry,
          curve: {
            kind: "multiscale",
            controls: [{ level: 1, index: 1, amplitude: 40 }]
          }
        }
      }
    ]);
    const curved = result.document.elements.find(
      (element) => element.id === straight.id
    );

    expect(curved?.type).toBe("connector");
    if (curved?.type === "connector") {
      expect(curved.geometry).toEqual({
        ...straight.geometry,
        curve: {
          kind: "multiscale",
          controls: [{ level: 1, index: 1, amplitude: 40 }]
        }
      });
    }
  });

  it("edits angle vertex bindings and reports angle geometry changes", () => {
    const target = shape("draw:target", 0, 0);
    const measuredAngle = angle("draw:angle");
    const result = apply(workspace([target, measuredAngle]), [
      {
        type: "set_geometry",
        id: measuredAngle.id,
        geometry: {
          ...measuredAngle.geometry,
          radius: 60
        }
      },
      {
        type: "set_binding",
        id: measuredAngle.id,
        endpoint: "vertex",
        binding: {
          target: { kind: "drawing", id: target.id },
          anchor: "center"
        }
      }
    ]);
    const changed = result.document.elements.find(
      (element) => element.id === measuredAngle.id
    );
    expect(changed?.type).toBe("angle");
    if (changed?.type === "angle") {
      expect(changed.geometry.vertex.binding?.target.id).toBe(target.id);
      expect(changed.geometry.radius).toBe(60);
    }
    expect(result.receipt.updated).toEqual([
      { kind: "drawing", id: measuredAngle.id }
    ]);
  });

  it("updates dimension and angle measurement semantics without recreating them", () => {
    const length = dimension("draw:length");
    const measuredAngle = angle("draw:angle");
    const initial = workspace([length, measuredAngle]);
    const result = apply(initial, [
      {
        type: "set_measurement",
        id: length.id,
        measurement: {
          kind: "dimension",
          unit: "m",
          scale: 0.0025,
          precision: 3
        }
      },
      {
        type: "set_measurement",
        id: measuredAngle.id,
        measurement: {
          kind: "angle",
          unit: "radians",
          precision: 4
        }
      }
    ]);

    expect(
      result.document.elements.find((element) => element.id === length.id)
    ).toMatchObject({
      type: "dimension",
      unit: "m",
      scale: 0.0025,
      precision: 3
    });
    expect(
      result.document.elements.find(
        (element) => element.id === measuredAngle.id
      )
    ).toMatchObject({
      type: "angle",
      unit: "radians",
      precision: 4
    });
    expect(result.receipt.updated).toEqual([
      { kind: "drawing", id: measuredAngle.id },
      { kind: "drawing", id: length.id }
    ]);

    const repeated = apply(
      result.workspace,
      [
        {
          type: "set_measurement",
          id: length.id,
          measurement: {
            kind: "dimension",
            unit: "m",
            scale: 0.0025,
            precision: 3
          }
        }
      ],
      "tx:repeat-measurement"
    );
    expect(repeated.receipt.updated).toEqual([]);
    expect(repeated.revision).toBe(result.revision);
  });

  it("rejects mismatched and invalid measurement updates atomically", () => {
    const length = dimension("draw:length");
    const measuredAngle = angle("draw:angle");
    const initial = workspace([length, measuredAngle]);

    expect(() =>
      apply(initial, [
        {
          type: "set_measurement",
          id: measuredAngle.id,
          measurement: {
            kind: "dimension",
            unit: "m",
            scale: 1,
            precision: 2
          }
        }
      ])
    ).toThrow(
      expect.objectContaining({
        code: "type_mismatch",
        operationIndex: 0
      })
    );

    expect(() =>
      apply(initial, [
        {
          type: "set_measurement",
          id: length.id,
          measurement: {
            kind: "dimension",
            unit: "m",
            scale: 0,
            precision: 2
          }
        }
      ])
    ).toThrow(
      expect.objectContaining({
        code: "invalid_operation",
        operationIndex: 0
      })
    );

    expect(() =>
      apply(initial, [
        {
          type: "set_measurement",
          id: measuredAngle.id,
          measurement: {
            kind: "angle",
            unit: "degrees",
            precision: 13
          }
        }
      ])
    ).toThrow(
      expect.objectContaining({
        code: "invalid_operation",
        operationIndex: 0
      })
    );
    expect(initial.document.elements).toEqual([length, measuredAngle]);
  });

  it("clears surviving bindings when their drawing target is deleted", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 200, 0);
    const edge = connector("draw:edge", a.id, b.id);

    const result = apply(workspace([a, b, edge]), [
      { type: "delete_elements", ids: [a.id] }
    ]);
    const survivingEdge = result.document.elements.find(
      (element) => element.id === edge.id
    );

    expect(survivingEdge?.type).toBe("connector");
    if (survivingEdge?.type === "connector") {
      expect(survivingEdge.geometry.start.binding).toBeUndefined();
      expect(survivingEdge.geometry.end.binding?.target.id).toBe(b.id);
    }
    expect(result.receipt.deleted).toContainEqual({
      kind: "drawing",
      id: a.id
    });
    expect(result.receipt.updated).toContainEqual({
      kind: "drawing",
      id: edge.id
    });
  });

  it("aligns and distributes drawings at absolute coordinates", () => {
    const first = shape("draw:first", 0, 0, 100, 80);
    const second = shape("draw:second", 300, 100, 100, 80);
    const third = shape("draw:third", 600, 200, 120, 120);
    const initial = workspace([first, second, third]);

    const aligned = apply(initial, [
      {
        type: "align",
        targets: [
          { kind: "drawing", id: first.id },
          { kind: "drawing", id: second.id },
          { kind: "drawing", id: third.id }
        ],
        alignment: "center-y",
        coordinate: 400
      },
      {
        type: "distribute",
        targets: [
          { kind: "drawing", id: first.id },
          { kind: "drawing", id: second.id },
          { kind: "drawing", id: third.id }
        ],
        axis: "horizontal",
        start: 100,
        end: 700
      }
    ]);

    const firstBounds = drawingBounds(aligned.workspace, first.id);
    const secondBounds = drawingBounds(aligned.workspace, second.id);
    const thirdBounds = drawingBounds(aligned.workspace, third.id);
    expect(firstBounds).toMatchObject({ x: 50, y: 360 });
    expect(secondBounds).toMatchObject({ x: 350, y: 360 });
    expect(thirdBounds).toMatchObject({ x: 640, y: 340 });

    const repeated = apply(
      aligned.workspace,
      [
        {
          type: "align",
          targets: [
            { kind: "drawing", id: first.id },
            { kind: "drawing", id: second.id },
            { kind: "drawing", id: third.id }
          ],
          alignment: "center-y",
          coordinate: 400
        },
        {
          type: "distribute",
          targets: [
            { kind: "drawing", id: first.id },
            { kind: "drawing", id: second.id },
            { kind: "drawing", id: third.id }
          ],
          axis: "horizontal",
          start: 100,
          end: 700
        }
      ],
      "tx:repeat"
    );
    expect(repeated.revision).toBe(aligned.revision);
    expect(repeated.receipt.updated).toEqual([]);
  });

  it("groups and ungroups by stable explicit ids", () => {
    const initial = workspace([
      shape("draw:a", 0, 0),
      shape("draw:b", 200, 0)
    ]);
    const grouped = apply(initial, [
      {
        type: "group",
        ids: ["draw:a", "draw:b"],
        groupId: "group:mechanism"
      }
    ]);
    expect(
      grouped.document.elements.map((element) =>
        element.type === "opaque" ? undefined : element.groupId
      )
    ).toEqual(["group:mechanism", "group:mechanism"]);

    const ungrouped = apply(
      grouped.workspace,
      [{ type: "ungroup", ids: ["draw:a", "draw:b"] }],
      "tx:ungroup"
    );
    expect(
      ungrouped.document.elements.every(
        (element) =>
          element.type === "opaque" || element.groupId === undefined
      )
    ).toBe(true);
  });

  it("attaches, follows, reparents and detaches through one card-local frame", () => {
    const cardA = {
      ...nativeNode("native:a", 100, 200),
      bounds: { x: 100, y: 200, width: 240, height: 120 }
    };
    const cardB = {
      ...nativeNode("native:b", 500, 300),
      bounds: { x: 500, y: 300, width: 300, height: 180 }
    };
    const element = shape("draw:inside", 140, 230, 80, 40);
    const attached = apply(workspace([element], [cardA, cardB]), [
      {
        type: "set_container",
        id: element.id,
        container: { kind: "native", id: cardA.id }
      }
    ]);
    const persisted = attached.workspace.document.elements[0];
    expect(persisted).toMatchObject({
      container: { kind: "native", id: cardA.id },
      geometry: {
        bounds: { x: 40, y: 30, width: 80, height: 40 }
      }
    });
    expect(drawingBounds(resolveWorkspaceBindings(attached.workspace), element.id)).toEqual(
      { x: 140, y: 230, width: 80, height: 40 }
    );
    expect(attached.receipt.affectedBounds).toEqual({
      x: 140,
      y: 230,
      width: 80,
      height: 40
    });

    const movedCard: DrawingWorkspace = {
      ...attached.workspace,
      nativeNodes: attached.workspace.nativeNodes.map((node) =>
        node.id === cardA.id
          ? {
              ...node,
              bounds: { x: 300, y: 400, width: 360, height: 220 }
            }
          : node
      )
    };
    expect(drawingBounds(movedCard, element.id)).toEqual(
      { x: 40, y: 30, width: 80, height: 40 }
    );
    expect(drawingBounds(resolveWorkspaceBindings(movedCard), element.id)).toEqual(
      { x: 340, y: 430, width: 80, height: 40 }
    );

    const edited = apply(movedCard, [
      {
        type: "set_geometry",
        id: element.id,
        geometry: {
          kind: "shape",
          bounds: { x: 360, y: 450, width: 90, height: 50 },
          rotation: 0,
          cornerRadius: 0
        }
      },
      {
        type: "set_container",
        id: element.id,
        container: { kind: "native", id: cardB.id }
      }
    ], "tx:reparent");
    expect(drawingBounds(edited.workspace, element.id)).toEqual(
      { x: -140, y: 150, width: 90, height: 50 }
    );
    expect(drawingBounds(resolveWorkspaceBindings(edited.workspace), element.id)).toEqual(
      { x: 360, y: 450, width: 90, height: 50 }
    );

    const detached = apply(edited.workspace, [
      { type: "set_container", id: element.id, container: null }
    ], "tx:detach");
    expect(detached.workspace.document.elements[0]).not.toHaveProperty("container");
    expect(drawingBounds(detached.workspace, element.id)).toEqual(
      { x: 360, y: 450, width: 90, height: 50 }
    );
  });

  it("treats contained create geometry as world coordinates", () => {
    const card = nativeNode("native:card", 100, 200);
    const element = {
      ...shape("draw:created-inside", 130, 240, 60, 30),
      container: { kind: "native" as const, id: card.id }
    };
    const created = apply(workspace([], [card]), [
      { type: "create_shape", element }
    ]);

    expect(drawingBounds(created.workspace, element.id)).toEqual({
      x: 30,
      y: 40,
      width: 60,
      height: 30
    });
    expect(drawingBounds(resolveWorkspaceBindings(created.workspace), element.id)).toEqual(
      { x: 130, y: 240, width: 60, height: 30 }
    );
  });

  it("suspends a missing card owner and restores it by id", () => {
    const card = nativeNode("native:card", 100, 200);
    const contained = {
      ...shape("draw:contained", 20, 30),
      container: { kind: "native" as const, id: card.id }
    };
    const absent = workspace([contained]);
    expect(resolveWorkspaceBindings(absent).elements).toEqual([]);
    expect(
      drawingBounds(
        resolveWorkspaceBindings(workspace([contained], [card])),
        contained.id
      )
    ).toEqual({ x: 120, y: 230, width: 100, height: 80 });

  });

  it("rejects attaching to missing cards and attaching bound elements", () => {
    const element = shape("draw:loose", 10, 20);
    expect(() =>
      apply(workspace([element]), [
        {
          type: "set_container",
          id: element.id,
          container: { kind: "native", id: "native:missing" }
        }
      ])
    ).toThrow(/does not exist/u);

    const left = shape("draw:left", 0, 0);
    const right = shape("draw:right", 300, 0);
    const bound = connector("draw:bound", left.id, right.id);
    const card = nativeNode("native:card", 0, 200);
    expect(() =>
      apply(workspace([left, right, bound], [card]), [
        {
          type: "set_container",
          id: bound.id,
          container: { kind: "native", id: card.id }
        }
      ])
    ).toThrow(/bound elements cannot be placed/u);
  });
});

function createWorkspaceWithNativeNodes(): DrawingWorkspace {
  return workspace(
    [],
    [
      nativeNode("native:note-a", 0, 300),
      nativeNode("native:note-b", 400, 300)
    ]
  );
}

function drawingBounds(state: DrawingWorkspace | DrawingDocument, id: string) {
  const elements = "document" in state ? state.document.elements : state.elements;
  const element = elements.find(
    (candidate) => candidate.id === id
  );
  if (element?.type !== "shape" || element.geometry.kind !== "shape") {
    throw new Error(`Expected bounds shape ${id}`);
  }
  return element.geometry.bounds;
}
