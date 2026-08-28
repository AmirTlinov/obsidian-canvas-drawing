import {
  MAX_CONCENTRIC_RINGS,
  MAX_CYLINDER_LEVELS,
  MAX_POLYGON_SIDES,
  getBoundsShapeSilhouette,
  rectCenter
} from "../core/index";

import type {
  ElementGeometry,
  KnownDrawingElement,
  OrdinaryBoundsShapeElement,
  Point
} from "../core/index";

export interface OrdinaryShapeDirectControl {
  readonly id: string;
  readonly label: string;
  readonly point: Point;
  readonly geometryFromPoint: (point: Point) => ElementGeometry;
}

/**
 * One scalar construction parameter. Exact properties and an optional direct
 * point consume this same descriptor, so a shape has one canonical editing
 * model even when it exposes several independent degrees of freedom.
 */
export interface OrdinaryShapeControl {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly suffix: "%" | "°" | "";
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
  readonly integer?: boolean;
  readonly value: number;
  readonly geometryAt: (value: number) => ElementGeometry;
  readonly direct?: OrdinaryShapeDirectControl;
}

export const isOrdinaryShapeElement = (
  element: KnownDrawingElement
): element is OrdinaryBoundsShapeElement =>
  element.type === "shape" &&
  element.shape !== "polyline" &&
  element.shape !== "axis" &&
  element.shape !== "wave" &&
  element.shape !== "arc" &&
  element.shape !== "brace";

export const ordinaryShapeControlsFor = (
  element: OrdinaryBoundsShapeElement
): readonly OrdinaryShapeControl[] => {
  const bounds = element.geometry.bounds;
  const center = rectCenter(bounds);
  const left = bounds.x;
  const top = bounds.y;
  const width = bounds.width;
  const height = bounds.height;

  switch (element.shape) {
    case "rectangle":
    case "rounded-rectangle":
      return [rectangleCornerControl(element)];
    case "ellipse": {
      const rings = integerControl({
        id: "shape:rings",
        title: "Ellipse",
        label: "Rings",
        maximum: MAX_CONCENTRIC_RINGS,
        value: element.geometry.rings,
        geometryAt: (value) => ({
          ...element.geometry,
          rings: value,
          innerRadius: element.geometry.innerRadius
        })
      });
      return [
        rings,
        percentControl({
          id: "shape:inner-radius",
          title: "Ellipse",
          label: "Inner",
          minimum: 5,
          maximum: 95,
          ratio: element.geometry.innerRadius,
          geometryAt: (ratio) => ({
            ...element.geometry,
            innerRadius: ratio
          }),
          ...(element.geometry.rings === 0
            ? {}
            : {
                direct: {
                  point: {
                    x:
                      center.x +
                      element.geometry.innerRadius * width / 2,
                    y: center.y
                  },
                  ratioFromPoint: (point: Point) =>
                    Math.abs(point.x - center.x) / (width / 2)
                }
              })
        })
      ];
    }
    case "diamond": {
      const points = ordinaryPolygonPoints(element);
      return [
        percentControl({
          id: "shape:waist",
          title: "Diamond",
          label: "Waist",
          maximum: 100,
          ratio: element.geometry.waist,
          point: {
            x: center.x + width * 0.25,
            y: top + element.geometry.waist * height
          },
          geometryAt: (ratio) => ({ ...element.geometry, waist: ratio }),
          ratioFromPoint: (point) => (point.y - top) / height
        }),
        polygonCornerControl(element, points, "Diamond")
      ];
    }
    case "triangle":
      return [
        polygonCornerControl(
          element,
          ordinaryPolygonPoints(element),
          "Triangle"
        )
      ];
    case "hexagon": {
      const points = ordinaryPolygonPoints(element);
      return [
        percentControl({
          id: "shape:inset",
          title: "Polygon",
          label: "Inset",
          maximum: 50,
          ratio: element.geometry.inset,
          point: {
            x: left + element.geometry.inset * width,
            y: top
          },
          geometryAt: (ratio) => ({ ...element.geometry, inset: ratio }),
          ratioFromPoint: (point) => (point.x - left) / width
        }),
        integerControl({
          id: "shape:sides",
          title: "Polygon",
          label: "Sides",
          minimum: 3,
          maximum: MAX_POLYGON_SIDES,
          value: element.geometry.sides,
          geometryAt: (sides) => ({ ...element.geometry, sides })
        }),
        polygonCornerControl(element, points, "Polygon")
      ];
    }
    case "parallelogram": {
      const points = ordinaryPolygonPoints(element);
      return [
        percentControl({
          id: "shape:skew",
          title: "Parallelogram",
          label: "Horizontal",
          minimum: -45,
          maximum: 45,
          ratio: element.geometry.skew,
          point: {
            x: center.x + element.geometry.skew * width,
            y: top + height * 0.2
          },
          geometryAt: (ratio) => ({ ...element.geometry, skew: ratio }),
          ratioFromPoint: (point) => (point.x - center.x) / width
        }),
        percentControl({
          id: "shape:vertical-skew",
          title: "Parallelogram",
          label: "Vertical",
          minimum: -45,
          maximum: 45,
          ratio: element.geometry.verticalSkew,
          point: {
            x: left + width * 0.2,
            y: center.y + element.geometry.verticalSkew * height
          },
          geometryAt: (ratio) => ({
            ...element.geometry,
            verticalSkew: ratio
          }),
          ratioFromPoint: (point) => (point.y - center.y) / height
        }),
        polygonCornerControl(element, points, "Parallelogram")
      ];
    }
    case "cylinder":
      return [
        percentControl({
          id: "shape:cap-ratio",
          title: "Cylinder",
          label: "Cap",
          maximum: 50,
          ratio: element.geometry.capRatio,
          point: {
            x: left,
            y: top + element.geometry.capRatio * height / 2
          },
          geometryAt: (ratio) => ({ ...element.geometry, capRatio: ratio }),
          ratioFromPoint: (point) => ((point.y - top) * 2) / height
        }),
        integerControl({
          id: "shape:levels",
          title: "Cylinder",
          label: "Levels",
          maximum: MAX_CYLINDER_LEVELS,
          value: element.geometry.levels,
          geometryAt: (levels) => ({ ...element.geometry, levels })
        })
      ];
    case "cycle": {
      const angle = (360 - element.geometry.gapAngle) * Math.PI / 180;
      const point = {
        x: center.x + Math.cos(angle) * width / 2,
        y: center.y + Math.sin(angle) * height / 2
      };
      const geometryAt = (value: number): ElementGeometry => ({
        ...element.geometry,
        gapAngle: clamp(value, 1, 90)
      });
      return [
        {
          id: "shape:cycle-gap",
          title: "Cycle",
          label: "Gap",
          suffix: "°",
          minimum: 1,
          maximum: 90,
          step: 1,
          value: element.geometry.gapAngle,
          geometryAt,
          direct: {
            id: "shape:cycle-gap",
            label: "Gap",
            point,
            geometryFromPoint: (next) => {
              const normalizedX = (next.x - center.x) / (width / 2);
              const normalizedY = (next.y - center.y) / (height / 2);
              const degrees = positiveDegrees(
                Math.atan2(normalizedY, normalizedX) * 180 / Math.PI
              );
              return geometryAt(Math.min(degrees, 360 - degrees));
            }
          }
        }
      ];
    }
  }
};

