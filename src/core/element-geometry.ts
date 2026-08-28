import type {
  BoundsShapeElement,
  BraceShapeElement,
  ConnectorElement,
  DrawingElement,
  ElementGeometry,
  KnownDrawingElement,
  OrdinaryBoundsShapeElement,
  WaveShapeElement
} from "./drawing-element";
import { WAVE_DETAIL_FREQUENCIES } from "./drawing-element";
import {
  connectorCurveBreakpoints,
  connectorCurveSampleAt
} from "./connector-curve";
import {
  midpointAlongPolyline,
  rectCenter,
  rectFromPoints,
  unionRects,
  type Anchor,
  type Point,
  type Rect
} from "./geometry";

export type BoundsShapeSilhouette =
  | {
      readonly kind: "rectangle";
      readonly bounds: Rect;
      readonly radius: number;
    }
  | {
      readonly kind: "ellipse";
      readonly bounds: Rect;
      readonly innerRadius: number;
      readonly ringRadii: readonly number[];
    }
  | {
      readonly kind: "polygon";
      readonly points: readonly Point[];
      readonly cornerRadius: number;
      readonly corners: readonly RoundedPolygonCorner[];
      readonly outline: readonly Point[];
    }
  | {
      readonly kind: "cylinder";
      readonly bounds: Rect;
      readonly capHeight: number;
      readonly seams: readonly BoundsShapeArc[];
    }
  | {
      readonly kind: "axis";
      readonly origin: Point;
      readonly horizontalEnd: Point;
      readonly verticalEnd: Point;
      readonly ticks: readonly BoundsShapeTick[];
    }
  | {
      readonly kind: "cycle";
      readonly arcs: readonly [
        BoundsShapeArc,
        BoundsShapeArc
      ];
    }
  | {
      readonly kind: "wave";
      readonly segments: readonly ConnectorCurveSegment[];
      readonly points: readonly Point[];
    }
  | {
      readonly kind: "arc";
      readonly arcs: readonly BoundsShapeArc[];
    }
  | {
      readonly kind: "brace";
      readonly variant: BraceShapeElement["geometry"]["variant"];
      readonly segments: readonly ConnectorCurveSegment[];
      readonly points: readonly Point[];
    };

export interface BoundsShapeTick {
  readonly start: Point;
  readonly end: Point;
}

export interface RoundedPolygonCorner {
  readonly vertex: Point;
  readonly entry: Point;
  readonly exit: Point;
}

export interface BoundsShapeArc {
  readonly start: Point;
  readonly end: Point;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly largeArc: 0 | 1;
  readonly sweep: 0 | 1;
  readonly points: readonly Point[];
}

export type ConnectorPathGeometry =
  | {
      readonly kind: "polyline";
      readonly points: readonly Point[];
      readonly boundsPoints: readonly Point[];
      readonly midpoint: Point;
    }
  | {
      readonly kind: "curve";
      readonly segments: readonly ConnectorCurveSegment[];
      readonly midpoint: Point;
      readonly points: readonly Point[];
      readonly boundsPoints: readonly Point[];
    };

export interface ConnectorCurveSegment {
  readonly start: Point;
  readonly control1: Point;
  readonly control2: Point;
  readonly end: Point;
}

/** Translates every spatial degree of freedom without changing bindings. */
export function translateElementGeometry(
  geometry: ElementGeometry,
  delta: Point
): ElementGeometry {
  const translatePoint = (point: Point): Point => ({
    x: point.x + delta.x,
    y: point.y + delta.y
  });

  switch (geometry.kind) {
    case "stroke":
      return {
        ...geometry,
        points: geometry.points.map((point) => ({
          ...translatePoint(point),
          ...(point.pressure === undefined
            ? {}
            : { pressure: point.pressure })
        }))
      };
    case "shape":
      return {
        ...geometry,
        bounds: {
          ...geometry.bounds,
          x: geometry.bounds.x + delta.x,
          y: geometry.bounds.y + delta.y
        }
      };
    case "svg":
      return {
        ...geometry,
        bounds: {
          ...geometry.bounds,
          x: geometry.bounds.x + delta.x,
          y: geometry.bounds.y + delta.y
        }
      };
    case "polyline":
      return {
        ...geometry,
        points: geometry.points.map(translatePoint)
      };
    case "connector":
      return {
        ...geometry,
        start: {
          ...geometry.start,
          point: translatePoint(geometry.start.point)
        },
        end: {
          ...geometry.end,
          point: translatePoint(geometry.end.point)
        },
        waypoints: geometry.waypoints.map(translatePoint)
      };
    case "dimension":
      return {
        ...geometry,
        start: {
          ...geometry.start,
          point: translatePoint(geometry.start.point)
        },
        end: {
          ...geometry.end,
          point: translatePoint(geometry.end.point)
        }
      };
    case "angle":
      return {
        ...geometry,
        vertex: {
          ...geometry.vertex,
          point: translatePoint(geometry.vertex.point)
        },
        start: {
          ...geometry.start,
          point: translatePoint(geometry.start.point)
        },
        end: {
          ...geometry.end,
          point: translatePoint(geometry.end.point)
        }
      };
  }
}

