import {
  availableConnectorCurveControls,
  connectorCurveAmplitudeFromPoint,
  connectorCurveControlAt,
  connectorCurveParameter,
  connectorCurveSampleAt,
  connectorRoutePoints,
  getWavePointAt,
  rectCenter,
  sameConnectorCurveControl,
  setConnectorCurveControl,
  WAVE_DETAIL_FREQUENCIES
} from "../core/index";
import {
  angleDisplayGeometry,
  dimensionDisplayPoints,
  selectionBounds
} from "./selection";
import {
  isOrdinaryShapeElement,
  ordinaryShapeDirectControlsFor
} from "./shape-control";

import type {
  AngleElement,
  ArcShapeElement,
  AxisShapeElement,
  BraceShapeElement,
  ConnectorCurveControlRef,
  ConnectorElement,
  DimensionElement,
  DrawingDocument,
  ElementBinding,
  ElementGeometry,
  KnownDrawingElement,
  OrdinaryBoundsShapeElement,
  Point,
  PolylineShapeElement,
  Rect,
  WaveShapeElement
} from "../core/index";

/**
 * How a selected element offers itself for direct manipulation.
 *
 * Closed and collection bounds provide a spatial anchor, while smart linear
 * and scientific controls remain explicit vertices. Resize hit-testing lives
 * on the independently rendered boundary, not on this selection description.
 */
export type Adorner =
  | {
      readonly kind: "bounds";
      readonly bounds: Rect;
      readonly rotation: number;
      readonly outline: readonly Point[];
      readonly vertices: readonly VertexHandle[];
    }
  | {
      readonly kind: "path";
      readonly outline: readonly (readonly Point[])[];
      readonly vertices: readonly VertexHandle[];
    };

export type VertexRole =
  | "endpoint"
  | "waypoint"
  | "control"
  | "subdivision";

export interface VertexHandle {
  readonly id: string;
  readonly point: Point;
  readonly role: VertexRole;
  readonly label: string;
}

/** Direct-control sizes are screen constants, independent of canvas zoom. */
export const ADORNER_SCREEN_METRICS = {
  vertexRadius: 5.5,
  controlRadius: 5,
  subdivisionRadius: 4,
  hitTolerance: 9,
  resizeBoundaryTolerance: 12
} as const;

export type LinearDrawingElement =
  | ConnectorElement
  | DimensionElement
  | AngleElement
  | PolylineShapeElement;

export type ParametricShapeElement =
  | OrdinaryBoundsShapeElement
  | AxisShapeElement
  | WaveShapeElement
  | ArcShapeElement
  | BraceShapeElement;

export type VertexEditableDrawingElement =
  | LinearDrawingElement
  | ParametricShapeElement;

const isLinearElement = (
  element: KnownDrawingElement
): element is LinearDrawingElement =>
  element.type === "connector" ||
  element.type === "dimension" ||
  element.type === "angle" ||
  (element.type === "shape" && element.shape === "polyline");

export const isVertexEditableElement = (
  element: KnownDrawingElement
): element is VertexEditableDrawingElement =>
  isLinearElement(element) || element.type === "shape";

/**
 * A freehand stroke is linear on paper but has hundreds of sampled points and
 * no meaningful vertices, so it keeps the bounding-box adorner.
 */
export const adornerFor = (
  document: DrawingDocument,
  selectedIds: ReadonlySet<string> | readonly string[],
  boundsOverride?: Rect
): Adorner | null => {
  const ids = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
  const selected = document.elements.filter(
    (element): element is KnownDrawingElement =>
      ids.has(element.id) && element.type !== "opaque"
  );
  if (boundsOverride !== undefined) {
    return boundsAdorner(boundsOverride, 0);
  }
  const single = selected.length === 1 ? selected[0] : undefined;
  if (single !== undefined && isLinearElement(single)) {
    return {
      kind: "path",
      outline: adornerOutline(single),
      vertices: vertexHandles(single)
    };
  }

  if (single?.type === "shape") {
    return boundsAdorner(
      single.geometry.bounds,
      single.geometry.rotation,
      isVertexEditableElement(single) ? vertexHandles(single) : []
    );
  }

  if (single?.type === "svg") {
    return boundsAdorner(
      single.geometry.bounds,
      single.geometry.rotation
    );
  }

  const bounds = selectionBounds(document, ids);
  return bounds === null
    ? null
    : boundsAdorner(bounds, 0);
};