export const ordinaryShapeDirectControlsFor = (
  element: OrdinaryBoundsShapeElement
): readonly OrdinaryShapeDirectControl[] => {
  const scalar = ordinaryShapeControlsFor(element).flatMap((control) =>
    control.direct === undefined ? [] : [control.direct]
  );
  return element.shape === "triangle"
    ? [...scalar, ...triangleVertexControls(element)]
    : scalar;
};

const rectangleCornerControl = (
  element: Extract<
    OrdinaryBoundsShapeElement,
    { readonly shape: "rectangle" | "rounded-rectangle" }
  >
): OrdinaryShapeControl => {
  const bounds = element.geometry.bounds;
  const from = 0.08;
  const span = 0.34;
  const ratio = element.geometry.cornerRadius;
  const shortSide = Math.min(bounds.width, bounds.height);
  const distance = shortSide * (from + (ratio / 0.5) * span);
  const point = {
    x: bounds.x + distance,
    y: bounds.y + distance
  };
  const geometryAt = (next: number): ElementGeometry => ({
    ...element.geometry,
    cornerRadius: next
  });
  return percentControl({
    id: "shape:corner-radius",
    title: "Rectangle",
    label: "Corners",
    maximum: 50,
    ratio,
    geometryAt,
    point,
    ratioFromPoint: (next) =>
      ((((next.x - bounds.x) + (next.y - bounds.y)) /
        2 /
        shortSide -
        from) /
        span) *
      0.5
  });
};

const polygonCornerControl = (
  element: Extract<
    OrdinaryBoundsShapeElement,
    { readonly shape: "diamond" | "triangle" | "hexagon" | "parallelogram" }
  >,
  points: readonly Point[],
  title: string
): OrdinaryShapeControl => {
  const first = points[0] ?? rectCenter(element.geometry.bounds);
  const second = points[1] ?? first;
  const from = 0.08;
  const span = 0.34;
  const display = from + (element.geometry.cornerRadius / 0.5) * span;
  return percentControl({
    id: "shape:corner-radius",
    title,
    label: "Corners",
    maximum: 50,
    ratio: element.geometry.cornerRadius,
    point: interpolate(first, second, display),
    geometryAt: (cornerRadius) => ({
      ...element.geometry,
      cornerRadius
    }),
    ratioFromPoint: (point) =>
      ((projectParameter(point, first, second) - from) / span) * 0.5
  });
};

