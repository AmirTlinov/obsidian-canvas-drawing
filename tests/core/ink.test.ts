import { describe, expect, it } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  INK_PALETTE,
  isInkToken,
  resolvePaint
} from "../../src/core/index";
import { renderDrawingToSvg } from "../../src/render/svg-scene";

import type { DrawingDocument, ShapeElement } from "../../src/core/index";

const filledSquare: ShapeElement = {
  id: "draw:square",
  type: "shape",
  shape: "rectangle",
  plane: "foreground",
  zIndex: 0,
  label: "Area",
  style: { ...DEFAULT_ELEMENT_STYLE, stroke: "red", fill: "red" },
  geometry: {
    kind: "shape",
    bounds: { x: 0, y: 0, width: 40, height: 20 },
    rotation: 0,
    cornerRadius: 0
  }
};

const document: DrawingDocument = {
  schema: CURRENT_DRAWING_SCHEMA,
  elements: [filledSquare]
};

describe("ink paint vocabulary", () => {
  it("defaults to a theme-following ink rather than an absolute color", () => {
    expect(isInkToken(DEFAULT_ELEMENT_STYLE.stroke)).toBe(true);
    expect(resolvePaint(DEFAULT_ELEMENT_STYLE.stroke, "screen")).toBe(
      "var(--text-normal)"
    );
    expect(resolvePaint(DEFAULT_ELEMENT_STYLE.stroke, "export")).toMatch(
      /^#[0-9a-f]{6}$/u
    );
  });

  it("keeps every ink legible as an outline and soft as a fill", () => {
    for (const definition of INK_PALETTE) {
      expect(resolvePaint(definition.token, "screen", "stroke")).not.toBe(
        resolvePaint(definition.token, "screen", "fill")
      );
      expect(resolvePaint(definition.token, "export", "fill")).toHaveLength(9);
    }
  });

  it("shares the Obsidian Canvas color slots so cards and drawings match", () => {
    const colored = INK_PALETTE.filter(
      (definition) => definition.canvasColor !== null
    );
    expect(colored).toHaveLength(6);
    for (const definition of colored) {
      expect(definition.screenStroke).toContain(
        `--canvas-color-${String(definition.canvasColor)}`
      );
      expect(definition.screenStroke).not.toContain(
        "rgb(var(--canvas-color"
      );
      expect(definition.screenFill).toContain("color-mix(in srgb");
      expect(definition.screenFill).toContain(definition.screenStroke);
    }
  });

  it("passes literal CSS colors through untouched on both surfaces", () => {
    expect(resolvePaint("#ff0000", "screen")).toBe("#ff0000");
    expect(resolvePaint("#ff0000", "export")).toBe("#ff0000");
  });

  it("exports absolute colors, never CSS variables a viewer cannot resolve", () => {
    const svg = renderDrawingToSvg(document);

    expect(svg).not.toContain("var(--");
    expect(svg).toContain('stroke="#e93147"');
    expect(svg).toContain('fill="#e931472e"');
  });

  it("matches the label halo to the requested export background", () => {
    expect(renderDrawingToSvg(document)).toContain('stroke="#ffffff"');
    expect(
      renderDrawingToSvg(document, { background: "#111111" })
    ).toContain('stroke="#111111"');
  });

  it("draws annotation arrowheads as open chevrons, unlike native edges", () => {
    const svg = renderDrawingToSvg(document);

    expect(svg).toContain('fill="none" stroke="context-stroke"');
    expect(svg).not.toContain("M 0 0 L 10 5 L 0 10 z");
  });
});
