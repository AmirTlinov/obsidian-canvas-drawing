import type { DrawingElement, JsonObject } from "./drawing-element";
import type { CardinalSide, Rect } from "./geometry";

export const CURRENT_DRAWING_SCHEMA = 1 as const;

export interface DrawingDocument {
  readonly schema: typeof CURRENT_DRAWING_SCHEMA;
  readonly elements: readonly DrawingElement[];
  /** Semantic state that belongs to this Canvas, namespaced by its owner. */
  readonly extensions?: JsonObject;
}

export interface NativeCanvasNode {
  readonly id: string;
  readonly bounds: Rect;
  /** Known JSON Canvas fields; unrecognized host fields stay host-owned. */
  readonly type?: string;
  readonly text?: string;
  readonly file?: string;
  readonly url?: string;
  readonly label?: string;
  readonly color?: string;
}

export interface NativeCanvasEdge {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly fromSide?: CardinalSide;
  readonly toSide?: CardinalSide;
  readonly label?: string;
}

export interface DrawingWorkspace {
  readonly document: DrawingDocument;
  readonly nativeNodes: readonly NativeCanvasNode[];
  readonly nativeEdges: readonly NativeCanvasEdge[];
}

export function createEmptyDrawingDocument(): DrawingDocument {
  return { schema: CURRENT_DRAWING_SCHEMA, elements: [] };
}

export function createEmptyWorkspace(): DrawingWorkspace {
  return {
    document: createEmptyDrawingDocument(),
    nativeNodes: [],
    nativeEdges: []
  };
}
