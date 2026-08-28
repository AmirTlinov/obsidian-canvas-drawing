import {
  connectorPathMidpoint,
  connectorRoutePoints,
  getBoundsShapeSilhouette,
  getElementBounds,
  isKnownDrawingElement,
  rectCenter,
  scalePointBetweenRects,
  translateElementGeometry,
  unionRects
} from "../core/index";

import type {
  AngleElement,
  BoundsShapeElement,
  DimensionElement,
  DrawingDocument,
  DrawingElement,
  ElementGeometry,
  ElementStyle,
  KnownDrawingElement,
  LabelPosition,
  Point,
  Rect,
  SvgElement
} from "../core/index";

export const SELECTION_HIT_TOLERANCE = 8;

export type ResizeHandle =
  | "north-west"
  | "north"
  | "north-east"
  | "east"
  | "south-east"
  | "south"
  | "south-west"
  | "west";

export interface SelectionHandle {
  readonly id: ResizeHandle;
  readonly point: Point;
  readonly cursor:
    | "nwse-resize"
    | "ns-resize"
    | "nesw-resize"
    | "ew-resize";
}

/**
 * One already-resolved piece of a resize contour. The browser receives these
 * pieces separately, so its cursor is truthful before the first pointermove
 * and the gesture consumes the very same handle.
 */
export interface ResizeOutlineSegment {
  readonly handle: ResizeHandle;
  readonly start: Point;
  readonly end: Point;
}

const CURVED_RESIZE_OUTLINE_STEPS = 48;
const ROUNDED_CORNER_RESIZE_STEPS = 6;
const RESIZE_INTERACTION_SUBDIVISIONS = 4;

export interface ElementHit {
  readonly id: string;
  readonly element: KnownDrawingElement;
}

export type BoundsResizeElement = BoundsShapeElement | SvgElement;

export interface DrawingResizeHit {
  readonly id: string;
  readonly element: BoundsResizeElement;
  readonly handle: ResizeHandle;
}

export interface AngleDisplayGeometry {
  readonly vertex: Point;
  readonly start: Point;
  readonly end: Point;
  readonly arcStart: Point;
  readonly arcEnd: Point;
  readonly labelPoint: Point;
  readonly arcPoints: readonly Point[];
  readonly angleRadians: number;
  readonly sweep: 0 | 1;
}

const addPadding = (rect: Rect, padding: number): Rect => ({
  x: rect.x - padding,
  y: rect.y - padding,
  width: rect.width + padding * 2,
  height: rect.height + padding * 2
});

const pointsBounds = (
  points: readonly Point[],
  padding: number
): Rect | null => {
  if (points.length === 0) {
    return null;
  }

  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }

  return addPadding(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    },
    padding
  );
};

const midpoint = (start: Point, end: Point): Point => ({
  x: (start.x + end.x) / 2,
  y: (start.y + end.y) / 2
});

export const dimensionDisplayPoints = (
  element: DimensionElement
): {
  readonly start: Point;
  readonly end: Point;
  readonly sourceStart: Point;
  readonly sourceEnd: Point;
} => {
  const sourceStart = element.geometry.start.point;
  const sourceEnd = element.geometry.end.point;
  const deltaX = sourceEnd.x - sourceStart.x;
  const deltaY = sourceEnd.y - sourceStart.y;
  const length = Math.hypot(deltaX, deltaY);
  const normal =
    length === 0
      ? { x: 0, y: -element.geometry.offset }
      : {
          x: (-deltaY / length) * element.geometry.offset,
          y: (deltaX / length) * element.geometry.offset
        };

  return {
    sourceStart,
    sourceEnd,
    start: {
      x: sourceStart.x + normal.x,
      y: sourceStart.y + normal.y
    },
    end: {
      x: sourceEnd.x + normal.x,
      y: sourceEnd.y + normal.y
    }
  };
};

export const angleDisplayGeometry = (
  element: AngleElement
): AngleDisplayGeometry => {
  const vertex = element.geometry.vertex.point;
  const start = element.geometry.start.point;
  const end = element.geometry.end.point;
  const startAngle = Math.atan2(start.y - vertex.y, start.x - vertex.x);
  const endAngle = Math.atan2(end.y - vertex.y, end.x - vertex.x);
  const clockwise = normalizeRadians(endAngle - startAngle);
  const sweep: 0 | 1 = clockwise <= Math.PI ? 1 : 0;
  const angleRadians = sweep === 1 ? clockwise : Math.PI * 2 - clockwise;
  const signedAngle = sweep === 1 ? angleRadians : -angleRadians;
  const radius = element.geometry.radius;
  const steps = Math.max(8, Math.ceil((angleRadians / Math.PI) * 24));
  const arcPoints = Array.from({ length: steps + 1 }, (_, index) => {
    const ratio = index / steps;
    const angle = startAngle + signedAngle * ratio;
    return {
      x: vertex.x + Math.cos(angle) * radius,
      y: vertex.y + Math.sin(angle) * radius
    };
  });
  const middleAngle = startAngle + signedAngle / 2;
  const labelRadius = radius + Math.max(10, element.style.fontSize * 0.7);

  return {
    vertex,
    start,
    end,
    arcStart: arcPoints[0] ?? vertex,
    arcEnd: arcPoints.at(-1) ?? vertex,
    labelPoint: {
      x: vertex.x + Math.cos(middleAngle) * labelRadius,
      y: vertex.y + Math.sin(middleAngle) * labelRadius
    },
    arcPoints,
    angleRadians,
    sweep
  };
};

