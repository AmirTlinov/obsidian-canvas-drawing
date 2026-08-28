import { getStroke } from "perfect-freehand";

import type { Rect, StrokeElement, StrokePoint } from "../core/index";

type OutlinePoint = readonly [number, number];

const number = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

const point = ([x, y]: OutlinePoint): string => `${number(x)} ${number(y)}`;

/**
 * Turns perfect-freehand's outline polygon into a compact, closed SVG path.
 * The quadratic midpoints make the rendered outline smooth without retaining
 * any renderer-specific data in DrawingDocument.
 */
export const outlineToSvgPath = (
  outline: readonly OutlinePoint[]
): string => {
  const first = outline[0];
  if (first === undefined) {
    return "";
  }

  if (outline.length === 1) {
    return `M ${point(first)} Z`;
  }

  const second = outline[1];
  if (second === undefined) {
    return `M ${point(first)} Z`;
  }

  const commands = [`M ${point(first)}`, `Q ${point(first)} ${point(midpoint(first, second))}`];

  for (let index = 1; index < outline.length; index += 1) {
    const current = outline[index];
    const next = outline[(index + 1) % outline.length];
    if (current !== undefined && next !== undefined) {
      commands.push(`T ${point(midpoint(current, next))}`);
    }
  }

  commands.push("Z");
  return commands.join(" ");
};

const midpoint = (
  first: OutlinePoint,
  second: OutlinePoint
): OutlinePoint => [
  (first[0] + second[0]) / 2,
  (first[1] + second[1]) / 2
];

const hasRealPressure = (points: readonly StrokePoint[]): boolean =>
  points.some((item) => item.pressure !== undefined);

const strokeOutline = (element: StrokeElement): readonly OutlinePoint[] => {
  const points = element.geometry.points;
  if (points.length === 0) {
    return [];
  }

  const usePressure = hasRealPressure(points);
  const input: [number, number, number][] = points.map((item) => [
    item.x,
    item.y,
    item.pressure ?? 0.5
  ]);

  return getStroke(input, {
    size: element.style.strokeWidth,
    thinning: element.brush === "marker" ? 0 : 0.55,
    smoothing: element.brush === "marker" ? 0.5 : 0.62,
    streamline: element.brush === "marker" ? 0.38 : 0.48,
    simulatePressure: !usePressure && element.brush === "pen",
    start: { cap: true },
    end: { cap: true },
    last: true
  });
};

/**
 * Bounds the same pressure-aware outline that is serialized to SVG. Raw input
 * points plus half the nominal width are not sufficient for a pressured pen:
 * perfect-freehand may legitimately produce a wider cap.
 */
export const strokeOutlineBounds = (
  element: StrokeElement
): Rect | null => {
  const outline = strokeOutline(element);
  if (outline.length === 0) {
    return null;
  }

  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const [x, y] of outline) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
};

/**
 * Produces the display path for a persisted stroke. Pen and marker are
 * intentionally different domain brushes: pen responds to pressure, while a
 * marker keeps a broad, even nib and expresses highlighting through opacity.
 */
export const strokeToSvgPath = (element: StrokeElement): string => {
  return outlineToSvgPath(strokeOutline(element));
};