const boundsAdorner = (
  bounds: Rect,
  rotation: number,
  vertices: readonly VertexHandle[] = []
): Adorner => {
  const center = rectCenter(bounds);
  const rotate = (point: Point): Point =>
    rotateAround(point, center, rotation);
  const outline = [
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    {
      x: bounds.x + bounds.width,
      y: bounds.y + bounds.height
    },
    { x: bounds.x, y: bounds.y + bounds.height }
  ].map(rotate);
  return {
    kind: "bounds",
    bounds,
    rotation,
    outline,
    vertices
  };
};

const rotateAround = (
  point: Point,
  center: Point,
  degrees: number
): Point => {
  if (degrees % 360 === 0) {
    return point;
  }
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

const adornerOutline = (
  element: LinearDrawingElement
): readonly (readonly Point[])[] => {
  switch (element.type) {
    case "connector":
      return [connectorRoutePoints(element)];
    case "dimension": {
      const points = dimensionDisplayPoints(element);
      return [
        [points.sourceStart, points.start],
        [points.start, points.end],
        [points.end, points.sourceEnd]
      ];
    }
    case "angle": {
      const display = angleDisplayGeometry(element);
      return [
        [display.vertex, display.start],
        [display.vertex, display.end],
        display.arcPoints
      ];
    }
    case "shape": {
      const points = element.geometry.points;
      const first = points[0];
      return [
        element.geometry.closed && first !== undefined
          ? [...points, first]
          : points
      ];
    }
  }
};

const vertexHandles = (
  element: VertexEditableDrawingElement
): readonly VertexHandle[] => {
  switch (element.type) {
    case "connector":
      return [
        endpoint("start", element.geometry.start.point, "Start"),
        endpoint("end", element.geometry.end.point, "End"),
        ...(element.routing === "straight" &&
        element.geometry.waypoints.length === 0
          ? connectorCurveVertexHandles(element)
          : []),
        ...element.geometry.waypoints.map((point, index) => ({
          id: `waypoint:${String(index)}`,
          point,
          role: "waypoint" as const,
          label: `Waypoint ${String(index + 1)}`
        }))
      ];
    case "dimension": {
      const points = dimensionDisplayPoints(element);
      return [
        endpoint("start", points.sourceStart, "Measured from"),
        endpoint("end", points.sourceEnd, "Measured to"),
        {
          id: "offset",
          point: midpoint(points.start, points.end),
          role: "control",
          label: "Dimension line offset"
        }
      ];
    }
    case "angle": {
      const display = angleDisplayGeometry(element);
      return [
        endpoint("vertex", display.vertex, "Vertex"),
        endpoint("start", display.start, "First ray"),
        endpoint("end", display.end, "Second ray"),
        {
          id: "radius",
          point: arcMidpoint(display),
          role: "control",
          label: "Arc radius"
        }
      ];
    }
    case "shape": {
      if (element.shape === "polyline") {
        return element.geometry.points.map((point, index) => ({
          id: `point:${String(index)}`,
          point,
          role: "waypoint" as const,
          label: `Point ${String(index + 1)}`
        }));
      }
      return scientificShapeVertexHandles(element);
    }
  }
};

export const hitVertexHandle = (
  adorner: Adorner,
  point: Point,
  tolerance: number
): VertexHandle | null => {
  let closest: VertexHandle | null = null;
  let closestDistance = tolerance;
  for (const handle of adorner.vertices) {
    const distance = Math.hypot(
      point.x - handle.point.x,
      point.y - handle.point.y
    );
    if (distance <= closestDistance) {
      closest = handle;
      closestDistance = distance;
    }
  }
  return closest;
};

/**
 * `binding` is applied only to endpoint handles: `undefined` keeps whatever the
 * endpoint already carried, `null` detaches it.
 */
export const moveVertex = (
  element: VertexEditableDrawingElement,
  handleId: string,
  point: Point,
  binding?: ElementBinding | null
): ElementGeometry | null => {
  switch (element.type) {
    case "connector": {
      if (handleId === "start" || handleId === "end") {
        return {
          ...element.geometry,
          [handleId]: rebind(element.geometry[handleId], point, binding)
        };
      }
      const curveHandle = parseConnectorCurveHandleId(handleId);
      if (
        curveHandle !== null &&
        element.routing === "straight" &&
        element.geometry.waypoints.length === 0
      ) {
        const existing = connectorCurveControlAt(
          element.geometry.curve,
          curveHandle.control
        );
        const available = availableConnectorCurveControls(
          element.geometry.curve
        );
        if (
          (curveHandle.kind === "control" && existing === undefined) ||
          (curveHandle.kind === "subdivision" &&
            !available.some((candidate) =>
              sameConnectorCurveControl(candidate, curveHandle.control)
            ))
        ) {
          return null;
        }
        return setConnectorCurveControl(
          element.geometry,
          curveHandle.control,
          connectorCurveAmplitudeFromPoint(
            element.geometry,
            curveHandle.control,
            point
          )
        );
      }
      const index = indexFrom(handleId, "waypoint");
      if (index === null || element.geometry.waypoints[index] === undefined) {
        return null;
      }
      return {
        ...element.geometry,
        waypoints: element.geometry.waypoints.map((waypoint, current) =>
          current === index ? point : waypoint
        )
      };
    }
    case "dimension": {
      if (handleId === "start" || handleId === "end") {
        return {
          ...element.geometry,
          [handleId]: rebind(element.geometry[handleId], point, binding)
        };
      }
      return handleId === "offset"
        ? { ...element.geometry, offset: offsetFromPoint(element, point) }
        : null;
    }
    case "angle": {
      if (
        handleId === "vertex" ||
        handleId === "start" ||
        handleId === "end"
      ) {
        return {
          ...element.geometry,
          [handleId]: rebind(element.geometry[handleId], point, binding)
        };
      }
      if (handleId !== "radius") {
        return null;
      }
      const vertex = element.geometry.vertex.point;
      const radius = Math.hypot(point.x - vertex.x, point.y - vertex.y);
      return radius <= 0
        ? null
        : { ...element.geometry, radius };
    }
    case "shape": {
      if (isOrdinaryShapeElement(element)) {
        const control = ordinaryShapeDirectControlsFor(element).find(
          (candidate) => candidate.id === handleId
        );
        if (control === undefined) {
          return null;
        }
        return control.geometryFromPoint(
          unrotateShapePoint(element, point)
        );
      }
      if (element.shape === "axis") {
        const local = unrotateShapePoint(element, point);
        const bounds = element.geometry.bounds;
        if (handleId === "scientific:axis-x") {
          return {
            ...element.geometry,
            bounds: {
              ...bounds,
              width: Math.max(1, local.x - bounds.x)
            }
          };
        }
        if (handleId === "scientific:axis-y") {
          const bottom = bounds.y + bounds.height;
          const height = Math.max(1, bottom - local.y);
          return {
            ...element.geometry,
            bounds: { ...bounds, y: bottom - height, height }
          };
        }
        if (handleId !== "scientific:tick-step") {
          return null;
        }
        const distance = Math.max(
          1,
          Math.min(
            bounds.width,
            local.x - bounds.x
          )
        );
        return { ...element.geometry, tickStep: distance };
      }
      if (element.shape === "wave") {
        const local = unrotateShapePoint(element, point);
        const bounds = element.geometry.bounds;
        const parameter = Math.max(
          0,
          Math.min(1, (local.x - bounds.x) / bounds.width)
        );
        if (handleId === "scientific:cycles") {
          const cycles = Math.max(
            1,
            Math.min(64, Math.round(1 / Math.max(parameter, 1 / 64)))
          );
          return { ...element.geometry, cycles };
        }
        if (handleId === "scientific:phase") {
          return {
            ...element.geometry,
            phase: normalizeDegrees(
              90 - 360 * element.geometry.cycles * parameter
            )
          };
        }
        const detailIndex = indexFrom(handleId, "scientific:detail");
        if (
          detailIndex !== null &&
          element.geometry.details[detailIndex] !== undefined
        ) {
          return {
            ...element.geometry,
            details: moveWaveDetail(element, detailIndex, local)
          };
        }
        return null;
      }
      if (element.shape === "arc") {
        const local = unrotateShapePoint(element, point);
        if (handleId === "scientific:arc-inner") {
          const bounds = element.geometry.bounds;
          const center = rectCenter(bounds);
          const normalizedX = (local.x - center.x) / (bounds.width / 2);
          const normalizedY = (local.y - center.y) / (bounds.height / 2);
          return {
            ...element.geometry,
            innerRadius: Math.max(
              0.05,
              Math.min(0.95, Math.hypot(normalizedX, normalizedY))
            )
          };
        }
        if (
          handleId !== "scientific:arc-start" &&
          handleId !== "scientific:arc-end"
        ) {
          return null;
        }
        const angle = ellipseAngleAtPoint(element, local);
        if (handleId === "scientific:arc-end") {
          return {
            ...element.geometry,
            sweepAngle: nonzeroSweep(element.geometry.startAngle, angle)
          };
        }
        const end = normalizeDegrees(
          element.geometry.startAngle + element.geometry.sweepAngle
        );
        return {
          ...element.geometry,
          startAngle: angle,
          sweepAngle: nonzeroSweep(angle, end)
        };
      }
      if (element.shape === "brace") {
        const local = unrotateShapePoint(element, point);
        const bounds = element.geometry.bounds;
        if (handleId === "scientific:brace-depth") {
          const depth =
            element.geometry.orientation === "vertical"
              ? (bounds.x + bounds.width - local.x) / bounds.width
              : (local.y - bounds.y) / bounds.height;
          return {
            ...element.geometry,
            depth: Math.max(0.05, Math.min(1, depth))
          };
        }
        if (handleId === "scientific:brace-center") {
          const center =
            element.geometry.orientation === "vertical"
              ? (local.y - bounds.y) / bounds.height
              : (local.x - bounds.x) / bounds.width;
          return {
            ...element.geometry,
            center: Math.max(0.1, Math.min(0.9, center))
          };
        }
        return null;
      }
      const index = indexFrom(handleId, "point");
      if (
        index === null ||
        element.geometry.points[index] === undefined
      ) {
        return null;
      }
      return {
        ...element.geometry,
        points: element.geometry.points.map((current, currentIndex) =>
          currentIndex === index ? point : current
        )
      };
    }
  }
};

const scientificShapeVertexHandles = (
  element: ParametricShapeElement
): readonly VertexHandle[] => {
  const bounds = element.geometry.bounds;
  const center = rectCenter(bounds);
  const rotate = (point: Point): Point =>
    rotateAround(point, center, element.geometry.rotation);
  if (isOrdinaryShapeElement(element)) {
    return ordinaryShapeDirectControlsFor(element).map((control) => ({
        id: control.id,
        point: rotate(control.point),
        role: "control",
        label: control.label
      }));
  }
  if (element.shape === "axis") {
    return [
      {
        id: "scientific:axis-x",
        point: rotate({
          x: bounds.x + bounds.width,
          y: bounds.y + bounds.height
        }),
        role: "endpoint",
        label: "X length"
      },
      {
        id: "scientific:axis-y",
        point: rotate({ x: bounds.x, y: bounds.y }),
        role: "endpoint",
        label: "Y length"
      },
      {
        id: "scientific:tick-step",
        point: rotate({
          x:
            bounds.x +
            Math.min(bounds.width, element.geometry.tickStep),
          y: bounds.y + bounds.height
        }),
        role: "control",
        label: "Tick spacing"
      }
    ];
  }
  if (element.shape === "wave") {
    const wavelengthParameter = 1 / element.geometry.cycles;
    const phaseParameter =
      positiveModulo((90 - element.geometry.phase) / 360, 1) /
      element.geometry.cycles;
    return [
      {
        id: "scientific:cycles",
        point: rotate({
          x: bounds.x + bounds.width * wavelengthParameter,
          y: getWavePointAt(element, wavelengthParameter).y
        }),
        role: "control",
        label: "Wavelength"
      },
      {
        id: "scientific:phase",
        point: rotate({
          x: bounds.x + bounds.width * phaseParameter,
          y: bounds.y + bounds.height / 2
        }),
        role: "control",
        label: "Phase"
      },
      ...element.geometry.details.map((_, index) => {
        const frequency = WAVE_DETAIL_FREQUENCIES[index];
        return {
          id: `scientific:detail:${String(index)}`,
          point: rotate(waveDetailHandlePoint(element, index)),
          role: "control" as const,
          label: `1/${String(frequency)} detail: vertical strength, horizontal shift`
        };
      })
    ];
  }
  if (element.shape === "brace") {
    const depthPoint =
      element.geometry.orientation === "vertical"
        ? {
            x: bounds.x + bounds.width * (1 - element.geometry.depth),
            y: bounds.y + bounds.height * 0.25
          }
        : {
            x: bounds.x + bounds.width * 0.25,
            y: bounds.y + bounds.height * element.geometry.depth
          };
    const centerPoint =
      element.geometry.orientation === "vertical"
        ? {
            x: bounds.x + bounds.width,
            y: bounds.y + bounds.height * element.geometry.center
          }
        : {
            x: bounds.x + bounds.width * element.geometry.center,
            y: bounds.y
          };
    return [
      {
        id: "scientific:brace-depth",
        point: rotate(depthPoint),
        role: "control",
        label: "Brace depth"
      },
      ...(element.geometry.variant === "curly"
        ? [
            {
              id: "scientific:brace-center",
              point: rotate(centerPoint),
              role: "control" as const,
              label: "Brace center"
            }
          ]
        : [])
    ];
  }
  const inner =
    element.geometry.rings > 0
      ? [
          {
            id: "scientific:arc-inner",
            point: rotate(
              ellipsePointAt(
                element,
                element.geometry.startAngle + element.geometry.sweepAngle / 2,
                element.geometry.innerRadius
              )
            ),
            role: "control" as const,
            label: "Inner arc"
          }
        ]
      : [];
  return [
    {
      id: "scientific:arc-start",
      point: rotate(ellipsePointAt(element, element.geometry.startAngle)),
      role: "endpoint",
      label: "Arc start"
    },
    {
      id: "scientific:arc-end",
      point: rotate(
        ellipsePointAt(
          element,
          element.geometry.startAngle + element.geometry.sweepAngle
        )
      ),
      role: "endpoint",
      label: "Arc end"
    },
    ...inner
  ];
};

const WAVE_DETAIL_HANDLE_REFERENCES = [0.25, 0.5, 0.75] as const;

/**
 * Each nested wave gets one handle near a stable quarter of the whole span.
 * The handle sits on that component's crest, so vertical movement has maximum
 * amplitude sensitivity; its horizontal position follows that level's shift.
 */
const waveDetailHandleParameter = (
  element: WaveShapeElement,
  index: number
): number => {
  const frequency = WAVE_DETAIL_FREQUENCIES[index];
  const detail = element.geometry.details[index];
  const reference = WAVE_DETAIL_HANDLE_REFERENCES[index];
  if (
    frequency === undefined ||
    detail === undefined ||
    reference === undefined
  ) {
    return 0.5;
  }
  const phaseTurns = element.geometry.phase / 360;
  const shiftTurns = detail.shift / 360;
  const componentTurnsAtReference =
    (element.geometry.cycles * reference + phaseTurns) * frequency -
    shiftTurns;
  const crestOccurrence = Math.round(componentTurnsAtReference - 0.25);
  return Math.max(
    0,
    Math.min(
      1,
      ((crestOccurrence + 0.25 + shiftTurns) / frequency - phaseTurns) /
        element.geometry.cycles
    )
  );
};

const waveDetailHandlePoint = (
  element: WaveShapeElement,
  index: number
): Point => getWavePointAt(element, waveDetailHandleParameter(element, index));

const moveWaveDetail = (
  element: WaveShapeElement,
  index: number,
  point: Point
): WaveShapeElement["geometry"]["details"] => {
  const current = element.geometry.details[index];
  const frequency = WAVE_DETAIL_FREQUENCIES[index];
  if (current === undefined || frequency === undefined) {
    return element.geometry.details;
  }
  const handle = waveDetailHandlePoint(element, index);
  const deltaX = point.x - handle.x;
  const deltaY = point.y - handle.y;
  const next =
    Math.abs(deltaX) > Math.abs(deltaY)
      ? {
          ...current,
          shift: normalizeSignedDegrees(
            current.shift +
              (deltaX / element.geometry.bounds.width) *
                360 *
                element.geometry.cycles *
                frequency
          )
        }
      : {
          ...current,
          amplitude: waveDetailAmplitudeFromY(element, index, point.y)
        };
  return element.geometry.details.map((detail, detailIndex) =>
    detailIndex === index ? next : detail
  );
};

const waveDetailAmplitudeFromY = (
  element: WaveShapeElement,
  index: number,
  y: number
): number => {
  const parameter = waveDetailHandleParameter(element, index);
  const current = element.geometry.details[index];
  if (current === undefined) {
    return 0;
  }
  const yAt = (amplitude: number): number =>
    getWavePointAt(
      {
        ...element,
        geometry: {
          ...element.geometry,
          details: element.geometry.details.map((detail, detailIndex) =>
            detailIndex === index ? { ...detail, amplitude } : detail
          )
        }
      },
      parameter
    ).y;
  const startY = yAt(0);
  const endY = yAt(1);
  if (Math.abs(endY - startY) < 1e-6) {
    const amplitude = element.geometry.bounds.height / 2;
    return Math.max(
      0,
      Math.min(1, current.amplitude + (handleY(element, index) - y) / amplitude)
    );
  }
  const targetY = Math.max(
    Math.min(startY, endY),
    Math.min(Math.max(startY, endY), y)
  );
  const increasesWithAmplitude = endY > startY;
  let lower = 0;
  let upper = 1;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const middle = (lower + upper) / 2;
    const middleY = yAt(middle);
    if (
      increasesWithAmplitude
        ? middleY < targetY
        : middleY > targetY
    ) {
      lower = middle;
    } else {
      upper = middle;
    }
  }
  return (lower + upper) / 2;
};

