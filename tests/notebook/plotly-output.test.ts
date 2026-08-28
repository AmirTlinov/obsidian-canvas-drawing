import { describe, expect, it, vi } from "vitest";

vi.mock("plotly.js-dist-min", () => ({
  default: {
    addFrames: vi.fn(),
    newPlot: vi.fn(),
    purge: vi.fn()
  }
}));
vi.mock("@lumino/widgets", () => ({
  Widget: class {
    readonly stub = true;
  }
}));

import {
  PLOTLY_MIME,
  decodePlotlyFigure,
  plotlyRendererFactory
} from "../../src/notebook/plotly-output";

describe("Plotly output contract", () => {
  it("accepts and detaches a declarative Plotly figure", () => {
    const source = {
      data: [
        {
          type: "scatter",
          x: [0, 1, 2],
          y: [0, 1, 4]
        }
      ],
      layout: {
        title: { text: "Observed values" }
      },
      config: {
        scrollZoom: false
      },
      frames: [
        {
          name: "next",
          data: [{ y: [1, 2, 3] }]
        }
      ]
    };

    const decoded = decodePlotlyFigure(source);

    expect(decoded).toEqual(source);
    expect(decoded).not.toBe(source);
    expect(decoded.data).not.toBe(source.data);
    expect(plotlyRendererFactory).toMatchObject({
      safe: true,
      mimeTypes: [PLOTLY_MIME],
      defaultRank: 40
    });
  });

  it.each([
    null,
    {},
    { data: {} },
    { data: [null] },
    { data: [], layout: [] },
    { data: [], config: "interactive" },
    { data: [], frames: [{} , null] }
  ])("rejects a malformed figure without executing it", (value) => {
    expect(() => decodePlotlyFigure(value)).toThrow(TypeError);
  });
});