export function translateDrawingElement<Element extends KnownDrawingElement>(
  element: Element,
  delta: Point
): Element {
  return {
    ...element,
    geometry: translateElementGeometry(element.geometry, delta)
  } as Element;
}

const CONNECTOR_CURVE_EPSILON = 1e-6;
const CONNECTOR_CURVE_FLATNESS = 0.25;
const CONNECTOR_CURVE_MAX_FLATTEN_DEPTH = 12;
const CYCLE_ARC_SEGMENTS = 24;
const MAX_AXIS_RENDERED_TICKS = 512;

/**
 * Canonical visual geometry for every bounds-derived shape. Rendering,
 * hit-testing and binding anchors consume this owner instead of maintaining
 * parallel formulas for the same silhouette.
 */
export function getBoundsShapeSilhouette(
  element: BoundsShapeElement
): BoundsShapeSilhouette {
  const shape = element.shape;
  const bounds = element.geometry.bounds;
  const left = bounds.x;
  const top = bounds.y;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const center = rectCenter(bounds);

  switch (shape) {
    case "rectangle":
      return {
        kind: "rectangle",
        bounds,
        radius:
          element.geometry.cornerRadius *
          Math.min(bounds.width, bounds.height)
      };
    case "rounded-rectangle":
      return {
        kind: "rectangle",
        bounds,
        radius:
          element.geometry.cornerRadius *
          Math.min(bounds.width, bounds.height)
      };
    case "ellipse":
      return {
        kind: "ellipse",
        bounds,
        innerRadius:
          element.geometry.rings === 0 ? 0 : element.geometry.innerRadius,
        ringRadii: concentricRadii(
          element.geometry.rings,
          element.geometry.innerRadius
        )
      };
    case "diamond":
    case "triangle":
    case "hexagon":
    case "parallelogram": {
      const points = boundsShapePolygonPoints(element);
      const cornerRadius = element.geometry.cornerRadius;
      const corners = roundedPolygonCorners(points, cornerRadius);
      return {
        kind: "polygon",
        points,
        cornerRadius,
        corners,
        outline: roundedPolygonOutline(corners)
      };
    }
    case "cylinder":
      return {
        kind: "cylinder",
        bounds,
        capHeight: bounds.height * element.geometry.capRatio,
        seams: cylinderSeams(element)
      };
    case "cycle": {
      const radiusX = bounds.width / 2;
      const radiusY = bounds.height / 2;
      const gapAngle = degreesToRadians(element.geometry.gapAngle);
      const clockwise = element.geometry.direction === "clockwise";
      return {
        kind: "cycle",
        arcs: [
          clockwise
            ? ellipseArc(
                center,
                radiusX,
                radiusY,
                Math.PI + gapAngle,
                Math.PI * 2 - gapAngle
              )
            : ellipseArc(
                center,
                radiusX,
                radiusY,
                Math.PI * 2 - gapAngle,
                Math.PI + gapAngle
              ),
          clockwise
            ? ellipseArc(
                center,
                radiusX,
                radiusY,
                gapAngle,
                Math.PI - gapAngle
              )
            : ellipseArc(
                center,
                radiusX,
                radiusY,
                Math.PI - gapAngle,
                gapAngle
              )
        ]
      };
    }
    case "axis":
      return {
        kind: "axis",
        origin: { x: left, y: bottom },
        horizontalEnd: { x: right, y: bottom },
        verticalEnd: { x: left, y: top },
        ticks: axisTicks(element)
      };
    case "wave": {
      const segments = waveSegments(element);
      return {
        kind: "wave",
        segments,
        points: flattenCubicSegments(segments)
      };
    }
    case "arc": {
      const ratios = [
        1,
        ...concentricRadii(
          element.geometry.rings,
          element.geometry.innerRadius
        )
      ];
      return {
        kind: "arc",
        arcs: ratios.map((ratio) =>
          ellipseArcSpan(
            center,
            bounds.width * ratio / 2,
            bounds.height * ratio / 2,
            degreesToRadians(element.geometry.startAngle),
            degreesToRadians(element.geometry.sweepAngle)
          )
        )
      };
    }
    case "brace": {
      const segments =
        element.geometry.variant === "curly"
          ? curlyBraceSegments(element)
          : squareBraceSegments(element);
      return {
        kind: "brace",
        variant: element.geometry.variant,
        segments,
        points: flattenCubicSegments(segments)
      };
    }
  }
}

