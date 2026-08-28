import { describe, expect, it } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  createBoundsShapeElement
} from "../../src/core/index";
import {
  angleDisplayGeometry,
  boundsShapeResizeOutline,
  boundsShapeLabelGrabOffset,
  boundsShapeLabelPositionAt,
  drawingLabelPlacement,
  drawingResizeOutline,
  hitDrawingResizeBoundary,
  hitBoundsShapeLabel,
  hitBoundsShapeResizeBoundary,
  hitRectResizeBoundary,
  hitTestDrawingResizeBoundary,
  hitTestDrawing,
  resizeBoundsFromHandle,
  scaleGeometry,
  selectionBounds,
  translateGeometry,
  visualElementBounds
} from "../../src/view/selection";

import type {
  OrdinaryBoundsShapeKind,
  ConnectorGeometry,
  DrawingDocument,
  ShapeElement,
  StrokeElement
} from "../../src/core/index";
import { svg } from "./fixtures";

const rectangle: ShapeElement = {
  id: "draw:rectangle",
  type: "shape",
  shape: "rectangle",
  plane: "background",
  zIndex: 0,
  style: DEFAULT_ELEMENT_STYLE,
  geometry: {
    kind: "shape",
    bounds: { x: 10, y: 20, width: 100, height: 50 },
    rotation: 0,
    cornerRadius: 0
  }
};

const stroke: StrokeElement = {
  id: "draw:stroke",
  type: "stroke",
  brush: "pen",
  plane: "foreground",
  zIndex: 0,
  style: { ...DEFAULT_ELEMENT_STYLE, strokeWidth: 4 },
  geometry: {
    kind: "stroke",
    points: [
      { x: 20, y: 30 },
      { x: 80, y: 30 }
    ]
  }
};

const document: DrawingDocument = {
  schema: CURRENT_DRAWING_SCHEMA,
  elements: [rectangle, stroke]
};

