import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import {
  CANVAS_WEB_BRIDGE_CHANNEL,
  CanvasWebRouteBroker,
  CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
  type CanvasWebNodeBridge,
  type CanvasWebRuntimeAddress
} from "../../src/web-embed/web-embed-broker";
import type {
  CanvasHost,
  NativeCanvasEdgeData
} from "../../src/host/index";
import type { JsonValue } from "../../src/core/drawing-element";

describe("CanvasWebRouteBroker", () => {
  it("fans out state, carries reverse events and replays state after hot reload", () => {
    const harness = createBrokerHarness([
      routeEdge("controls-chart", "controls", "chart", [
        route("from", "selection", "to", "filter", "state"),
        route("to", "hover", "from", "preview", "event")
      ]),
      routeEdge("controls-story", "controls", "story", [
        route("from", "selection", "to", "focus", "state")
      ])
    ]);
    const controls = harness.open("controls");
    const chart = harness.open("chart");
    const story = harness.open("story");
    harness.ready(controls);
    harness.ready(chart);
    harness.ready(story);
    controls.post.mockClear();
    chart.post.mockClear();
    story.post.mockClear();

    harness.emit(controls, "selection", { order: 4 });
    expect(deliveries(chart)).toMatchObject([
      {
        port: "filter",
        delivery: "state",
        source: { nodeId: "controls", port: "selection" },
        json: '{"order":4}'
      }
    ]);
    expect(deliveries(story)).toMatchObject([
      {
        port: "focus",
        delivery: "state",
        source: { nodeId: "controls", port: "selection" },
        json: '{"order":4}'
      }
    ]);

    harness.emit(chart, "hover", { frame: 12 });
    expect(deliveries(controls)).toMatchObject([
      {
        port: "preview",
        delivery: "event",
        source: { nodeId: "chart", port: "hover" },
        json: '{"frame":12}'
      }
    ]);

    chart.post.mockClear();
    const previousToken = chart.address.token;
    chart.address = chart.bridge.beginDocument();
    harness.message(chart, {
      kind: "ready",
      token: previousToken
    });
    expect(chart.post).not.toHaveBeenCalled();
    harness.ready(chart);
    expect(deliveries(chart)).toMatchObject([
      {
        port: "filter",
        delivery: "state",
        json: '{"order":4}'
      }
    ]);

    controls.post.mockClear();
    controls.address = controls.bridge.beginDocument();
    harness.ready(controls);
    expect(deliveries(controls)).toEqual([]);

    harness.dispose();
  });

  it("adopts changed native topology and rejects other windows or tokens", () => {
    const edge = routeEdge("controls-chart", "controls", "chart", [
      route("from", "selection", "to", "filter", "state")
    ]);
    const harness = createBrokerHarness([edge]);
    const controls = harness.open("controls");
    const chart = harness.open("chart");
    harness.ready(controls);
    harness.ready(chart);
    chart.post.mockClear();

    harness.message(controls, {
      kind: "emit",
      port: "selection",
      json: "true",
      token: "wrong-token"
    });
    harness.message(controls, {
      kind: "emit",
      port: "selection",
      json: "1e400"
    });
    expect(chart.post).not.toHaveBeenCalled();

    harness.emit(controls, "selection", true);
    expect(deliveries(chart)).toHaveLength(1);
    chart.post.mockClear();
    harness.setEdges([]);
    expect(withdrawals(chart)).toHaveLength(1);
    chart.post.mockClear();
    harness.emit(controls, "selection", false);
    expect(chart.post).not.toHaveBeenCalled();

    harness.dispose();
  });

  it("withdraws and replays state when the same native edge is rewired", () => {
    const routeDocument = [
      route("from", "selection", "to", "filter", "state")
    ];
    const harness = createBrokerHarness([
      routeEdge("controls-target", "controls", "chart", routeDocument)
    ]);
    const controls = harness.open("controls");
    const chart = harness.open("chart");
    const story = harness.open("story");
    harness.ready(controls);
    harness.ready(chart);
    harness.ready(story);
    harness.emit(controls, "selection", { order: 4 });
    const previousRouteId = String(deliveries(chart)[0]?.routeId);
    chart.post.mockClear();
    story.post.mockClear();

    harness.setEdges([
      routeEdge("controls-target", "controls", "story", routeDocument)
    ]);

    expect(withdrawals(chart)).toEqual([
      expect.objectContaining({ routeId: previousRouteId })
    ]);
    expect(deliveries(story)).toMatchObject([
      {
        port: "filter",
        delivery: "state",
        source: { nodeId: "controls", port: "selection" },
        json: '{"order":4}'
      }
    ]);
    expect(deliveries(story)[0]?.routeId).not.toBe(previousRouteId);

    harness.dispose();
  });
});

