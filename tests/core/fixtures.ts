import {
  CURRENT_DRAWING_SCHEMA,
  createBoundsShapeElement,
  createDefaultElementStyle,
  type OrdinaryBoundsShapeElementFor,
  type AngleElement,
  type ConnectorElement,
  type DimensionElement,
  type DrawingElement,
  type DrawingWorkspace,
  type ElementStyle,
  type NativeCanvasEdge,
  type NativeCanvasNode,
  type SvgElement,
  type StrokeElement
} from "../../src/core";

export function shape(
  id: string,
  x: number,
  y: number,
  width = 100,
  height = 80,
  style: ElementStyle = createDefaultElementStyle()
): OrdinaryBoundsShapeElementFor<"rectangle"> {
  return createBoundsShapeElement(
    {
      id,
      plane: "foreground",
      zIndex: 0,
      style
    },
    "rectangle",
    { x, y, width, height }
  );
}

export function stroke(id: string): StrokeElement {
  return {
    id,
    type: "stroke",
    brush: "pen",
    plane: "foreground",
    zIndex: 1,
    style: createDefaultElementStyle(),
    geometry: {
      kind: "stroke",
      points: [
        { x: 10, y: 20, pressure: 0.2 },
        { x: 40, y: 50, pressure: 0.8 }
      ]
    }
  };
}

export function connector(
  id: string,
  from: string,
  to: string
): ConnectorElement {
  return {
    id,
    type: "connector",
    routing: "orthogonal",
    plane: "foreground",
    zIndex: 2,
    style: createDefaultElementStyle({ markerEnd: "arrow" }),
    label: "causes",
    geometry: {
      kind: "connector",
      start: {
        point: { x: 100, y: 40 },
        binding: {
          target: { kind: "drawing", id: from },
          anchor: "right"
        }
      },
      end: {
        point: { x: 200, y: 40 },
        binding: {
          target: { kind: "drawing", id: to },
          anchor: "left"
        }
      },
      waypoints: [{ x: 150, y: 40 }]
    }
  };
}

export function dimension(id: string): DimensionElement {
  return {
    id,
    type: "dimension",
    plane: "foreground",
    zIndex: 3,
    style: createDefaultElementStyle({
      markerStart: "arrow",
      markerEnd: "arrow"
    }),
    unit: "mm",
    scale: 1,
    precision: 2,
    geometry: {
      kind: "dimension",
      start: { point: { x: 0, y: 0 } },
      end: { point: { x: 100, y: 0 } },
      offset: 20
    }
  };
}

export function angle(id: string): AngleElement {
  return {
    id,
    type: "angle",
    plane: "foreground",
    zIndex: 4,
    style: createDefaultElementStyle(),
    unit: "degrees",
    precision: 1,
    geometry: {
      kind: "angle",
      vertex: { point: { x: 100, y: 100 } },
      start: { point: { x: 200, y: 100 } },
      end: { point: { x: 100, y: 0 } },
      radius: 40
    }
  };
}

export function svg(id: string, x = 0, y = 0): SvgElement {
  return {
    id,
    type: "svg",
    plane: "foreground",
    zIndex: 5,
    style: createDefaultElementStyle(),
    content:
      "<svg viewBox='0 0 100 50'><defs><linearGradient id='paint'><stop offset='0' stop-color='#7c3aed'/><stop offset='1' stop-color='#22d3ee'/></linearGradient></defs><rect width='100' height='50' rx='8' fill='url(#paint)'/></svg>",
    geometry: {
      kind: "svg",
      bounds: { x, y, width: 200, height: 100 },
      rotation: 0
    }
  };
}

export function nativeNode(
  id: string,
  x: number,
  y: number
): NativeCanvasNode {
  return { id, bounds: { x, y, width: 240, height: 120 } };
}

export function nativeEdge(
  id: string,
  fromNode: string,
  toNode: string
): NativeCanvasEdge {
  return {
    id,
    fromNode,
    toNode,
    fromSide: "right",
    toSide: "left",
    label: "semantic"
  };
}

export function workspace(
  elements: readonly DrawingElement[] = [],
  nativeNodes: readonly NativeCanvasNode[] = [],
  nativeEdges: readonly NativeCanvasEdge[] = []
): DrawingWorkspace {
  return {
    document: {
      schema: CURRENT_DRAWING_SCHEMA,
      elements
    },
    nativeNodes,
    nativeEdges
  };
}
