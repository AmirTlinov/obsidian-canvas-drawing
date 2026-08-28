import { scientificStyle } from "./style-presets";
import { createBoundsShapeElement } from "../core/index";
import {
  positiveTemplateNumber,
  templatePlane,
  templateZIndex
} from "./template-context";

import type {
  BoundsShapeElement,
  ConnectorElement,
  DrawingOperation,
  ElementBinding,
  Point
} from "../core/index";
import type { ScientificTemplateContext } from "./template-context";

export interface ResearchModelTemplateOptions extends ScientificTemplateContext {
  /** `origin` is the hypothesis node's top-left corner. */
  readonly hypothesis?: string;
  readonly evidence?: string;
  readonly mechanism?: string;
  readonly gap?: number;
}

export const researchModelTemplate = (
  options: ResearchModelTemplateOptions
): readonly DrawingOperation[] => {
  const width = 220;
  const height = 110;
  const gap = positiveTemplateNumber(options.gap ?? 100, "gap");
  const plane = templatePlane(options);
  const hypothesisId = options.idFactory("hypothesis");
  const evidenceId = options.idFactory("evidence");
  const mechanismId = options.idFactory("mechanism");
  const hypothesisOrigin = options.origin;
  const evidenceOrigin = {
    x: hypothesisOrigin.x + width + gap,
    y: hypothesisOrigin.y
  };
  const mechanismOrigin = {
    x: evidenceOrigin.x + width + gap,
    y: evidenceOrigin.y
  };

  const hypothesis = node(
    hypothesisId,
    "diamond",
    hypothesisOrigin,
    width,
    height,
    options.hypothesis ?? "Hypothesis",
    scientificStyle("annotation"),
    plane,
    templateZIndex(options, 0)
  );
  const evidence = node(
    evidenceId,
    "rectangle",
    evidenceOrigin,
    width,
    height,
    options.evidence ?? "Evidence",
    scientificStyle("technical", { fill: "#ecfdf5" }),
    plane,
    templateZIndex(options, 1)
  );
  const mechanism = node(
    mechanismId,
    "ellipse",
    mechanismOrigin,
    width,
    height,
    options.mechanism ?? "Mechanism",
    scientificStyle("technical", { fill: "#eff6ff" }),
    plane,
    templateZIndex(options, 2)
  );
  const tests = relation(
    options.idFactory("relation-tests"),
    hypothesis,
    evidence,
    "tests",
    plane,
    templateZIndex(options, 3)
  );
  const supports = relation(
    options.idFactory("relation-supports"),
    evidence,
    mechanism,
    "supports",
    plane,
    templateZIndex(options, 4)
  );

  return Object.freeze([
    { type: "create_shape", element: hypothesis },
    { type: "create_shape", element: evidence },
    { type: "create_shape", element: mechanism },
    { type: "create_connector", element: tests },
    { type: "create_connector", element: supports }
  ]);
};

const node = (
  id: string,
  shape: "rectangle" | "ellipse" | "diamond",
  origin: Point,
  width: number,
  height: number,
  label: string,
  style: BoundsShapeElement["style"],
  plane: BoundsShapeElement["plane"],
  zIndex: number
): BoundsShapeElement =>
  createBoundsShapeElement(
    { id, plane, zIndex, style, label },
    shape,
    { ...origin, width, height }
  );

const relation = (
  id: string,
  from: BoundsShapeElement,
  to: BoundsShapeElement,
  label: string,
  plane: ConnectorElement["plane"],
  zIndex: number
): ConnectorElement => {
  const fromBinding: ElementBinding = {
    target: { kind: "drawing", id: from.id },
    anchor: "right"
  };
  const toBinding: ElementBinding = {
    target: { kind: "drawing", id: to.id },
    anchor: "left"
  };
  const fromBounds = from.geometry.bounds;
  const toBounds = to.geometry.bounds;
  return {
    id,
    type: "connector",
    routing: "orthogonal",
    plane,
    zIndex,
    style: scientificStyle("technical", { markerEnd: "arrow" }),
    label,
    geometry: {
      kind: "connector",
      start: {
        point: {
          x: fromBounds.x + fromBounds.width,
          y: fromBounds.y + fromBounds.height / 2
        },
        binding: fromBinding
      },
      end: {
        point: {
          x: toBounds.x,
          y: toBounds.y + toBounds.height / 2
        },
        binding: toBinding
      },
      waypoints: []
    }
  };
};
