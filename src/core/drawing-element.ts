import { DEFAULT_INK } from "./ink";
import {
  DrawingValidationError,
  type Anchor,
  type Point,
  type Rect
} from "./geometry";

export type DrawingPlane = "background" | "foreground";
export type BrushKind = "pen" | "marker";
export const BOUNDS_SHAPE_KINDS = [
  "rectangle",
  "rounded-rectangle",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "parallelogram",
  "cylinder",
  "cycle",
  "axis",
  "wave",
  "arc",
  "brace"
] as const;
export type BoundsShapeKind = (typeof BOUNDS_SHAPE_KINDS)[number];
export type ScientificShapeKind = "axis" | "wave" | "arc" | "brace";
export type OrdinaryBoundsShapeKind = Exclude<
  BoundsShapeKind,
  ScientificShapeKind
>;
export type ShapeKind = BoundsShapeKind | "polyline";
export type ConnectorRouting = "straight" | "orthogonal";
export type LineMarker = "none" | "arrow" | "dot";

export interface ElementStyle {
  /** An ink token from `INK_PALETTE`, or a literal CSS color. */
  readonly stroke: string;
  readonly strokeWidth: number;
  /** Same paint vocabulary as `stroke`; `null` means an unfilled outline. */
  readonly fill: string | null;
  readonly opacity: number;
  readonly dash: readonly number[];
  readonly lineCap: "round" | "square" | "butt";
  readonly lineJoin: "round" | "bevel" | "miter";
  readonly markerStart: LineMarker;
  readonly markerEnd: LineMarker;
  readonly fontSize: number;
  readonly fontFamily?: string;
}

/**
 * A native Canvas card owns the coordinate frame of every drawing placed in
 * it. Contained geometry is persisted in card-local coordinates; the live
 * native node supplies the world transform.
 */
export interface NativeElementContainer {
  readonly kind: "native";
  readonly id: string;
}

/**
 * Source JSON carried by a decoded known element. The symbol is deliberately
 * invisible to ordinary JSON serialization. Codec and transaction owners carry
 * it explicitly across normalization, so focused human edits can replace known
 * fields without discarding fields introduced by a newer Canvas Drawing schema.
 */
export const DRAWING_ELEMENT_SOURCE: unique symbol = Symbol(
  "canvas-drawing.element-source"
);

export interface DrawingElementSource {
  readonly raw: JsonObject;
  readonly canonical: JsonObject;
}

export const DEFAULT_ELEMENT_STYLE: ElementStyle = Object.freeze({
  stroke: DEFAULT_INK,
  strokeWidth: 2,
  fill: null,
  opacity: 1,
  dash: Object.freeze([]) as readonly number[],
  lineCap: "round",
  lineJoin: "round",
  markerStart: "none",
  markerEnd: "none",
  fontSize: 16
});

export interface ElementBase {
  readonly id: string;
  readonly plane: DrawingPlane;
  readonly zIndex: number;
  readonly style: ElementStyle;
  readonly label?: string;
  readonly groupId?: string;
  readonly container?: NativeElementContainer;
  readonly [DRAWING_ELEMENT_SOURCE]?: DrawingElementSource;
}

/** Position of a bounds-shape label inside its unrotated bounds. */
export interface LabelPosition {
  readonly x: number;
  readonly y: number;
}

export interface BoundsShapeBase extends ElementBase {
  /** Normalized coordinates: top-left is 0,0 and bottom-right is 1,1. */
  readonly labelPosition?: LabelPosition;
}

export interface StrokePoint extends Point {
  readonly pressure?: number;
}

export interface StrokeGeometry {
  readonly kind: "stroke";
  readonly points: readonly StrokePoint[];
}

export interface BoundsShapeGeometry {
  readonly kind: "shape";
  readonly bounds: Rect;
  readonly rotation: number;
}