export const dimensionDisplayLabel = (
  element: DimensionElement,
  points = dimensionDisplayPoints(element)
): string => {
  const value = (
    Math.hypot(
      points.sourceEnd.x - points.sourceStart.x,
      points.sourceEnd.y - points.sourceStart.y
    ) * element.scale
  ).toFixed(element.precision);
  return (
    element.label ??
    `${value}${element.unit.length === 0 ? "" : ` ${element.unit}`}`
  );
};

export const angleDisplayLabel = (
  element: AngleElement,
  display = angleDisplayGeometry(element)
): string => {
  const value =
    element.unit === "degrees"
      ? (display.angleRadians * 180) / Math.PI
      : display.angleRadians;
  const suffix = element.unit === "degrees" ? "°" : " rad";
  return element.label ?? `${value.toFixed(element.precision)}${suffix}`;
};

export const labelHaloStrokeWidth = (style: ElementStyle): number =>
  Math.max(2, style.fontSize / 5);

/**
 * Browser and headless export use the same conservative text rectangle.
 * One em per Unicode scalar intentionally overestimates common glyphs while
 * remaining deterministic for agents, hit-testing, marquee and export.
 */
export const labelPaintBounds = (
  label: string,
  at: Point,
  style: ElementStyle
): Rect | null => {
  const glyphCount = Array.from(label).length;
  if (glyphCount === 0) {
    return null;
  }
  const width = glyphCount * style.fontSize;
  const height = style.fontSize * 1.5;
  const halo = labelHaloStrokeWidth(style) / 2;
  return {
    x: at.x - width / 2 - halo,
    y: at.y - height / 2 - halo,
    width: width + halo * 2,
    height: height + halo * 2
  };
};

export const visualElementGeometryBounds = (
  element: DrawingElement
): Rect | null => {
  if (!isKnownDrawingElement(element)) {
    return null;
  }

  const padding = Math.max(0, element.style.strokeWidth / 2);
  switch (element.type) {
    case "stroke": {
      const bounds = getElementBounds(element);
      return bounds === null ? null : addPadding(bounds, padding);
    }
    case "shape": {
      if (element.shape !== "polyline") {
        return rotatedBounds(
          element.geometry.bounds,
          element.geometry.rotation
        );
      }
      const bounds = getElementBounds(element);
      return bounds === null ? null : addPadding(bounds, padding);
    }
    case "connector": {
      const bounds = getElementBounds(element);
      return bounds === null ? null : addPadding(bounds, padding);
    }
    case "dimension": {
      const points = dimensionDisplayPoints(element);
      return pointsBounds(
        [points.sourceStart, points.start, points.end, points.sourceEnd],
        padding
      );
    }
    case "angle": {
      const display = angleDisplayGeometry(element);
      return pointsBounds(
        [
          display.vertex,
          display.start,
          display.end,
          display.labelPoint,
          ...display.arcPoints
        ],
        padding
      );
    }
    case "svg":
      return rotatedBounds(
        element.geometry.bounds,
        element.geometry.rotation
      );
  }
};

export interface DrawingLabelPlacement {
  readonly point: Point;
  readonly text: string;
  readonly rotation: number;
  readonly rotationOrigin?: Point;
}

/**
 * Painted label extents around its semantic anchor in the shape's unrotated
 * coordinate space. The live scene supplies exact SVG glyph metrics; headless
 * consumers keep using the deterministic conservative bounds below.
 */
