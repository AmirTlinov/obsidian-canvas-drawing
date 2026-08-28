import { describe, expect, it, vi } from "vitest";

import { ComputeRpcPeer } from "../../src/compute/rpc";

import type { ComputeDataChannel } from "../../src/compute/rpc";

class FakeChannel implements ComputeDataChannel {
  readonly readyState = "open";
  peer: FakeChannel | null = null;
  readonly messages: string[] = [];
  private readonly messageListeners = new Set<(event: { data: unknown }) => void>();
  private readonly closeListeners = new Set<() => void>();

  send(data: string): void {
    this.messages.push(data);
    for (const listener of this.peer?.messageListeners ?? []) {
      listener({ data });
    }
  }

  close(): void {
    for (const listener of this.closeListeners) {
      listener();
    }
  }

  addEventListener(
    type: "message" | "close",
    listener: ((event: { data: unknown }) => void) | (() => void)
  ): void {
    if (type === "message") {
      this.messageListeners.add(listener as (event: { data: unknown }) => void);
    } else {
      this.closeListeners.add(listener as () => void);
    }
  }

  removeEventListener(
    type: "message" | "close",
    listener: ((event: { data: unknown }) => void) | (() => void)
  ): void {
    if (type === "message") {
      this.messageListeners.delete(listener as (event: { data: unknown }) => void);
    } else {
      this.closeListeners.delete(listener as () => void);
    }
  }
}

function pair(): [FakeChannel, FakeChannel] {
  const first = new FakeChannel();
  const second = new FakeChannel();
  first.peer = second;
  second.peer = first;
  return [first, second];
}

describe("ComputeRpcPeer", () => {
  it("routes a request and response through one method owner", async () => {
    const [leftChannel, rightChannel] = pair();
    const left = new ComputeRpcPeer(leftChannel);
    const right = new ComputeRpcPeer(rightChannel);
    right.handle("sum", (value) => {
      const input = value as { left: number; right: number };
      return input.left + input.right;
    });

    await expect(
      left.request<number>("sum", { left: 20, right: 22 })
    ).resolves.toBe(42);

    left.dispose();
    right.dispose();
  });

  it("chunks a large Codex or notebook payload without changing it", async () => {
    const [leftChannel, rightChannel] = pair();
    const left = new ComputeRpcPeer(leftChannel);
    const right = new ComputeRpcPeer(rightChannel);
    right.handle("echo", (value) => value);
    const payload = "данные:".repeat(20_000);

    await expect(left.request<string>("echo", payload)).resolves.toBe(payload);
    expect(leftChannel.messages.length).toBeGreaterThan(1);

    left.dispose();
    right.dispose();
  });

  it("streams events and reports handler failures", async () => {
    const [leftChannel, rightChannel] = pair();
    const left = new ComputeRpcPeer(leftChannel);
    const right = new ComputeRpcPeer(rightChannel);
    const listener = vi.fn();
    left.subscribe("codex.notification", listener);
    right.emit("codex.notification", { method: "turn/started" });
    right.handle("fail", () => {
      throw new Error("revision mismatch");
    });

    expect(listener).toHaveBeenCalledWith({ method: "turn/started" });
    await expect(left.request("fail", null)).rejects.toThrow(
      "revision mismatch"
    );

    left.dispose();
    right.dispose();
  });

  it("rejects an unserializable request without poisoning later work", async () => {
    const [leftChannel, rightChannel] = pair();
    const left = new ComputeRpcPeer(leftChannel);
    const right = new ComputeRpcPeer(rightChannel);
    right.handle("echo", (value) => value);
    const circular: { self?: unknown } = {};
    circular.self = circular;

    await expect(left.request("echo", circular)).rejects.toThrow();
    await expect(left.request("echo", "healthy")).resolves.toBe("healthy");

    left.dispose();
    right.dispose();
  });

  it("ignores a chunk count that could allocate unbounded memory", async () => {
    const [leftChannel, rightChannel] = pair();
    const left = new ComputeRpcPeer(leftChannel);
    const right = new ComputeRpcPeer(rightChannel);
    right.handle("echo", (value) => value);

    leftChannel.send(JSON.stringify({
      channel: "canvas-drawing-compute",
      messageId: 77,
      index: 0,
      count: 1_000_000_000,
      payload: ""
    }));

    await expect(left.request("echo", "bounded")).resolves.toBe("bounded");

    left.dispose();
    right.dispose();
  });
});
