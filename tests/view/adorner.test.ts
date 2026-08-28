import { describe, expect, it } from "vitest";

import { adornerFor, hitVertexHandle, moveVertex } from "../../src/view/adorner";
import { connector, dimension, shape, svg, workspace } from "../core/fixtures";
import {
  DEFAULT_ELEMENT_STYLE,
  createBoundsShapeElement,
  getWavePointAt
} from "../../src/core/index";

import type {
  ConnectorElement,
  OrdinaryBoundsShapeElement
} from "../../src/core/index";

const horizontal = (id: string): ConnectorElement => ({
  ...connector(id, "draw:from", "draw:to"),
  routing: "straight",
  geometry: {
    kind: "connector",
    start: { point: { x: 0, y: 100 } },
    end: { point: { x: 200, y: 100 } },
    waypoints: []
  }
});

describe("selection adorner by element nature", () => {
  it("gives SVG its rotated board bounds without exposing internal vertices", () => {
    const base = svg("draw:svg", 10, 20);
    const vector = {
      ...base,
      geometry: { ...base.geometry, rotation: 30 }
    };
    const adorner = adornerFor(workspace([vector]).document, [vector.id]);

    expect(adorner).toMatchObject({
      kind: "bounds",
      bounds: { x: 10, y: 20, width: 200, height: 100 },
      rotation: 30,
      vertices: []
    });
  });

  it("gives a linear element its own vertices instead of a collapsed box", () => {
    const line = horizontal("draw:line");
    const adorner = adornerFor(workspace([line]).document, [line.id]);

    expect(adorner?.kind).toBe("path");
    if (adorner?.kind !== "path") {
      throw new Error("expected a path adorner");
    }
    expect(adorner.vertices.map((vertex) => vertex.id)).toEqual([
      "start",
      "end",
      "curve-insert:1:1"
    ]);
    // The two grabbable points sit at the real ends, not stacked in the middle.
    expect(adorner.vertices[0]?.point).toEqual({ x: 0, y: 100 });
    expect(adorner.vertices[1]?.point).toEqual({ x: 200, y: 100 });
    expect(adorner.vertices[2]).toMatchObject({
      id: "curve-insert:1:1",
      point: { x: 100, y: 100 },
      role: "subdivision"
    });
  });

  it("keeps the spatial anchor for area elements and multi-selection", () => {
    const box = shape("draw:box", 0, 0);
    const line = horizontal("draw:line");
    const document = workspace([box, line]).document;

    const single = adornerFor(document, [box.id]);
    expect(single?.kind).toBe("bounds");
    if (single?.kind !== "bounds") {
      throw new Error("expected a bounds adorner");
    }
    expect(single.outline).toHaveLength(4);

    expect(adornerFor(document, [box.id, line.id])?.kind).toBe("bounds");
  });

  it("places a rotated shape anchor in its local axes", () => {
    const base = shape("draw:rotated", 0, 0, 100, 50);
    const box = {
      ...base,
      geometry: { ...base.geometry, rotation: 90 }
    };
    const adorner = adornerFor(workspace([box]).document, [box.id]);

    if (adorner?.kind !== "bounds") {
      throw new Error("expected a bounds adorner");
    }
    expect(adorner.bounds).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50
    });
    expect(adorner.rotation).toBe(90);
    expect(adorner.outline).toHaveLength(4);
    expect(adorner.outline[0]?.x).toBeCloseTo(75);
    expect(adorner.outline[0]?.y).toBeCloseTo(-25);
  });

  it("keeps one group anchor when a member is rotated", () => {
    const base = shape("draw:rotated", 0, 0, 100, 50);
    const rotated = {
      ...base,
      geometry: { ...base.geometry, rotation: 37 }
    };
    const other = shape("draw:other", 180, 0, 80, 80);
    const adorner = adornerFor(
      workspace([rotated, other]).document,
      [rotated.id, other.id]
    );

    expect(adorner?.kind).toBe("bounds");
    if (adorner?.kind !== "bounds") {
      throw new Error("expected a bounds adorner");
    }
    expect(adorner.outline).toHaveLength(4);

    const mixedAdorner = adornerFor(
      workspace([rotated]).document,
      [rotated.id],
      { x: -20, y: -30, width: 320, height: 180 }
    );
    expect(mixedAdorner?.kind).toBe("bounds");
    if (mixedAdorner?.kind !== "bounds") {
      throw new Error("expected a mixed bounds adorner");
    }
    expect(mixedAdorner.bounds).toEqual({
      x: -20,
      y: -30,
      width: 320,
      height: 180
    });
  });

  it("offers a dimension its measured ends and its offset control", () => {
    const measured = dimension("draw:length");
    const adorner = adornerFor(workspace([measured]).document, [
      measured.id
    ]);

    if (adorner?.kind !== "path") {
      throw new Error("expected a path adorner");
    }
    expect(adorner.vertices.map((vertex) => vertex.role)).toEqual([
      "endpoint",
      "endpoint",
      "control"
    ]);
  });

  it("grabs the nearest vertex within a screen-derived tolerance", () => {
    const line = horizontal("draw:line");
    const adorner = adornerFor(workspace([line]).document, [line.id]);
    if (adorner === null) {
      throw new Error("expected an adorner");
    }

    expect(hitVertexHandle(adorner, { x: 4, y: 102 }, 9)?.id).toBe("start");
    expect(hitVertexHandle(adorner, { x: 100, y: 100 }, 9)?.id).toBe(
      "curve-insert:1:1"
    );
  });

  it("materializes the middle control without changing endpoints", () => {
    const line: ConnectorElement = {
      ...horizontal("draw:line"),
      geometry: {
        ...horizontal("draw:line").geometry,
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
        }
      }
    };
    const curved = moveVertex(
      line,
      "curve-insert:1:1",
      { x: 100, y: 140 }
    );

    expect(curved).toEqual({
      ...line.geometry,
      curve: {
        kind: "multiscale",
        controls: [{ level: 1, index: 1, amplitude: 40 }]
      }
    });

    const straightened =
      curved?.kind === "connector"
        ? moveVertex(
            { ...line, geometry: curved },
            "curve:1:1",
            { x: 100, y: 100 }
          )
        : null;
    expect(straightened).toEqual(line.geometry);
  });

  it("reveals quarter and then eighth controls only where refined", () => {
    const line = horizontal("draw:line");
    const root = moveVertex(
      line,
      "curve-insert:1:1",
      { x: 100, y: 140 }
    );
    if (root?.kind !== "connector") {
      throw new Error("expected root curve geometry");
    }
    const rootElement = { ...line, geometry: root };
    const rootAdorner = adornerFor(
      workspace([rootElement]).document,
      [line.id]
    );
    if (rootAdorner?.kind !== "path") {
      throw new Error("expected root path adorner");
    }
    expect(rootAdorner.vertices.map((vertex) => vertex.id)).toEqual([
      "start",
      "end",
      "curve:1:1",
      "curve-insert:2:1",
      "curve-insert:2:3"
    ]);

    const quarter = moveVertex(
      rootElement,
      "curve-insert:2:1",
      { x: 50, y: 60 }
    );
    if (quarter?.kind !== "connector") {
      throw new Error("expected quarter curve geometry");
    }
    const quarterAdorner = adornerFor(
      workspace([{ ...line, geometry: quarter }]).document,
      [line.id]
    );
    if (quarterAdorner?.kind !== "path") {
      throw new Error("expected quarter path adorner");
    }
    expect(quarterAdorner.vertices.map((vertex) => vertex.id)).toEqual([
      "start",
      "end",
      "curve:1:1",
      "curve:2:1",
      "curve-insert:2:3",
      "curve-insert:3:1",
      "curve-insert:3:3"
    ]);
  });

  it("moves an endpoint and re-answers its binding at the drop point", () => {
    const line = horizontal("draw:line");
    const detached = moveVertex(line, "end", { x: 250, y: 140 });

    expect(detached).toMatchObject({
      kind: "connector",
      start: { point: { x: 0, y: 100 } },
      end: { point: { x: 250, y: 140 } }
    });

    const bound = moveVertex(line, "end", { x: 250, y: 140 }, {
      target: { kind: "drawing", id: "draw:box" },
      anchor: "left"
    });
    expect(bound).toMatchObject({
      end: { binding: { target: { id: "draw:box" }, anchor: "left" } }
    });

    const rebound = moveVertex(
      bound === null || bound.kind !== "connector"
        ? line
        : { ...line, geometry: bound },
      "end",
      { x: 300, y: 100 },
      null
    );
    expect(
      rebound !== null && rebound.kind === "connector"
        ? rebound.end.binding
        : "unset"
    ).toBeUndefined();
  });

  it("offers the direct construction controls each ordinary form owns", () => {
    const cases = [
      {
        shape: "rectangle",
        handles: ["shape:corner-radius"],
        id: "shape:corner-radius",
        point: { x: 28.4, y: 28.4 },
        parameter: "cornerRadius",
        value: 0.3
      },
      {
        shape: "rounded-rectangle",
        handles: ["shape:corner-radius"],
        id: "shape:corner-radius",
        point: { x: 35.2, y: 35.2 },
        parameter: "cornerRadius",
        value: 0.4
      },
      {
        shape: "ellipse",
        geometry: { rings: 1 },
        handles: ["shape:inner-radius"],
        id: "shape:inner-radius",
        point: { x: 80, y: 50 },
        parameter: "innerRadius",
        value: 0.6
      },
      {
        shape: "diamond",
        handles: ["shape:waist", "shape:corner-radius"],
        id: "shape:waist",
        point: { x: 75, y: 70 },
        parameter: "waist",
        value: 0.7
      },
      {
        shape: "triangle",
        handles: [
          "shape:corner-radius",
          "shape:triangle-point:0",
          "shape:triangle-point:1",
          "shape:triangle-point:2"
        ],
        id: "shape:triangle-point:0",
        point: { x: 25.4, y: 25.4 },
        parameter: "vertices",
        value: [{ x: 0.2, y: 0.2 }]
      },
      {
        shape: "hexagon",
        handles: ["shape:inset", "shape:corner-radius"],
        id: "shape:inset",
        point: { x: 40, y: 0 },
        parameter: "inset",
        value: 0.4
      },
      {
        shape: "parallelogram",
        handles: [
          "shape:skew",
          "shape:vertical-skew",
          "shape:corner-radius"
        ],
        id: "shape:skew",
        point: { x: 20, y: 20 },
        parameter: "skew",
        value: -0.3
      },
      {
        shape: "cylinder",
        handles: ["shape:cap-ratio"],
        id: "shape:cap-ratio",
        point: { x: 0, y: 20 },
        parameter: "capRatio",
        value: 0.4
      },
      {
        shape: "cycle",
        handles: ["shape:cycle-gap"],
        id: "shape:cycle-gap",
        point: {
          x: 50 + Math.cos(-Math.PI / 6) * 50,
          y: 50 + Math.sin(-Math.PI / 6) * 50
        },
        parameter: "gapAngle",
        value: 30
      }
    ] as const;
    const base = (id: string) => ({
      id,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    });

    for (const testCase of cases) {
      const created = createBoundsShapeElement(
        base(`draw:${testCase.shape}`),
        testCase.shape,
        { x: 0, y: 0, width: 100, height: 100 }
      );
      const element = (
        "geometry" in testCase
          ? {
              ...created,
              geometry: { ...created.geometry, ...testCase.geometry }
            }
          : created
      ) as OrdinaryBoundsShapeElement;
      const adorner = adornerFor(workspace([element]).document, [element.id]);
      expect(adorner?.kind, testCase.shape).toBe("bounds");
      if (adorner?.kind !== "bounds") {
        throw new Error(`expected ${testCase.shape} bounds adorner`);
      }
      expect(
        adorner.vertices.map((vertex) => vertex.id),
        testCase.shape
      ).toEqual(testCase.handles);
      if (testCase.shape === "rectangle") {
        expect(adorner.vertices[0]?.point).toEqual({ x: 8, y: 8 });
      }

      const moved = moveVertex(
        element,
        testCase.id,
        testCase.point
      );
      expect(moved, testCase.shape).not.toBeNull();
      const actual = (moved as unknown as Record<string, unknown>)[
        testCase.parameter
      ];
      if (typeof testCase.value === "number") {
        expect(actual, testCase.shape).toBeTypeOf("number");
        expect(actual as number, testCase.shape).toBeCloseTo(testCase.value);
      } else {
        expect(
          (actual as readonly unknown[])[0],
          testCase.shape
        ).toEqual(testCase.value[0]);
      }
    }
  });

  it("rotates an ordinary control with the form while preserving local editing", () => {
    const triangle = createBoundsShapeElement(
      {
        id: "draw:rotated-triangle",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "triangle",
      { x: 0, y: 0, width: 100, height: 100 },
      90
    );
    const adorner = adornerFor(workspace([triangle]).document, [triangle.id]);
    if (adorner?.kind !== "bounds") {
      throw new Error("expected rotated triangle bounds adorner");
    }
    const firstPoint = adorner.vertices.find(
      (vertex) => vertex.id === "shape:triangle-point:0"
    );
    expect(firstPoint?.point.x).toBeCloseTo(91);
    expect(firstPoint?.point.y).toBeCloseTo(50);

    const moved = moveVertex(triangle, "shape:triangle-point:0", {
        x: 74.6,
        y: 74.6
      });
    expect(moved).not.toBeNull();
    expect(
      moved !== null && "vertices" in moved ? moved.vertices[0] : null
    ).toEqual({ x: 0.8, y: 0.2 });
  });

  it("offers direct scientific controls beside boundary resize", () => {
    const base = (id: string) => ({
      id,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    });
    const wave = createBoundsShapeElement(
      base("draw:wave"),
      "wave",
      { x: 0, y: 0, width: 300, height: 80 }
    );
    const waveAdorner = adornerFor(workspace([wave]).document, [wave.id]);
    expect(waveAdorner?.kind).toBe("bounds");
    if (waveAdorner?.kind !== "bounds") {
      throw new Error("expected wave bounds adorner");
    }
    expect(waveAdorner.vertices.map((vertex) => vertex.id)).toEqual([
      "scientific:cycles",
      "scientific:phase",
      "scientific:detail:0",
      "scientific:detail:1",
      "scientific:detail:2"
    ]);
    const detailHandles = waveAdorner.vertices.slice(2);
    expect(detailHandles.map((handle) => handle.point.x)).toEqual(
      [...detailHandles]
        .map((handle) => handle.point.x)
        .sort((left, right) => left - right)
    );
    for (const handle of detailHandles) {
      expect(handle.point.y).toBeCloseTo(
        getWavePointAt(wave, handle.point.x / 300).y
      );
    }
    expect(moveVertex(wave, "scientific:cycles", { x: 60, y: 40 })).toMatchObject({
      cycles: 5,
      phase: 0
    });
    expect(moveVertex(wave, "scientific:phase", { x: 50, y: 40 })).toMatchObject({
      cycles: 3,
      phase: 270
    });
    const halfScaleHandle = detailHandles[0];
    if (halfScaleHandle === undefined) {
      throw new Error("expected 1/2 detail handle");
    }
    const waveWithDetail = {
      ...wave,
      geometry: {
        ...wave.geometry,
        details: [
          { amplitude: 0.4, shift: 0 },
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 }
        ]
      }
    };
    const strengthTarget = getWavePointAt(
      waveWithDetail,
      halfScaleHandle.point.x / 300
    );
    const strengthened = moveVertex(
      wave,
      "scientific:detail:0",
      strengthTarget
    );
    if (
      strengthened === null ||
      !("details" in strengthened)
    ) {
      throw new Error("expected wave geometry");
    }
    expect(strengthened.details[0]?.amplitude).toBeCloseTo(0.4);
    expect(strengthened.details.slice(1)).toEqual(wave.geometry.details.slice(1));

    const detailedAdorner = adornerFor(
      workspace([waveWithDetail]).document,
      [waveWithDetail.id]
    );
    const detailedHandle = detailedAdorner?.vertices[2];
    if (detailedHandle === undefined) {
      throw new Error("expected detailed wave handle");
    }
    const shifted = moveVertex(
      waveWithDetail,
      "scientific:detail:0",
      {
        x:
          detailedHandle.point.x +
          waveWithDetail.geometry.bounds.width /
            waveWithDetail.geometry.cycles /
            2 /
            4,
        y: detailedHandle.point.y
      }
    );
    if (shifted === null || !("details" in shifted)) {
      throw new Error("expected shifted wave geometry");
    }
    expect(shifted.details[0]?.amplitude).toBeCloseTo(0.4);
    expect(shifted.details[0]?.shift).toBeCloseTo(90);
    expect(shifted.details.slice(1)).toEqual(
      waveWithDetail.geometry.details.slice(1)
    );

    const axis = createBoundsShapeElement(
      base("draw:axis"),
      "axis",
      { x: 0, y: 0, width: 200, height: 120 }
    );
    const axisAdorner = adornerFor(workspace([axis]).document, [axis.id]);
    expect(axisAdorner?.vertices.map((vertex) => vertex.id)).toEqual([
      "scientific:axis-x",
      "scientific:axis-y",
      "scientific:tick-step"
    ]);
    expect(
      moveVertex(axis, "scientific:tick-step", { x: 25, y: 120 })
    ).toMatchObject({ tickStep: 25 });
    expect(
      moveVertex(axis, "scientific:axis-x", { x: 300, y: 120 })
    ).toMatchObject({
      bounds: { x: 0, y: 0, width: 300, height: 120 }
    });
    expect(
      moveVertex(axis, "scientific:axis-y", { x: 0, y: 20 })
    ).toMatchObject({
      bounds: { x: 0, y: 20, width: 200, height: 100 }
    });

    const plainArc = createBoundsShapeElement(
      base("draw:arc"),
      "arc",
      { x: 0, y: 0, width: 200, height: 100 }
    );
    const arc = {
      ...plainArc,
      geometry: { ...plainArc.geometry, rings: 2 }
    };
    const arcAdorner = adornerFor(workspace([arc]).document, [arc.id]);
    expect(arcAdorner?.vertices.map((vertex) => vertex.id)).toEqual([
      "scientific:arc-start",
      "scientific:arc-end",
      "scientific:arc-inner"
    ]);
    expect(
      moveVertex(arc, "scientific:arc-end", { x: 200, y: 50 })
    ).toMatchObject({ startAngle: 210, sweepAngle: 150 });
    expect(
      moveVertex(arc, "scientific:arc-inner", { x: 160, y: 50 })
    ).toMatchObject({ innerRadius: 0.6, rings: 2 });

    const brace = createBoundsShapeElement(
      base("draw:brace"),
      "brace",
      { x: 0, y: 0, width: 40, height: 200 }
    );
    const braceAdorner = adornerFor(workspace([brace]).document, [brace.id]);
    expect(braceAdorner?.vertices.map((vertex) => vertex.id)).toEqual([
      "scientific:brace-depth",
      "scientific:brace-center"
    ]);
    expect(
      moveVertex(brace, "scientific:brace-depth", { x: 20, y: 50 })
    ).toMatchObject({ depth: 0.5 });
    expect(
      moveVertex(brace, "scientific:brace-center", { x: 40, y: 140 })
    ).toMatchObject({ center: 0.7 });
    const squareBrace = {
      ...brace,
      geometry: { ...brace.geometry, variant: "square" as const }
    };
    expect(
      adornerFor(workspace([squareBrace]).document, [squareBrace.id])?.vertices.map(
        (vertex) => vertex.id
      )
    ).toEqual(["scientific:brace-depth"]);
  });

  it("turns an offset drag into a signed distance from the measured line", () => {
    const measured: ReturnType<typeof dimension> = {
      ...dimension("draw:length"),
      geometry: {
        kind: "dimension",
        start: { point: { x: 0, y: 0 } },
        end: { point: { x: 100, y: 0 } },
        offset: 0
      }
    };

    const moved = moveVertex(measured, "offset", { x: 50, y: -30 });
    expect(
      moved !== null && moved.kind === "dimension" ? moved.offset : null
    ).toBeCloseTo(-30);
  });

  it("rejects a vertex id that names no point", () => {
    const line = horizontal("draw:line");
    expect(moveVertex(line, "waypoint:4", { x: 0, y: 0 })).toBeNull();
  });
});
