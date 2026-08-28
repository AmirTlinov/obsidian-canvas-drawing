import type {
  ConnectorCurve,
  ConnectorCurveControl,
  ConnectorGeometry
} from "./drawing-element";
import type { Point } from "./geometry";

export const MAX_CONNECTOR_CURVE_LEVEL = 20;
const CURVE_EPSILON = 1e-6;

export interface ConnectorCurveControlRef {
  readonly level: number;
  readonly index: number;
}

export interface ConnectorCurveSample {
  readonly point: Point;
  /** World-space derivative with respect to normalized chord position. */
  readonly derivative: Point;
}

export const connectorCurveParameter = (
  control: ConnectorCurveControlRef
): number => control.index / 2 ** control.level;

export const connectorCurveParent = (
  control: ConnectorCurveControlRef
): ConnectorCurveControlRef | null =>
  control.level === 1
    ? null
    : {
        level: control.level - 1,
        index: Math.floor(control.index / 4) * 2 + 1
      };

const connectorCurveChildren = (
  control: ConnectorCurveControlRef
): readonly [ConnectorCurveControlRef, ConnectorCurveControlRef] => [
  {
    level: control.level + 1,
    index: control.index * 2 - 1
  },
  {
    level: control.level + 1,
    index: control.index * 2 + 1
  }
];

export const sameConnectorCurveControl = (
  left: ConnectorCurveControlRef,
  right: ConnectorCurveControlRef
): boolean => left.level === right.level && left.index === right.index;

export const connectorCurveControlKey = (
  control: ConnectorCurveControlRef
): string => `${String(control.level)}:${String(control.index)}`;

export const connectorCurveControlAt = (
  curve: ConnectorCurve | undefined,
  control: ConnectorCurveControlRef
): ConnectorCurveControl | undefined =>
  curve?.controls.find((candidate) =>
    sameConnectorCurveControl(candidate, control)
  );

/**
 * Controls that may be introduced next. Refinement is structural: the root
 * midpoint appears first, then each materialized control reveals the two
 * midpoints of its own interval.
 */
export const availableConnectorCurveControls = (
  curve: ConnectorCurve | undefined
): readonly ConnectorCurveControlRef[] => {
  const controls = curve?.controls ?? [];
  if (controls.length === 0) {
    return [{ level: 1, index: 1 }];
  }
  const present = new Set(controls.map(connectorCurveControlKey));
  return controls.flatMap((control) =>
    control.level >= MAX_CONNECTOR_CURVE_LEVEL
      ? []
      : connectorCurveChildren(control).filter(
          (child) => !present.has(connectorCurveControlKey(child))
        )
  );
};

export const connectorCurveBreakpoints = (
  curve: ConnectorCurve
): readonly number[] => [
  0,
  ...curve.controls
    .map(connectorCurveParameter)
    .sort((left, right) => left - right),
  1
];

/**
 * The curve is a sum of compact C1 cubic bumps. A control changes only its
 * parent interval, so refining 1/4 cannot disturb the opposite half.
 */
const connectorCurveOffsetAt = (
  curve: ConnectorCurve | undefined,
  parameter: number,
  excluded?: ConnectorCurveControlRef
): { readonly value: number; readonly derivative: number } => {
  let value = 0;
  let derivative = 0;
  for (const control of curve?.controls ?? []) {
    if (
      excluded !== undefined &&
      sameConnectorCurveControl(control, excluded)
    ) {
      continue;
    }
    const basis = curveBasisAt(control, parameter);
    value += control.amplitude * basis.value;
    derivative += control.amplitude * basis.derivative;
  }
  return { value, derivative };
};

