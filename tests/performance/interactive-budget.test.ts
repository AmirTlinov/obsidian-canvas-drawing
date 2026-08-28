import { describe, expect, it } from "vitest";

import {
  applyTransaction,
  createBoundsShapeElement,
  createDefaultElementStyle,
  getWorkspaceRevision
} from "../../src/core/index";
import { renderDrawingToSvg } from "../../src/render/index";
import {
  SnapEngine,
  snapTargetsFromWorkspace
} from "../../src/view/snap-engine";

import type {
  BoundsShapeElement,
  DrawingWorkspace
} from "../../src/core/index";

const ELEMENT_COUNT = 2_000;
const UPDATE_COUNT = 1_000;
const POINTER_FRAME_COUNT = 120;
const BUDGET_MS = 1_500;

describe("interactive performance budget", () => {
  const workspace = largeWorkspace(ELEMENT_COUNT);

  it(`renders ${String(ELEMENT_COUNT)} vector elements within ${String(BUDGET_MS)} ms`, () => {
    const started = performance.now();
    const svg = renderDrawingToSvg(workspace.document, { padding: 0 });
    const elapsed = performance.now() - started;

    expect(svg).toContain(`data-drawing-id="draw:${String(ELEMENT_COUNT - 1)}"`);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });

  it(`applies ${String(UPDATE_COUNT)} absolute edits within ${String(BUDGET_MS)} ms`, () => {
    const operations = workspace.document.elements
      .slice(0, UPDATE_COUNT)
      .map((element, index) => ({
        type: "set_label" as const,
        id: element.id,
        label: `Updated ${String(index)}`
      }));
    const started = performance.now();
    const result = applyTransaction(workspace, {
      baseRevision: getWorkspaceRevision(workspace),
      transactionId: "benchmark:absolute-updates",
      operations
    });
    const elapsed = performance.now() - started;

    expect(result.receipt.updated).toHaveLength(UPDATE_COUNT);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });

  it(`resolves ${String(POINTER_FRAME_COUNT)} snap frames across ${String(ELEMENT_COUNT)} targets within ${String(BUDGET_MS)} ms`, () => {
    const engine = new SnapEngine(snapTargetsFromWorkspace(workspace), {
      gridSpacing: 20,
      threshold: 8
    });
    const started = performance.now();
    let lastX = 0;
    for (let frame = 0; frame < POINTER_FRAME_COUNT; frame += 1) {
      lastX = engine.snap({
        point: { x: frame * 17.25 + 3, y: frame * 11.5 + 7 }
      }).point.x;
    }
    const elapsed = performance.now() - started;

    expect(Number.isFinite(lastX)).toBe(true);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });
});

function largeWorkspace(count: number): DrawingWorkspace {
  const style = createDefaultElementStyle({
    fill: "#f8fafc",
    stroke: "#334155"
  });
  const elements = Array.from({ length: count }, (_, index) => {
    const element: BoundsShapeElement = createBoundsShapeElement(
      {
        id: `draw:${String(index)}`,
        plane: index % 5 === 0 ? "background" : "foreground",
        zIndex: index,
        style
      },
      index % 3 === 0 ? "ellipse" : "rectangle",
      {
          x: (index % 50) * 140,
          y: Math.floor(index / 50) * 100,
          width: 112,
          height: 72
      }
    );
    return element;
  });
  return {
    document: { schema: 1, elements },
    nativeNodes: [],
    nativeEdges: []
  };
}