export const DEFAULT_AXIS_TICK_STEP = 40;
const DEFAULT_WAVE_CYCLES = 3;
const DEFAULT_WAVE_PHASE = 0;
export const WAVE_DETAIL_FREQUENCIES = [2, 4, 8] as const;
export const MAX_WAVE_DETAIL_LEVELS = WAVE_DETAIL_FREQUENCIES.length;
const DEFAULT_ARC_START_ANGLE = 210;
const DEFAULT_ARC_SWEEP_ANGLE = 240;
export const MAX_CONCENTRIC_RINGS = 64;
export const MAX_POLYGON_SIDES = 32;
export const MAX_CYLINDER_LEVELS = 32;
export const DEFAULT_RECTANGLE_CORNER_RADIUS = 0;
export const DEFAULT_ROUNDED_RECTANGLE_CORNER_RADIUS = 1 / 6;
export const DEFAULT_CONCENTRIC_INNER_RADIUS = 0.5;
export const DEFAULT_CONCENTRIC_RINGS = 0;
export const DEFAULT_DIAMOND_WAIST = 0.5;
export const DEFAULT_POLYGON_CORNER_RADIUS = 0;
export const DEFAULT_TRIANGLE_VERTICES = Object.freeze([
  Object.freeze({ x: 0.5, y: 0 }),
  Object.freeze({ x: 1, y: 1 }),
  Object.freeze({ x: 0, y: 1 })
]) as readonly [Point, Point, Point];
export const DEFAULT_HEXAGON_INSET = 0.25;
export const DEFAULT_POLYGON_SIDES = 6;
export const DEFAULT_PARALLELOGRAM_SKEW = 0.2;
export const DEFAULT_PARALLELOGRAM_VERTICAL_SKEW = 0;
export const DEFAULT_CYLINDER_LEVELS = 0;
export const DEFAULT_CYCLE_GAP_ANGLE = 15;
export const DEFAULT_CYCLE_DIRECTION = "clockwise" as const;
const DEFAULT_BRACE_ORIENTATION = "vertical" as const;
export const DEFAULT_BRACE_DEPTH = 0.65;
export const DEFAULT_BRACE_CENTER = 0.5;

export const defaultCylinderCapRatio = (bounds: Rect): number =>
  Math.min(
    0.5,
    Math.max(
      0,
      Math.min(bounds.height / 4, bounds.width / 5) / bounds.height
    )
  );

/** Rectangle and rounded rectangle are two presets of one adjustable form. */
export interface RectangleShapeGeometry extends BoundsShapeGeometry {
  /** Corner radius divided by the shorter bounds side, in [0, 0.5]. */
  readonly cornerRadius: number;
}

/** A full ellipse with an arbitrary evenly spaced concentric interior. */
export interface EllipseShapeGeometry extends BoundsShapeGeometry {
  /** Radius of the innermost ring divided by the outer radius. */
  readonly innerRadius: number;
  /** Number of concentric outlines inside the outer ellipse. */
  readonly rings: number;
}

export interface DiamondShapeGeometry extends BoundsShapeGeometry {
  /** Vertical position of the lateral vertices, in [0, 1]. */
  readonly waist: number;
  readonly cornerRadius: number;
}

export interface TriangleShapeGeometry extends BoundsShapeGeometry {
  /** Three independently movable points normalized inside bounds. */
  readonly vertices: readonly [Point, Point, Point];
  readonly cornerRadius: number;
}

export interface HexagonShapeGeometry extends BoundsShapeGeometry {
  /** Horizontal inset of the top and bottom edges, in [0, 0.5]. */
  readonly inset: number;
  /** The tool remains named Hexagon, but may become any regular polygon. */
  readonly sides: number;
  readonly cornerRadius: number;
}

export interface ParallelogramShapeGeometry extends BoundsShapeGeometry {
  /** Signed horizontal slant as a fraction of bounds width. */
  readonly skew: number;
  /** Signed vertical slant as a fraction of bounds height. */
  readonly verticalSkew: number;
  readonly cornerRadius: number;
}

export interface CylinderShapeGeometry extends BoundsShapeGeometry {
  /** Cap height divided by bounds height, in [0, 0.5]. */
  readonly capRatio: number;
  /** Number of cylindrical seams inside the body. */
  readonly levels: number;
}

export type CycleDirection = "clockwise" | "counterclockwise";

export interface CycleShapeGeometry extends BoundsShapeGeometry {
  /** Half-gap between the two directed arcs, in degrees. */
  readonly gapAngle: number;
  readonly direction: CycleDirection;
}