export interface LabelPaintInsets {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * The one semantic position of an element's visible label. Rendering,
 * hit-testing, export bounds and direct editing all resolve through it.
 */
export const drawingLabelPlacement = (
  element: KnownDrawingElement
): DrawingLabelPlacement | null => {
  switch (element.type) {
    case "stroke": {
      const bounds = visualElementGeometryBounds(element);
      return bounds === null
        ? null
        : {
            point: rectCenter(bounds),
            text: element.label ?? "",
            rotation: 0
          };
    }
    case "shape": {
      if (element.shape !== "polyline") {
        const bounds = element.geometry.bounds;
        const position = element.labelPosition ?? { x: 0.5, y: 0.5 };
        return {
          point: {
            x: bounds.x + bounds.width * position.x,
            y: bounds.y + bounds.height * position.y
          },
          text: element.label ?? "",
          rotation: element.geometry.rotation,
          rotationOrigin: rectCenter(bounds)
        };
      }
      const bounds = visualElementGeometryBounds(element);
      return bounds === null
        ? null
        : {
            point: rectCenter(bounds),
            text: element.label ?? "",
            rotation: 0
          };
    }
    case "connector":
      return {
        point: connectorPathMidpoint(element),
        text: element.label ?? "",
        rotation: 0
      };
    case "dimension": {
      const points = dimensionDisplayPoints(element);
      return {
        point: midpoint(points.start, points.end),
        text: dimensionDisplayLabel(element, points),
        rotation: 0
      };
    }
    case "angle": {
      const display = angleDisplayGeometry(element);
      return {
        point: display.labelPoint,
        text: angleDisplayLabel(element, display),
        rotation: 0
      };
    }
    case "svg":
      return {
        point: rectCenter(element.geometry.bounds),
        text: element.label ?? "",
        rotation: 0
      };
  }
};

export const visualElementLabelBounds = (
  element: DrawingElement
): Rect | null => {
  if (!isKnownDrawingElement(element)) {
    return null;
  }
  const placement = drawingLabelPlacement(element);
  if (placement === null || placement.text.length === 0) {
    return null;
  }
  const bounds = labelPaintBounds(
    placement.text,
    placement.point,
    element.style
  );
  return bounds === null || placement.rotation === 0
    ? bounds
    : rotatedBounds(
        bounds,
        placement.rotation,
        placement.rotationOrigin ?? rectCenter(bounds)
      );
};

export const hitBoundsShapeLabel = (
  element: BoundsShapeElement,
  worldPoint: Point,
  tolerance = 0,
  exactInsets?: LabelPaintInsets
): boolean => {
  const placement = drawingLabelPlacement(element);
  if (placement === null || placement.text.length === 0) {
    return false;
  }
  const bounds =
    exactInsets === undefined
      ? labelPaintBounds(
          placement.text,
          placement.point,
          element.style
        )
      : rectFromLabelInsets(placement.point, exactInsets);
  if (bounds === null) {
    return false;
  }
  const localPoint = rotateAround(
    worldPoint,
    placement.rotationOrigin ?? rectCenter(element.geometry.bounds),
    -placement.rotation
  );
  return pointInRect(localPoint, addPadding(bounds, tolerance));
};

/**
 * Offset from the label anchor to the exact point a person grabbed, expressed
 * in the shape's unrotated coordinate space. Keeping it for the whole gesture
 * prevents the label from jumping underneath the pointer on first movement.
 */
export const boundsShapeLabelGrabOffset = (
  element: BoundsShapeElement,
  worldPoint: Point
): Point => {
  const placement = drawingLabelPlacement(element);
  if (placement === null) {
    return { x: 0, y: 0 };
  }
  const localPoint = rotateAround(
    worldPoint,
    rectCenter(element.geometry.bounds),
    -element.geometry.rotation
  );
  return {
    x: localPoint.x - placement.point.x,
    y: localPoint.y - placement.point.y
  };
};

export interface BoundsShapeLabelDragMetrics {
  readonly paintInsets?: LabelPaintInsets | null;
  readonly grabOffset?: Point;
  /** World-space radius that magnetizes the label anchor to the shape center. */
  readonly centerSnapDistance?: number;
}

/** Converts a world-space drag into a visibly contained label position. */
export const boundsShapeLabelPositionAt = (
  element: BoundsShapeElement,
  worldPoint: Point,
  metrics: BoundsShapeLabelDragMetrics = {}
): LabelPosition => {
  const bounds = element.geometry.bounds;
  const center = rectCenter(bounds);
  const localPoint = rotateAround(
    worldPoint,
    center,
    -element.geometry.rotation
  );
  const placement = drawingLabelPlacement(element);
  const paintInsets =
    metrics.paintInsets ??
    (placement === null
      ? EMPTY_LABEL_INSETS
      : conservativeLabelInsets(
          placement.text,
          element.style
        ));
  const grabOffset = metrics.grabOffset ?? { x: 0, y: 0 };
  const desired = {
    x: localPoint.x - grabOffset.x,
    y: localPoint.y - grabOffset.y
  };
  const snapsToCenter =
    metrics.centerSnapDistance !== undefined &&
    Number.isFinite(metrics.centerSnapDistance) &&
    metrics.centerSnapDistance >= 0 &&
    Math.hypot(desired.x - center.x, desired.y - center.y) <=
      metrics.centerSnapDistance;
  const target = snapsToCenter ? center : desired;
  const x = constrainLabelAxis(
    target.x,
    bounds.x,
    bounds.width,
    paintInsets.left,
    paintInsets.right
  );
  const y = constrainLabelAxis(
    target.y,
    bounds.y,
    bounds.height,
    paintInsets.top,
    paintInsets.bottom
  );
  return snapsToCenter && x === center.x && y === center.y
    ? { x: 0.5, y: 0.5 }
    : {
        x: (x - bounds.x) / bounds.width,
        y: (y - bounds.y) / bounds.height
      };
};

const EMPTY_LABEL_INSETS: LabelPaintInsets = {
  left: 0,
  right: 0,
  top: 0,
  bottom: 0
};

const rectFromLabelInsets = (
  at: Point,
  insets: LabelPaintInsets
): Rect => ({
  x: at.x - insets.left,
  y: at.y - insets.top,
  width: insets.left + insets.right,
  height: insets.top + insets.bottom
});

const conservativeLabelInsets = (
  label: string,
  style: ElementStyle
): LabelPaintInsets => {
  const bounds = labelPaintBounds(label, { x: 0, y: 0 }, style);
  return bounds === null
    ? EMPTY_LABEL_INSETS
    : {
        left: -bounds.x,
        right: bounds.x + bounds.width,
        top: -bounds.y,
        bottom: bounds.y + bounds.height
      };
};

const constrainLabelAxis = (
  value: number,
  start: number,
  size: number,
  before: number,
  after: number
): number => {
  if (before + after <= size) {
    return Math.min(
      start + size - after,
      Math.max(start + before, value)
    );
  }
  return Math.min(
    start + size,
    Math.max(start, start + size / 2 + (before - after) / 2)
  );
};

export const visualElementBounds = (element: DrawingElement): Rect | null =>
  unionRects([
    visualElementGeometryBounds(element),
    visualElementLabelBounds(element)
  ]);

const rotatedBounds = (
  bounds: Rect,
  rotation: number,
  center = rectCenter(bounds)
): Rect => {
  if (rotation % 360 === 0) {
    return { ...bounds };
  }
  const corners = [
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    { x: bounds.x, y: bounds.y + bounds.height }
  ].map((corner) => rotateAround(corner, center, rotation));

  return pointsBounds(corners, 0) ?? { ...bounds };
};

export const selectionBounds = (
  document: DrawingDocument,
  ids: ReadonlySet<string> | readonly string[]
): Rect | null => {
  const selected = ids instanceof Set ? ids : new Set(ids);
  return unionRects(
    document.elements
      .filter((element) => selected.has(element.id))
      .map((element) => visualElementBounds(element))
  );
};

export const selectionHandles = (
  bounds: Rect,
  rotation = 0
): readonly SelectionHandle[] => {
  const left = bounds.x;
  const centerX = bounds.x + bounds.width / 2;
  const right = bounds.x + bounds.width;
  const top = bounds.y;
  const centerY = bounds.y + bounds.height / 2;
  const bottom = bounds.y + bounds.height;

  const handles: readonly SelectionHandle[] = [
    { id: "north-west", point: { x: left, y: top }, cursor: "nwse-resize" },
    { id: "north", point: { x: centerX, y: top }, cursor: "ns-resize" },
    {
      id: "north-east",
      point: { x: right, y: top },
      cursor: "nesw-resize"
    },
    {
      id: "east",
      point: { x: right, y: centerY },
      cursor: "ew-resize"
    },
    {
      id: "south-east",
      point: { x: right, y: bottom },
      cursor: "nwse-resize"
    },
    {
      id: "south",
      point: { x: centerX, y: bottom },
      cursor: "ns-resize"
    },
    {
      id: "south-west",
      point: { x: left, y: bottom },
      cursor: "nesw-resize"
    },
    {
      id: "west",
      point: { x: left, y: centerY },
      cursor: "ew-resize"
    }
  ];
  if (rotation % 360 === 0) {
    return handles;
  }
  const center = rectCenter(bounds);
  return handles.map((handle) => ({
    ...handle,
    point: rotateAround(handle.point, center, rotation),
    cursor: rotateResizeCursor(handle.cursor, rotation)
  }));
};

const rotateResizeCursor = (
  cursor: SelectionHandle["cursor"],
  rotation: number
): SelectionHandle["cursor"] => {
  const baseAngle =
    cursor === "ew-resize"
      ? 0
      : cursor === "nwse-resize"
        ? 45
        : cursor === "ns-resize"
          ? 90
          : 135;
  const angle = ((baseAngle + rotation) % 180 + 180) % 180;
  const index = Math.round(angle / 45) % 4;
  return (
    ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"] as const
  )[index] ?? cursor;
};

export const resizeBoundsFromHandle = (
  original: Rect,
  handle: ResizeHandle,
  point: Point,
  minimumSize = 1
): Rect => {
  let left = original.x;
  let top = original.y;
  let right = original.x + original.width;
  let bottom = original.y + original.height;

  if (handle.includes("west")) {
    left = Math.min(point.x, right - minimumSize);
  }
  if (handle.includes("east")) {
    right = Math.max(point.x, left + minimumSize);
  }
  if (handle.includes("north")) {
    top = Math.min(point.y, bottom - minimumSize);
  }
  if (handle.includes("south")) {
    bottom = Math.max(point.y, top + minimumSize);
  }

  return { x: left, y: top, width: right - left, height: bottom - top };
};

/**
 * Resize an oriented bounds shape in its own axes while preserving the
 * opposite handle in world space. The returned rect remains the unrotated
 * geometry bounds consumed by the renderer.
 */
export const resizeRotatedBoundsFromHandle = (
  original: Rect,
  rotation: number,
  handle: ResizeHandle,
  worldPoint: Point,
  minimumSize = 1
): Rect => {
  if (rotation % 360 === 0) {
    return resizeBoundsFromHandle(
      original,
      handle,
      worldPoint,
      minimumSize
    );
  }
  const center = rectCenter(original);
  const localPoint = rotateAround(worldPoint, center, -rotation);
  const local = resizeBoundsFromHandle(
    original,
    handle,
    localPoint,
    minimumSize
  );
  const localCenter = rectCenter(local);
  const worldCenter = rotateAround(localCenter, center, rotation);
  return {
    x: worldCenter.x - local.width / 2,
    y: worldCenter.y - local.height / 2,
    width: local.width,
    height: local.height
  };
};

export const hitTestDrawing = (
  document: DrawingDocument,
  point: Point,
  tolerance = SELECTION_HIT_TOLERANCE
): ElementHit | null => {
  const ordered = document.elements
    .filter(isKnownDrawingElement)
    .slice()
    .sort((left, right) => {
      const planeDifference =
        planeOrder(left.plane) - planeOrder(right.plane);
      return planeDifference === 0
        ? left.zIndex - right.zIndex
        : planeDifference;
    });

  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const element = ordered[index];
    if (element !== undefined && hitElement(element, point, tolerance)) {
      return { id: element.id, element };
    }
  }
  return null;
};

