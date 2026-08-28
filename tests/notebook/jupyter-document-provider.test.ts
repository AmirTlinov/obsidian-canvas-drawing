import { describe, expect, it, vi } from "vitest";
import { ServerConnection } from "@jupyterlab/services";
import { YNotebook } from "@jupyter/ydoc";

import { JupyterDocumentProvider } from "../../src/notebook/jupyter-document-provider";

import type { NotebookProviderStatus } from "../../src/notebook/notebook-session";

const transport = vi.hoisted(() => {
  type Listener = (...args: readonly unknown[]) => void;
  type MessageListener = (event: MessageEvent) => void;
  const listeners = new Map<string, Set<Listener>>();
  const messageListeners = new Set<MessageListener>();
  return {
    url: null as string | null,
    room: null as string | null,
    document: null as unknown,
    options: null as Record<string, unknown> | null,
    instances: 0,
    sent: [] as Uint8Array[],
    destroyed: vi.fn(),
    on: (name: string, listener: Listener): void => {
      const named = listeners.get(name) ?? new Set<Listener>();
      named.add(listener);
      listeners.set(name, named);
    },
    off: (name: string, listener: Listener): void => {
      listeners.get(name)?.delete(listener);
    },
    emit: (name: string, ...args: readonly unknown[]): void => {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
    addMessageListener: (listener: MessageListener): void => {
      messageListeners.add(listener);
    },
    removeMessageListener: (listener: MessageListener): void => {
      messageListeners.delete(listener);
    },
    emitMessage: (data: ArrayBuffer): void => {
      for (const listener of messageListeners) {
        listener({ data } as MessageEvent);
      }
    },
    reset(): void {
      listeners.clear();
      messageListeners.clear();
      this.url = null;
      this.room = null;
      this.document = null;
      this.options = null;
      this.instances = 0;
      this.sent.length = 0;
      this.destroyed.mockClear();
    }
  };
});

vi.mock("y-websocket", () => ({
  WebsocketProvider: class {
    readonly ws = {
      readyState: 1,
      addEventListener: (
        name: string,
        listener: (event: MessageEvent) => void
      ): void => {
        if (name === "message") {
          transport.addMessageListener(listener);
        }
      },
      removeEventListener: (
        name: string,
        listener: (event: MessageEvent) => void
      ): void => {
        if (name === "message") {
          transport.removeMessageListener(listener);
        }
      },
      send: (data: ArrayBufferLike | Blob | ArrayBufferView): void => {
        if (data instanceof Uint8Array) {
          transport.sent.push(data);
        }
      }
    };

    constructor(
      url: string,
      room: string,
      document: unknown,
      options: Record<string, unknown>
    ) {
      transport.instances += 1;
      transport.url = url;
      transport.room = room;
      transport.document = document;
      transport.options = options;
    }

    on(name: string, listener: (...args: readonly unknown[]) => void): void {
      transport.on(name, listener);
    }

    off(name: string, listener: (...args: readonly unknown[]) => void): void {
      transport.off(name, listener);
    }

    destroy(): void {
      transport.destroyed();
    }
  }
}));

describe("JupyterDocumentProvider", () => {
  it("fails readiness instead of hanging when collaboration never synchronizes", async () => {
    transport.reset();
    const model = new YNotebook();
    const fetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            format: "json",
            type: "notebook",
            fileId: "file-timeout",
            sessionId: "session-timeout"
          }),
          { status: 200 }
        )
      )
    );
    const provider = new JupyterDocumentProvider({
      serverSettings: ServerConnection.makeSettings({
        baseUrl: "http://127.0.0.1:8888/",
        wsUrl: "ws://127.0.0.1:8888/",
        token: "secret",
        appendToken: true,
        fetch
      }),
      connectTimeoutMs: 10
    });
    const connection = provider.connect("Research/Timeout.ipynb", model);

    await expect(connection.ready).rejects.toThrow(
      "collaboration did not become ready in time"
    );
    connection.dispose();

    expect(transport.destroyed).toHaveBeenCalledOnce();
    provider.dispose();
    model.dispose();
  });

  it("reconnects a transient document socket before saving", async () => {
    transport.reset();
    const model = new YNotebook();
    model.fromJSON({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [{
        cell_type: "code",
        id: "cell-1",
        execution_count: null,
        metadata: {},
        outputs: [],
        source: "print('ready')"
      }]
    });
    const fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
      return Promise.resolve(new Response(JSON.stringify(
        url.includes("/api/contents/")
          ? { content: model.toJSON() }
          : {
              format: "json",
              type: "notebook",
              fileId: "file-1",
              sessionId: "session-1"
            }
      ), { status: 200 }));
    });
    const provider = new JupyterDocumentProvider({
      serverSettings: ServerConnection.makeSettings({
        baseUrl: "http://127.0.0.1:8888/",
        wsUrl: "ws://127.0.0.1:8888/",
        token: "secret",
        appendToken: true,
        fetch
      }),
      saveTimeoutMs: 1_000
    });
    const connection = provider.connect("Research/Study.ipynb", model);
    await vi.waitFor(() => {
      expect(transport.room).toBe("json:notebook:file-1");
    });
    transport.emit("sync", true);
    await connection.ready;
    transport.emit("status", { status: "disconnected" });

    const saving = connection.save();
    await vi.waitFor(() => {
      expect(transport.destroyed).toHaveBeenCalledOnce();
      expect(transport.instances).toBe(2);
    });
    transport.emit("sync", true);
    await vi.waitFor(() => {
      expect(transport.sent).toHaveLength(1);
    });
    transport.emitMessage(encodeRawJson({
      type: "save",
      responseTo: 1,
      status: "success"
    }));

    await expect(saving).resolves.toBeUndefined();
    expect(connection.status).toBe("connected");

    connection.dispose();
    provider.dispose();
    model.dispose();
  });

  it("binds the exact YNotebook through the headless collaboration and save protocol", async () => {
    transport.reset();
    const model = new YNotebook();
    model.fromJSON({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        {
          cell_type: "code",
          id: "cell-1",
          execution_count: null,
          metadata: { trusted: false },
          outputs: [],
          source: "print('hello')"
        }
      ]
    });
    model.clearUndoHistory();
    const requestedUrls: string[] = [];
    const requestedMethods: string[] = [];
    let contentsReads = 0;
    const fetch = vi.fn((
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const requestedUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requestedUrls.push(requestedUrl);
      requestedMethods.push(
        input instanceof Request
          ? input.method
          : (init?.method ?? "GET")
      );
      if (requestedUrl.includes("/api/contents/")) {
        contentsReads += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              content:
                contentsReads === 1
                  ? {
                      nbformat: 4,
                      nbformat_minor: 5,
                      metadata: {},
                      cells: [
                        {
                          id: "stale",
                          cell_type: "markdown",
                          source: "stale",
                          metadata: {}
                        }
                      ]
                    }
                  : withNotaryTrust(model)
            }),
            { status: 200 }
          )
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            format: "json",
            type: "notebook",
            fileId: "file-1",
            sessionId: "session-1"
          }),
          { status: 200 }
        )
      );
    });
    const serverSettings = ServerConnection.makeSettings({
      baseUrl: "http://127.0.0.1:8888/",
      wsUrl: "ws://127.0.0.1:8888/",
      token: "secret",
      appendToken: true,
      fetch
    });
    const provider = new JupyterDocumentProvider({
      serverSettings,
      saveTimeoutMs: 1_000
    });

    const connection = provider.connect(
      "Research/Study.ipynb",
      model
    );
    const statuses: NotebookProviderStatus[] = [];
    connection.subscribeStatus?.((status) => {
      statuses.push(status);
    });
    await vi.waitFor(() => {
      expect(transport.room).toBe("json:notebook:file-1");
    });
    transport.emit("sync", true);
    await connection.ready;

    expect(requestedUrls[0]).toContain(
      "api/collaboration/session/Research%2FStudy.ipynb"
    );
    expect(transport.url).toBe(
      "ws://127.0.0.1:8888/api/collaboration/room"
    );
    expect(transport.document).toBe(model.ydoc);
    expect(transport.options).toMatchObject({
      disableBc: true,
      awareness: model.awareness,
      params: {
        sessionId: "session-1",
        token: "secret"
      }
    });
    expect(connection.status).toBe("connected");
    expect(statuses).toEqual(["connected"]);
    expect(
      model.ydoc.getMap("state").get("document_id")
    ).toBe("json:notebook:file-1");

    transport.emit("status", { status: "disconnected" });
    expect(connection.status).toBe("disconnected");
    transport.emit("sync", true);
    expect(connection.status).toBe("connected");

    const saving = connection.save();
    await vi.waitFor(() => {
      expect(transport.sent).toEqual([
        Uint8Array.from([2, 4, 115, 97, 118, 101, 1])
      ]);
    });
    transport.emitMessage(
      encodeRawJson({
        type: "save",
        responseTo: 1,
        status: "success"
      })
    );
    await saving;
    expect(contentsReads).toBe(2);
    expect(requestedUrls.at(-1)).toContain(
      "api/contents/Research/Study.ipynb"
    );

    await connection.trust?.();
    expect(requestedUrls.at(-1)).toContain(
      "api/contents/Research/Study.ipynb/trust"
    );
    expect(requestedMethods.at(-1)).toBe("POST");

    const conflictedSave = connection.save();
    await vi.waitFor(() => {
      expect(transport.sent).toHaveLength(2);
    });
    transport.emitMessage(
      encodeRawJson({
        type: "conflict"
      })
    );
    await expect(conflictedSave).rejects.toThrow(
      "changed outside the shared document"
    );
    expect(connection.status).toBe("conflict");
    expect(statuses.at(-1)).toBe("conflict");
    expect(transport.destroyed).toHaveBeenCalledOnce();

    connection.dispose();
    expect(transport.destroyed).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toBe("closed");
    provider.dispose();
    model.dispose();
  });
});

function withNotaryTrust(model: YNotebook): ReturnType<YNotebook["toJSON"]> {
  const notebook = structuredClone(model.toJSON());
  const cell = notebook.cells[0];
  if (cell?.cell_type === "code") {
    cell.metadata = {
      ...cell.metadata,
      trusted: true
    };
  }
  return notebook;
}

function encodeRawJson(value: unknown): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const bytes = Uint8Array.from([2, json.length, ...json]);
  return bytes.buffer;
}
