import { describe, expect, it } from "vitest";
import {
  DEFAULT_ELEMENT_STYLE,
  connectorCurveSampleAt,
  createBoundsShapeElement,
  getElementAnchorPoint,
  getWorkspaceRevision,
  resolveWorkspaceBindings
} from "../../src/core";
import {
  angle,
  connector,
  nativeNode,
  shape,
  workspace
} from "./fixtures";

describe("workspace binding resolution", () => {
  it("derives drawing anchor points without mutating persisted endpoints", () => {
    const source = shape("draw:source", 100, 100, 200, 100);
    const target = shape("draw:target", 500, 100, 200, 100);
    const edge = connector("draw:edge", source.id, target.id);
    const raw = workspace([source, target, edge]);
    const revision = getWorkspaceRevision(raw);

    const resolved = resolveWorkspaceBindings(raw);
    const resolvedEdge = resolved.elements.find(
      (element) => element.id === edge.id
    );
    expect(resolvedEdge?.type).toBe("connector");
    if (resolvedEdge?.type === "connector") {
      expect(resolvedEdge.geometry.start.point).toEqual({ x: 300, y: 150 });
      expect(resolvedEdge.geometry.end.point).toEqual({ x: 500, y: 150 });
    }

    expect(edge.geometry.start.point).toEqual({ x: 100, y: 40 });
    expect(getWorkspaceRevision(raw)).toBe(revision);
  });

  it("moves a resolved native endpoint when the native node moves", () => {
    const source = shape("draw:source", 0, 0);
    const target = shape("draw:target", 300, 0);
    const edge = {
      ...connector("draw:edge", source.id, target.id),
      routing: "straight" as const,
      geometry: {
        kind: "connector" as const,
        start: {
          point: { x: -1, y: -1 },
          binding: {
            target: { kind: "native" as const, id: "native:note" },
            anchor: "bottom" as const
          }
        },
        end: { point: { x: 400, y: 40 } },
        waypoints: [],
        curve: {
          kind: "multiscale" as const,
          controls: [{ level: 1, index: 1, amplitude: 35 }]
        }
      }
    };
    const initialNode = nativeNode("native:note", 100, 200);
    const movedNode = {
      ...initialNode,
      bounds: { ...initialNode.bounds, x: 500, y: 600 }
    };

    const before = resolveWorkspaceBindings(
      workspace([source, target, edge], [initialNode])
    );
    const after = resolveWorkspaceBindings(
      workspace([source, target, edge], [movedNode])
    );
    const beforeEdge = before.elements.find(
      (element) => element.id === edge.id
    );
    const afterEdge = after.elements.find(
      (element) => element.id === edge.id
    );

    if (beforeEdge?.type !== "connector" || afterEdge?.type !== "connector") {
      throw new Error("Expected connector");
    }
    expect(beforeEdge.geometry.start.point).toEqual({ x: 220, y: 320 });
    expect(afterEdge.geometry.start.point).toEqual({ x: 620, y: 720 });
    expect(beforeEdge.geometry.curve).toEqual(edge.geometry.curve);
    expect(afterEdge.geometry.curve).toEqual(edge.geometry.curve);
    expect(connectorCurveSampleAt(beforeEdge.geometry, 0.5).point).not.toEqual(
      connectorCurveSampleAt(afterEdge.geometry, 0.5).point
    );
    expect(edge.geometry.start.point).toEqual({ x: -1, y: -1 });
  });

  it("keeps a native binding detached at its fallback and resolves it again when the node returns", () => {
    const edge = {
      ...connector("draw:edge", "draw:source", "draw:target"),
      geometry: {
        kind: "connector" as const,
        start: {
          point: { x: 12, y: 34 },
          binding: {
            target: { kind: "native" as const, id: "native:restorable" },
            anchor: "left" as const
          }
        },
        end: { point: { x: 400, y: 40 } },
        waypoints: []
      }
    };
    const detachedWorkspace = workspace([edge]);
    const detached = resolveWorkspaceBindings(detachedWorkspace);
    const detachedEdge = detached.elements[0];
    if (detachedEdge?.type !== "connector") {
      throw new Error("Expected connector");
    }
    expect(detachedEdge.geometry.start).toEqual(edge.geometry.start);

    const restored = resolveWorkspaceBindings(
      workspace(
        [edge],
        [
          {
            ...nativeNode("native:restorable", 100, 200),
            bounds: { x: 100, y: 200, width: 120, height: 80 }
          }
        ]
      )
    );
    const restoredEdge = restored.elements[0];
    if (restoredEdge?.type !== "connector") {
      throw new Error("Expected connector");
    }
    expect(restoredEdge.geometry.start).toEqual({
      ...edge.geometry.start,
      point: { x: 100, y: 240 }
    });
    expect(edge.geometry.start.point).toEqual({ x: 12, y: 34 });
  });

  it("rotates shape anchors around the shape center", () => {
    const base = shape("draw:rotated", 100, 100, 200, 100);
    const rotated = {
      ...base,
      geometry: {
        ...base.geometry,
        rotation: 90
      }
    };
    const target = shape("draw:target", 500, 100);
    const edge = connector("draw:edge", rotated.id, target.id);

    const resolved = resolveWorkspaceBindings(
      workspace([rotated, target, edge])
    );
    const resolvedEdge = resolved.elements.find(
      (element) => element.id === edge.id
    );
    if (resolvedEdge?.type !== "connector") {
      throw new Error("Expected connector");
    }

    expect(resolvedEdge.geometry.start.point.x).toBeCloseTo(200);
    expect(resolvedEdge.geometry.start.point.y).toBeCloseTo(250);
  });

  it("binds polygon sides to their visible silhouette", () => {
    const common = {
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    };
    const parallelogram = createBoundsShapeElement(
      { ...common, id: "draw:data" },
      "parallelogram",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const triangle = createBoundsShapeElement(
      { ...common, id: "draw:hypothesis" },
      "triangle",
      { x: 200, y: 0, width: 100, height: 100 }
    );

    expect(getElementAnchorPoint(parallelogram, "right")).toEqual({
      x: 90,
      y: 50
    });
    expect(getElementAnchorPoint(triangle, "left")).toEqual({
      x: 225,
      y: 50
    });
  });

  it("resolves all three angle endpoints while preserving raw geometry", () => {
    const vertexTarget = shape("draw:vertex-target", 100, 100, 100, 100);
    const measuredAngle = {
      ...angle("draw:angle"),
      geometry: {
        ...angle("draw:angle").geometry,
        vertex: {
          point: { x: -1, y: -1 },
          binding: {
            target: {
              kind: "drawing" as const,
              id: vertexTarget.id
            },
            anchor: "center" as const
          }
        }
      }
    };

    const resolved = resolveWorkspaceBindings(
      workspace([vertexTarget, measuredAngle])
    );
    const result = resolved.elements.find(
      (element) => element.id === measuredAngle.id
    );
    if (result?.type !== "angle") {
      throw new Error("Expected angle");
    }
    expect(result.geometry.vertex.point).toEqual({ x: 150, y: 150 });
    expect(measuredAngle.geometry.vertex.point).toEqual({ x: -1, y: -1 });
  });
});