/**
 * Finds the visually topmost closed drawing silhouette that can own a direct
 * resize gesture. Labels and interior structure do not participate: the same
 * outer contour is shared by rendering, hover and the eventual transform.
 */
export const hitTestDrawingResizeBoundary = (
  document: DrawingDocument,
  point: Point,
  tolerance: number
): DrawingResizeHit | null => {
  const ordered = document.elements
    .filter(
      (element): element is BoundsResizeElement =>
        isKnownDrawingElement(element) &&
        (element.type === "svg" ||
          (element.type === "shape" && element.shape !== "polyline"))
    )
    .slice()
    .sort((left, right) => {
      const planeDifference =
        planeOrder(left.plane) - planeOrder(right.plane);
      return planeDifference === 0
        ? left.zIndex - right.zIndex
        : planeDifference;
    });

  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const element = ordered[index];
    if (element === undefined) {
      continue;
    }
    const handle = hitDrawingResizeBoundary(
      element,
      point,
      tolerance
    );
    if (handle !== null) {
      return { id: element.id, element, handle };
    }
  }
  return null;
};

const planeOrder = (plane: "background" | "foreground"): number =>
  plane === "background" ? 0 : 1;

const hitElement = (
  element: KnownDrawingElement,
  point: Point,
  tolerance: number
): boolean => {
  const labelBounds = visualElementLabelBounds(element);
  if (
    labelBounds !== null &&
    pointInRect(point, addPadding(labelBounds, tolerance))
  ) {
    return true;
  }
  const threshold = Math.max(
    tolerance,
    element.style.strokeWidth / 2 + tolerance / 2
  );

  switch (element.type) {
    case "stroke":
      return hitSegments(element.geometry.points, point, threshold);
    case "shape": {
      if (element.shape !== "polyline") {
        return hitBoundsShape(element, point, threshold);
      }
      if (
        element.geometry.closed &&
        pointInPolygon(point, element.geometry.points)
      ) {
        return true;
      }
      const points = element.geometry.closed
        ? [...element.geometry.points, element.geometry.points[0]].filter(
            (item): item is Point => item !== undefined
          )
        : element.geometry.points;
      return hitSegments(points, point, threshold);
    }
    case "connector":
      return hitSegments(
        connectorRoutePoints(element),
        point,
        threshold
      );
    case "dimension": {
      const displayed = dimensionDisplayPoints(element);
      return (
        hitSegments([displayed.sourceStart, displayed.start], point, threshold) ||
        hitSegments([displayed.start, displayed.end], point, threshold) ||
        hitSegments([displayed.end, displayed.sourceEnd], point, threshold)
      );
    }
    case "angle": {
      const displayed = angleDisplayGeometry(element);
      return (
        hitSegments([displayed.vertex, displayed.start], point, threshold) ||
        hitSegments([displayed.vertex, displayed.end], point, threshold) ||
        hitSegments(displayed.arcPoints, point, threshold)
      );
    }
    case "svg": {
      const center = rectCenter(element.geometry.bounds);
      const local = rotateAround(
        point,
        center,
        -element.geometry.rotation
      );
      return pointInRect(
        local,
        addPadding(element.geometry.bounds, tolerance)
      );
    }
  }
};

