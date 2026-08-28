import { scientificStyle } from "./style-presets";
import {
  positiveTemplateNumber,
  templatePlane,
  templateZIndex
} from "./template-context";

import type {
  BoundsShapeElement,
  ConnectorElement,
  DrawingOperation,
  Point
} from "../core/index";
import type { ScientificTemplateContext } from "./template-context";

export interface CoordinateAxesTemplateOptions extends ScientificTemplateContext {
  /** `origin` is the axes intersection: +x points right and +y points up. */
  readonly width?: number;
  readonly height?: number;
  readonly gridSpacing?: number;
}

export const coordinateAxesTemplate = (
  options: CoordinateAxesTemplateOptions
): readonly DrawingOperation[] => {
  const width = positiveTemplateNumber(options.width ?? 400, "width");
  const height = positiveTemplateNumber(options.height ?? 300, "height");
  const spacing = positiveTemplateNumber(
    options.gridSpacing ?? 40,
    "gridSpacing"
  );
  const verticalCount = boundedLineCount(width, spacing);
  const horizontalCount = boundedLineCount(height, spacing);
  const operations: DrawingOperation[] = [];
  let zOffset = 0;

  for (let index = 1; index <= verticalCount; index += 1) {
    const x = options.origin.x + index * spacing;
    operations.push({
      type: "create_connector",
      element: gridLine(
        options.idFactory(`grid-x-${String(index)}`),
        { x, y: options.origin.y - height },
        { x, y: options.origin.y },
        templateZIndex(options, zOffset)
      )
    });
    zOffset += 1;
  }
  for (let index = 1; index <= horizontalCount; index += 1) {
    const y = options.origin.y - index * spacing;
    operations.push({
      type: "create_connector",
      element: gridLine(
        options.idFactory(`grid-y-${String(index)}`),
        { x: options.origin.x, y },
        { x: options.origin.x + width, y },
        templateZIndex(options, zOffset)
      )
    });
    zOffset += 1;
  }

  const axes: BoundsShapeElement = {
    id: options.idFactory("axes"),
    type: "shape",
    shape: "axis",
    plane: templatePlane(options),
    zIndex: templateZIndex(options, zOffset),
    style: scientificStyle("technical"),
    geometry: {
      kind: "shape",
      bounds: {
        x: options.origin.x,
        y: options.origin.y - height,
        width,
        height
      },
      rotation: 0,
      tickStep: spacing
    }
  };
  operations.push({ type: "create_shape", element: axes });
  return Object.freeze(operations);
};

const gridLine = (
  id: string,
  start: Point,
  end: Point,
  zIndex: number
): ConnectorElement => ({
  id,
  type: "connector",
  routing: "straight",
  plane: "background",
  zIndex,
  style: scientificStyle("construction", {
    dash: [2, 4],
    opacity: 0.4
  }),
  geometry: {
    kind: "connector",
    start: { point: start },
    end: { point: end },
    waypoints: []
  }
});

const boundedLineCount = (length: number, spacing: number): number => {
  const count = Math.max(0, Math.ceil(length / spacing) - 1);
  if (count > 200) {
    throw new RangeError(
      "Grid would exceed 200 construction lines per axis."
    );
  }
  return count;
};
