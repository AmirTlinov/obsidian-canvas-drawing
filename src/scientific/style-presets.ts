import { createDefaultElementStyle } from "../core/index";

import type { ElementStyle } from "../core/index";

export const SCIENTIFIC_STYLE_PRESET_NAMES = [
  "technical",
  "construction",
  "annotation",
  "highlight"
] as const;

export type ScientificStylePresetName =
  (typeof SCIENTIFIC_STYLE_PRESET_NAMES)[number];

const freezeStyle = (style: ElementStyle): ElementStyle =>
  Object.freeze({
    ...style,
    dash: Object.freeze([...style.dash])
  });

export const SCIENTIFIC_STYLE_PRESETS: Readonly<
  Record<ScientificStylePresetName, ElementStyle>
> = Object.freeze({
  technical: freezeStyle(
    createDefaultElementStyle({
      stroke: "#1f3a5f",
      strokeWidth: 2,
      fill: null,
      opacity: 1,
      fontSize: 14
    })
  ),
  construction: freezeStyle(
    createDefaultElementStyle({
      stroke: "#64748b",
      strokeWidth: 1,
      fill: null,
      opacity: 0.65,
      dash: [6, 4],
      fontSize: 12
    })
  ),
  annotation: freezeStyle(
    createDefaultElementStyle({
      stroke: "#b45309",
      strokeWidth: 1.5,
      fill: "#fff7ed",
      opacity: 1,
      fontSize: 14
    })
  ),
  highlight: freezeStyle(
    createDefaultElementStyle({
      stroke: "#d69e00",
      strokeWidth: 18,
      fill: null,
      opacity: 0.32,
      lineCap: "round",
      lineJoin: "round",
      fontSize: 14
    })
  )
});

export const scientificStyle = (
  name: ScientificStylePresetName,
  overrides: Partial<ElementStyle> = {}
): ElementStyle =>
  createDefaultElementStyle({
    ...SCIENTIFIC_STYLE_PRESETS[name],
    ...overrides,
    dash: overrides.dash ?? SCIENTIFIC_STYLE_PRESETS[name].dash
  });
