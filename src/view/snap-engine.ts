import {
  getElementBounds,
  resolveWorkspaceBindings
} from "../core/index";

import type {
  DrawingWorkspace,
  Point,
  Rect
} from "../core/index";

export interface SnapTarget {
  readonly id: string;
  readonly kind: "drawing" | "native";
  readonly bounds: Rect;
}

export interface SnapGuide {
  readonly axis: "x" | "y";
  readonly value: number;
  readonly from: Point;
  readonly to: Point;
  readonly source: "grid" | "alignment";
  readonly targetId?: string;
}

export interface SnapRequest {
  readonly point: Point;
  readonly movingBounds?: Rect;
  readonly excludeIds?: readonly string[];
}

export interface SnapResult {
  readonly point: Point;
  readonly guides: readonly SnapGuide[];
}

export interface SnapEngineOptions {
  readonly gridSpacing?: number;
  readonly threshold?: number;
}

interface AxisCandidate {
  readonly axis: "x" | "y";
  readonly delta: number;
  readonly score: number;
  readonly value: number;
  readonly source: "grid" | "alignment";
  readonly target?: SnapTarget;
}

/**
 * Immutable world-coordinate snap court. A result depends only on its target
 * snapshot, request and numeric configuration; it never reads DOM or viewport.
 */
export class SnapEngine {
  private readonly targets: readonly SnapTarget[];
  private readonly gridSpacing: number;
  private readonly threshold: number;

  constructor(
    targets: readonly SnapTarget[],
    options: SnapEngineOptions = {}
  ) {
    this.gridSpacing = positive(options.gridSpacing ?? 20, "gridSpacing");
    this.threshold = nonNegative(options.threshold ?? 8, "threshold");
    this.targets = [...targets].sort(
      (left, right) =>
        left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id)
    );
  }

  snap(request: SnapRequest): SnapResult {
    const excluded = new Set(request.excludeIds ?? []);
    const activeTargets = this.targets.filter(
      (target) => !excluded.has(target.id)
    );
    const xCandidate = this.bestAxisCandidate(
      "x",
      request.point,
      request.movingBounds,
      activeTargets
    );
    const yCandidate = this.bestAxisCandidate(
      "y",
      request.point,
      request.movingBounds,
      activeTargets
    );
    const point = {
      x: request.point.x + (xCandidate?.delta ?? 0),
      y: request.point.y + (yCandidate?.delta ?? 0)
    };
    const guides = [
      xCandidate === null
        ? null
        : candidateGuide(xCandidate, point, request.movingBounds),
      yCandidate === null
        ? null
        : candidateGuide(yCandidate, point, request.movingBounds)
    ].filter((guide): guide is SnapGuide => guide !== null);
    return { point, guides };
  }

  private bestAxisCandidate(
    axis: "x" | "y",
    point: Point,
    movingBounds: Rect | undefined,
    targets: readonly SnapTarget[]
  ): AxisCandidate | null {
    const sourceValues =
      movingBounds === undefined
        ? [point[axis]]
        : axisValues(movingBounds, axis);
    let best: AxisCandidate | null = null;

    for (const sourceValue of sourceValues) {
      const gridValue =
        Math.round(sourceValue / this.gridSpacing) * this.gridSpacing;
      best = chooseCandidate(best, {
        axis,
        delta: gridValue - sourceValue,
        score: Math.abs(gridValue - sourceValue),
        value: gridValue,
        source: "grid"
      }, this.threshold);

      for (const target of targets) {
        for (const targetValue of axisValues(target.bounds, axis)) {
          best = chooseCandidate(best, {
            axis,
            delta: targetValue - sourceValue,
            score: Math.abs(targetValue - sourceValue),
            value: targetValue,
            source: "alignment",
            target
          }, this.threshold);
        }
      }
    }
    return best;
  }
}

export const snapTargetsFromWorkspace = (
  workspace: DrawingWorkspace
): readonly SnapTarget[] => {
  const resolved = resolveWorkspaceBindings(workspace);
  const drawing = resolved.elements.flatMap((element): SnapTarget[] => {
    const bounds = getElementBounds(element);
    return bounds === null
      ? []
      : [{ id: element.id, kind: "drawing", bounds }];
  });
  const native = workspace.nativeNodes.map(
    (node): SnapTarget => ({
      id: node.id,
      kind: "native",
      bounds: node.bounds
    })
  );
  return [...drawing, ...native];
};

const chooseCandidate = (
  current: AxisCandidate | null,
  candidate: AxisCandidate,
  threshold: number
): AxisCandidate | null => {
  if (candidate.score > threshold) {
    return current;
  }
  if (
    current === null ||
    candidate.score < current.score ||
    (candidate.score === current.score &&
      candidate.source === "alignment" &&
      current.source === "grid")
  ) {
    return candidate;
  }
  return current;
};

const axisValues = (bounds: Rect, axis: "x" | "y"): readonly number[] =>
  axis === "x"
    ? [bounds.x, bounds.x + bounds.width / 2, bounds.x + bounds.width]
    : [bounds.y, bounds.y + bounds.height / 2, bounds.y + bounds.height];

const candidateGuide = (
  candidate: AxisCandidate,
  point: Point,
  movingBounds: Rect | undefined
): SnapGuide => {
  const movingStart =
    candidate.axis === "x"
      ? (movingBounds?.y ?? point.y)
      : (movingBounds?.x ?? point.x);
  const movingEnd =
    candidate.axis === "x"
      ? movingStart + (movingBounds?.height ?? 0)
      : movingStart + (movingBounds?.width ?? 0);
  const targetStart =
    candidate.target === undefined
      ? movingStart - 32
      : candidate.axis === "x"
        ? candidate.target.bounds.y
        : candidate.target.bounds.x;
  const targetEnd =
    candidate.target === undefined
      ? movingEnd + 32
      : candidate.axis === "x"
        ? candidate.target.bounds.y + candidate.target.bounds.height
        : candidate.target.bounds.x + candidate.target.bounds.width;
  const start = Math.min(movingStart, targetStart) - 8;
  const end = Math.max(movingEnd, targetEnd) + 8;

  return {
    axis: candidate.axis,
    value: candidate.value,
    from:
      candidate.axis === "x"
        ? { x: candidate.value, y: start }
        : { x: start, y: candidate.value },
    to:
      candidate.axis === "x"
        ? { x: candidate.value, y: end }
        : { x: end, y: candidate.value },
    source: candidate.source,
    ...(candidate.target === undefined
      ? {}
      : { targetId: candidate.target.id })
  };
};

const positive = (value: number, name: string): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
  return value;
};

const nonNegative = (value: number, name: string): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number.`);
  }
  return value;
};