export interface OrdinaryBoundsShapeGeometryMap {
  readonly rectangle: RectangleShapeGeometry;
  readonly "rounded-rectangle": RectangleShapeGeometry;
  readonly ellipse: EllipseShapeGeometry;
  readonly diamond: DiamondShapeGeometry;
  readonly triangle: TriangleShapeGeometry;
  readonly hexagon: HexagonShapeGeometry;
  readonly parallelogram: ParallelogramShapeGeometry;
  readonly cylinder: CylinderShapeGeometry;
  readonly cycle: CycleShapeGeometry;
}

/** A calibrated coordinate stencil. Tick spacing is expressed in world units. */
export interface AxisShapeGeometry extends BoundsShapeGeometry {
  readonly tickStep: number;
}

/** One independently placeable wave nested inside the base period. */
export interface WaveDetail {
  /** Amplitude relative to the base wave, in [0, 1]. */
  readonly amplitude: number;
  /** Horizontal phase shift in degrees, canonicalized into [-180, 180). */
  readonly shift: number;
}

export const DEFAULT_WAVE_DETAILS: readonly WaveDetail[] = Object.freeze(
  WAVE_DETAIL_FREQUENCIES.map(() =>
    Object.freeze({ amplitude: 0, shift: 0 })
  )
);

/**
 * A regular wave whose total span and amplitude are owned by bounds.
 * Wavelength is derived as bounds.width / cycles, so length, count and
 * wavelength cannot contradict one another.
 */
export interface WaveShapeGeometry extends BoundsShapeGeometry {
  readonly cycles: number;
  /** Phase in degrees, canonicalized into [0, 360). */
  readonly phase: number;
  /** Independent 2x, 4x and 8x detail waves, in that order. */
  readonly details: readonly WaveDetail[];
}

/** An elliptical arc with an arbitrary concentric interior. */
export interface ArcShapeGeometry extends BoundsShapeGeometry {
  /** Degrees in [0, 360). */
  readonly startAngle: number;
  /** Clockwise degrees in (0, 360). */
  readonly sweepAngle: number;
  readonly innerRadius: number;
  readonly rings: number;
}

export type BraceVariant = "curly" | "square";
export type BraceOrientation = "vertical" | "horizontal";

/** One stretchable brace with explicit span orientation and proportions. */
export interface BraceShapeGeometry extends BoundsShapeGeometry {
  readonly variant: BraceVariant;
  readonly orientation: BraceOrientation;
  /** Depth across the short dimension, in [0.05, 1]. */
  readonly depth: number;
  /** Cusp/division position along the span, in [0.1, 0.9]. */
  readonly center: number;
}

export interface PolylineGeometry {
  readonly kind: "polyline";
  readonly points: readonly Point[];
  readonly closed: boolean;
}

export type ShapeGeometry =
  | OrdinaryBoundsShapeGeometryMap[OrdinaryBoundsShapeKind]
  | AxisShapeGeometry
  | WaveShapeGeometry
  | ArcShapeGeometry
  | BraceShapeGeometry
  | PolylineGeometry;

export interface ElementTarget {
  readonly kind: "drawing" | "native";
  readonly id: string;
}

export interface ElementBinding {
  readonly target: ElementTarget;
  readonly anchor: Anchor;
}

export interface ConnectorEndpoint {
  readonly point: Point;
  readonly binding?: ElementBinding;
}

/**
 * One dyadic degree of freedom in a connector's multiscale curve.
 *
 * `index / 2 ** level` is the position along the endpoint chord. Index is
 * always odd, so every control is the midpoint of its parent interval.
 * `amplitude` is a signed world-space displacement along the chord's
 * left-hand normal, relative to the curve contributed by its ancestors.
 */
export interface ConnectorCurveControl {
  readonly level: number;
  readonly index: number;
  readonly amplitude: number;
}

export interface ConnectorCurve {
  readonly kind: "multiscale";
  readonly controls: readonly ConnectorCurveControl[];
}

export interface ConnectorGeometry {
  readonly kind: "connector";
  readonly start: ConnectorEndpoint;
  readonly end: ConnectorEndpoint;
  readonly waypoints: readonly Point[];
  /**
   * A recursive 1/2 -> 1/4 -> 1/8 curve. It is valid only for straight
   * connectors without waypoints; omission means a straight chord.
   */
  readonly curve?: ConnectorCurve;
}

export interface DimensionGeometry {
  readonly kind: "dimension";
  readonly start: ConnectorEndpoint;
  readonly end: ConnectorEndpoint;
  readonly offset: number;
}

