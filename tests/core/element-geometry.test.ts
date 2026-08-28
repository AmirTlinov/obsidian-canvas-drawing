import { describe, expect, it } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  connectorCurveSampleAt,
  connectorPathMidpoint,
  createBoundsShapeElement,
  getBoundsShapeSilhouette,
  getConnectorPath,
  getElementBounds,
  type ConnectorCurveControl,
  type ConnectorElement,
  type DrawingDocument
} from "../../src/core";
import { hitTestDrawing } from "../../src/view/selection";

const horizontal = (
  controls: readonly ConnectorCurveControl[] = []
): ConnectorElement => ({
  id: "draw:curve",
  type: "connector",
  routing: "straight",
  plane: "foreground",
  zIndex: 0,
  style: { ...DEFAULT_ELEMENT_STYLE, fill: null },
  geometry: {
    kind: "connector",
    start: { point: { x: 0, y: 100 } },
    end: { point: { x: 200, y: 100 } },
    waypoints: [],
    ...(controls.length === 0
      ? {}
      : { curve: { kind: "multiscale" as const, controls } })
  }
});

describe("ordinary parametric shape geometry", () => {
  const base = (id: string) => ({
    id,
    plane: "foreground" as const,
    zIndex: 0,
    style: { ...DEFAULT_ELEMENT_STYLE, fill: "#ffffff" }
  });
  const bounds = { x: 0, y: 0, width: 100, height: 100 };

  it("derives every ordinary silhouette from its own semantic parameter", () => {
    const rectangle = createBoundsShapeElement(
      base("draw:rectangle"),
      "rectangle",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...rectangle,
        geometry: { ...rectangle.geometry, cornerRadius: 0.3 }
      })
    ).toMatchObject({ kind: "rectangle", radius: 30 });

    const rounded = createBoundsShapeElement(
      base("draw:rounded"),
      "rounded-rectangle",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...rounded,
        geometry: { ...rounded.geometry, cornerRadius: 0 }
      })
    ).toMatchObject({ kind: "rectangle", radius: 0 });

    const ellipse = createBoundsShapeElement(
      base("draw:ellipse"),
      "ellipse",
      bounds
    );
    const ellipseRings = getBoundsShapeSilhouette({
      ...ellipse,
      geometry: { ...ellipse.geometry, innerRadius: 0.4, rings: 3 }
    });
    expect(ellipseRings).toMatchObject({
      kind: "ellipse",
      innerRadius: 0.4
    });
    if (ellipseRings.kind === "ellipse") {
      expect(ellipseRings.ringRadii).toHaveLength(3);
      expect(ellipseRings.ringRadii[0]).toBeCloseTo(0.8);
      expect(ellipseRings.ringRadii[1]).toBeCloseTo(0.6);
      expect(ellipseRings.ringRadii[2]).toBeCloseTo(0.4);
    }

    const diamond = createBoundsShapeElement(
      base("draw:diamond"),
      "diamond",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...diamond,
        geometry: {
          ...diamond.geometry,
          waist: 0.8,
          cornerRadius: 0.2
        }
      })
    ).toMatchObject({
      kind: "polygon",
      points: [
        { x: 50, y: 0 },
        { x: 100, y: 80 },
        { x: 50, y: 100 },
        { x: 0, y: 80 }
      ],
      cornerRadius: 0.2
    });

    const triangle = createBoundsShapeElement(
      base("draw:triangle"),
      "triangle",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...triangle,
        geometry: {
          ...triangle.geometry,
          vertices: [
            { x: 0.2, y: 0 },
            triangle.geometry.vertices[1],
            triangle.geometry.vertices[2]
          ]
        }
      })
    ).toMatchObject({
      kind: "polygon",
      points: [
        { x: 20, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 }
      ]
    });

    const hexagon = createBoundsShapeElement(
      base("draw:hexagon"),
      "hexagon",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...hexagon,
        geometry: { ...hexagon.geometry, inset: 0.4 }
      })
    ).toMatchObject({
      kind: "polygon",
      points: [
        { x: 40, y: 0 },
        { x: 60, y: 0 },
        { x: 100, y: 50 },
        { x: 60, y: 100 },
        { x: 40, y: 100 },
        { x: 0, y: 50 }
      ]
    });
    const nineSided = getBoundsShapeSilhouette({
      ...hexagon,
      geometry: {
        ...hexagon.geometry,
        sides: 9,
        cornerRadius: 0.12
      }
    });
    expect(nineSided).toMatchObject({
      kind: "polygon",
      cornerRadius: 0.12
    });
    if (nineSided.kind === "polygon") {
      expect(nineSided.points).toHaveLength(9);
      expect(nineSided.points[0]).toEqual({ x: 50, y: 0 });
    }

    const parallelogram = createBoundsShapeElement(
      base("draw:parallelogram"),
      "parallelogram",
      bounds
    );
    expect(
      getBoundsShapeSilhouette({
        ...parallelogram,
        geometry: {
          ...parallelogram.geometry,
          skew: -0.3,
          verticalSkew: 0.2
        }
      })
    ).toMatchObject({
      kind: "polygon",
      points: [
        { x: 0, y: 20 },
        { x: 70, y: 0 },
        { x: 100, y: 80 },
        { x: 30, y: 100 }
      ]
    });

    const cylinder = createBoundsShapeElement(
      base("draw:cylinder"),
      "cylinder",
      bounds
    );
    const structuredCylinder = getBoundsShapeSilhouette({
      ...cylinder,
      geometry: { ...cylinder.geometry, capRatio: 0.4, levels: 3 }
    });
    expect(structuredCylinder).toMatchObject({
      kind: "cylinder",
      capHeight: 40
    });
    if (structuredCylinder.kind === "cylinder") {
      expect(structuredCylinder.seams).toHaveLength(3);
    }

    const cycle = createBoundsShapeElement(
      base("draw:cycle"),
      "cycle",
      bounds
    );
    const defaultCycle = getBoundsShapeSilhouette(cycle);
    const openedCycle = getBoundsShapeSilhouette({
      ...cycle,
      geometry: { ...cycle.geometry, gapAngle: 45 }
    });
    expect(openedCycle).toMatchObject({ kind: "cycle" });
    expect(openedCycle).not.toEqual(defaultCycle);
    const reversedCycle = getBoundsShapeSilhouette({
      ...cycle,
      geometry: { ...cycle.geometry, direction: "counterclockwise" }
    });
    if (
      defaultCycle.kind === "cycle" &&
      reversedCycle.kind === "cycle"
    ) {
      expect(reversedCycle.arcs[0].start).toEqual(defaultCycle.arcs[0].end);
      expect(reversedCycle.arcs[0].end).toEqual(defaultCycle.arcs[0].start);
      expect(reversedCycle.arcs[0].sweep).toBe(0);
    }
  });

  it("treats the opened center of an ellipse ring as empty", () => {
    const ellipse = createBoundsShapeElement(
      base("draw:ring"),
      "ellipse",
      bounds
    );
    const ring = {
      ...ellipse,
      geometry: { ...ellipse.geometry, innerRadius: 0.6, rings: 1 }
    };
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [ring]
    };

    expect(hitTestDrawing(document, { x: 50, y: 50 }, 0)).toBeNull();
    expect(hitTestDrawing(document, { x: 85, y: 50 }, 0)?.id).toBe(ring.id);
  });
});

