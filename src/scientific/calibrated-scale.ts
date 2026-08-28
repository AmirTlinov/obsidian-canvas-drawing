import { scientificStyle } from "./style-presets";
import { createBoundsShapeElement } from "../core/index";
import {
  positiveTemplateNumber,
  templateIntegerAtLeast,
  templatePlane,
  templateZIndex
} from "./template-context";

import type {
  DimensionElement,
  DrawingOperation
} from "../core/index";
import type { ScientificTemplateContext } from "./template-context";

export interface CalibratedScaleTemplateOptions extends ScientificTemplateContext {
  /** `origin` is the scale bar's bottom-left point. */
  readonly worldLength?: number;
  readonly segments?: number;
  readonly barHeight?: number;
  readonly displayUnitsPerWorldUnit?: number;
  readonly unit?: string;
  readonly precision?: number;
}

export const calibratedScaleTemplate = (
  options: CalibratedScaleTemplateOptions
): readonly DrawingOperation[] => {
  const length = positiveTemplateNumber(
    options.worldLength ?? 250,
    "worldLength"
  );
  const segments = templateIntegerAtLeast(
    options.segments ?? 5,
    1,
    "segments"
  );
  const height = positiveTemplateNumber(
    options.barHeight ?? 16,
    "barHeight"
  );
  const scale = positiveTemplateNumber(
    options.displayUnitsPerWorldUnit ?? 1,
    "displayUnitsPerWorldUnit"
  );
  const precision = templateIntegerAtLeast(
    options.precision ?? 0,
    0,
    "precision"
  );
  const segmentWidth = length / segments;
  const plane = templatePlane(options);
  const operations: DrawingOperation[] = [];

  for (let index = 0; index < segments; index += 1) {
    const segment = createBoundsShapeElement(
      {
        id: options.idFactory(`scale-segment-${String(index)}`),
        plane,
        zIndex: templateZIndex(options, index),
        style: scientificStyle("technical", {
          fill: index % 2 === 0 ? "#1f3a5f" : "#ffffff"
        })
      },
      "rectangle",
      {
        x: options.origin.x + index * segmentWidth,
        y: options.origin.y - height,
        width: segmentWidth,
        height
      }
    );
    operations.push({ type: "create_shape", element: segment });
  }

  const dimension: DimensionElement = {
    id: options.idFactory("scale-dimension"),
    type: "dimension",
    plane,
    zIndex: templateZIndex(options, segments),
    style: scientificStyle("annotation"),
    unit: options.unit ?? "m",
    scale,
    precision,
    geometry: {
      kind: "dimension",
      start: { point: options.origin },
      end: {
        point: {
          x: options.origin.x + length,
          y: options.origin.y
        }
      },
      offset: 24
    }
  };
  operations.push({ type: "create_dimension", element: dimension });
  return Object.freeze(operations);
};
