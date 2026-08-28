import { describe, expect, it, vi } from "vitest";

import { MacJupyterProxy } from "../../src/compute/mac-jupyter-proxy";

import type { NotebookRuntimeHost } from "../../src/notebook/runtime-host";
import type { ComputeRpcPeer } from "../../src/compute/rpc";

describe("MacJupyterProxy", () => {
  it("calls the browser fetch port with its required receiver", async () => {
    const handlers = new Map<
      string,
      (params: unknown) => unknown
    >();
    const rpc = {
      handle: vi.fn((method: string, handler: (params: unknown) => unknown) => {
        handlers.set(method, handler);
        return () => handlers.delete(method);
      }),
      emit: vi.fn()
    } as unknown as ComputeRpcPeer;
    const fetchPort = vi.fn(function (this: unknown) {
      expect(this).toBeNull();
      return Promise.resolve(new Response("ready", { status: 200 }));
    });
    const runtime = {
      server: {
        ensureServer: () => Promise.resolve({
          identity: {
            baseUrl: "http://127.0.0.1:8888/",
            rootDir: "/vault",
            ownership: "owned" as const
          },
          authorizationToken: () => "secret"
        }),
        dispose: () => Promise.resolve()
      },
      createServerSettings: (_server: unknown, defaults: unknown) => ({
        ...(defaults as object),
        fetch: fetchPort
      })
    } as unknown as NotebookRuntimeHost;
    const proxy = new MacJupyterProxy(rpc, runtime);
    const request = handlers.get("jupyter.http");

    await expect(request?.({
      path: "/api/status",
      method: "GET",
      headers: {},
      bodyBase64: null
    })).resolves.toMatchObject({
      status: 200,
      bodyBase64: "cmVhZHk="
    });
    expect(fetchPort).toHaveBeenCalledOnce();

    proxy.dispose();
  });

  it("closes tunneled sockets with a browser-callable normal close code", async () => {
    const handlers = new Map<string, (params: unknown) => unknown>();
    const rpc = {
      handle: vi.fn((method: string, handler: (params: unknown) => unknown) => {
        handlers.set(method, handler);
        return () => handlers.delete(method);
      }),
      emit: vi.fn()
    } as unknown as ComputeRpcPeer;
    const close = vi.fn((code?: number) => {
      if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
        throw new DOMException("The close code is not callable by browser code.", "InvalidAccessError");
      }
    });
    class FakeSocket extends EventTarget {
      static readonly OPEN = 1;
      binaryType = "blob";
      protocol = "";
      readyState = FakeSocket.OPEN;
      close = close;
      send = vi.fn();

      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
    }
    const runtime = {
      server: {
        ensureServer: () => Promise.resolve({
          identity: {
            baseUrl: "http://127.0.0.1:8888/",
            rootDir: "/vault",
            ownership: "owned" as const
          },
          authorizationToken: () => "secret"
        })
      },
      createServerSettings: (_server: unknown, defaults: unknown) => ({
        ...(defaults as object),
        WebSocket: FakeSocket,
        token: "secret"
      })
    } as unknown as NotebookRuntimeHost;
    const proxy = new MacJupyterProxy(rpc, runtime);

    await handlers.get("jupyter.ws.open")?.({
      path: "/api/kernels/kernel-1/channels",
      protocols: []
    });
    expect(() => proxy.dispose()).not.toThrow();
    expect(close).toHaveBeenCalledWith(1000, "Mac compute session closed");
  });

  it("stops forwarding socket events after its compute session is disposed", async () => {
    const handlers = new Map<string, (params: unknown) => unknown>();
    const emit = vi.fn();
    const rpc = {
      handle: vi.fn((method: string, handler: (params: unknown) => unknown) => {
        handlers.set(method, handler);
        return () => handlers.delete(method);
      }),
      emit
    } as unknown as ComputeRpcPeer;
    const sockets: FakeSocket[] = [];
    class FakeSocket extends EventTarget {
      static readonly OPEN = 1;
      binaryType = "blob";
      protocol = "";
      readyState = FakeSocket.OPEN;

      constructor() {
        super();
        sockets.push(this);
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }

      close(): void {}
      send(): void {}
    }
    const runtime = {
      server: {
        ensureServer: () => Promise.resolve({
          identity: {
            baseUrl: "http://127.0.0.1:8888/",
            rootDir: "/vault",
            ownership: "owned" as const
          },
          authorizationToken: () => "secret"
        })
      },
      createServerSettings: (_server: unknown, defaults: unknown) => ({
        ...(defaults as object),
        WebSocket: FakeSocket,
        token: "secret"
      })
    } as unknown as NotebookRuntimeHost;
    const proxy = new MacJupyterProxy(rpc, runtime);

    await handlers.get("jupyter.ws.open")?.({
      path: "/api/kernels/kernel-1/channels",
      protocols: []
    });
    emit.mockClear();
    proxy.dispose();
    const socket = sockets[0];
    if (socket === undefined) {
      throw new Error("The proxy did not create its managed socket.");
    }
    socket.dispatchEvent(new MessageEvent("message", { data: "late" }));
    socket.dispatchEvent(new Event("error"));
    const closeEvent = new Event("close");
    Object.defineProperties(closeEvent, {
      code: { value: 1000 },
      reason: { value: "closed" },
      wasClean: { value: true }
    });
    socket.dispatchEvent(closeEvent);
    await Promise.resolve();

    expect(emit).not.toHaveBeenCalled();
  });
});
