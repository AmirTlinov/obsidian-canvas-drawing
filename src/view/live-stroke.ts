import type { StrokeElement } from "../core/index";

/**
 * The transient state of one local freehand gesture. The document accepts the
 * stroke only after `finish`; `active` exists solely for immediate rendering.
 */
export type LiveStrokeGesture =
  | {
      readonly phase: "active" | "finish";
      readonly element: StrokeElement;
    }
  | {
      readonly phase: "cancel";
      readonly id: string;
    };