const handleY = (element: WaveShapeElement, index: number): number =>
  waveDetailHandlePoint(element, index).y;

const ellipsePointAt = (
  element: ArcShapeElement,
  angle: number,
  radius = 1
): Point => {
  const bounds = element.geometry.bounds;
  const radians = (angle * Math.PI) / 180;
  return {
    x:
      bounds.x +
      bounds.width / 2 +
      Math.cos(radians) * bounds.width * radius / 2,
    y:
      bounds.y +
      bounds.height / 2 +
      Math.sin(radians) * bounds.height * radius / 2
  };
};

const ellipseAngleAtPoint = (
  element: ArcShapeElement,
  point: Point
): number => {
  const bounds = element.geometry.bounds;
  const normalizedX =
    (point.x - (bounds.x + bounds.width / 2)) / (bounds.width / 2);
  const normalizedY =
    (point.y - (bounds.y + bounds.height / 2)) / (bounds.height / 2);
  return normalizeDegrees((Math.atan2(normalizedY, normalizedX) * 180) / Math.PI);
};

const unrotateShapePoint = (
  element: ParametricShapeElement,
  point: Point
): Point =>
  rotateAround(
    point,
    rectCenter(element.geometry.bounds),
    -element.geometry.rotation
  );

const normalizeDegrees = (degrees: number): number =>
  positiveModulo(degrees, 360);