interface OpenNode {
  readonly nodeId: string;
  readonly bridge: CanvasWebNodeBridge;
  readonly frame: HTMLIFrameElement;
  readonly post: ReturnType<
    typeof vi.fn<(message: unknown, targetOrigin: string) => void>
  >;
  address: CanvasWebRuntimeAddress;
}

function createBrokerHarness(initialEdges: readonly NativeCanvasEdgeData[]) {
  let edges = initialEdges;
  const host = {
    listNativeEdgeData: () => edges
  } as unknown as CanvasHost;
  const broker = new CanvasWebRouteBroker(host);
  const dom = new JSDOM("<!doctype html><body></body>");

  return {
    open(nodeId: string): OpenNode {
      const frame = dom.window.document.createElement("iframe");
      dom.window.document.body.append(frame);
      const contentWindow = frame.contentWindow;
      if (contentWindow === null) {
        throw new Error("Expected iframe window.");
      }
      const post = vi.fn<(message: unknown, targetOrigin: string) => void>();
      Object.defineProperty(contentWindow, "postMessage", {
        value: post,
        configurable: true
      });
      const bridge = broker.openNode(nodeId);
      bridge.attach(frame);
      return {
        nodeId,
        bridge,
        frame,
        post,
        address: bridge.beginDocument()
      };
    },
    ready(node: OpenNode): void {
      this.message(node, { kind: "ready" });
    },
    emit(node: OpenNode, port: string, value: unknown): void {
      this.message(node, {
        kind: "emit",
        port,
        json: JSON.stringify(value)
      });
    },
    message(
      node: OpenNode,
      value: {
        readonly kind: "ready" | "emit";
        readonly port?: string;
        readonly json?: string;
        readonly token?: string;
      }
    ): void {
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          source: node.frame.contentWindow,
          data: {
            channel: CANVAS_WEB_BRIDGE_CHANNEL,
            schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
            nodeId: node.nodeId,
            token: value.token ?? node.address.token,
            kind: value.kind,
            ...(value.port === undefined ? {} : { port: value.port }),
            ...(value.json === undefined ? {} : { json: value.json })
          }
        })
      );
    },
    setEdges(next: readonly NativeCanvasEdgeData[]): void {
      edges = next;
      broker.reconcile();
    },
    dispose(): void {
      broker.dispose();
      dom.window.close();
    }
  };
}

function routeEdge(
  id: string,
  fromNode: string,
  toNode: string,
  routes: readonly JsonValue[]
): NativeCanvasEdgeData {
  return {
    id,
    fromNode,
    toNode,
    data: {
      id,
      fromNode,
      toNode,
      "canvas-web": { schema: 1, routes }
    }
  };
}

function route(
  sourceEnd: "from" | "to",
  sourcePort: string,
  targetEnd: "from" | "to",
  targetPort: string,
  delivery: "event" | "state"
) {
  return {
    source: { end: sourceEnd, port: sourcePort },
    target: { end: targetEnd, port: targetPort },
    delivery
  };
}

function deliveries(node: OpenNode): Record<string, unknown>[] {
  return messages(node).filter((message) => message.kind === "deliver");
}

function withdrawals(node: OpenNode): Record<string, unknown>[] {
  return messages(node).filter((message) => message.kind === "withdraw");
}

function messages(node: OpenNode): Record<string, unknown>[] {
  return node.post.mock.calls.flatMap((call) => {
    const message: unknown = call[0];
    return typeof message === "object" && message !== null
      ? [message as Record<string, unknown>]
      : [];
  });
}
