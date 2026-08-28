import { describe, expect, it, vi } from "vitest";

import {
  CANVAS_PEER_CHANNEL_LABEL,
  CanvasPeerPublisher,
  CanvasPeerReceiver,
  CanvasPeerChannel,
  CanvasInkPublisher,
  CanvasInkReceiver,
  decodeCanvasInkFrame,
  decodeCanvasPeerFrame
} from "../../src/compute/canvas-peer";
import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE
} from "../../src/core/index";

import type {
  CanvasInkFrame,
  CanvasInkGesture,
  CanvasPeerFrame,
  CanvasPeerDataChannel
} from "../../src/compute/canvas-peer";
import type {
  KnownDrawingElement,
  ShapeElement,
  StrokeElement,
  StrokePoint
} from "../../src/core/index";

const REVISION = "fnv1a64:0123456789abcdef";
const NEXT_REVISION = "fnv1a64:fedcba9876543210";

function stroke(points: readonly StrokePoint[]): StrokeElement {
  return {
    id: "draw:pen:live-proof",
    type: "stroke",
    brush: "pen",
    plane: "foreground",
    zIndex: 3,
    style: DEFAULT_ELEMENT_STYLE,
    geometry: { kind: "stroke", points }
  };
}

function gesture(
  phase: CanvasInkGesture["phase"],
  points: readonly StrokePoint[]
): CanvasInkGesture {
  return phase === "cancel"
    ? { phase, id: "draw:pen:live-proof" }
    : { phase, element: stroke(points) };
}

function rectangle(id = "draw:shape:peer-proof"): ShapeElement {
  return {
    id,
    type: "shape",
    shape: "rectangle",
    plane: "foreground",
    zIndex: 4,
    style: DEFAULT_ELEMENT_STYLE,
    geometry: {
      kind: "shape",
      bounds: { x: 10, y: 20, width: 120, height: 80 },
      rotation: 0,
      cornerRadius: 0
    }
  };
}