const normalizeSignedDegrees = (degrees: number): number => {
  const normalized = positiveModulo(degrees + 180, 360) - 180;
  return Object.is(normalized, -0) ? 0 : normalized;
};

const positiveModulo = (value: number, divisor: number): number =>
  ((value % divisor) + divisor) % divisor;

const nonzeroSweep = (start: number, end: number): number => {
  const sweep = positiveModulo(end - start, 360);
  return Math.max(0.5, Math.min(359.5, sweep));
};

const connectorCurveVertexHandles = (
  element: ConnectorElement
): readonly VertexHandle[] => {
  const active = (element.geometry.curve?.controls ?? []).map((control) => ({
    id: connectorCurveHandleId("control", control),
    point: connectorCurveSampleAt(
      element.geometry,
      connectorCurveParameter(control)
    ).point,
    role: "control" as const,
    label: `Curve ${connectorCurveFraction(control)}`
  }));
  const subdivisions = availableConnectorCurveControls(
    element.geometry.curve
  ).map((control) => ({
    id: connectorCurveHandleId("subdivision", control),
    point: connectorCurveSampleAt(
      element.geometry,
      connectorCurveParameter(control)
    ).point,
    role: "subdivision" as const,
    label: `Refine curve at ${connectorCurveFraction(control)}`
  }));
  return [...active, ...subdivisions];
};