type PolygonBoundsShapeKind =
  | "diamond"
  | "triangle"
  | "hexagon"
  | "parallelogram";

type PolygonBoundsShapeElement = Extract<
  OrdinaryBoundsShapeElement,
  { readonly shape: PolygonBoundsShapeKind }
>;

const boundsShapePolygonPoints = (
  element: PolygonBoundsShapeElement
): readonly Point[] => {
  const { shape } = element;
  const { bounds } = element.geometry;
  const left = bounds.x;
  const top = bounds.y;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const center = rectCenter(bounds);
  switch (shape) {
    case "diamond":
      return [
        { x: center.x, y: top },
        { x: right, y: top + bounds.height * element.geometry.waist },
        { x: center.x, y: bottom },
        { x: left, y: top + bounds.height * element.geometry.waist }
      ];
    case "triangle":
      return element.geometry.vertices.map((vertex) => ({
        x: left + bounds.width * vertex.x,
        y: top + bounds.height * vertex.y
      }));
    case "hexagon": {
      const regular = normalizedRegularPolygon(element.geometry.sides);
      const insetScale = (0.5 - element.geometry.inset) / 0.25;
      return regular.map((vertex) => {
        const verticalWeight = Math.abs(vertex.y - 0.5) * 2;
        const horizontalScale =
          1 + verticalWeight * (insetScale - 1);
        const x = stableNormalized(
          clamp01(0.5 + (vertex.x - 0.5) * horizontalScale)
        );
        return {
          x: left + bounds.width * x,
          y: top + bounds.height * vertex.y
        };
      });
    }
    case "parallelogram": {
      const skew = bounds.width * element.geometry.skew;
      const positive = Math.max(0, skew);
      const negative = Math.min(0, skew);
      const verticalSkew = bounds.height * element.geometry.verticalSkew;
      const down = Math.max(0, verticalSkew);
      const up = Math.min(0, verticalSkew);
      return [
        { x: left + positive, y: top + down },
        { x: right + negative, y: top - up },
        { x: right - positive, y: bottom - down },
        { x: left - negative, y: bottom + up }
      ];
    }
  }
};

const normalizedRegularPolygon = (sides: number): readonly Point[] => {
  // Odd polygons conventionally point upward; even polygons have a horizontal
  // top edge. The six-sided default therefore keeps its existing silhouette,
  // while every other side count receives the orientation a human expects.
  const offset =
    sides % 2 === 0 ? -Math.PI / 2 + Math.PI / sides : -Math.PI / 2;
  const raw = Array.from({ length: sides }, (_, index) => {
    const angle = offset + (Math.PI * 2 * index) / sides;
    return { x: Math.cos(angle), y: Math.sin(angle) };
  });
  const minimumX = Math.min(...raw.map((point) => point.x));
  const maximumX = Math.max(...raw.map((point) => point.x));
  const minimumY = Math.min(...raw.map((point) => point.y));
  const maximumY = Math.max(...raw.map((point) => point.y));
  const normalized = raw.map((point) => ({
    x: stableNormalized(
      (point.x - minimumX) / (maximumX - minimumX)
    ),
    y: stableNormalized(
      (point.y - minimumY) / (maximumY - minimumY)
    )
  }));
  const start = normalized.reduce(
    (best, point, index) => {
      const current = normalized[best];
      return current === undefined ||
        point.y < current.y - 1e-9 ||
        (Math.abs(point.y - current.y) <= 1e-9 && point.x < current.x)
        ? index
        : best;
    },
    0
  );
  return [...normalized.slice(start), ...normalized.slice(0, start)];
};

const stableNormalized = (value: number): number => {
  for (const landmark of [0, 0.5, 1]) {
    if (Math.abs(value - landmark) <= 1e-12) {
      return landmark;
    }
  }
  return Number(value.toFixed(12));
};

const roundedPolygonCorners = (
  points: readonly Point[],
  cornerRadius: number
): readonly RoundedPolygonCorner[] =>
  points.map((vertex, index) => {
    const previous = points[(index - 1 + points.length) % points.length];
    const next = points[(index + 1) % points.length];
    if (previous === undefined || next === undefined || cornerRadius <= 0) {
      return { vertex, entry: vertex, exit: vertex };
    }
    const previousLength = Math.hypot(
      previous.x - vertex.x,
      previous.y - vertex.y
    );
    const nextLength = Math.hypot(next.x - vertex.x, next.y - vertex.y);
    const distance = Math.min(previousLength, nextLength) * cornerRadius;
    return {
      vertex,
      entry: pointToward(vertex, previous, distance, previousLength),
      exit: pointToward(vertex, next, distance, nextLength)
    };
  });

