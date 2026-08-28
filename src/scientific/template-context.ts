import type { DrawingPlane, Point } from "../core/index";

export type ScientificIdFactory = (role: string) => string;

export interface ScientificTemplateContext {
  /**
   * Stable world-coordinate reference point. Its exact semantic is documented
   * by each template (for example top-left or axis intersection).
   */
  readonly origin: Point;
  readonly idFactory: ScientificIdFactory;
  readonly plane?: DrawingPlane;
  readonly zIndex?: number;
}

export const templatePlane = (
  context: ScientificTemplateContext
): DrawingPlane => context.plane ?? "foreground";

export const templateZIndex = (
  context: ScientificTemplateContext,
  offset: number
): number => (context.zIndex ?? 0) + offset;

export const positiveTemplateNumber = (
  value: number,
  name: string
): number => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
  return value;
};

export const templateIntegerAtLeast = (
  value: number,
  minimum: number,
  name: string
): number => {
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer >= ${String(minimum)}.`);
  }
  return value;
};
