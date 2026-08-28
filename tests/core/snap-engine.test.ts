import { describe, expect, it } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE
} from "../../src/core/index";
import {
  SnapEngine,
  snapTargetsFromWorkspace
} from "../../src/view/snap-engine";

describe("SnapEngine", () => {
  it("prefers an alignment target over an equally close grid coordinate", () => {
    const engine = new SnapEngine(
      [
        {
          id: "native:card",
          kind: "native",
          bounds: { x: 101, y: 50, width: 100, height: 80 }
        }
      ],
      { gridSpacing: 20, threshold: 8 }
    );

    const result = engine.snap({ point: { x: 100.5, y: 143 } });
    expect(result.point).toEqual({ x: 101, y: 140 });
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          axis: "x",
          value: 101,
          source: "alignment",
          targetId: "native:card"
        }),
        expect.objectContaining({
          axis: "y",
          value: 140,
          source: "grid"
        })
      ])
    );
  });

  it("aligns a moving edge while preserving the pointer-relative delta", () => {
    const engine = new SnapEngine(
      [
        {
          id: "draw:target",
          kind: "drawing",
          bounds: { x: 200, y: 50, width: 100, height: 80 }
        }
      ],
      { gridSpacing: 1_000, threshold: 8 }
    );

    const result = engine.snap({
      point: { x: 148, y: 100 },
      movingBounds: { x: 96, y: 70, width: 98, height: 60 }
    });
    expect(result.point.x).toBe(154);
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          axis: "x",
          value: 200,
          source: "alignment"
        })
      ])
    );
  });

  it("excludes the moving selection and derives targets from both owners", () => {
    const workspace = {
      document: {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          {
            id: "draw:shape",
            type: "shape" as const,
            shape: "rectangle" as const,
            plane: "foreground" as const,
            zIndex: 0,
            style: DEFAULT_ELEMENT_STYLE,
            geometry: {
              kind: "shape" as const,
              bounds: { x: 10, y: 20, width: 100, height: 80 },
              rotation: 0,
              cornerRadius: 0
            }
          }
        ]
      },
      nativeNodes: [
        {
          id: "native:note",
          bounds: { x: 300, y: 40, width: 200, height: 120 }
        }
      ],
      nativeEdges: []
    };
    const targets = snapTargetsFromWorkspace(workspace);
    expect(targets.map((target) => target.id)).toEqual([
      "draw:shape",
      "native:note"
    ]);

    const engine = new SnapEngine(targets, {
      gridSpacing: 1_000,
      threshold: 8
    });
    const result = engine.snap({
      point: { x: 109, y: 61 },
      excludeIds: ["draw:shape"]
    });
    expect(result.guides).toEqual([]);
    expect(result.point).toEqual({ x: 109, y: 61 });
  });

  it("rejects invalid numeric configuration", () => {
    expect(() => new SnapEngine([], { gridSpacing: 0 })).toThrow(
      /gridSpacing/u
    );
    expect(() => new SnapEngine([], { threshold: -1 })).toThrow(
      /threshold/u
    );
  });
});