export const connectorCurveSampleAt = (
  geometry: ConnectorGeometry,
  parameter: number
): ConnectorCurveSample => {
  const start = geometry.start.point;
  const end = geometry.end.point;
  const delta = { x: end.x - start.x, y: end.y - start.y };
  const length = Math.hypot(delta.x, delta.y);
  const normal =
    length <= CURVE_EPSILON
      ? { x: 0, y: 0 }
      : { x: -delta.y / length, y: delta.x / length };
  const offset = connectorCurveOffsetAt(geometry.curve, parameter);
  return {
    point: {
      x: start.x + delta.x * parameter + normal.x * offset.value,
      y: start.y + delta.y * parameter + normal.y * offset.value
    },
    derivative: {
      x: delta.x + normal.x * offset.derivative,
      y: delta.y + normal.y * offset.derivative
    }
  };
};

export const connectorCurveAmplitudeFromPoint = (
  geometry: ConnectorGeometry,
  control: ConnectorCurveControlRef,
  point: Point
): number => {
  const start = geometry.start.point;
  const end = geometry.end.point;
  const delta = { x: end.x - start.x, y: end.y - start.y };
  const length = Math.hypot(delta.x, delta.y);
  if (length <= CURVE_EPSILON) {
    return 0;
  }
  const parameter = connectorCurveParameter(control);
  const baseline = {
    x: start.x + delta.x * parameter,
    y: start.y + delta.y * parameter
  };
  const desiredOffset =
    (point.x - baseline.x) * (-delta.y / length) +
    (point.y - baseline.y) * (delta.x / length);
  const inherited = connectorCurveOffsetAt(
    geometry.curve,
    parameter,
    control
  ).value;
  return desiredOffset - inherited;
};

export const setConnectorCurveControl = (
  geometry: ConnectorGeometry,
  control: ConnectorCurveControlRef,
  amplitude: number
): ConnectorGeometry => {
  const controls = geometry.curve?.controls ?? [];
  const existing = connectorCurveControlAt(geometry.curve, control);
  const descendants = controls.some((candidate) =>
    isConnectorCurveDescendant(candidate, control)
  );
  const remove = Math.abs(amplitude) <= CURVE_EPSILON && !descendants;
  const next = controls
    .filter((candidate) => !sameConnectorCurveControl(candidate, control))
    .concat(
      remove
        ? []
        : [
            {
              level: control.level,
              index: control.index,
              amplitude: Math.abs(amplitude) <= CURVE_EPSILON ? 0 : amplitude
            }
          ]
    )
    .sort(compareConnectorCurveControls);
  const { curve: omitted, ...straight } = geometry;
  void omitted;
  if (next.length === 0) {
    return existing === undefined ? geometry : straight;
  }
  return {
    ...straight,
    curve: { kind: "multiscale", controls: next }
  };
};

export const compareConnectorCurveControls = (
  left: ConnectorCurveControlRef,
  right: ConnectorCurveControlRef
): number => left.level - right.level || left.index - right.index;

export const isConnectorCurveDescendant = (
  candidate: ConnectorCurveControlRef,
  ancestor: ConnectorCurveControlRef
): boolean => {
  if (candidate.level <= ancestor.level) {
    return false;
  }
  let current: ConnectorCurveControlRef | null = candidate;
  while (current !== null && current.level > ancestor.level) {
    current = connectorCurveParent(current);
  }
  return current !== null && sameConnectorCurveControl(current, ancestor);
};

const curveBasisAt = (
  control: ConnectorCurveControlRef,
  parameter: number
): { readonly value: number; readonly derivative: number } => {
  const center = connectorCurveParameter(control);
  const halfWidth = 1 / 2 ** control.level;
  const left = center - halfWidth;
  const right = center + halfWidth;
  if (parameter <= left || parameter >= right) {
    return { value: 0, derivative: 0 };
  }
  const ascending = parameter <= center;
  const progress = ascending
    ? (parameter - left) / halfWidth
    : (right - parameter) / halfWidth;
  const value = progress * progress * (3 - 2 * progress);
  const slope = (6 * progress * (1 - progress)) / halfWidth;
  return { value, derivative: ascending ? slope : -slope };
};