describe("Canvas peer ink", () => {
  it("crosses its dedicated data channel as bounded validated JSON", () => {
    const outgoing = new FakePeerDataChannel();
    const incoming = new FakePeerDataChannel();
    outgoing.peer = incoming;
    incoming.peer = outgoing;
    const frames: CanvasPeerFrame[] = [];
    const sender = new CanvasPeerChannel(outgoing, () => undefined);
    const receiver = new CanvasPeerChannel(
      incoming,
      (frame) => frames.push(frame)
    );
    const frame: CanvasInkFrame = {
      kind: "snapshot",
      path: "Board.canvas",
      baseRevision: REVISION,
      strokeId: "draw:pen:live-proof",
      sequence: 0,
      stroke: stroke([{ x: 0, y: 0, pressure: 0.4 }])
    };

    expect(sender.send(frame)).toBe(true);
    expect(frames).toEqual([frame]);
    incoming.emit("not json");
    expect(frames).toHaveLength(1);

    outgoing.bufferedAmount = 64 * 1024 + 1;
    expect(sender.send(frame)).toBe(false);
    expect(frames).toHaveLength(1);
    sender.dispose();
    receiver.dispose();
  });

  it("drops malformed frames at the channel boundary and exposes consumer failures", () => {
    const channel = new FakePeerDataChannel();
    const receiver = new CanvasPeerChannel(channel, () => {
      throw new Error("peer consumer failed");
    });
    const frame: CanvasPeerFrame = {
      kind: "drawing-preview",
      path: "Board.canvas",
      baseRevision: REVISION,
      gestureId: "peer:drawing:consumer-proof",
      sequence: 0,
      elements: [rectangle()]
    };

    expect(() => channel.emit("not json")).not.toThrow();
    expect(() => channel.emit(JSON.stringify(frame))).toThrow(
      "peer consumer failed"
    );
    receiver.dispose();
  });

  it("streams only new points and keeps the preview until the file commit arrives", () => {
    const frames: CanvasPeerFrame[] = [];
    const changes: StrokeElement[][] = [];
    const receiver = new CanvasInkReceiver({
      onChange: (_path, strokes) => changes.push([...strokes])
    });
    const publisher = new CanvasInkPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        frames.push(frame);
        receiver.receive(frame);
        return true;
      }
    });
    const first = [{ x: 0, y: 0, pressure: 0.2 }];
    const second = [
      ...first,
      { x: 1, y: 1, pressure: 0.5 },
      { x: 2, y: 1, pressure: 0.8 }
    ];

    publisher.update(gesture("active", first));
    publisher.update(gesture("active", second));
    publisher.update(gesture("finish", second));

    expect(frames.map((frame) => frame.kind)).toEqual([
      "snapshot",
      "append",
      "finish"
    ]);
    expect(frames[1]).toMatchObject({
      kind: "append",
      from: 1,
      points: second.slice(1)
    });
    expect(frames[2]).toMatchObject({
      kind: "finish",
      stroke: { geometry: { points: second } }
    });
    expect(changes.at(-1)?.[0]?.geometry.points).toEqual(second);

    receiver.reconcile("Board.canvas", ["draw:pen:live-proof"]);
    expect(changes.at(-1)).toEqual([]);
    receiver.dispose();
  });

  it("retries a complete snapshot after transport backpressure", () => {
    const frames: CanvasInkFrame[] = [];
    let blocked = true;
    const publisher = new CanvasInkPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        if (blocked) {
          return false;
        }
        frames.push(frame);
        return true;
      }
    });
    const points = [
      { x: 0, y: 0 },
      { x: 2, y: 2 },
      { x: 4, y: 3 }
    ];

    publisher.update(gesture("active", points.slice(0, 1)));
    blocked = false;
    publisher.update(gesture("active", points));

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "snapshot",
      stroke: { geometry: { points } }
    });
  });

  it("finishes from one self-contained frame when transient deltas were missed", () => {
    const changes: StrokeElement[][] = [];
    const finished: StrokeElement[] = [];
    const receiver = new CanvasInkReceiver({
      onChange: (_path, strokes) => changes.push([...strokes]),
      onFinish: (_path, preview) => finished.push(preview)
    });
    const points = [
      { x: 0, y: 0, pressure: 0.2 },
      { x: 4, y: 3, pressure: 0.7 }
    ];

    receiver.receive({
      kind: "finish",
      path: "Board.canvas",
      baseRevision: REVISION,
      strokeId: "draw:pen:live-proof",
      sequence: 7,
      stroke: stroke(points)
    });

    expect(changes.at(-1)?.[0]).toMatchObject({ geometry: { points } });
    expect(finished).toEqual([changes.at(-1)?.[0]]);
    receiver.receive({
      kind: "finish",
      path: "Board.canvas",
      baseRevision: REVISION,
      strokeId: "draw:pen:live-proof",
      sequence: 7,
      stroke: stroke(points)
    });
    expect(finished).toHaveLength(1);
    receiver.dispose();
  });

  it("keeps the final stroke reliable when transient traffic is backpressured", () => {
    const outgoing = new FakePeerDataChannel();
    const incoming = new FakePeerDataChannel();
    outgoing.peer = incoming;
    incoming.peer = outgoing;
    outgoing.bufferedAmount = 64 * 1024 + 1;
    const frames: CanvasPeerFrame[] = [];
    const sender = new CanvasPeerChannel(outgoing, () => undefined);
    const receiver = new CanvasPeerChannel(
      incoming,
      (frame) => frames.push(frame)
    );
    const active: CanvasInkFrame = {
      kind: "snapshot",
      path: "Board.canvas",
      baseRevision: REVISION,
      strokeId: "draw:pen:live-proof",
      sequence: 0,
      stroke: stroke([{ x: 0, y: 0 }])
    };
    const finish: CanvasInkFrame = {
      ...active,
      kind: "finish",
      sequence: 1
    };

    expect(sender.send(active)).toBe(false);
    expect(sender.send(finish)).toBe(true);
    expect(frames).toEqual([finish]);
    sender.dispose();
    receiver.dispose();
  });

  it("refreshes a stationary active stroke and stops with its owner", () => {
    vi.useFakeTimers();
    try {
      const frames: CanvasInkFrame[] = [];
      const publisher = new CanvasInkPublisher({
        path: "Board.canvas",
        baseRevision: () => REVISION,
        send: (frame) => {
          frames.push(frame);
          return true;
        }
      });

      publisher.update(gesture("active", [{ x: 0, y: 0 }]));
      vi.advanceTimersByTime(2_000);

      expect(frames.map((frame) => [frame.kind, frame.sequence])).toEqual([
        ["snapshot", 0],
        ["snapshot", 1]
      ]);
      publisher.dispose();
      vi.advanceTimersByTime(4_000);
      expect(frames.map((frame) => frame.kind)).toEqual([
        "snapshot",
        "snapshot",
        "cancel"
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes a cancelled transient stroke without touching the document", () => {
    const changes: StrokeElement[][] = [];
    const receiver = new CanvasInkReceiver({
      onChange: (_path, strokes) => changes.push([...strokes])
    });
    const publisher = new CanvasInkPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        receiver.receive(frame);
        return true;
      }
    });

    publisher.update(gesture("active", [{ x: 0, y: 0 }]));
    publisher.update(gesture("cancel", []));

    expect(changes).toHaveLength(2);
    expect(changes.at(-1)).toEqual([]);
    receiver.dispose();
  });

  it("validates the channel frame before rendering it", () => {
    expect(CANVAS_PEER_CHANNEL_LABEL).toBe("canvas-drawing-peer");
    expect(() => decodeCanvasInkFrame({
      kind: "snapshot",
      path: "../Board.canvas",
      baseRevision: REVISION,
      sequence: 0,
      stroke: stroke([{ x: 0, y: 0 }])
    })).toThrow("outside the vault contract");
    expect(() => decodeCanvasInkFrame({
      kind: "snapshot",
      path: "Board.canvas",
      baseRevision: REVISION,
      sequence: 0,
      stroke: {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: []
      }
    })).toThrow();
  });
});