const hitBoundsShape = (
  element: BoundsShapeElement,
  worldPoint: Point,
  tolerance: number
): boolean => {
  const bounds = element.geometry.bounds;
  const center = rectCenter(bounds);
  const point = rotateAround(worldPoint, center, -element.geometry.rotation);
  const expanded = addPadding(bounds, tolerance);
  if (!pointInRect(point, expanded)) {
    return false;
  }

  const silhouette = getBoundsShapeSilhouette(element);
  if (silhouette.kind === "rectangle") {
    return hitRoundedRectangle(
      point,
      silhouette.bounds,
      silhouette.radius,
      tolerance
    );
  }
  if (silhouette.kind === "cylinder") {
    return hitCylinder(
      point,
      silhouette.bounds,
      silhouette.capHeight,
      tolerance
    );
  }
  if (silhouette.kind === "axis") {
    return (
      hitSegments(
        [silhouette.origin, silhouette.horizontalEnd],
        point,
        tolerance
      ) ||
      hitSegments(
        [silhouette.origin, silhouette.verticalEnd],
        point,
        tolerance
      ) ||
      silhouette.ticks.some((tick) =>
        hitSegments([tick.start, tick.end], point, tolerance)
      )
    );
  }
  if (silhouette.kind === "cycle") {
    return silhouette.arcs.some((arc) =>
      hitSegments(arc.points, point, tolerance)
    );
  }
  if (silhouette.kind === "polygon") {
    const closed = [
      ...silhouette.outline,
      silhouette.outline[0]
    ].filter((candidate): candidate is Point => candidate !== undefined);
    return (
      pointInPolygon(point, silhouette.outline) ||
      hitSegments(closed, point, tolerance)
    );
  }
  if (silhouette.kind === "arc") {
    return silhouette.arcs.some((arc) =>
      hitSegments(arc.points, point, tolerance)
    );
  }
  if (silhouette.kind === "wave" || silhouette.kind === "brace") {
    return hitSegments(silhouette.points, point, tolerance);
  }

  const normalizedX =
    silhouette.bounds.width === 0
      ? 0
      : Math.abs(
          (point.x - center.x) / (silhouette.bounds.width / 2)
        );
  const normalizedY =
    silhouette.bounds.height === 0
      ? 0
      : Math.abs(
          (point.y - center.y) / (silhouette.bounds.height / 2)
        );
  const normalizedTolerance =
    tolerance /
    Math.max(
      1,
      Math.min(silhouette.bounds.width, silhouette.bounds.height) / 2
    );
  const normalizedDistanceSquared =
    normalizedX * normalizedX + normalizedY * normalizedY;
  if (normalizedDistanceSquared > (1 + normalizedTolerance) ** 2) {
    return false;
  }
  const innerRadius = silhouette.innerRadius;
  return (
    innerRadius === 0 ||
    normalizedDistanceSquared >=
      Math.max(0, innerRadius - normalizedTolerance) ** 2
  );
};

const hitRoundedRectangle = (
  point: Point,
  bounds: Rect,
  radius: number,
  tolerance: number
): boolean => {
  if (radius <= 0) {
    return true;
  }
  const center = rectCenter(bounds);
  const horizontal = Math.abs(point.x - center.x) - (bounds.width / 2 - radius);
  const vertical =
    Math.abs(point.y - center.y) - (bounds.height / 2 - radius);
  return (
    Math.hypot(Math.max(0, horizontal), Math.max(0, vertical)) <=
    radius + tolerance
  );
};