describe("scientific shape geometry", () => {
  const base = (id: string) => ({
    id,
    plane: "foreground" as const,
    zIndex: 0,
    style: { ...DEFAULT_ELEMENT_STYLE, fill: null }
  });

  it("derives wavelength from total span and an integer cycle count", () => {
    const wave = createBoundsShapeElement(
      base("draw:wave"),
      "wave",
      { x: 10, y: 20, width: 240, height: 80 }
    );
    const configured = {
      ...wave,
      geometry: { ...wave.geometry, cycles: 4, phase: 0 }
    };
    const silhouette = getBoundsShapeSilhouette(configured);

    expect(silhouette.kind).toBe("wave");
    if (silhouette.kind !== "wave") {
      throw new Error("expected wave silhouette");
    }
    expect(silhouette.segments).toHaveLength(16);
    expect(silhouette.points[0]).toEqual({ x: 10, y: 60 });
    expect(silhouette.points.at(-1)).toEqual({ x: 250, y: 60 });
    expect(silhouette.points.some((point) => point.y < 21)).toBe(true);
    expect(silhouette.points.some((point) => point.y > 99)).toBe(true);
  });

  it("composes one wave from dyadic waves without escaping its amplitude", () => {
    const wave = createBoundsShapeElement(
      base("draw:nested-wave"),
      "wave",
      { x: 0, y: 0, width: 320, height: 100 }
    );
    const plain = getBoundsShapeSilhouette({
      ...wave,
      geometry: { ...wave.geometry, cycles: 2 }
    });
    const nested = getBoundsShapeSilhouette({
      ...wave,
      geometry: {
        ...wave.geometry,
        cycles: 2,
        details: [
          { amplitude: 0.35, shift: 0 },
          { amplitude: 0.35 ** 2, shift: 0 },
          { amplitude: 0.35 ** 3, shift: 0 }
        ]
      }
    });
    expect(plain.kind).toBe("wave");
    expect(nested.kind).toBe("wave");
    if (plain.kind !== "wave" || nested.kind !== "wave") {
      throw new Error("expected wave silhouettes");
    }
    expect(plain.segments).toHaveLength(8);
    expect(nested.segments).toHaveLength(64);
    expect(nested.points).not.toEqual(plain.points);
    expect(Math.min(...nested.points.map((point) => point.y))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...nested.points.map((point) => point.y))).toBeLessThanOrEqual(100);
  });

  it("moves each nested wave without shifting the base period", () => {
    const wave = createBoundsShapeElement(
      base("draw:shifted-detail"),
      "wave",
      { x: 0, y: 0, width: 320, height: 100 }
    );
    const configured = {
      ...wave,
      geometry: {
        ...wave.geometry,
        cycles: 2,
        details: [
          { amplitude: 0.4, shift: 0 },
          { amplitude: 0.2, shift: 0 },
          { amplitude: 0, shift: 0 }
        ]
      }
    };
    const unshifted = getBoundsShapeSilhouette(configured);
    const shifted = getBoundsShapeSilhouette({
      ...configured,
      geometry: {
        ...configured.geometry,
        details: [
          { amplitude: 0.4, shift: 90 },
          { amplitude: 0.2, shift: -45 },
          { amplitude: 0, shift: 0 }
        ]
      }
    });
    expect(unshifted.kind).toBe("wave");
    expect(shifted.kind).toBe("wave");
    if (unshifted.kind === "wave" && shifted.kind === "wave") {
      expect(shifted.segments).toHaveLength(unshifted.segments.length);
      expect(shifted.points).not.toEqual(unshifted.points);
      expect(shifted.points[0]?.x).toBe(unshifted.points[0]?.x);
      expect(shifted.points.at(-1)?.x).toBe(unshifted.points.at(-1)?.x);
    }
  });

  it("keeps arc endpoints on one ellipse and exposes the requested sweep", () => {
    const arc = createBoundsShapeElement(
      base("draw:arc"),
      "arc",
      { x: 0, y: 0, width: 200, height: 100 }
    );
    const configured = {
      ...arc,
      geometry: {
        ...arc.geometry,
        startAngle: 0,
        sweepAngle: 270,
        rings: 3,
        innerRadius: 0.4
      }
    };
    const silhouette = getBoundsShapeSilhouette(configured);

    expect(silhouette.kind).toBe("arc");
    if (silhouette.kind !== "arc") {
      throw new Error("expected arc silhouette");
    }
    expect(silhouette.arcs[0]?.start).toEqual({ x: 200, y: 50 });
    expect(silhouette.arcs[0]?.end.x).toBeCloseTo(100);
    expect(silhouette.arcs[0]?.end.y).toBeCloseTo(0);
    expect(silhouette.arcs[0]?.largeArc).toBe(1);
    expect(silhouette.arcs).toHaveLength(4);
    expect(silhouette.arcs.at(-1)?.radiusX).toBeCloseTo(40);
    expect(silhouette.arcs.at(-1)?.radiusY).toBeCloseTo(20);
  });

  it("derives axis ticks and both brace variants from their one owner", () => {
    const axis = createBoundsShapeElement(
      base("draw:axis"),
      "axis",
      { x: 0, y: 0, width: 120, height: 80 }
    );
    const axisSilhouette = getBoundsShapeSilhouette({
      ...axis,
      geometry: { ...axis.geometry, tickStep: 20 }
    });
    expect(axisSilhouette.kind).toBe("axis");
    if (axisSilhouette.kind !== "axis") {
      throw new Error("expected axis silhouette");
    }
    expect(axisSilhouette.ticks).toHaveLength(8);

    const denseAxis = getBoundsShapeSilhouette({
      ...axis,
      geometry: {
        ...axis.geometry,
        bounds: { x: 0, y: 0, width: 100_000, height: 100_000 },
        tickStep: 1
      }
    });
    expect(denseAxis.kind).toBe("axis");
    if (denseAxis.kind === "axis") {
      expect(denseAxis.ticks.length).toBeGreaterThan(0);
      expect(denseAxis.ticks.length).toBeLessThanOrEqual(512);
    }

    const brace = createBoundsShapeElement(
      base("draw:brace"),
      "brace",
      { x: 0, y: 0, width: 48, height: 240 }
    );
    const curly = getBoundsShapeSilhouette(brace);
    const square = getBoundsShapeSilhouette({
      ...brace,
      geometry: { ...brace.geometry, variant: "square" }
    });
    expect(curly.kind).toBe("brace");
    expect(square.kind).toBe("brace");
    if (curly.kind === "brace" && square.kind === "brace") {
      expect(curly.segments).toHaveLength(8);
      expect(square.segments).toHaveLength(3);
      expect(curly.points).not.toEqual(square.points);
      expect(curly.segments[0]?.start).toEqual({ x: 48, y: 0 });
      expect(curly.segments[0]?.control1.x).toBe(48);
      expect(curly.segments[0]?.control1.y).toBeCloseTo(9.6);
      expect(curly.segments[0]?.end.x).toBeCloseTo(21.6048);
      expect(curly.segments[0]?.end.y).toBeCloseTo(28.8);
      expect(curly.segments[3]?.end).toEqual({ x: 48, y: 120 });
    }
  });
});