export interface AngleGeometry {
  readonly kind: "angle";
  readonly vertex: ConnectorEndpoint;
  readonly start: ConnectorEndpoint;
  readonly end: ConnectorEndpoint;
  readonly radius: number;
}

/** Board placement for one complete, declarative SVG document. */
export interface SvgGeometry {
  readonly kind: "svg";
  readonly bounds: Rect;
  readonly rotation: number;
}

export interface StrokeElement extends ElementBase {
  readonly type: "stroke";
  readonly brush: BrushKind;
  readonly geometry: StrokeGeometry;
}

export type OrdinaryBoundsShapeElementFor<K extends OrdinaryBoundsShapeKind> =
  BoundsShapeBase & {
    readonly type: "shape";
    readonly shape: K;
    readonly geometry: OrdinaryBoundsShapeGeometryMap[K];
  };

export type OrdinaryBoundsShapeElement = {
  readonly [K in OrdinaryBoundsShapeKind]: OrdinaryBoundsShapeElementFor<K>;
}[OrdinaryBoundsShapeKind];

export interface AxisShapeElement extends BoundsShapeBase {
  readonly type: "shape";
  readonly shape: "axis";
  readonly geometry: AxisShapeGeometry;
}

export interface WaveShapeElement extends BoundsShapeBase {
  readonly type: "shape";
  readonly shape: "wave";
  readonly geometry: WaveShapeGeometry;
}

export interface ArcShapeElement extends BoundsShapeBase {
  readonly type: "shape";
  readonly shape: "arc";
  readonly geometry: ArcShapeGeometry;
}

export interface BraceShapeElement extends BoundsShapeBase {
  readonly type: "shape";
  readonly shape: "brace";
  readonly geometry: BraceShapeGeometry;
}

export type BoundsShapeElement =
  | OrdinaryBoundsShapeElement
  | AxisShapeElement
  | WaveShapeElement
  | ArcShapeElement
  | BraceShapeElement;

export type BoundsShapeElementFor<K extends BoundsShapeKind> =
  K extends OrdinaryBoundsShapeKind
    ? OrdinaryBoundsShapeElementFor<K>
    : K extends "axis"
    ? AxisShapeElement
    : K extends "wave"
      ? WaveShapeElement
      : K extends "arc"
        ? ArcShapeElement
        : K extends "brace"
          ? BraceShapeElement
          : OrdinaryBoundsShapeElement & { readonly shape: K };

/** The single constructor for valid bounds-derived shape states. */
export function createBoundsShapeElement<K extends BoundsShapeKind>(
  base: BoundsShapeBase,
  shape: K,
  bounds: Rect,
  rotation = 0
): BoundsShapeElementFor<K> {
  const geometry = { kind: "shape" as const, bounds, rotation };
  const element = (() => {
    switch (shape) {
      case "rectangle":
      case "rounded-rectangle":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            cornerRadius:
              shape === "rectangle"
                ? DEFAULT_RECTANGLE_CORNER_RADIUS
                : DEFAULT_ROUNDED_RECTANGLE_CORNER_RADIUS
          }
        };
      case "ellipse":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            innerRadius: DEFAULT_CONCENTRIC_INNER_RADIUS,
            rings: DEFAULT_CONCENTRIC_RINGS
          }
        };
      case "diamond":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            waist: DEFAULT_DIAMOND_WAIST,
            cornerRadius: DEFAULT_POLYGON_CORNER_RADIUS
          }
        };
      case "triangle":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            vertices: DEFAULT_TRIANGLE_VERTICES,
            cornerRadius: DEFAULT_POLYGON_CORNER_RADIUS
          }
        };
      case "hexagon":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            inset: DEFAULT_HEXAGON_INSET,
            sides: DEFAULT_POLYGON_SIDES,
            cornerRadius: DEFAULT_POLYGON_CORNER_RADIUS
          }
        };
      case "parallelogram":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            skew: DEFAULT_PARALLELOGRAM_SKEW,
            verticalSkew: DEFAULT_PARALLELOGRAM_VERTICAL_SKEW,
            cornerRadius: DEFAULT_POLYGON_CORNER_RADIUS
          }
        };
      case "cylinder":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            capRatio: defaultCylinderCapRatio(bounds),
            levels: DEFAULT_CYLINDER_LEVELS
          }
        };
      case "cycle":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            gapAngle: DEFAULT_CYCLE_GAP_ANGLE,
            direction: DEFAULT_CYCLE_DIRECTION
          }
        };
      case "axis":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: { ...geometry, tickStep: DEFAULT_AXIS_TICK_STEP }
        };
      case "wave":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            cycles: DEFAULT_WAVE_CYCLES,
            phase: DEFAULT_WAVE_PHASE,
            details: DEFAULT_WAVE_DETAILS
          }
        };
      case "arc":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            startAngle: DEFAULT_ARC_START_ANGLE,
            sweepAngle: DEFAULT_ARC_SWEEP_ANGLE,
            innerRadius: DEFAULT_CONCENTRIC_INNER_RADIUS,
            rings: DEFAULT_CONCENTRIC_RINGS
          }
        };
      case "brace":
        return {
          ...base,
          type: "shape" as const,
          shape,
          geometry: {
            ...geometry,
            variant: "curly" as const,
            orientation: DEFAULT_BRACE_ORIENTATION,
            depth: DEFAULT_BRACE_DEPTH,
            center: DEFAULT_BRACE_CENTER
          }
        };
    }
  })();

  // The switch above is the runtime counterpart of BoundsShapeElementFor.
  return element as BoundsShapeElementFor<K>;
}