const roundedPolygonOutline = (
  corners: readonly RoundedPolygonCorner[]
): readonly Point[] => {
  if (corners.length === 0) {
    return [];
  }
  const outline: Point[] = [];
  for (const corner of corners) {
    outline.push(corner.entry);
    for (let step = 1; step <= 6; step += 1) {
      const t = step / 6;
      const inverse = 1 - t;
      outline.push({
        x:
          inverse * inverse * corner.entry.x +
          2 * inverse * t * corner.vertex.x +
          t * t * corner.exit.x,
        y:
          inverse * inverse * corner.entry.y +
          2 * inverse * t * corner.vertex.y +
          t * t * corner.exit.y
      });
    }
  }
  return outline;
};

const pointToward = (
  from: Point,
  to: Point,
  distance: number,
  length: number
): Point =>
  length <= 1e-9
    ? from
    : {
        x: from.x + ((to.x - from.x) * distance) / length,
        y: from.y + ((to.y - from.y) * distance) / length
      };

const concentricRadii = (
  rings: number,
  innerRadius: number
): readonly number[] =>
  Array.from(
    { length: rings },
    (_, index) => 1 - ((1 - innerRadius) * (index + 1)) / rings
  );

const cylinderSeams = (
  element: Extract<BoundsShapeElement, { readonly shape: "cylinder" }>
): readonly BoundsShapeArc[] => {
  const bounds = element.geometry.bounds;
  const capHeight = bounds.height * element.geometry.capRatio;
  const usableHeight = Math.max(0, bounds.height - capHeight);
  return Array.from({ length: element.geometry.levels }, (_, index) => {
    const centerY =
      bounds.y +
      capHeight / 2 +
      (usableHeight * (index + 1)) / (element.geometry.levels + 1);
    return ellipseArcSpan(
      { x: bounds.x + bounds.width / 2, y: centerY },
      bounds.width / 2,
      capHeight / 2,
      0,
      Math.PI
    );
  });
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

const axisTicks = (
  element: Extract<BoundsShapeElement, { readonly shape: "axis" }>
): readonly BoundsShapeTick[] => {
  const bounds = element.geometry.bounds;
  const step = element.geometry.tickStep;
  const tickSize = Math.min(
    8,
    Math.max(4, Math.min(bounds.width, bounds.height) / 18)
  );
  const horizontalCount = Math.max(
    0,
    Math.ceil(bounds.width / step) - 1
  );
  const verticalCount = Math.max(
    0,
    Math.ceil(bounds.height / step) - 1
  );
  const stride = Math.max(
    1,
    Math.ceil(
      (horizontalCount + verticalCount) / MAX_AXIS_RENDERED_TICKS
    )
  );
  const ticks: BoundsShapeTick[] = [];
  for (
    let division = stride;
    Number.isFinite(division) && division <= horizontalCount;
    division += stride
  ) {
    const distance = division * step;
    const x = bounds.x + distance;
    ticks.push({
      start: { x, y: bounds.y + bounds.height - tickSize / 2 },
      end: { x, y: bounds.y + bounds.height + tickSize / 2 }
    });
  }
  for (
    let division = stride;
    Number.isFinite(division) && division <= verticalCount;
    division += stride
  ) {
    const distance = division * step;
    const y = bounds.y + bounds.height - distance;
    ticks.push({
      start: { x: bounds.x - tickSize / 2, y },
      end: { x: bounds.x + tickSize / 2, y }
    });
  }
  return ticks;
};

const waveSegments = (
  element: WaveShapeElement
): readonly ConnectorCurveSegment[] => {
  const cycles = element.geometry.cycles;
  const sample = createWaveSampler(element);
  const finestFrequency = element.geometry.details.reduce(
    (frequency, detail, index) =>
      detail.amplitude > 0
        ? (WAVE_DETAIL_FREQUENCIES[index] ?? frequency)
        : frequency,
    1
  );
  const count = cycles * finestFrequency * 4;
  return Array.from({ length: count }, (_, index) => {
    const from = index / count;
    const to = (index + 1) / count;
    const span = to - from;
    const start = sample(from);
    const end = sample(to);
    return {
      start: start.point,
      control1: {
        x: start.point.x + (start.derivative.x * span) / 3,
        y: start.point.y + (start.derivative.y * span) / 3
      },
      control2: {
        x: end.point.x - (end.derivative.x * span) / 3,
        y: end.point.y - (end.derivative.y * span) / 3
      },
      end: end.point
    };
  });
};

/** The same composite waveform used by rendering and direct handles. */
export const getWavePointAt = (
  element: WaveShapeElement,
  parameter: number
): Point => createWaveSampler(element)(parameter).point;

const createWaveSampler = (
  element: WaveShapeElement
): ((parameter: number) => { readonly point: Point; readonly derivative: Point }) => {
  const bounds = element.geometry.bounds;
  const cycles = element.geometry.cycles;
  const phase = degreesToRadians(element.geometry.phase);
  const amplitude = bounds.height / 2;
  const centerY = bounds.y + amplitude;
  const components = [
    { frequency: 1, amplitude: 1, shift: 0 },
    ...element.geometry.details.flatMap((detail, index) => {
      const frequency = WAVE_DETAIL_FREQUENCIES[index];
      return detail.amplitude <= 0 || frequency === undefined
        ? []
        : [
            {
              frequency,
              amplitude: detail.amplitude,
              shift: degreesToRadians(detail.shift)
            }
          ];
    })
  ];
  const normalization = components.reduce(
    (sum, component) => sum + component.amplitude,
    0
  );
  return (parameter: number): { point: Point; derivative: Point } => {
    const wrappedParameter = parameter === 1 ? 0 : parameter;
    const baseAngle = Math.PI * 2 * cycles * wrappedParameter + phase;
    const value = components.reduce(
      (sum, component) =>
        sum +
        component.amplitude *
          Math.sin(
            baseAngle * component.frequency - component.shift
          ),
      0
    ) / normalization;
    const slope = components.reduce(
      (sum, component) =>
        sum +
        component.amplitude *
          Math.PI * 2 * cycles *
          component.frequency *
          Math.cos(
            baseAngle * component.frequency - component.shift
          ),
      0
    ) / normalization;
    return {
      point: {
        x: bounds.x + bounds.width * parameter,
        y: centerY - amplitude * value
      },
      derivative: {
        x: bounds.width,
        y: -amplitude * slope
      }
    };
  };
};

const curlyBraceSegments = (
  element: BraceShapeElement
): readonly ConnectorCurveSegment[] => {
  const center = element.geometry.center;
  const depth = element.geometry.depth;
  const left = (ratio: number): number => center * ratio;
  const right = (ratio: number): number =>
    center + (1 - center) * ratio;
  const point = (span: number, cross: number): Point =>
    bracePoint(element, span, cross);
  const start = point(0, 0);
  const leftHook = point(left(0.24), depth * 0.846);
  const leftBowl = point(left(0.56), depth);
  const leftCuspRoot = point(left(0.88), depth * 0.846);
  const cusp = point(center, 0);
  const rightCuspRoot = point(right(0.12), depth * 0.846);
  const rightBowl = point(right(0.44), depth);
  const rightHook = point(right(0.76), depth * 0.846);
  const end = point(1, 0);
  return [
    {
      start,
      control1: point(left(0.08), 0),
      control2: point(left(0.06), depth * 0.846),
      end: leftHook
    },
    {
      start: leftHook,
      control1: point(left(0.36), depth * 0.846),
      control2: point(left(0.36), depth),
      end: leftBowl
    },
    {
      start: leftBowl,
      control1: point(left(0.74), depth),
      control2: point(left(0.8), depth * 0.846),
      end: leftCuspRoot
    },
    {
      start: leftCuspRoot,
      control1: point(left(0.94), depth * 0.846),
      control2: point(left(0.94), depth * 0.23),
      end: cusp
    },
    {
      start: cusp,
      control1: point(right(0.06), depth * 0.23),
      control2: point(right(0.06), depth * 0.846),
      end: rightCuspRoot
    },
    {
      start: rightCuspRoot,
      control1: point(right(0.2), depth * 0.846),
      control2: point(right(0.26), depth),
      end: rightBowl
    },
    {
      start: rightBowl,
      control1: point(right(0.64), depth),
      control2: point(right(0.64), depth * 0.846),
      end: rightHook
    },
    {
      start: rightHook,
      control1: point(right(0.94), depth * 0.846),
      control2: point(right(0.92), 0),
      end
    }
  ];
};

const squareBraceSegments = (
  element: BraceShapeElement
): readonly ConnectorCurveSegment[] => {
  const depth = element.geometry.depth;
  const points = [
    bracePoint(element, 0, 0),
    bracePoint(element, 0, depth),
    bracePoint(element, 1, depth),
    bracePoint(element, 1, 0)
  ];
  return points.slice(0, -1).map((start, index) =>
    lineAsCubic(start, points[index + 1] ?? start)
  );
};

const bracePoint = (
  element: BraceShapeElement,
  span: number,
  cross: number
): Point => {
  const bounds = element.geometry.bounds;
  return element.geometry.orientation === "vertical"
    ? {
        x: bounds.x + bounds.width * (1 - cross),
        y: bounds.y + bounds.height * span
      }
    : {
        x: bounds.x + bounds.width * span,
        y: bounds.y + bounds.height * cross
      };
};

const lineAsCubic = (
  start: Point,
  end: Point
): ConnectorCurveSegment => ({
  start,
  control1: {
    x: start.x + (end.x - start.x) / 3,
    y: start.y + (end.y - start.y) / 3
  },
  control2: {
    x: start.x + ((end.x - start.x) * 2) / 3,
    y: start.y + ((end.y - start.y) * 2) / 3
  },
  end
});

const flattenCubicSegments = (
  segments: readonly ConnectorCurveSegment[]
): readonly Point[] => {
  const points: Point[] = [];
  for (const segment of segments) {
    if (points.length === 0) {
      points.push(segment.start);
    }
    flattenConnectorCurveSegment(segment, points, 0);
  }
  return points;
};

const ellipseArc = (
  center: Point,
  radiusX: number,
  radiusY: number,
  startAngle: number,
  endAngle: number
): BoundsShapeArc =>
  ellipseArcSpan(center, radiusX, radiusY, startAngle, endAngle - startAngle);

const ellipseArcSpan = (
  center: Point,
  radiusX: number,
  radiusY: number,
  startAngle: number,
  sweepAngle: number
): BoundsShapeArc => {
  const pointAt = (angle: number): Point => ({
    x: center.x + Math.cos(angle) * radiusX,
    y: center.y + Math.sin(angle) * radiusY
  });
  return {
    start: pointAt(startAngle),
    end: pointAt(startAngle + sweepAngle),
    radiusX,
    radiusY,
    largeArc: Math.abs(sweepAngle) > Math.PI ? 1 : 0,
    sweep: sweepAngle >= 0 ? 1 : 0,
    points: Array.from(
      {
        length:
          Math.max(
            CYCLE_ARC_SEGMENTS,
            Math.ceil(Math.abs(sweepAngle) / (Math.PI / 24))
          ) + 1
      },
      (_, index) =>
        pointAt(
          startAngle +
            (sweepAngle * index) /
              Math.max(
                CYCLE_ARC_SEGMENTS,
                Math.ceil(Math.abs(sweepAngle) / (Math.PI / 24))
              )
        )
    )
  };
};

const degreesToRadians = (degrees: number): number =>
  (degrees * Math.PI) / 180;

/** Canonical path shared by rendering, handles, hit-testing and bounds. */
export function getConnectorPath(
  element: ConnectorElement
): ConnectorPathGeometry {
  const start = element.geometry.start.point;
  const end = element.geometry.end.point;
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const chordLength = Math.hypot(deltaX, deltaY);
  if (
    element.routing !== "straight" ||
    element.geometry.waypoints.length > 0 ||
    element.geometry.curve === undefined ||
    element.geometry.curve.controls.length === 0 ||
    chordLength <= CONNECTOR_CURVE_EPSILON
  ) {
    const points = connectorPolylinePoints(element);
    return {
      kind: "polyline",
      points,
      boundsPoints: points,
      midpoint: midpointAlongPolyline(points)
    };
  }

  const breakpoints = connectorCurveBreakpoints(element.geometry.curve);
  const segments: ConnectorCurveSegment[] = [];
  for (let index = 0; index < breakpoints.length - 1; index += 1) {
    const from = breakpoints[index];
    const to = breakpoints[index + 1];
    if (from === undefined || to === undefined) {
      continue;
    }
    const span = to - from;
    const fromSample = connectorCurveSampleAt(element.geometry, from);
    const toSample = connectorCurveSampleAt(element.geometry, to);
    segments.push({
      start: fromSample.point,
      control1: {
        x: fromSample.point.x + (fromSample.derivative.x * span) / 3,
        y: fromSample.point.y + (fromSample.derivative.y * span) / 3
      },
      control2: {
        x: toSample.point.x - (toSample.derivative.x * span) / 3,
        y: toSample.point.y - (toSample.derivative.y * span) / 3
      },
      end: toSample.point
    });
  }
  const points: Point[] = [];
  for (const segment of segments) {
    if (points.length === 0) {
      points.push(segment.start);
    }
    flattenConnectorCurveSegment(segment, points, 0);
  }

  return {
    kind: "curve",
    segments,
    midpoint: connectorCurveSampleAt(element.geometry, 0.5).point,
    points,
    boundsPoints: segments.flatMap(connectorCurveSegmentBoundsPoints)
  };
}

export function connectorRoutePoints(
  element: ConnectorElement
): readonly Point[] {
  return getConnectorPath(element).points;
}

export function connectorPathMidpoint(
  element: ConnectorElement
): Point {
  return getConnectorPath(element).midpoint;
}

export function connectorPathBoundsPoints(
  element: ConnectorElement
): readonly Point[] {
  return getConnectorPath(element).boundsPoints;
}

function connectorPolylinePoints(
  element: ConnectorElement
): readonly Point[] {
  const start = element.geometry.start.point;
  const end = element.geometry.end.point;
  if (
    element.routing === "straight" ||
    element.geometry.waypoints.length > 0
  ) {
    return [start, ...element.geometry.waypoints, end];
  }
  const middleX = (start.x + end.x) / 2;
  return [
    start,
    { x: middleX, y: start.y },
    { x: middleX, y: end.y },
    end
  ];
}

const flattenConnectorCurveSegment = (
  segment: ConnectorCurveSegment,
  points: Point[],
  depth: number
): void => {
  if (
    depth >= CONNECTOR_CURVE_MAX_FLATTEN_DEPTH ||
    cubicSegmentFlatness(segment) <= CONNECTOR_CURVE_FLATNESS
  ) {
    points.push(segment.end);
    return;
  }
  const startToControl = midpoint(segment.start, segment.control1);
  const controlToControl = midpoint(segment.control1, segment.control2);
  const controlToEnd = midpoint(segment.control2, segment.end);
  const leftControl = midpoint(startToControl, controlToControl);
  const rightControl = midpoint(controlToControl, controlToEnd);
  const center = midpoint(leftControl, rightControl);
  flattenConnectorCurveSegment(
    {
      start: segment.start,
      control1: startToControl,
      control2: leftControl,
      end: center
    },
    points,
    depth + 1
  );
  flattenConnectorCurveSegment(
    {
      start: center,
      control1: rightControl,
      control2: controlToEnd,
      end: segment.end
    },
    points,
    depth + 1
  );
};

const cubicSegmentFlatness = (segment: ConnectorCurveSegment): number =>
  Math.max(
    distanceToLine(segment.control1, segment.start, segment.end),
    distanceToLine(segment.control2, segment.start, segment.end)
  );

const distanceToLine = (point: Point, start: Point, end: Point): number => {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const length = Math.hypot(deltaX, deltaY);
  if (length <= CONNECTOR_CURVE_EPSILON) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  return Math.abs(
    ((point.x - start.x) * deltaY - (point.y - start.y) * deltaX) /
      length
  );
};

const connectorCurveSegmentBoundsPoints = (
  segment: ConnectorCurveSegment
): readonly Point[] => {
  const parameters = new Set<number>([0, 1]);
  for (const component of ["x", "y"] as const) {
    for (const parameter of cubicExtremaParameters(
      segment.start[component],
      segment.control1[component],
      segment.control2[component],
      segment.end[component]
    )) {
      parameters.add(parameter);
    }
  }
  return [...parameters].map((parameter) =>
    cubicPointAt(segment, parameter)
  );
};

const cubicExtremaParameters = (
  start: number,
  control1: number,
  control2: number,
  end: number
): readonly number[] => {
  const quadratic = -start + 3 * control1 - 3 * control2 + end;
  const linear = 2 * (start - 2 * control1 + control2);
  const constant = control1 - start;
  if (Math.abs(quadratic) <= CONNECTOR_CURVE_EPSILON) {
    if (Math.abs(linear) <= CONNECTOR_CURVE_EPSILON) {
      return [];
    }
    const root = -constant / linear;
    return root > 0 && root < 1 ? [root] : [];
  }
  const discriminant = linear * linear - 4 * quadratic * constant;
  if (discriminant < 0) {
    return [];
  }
  const root = Math.sqrt(discriminant);
  return [
    (-linear + root) / (2 * quadratic),
    (-linear - root) / (2 * quadratic)
  ].filter((parameter) => parameter > 0 && parameter < 1);
};

const cubicPointAt = (
  segment: ConnectorCurveSegment,
  parameter: number
): Point => {
  const inverse = 1 - parameter;
  const startWeight = inverse * inverse * inverse;
  const control1Weight = 3 * inverse * inverse * parameter;
  const control2Weight = 3 * inverse * parameter * parameter;
  const endWeight = parameter * parameter * parameter;
  return {
    x:
      segment.start.x * startWeight +
      segment.control1.x * control1Weight +
      segment.control2.x * control2Weight +
      segment.end.x * endWeight,
    y:
      segment.start.y * startWeight +
      segment.control1.y * control1Weight +
      segment.control2.y * control2Weight +
      segment.end.y * endWeight
  };
};

const midpoint = (start: Point, end: Point): Point => ({
  x: (start.x + end.x) / 2,
  y: (start.y + end.y) / 2
});

export function getElementBounds(element: DrawingElement): Rect | null {
  switch (element.type) {
    case "stroke":
      return rectFromPoints(element.geometry.points);
    case "shape":
      return element.geometry.kind === "shape"
        ? element.geometry.bounds
        : rectFromPoints(element.geometry.points);
    case "connector":
      return rectFromPoints(connectorPathBoundsPoints(element));
    case "dimension":
      return rectFromPoints([
        element.geometry.start.point,
        element.geometry.end.point
      ]);
    case "angle":
      return unionRects([
        rectFromPoints([
          element.geometry.vertex.point,
          element.geometry.start.point,
          element.geometry.end.point
        ]),
        {
          x: element.geometry.vertex.point.x - element.geometry.radius,
          y: element.geometry.vertex.point.y - element.geometry.radius,
          width: element.geometry.radius * 2,
          height: element.geometry.radius * 2
        }
      ]);
    case "svg":
      return element.geometry.bounds;
    case "opaque":
      return null;
  }
}

export function getElementAnchorPoint(
  element: KnownDrawingElement,
  anchor: Anchor
): Point | null {
  const bounds = getElementBounds(element);
  if (bounds === null) {
    return null;
  }
  const point =
    element.type === "shape" &&
    element.shape !== "polyline"
      ? getBoundsShapeAnchorPoint(element, bounds, anchor)
      : getRectAnchorPoint(bounds, anchor);

  const rotation =
    element.type === "svg"
      ? element.geometry.rotation
      : element.type === "shape" && element.shape !== "polyline"
        ? element.geometry.rotation
        : 0;
  if (rotation === 0) {
    return point;
  }

  const center = rectCenter(bounds);
  const radians = (rotation * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const deltaX = point.x - center.x;
  const deltaY = point.y - center.y;
  return {
    x: center.x + deltaX * cosine - deltaY * sine,
    y: center.y + deltaX * sine + deltaY * cosine
  };
}

function getBoundsShapeAnchorPoint(
  element: BoundsShapeElement,
  bounds: Rect,
  anchor: Anchor
): Point {
  const { shape } = element;
  const center = rectCenter(bounds);
  if (anchor === "center") {
    return center;
  }
  if (
    shape !== "diamond" &&
    shape !== "triangle" &&
    shape !== "hexagon" &&
    shape !== "parallelogram"
  ) {
    return getRectAnchorPoint(bounds, anchor);
  }
  const silhouette = getBoundsShapeSilhouette(element);
  const points =
    silhouette.kind === "polygon" ? silhouette.points : [];
  const direction =
    anchor === "top"
      ? { x: 0, y: -1 }
      : anchor === "right"
        ? { x: 1, y: 0 }
        : anchor === "bottom"
          ? { x: 0, y: 1 }
          : { x: -1, y: 0 };
  return (
    firstRayPolygonIntersection(center, direction, points) ??
    getRectAnchorPoint(bounds, anchor)
  );
}

export function getRectAnchorPoint(rect: Rect, anchor: Anchor): Point {
  switch (anchor) {
    case "center":
      return rectCenter(rect);
    case "top":
      return { x: rect.x + rect.width / 2, y: rect.y };
    case "right":
      return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
    case "bottom":
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    case "left":
      return { x: rect.x, y: rect.y + rect.height / 2 };
  }
}

const firstRayPolygonIntersection = (
  origin: Point,
  direction: Point,
  polygon: readonly Point[]
): Point | null => {
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    if (start === undefined || end === undefined) {
      continue;
    }
    const edge = { x: end.x - start.x, y: end.y - start.y };
    const denominator = cross(direction, edge);
    if (Math.abs(denominator) < Number.EPSILON) {
      continue;
    }
    const delta = { x: start.x - origin.x, y: start.y - origin.y };
    const distance = cross(delta, edge) / denominator;
    const segment = cross(delta, direction) / denominator;
    if (
      distance >= 0 &&
      segment >= -Number.EPSILON &&
      segment <= 1 + Number.EPSILON
    ) {
      nearest = Math.min(nearest, distance);
    }
  }
  return Number.isFinite(nearest)
    ? {
        x: origin.x + direction.x * nearest,
        y: origin.y + direction.y * nearest
      }
    : null;
};

const cross = (left: Point, right: Point): number =>
  left.x * right.y - left.y * right.x;
