import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOUNDS_SHAPE_KINDS,
  CURRENT_DRAWING_SCHEMA,
  DrawingValidationError,
  applyTransaction,
  createBoundsShapeElement,
  createDefaultElementStyle,
  decodeDrawingDocument,
  encodeDrawingDocument,
  encodeDrawingDocumentValue,
  getBoundsShapeSilhouette,
  getWorkspaceRevision,
  inferNativeEdgeSides,
  normalizeDrawingDocument,
  normalizeWorkspace,
  stableStringify,
  type DrawingDocument,
  type OpaqueElement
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

describe("drawing document codec", () => {
  it("round-trips SVG as a known first-class drawing element", () => {
    const element = svg("draw:svg");
    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [element]
    });
    const decoded = decodeDrawingDocument(encoded);

    expect(decoded.elements[0]).toMatchObject({
      id: element.id,
      type: "svg",
      geometry: {
        kind: "svg",
        bounds: { x: 0, y: 0, width: 200, height: 100 },
        rotation: 0
      }
    });
    expect(
      decoded.elements[0]?.type === "svg"
        ? decoded.elements[0].content
        : ""
    ).toContain('viewBox="0 0 100 50"');
    expect(encodeDrawingDocument(decoded)).toBe(encoded);
  });

  it("encodes canonically and normalizes stable element order", () => {
    const first = shape("draw:b", -0, 20);
    const second = {
      ...shape("draw:a", 10, 20),
      plane: "background" as const,
      zIndex: 5,
      geometry: {
        ...shape("draw:a", 10, 20).geometry,
        bounds: { x: 10, y: 20, width: 100, height: 80 },
        rotation: -90
      }
    };

    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [first, second]
    });
    const value = JSON.parse(encoded) as {
      elements: Array<{
        id: string;
        geometry: { rotation?: number; bounds?: { x: number } };
      }>;
    };

    expect(value.elements.map((element) => element.id)).toEqual([
      "draw:a",
      "draw:b"
    ]);
    expect(value.elements[0]?.geometry.rotation).toBe(270);
    expect(value.elements[1]?.geometry.bounds?.x).toBe(0);
    expect(encodeDrawingDocument(decodeDrawingDocument(encoded))).toBe(encoded);
  });

  it("round-trips the complete bounded shape vocabulary", () => {
    const elements = BOUNDS_SHAPE_KINDS.map((kind, index) =>
      createBoundsShapeElement(
        {
          id: `draw:${kind}`,
          plane: "foreground",
          zIndex: 0,
          style: createDefaultElementStyle()
        },
        kind,
        { x: index * 140, y: 0, width: 100, height: 80 }
      )
    );
    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements
    });
    const decoded = decodeDrawingDocument(encoded);

    expect(
      decoded.elements.map((element) =>
        element.type === "shape" ? element.shape : null
      ).sort()
    ).toEqual([...BOUNDS_SHAPE_KINDS].sort());
  });

  it("round-trips a normalized bounds-label position", () => {
    const element = {
      ...createBoundsShapeElement(
        {
          id: "draw:positioned-label",
          plane: "foreground",
          zIndex: 0,
          style: createDefaultElementStyle(),
          label: "Frame"
        },
        "rectangle",
        { x: 0, y: 0, width: 200, height: 100 }
      ),
      labelPosition: { x: 0.25, y: 0.75 }
    };

    const decoded = decodeDrawingDocument(
      encodeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [element]
      })
    );
    expect(decoded.elements[0]).toMatchObject({
      id: element.id,
      labelPosition: { x: 0.25, y: 0.75 }
    });

    expect(() =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          { ...element, labelPosition: { x: 1.01, y: 0.5 } }
        ]
      })
    ).toThrow(/normalized coordinates/u);
  });

  it("round-trips every ordinary shape parameter without a parallel payload", () => {
    const base = (id: string) => ({
      id,
      plane: "foreground" as const,
      zIndex: 0,
      style: createDefaultElementStyle()
    });
    const bounds = { x: 0, y: 0, width: 120, height: 80 };
    const rectangle = createBoundsShapeElement(
      base("draw:rectangle"),
      "rectangle",
      bounds
    );
    const rounded = createBoundsShapeElement(
      base("draw:rounded"),
      "rounded-rectangle",
      bounds
    );
    const ellipse = createBoundsShapeElement(
      base("draw:ellipse"),
      "ellipse",
      bounds
    );
    const diamond = createBoundsShapeElement(
      base("draw:diamond"),
      "diamond",
      bounds
    );
    const triangle = createBoundsShapeElement(
      base("draw:triangle"),
      "triangle",
      bounds
    );
    const hexagon = createBoundsShapeElement(
      base("draw:hexagon"),
      "hexagon",
      bounds
    );
    const parallelogram = createBoundsShapeElement(
      base("draw:parallelogram"),
      "parallelogram",
      bounds
    );
    const cylinder = createBoundsShapeElement(
      base("draw:cylinder"),
      "cylinder",
      bounds
    );
    const cycle = createBoundsShapeElement(
      base("draw:cycle"),
      "cycle",
      bounds
    );
    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        {
          ...rectangle,
          geometry: { ...rectangle.geometry, cornerRadius: 0.25 }
        },
        {
          ...rounded,
          geometry: { ...rounded.geometry, cornerRadius: 0.4 }
        },
        {
          ...ellipse,
          geometry: { ...ellipse.geometry, innerRadius: 0.35, rings: 4 }
        },
        {
          ...diamond,
          geometry: {
            ...diamond.geometry,
            waist: 0.2,
            cornerRadius: 0.18
          }
        },
        {
          ...triangle,
          geometry: {
            ...triangle.geometry,
            vertices: [
              { x: 0.8, y: 0 },
              triangle.geometry.vertices[1],
              triangle.geometry.vertices[2]
            ]
          }
        },
        {
          ...hexagon,
          geometry: {
            ...hexagon.geometry,
            inset: 0.35,
            sides: 8,
            cornerRadius: 0.2
          }
        },
        {
          ...parallelogram,
          geometry: {
            ...parallelogram.geometry,
            skew: -0.3,
            verticalSkew: 0.25,
            cornerRadius: 0.15
          }
        },
        {
          ...cylinder,
          geometry: { ...cylinder.geometry, capRatio: 0.42, levels: 5 }
        },
        {
          ...cycle,
          geometry: {
            ...cycle.geometry,
            gapAngle: 38,
            direction: "counterclockwise"
          }
        }
      ]
    });
    const value = JSON.parse(encoded) as {
      elements: Array<{
        shape: string;
        geometry: Record<string, unknown>;
      }>;
    };
    const geometryByShape = Object.fromEntries(
      value.elements.map((element) => [element.shape, element.geometry])
    );

    expect(geometryByShape).toMatchObject({
      rectangle: { cornerRadius: 0.25 },
      "rounded-rectangle": { cornerRadius: 0.4 },
      ellipse: { innerRadius: 0.35, rings: 4 },
      diamond: { waist: 0.2, cornerRadius: 0.18 },
      triangle: {
        vertices: [
          { x: 0.8, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 }
        ],
        cornerRadius: 0
      },
      hexagon: { inset: 0.35, sides: 8, cornerRadius: 0.2 },
      parallelogram: {
        skew: -0.3,
        verticalSkew: 0.25,
        cornerRadius: 0.15
      },
      cylinder: { capRatio: 0.42, levels: 5 },
      cycle: { gapAngle: 38, direction: "counterclockwise" }
    });
    expect(encodeDrawingDocument(decodeDrawingDocument(encoded))).toBe(
      encoded
    );
  });

  it("migrates legacy ordinary shapes to parameters with the same silhouette", () => {
    const shapes = [
      "rectangle",
      "rounded-rectangle",
      "ellipse",
      "diamond",
      "triangle",
      "hexagon",
      "parallelogram",
      "cylinder",
      "cycle"
    ] as const;
    const bounds = { x: 0, y: 0, width: 120, height: 80 };
    const legacy = JSON.stringify({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: shapes.map((shape, index) => ({
        id: `draw:legacy:${shape}`,
        type: "shape",
        shape,
        plane: "foreground",
        zIndex: index,
        style: createDefaultElementStyle(),
        geometry: { kind: "shape", bounds, rotation: 0 }
      }))
    });
    const migrated = decodeDrawingDocument(legacy);

    for (const shape of shapes) {
      const actual = migrated.elements.find(
        (element) => element.id === `draw:legacy:${shape}`
      );
      const expected = createBoundsShapeElement(
        {
          id: `draw:expected:${shape}`,
          plane: "foreground",
          zIndex: 0,
          style: createDefaultElementStyle()
        },
        shape,
        bounds
      );
      if (actual?.type !== "shape" || actual.shape === "polyline") {
        throw new Error(`legacy ${shape} did not decode as a bounds shape`);
      }
      expect(getBoundsShapeSilhouette(actual)).toEqual(
        getBoundsShapeSilhouette(expected)
      );
    }

    const canonical = JSON.parse(encodeDrawingDocument(migrated)) as {
      elements: Array<{
        shape: string;
        geometry: Record<string, unknown>;
      }>;
    };
    const geometryByShape = Object.fromEntries(
      canonical.elements.map((element) => [element.shape, element.geometry])
    );
    expect(geometryByShape).toMatchObject({
      rectangle: { cornerRadius: 0 },
      "rounded-rectangle": { cornerRadius: 1 / 6 },
      ellipse: { innerRadius: 0.5, rings: 0 },
      diamond: { waist: 0.5, cornerRadius: 0 },
      triangle: {
        vertices: [
          { x: 0.5, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 }
        ],
        cornerRadius: 0
      },
      hexagon: { inset: 0.25, sides: 6, cornerRadius: 0 },
      parallelogram: {
        skew: 0.2,
        verticalSkew: 0,
        cornerRadius: 0
      },
      cylinder: { capRatio: 0.25, levels: 0 },
      cycle: { gapAngle: 15, direction: "clockwise" }
    });
  });

  it("canonicalizes the minimal scientific shape parameters", () => {
    const base = (id: string) => ({
      id,
      plane: "foreground" as const,
      zIndex: 0,
      style: createDefaultElementStyle()
    });
    const axis = createBoundsShapeElement(
      base("draw:axis"),
      "axis",
      { x: 0, y: 0, width: 240, height: 160 }
    );
    const wave = createBoundsShapeElement(
      base("draw:wave"),
      "wave",
      { x: 0, y: 200, width: 300, height: 80 }
    );
    const arc = createBoundsShapeElement(
      base("draw:arc"),
      "arc",
      { x: 340, y: 0, width: 160, height: 160 }
    );
    const brace = createBoundsShapeElement(
      base("draw:brace"),
      "brace",
      { x: 0, y: 320, width: 360, height: 48 }
    );
    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        { ...axis, geometry: { ...axis.geometry, tickStep: 30 } },
        {
          ...wave,
          geometry: {
            ...wave.geometry,
            cycles: 5,
            phase: 450,
            details: [
              { amplitude: 0.3, shift: 450 },
              { amplitude: 0.2, shift: -405 },
              { amplitude: 0.1, shift: 0 }
            ]
          }
        },
        {
          ...arc,
          geometry: {
            ...arc.geometry,
            startAngle: -30,
            sweepAngle: 275
          }
        },
        {
          ...brace,
          geometry: { ...brace.geometry, variant: "square" }
        }
      ]
    });
    const decoded = decodeDrawingDocument(encoded);
    const decodedAxis = decoded.elements.find(
      (element) => element.id === axis.id
    );
    const decodedWave = decoded.elements.find(
      (element) => element.id === wave.id
    );
    const decodedArc = decoded.elements.find(
      (element) => element.id === arc.id
    );
    const decodedBrace = decoded.elements.find(
      (element) => element.id === brace.id
    );
    if (
      decodedAxis?.type !== "shape" ||
      decodedAxis.shape !== "axis" ||
      decodedWave?.type !== "shape" ||
      decodedWave.shape !== "wave" ||
      decodedArc?.type !== "shape" ||
      decodedArc.shape !== "arc" ||
      decodedBrace?.type !== "shape" ||
      decodedBrace.shape !== "brace"
    ) {
      throw new Error("scientific shapes did not retain their identities");
    }

    expect(decodedAxis.geometry.tickStep).toBe(30);
    expect(decodedWave.geometry).toMatchObject({
      cycles: 5,
      phase: 90,
      details: [
        { amplitude: 0.3, shift: 90 },
        { amplitude: 0.2, shift: -45 },
        { amplitude: 0.1, shift: 0 }
      ]
    });
    expect(decodedArc.geometry).toMatchObject({
      startAngle: 330,
      sweepAngle: 275
    });
    expect(decodedBrace.geometry.variant).toBe("square");
  });

  it("migrates a 0.8.0 wave to explicit per-level defaults", () => {
    const wave = createBoundsShapeElement(
      {
        id: "draw:wave:080",
        plane: "foreground",
        zIndex: 0,
        style: createDefaultElementStyle()
      },
      "wave",
      { x: 0, y: 0, width: 240, height: 80 }
    );
    const stored = encodeDrawingDocumentValue({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [wave]
    }) as {
      elements: Array<{
        geometry: {
          details?: unknown;
          detailLevels?: number;
          detailAmplitude?: number;
        };
      }>;
    };
    delete stored.elements[0]?.geometry.details;

    const decoded = decodeDrawingDocument(stored);
    const migrated = decoded.elements[0];
    expect(migrated).toMatchObject({
      type: "shape",
      shape: "wave",
      geometry: {
        details: [
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 }
        ]
      }
    });
    expect(encodeDrawingDocumentValue(decoded)).toMatchObject({
      elements: [
        {
          geometry: {
            details: [
              { amplitude: 0, shift: 0 },
              { amplitude: 0, shift: 0 },
              { amplitude: 0, shift: 0 }
            ]
          }
        }
      ]
    });
  });

  it("preserves the waveform while migrating the shared overtone ratio", () => {
    const wave = createBoundsShapeElement(
      {
        id: "draw:wave:086",
        plane: "foreground",
        zIndex: 0,
        style: createDefaultElementStyle()
      },
      "wave",
      { x: 0, y: 0, width: 240, height: 80 }
    );
    const stored = encodeDrawingDocumentValue({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [wave]
    }) as {
      elements: Array<{
        geometry: Record<string, unknown>;
      }>;
    };
    delete stored.elements[0]?.geometry.details;
    Object.assign(stored.elements[0]?.geometry ?? {}, {
      detailLevels: 3,
      detailAmplitude: 0.3
    });

    const migrated = decodeDrawingDocument(stored).elements[0];
    expect(migrated).toMatchObject({
      type: "shape",
      shape: "wave",
      geometry: {
        details: [
          { amplitude: 0.3, shift: 0 },
          { amplitude: 0.09, shift: 0 },
          { amplitude: 0.3 ** 3, shift: 0 }
        ]
      }
    });
  });

  it("round-trips card-local containment and rejects impossible contained states", () => {
    const contained = {
      ...shape("draw:contained", 20, 30),
      container: { kind: "native" as const, id: "native:card" }
    };
    const encoded = encodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [contained]
    });
    expect(decodeDrawingDocument(encoded).elements[0]).toEqual(contained);

    expect(() =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [{ ...contained, plane: "background" }]
      })
    ).toThrow(/foreground plane/u);

    const bound = connector("draw:bound", "draw:left", "draw:right");
    expect(() =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          shape("draw:left", 0, 0),
          shape("draw:right", 300, 0),
          {
            ...bound,
            container: { kind: "native", id: "native:card" }
          }
        ]
      })
    ).toThrow(/cannot bind outside/u);
  });

  it("rejects an unknown shape token instead of guessing its geometry", () => {
    const unknown = {
      ...shape("draw:unknown-shape", 0, 0),
      shape: "cloud"
    };
    expect(() =>
      decodeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [unknown]
      })
    ).toThrow(/shape/u);
  });

  it("preserves an unknown future element without interpreting its payload", () => {
    const future = {
      id: "draw:future",
      type: "spectrogram",
      plane: "background",
      zIndex: 7,
      version: 8,
      data: {
        bins: [0.1, 0.5, 1],
        source: { note: "Lab.md", section: "trial-4" }
      }
    };
    const document = decodeDrawingDocument({
      schema: 1,
      elements: [future]
    });
    const element = document.elements[0] as OpaqueElement;

    expect(element.type).toBe("opaque");
    expect(element.sourceType).toBe("spectrogram");
    expect(element.raw).toEqual(future);
    expect(encodeDrawingDocumentValue(document).elements).toEqual([future]);
  });

  it("preserves unknown fields on a known element through a focused edit", () => {
    const document = decodeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        {
          ...shape("draw:future-fields", 20, 30),
          label: "remove me",
          futureElementRole: { order: 3 },
          style: {
            ...shape("draw:future-fields", 20, 30).style,
            futurePalette: "spectral"
          },
          geometry: {
            ...shape("draw:future-fields", 20, 30).geometry,
            futureConstruction: { tension: 0.75 },
            bounds: {
              ...shape("draw:future-fields", 20, 30).geometry.bounds,
              futureGrid: 8
            }
          }
        }
      ]
    });
    const before = workspace(document.elements);
    const result = applyTransaction(before, {
      baseRevision: getWorkspaceRevision(before),
      transactionId: "test:preserve-future-fields",
      operations: [
        {
          type: "set_geometry",
          id: "draw:future-fields",
          geometry: {
            kind: "shape",
            bounds: { x: 80, y: 90, width: 220, height: 140 },
            rotation: 15,
            cornerRadius: 0
          }
        },
        { type: "set_label", id: "draw:future-fields", label: null }
      ]
    });
    const encoded = encodeDrawingDocumentValue(result.document) as {
      elements: Array<Record<string, unknown>>;
    };

    expect(encoded.elements[0]).toMatchObject({
      futureElementRole: { order: 3 },
      style: { futurePalette: "spectral" },
      geometry: {
        futureConstruction: { tension: 0.75 },
        bounds: { futureGrid: 8 }
      }
    });
    expect(encoded.elements[0]).not.toHaveProperty("label");
  });

  it("rejects duplicate ids and dangling drawing bindings", () => {
    const duplicate: DrawingDocument = {
      schema: 1,
      elements: [shape("draw:a", 0, 0), shape("draw:a", 10, 10)]
    };
    expect(() => normalizeDrawingDocument(duplicate)).toThrow(
      /duplicate element id/
    );

    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [
          connector("draw:edge", "draw:missing-a", "draw:missing-b")
        ]
      })
    ).toThrow(/references missing drawing element/);
  });

  it("rejects non-finite geometry, invalid pressure and invalid style ranges", () => {
    const invalidNumber = shape("draw:bad-number", Number.NaN, 0);
    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [invalidNumber]
      })
    ).toThrow(DrawingValidationError);

    const invalidShapeParameter = shape("draw:bad-corners", 0, 0);
    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [
          {
            ...invalidShapeParameter,
            geometry: {
              ...invalidShapeParameter.geometry,
              cornerRadius: 0.6
            }
          }
        ]
      })
    ).toThrow(/cornerRadius/u);

    const invalidPressure = {
      ...stroke("draw:bad-pressure"),
      geometry: {
        kind: "stroke" as const,
        points: [{ x: 0, y: 0, pressure: 1.1 }]
      }
    };
    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [invalidPressure]
      })
    ).toThrow(/pressure must be between 0 and 1/);

    expect(() =>
      createDefaultElementStyle({ opacity: -0.01 })
    ).toThrow(/opacity must be between 0 and 1/);
  });

  it("round-trips scientific angle and calibrated dimension primitives", () => {
    // 100 world units * 0.01 displayed millimeters/world unit = 1 mm.
    const measure = { ...dimension("draw:length"), scale: 0.01 };
    const measuredAngle = angle("draw:angle");
    const document = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [measure, measuredAngle]
    } as const;

    const decoded = decodeDrawingDocument(encodeDrawingDocument(document));
    const decodedDimension = decoded.elements.find(
      (element) => element.id === measure.id
    );
    const decodedAngle = decoded.elements.find(
      (element) => element.id === measuredAngle.id
    );

    expect(decodedDimension).toMatchObject({
      type: "dimension",
      unit: "mm",
      scale: 0.01,
      precision: 2
    });
    expect(decodedAngle).toMatchObject({
      type: "angle",
      unit: "degrees",
      precision: 1,
      geometry: { kind: "angle", radius: 40 }
    });
  });

  it("round-trips a multiscale curve and prunes an empty control tree", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 300, 0);
    const curved = {
      ...connector("draw:edge", a.id, b.id),
      routing: "straight" as const,
      geometry: {
        ...connector("draw:edge", a.id, b.id).geometry,
        waypoints: [],
        curve: {
          kind: "multiscale" as const,
          controls: [
            { level: 2, index: 1, amplitude: -30 },
            { level: 1, index: 1, amplitude: 40 }
          ]
        }
      }
    };

    const decoded = decodeDrawingDocument(
      encodeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [a, b, curved]
      })
    );
    expect(
      decoded.elements.find((element) => element.id === curved.id)
    ).toMatchObject({
      type: "connector",
      routing: "straight",
      geometry: {
        kind: "connector",
        waypoints: [],
        curve: {
          kind: "multiscale",
          controls: [
            { level: 1, index: 1, amplitude: 40 },
            { level: 2, index: 1, amplitude: -30 }
          ]
        }
      }
    });

    const zero = normalizeDrawingDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        a,
        b,
        {
          ...curved,
          geometry: {
            ...curved.geometry,
            curve: {
              kind: "multiscale",
              controls: [{ level: 1, index: 1, amplitude: -0 }]
            }
          }
        }
      ]
    }).elements.find((element) => element.id === curved.id);
    expect(zero?.type === "connector" ? zero.geometry.curve : "missing").toBe(
      undefined
    );
  });

  it("migrates the former middle bend into the root curve control", () => {
    const base = connector("draw:legacy", "draw:a", "draw:b");
    const raw = JSON.parse(
      encodeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          shape("draw:a", 0, 0),
          shape("draw:b", 300, 0),
          { ...base, routing: "straight", geometry: { ...base.geometry, waypoints: [] } }
        ]
      })
    ) as { elements: Array<{ id: string; geometry?: Record<string, unknown> }> };
    const legacy = raw.elements.find((element) => element.id === base.id);
    if (legacy?.geometry === undefined) {
      throw new Error("expected serialized connector");
    }
    legacy.geometry.bend = 35;

    const decoded = decodeDrawingDocument(raw);
    const migrated = decoded.elements.find((element) => element.id === base.id);
    expect(migrated?.type === "connector" ? migrated.geometry.curve : null).toEqual({
      kind: "multiscale",
      controls: [{ level: 1, index: 1, amplitude: 35 }]
    });
    expect(encodeDrawingDocument(decoded)).not.toContain('"bend"');
  });

  it("rejects a curve outside a straight connector without waypoints", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 300, 0);
    const base = connector("draw:edge", a.id, b.id);

    expect(() =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          a,
          b,
          {
            ...base,
            geometry: {
              ...base.geometry,
              waypoints: [],
              curve: {
                kind: "multiscale",
                controls: [{ level: 1, index: 1, amplitude: 30 }]
              }
            }
          }
        ]
      })
    ).toThrow(/curve requires straight routing without waypoints/u);

    expect(() =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          a,
          b,
          {
            ...base,
            routing: "straight",
            geometry: {
              ...base.geometry,
              curve: {
                kind: "multiscale",
                controls: [{ level: 1, index: 1, amplitude: 30 }]
              }
            }
          }
        ]
      })
    ).toThrow(/curve requires straight routing without waypoints/u);
  });

  it("rejects non-dyadic and orphaned curve controls", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 300, 0);
    const base = connector("draw:edge", a.id, b.id);
    const invalid = (controls: readonly { level: number; index: number; amplitude: number }[]) =>
      normalizeDrawingDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          a,
          b,
          {
            ...base,
            routing: "straight" as const,
            geometry: {
              ...base.geometry,
              waypoints: [],
              curve: { kind: "multiscale" as const, controls }
            }
          }
        ]
      });

    expect(() => invalid([{ level: 2, index: 2, amplitude: 10 }])).toThrow(
      /odd midpoint/u
    );
    expect(() => invalid([{ level: 2, index: 1, amplitude: 10 }])).toThrow(
      /requires its parent/u
    );
  });

  it("requires positive dimension scale and meaningful angle rays", () => {
    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [{ ...dimension("draw:length"), scale: 0 }]
      })
    ).toThrow(/scale must be positive/);

    const invalidAngle = angle("draw:angle");
    expect(() =>
      normalizeDrawingDocument({
        schema: 1,
        elements: [
          {
            ...invalidAngle,
            geometry: {
              ...invalidAngle.geometry,
              start: invalidAngle.geometry.vertex
            }
          }
        ]
      })
    ).toThrow(/angle rays must extend away from the vertex/);
  });

  it("normalizes and validates the native workspace graph", () => {
    expect(() =>
      normalizeWorkspace(
        workspace([], [nativeNode("native:a", 0, 0)], [
          {
            id: "native:edge",
            fromNode: "native:a",
            toNode: "native:missing"
          }
        ])
      )
    ).toThrow(/references missing node/);

    const boundToNative = {
      ...connector("draw:edge", "draw:a", "draw:b"),
      geometry: {
        kind: "connector" as const,
        start: {
          point: { x: 0, y: 0 },
          binding: {
            target: { kind: "native" as const, id: "native:missing" },
            anchor: "right" as const
          }
        },
        end: { point: { x: 10, y: 10 } },
        waypoints: []
      }
    };
    const detached = normalizeWorkspace(
      workspace(
        [
          shape("draw:a", 0, 0),
          shape("draw:b", 200, 0),
          boundToNative
        ],
        []
      )
    );
    expect(detached.document.elements).toContainEqual(boundToNative);
  });

  it("fingerprints the full workspace independently of array order", () => {
    const a = shape("draw:a", 0, 0);
    const b = shape("draw:b", 200, 0);
    const nodeA = nativeNode("native:a", 0, 200);
    const nodeB = nativeNode("native:b", 300, 200);
    const left = workspace([b, a], [nodeB, nodeA]);
    const right = workspace([a, b], [nodeA, nodeB]);

    expect(getWorkspaceRevision(left)).toBe(getWorkspaceRevision(right));

    const moved = workspace(
      [a, b],
      [{ ...nodeA, bounds: { ...nodeA.bounds, x: 1 } }, nodeB]
    );
    expect(getWorkspaceRevision(moved)).not.toBe(
      getWorkspaceRevision(right)
    );
    expect(getWorkspaceRevision(right)).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
  });

  it("materializes missing native edge sides from node centers before revision", () => {
    const left = nativeNode("native:left", 0, 100);
    const right = nativeNode("native:right", 500, 100);
    const below = nativeNode("native:below", 0, 600);
    const horizontal = {
      id: "native:horizontal",
      fromNode: left.id,
      toNode: right.id
    };
    const vertical = {
      id: "native:vertical",
      fromNode: left.id,
      toNode: below.id,
      fromSide: "right" as const
    };

    const normalized = normalizeWorkspace(
      workspace([], [left, right, below], [horizontal, vertical])
    );
    expect(normalized.nativeEdges).toEqual([
      {
        ...horizontal,
        fromSide: "right",
        toSide: "left"
      },
      {
        ...vertical,
        fromSide: "right",
        toSide: "top"
      }
    ]);

    const alreadyMaterialized = workspace(
      [],
      [left, right, below],
      normalized.nativeEdges
    );
    expect(getWorkspaceRevision(alreadyMaterialized)).toBe(
      getWorkspaceRevision(
        workspace([], [left, right, below], [horizontal, vertical])
      )
    );
    expect(
      inferNativeEdgeSides(
        { x: 0, y: 0, width: 100, height: 100 },
        { x: 200, y: 200, width: 100, height: 100 }
      )
    ).toEqual({ fromSide: "right", toSide: "left" });
  });

  it("has a readable versioned JSON Schema matching the current schema", () => {
    const schemaPath = resolve(
      process.cwd(),
      "schemas/drawing-document.schema.json"
    );
    const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
      properties: { schema: { const: number } };
      $defs: Record<string, unknown>;
    };

    expect(schema.properties.schema.const).toBe(CURRENT_DRAWING_SCHEMA);
    expect(schema.$defs).toHaveProperty("labelPosition");
    expect(schema.$defs).toHaveProperty("strokeElement");
    expect(schema.$defs).toHaveProperty("dimensionElement");
    expect(schema.$defs).toHaveProperty("angleElement");
    expect(schema.$defs).toHaveProperty("svgElement");
    expect(schema.$defs).toHaveProperty("unknownElement");
  });

  it("stableStringify sorts object keys without changing array order", () => {
    expect(stableStringify({ z: 1, a: [3, 2, 1] })).toBe(
      '{"a":[3,2,1],"z":1}'
    );
  });
});
