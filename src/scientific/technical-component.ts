import {
  scientificStyle
} from "./style-presets";
import { createBoundsShapeElement } from "../core/index";
import {
  positiveTemplateNumber,
  templateIntegerAtLeast,
  templatePlane,
  templateZIndex
} from "./template-context";

import type {
  BoundsShapeElement,
  ConnectorElement,
  DimensionElement,
  DrawingOperation
} from "../core/index";
import type { ScientificTemplateContext } from "./template-context";

export interface TechnicalComponentTemplateOptions
  extends ScientificTemplateContext {
  /** `origin` is the component's top-left corner. */
  readonly width?: number;
  readonly height?: number;
  readonly label?: string;
  readonly unit?: string;
  readonly displayUnitsPerWorldUnit?: number;
  readonly precision?: number;
}

export const technicalComponentTemplate = (
  options: TechnicalComponentTemplateOptions
): readonly DrawingOperation[] => {
  const width = positiveTemplateNumber(options.width ?? 320, "width");
  const height = positiveTemplateNumber(options.height ?? 180, "height");
  const scale = positiveTemplateNumber(
    options.displayUnitsPerWorldUnit ?? 1,
    "displayUnitsPerWorldUnit"
  );
  const precision = templateIntegerAtLeast(
    options.precision ?? 0,
    0,
    "precision"
  );
  const plane = templatePlane(options);
  const { x, y } = options.origin;
  const bodyId = options.idFactory("component");
  const portRadius = 8;
  const center = { x: x + width / 2, y: y + height / 2 };

  const body = createBoundsShapeElement({
    id: bodyId,
    plane,
    zIndex: templateZIndex(options, 2),
    style: scientificStyle("technical", { fill: "#f8fafc" }),
    label: options.label ?? "Component"
  }, "rectangle", { x, y, width, height });
  const inputPort = port(
    options.idFactory("port-input"),
    x - portRadius,
    center.y - portRadius,
    portRadius,
    plane,
    templateZIndex(options, 3)
  );
  const outputPort = port(
    options.idFactory("port-output"),
    x + width - portRadius,
    center.y - portRadius,
    portRadius,
    plane,
    templateZIndex(options, 4)
  );
  const horizontalCenterline = constructionLine(
    options.idFactory("center-horizontal"),
    { x: x - 20, y: center.y },
    { x: x + width + 20, y: center.y },
    templateZIndex(options, 0)
  );
  const verticalCenterline = constructionLine(
    options.idFactory("center-vertical"),
    { x: center.x, y: y - 20 },
    { x: center.x, y: y + height + 20 },
    templateZIndex(options, 1)
  );
  const widthDimension: DimensionElement = {
    id: options.idFactory("dimension-width"),
    type: "dimension",
    plane,
    zIndex: templateZIndex(options, 5),
    style: scientificStyle("annotation"),
    unit: options.unit ?? "mm",
    scale,
    precision,
    geometry: {
      kind: "dimension",
      start: { point: { x, y: y + height } },
      end: { point: { x: x + width, y: y + height } },
      offset: 28
    }
  };
  const heightDimension: DimensionElement = {
    id: options.idFactory("dimension-height"),
    type: "dimension",
    plane,
    zIndex: templateZIndex(options, 6),
    style: scientificStyle("annotation"),
    unit: options.unit ?? "mm",
    scale,
    precision,
    geometry: {
      kind: "dimension",
      start: { point: { x: x + width, y } },
      end: { point: { x: x + width, y: y + height } },
      offset: -28
    }
  };

  return Object.freeze([
    { type: "create_shape", element: body },
    { type: "create_shape", element: inputPort },
    { type: "create_shape", element: outputPort },
    { type: "create_connector", element: horizontalCenterline },
    { type: "create_connector", element: verticalCenterline },
    { type: "create_dimension", element: widthDimension },
    { type: "create_dimension", element: heightDimension }
  ]);
};

const port = (
  id: string,
  x: number,
  y: number,
  radius: number,
  plane: "background" | "foreground",
  zIndex: number
): BoundsShapeElement =>
  createBoundsShapeElement(
    {
      id,
      plane,
      zIndex,
      style: scientificStyle("technical", { fill: "#ffffff" })
    },
    "ellipse",
    { x, y, width: radius * 2, height: radius * 2 }
  );

const constructionLine = (
  id: string,
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
  zIndex: number
): ConnectorElement => ({
  id,
  type: "connector",
  routing: "straight",
  plane: "background",
  zIndex,
  style: scientificStyle("construction"),
  geometry: {
    kind: "connector",
    start: { point: start },
    end: { point: end },
    waypoints: []
  }
});