const hitCylinder = (
  point: Point,
  bounds: Rect,
  capHeight: number,
  tolerance: number
): boolean => {
  const centerX = bounds.x + bounds.width / 2;
  const topCenterY = bounds.y + capHeight / 2;
  const bottomCenterY = bounds.y + bounds.height - capHeight / 2;
  if (
    point.x >= bounds.x - tolerance &&
    point.x <= bounds.x + bounds.width + tolerance &&
    point.y >= topCenterY &&
    point.y <= bottomCenterY
  ) {
    return true;
  }
  const radiusX = bounds.width / 2 + tolerance;
  const radiusY = capHeight / 2 + tolerance;
  const centerY =
    point.y < topCenterY ? topCenterY : bottomCenterY;
  const normalizedX = (point.x - centerX) / Math.max(1, radiusX);
  const normalizedY = (point.y - centerY) / Math.max(1, radiusY);
  return normalizedX * normalizedX + normalizedY * normalizedY <= 1;
};

/**
 * The one outer contour that owns direct resizing for every bounds-derived
 * shape. Closed forms expose their real silhouette; open scientific forms use
 * their otherwise empty bounds perimeter, so their visible stroke remains a
 * move target and their semantic handles retain priority. Internal rings,
 * seams, ticks and harmonics are structure inside the element, never a second
 * size owner.
 */
export const boundsShapeResizeOutline = (
  element: BoundsShapeElement
): readonly Point[] | null => {
  const silhouette = getBoundsShapeSilhouette(element);
  let points: readonly Point[];
  switch (silhouette.kind) {
    case "rectangle":
      points = roundedRectangleResizeOutline(
        silhouette.bounds,
        silhouette.radius
      );
      break;
    case "ellipse":
      points = ellipseResizeOutline(silhouette.bounds);
      break;
    case "polygon":
      points = closeOutline(silhouette.outline);
      break;
    case "cylinder":
      points = cylinderResizeOutline(
        silhouette.bounds,
        silhouette.capHeight
      );
      break;
    case "cycle":
      points = ellipseResizeOutline(element.geometry.bounds);
      break;
    case "axis":
    case "wave":
    case "arc":
    case "brace":
      points = rectResizeOutline(element.geometry.bounds);
      break;
    default:
      return null;
  }
  if (element.geometry.rotation % 360 === 0) {
    return points;
  }
  const center = rectCenter(element.geometry.bounds);
  return points.map((point) =>
    rotateAround(point, center, element.geometry.rotation)
  );
};

/** One resize perimeter for every drawing whose geometry owns bounds. */
export const drawingResizeOutline = (
  element: BoundsResizeElement
): readonly Point[] | null => {
  if (element.type === "shape") {
    return boundsShapeResizeOutline(element);
  }
  const points = rectResizeOutline(element.geometry.bounds);
  if (element.geometry.rotation === 0) {
    return points;
  }
  const center = rectCenter(element.geometry.bounds);
  return points.map((point) =>
    rotateAround(point, center, element.geometry.rotation)
  );
};

/**
 * Resolves a nearby point on the outer silhouette into the same eight resize
 * directions already consumed by the canonical geometry transaction.
 */
export const hitBoundsShapeResizeBoundary = (
  element: BoundsShapeElement,
  worldPoint: Point,
  tolerance: number
): ResizeHandle | null => {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return null;
  }
  const outline = boundsShapeResizeOutline(element);
  if (outline === null) {
    return null;
  }
  const { bounds } = element.geometry;
  const effectiveTolerance = Math.min(
    tolerance,
    Math.max(1, Math.min(bounds.width, bounds.height) * 0.24)
  );
  if (!hitSegments(outline, worldPoint, effectiveTolerance)) {
    return null;
  }

  return resizeHandleAtPoint(
    bounds,
    element.geometry.rotation,
    worldPoint
  );
};

export const hitDrawingResizeBoundary = (
  element: BoundsResizeElement,
  worldPoint: Point,
  tolerance: number
): ResizeHandle | null => {
  if (element.type === "shape") {
    return hitBoundsShapeResizeBoundary(element, worldPoint, tolerance);
  }
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return null;
  }
  const outline = drawingResizeOutline(element);
  if (outline === null) {
    return null;
  }
  const { bounds } = element.geometry;
  const effectiveTolerance = Math.min(
    tolerance,
    Math.max(1, Math.min(bounds.width, bounds.height) * 0.24)
  );
  return hitSegments(outline, worldPoint, effectiveTolerance)
    ? resizeHandleAtPoint(bounds, element.geometry.rotation, worldPoint)
    : null;
};

const resizeHandleForNormalizedPoint = (
  normalizedX: number,
  normalizedY: number
): ResizeHandle => {
  const horizontal = normalizedX < 0 ? "west" : "east";
  const vertical = normalizedY < 0 ? "north" : "south";
  const absoluteX = Math.abs(normalizedX);
  const absoluteY = Math.abs(normalizedY);
  const dominant = Math.max(absoluteX, absoluteY);
  const diagonal =
    dominant > 0 && Math.min(absoluteX, absoluteY) / dominant >= 0.5;
  if (diagonal) {
    return `${vertical}-${horizontal}` as ResizeHandle;
  }
  return absoluteX > absoluteY ? horizontal : vertical;
};

/** Resolves a world point into an oriented bounds' resize vocabulary. */
export const resizeHandleAtPoint = (
  bounds: Rect,
  rotation: number,
  worldPoint: Point
): ResizeHandle => {
  const center = rectCenter(bounds);
  const point = rotateAround(worldPoint, center, -rotation);
  const normalizedX =
    (point.x - center.x) / Math.max(1, bounds.width / 2);
  const normalizedY =
    (point.y - center.y) / Math.max(1, bounds.height / 2);
  return resizeHandleForNormalizedPoint(normalizedX, normalizedY);
};

/**
 * Partitions a canonical outline into stable DOM hit segments. Four equal
 * subdivisions put rectangular quarter-boundaries exactly at the same
 * normalized directions used by resizeHandleAtPoint; sampled curves and
 * polygons retain their real silhouette.
 */
