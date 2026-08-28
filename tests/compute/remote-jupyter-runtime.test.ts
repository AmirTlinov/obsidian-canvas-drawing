import { describe, expect, it, vi } from "vitest";

import { createRemoteNotebookRuntimeHost } from "../../src/compute/remote-jupyter-runtime";

import type { ServerConnection } from "@jupyterlab/services";
import type { MobileComputeConnector } from "../../src/compute/mobile-client";

class FakeConnector {
  readonly calls: { method: string; params: unknown }[] = [];

  subscribe(): () => void {
    return () => undefined;
  }

  request<T>(method: string, params: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "jupyter.ensureServer") {
      return Promise.resolve({
        baseUrl: "http://canvas-drawing-jupyter.local/",
        rootDir: "/vault",
        ownership: "owned",
        pid: 42
      } as T);
    }
    if (method === "jupyter.http") {
      return Promise.resolve({
        status: 201,
        statusText: "Created",
        headers: { "content-type": "application/json" },
        bodyBase64: Buffer.from('{"ready":true}').toString("base64")
      } as T);
    }
    if (method === "jupyter.environment.connect") {
      return Promise.resolve({ projectRoot: "/vault/research" } as T);
    }
    throw new Error(`Unexpected request: ${method}`);
  }
}

describe("remote notebook runtime", () => {
  it("keeps the vendor serializer while replacing network transport with Mac RPC", async () => {
    const connector = new FakeConnector();
    const runtime = createRemoteNotebookRuntimeHost(
      connector as unknown as MobileComputeConnector
    );
    const server = await runtime.server.ensureServer();
    const serializer = {
      serialize: vi.fn(),
      deserialize: vi.fn()
    };
    const defaults = {
      baseUrl: "http://127.0.0.1:8888/",
      appUrl: "",
      wsUrl: "ws://127.0.0.1:8888/",
      init: {},
      token: "secret-token",
      appendToken: true,
      fetch: vi.fn(),
      Request,
      Headers,
      WebSocket: vi.fn() as unknown as typeof WebSocket,
      serializer
    } satisfies ServerConnection.ISettings;

    const settings = runtime.createServerSettings(server, defaults);
    const response = await settings.fetch(
      "http://canvas-drawing-jupyter.local/api/sessions",
      { method: "POST", body: "hello" }
    );

    expect(settings.serializer).toBe(serializer);
    expect(settings.token).toBe("");
    expect(settings.appendToken).toBe(false);
    expect(await response.json()).toEqual({ ready: true });
    expect(connector.calls.at(-1)).toEqual({
      method: "jupyter.http",
      params: {
        path: "/api/sessions",
        method: "POST",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        bodyBase64: Buffer.from("hello").toString("base64")
      }
    });
  });

  it("maps the virtual mobile vault path to the Mac-owned environment port", async () => {
    const connector = new FakeConnector();
    const runtime = createRemoteNotebookRuntimeHost(
      connector as unknown as MobileComputeConnector
    );

    await runtime.environments.connect("/vault/research/model.ipynb");

    expect(connector.calls).toContainEqual({
      method: "jupyter.environment.connect",
      params: { notebookPath: "research/model.ipynb" }
    });
  });
});