export interface PolylineShapeElement extends ElementBase {
  readonly type: "shape";
  readonly shape: "polyline";
  readonly geometry: PolylineGeometry;
}

export type ShapeElement = BoundsShapeElement | PolylineShapeElement;

export interface ConnectorElement extends ElementBase {
  readonly type: "connector";
  readonly routing: ConnectorRouting;
  readonly geometry: ConnectorGeometry;
}

export interface DimensionElement extends ElementBase {
  readonly type: "dimension";
  readonly geometry: DimensionGeometry;
  readonly unit: string;
  /** Displayed units per world unit (displayed length = world length * scale). */
  readonly scale: number;
  readonly precision: number;
}

export interface AngleElement extends ElementBase {
  readonly type: "angle";
  readonly geometry: AngleGeometry;
  readonly unit: "degrees" | "radians";
  readonly precision: number;
}

/**
 * A first-class declarative vector element. `content` is one complete `<svg>`
 * document, including its native visual timeline; its viewBox owns internal
 * coordinates while geometry owns only placement on the board.
 */
export interface SvgElement extends ElementBase {
  readonly type: "svg";
  readonly content: string;
  readonly geometry: SvgGeometry;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

/**
 * Unknown serialized element kinds are retained as opaque values so a newer
 * producer can round-trip through an older plugin without data loss.
 */
export interface OpaqueElement {
  readonly type: "opaque";
  readonly id: string;
  readonly sourceType: string;
  readonly plane: DrawingPlane;
  readonly zIndex: number;
  readonly raw: JsonObject;
}

export type KnownDrawingElement =
  | StrokeElement
  | ShapeElement
  | ConnectorElement
  | DimensionElement
  | AngleElement
  | SvgElement;

export type DrawingElement = KnownDrawingElement | OpaqueElement;

export type ElementGeometry =
  | StrokeGeometry
  | ShapeGeometry
  | ConnectorGeometry
  | DimensionGeometry
  | AngleGeometry
  | SvgGeometry;

export function isKnownDrawingElement(
  element: DrawingElement
): element is KnownDrawingElement {
  return element.type !== "opaque";
}

export function elementHasBindings(element: KnownDrawingElement): boolean {
  if (
    element.type !== "connector" &&
    element.type !== "dimension" &&
    element.type !== "angle"
  ) {
    return false;
  }
  if (
    element.geometry.start.binding !== undefined ||
    element.geometry.end.binding !== undefined
  ) {
    return true;
  }
  return (
    element.type === "angle" &&
    element.geometry.vertex.binding !== undefined
  );
}

export function assertStableId(id: string, path = "id"): void {
  if (id.length === 0 || id.length > 256 || id.trim() !== id) {
    throw new DrawingValidationError(
      "expected 1-256 non-padding characters",
      path
    );
  }
  for (let index = 0; index < id.length; index += 1) {
    const code = id.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      throw new DrawingValidationError(
        "control characters are not allowed",
        path
      );
    }
  }
}