type ConnectorCurveHandle = {
  readonly kind: "control" | "subdivision";
  readonly control: ConnectorCurveControlRef;
};

const connectorCurveHandleId = (
  kind: ConnectorCurveHandle["kind"],
  control: ConnectorCurveControlRef
): string =>
  `${kind === "control" ? "curve" : "curve-insert"}:${String(control.level)}:${String(control.index)}`;

const parseConnectorCurveHandleId = (
  handleId: string
): ConnectorCurveHandle | null => {
  const parts = handleId.split(":");
  const prefix = parts[0];
  const level = Number(parts[1]);
  const index = Number(parts[2]);
  if (
    parts.length !== 3 ||
    (prefix !== "curve" && prefix !== "curve-insert") ||
    !Number.isSafeInteger(level) ||
    !Number.isSafeInteger(index) ||
    level < 1 ||
    index < 1
  ) {
    return null;
  }
  return {
    kind: prefix === "curve" ? "control" : "subdivision",
    control: { level, index }
  };
};

const connectorCurveFraction = (
  control: ConnectorCurveControlRef
): string => `${String(control.index)}/${String(2 ** control.level)}`;

const endpoint = (
  id: string,
  point: Point,
  label: string
): VertexHandle => ({ id, point, role: "endpoint", label });

const rebind = (
  current: { readonly point: Point; readonly binding?: ElementBinding },
  point: Point,
  binding: ElementBinding | null | undefined
): { readonly point: Point; readonly binding?: ElementBinding } => {
  if (binding === undefined) {
    return { ...current, point };
  }
  return binding === null ? { point } : { point, binding };
};

const indexFrom = (handleId: string, prefix: string): number | null => {
  if (!handleId.startsWith(`${prefix}:`)) {
    return null;
  }
  const index = Number.parseInt(handleId.slice(prefix.length + 1), 10);
  return Number.isSafeInteger(index) && index >= 0 ? index : null;
};

const offsetFromPoint = (element: DimensionElement, point: Point): number => {
  const start = element.geometry.start.point;
  const end = element.geometry.end.point;
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const length = Math.hypot(deltaX, deltaY);
  if (length === 0) {
    return -(point.y - start.y);
  }
  const normal = { x: -deltaY / length, y: deltaX / length };
  const center = midpoint(start, end);
  return (point.x - center.x) * normal.x + (point.y - center.y) * normal.y;
};

const arcMidpoint = (
  display: ReturnType<typeof angleDisplayGeometry>
): Point => {
  const points = display.arcPoints;
  return (
    points[Math.floor(points.length / 2)] ??
    display.arcStart
  );
};

const midpoint = (start: Point, end: Point): Point => ({
  x: (start.x + end.x) / 2,
  y: (start.y + end.y) / 2
});