describe("connector multiscale curve geometry", () => {
  it("turns the root 1/2 control into a smooth cubic path", () => {
    const connector = horizontal([{ level: 1, index: 1, amplitude: 40 }]);
    const path = getConnectorPath(connector);

    expect(path.kind).toBe("curve");
    if (path.kind !== "curve") {
      throw new Error("expected multiscale curve geometry");
    }
    expect(path.segments).toHaveLength(2);
    expect(path.segments[0]?.start).toEqual({ x: 0, y: 100 });
    expect(path.midpoint).toEqual({ x: 100, y: 140 });
    expect(path.segments[1]?.end).toEqual({ x: 200, y: 100 });
    expect(path.points).toContainEqual(path.midpoint);
    expect(connectorPathMidpoint(connector)).toEqual(path.midpoint);
  });

  it("refines one half without changing the opposite half", () => {
    const parent = horizontal([{ level: 1, index: 1, amplitude: 40 }]);
    const refined = horizontal([
      { level: 1, index: 1, amplitude: 40 },
      { level: 2, index: 1, amplitude: -60 }
    ]);

    expect(connectorCurveSampleAt(refined.geometry, 0.25).point).toEqual({
      x: 50,
      y: 60
    });
    expect(connectorCurveSampleAt(refined.geometry, 0.5).point).toEqual({
      x: 100,
      y: 140
    });
    expect(connectorCurveSampleAt(refined.geometry, 0.75).point).toEqual(
      connectorCurveSampleAt(parent.geometry, 0.75).point
    );
  });

  it("lets an eighth-scale control change only its quarter interval", () => {
    const quarter = horizontal([
      { level: 1, index: 1, amplitude: 30 },
      { level: 2, index: 1, amplitude: -45 }
    ]);
    const eighth = horizontal([
      { level: 1, index: 1, amplitude: 30 },
      { level: 2, index: 1, amplitude: -45 },
      { level: 3, index: 1, amplitude: 25 }
    ]);

    expect(connectorCurveSampleAt(eighth.geometry, 0.125).point).not.toEqual(
      connectorCurveSampleAt(quarter.geometry, 0.125).point
    );
    for (const parameter of [0.25, 0.5, 0.75]) {
      expect(connectorCurveSampleAt(eighth.geometry, parameter).point).toEqual(
        connectorCurveSampleAt(quarter.geometry, parameter).point
      );
    }
  });

  it("includes the curved silhouette in bounds and hit-testing", () => {
    const connector = horizontal([{ level: 1, index: 1, amplitude: 40 }]);
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [connector]
    };

    expect(getElementBounds(connector)).toEqual({
      x: 0,
      y: 100,
      width: 200,
      height: 40
    });
    expect(hitTestDrawing(document, { x: 100, y: 140 }, 2)?.id).toBe(
      connector.id
    );
    expect(hitTestDrawing(document, { x: 100, y: 100 }, 2)).toBeNull();
  });

  it("keeps an omitted curve on the straight path", () => {
    expect(getConnectorPath(horizontal()).kind).toBe("polyline");
  });
});