export const resizeOutlineSegments = (
  outline: readonly Point[],
  bounds: Rect,
  rotation = 0
): readonly ResizeOutlineSegment[] => {
  const segments: ResizeOutlineSegment[] = [];
  for (let index = 1; index < outline.length; index += 1) {
    const edgeStart = outline[index - 1];
    const edgeEnd = outline[index];
    if (edgeStart === undefined || edgeEnd === undefined) {
      continue;
    }
    for (
      let subdivision = 0;
      subdivision < RESIZE_INTERACTION_SUBDIVISIONS;
      subdivision += 1
    ) {
      const start = interpolatePoint(
        edgeStart,
        edgeEnd,
        subdivision / RESIZE_INTERACTION_SUBDIVISIONS
      );
      const end = interpolatePoint(
        edgeStart,
        edgeEnd,
        (subdivision + 1) / RESIZE_INTERACTION_SUBDIVISIONS
      );
      if (start.x === end.x && start.y === end.y) {
        continue;
      }
      segments.push({
        handle: resizeHandleAtPoint(
          bounds,
          rotation,
          interpolatePoint(start, end, 0.5)
        ),
        start,
        end
      });
    }
  }
  return segments;
};

const interpolatePoint = (
  start: Point,
  end: Point,
  ratio: number
): Point => ({
  x: start.x + (end.x - start.x) * ratio,
  y: start.y + (end.y - start.y) * ratio
});

/** Rectangular native cards use the same boundary vocabulary as drawings. */
export const hitRectResizeBoundary = (
  bounds: Rect,
  point: Point,
  tolerance: number
): ResizeHandle | null => {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return null;
  }
  const effectiveTolerance = Math.min(
    tolerance,
    Math.max(1, Math.min(bounds.width, bounds.height) * 0.24)
  );
  if (!hitSegments(rectResizeOutline(bounds), point, effectiveTolerance)) {
    return null;
  }

  return resizeHandleAtPoint(bounds, 0, point);
};

export const rectResizeOutline = (bounds: Rect): readonly Point[] =>
  closeOutline([
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    { x: bounds.x, y: bounds.y + bounds.height }
  ]);

const roundedRectangleResizeOutline = (
  bounds: Rect,
  requestedRadius: number
): readonly Point[] => {
  const radius = Math.max(
    0,
    Math.min(requestedRadius, bounds.width / 2, bounds.height / 2)
  );
  if (radius === 0) {
    return closeOutline([
      { x: bounds.x, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y + bounds.height }
    ]);
  }
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  return closeOutline([
    ...sampleArc(
      { x: right - radius, y: bounds.y + radius },
      radius,
      radius,
      -Math.PI / 2,
      0,
      ROUNDED_CORNER_RESIZE_STEPS
    ),
    ...sampleArc(
      { x: right - radius, y: bottom - radius },
      radius,
      radius,
      0,
      Math.PI / 2,
      ROUNDED_CORNER_RESIZE_STEPS
    ),
    ...sampleArc(
      { x: bounds.x + radius, y: bottom - radius },
      radius,
      radius,
      Math.PI / 2,
      Math.PI,
      ROUNDED_CORNER_RESIZE_STEPS
    ),
    ...sampleArc(
      { x: bounds.x + radius, y: bounds.y + radius },
      radius,
      radius,
      Math.PI,
      Math.PI * 1.5,
      ROUNDED_CORNER_RESIZE_STEPS
    )
  ]);
};

const ellipseResizeOutline = (bounds: Rect): readonly Point[] =>
  closeOutline(
    sampleArc(
      rectCenter(bounds),
      bounds.width / 2,
      bounds.height / 2,
      0,
      Math.PI * 2,
      CURVED_RESIZE_OUTLINE_STEPS
    )
  );

const cylinderResizeOutline = (
  bounds: Rect,
  capHeight: number
): readonly Point[] => {
  const radiusX = bounds.width / 2;
  const radiusY = capHeight / 2;
  const centerX = bounds.x + radiusX;
  const topCenterY = bounds.y + radiusY;
  const bottomCenterY = bounds.y + bounds.height - radiusY;
  const halfSteps = Math.max(8, CURVED_RESIZE_OUTLINE_STEPS / 2);
  return closeOutline([
    ...sampleArc(
      { x: centerX, y: topCenterY },
      radiusX,
      radiusY,
      Math.PI,
      Math.PI * 2,
      halfSteps
    ),
    ...sampleArc(
      { x: centerX, y: bottomCenterY },
      radiusX,
      radiusY,
      0,
      Math.PI,
      halfSteps
    )
  ]);
};

const sampleArc = (
  center: Point,
  radiusX: number,
  radiusY: number,
  start: number,
  end: number,
  steps: number
): readonly Point[] =>
  Array.from({ length: steps + 1 }, (_, index) => {
    const angle = start + ((end - start) * index) / steps;
    return {
      x: center.x + Math.cos(angle) * radiusX,
      y: center.y + Math.sin(angle) * radiusY
    };
  });

const closeOutline = (points: readonly Point[]): readonly Point[] => {
  const first = points[0];
  const last = points.at(-1);
  return first === undefined || last === undefined ||
    (first.x === last.x && first.y === last.y)
    ? points
    : [...points, first];
};

export const translateGeometry = (
  geometry: ElementGeometry,
  delta: Point
): ElementGeometry => translateElementGeometry(geometry, delta);

