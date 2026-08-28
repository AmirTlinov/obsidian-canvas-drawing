import { renderWorkspaceToSvg } from "../render/index";

import type { DrawingWorkspace } from "../core/index";

const MAX_RENDER_SIDE = 8_192;
const MAX_RENDER_PIXELS = 33_554_432;

export async function renderDrawingSelection(
  workspace: DrawingWorkspace,
  ids: readonly string[],
  format: "svg" | "png"
): Promise<string> {
  const svg = renderWorkspaceToSvg(workspace, {
    ids,
    padding: 16,
    ...(format === "png" ? { background: "transparent" } : {})
  });
  const dimensions = readSvgDimensions(svg);
  assertRenderBudget(dimensions);
  if (format === "svg") {
    return svg;
  }
  return svgToPngDataUrl(svg, dimensions);
}

interface RenderDimensions {
  readonly width: number;
  readonly height: number;
}

function readSvgDimensions(svg: string): RenderDimensions {
  const match = /<svg\b[^>]*\bviewBox="([^"]+)"/u.exec(svg);
  const values = match?.[1]?.trim().split(/\s+/u).map(Number);
  if (
    values === undefined ||
    values.length !== 4 ||
    values.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("Canvas Drawing export has no finite SVG viewBox.");
  }
  const width = values[2] ?? 0;
  const height = values[3] ?? 0;
  return {
    width: Math.max(1, Math.ceil(width)),
    height: Math.max(1, Math.ceil(height))
  };
}

function assertRenderBudget(dimensions: RenderDimensions): void {
  if (
    dimensions.width > MAX_RENDER_SIDE ||
    dimensions.height > MAX_RENDER_SIDE ||
    dimensions.width * dimensions.height > MAX_RENDER_PIXELS
  ) {
    throw new Error(
      `Canvas Drawing export is ${String(dimensions.width)}x${String(dimensions.height)}; select a smaller region.`
    );
  }
}

async function svgToPngDataUrl(
  svg: string,
  dimensions: RenderDimensions
): Promise<string> {
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("Canvas Drawing export has no 2D canvas context.");
    }
    context.drawImage(image, 0, 0, dimensions.width, dimensions.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error("Canvas Drawing could not decode its SVG export."));
    image.src = url;
  });
}
