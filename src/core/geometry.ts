export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type CardinalSide = "top" | "right" | "bottom" | "left";
export type Anchor = "center" | CardinalSide;

export class DrawingValidationError extends Error {
  readonly code = "invalid_drawing" as const;

  constructor(
    message: string,
    readonly path: string
  ) {
    super(`${path}: ${message}`);
    this.name = "DrawingValidationError";
  }
}

export function assertFiniteNumber(value: number, path: string): void {
  if (!Number.isFinite(value)) {
    throw new DrawingValidationError("expected a finite number", path);
  }
}

export function normalizePoint(point: Point, path = "point"): Point {
  assertFiniteNumber(point.x, `${path}.x`);
  assertFiniteNumber(point.y, `${path}.y`);
  return { x: normalizeZero(point.x), y: normalizeZero(point.y) };
}

export function normalizeRect(
  rect: Rect,
  path = "rect",
  options: { readonly allowEmpty?: boolean } = {}
): Rect {
  const point = normalizePoint(rect, path);
  assertFiniteNumber(rect.width, `${path}.width`);
  assertFiniteNumber(rect.height, `${path}.height`);

  const minimum = options.allowEmpty === true ? 0 : Number.EPSILON;
  if (rect.width < minimum || rect.height < minimum) {
    throw new DrawingValidationError(
      options.allowEmpty === true
        ? "width and height must be non-negative"
        : "width and height must be positive",
      path
    );
  }

  return {
    ...point,
    width: normalizeZero(rect.width),
    height: normalizeZero(rect.height)
  };
}

export function normalizeRotation(rotation: number, path = "rotation"): number {
  assertFiniteNumber(rotation, path);
  const normalized = ((rotation % 360) + 360) % 360;
  return normalizeZero(normalized);
}

export function rectFromPoints(points: readonly Point[]): Rect | null {
  if (points.length === 0) {
    return null;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function unionRects(rects: readonly (Rect | null)[]): Rect | null {
  let result: Rect | null = null;

  for (const rect of rects) {
    if (rect === null) {
      continue;
    }
    if (result === null) {
      result = { ...rect };
      continue;
    }

    const x = Math.min(result.x, rect.x);
    const y = Math.min(result.y, rect.y);
    const right = Math.max(result.x + result.width, rect.x + rect.width);
    const bottom = Math.max(result.y + result.height, rect.y + rect.height);
    result = { x, y, width: right - x, height: bottom - y };
  }

  return result;
}

export function rectCenter(rect: Rect): Point {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2
  };
}

export function midpointAlongPolyline(
  points: readonly Point[]
): Point {
  if (points.length === 0) {
    return { x: 0, y: 0 };
  }
  if (points.length === 1) {
    return points[0] ?? { x: 0, y: 0 };
  }

  const segments: {
    readonly start: Point;
    readonly end: Point;
    readonly length: number;
  }[] = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (start === undefined || end === undefined) {
      continue;
    }
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    segments.push({ start, end, length });
    total += length;
  }

  let remaining = total / 2;
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const ratio = segment.length === 0 ? 0 : remaining / segment.length;
      return {
        x: segment.start.x + (segment.end.x - segment.start.x) * ratio,
        y: segment.start.y + (segment.end.y - segment.start.y) * ratio
      };
    }
    remaining -= segment.length;
  }
  return points.at(-1) ?? { x: 0, y: 0 };
}

export function rectEquals(left: Rect, right: Rect): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function scalePointBetweenRects(
  point: Point,
  from: Rect,
  to: Rect
): Point {
  const relativeX =
    from.width === 0 ? 0.5 : (point.x - from.x) / from.width;
  const relativeY =
    from.height === 0 ? 0.5 : (point.y - from.y) / from.height;
  return {
    x: to.x + relativeX * to.width,
    y: to.y + relativeY * to.height
  };
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