describe("Canvas peer interaction channel", () => {
  it("projects a whole drawing gesture and hands its final transaction to CanvasSession", () => {
    const frames: CanvasPeerFrame[] = [];
    const previews: KnownDrawingElement[][] = [];
    const transactions: string[] = [];
    const receiver = new CanvasPeerReceiver({
      onDrawingPreview: (_path, elements) => previews.push([...elements]),
      onDrawingTransaction: (_path, transaction) => {
        transactions.push(transaction.transactionId);
      }
    });
    const publisher = new CanvasPeerPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        frames.push(frame);
        receiver.receive(frame);
        return true;
      }
    });
    const element = rectangle();
    const transaction = {
      baseRevision: REVISION,
      transactionId: "human:peer-shape-proof",
      operations: [{ type: "create_shape" as const, element }]
    };

    publisher.updateDrawingPreview([element]);
    expect(previews.at(-1)).toEqual([element]);
    expect(publisher.publishTransaction(transaction, NEXT_REVISION)).toBe(true);

    expect(frames.map((frame) => frame.kind)).toEqual([
      "drawing-preview",
      "drawing-transaction"
    ]);
    expect(previews.at(-1)).toEqual([]);
    expect(transactions).toEqual(["human:peer-shape-proof"]);
    publisher.dispose();
    receiver.dispose();
  });

  it("restores native preview before handing one self-contained commit to its owner", () => {
    const previews: (readonly { readonly id: string }[] | null)[] = [];
    const commits: string[] = [];
    const receiver = new CanvasPeerReceiver({
      onDrawingPreview: () => undefined,
      onNativePreview: (_path, nodes) => previews.push(nodes),
      onNativeCommit: (_path, frame) => commits.push(frame.revision)
    });
    const publisher = new CanvasPeerPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        receiver.receive(frame);
        return true;
      }
    });
    const nodes = [{
      id: "node-a",
      bounds: { x: 40, y: 60, width: 320, height: 220 }
    }];

    publisher.previewNative(REVISION, nodes);
    expect(previews.at(-1)).toEqual(nodes);
    expect(publisher.commitNative(REVISION, NEXT_REVISION, nodes)).toBe(true);

    expect(previews.at(-1)).toBeNull();
    expect(commits).toEqual([NEXT_REVISION]);
    publisher.dispose();
    receiver.dispose();
  });

  it("ends a native gesture at its original bounds as a preview cancellation", () => {
    const frames: CanvasPeerFrame[] = [];
    const previews: (readonly { readonly id: string }[] | null)[] = [];
    const commits: string[] = [];
    const receiver = new CanvasPeerReceiver({
      onDrawingPreview: () => undefined,
      onNativePreview: (_path, nodes) => previews.push(nodes),
      onNativeCommit: (_path, frame) => commits.push(frame.revision)
    });
    const publisher = new CanvasPeerPublisher({
      path: "Board.canvas",
      baseRevision: () => REVISION,
      send: (frame) => {
        frames.push(frame);
        receiver.receive(frame);
        return true;
      }
    });
    const nodes = [{
      id: "node-a",
      bounds: { x: 40, y: 60, width: 320, height: 220 }
    }];

    publisher.previewNative(REVISION, nodes);
    expect(publisher.commitNative(REVISION, REVISION, [])).toBe(true);

    expect(frames.map((frame) => frame.kind)).toEqual([
      "native-preview",
      "native-preview-cancel"
    ]);
    expect(previews.at(-1)).toBeNull();
    expect(commits).toEqual([]);
    publisher.dispose();
    receiver.dispose();
  });

  it("keeps stationary drawing and native previews alive only while their gestures exist", () => {
    vi.useFakeTimers();
    try {
      const frames: CanvasPeerFrame[] = [];
      const drawingPreviews: KnownDrawingElement[][] = [];
      const nativePreviews: (readonly { readonly id: string }[] | null)[] = [];
      const receiver = new CanvasPeerReceiver({
        onDrawingPreview: (_path, elements) => {
          drawingPreviews.push([...elements]);
        },
        onNativePreview: (_path, nodes) => nativePreviews.push(nodes)
      });
      const publisher = new CanvasPeerPublisher({
        path: "Board.canvas",
        baseRevision: () => REVISION,
        send: (frame) => {
          frames.push(frame);
          receiver.receive(frame);
          return true;
        }
      });
      const nodes = [{
        id: "node-a",
        bounds: { x: 40, y: 60, width: 320, height: 220 }
      }];

      publisher.updateDrawingPreview([rectangle()]);
      publisher.previewNative(REVISION, nodes);
      vi.advanceTimersByTime(5_500);

      expect(drawingPreviews.at(-1)).toEqual([rectangle()]);
      expect(nativePreviews.at(-1)).toEqual(nodes);
      expect(
        frames.filter((frame) => frame.kind === "drawing-preview")
          .map((frame) => frame.sequence)
      ).toEqual([0, 1, 2]);
      expect(
        frames.filter((frame) => frame.kind === "native-preview")
          .map((frame) => frame.sequence)
      ).toEqual([0, 1, 2]);

      publisher.updateDrawingPreview(null);
      expect(publisher.commitNative(REVISION, NEXT_REVISION, nodes)).toBe(true);
      const completedFrameCount = frames.length;
      vi.advanceTimersByTime(4_000);

      expect(frames).toHaveLength(completedFrameCount);
      expect(drawingPreviews.at(-1)).toEqual([]);
      expect(nativePreviews.at(-1)).toBeNull();
      publisher.dispose();
      receiver.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops replaceable previews under backpressure but keeps final actions", () => {
    const outgoing = new FakePeerDataChannel();
    const incoming = new FakePeerDataChannel();
    outgoing.peer = incoming;
    incoming.peer = outgoing;
    outgoing.bufferedAmount = 64 * 1024 + 1;
    const received: CanvasPeerFrame[] = [];
    const sender = new CanvasPeerChannel(outgoing, () => undefined);
    const receiver = new CanvasPeerChannel(incoming, (frame) => {
      received.push(frame);
    });
    const preview: CanvasPeerFrame = {
      kind: "drawing-preview",
      path: "Board.canvas",
      baseRevision: REVISION,
      gestureId: "peer:drawing:backpressure",
      sequence: 0,
      elements: [rectangle()]
    };
    const finalFrame: CanvasPeerFrame = {
      kind: "drawing-transaction",
      path: "Board.canvas",
      gestureId: "peer:drawing:backpressure",
      sequence: 1,
      transaction: {
        baseRevision: REVISION,
        transactionId: "human:backpressure-proof",
        operations: [{ type: "create_shape", element: rectangle() }]
      },
      revision: NEXT_REVISION
    };

    expect(sender.send(preview)).toBe(false);
    expect(sender.send(finalFrame)).toBe(true);
    expect(received).toEqual([finalFrame]);
    sender.dispose();
    receiver.dispose();
  });

  it("retries the latest presence after a peer channel reconnects", () => {
    vi.useFakeTimers();
    try {
      let connected = false;
      const frames: CanvasPeerFrame[] = [];
      const publisher = new CanvasPeerPublisher({
        path: "Board.canvas",
        baseRevision: () => REVISION,
        send: (frame) => {
          if (!connected) {
            return false;
          }
          frames.push(frame);
          return true;
        }
      });

      publisher.publishPresence(
        {
          x: -20,
          y: 40,
          zoom: -0.5
        },
        ["draw:selected"],
        { nodeIds: [], edgeIds: [] }
      );
      expect(frames).toEqual([]);

      connected = true;
      vi.advanceTimersByTime(1_000);

      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({
        kind: "presence",
        heartbeat: true,
        drawingSelection: ["draw:selected"]
      });
      publisher.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes only the active presence while its peer is alive", () => {
    let now = 1_000;
    const receiver = new CanvasPeerReceiver({
      onDrawingPreview: () => undefined,
      expiryMs: 100,
      now: () => now
    });
    const frame: CanvasPeerFrame = {
      kind: "presence",
      path: "Board.canvas",
      presenceId: "peer:presence:alive",
      sequence: 0,
      heartbeat: false,
      viewport: {
        x: -20,
        y: 40,
        zoom: -0.5
      },
      drawingSelection: ["draw:selected"],
      nativeSelection: { nodeIds: [], edgeIds: [] }
    };

    receiver.receive(frame);
    expect(receiver.presence("Board.canvas")).toEqual(frame);

    now += 100;
    expect(receiver.presence("Board.canvas")).toBeNull();
    receiver.dispose();
  });

  it("strictly validates generic geometry, operations and presence", () => {
    expect(() => decodeCanvasPeerFrame({
      kind: "native-preview",
      path: "Board.canvas",
      baseRevision: REVISION,
      gestureId: "peer:native:invalid",
      sequence: 0,
      nodes: [{
        id: "node-a",
        bounds: { x: 0, y: 0, width: -1, height: 20 }
      }]
    })).toThrow("size is invalid");
    expect(() => decodeCanvasPeerFrame({
      kind: "drawing-transaction",
      path: "Board.canvas",
      gestureId: null,
      sequence: 0,
      transaction: {
        baseRevision: REVISION,
        transactionId: "human:invalid",
        operations: [{ type: "invent_owner" }]
      },
      revision: NEXT_REVISION
    })).toThrow("operation type is invalid");
    expect(() => decodeCanvasPeerFrame({
      kind: "presence",
      path: "Board.canvas",
      presenceId: "peer:presence:invalid",
      sequence: 0,
      heartbeat: false,
      viewport: {
        x: 0,
        y: 0,
        zoom: 1
      },
      drawingSelection: ["draw:a", "draw:a"],
      nativeSelection: { nodeIds: [], edgeIds: [] }
    })).toThrow("ids must be unique");
  });
});

class FakePeerDataChannel implements CanvasPeerDataChannel {
  readyState = "open";
  bufferedAmount = 0;
  peer: FakePeerDataChannel | null = null;
  private readonly listeners = new Set<
    (event: { readonly data: unknown }) => void
  >();

  send(data: string): void {
    this.peer?.emit(data);
  }

  close(): void {
    this.readyState = "closed";
  }

  addEventListener(
    _type: "message",
    listener: (event: { readonly data: unknown }) => void
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: "message",
    listener: (event: { readonly data: unknown }) => void
  ): void {
    this.listeners.delete(listener);
  }

  emit(data: unknown): void {
    for (const listener of this.listeners) {
      listener({ data });
    }
  }
}
