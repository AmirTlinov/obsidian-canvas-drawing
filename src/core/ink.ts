/**
 * Paint vocabulary shared by the document, the live scene and SVG export.
 *
 * A persisted paint value is either an ink token from this palette or a literal
 * CSS color. Tokens follow the reader's Obsidian theme, so the same drawing
 * stays legible in light and dark mode; literals are passed through untouched
 * for callers that genuinely need an absolute color.
 */

export type InkToken =
  | "ink"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "cyan"
  | "purple";

export type PaintSurface = "screen" | "export";
export type PaintRole = "stroke" | "fill";

export interface InkDefinition {
  readonly token: InkToken;
  readonly label: string;
  /** Canvas node color index this ink shares, when Obsidian defines one. */
  readonly canvasColor: number | null;
  readonly screenStroke: string;
  readonly screenFill: string;
  readonly exportStroke: string;
  readonly exportFill: string;
}

/**
 * `ink` follows body text; the six named inks are exactly the Obsidian Canvas
 * node colors, so a drawn annotation and a colored card read as one palette.
 */
export const INK_PALETTE: readonly InkDefinition[] = [
  {
    token: "ink",
    label: "Ink",
    canvasColor: null,
    screenStroke: "var(--text-normal)",
    screenFill: "rgba(var(--mono-rgb-100), 0.1)",
    exportStroke: "#222222",
    exportFill: "#2222221a"
  },
  {
    token: "red",
    label: "Red",
    canvasColor: 1,
    screenStroke:
      "var(--canvas-color-1, rgb(var(--color-red-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-1, rgb(var(--color-red-rgb))) 18%, transparent)",
    exportStroke: "#e93147",
    exportFill: "#e931472e"
  },
  {
    token: "orange",
    label: "Orange",
    canvasColor: 2,
    screenStroke:
      "var(--canvas-color-2, rgb(var(--color-orange-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-2, rgb(var(--color-orange-rgb))) 18%, transparent)",
    exportStroke: "#ec7500",
    exportFill: "#ec75002e"
  },
  {
    token: "yellow",
    label: "Yellow",
    canvasColor: 3,
    screenStroke:
      "var(--canvas-color-3, rgb(var(--color-yellow-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-3, rgb(var(--color-yellow-rgb))) 18%, transparent)",
    exportStroke: "#e0ac00",
    exportFill: "#e0ac002e"
  },
  {
    token: "green",
    label: "Green",
    canvasColor: 4,
    screenStroke:
      "var(--canvas-color-4, rgb(var(--color-green-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-4, rgb(var(--color-green-rgb))) 18%, transparent)",
    exportStroke: "#08b94e",
    exportFill: "#08b94e2e"
  },
  {
    token: "cyan",
    label: "Cyan",
    canvasColor: 5,
    screenStroke:
      "var(--canvas-color-5, rgb(var(--color-cyan-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-5, rgb(var(--color-cyan-rgb))) 18%, transparent)",
    exportStroke: "#00bfbc",
    exportFill: "#00bfbc2e"
  },
  {
    token: "purple",
    label: "Purple",
    canvasColor: 6,
    screenStroke:
      "var(--canvas-color-6, rgb(var(--color-purple-rgb)))",
    screenFill:
      "color-mix(in srgb, var(--canvas-color-6, rgb(var(--color-purple-rgb))) 18%, transparent)",
    exportStroke: "#7852ee",
    exportFill: "#7852ee2e"
  }
];

export const DEFAULT_INK: InkToken = "ink";
export const MARKER_INK: InkToken = "yellow";

const BY_TOKEN = new Map<string, InkDefinition>(
  INK_PALETTE.map((definition) => [definition.token, definition])
);

export const isInkToken = (paint: string): paint is InkToken =>
  BY_TOKEN.has(paint);

/**
 * Literal CSS colors survive unchanged, so a caller that stored `#ff0000`
 * still gets `#ff0000` on both surfaces.
 */
export const resolvePaint = (
  paint: string,
  surface: PaintSurface,
  role: PaintRole = "stroke"
): string => {
  const definition = BY_TOKEN.get(paint);
  if (definition === undefined) {
    return paint;
  }
  if (surface === "screen") {
    return role === "fill" ? definition.screenFill : definition.screenStroke;
  }
  return role === "fill" ? definition.exportFill : definition.exportStroke;
};
