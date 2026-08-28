import { describe, expect, it } from "vitest";

import {
  decodeCanvasWebEdgeDocument,
  resolveCanvasWebEdgeRoutes
} from "../../src/web-embed/web-embed-route";
import type { NativeCanvasEdgeData } from "../../src/host/index";

describe("canvas-web native edge routes", () => {
  it("resolves forward and reverse named ports without reading edge labels", () => {
    const edge = edgeData({
      schema: 1,
      routes: [
        {
          source: { end: "from", port: "selection" },
          target: { end: "to", port: "filter" },
          delivery: "state"
        },
        {
          source: { end: "to", port: "hover" },
          target: { end: "from", port: "preview" }
        }
      ]
    });

    expect(resolveCanvasWebEdgeRoutes(edge)).toMatchObject([
      {
        edgeId: "edge-controls-chart",
        sourceNodeId: "controls",
        sourcePort: "selection",
        targetNodeId: "chart",
        targetPort: "filter",
        delivery: "state"
      },
      {
        edgeId: "edge-controls-chart",
        sourceNodeId: "chart",
        sourcePort: "hover",
        targetNodeId: "controls",
        targetPort: "preview",
        delivery: "event"
      }
    ]);
  });

  it("rejects routes that do not cross the native edge or repeat a path", () => {
    expect(() =>
      decodeCanvasWebEdgeDocument({
        schema: 1,
        routes: [
          {
            source: { end: "from", port: "selection" },
            target: { end: "from", port: "filter" }
          }
        ]
      })
    ).toThrow("must travel between");

    expect(() =>
      decodeCanvasWebEdgeDocument({
        schema: 1,
        routes: [
          {
            source: { end: "from", port: "selection" },
            target: { end: "to", port: "filter" }
          },
          {
            source: { end: "from", port: "selection" },
            target: { end: "to", port: "filter" },
            delivery: "state"
          }
        ]
      })
    ).toThrow("must not repeat");
  });
});

function edgeData(extension: NativeCanvasEdgeData["data"][string]): NativeCanvasEdgeData {
  return {
    id: "edge-controls-chart",
    fromNode: "controls",
    toNode: "chart",
    data: {
      id: "edge-controls-chart",
      fromNode: "controls",
      toNode: "chart",
      label: "semantic only",
      "canvas-web": extension
    }
  };
}