export const scaleGeometry = (
  geometry: ElementGeometry,
  from: Rect,
  to: Rect
): ElementGeometry => {
  const scalePoint = (point: Point): Point =>
    scalePointBetweenRects(point, from, to);

  switch (geometry.kind) {
    case "stroke":
      return {
        ...geometry,
        points: geometry.points.map((point) => ({
          ...scalePoint(point),
          ...(point.pressure === undefined
            ? {}
            : { pressure: point.pressure })
        }))
      };
    case "shape": {
      const topLeft = scalePoint({
        x: geometry.bounds.x,
        y: geometry.bounds.y
      });
      const bottomRight = scalePoint({
        x: geometry.bounds.x + geometry.bounds.width,
        y: geometry.bounds.y + geometry.bounds.height
      });
      return {
        ...geometry,
        bounds: {
          x: Math.min(topLeft.x, bottomRight.x),
          y: Math.min(topLeft.y, bottomRight.y),
          width: Math.abs(bottomRight.x - topLeft.x),
          height: Math.abs(bottomRight.y - topLeft.y)
        }
      };
    }
    case "svg": {
      const topLeft = scalePoint({
        x: geometry.bounds.x,
        y: geometry.bounds.y
      });
      const bottomRight = scalePoint({
        x: geometry.bounds.x + geometry.bounds.width,
        y: geometry.bounds.y + geometry.bounds.height
      });
      return {
        ...geometry,
        bounds: {
          x: Math.min(topLeft.x, bottomRight.x),
          y: Math.min(topLeft.y, bottomRight.y),
          width: Math.abs(bottomRight.x - topLeft.x),
          height: Math.abs(bottomRight.y - topLeft.y)
        }
      };
    }
    case "polyline":
      return { ...geometry, points: geometry.points.map(scalePoint) };
    case "connector": {
      const scaleX = from.width === 0 ? 1 : to.width / from.width;
      const scaleY = from.height === 0 ? 1 : to.height / from.height;
      const curveScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
      return {
        ...geometry,
        start: {
          ...geometry.start,
          point: scalePoint(geometry.start.point)
        },
        end: { ...geometry.end, point: scalePoint(geometry.end.point) },
        waypoints: geometry.waypoints.map(scalePoint),
        ...(geometry.curve === undefined
          ? {}
          : {
              curve: {
                ...geometry.curve,
                controls: geometry.curve.controls.map((control) => ({
                  ...control,
                  amplitude: control.amplitude * curveScale
                }))
              }
            })
      };
    }
    case "dimension": {
      const scaleX = from.width === 0 ? 1 : to.width / from.width;
      const scaleY = from.height === 0 ? 1 : to.height / from.height;
      return {
        ...geometry,
        start: { ...geometry.start, point: scalePoint(geometry.start.point) },
        end: { ...geometry.end, point: scalePoint(geometry.end.point) },
        offset: geometry.offset * (Math.abs(scaleX) + Math.abs(scaleY)) / 2
      };
    }
    case "angle": {
      const scaleX = from.width === 0 ? 1 : to.width / from.width;
      const scaleY = from.height === 0 ? 1 : to.height / from.height;
      return {
        ...geometry,
        vertex: {
          ...geometry.vertex,
          point: scalePoint(geometry.vertex.point)
        },
        start: { ...geometry.start, point: scalePoint(geometry.start.point) },
        end: { ...geometry.end, point: scalePoint(geometry.end.point) },
        radius: geometry.radius * (Math.abs(scaleX) + Math.abs(scaleY)) / 2
      };
    }
  }
};

export const elementsInRect = (
  document: DrawingDocument,
  bounds: Rect
): readonly string[] =>
  document.elements
    .filter((element) => {
      const candidate = visualElementBounds(element);
      return candidate !== null && rectsIntersect(candidate, bounds);
    })
    .map((element) => element.id);

export const rectsIntersect = (left: Rect, right: Rect): boolean =>
  left.x <= right.x + right.width &&
  left.x + left.width >= right.x &&
  left.y <= right.y + right.height &&
  left.y + left.height >= right.y;

const pointInRect = (point: Point, bounds: Rect): boolean =>
  point.x >= bounds.x &&
  point.x <= bounds.x + bounds.width &&
  point.y >= bounds.y &&
  point.y <= bounds.y + bounds.height;

const hitSegments = (
  points: readonly Point[],
  point: Point,
  tolerance: number
): boolean => {
  if (points.length === 1) {
    const only = points[0];
    return only === undefined ? false : distance(only, point) <= tolerance;
  }
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (
      start !== undefined &&
      end !== undefined &&
      distanceToSegment(point, start, end) <= tolerance
    ) {
      return true;
    }
  }
  return false;
};

const distanceToSegment = (point: Point, start: Point, end: Point): number => {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared === 0) {
    return distance(point, start);
  }
  const projection = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) /
        lengthSquared
    )
  );
  return distance(point, {
    x: start.x + projection * deltaX,
    y: start.y + projection * deltaY
  });
};

const distance = (left: Point, right: Point): number =>
  Math.hypot(left.x - right.x, left.y - right.y);

const rotateAround = (
  point: Point,
  center: Point,
  degrees: number
): Point => {
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const deltaX = point.x - center.x;
  const deltaY = point.y - center.y;
  return {
    x: center.x + deltaX * cosine - deltaY * sine,
    y: center.y + deltaX * sine + deltaY * cosine
  };
};

const pointInPolygon = (point: Point, polygon: readonly Point[]): boolean => {
  let inside = false;
  for (
    let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1
  ) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    if (currentPoint === undefined || previousPoint === undefined) {
      continue;
    }
    const intersects =
      currentPoint.y > point.y !== previousPoint.y > point.y &&
      point.x <
        ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) /
          (previousPoint.y - currentPoint.y) +
          currentPoint.x;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
};

const normalizeRadians = (radians: number): number => {
  const turn = Math.PI * 2;
  return ((radians % turn) + turn) % turn;
};