describe("drawing selection geometry", () => {
  it("hits the top foreground element and computes a combined selection", () => {
    expect(hitTestDrawing(document, { x: 30, y: 30 })?.id).toBe(
      "draw:stroke"
    );
    expect(
      selectionBounds(document, ["draw:rectangle", "draw:stroke"])
    ).toEqual({ x: 10, y: 20, width: 100, height: 50 });
    expect(visualElementBounds(stroke)).toEqual({
      x: 18,
      y: 28,
      width: 64,
      height: 4
    });
  });

  it("includes a freehand label in the same visible and hittable whole", () => {
    const labelled = { ...stroke, label: "Trace" };
    const labelledDocument: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [labelled]
    };

    expect(hitTestDrawing(labelledDocument, { x: 10, y: 30 }, 0)?.id).toBe(
      labelled.id
    );
    const bounds = visualElementBounds(labelled);
    expect(bounds?.x).toBeLessThan(18);
    expect(bounds?.width).toBeGreaterThan(64);
  });

  it("places and constrains a movable label inside shape bounds", () => {
    const labelled = {
      ...createBoundsShapeElement(
        {
          id: "draw:moving-label",
          plane: "foreground" as const,
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE,
          label: "Frame"
        },
        "rectangle",
        { x: 0, y: 0, width: 200, height: 100 }
      ),
      labelPosition: { x: 0.25, y: 0.75 }
    };

    expect(drawingLabelPlacement(labelled)?.point).toEqual({ x: 50, y: 75 });
    expect(hitBoundsShapeLabel(labelled, { x: 50, y: 75 })).toBe(true);
    const exactInsets = { left: 20, right: 30, top: 8, bottom: 12 };
    expect(
      hitBoundsShapeLabel(labelled, { x: 79, y: 75 }, 0, exactInsets)
    ).toBe(true);
    expect(
      hitBoundsShapeLabel(labelled, { x: 81, y: 75 }, 0, exactInsets)
    ).toBe(false);

    const grabPoint = { x: 62, y: 80 };
    const grabOffset = boundsShapeLabelGrabOffset(labelled, grabPoint);
    expect(grabOffset).toEqual({ x: 12, y: 5 });
    expect(
      boundsShapeLabelPositionAt(
        labelled,
        { x: 112, y: 60 },
        { paintInsets: exactInsets, grabOffset }
      )
    ).toEqual({ x: 0.5, y: 0.55 });
    expect(
      boundsShapeLabelPositionAt(
        labelled,
        { x: 106, y: 55 },
        { paintInsets: exactInsets, centerSnapDistance: 8 }
      )
    ).toEqual({ x: 0.5, y: 0.5 });
    expect(
      boundsShapeLabelPositionAt(
        labelled,
        { x: 107, y: 55 },
        { paintInsets: exactInsets, centerSnapDistance: 8 }
      )
    ).toEqual({ x: 0.535, y: 0.55 });
    const rotated = {
      ...labelled,
      geometry: { ...labelled.geometry, rotation: 90 }
    };
    expect(hitBoundsShapeLabel(rotated, { x: 75, y: 0 })).toBe(true);
    const rotatedPosition = boundsShapeLabelPositionAt(rotated, {
      x: 75,
      y: 0
    });
    expect(rotatedPosition.x).toBeCloseTo(0.25);
    expect(rotatedPosition.y).toBeCloseTo(0.75);
    const rotatedGrabOffset = boundsShapeLabelGrabOffset(rotated, {
      x: 70,
      y: 12
    });
    expect(rotatedGrabOffset).toEqual({ x: 12, y: 5 });
    expect(
      boundsShapeLabelPositionAt(
        rotated,
        { x: 90, y: 62 },
        { paintInsets: exactInsets, grabOffset: rotatedGrabOffset }
      )
    ).toEqual({ x: 0.5, y: 0.55 });
    expect(
      boundsShapeLabelPositionAt(
        rotated,
        { x: 95, y: 56 },
        { paintInsets: exactInsets, centerSnapDistance: 8 }
      )
    ).toEqual({ x: 0.5, y: 0.5 });

    const constrained = boundsShapeLabelPositionAt(
      labelled,
      { x: 1_000, y: -1_000 },
      { paintInsets: exactInsets }
    );
    expect(constrained).toEqual({ x: 0.85, y: 0.08 });
  });

  it("produces absolute translated and resized geometries", () => {
    expect(
      translateGeometry(rectangle.geometry, { x: 15, y: -5 })
    ).toEqual({
      kind: "shape",
      bounds: { x: 25, y: 15, width: 100, height: 50 },
      rotation: 0,
      cornerRadius: 0
    });

    const resized = resizeBoundsFromHandle(
      { x: 10, y: 20, width: 100, height: 50 },
      "south-east",
      { x: 210, y: 120 }
    );
    expect(resized).toEqual({ x: 10, y: 20, width: 200, height: 100 });
    expect(
      scaleGeometry(
        rectangle.geometry,
        { x: 10, y: 20, width: 100, height: 50 },
        resized
      )
    ).toEqual({
      kind: "shape",
      bounds: { x: 10, y: 20, width: 200, height: 100 },
      rotation: 0,
      cornerRadius: 0
    });

    const connector: ConnectorGeometry = {
      kind: "connector",
      start: { point: { x: 0, y: 0 } },
      end: { point: { x: 200, y: 0 } },
      waypoints: [],
      curve: {
        kind: "multiscale",
        controls: [
          { level: 1, index: 1, amplitude: 40 },
          { level: 2, index: 1, amplitude: -55 }
        ]
      }
    };
    expect(
      scaleGeometry(
        connector,
        { x: 0, y: -50, width: 200, height: 100 },
        { x: 0, y: -100, width: 400, height: 200 }
      )
    ).toMatchObject({
      start: { point: { x: 0, y: 0 } },
      end: { point: { x: 400, y: 0 } },
      curve: {
        controls: [
          { level: 1, index: 1, amplitude: 80 },
          { level: 2, index: 1, amplitude: -110 }
        ]
      }
    });
  });

  it("hits bounds shapes by their canonical silhouettes", () => {
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    const shape = (id: string, kind: OrdinaryBoundsShapeKind): ShapeElement =>
      createBoundsShapeElement(
        {
          id,
          plane: "foreground",
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE
        },
        kind,
        bounds
      );

    expect(
      hitTestDrawing(
        { schema: CURRENT_DRAWING_SCHEMA, elements: [shape("triangle", "triangle")] },
        { x: 5, y: 5 }
      )
    ).toBeNull();
    expect(
      hitTestDrawing(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [shape("parallelogram", "parallelogram")]
        },
        { x: 1, y: 1 }
      )
    ).toBeNull();
    expect(
      hitTestDrawing(
        { schema: CURRENT_DRAWING_SCHEMA, elements: [shape("hexagon", "hexagon")] },
        { x: 50, y: 50 }
      )?.id
    ).toBe("hexagon");
    expect(
      hitTestDrawing(
        { schema: CURRENT_DRAWING_SCHEMA, elements: [shape("cylinder", "cylinder")] },
        { x: 50, y: 50 }
      )?.id
    ).toBe("cylinder");
    expect(
      hitTestDrawing(
        { schema: CURRENT_DRAWING_SCHEMA, elements: [shape("cylinder", "cylinder")] },
        { x: 0, y: 0 }
      )
    ).toBeNull();
    expect(
      hitTestDrawing(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [
            shape("rounded-rectangle", "rounded-rectangle")
          ]
        },
        { x: 0, y: 0 },
        0
      )
    ).toBeNull();
  });

  it("hits scientific axes on their strokes instead of their empty bounds", () => {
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
    const axisDocument: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [axis]
    };

    expect(hitTestDrawing(axisDocument, { x: 50, y: 50 })).toBeNull();
    expect(hitTestDrawing(axisDocument, { x: 50, y: 96 })?.id).toBe(
      "draw:axis"
    );
  });

  it("hits both cycle arcs without treating their empty center or gaps as fill", () => {
    const cycle: ShapeElement = {
      id: "draw:cycle",
      type: "shape",
      shape: "cycle",
      plane: "foreground",
      zIndex: 0,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: "#ffffff" },
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        rotation: 0,
        gapAngle: 15,
        direction: "clockwise"
      }
    };
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [cycle]
    };

    expect(hitTestDrawing(document, { x: 50, y: 0 }, 0)?.id).toBe(
      "draw:cycle"
    );
    expect(hitTestDrawing(document, { x: 50, y: 100 }, 0)?.id).toBe(
      "draw:cycle"
    );
    expect(hitTestDrawing(document, { x: 50, y: 50 }, 0)).toBeNull();
    expect(hitTestDrawing(document, { x: 100, y: 50 }, 0)).toBeNull();
  });

  it("resizes from the true outer silhouette without claiming internal structure", () => {
    const createdCylinder = createBoundsShapeElement(
      {
        id: "draw:resize-cylinder",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cylinder",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const cylinder = {
      ...createdCylinder,
      geometry: { ...createdCylinder.geometry, levels: 3 }
    };
    expect(boundsShapeResizeOutline(cylinder)?.length).toBeGreaterThan(40);
    expect(
      hitBoundsShapeResizeBoundary(cylinder, { x: 50, y: 0 }, 10)
    ).toBe("north");
    expect(
      hitBoundsShapeResizeBoundary(cylinder, { x: 100, y: 50 }, 10)
    ).toBe("east");
    expect(
      hitBoundsShapeResizeBoundary(cylinder, { x: 50, y: 25 }, 8)
    ).toBeNull();

    const createdEllipse = createBoundsShapeElement(
      {
        id: "draw:resize-rings",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "ellipse",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const rings = {
      ...createdEllipse,
      geometry: {
        ...createdEllipse.geometry,
        rings: 4,
        innerRadius: 0.6
      }
    };
    expect(
      hitBoundsShapeResizeBoundary(rings, { x: 100, y: 50 }, 8)
    ).toBe("east");
    expect(
      hitBoundsShapeResizeBoundary(rings, { x: 80, y: 50 }, 8)
    ).toBeNull();

    const rotated = createBoundsShapeElement(
      {
        id: "draw:resize-rotated",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "rectangle",
      { x: 0, y: 0, width: 100, height: 50 },
      90
    );
    expect(
      hitBoundsShapeResizeBoundary(rotated, { x: 50, y: 75 }, 8)
    ).toBe("east");

    const cycle = createBoundsShapeElement(
      {
        id: "draw:resize-cycle",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "cycle",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    expect(boundsShapeResizeOutline(cycle)?.length).toBeGreaterThan(40);
    expect(
      hitBoundsShapeResizeBoundary(cycle, { x: 100, y: 50 }, 8)
    ).toBe("east");

    const wave = createBoundsShapeElement(
      {
        id: "draw:resize-wave",
        plane: "foreground",
        zIndex: 0,
        style: DEFAULT_ELEMENT_STYLE
      },
      "wave",
      { x: 10, y: 20, width: 120, height: 60 }
    );
    expect(boundsShapeResizeOutline(wave)).toEqual([
      { x: 10, y: 20 },
      { x: 130, y: 20 },
      { x: 130, y: 80 },
      { x: 10, y: 80 },
      { x: 10, y: 20 }
    ]);
    expect(
      hitBoundsShapeResizeBoundary(wave, { x: 130, y: 80 }, 8)
    ).toBe("south-east");
    expect(
      hitBoundsShapeResizeBoundary(wave, { x: 70, y: 50 }, 8)
    ).toBeNull();
  });

  it("uses the same side and corner vocabulary for native rectangular bounds", () => {
    const bounds = { x: 20, y: 30, width: 100, height: 80 };
    expect(hitRectResizeBoundary(bounds, { x: 120, y: 70 }, 12)).toBe(
      "east"
    );
    expect(hitRectResizeBoundary(bounds, { x: 120, y: 30 }, 12)).toBe(
      "north-east"
    );
    expect(hitRectResizeBoundary(bounds, { x: 70, y: 70 }, 12)).toBeNull();
  });

  it("selects and resizes SVG through its one rotated board boundary", () => {
    const vector = {
      ...svg("draw:svg"),
      geometry: {
        ...svg("draw:svg").geometry,
        rotation: 90
      }
    };
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [vector]
    };

    expect(hitTestDrawing(document, { x: 100, y: 50 }, 0)?.id).toBe(
      vector.id
    );
    expect(drawingResizeOutline(vector)).toHaveLength(5);
    expect(
      hitDrawingResizeBoundary(vector, { x: 100, y: 150 }, 8)
    ).toBe("east");
    expect(
      scaleGeometry(
        vector.geometry,
        vector.geometry.bounds,
        { x: 10, y: 20, width: 400, height: 200 }
      )
    ).toEqual({
      kind: "svg",
      bounds: { x: 10, y: 20, width: 400, height: 200 },
      rotation: 90
    });
  });

  it("resolves the topmost resizable silhouette without requiring selection", () => {
    const lower = createBoundsShapeElement(
      {
        id: "draw:resize-lower",
        plane: "foreground",
        zIndex: 1,
        style: DEFAULT_ELEMENT_STYLE
      },
      "rectangle",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const upper = createBoundsShapeElement(
      {
        id: "draw:resize-upper",
        plane: "foreground",
        zIndex: 2,
        style: DEFAULT_ELEMENT_STYLE
      },
      "ellipse",
      { x: 0, y: 0, width: 100, height: 100 }
    );
    const hit = hitTestDrawingResizeBoundary(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [lower, upper] },
      { x: 100, y: 50 },
      8
    );
    expect(hit).toMatchObject({
      id: upper.id,
      handle: "east"
    });
  });

  it("hits, translates and scales an angle annotation", () => {
    const angle = {
      id: "draw:angle",
      type: "angle" as const,
      plane: "foreground" as const,
      zIndex: 2,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "angle" as const,
        vertex: { point: { x: 0, y: 0 } },
        start: { point: { x: 40, y: 0 } },
        end: { point: { x: 0, y: 40 } },
        radius: 20
      },
      unit: "degrees" as const,
      precision: 1
    };
    const angleDocument: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [angle]
    };

    const display = angleDisplayGeometry(angle);
    expect(display.angleRadians).toBeCloseTo(Math.PI / 2);
    expect(hitTestDrawing(angleDocument, { x: 14, y: 14 })?.id).toBe(
      "draw:angle"
    );
    expect(hitTestDrawing(angleDocument, display.labelPoint)?.id).toBe(
      "draw:angle"
    );
    expect(
      translateGeometry(angle.geometry, { x: 10, y: 5 })
    ).toMatchObject({
      kind: "angle",
      vertex: { point: { x: 10, y: 5 } },
      start: { point: { x: 50, y: 5 } },
      end: { point: { x: 10, y: 45 } },
      radius: 20
    });
    expect(
      scaleGeometry(
        angle.geometry,
        { x: 0, y: 0, width: 40, height: 40 },
        { x: 0, y: 0, width: 80, height: 80 }
      )
    ).toMatchObject({
      kind: "angle",
      start: { point: { x: 80, y: 0 } },
      end: { point: { x: 0, y: 80 } },
      radius: 40
    });
  });
});
