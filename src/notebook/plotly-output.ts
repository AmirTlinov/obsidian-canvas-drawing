import Plotly from "plotly.js-dist-min";
import { Widget } from "@lumino/widgets";

import type { IRenderMime } from "@jupyterlab/rendermime-interfaces";

export const PLOTLY_MIME =
  "application/vnd.plotly.v1+json" as const;

export interface PlotlyFigure {
  readonly data: readonly Readonly<Record<string, unknown>>[];
  readonly layout?: Readonly<Record<string, unknown>>;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly frames?: readonly Readonly<Record<string, unknown>>[];
}

/**
 * Plotly's vendor MIME is a declarative JSON figure, not arbitrary notebook
 * JavaScript. Decode that boundary once before the bundled renderer sees it.
 */
export function decodePlotlyFigure(value: unknown): PlotlyFigure {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError("Plotly output must contain a data array.");
  }
  if (!value.data.every(isRecord)) {
    throw new TypeError("Every Plotly trace must be an object.");
  }
  if (value.layout !== undefined && !isRecord(value.layout)) {
    throw new TypeError("Plotly layout must be an object.");
  }
  if (value.config !== undefined && !isRecord(value.config)) {
    throw new TypeError("Plotly config must be an object.");
  }
  if (
    value.frames !== undefined &&
    (!Array.isArray(value.frames) || !value.frames.every(isRecord))
  ) {
    throw new TypeError("Plotly frames must be an array of objects.");
  }

  const data = structuredClone(value.data);
  const layout =
    value.layout === undefined
      ? undefined
      : structuredClone(value.layout);
  const config =
    value.config === undefined
      ? undefined
      : structuredClone(value.config);
  const frames =
    value.frames === undefined
      ? undefined
      : structuredClone(value.frames);
  return {
    data,
    ...(layout === undefined ? {} : { layout }),
    ...(config === undefined ? {} : { config }),
    ...(frames === undefined ? {} : { frames })
  };
}

class RenderedPlotly extends Widget implements IRenderMime.IRenderer {
  private generation = 0;

  constructor() {
    super();
    this.addClass("jp-RenderedPlotly");
    this.node.classList.add("canvas-notebook-plotly");
  }

  async renderModel(model: IRenderMime.IMimeModel): Promise<void> {
    const generation = ++this.generation;
    Plotly.purge(this.node);
    const figure = decodePlotlyFigure(model.data[PLOTLY_MIME]);
    const styles = this.node.ownerDocument.defaultView?.getComputedStyle(
      this.node
    );
    const foreground =
      styles?.getPropertyValue("--text-normal").trim() || "#2e3338";
    const layout = {
      autosize: true,
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(0,0,0,0)",
      ...figure.layout,
      font: {
        color: foreground,
        ...(isRecord(figure.layout?.font)
          ? figure.layout.font
          : {})
      }
    } as Partial<Plotly.Layout>;
    const config = {
      ...figure.config,
      responsive: true,
      displaylogo: false
    } as Partial<Plotly.Config>;

    await Plotly.newPlot(
      this.node,
      figure.data as Plotly.Data[],
      layout,
      config
    );
    if (
      figure.frames !== undefined &&
      figure.frames.length > 0
    ) {
      await Plotly.addFrames(
        this.node,
        figure.frames as Array<Partial<Plotly.Frame>>
      );
    }
    if (this.isDisposed || generation !== this.generation) {
      Plotly.purge(this.node);
    }
  }

  override dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.generation += 1;
    Plotly.purge(this.node);
    super.dispose();
  }
}

export const plotlyRendererFactory: IRenderMime.IRendererFactory = {
  safe: true,
  mimeTypes: [PLOTLY_MIME],
  defaultRank: 40,
  createRenderer: () => new RenderedPlotly()
};

const isRecord = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value);