const triangleVertexControls = (
  element: Extract<
    OrdinaryBoundsShapeElement,
    { readonly shape: "triangle" }
  >
): readonly OrdinaryShapeDirectControl[] => {
  const bounds = element.geometry.bounds;
  const center = rectCenter(bounds);
  const inset = 0.18;
  return element.geometry.vertices.map((vertex, index) => {
    const world = {
      x: bounds.x + bounds.width * vertex.x,
      y: bounds.y + bounds.height * vertex.y
    };
    return {
      id: `shape:triangle-point:${String(index)}`,
      label: `Point ${String(index + 1)}`,
      point: interpolate(world, center, inset),
      geometryFromPoint: (point: Point): ElementGeometry => {
        const worldVertex = {
          x: (point.x - center.x * inset) / (1 - inset),
          y: (point.y - center.y * inset) / (1 - inset)
        };
        const next = {
          x: stableNumber(
            clamp((worldVertex.x - bounds.x) / bounds.width, 0, 1)
          ),
          y: stableNumber(
            clamp((worldVertex.y - bounds.y) / bounds.height, 0, 1)
          )
        };
        return {
          ...element.geometry,
          vertices: element.geometry.vertices.map((current, currentIndex) =>
            currentIndex === index ? next : current
          ) as unknown as readonly [Point, Point, Point]
        };
      }
    };
  });
};

const ordinaryPolygonPoints = (
  element: Extract<
    OrdinaryBoundsShapeElement,
    { readonly shape: "diamond" | "triangle" | "hexagon" | "parallelogram" }
  >
): readonly Point[] => {
  const silhouette = getBoundsShapeSilhouette(element);
  return silhouette.kind === "polygon" ? silhouette.points : [];
};

interface PercentControlOptions {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly minimum?: number;
  readonly maximum: number;
  readonly ratio: number;
  readonly geometryAt: (ratio: number) => ElementGeometry;
  readonly point?: Point;
  readonly ratioFromPoint?: (point: Point) => number;
  readonly direct?: {
    readonly point: Point;
    readonly ratioFromPoint: (point: Point) => number;
  };
}

const percentControl = (
  options: PercentControlOptions
): OrdinaryShapeControl => {
  const minimum = options.minimum ?? 0;
  const geometryAt = (value: number): ElementGeometry =>
    options.geometryAt(
      stableNumber(clamp(value, minimum, options.maximum) / 100)
    );
  const direct =
    options.direct ??
    (options.point !== undefined && options.ratioFromPoint !== undefined
      ? { point: options.point, ratioFromPoint: options.ratioFromPoint }
      : undefined);
  return {
    id: options.id,
    title: options.title,
    label: options.label,
    suffix: "%",
    minimum,
    maximum: options.maximum,
    step: 1,
    value: options.ratio * 100,
    geometryAt,
    ...(direct === undefined
      ? {}
      : {
          direct: {
            id: options.id,
            label: options.label,
            point: direct.point,
            geometryFromPoint: (point: Point) =>
              geometryAt(direct.ratioFromPoint(point) * 100)
          }
        })
  };
};

interface IntegerControlOptions {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly minimum?: number;
  readonly maximum: number;
  readonly value: number;
  readonly geometryAt: (value: number) => ElementGeometry;
}

const integerControl = (
  options: IntegerControlOptions
): OrdinaryShapeControl => {
  const minimum = options.minimum ?? 0;
  return {
    id: options.id,
    title: options.title,
    label: options.label,
    suffix: "",
    minimum,
    maximum: options.maximum,
    step: 1,
    integer: true,
    value: options.value,
    geometryAt: (value) =>
      options.geometryAt(Math.round(clamp(value, minimum, options.maximum)))
  };
};

const projectParameter = (point: Point, start: Point, end: Point): number => {
  const x = end.x - start.x;
  const y = end.y - start.y;
  const lengthSquared = x * x + y * y;
  return lengthSquared <= 1e-9
    ? 0
    : ((point.x - start.x) * x + (point.y - start.y) * y) /
        lengthSquared;
};

const interpolate = (from: Point, to: Point, ratio: number): Point => ({
  x: from.x + (to.x - from.x) * ratio,
  y: from.y + (to.y - from.y) * ratio
});

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

const stableNumber = (value: number): number => {
  const rounded = Number(value.toFixed(12));
  return Object.is(rounded, -0) ? 0 : rounded;
};

const positiveDegrees = (degrees: number): number =>
  ((degrees % 360) + 360) % 360;
