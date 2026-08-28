import type { MobileComputeConnector } from "./mobile-client";
import type { NotebookRuntimeHost } from "../notebook/runtime-host";
import type { JupyterServerConnection, JupyterServerIdentity } from "../notebook/jupyter-server";
import type {
  ProjectEnvironmentIdentity,
  ProjectEnvironmentStatus
} from "../notebook/project-environment-contract";

interface RemoteHttpResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBase64: string;
}

interface RemoteSocketEvent {
  readonly id: string;
  readonly type: "message" | "close" | "error";
  readonly kind?: "text" | "binary";
  readonly data?: string;
  readonly code?: number;
  readonly reason?: string;
  readonly wasClean?: boolean;
}

/** Builds the same JupyterLab services surface over the trusted compute RPC. */
export function createRemoteNotebookRuntimeHost(
  connector: MobileComputeConnector
): NotebookRuntimeHost {
  const sockets = new RemoteSocketManager(connector);
  const fetch = remoteFetch(connector);
  const WebSocket = sockets.constructorType();
  const environments = new RemoteEnvironmentPort(connector);
  return {
    vaultRoot: "/vault",
    server: new RemoteServerPort(connector),
    environments,
    createServerSettings: (_server, defaults) => ({
      ...defaults,
      baseUrl: "http://canvas-drawing-jupyter.local/",
      appUrl: "",
      wsUrl: "ws://canvas-drawing-jupyter.local/",
      init: { cache: "no-store", credentials: "same-origin" },
      token: "",
      appendToken: false,
      fetch,
      Request,
      Headers,
      WebSocket
    })
  };
}

class RemoteServerPort {
  private connection: JupyterServerConnection | null = null;

  constructor(private readonly connector: MobileComputeConnector) {}

  async ensureServer(): Promise<JupyterServerConnection> {
    if (this.connection !== null) {
      return this.connection;
    }
    const identity = decodeServerIdentity(
      await this.connector.request<unknown>("jupyter.ensureServer", null)
    );
    this.connection = {
      identity,
      authorizationToken: () => ""
    };
    return this.connection;
  }

  dispose(): Promise<void> {
    this.connection = null;
    return Promise.resolve();
  }
}

class RemoteEnvironmentPort {
  constructor(private readonly connector: MobileComputeConnector) {}

  resolveNotebookPath(notebookPath: string): string {
    if (notebookPath.startsWith("/vault/")) {
      return notebookPath;
    }
    return `/vault/${notebookPath.replace(/^\/+/, "")}`;
  }

  inspect(notebookPath: string): Promise<ProjectEnvironmentStatus> {
    return this.connector.request("jupyter.environment.inspect", {
      notebookPath: remotePath(notebookPath)
    });
  }

  connect(notebookPath: string): Promise<ProjectEnvironmentIdentity> {
    return this.connector.request("jupyter.environment.connect", {
      notebookPath: remotePath(notebookPath)
    });
  }

  refresh(notebookPath: string): Promise<ProjectEnvironmentIdentity> {
    return this.connector.request("jupyter.environment.refresh", {
      notebookPath: remotePath(notebookPath)
    });
  }
}

class RemoteSocketManager {
  private readonly sockets = new Map<string, RemoteWebSocket>();
  private readonly pendingEvents = new Map<string, RemoteSocketEvent[]>();

  constructor(private readonly connector: MobileComputeConnector) {
    connector.subscribe("jupyter.ws", (payload) => {
      const event = decodeSocketEvent(payload);
      if (event !== null) {
        const socket = this.sockets.get(event.id);
        if (socket === undefined) {
          const pending = this.pendingEvents.get(event.id) ?? [];
          if (pending.length < 256) {
            pending.push(event);
            this.pendingEvents.set(event.id, pending);
          }
        } else {
          socket.receive(event);
        }
      }
    });
  }

  constructorType(): typeof WebSocket {
    const openSocket = (socket: RemoteWebSocket, protocols: readonly string[]) =>
      this.open(socket, protocols);
    const sendSocket = (
      id: string,
      data: string | ArrayBufferLike | Blob | ArrayBufferView
    ) => this.send(id, data);
    const closeSocket = (id: string, code?: number, reason?: string) =>
      this.close(id, code, reason);
    const removeSocket = (id: string) => {
      this.pendingEvents.delete(id);
      return this.sockets.delete(id);
    };
    return class extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;
      readonly url: string;
      protocol = "";
      extensions = "";
      binaryType: BinaryType = "blob";
      bufferedAmount = 0;
      readyState: number = WebSocket.CONNECTING;
      onopen: ((this: WebSocket, ev: Event) => unknown) | null = null;
      onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null = null;
      onerror: ((this: WebSocket, ev: Event) => unknown) | null = null;
      onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null = null;
      private remoteId: string | null = null;

      constructor(url: string | URL, protocols?: string | string[]) {
        super();
        this.url = String(url);
        const list = typeof protocols === "string"
          ? [protocols]
          : protocols ?? [];
        void openSocket(this as unknown as RemoteWebSocket, list);
      }

      send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        if (this.readyState !== WebSocket.OPEN || this.remoteId === null) {
          throw new DOMException("Remote Jupyter socket is not open.", "InvalidStateError");
        }
        void sendSocket(this.remoteId, data);
      }

      close(code?: number, reason?: string): void {
        if (this.readyState === WebSocket.CLOSED || this.readyState === WebSocket.CLOSING) {
          return;
        }
        this.readyState = WebSocket.CLOSING;
        if (this.remoteId === null) {
          this.finishClose(code ?? 1000, reason ?? "", true);
        } else {
          void closeSocket(this.remoteId, code, reason);
        }
      }

      receive(event: RemoteSocketEvent): void {
        if (event.type === "message" && event.data !== undefined) {
          const data = event.kind === "binary"
            ? decodeBase64(event.data, this.binaryType)
            : event.data;
          const message = new MessageEvent("message", { data });
          this.dispatchEvent(message);
          this.onmessage?.call(this as unknown as WebSocket, message);
        } else if (event.type === "error") {
          const error = new Event("error");
          this.dispatchEvent(error);
          this.onerror?.call(this as unknown as WebSocket, error);
        } else if (event.type === "close") {
          this.finishClose(
            event.code ?? 1006,
            event.reason ?? "",
            event.wasClean ?? false
          );
        }
      }

      opened(id: string, protocol: string): void {
        this.remoteId = id;
        this.protocol = protocol;
        this.readyState = WebSocket.OPEN;
        const event = new Event("open");
        this.dispatchEvent(event);
        this.onopen?.call(this as unknown as WebSocket, event);
      }

      failed(): void {
        const error = new Event("error");
        this.dispatchEvent(error);
        this.onerror?.call(this as unknown as WebSocket, error);
        this.finishClose(1006, "Mac Jupyter connection failed", false);
      }

      private finishClose(code: number, reason: string, wasClean: boolean): void {
        this.readyState = WebSocket.CLOSED;
        if (this.remoteId !== null) {
          removeSocket(this.remoteId);
        }
        const event = new CloseEvent("close", { code, reason, wasClean });
        this.dispatchEvent(event);
        this.onclose?.call(this as unknown as WebSocket, event);
      }
    } as unknown as typeof WebSocket;
  }

  async open(socket: RemoteWebSocket, protocols: readonly string[]): Promise<void> {
    try {
      const url = new URL(socket.url);
      const result = await this.connector.request<{
        readonly id: string;
        readonly protocol: string;
      }>("jupyter.ws.open", {
        path: `${url.pathname}${url.search}`,
        protocols
      });
      this.sockets.set(result.id, socket);
      socket.opened(result.id, result.protocol);
      for (const event of this.pendingEvents.get(result.id) ?? []) {
        socket.receive(event);
      }
      this.pendingEvents.delete(result.id);
    } catch {
      socket.failed();
    }
  }

  async send(
    id: string,
    data: string | ArrayBufferLike | Blob | ArrayBufferView
  ): Promise<void> {
    if (typeof data === "string") {
      await this.connector.request("jupyter.ws.send", {
        id,
        kind: "text",
        data
      });
      return;
    }
    const bytes = data instanceof Blob
      ? new Uint8Array(await data.arrayBuffer())
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
    await this.connector.request("jupyter.ws.send", {
      id,
      kind: "binary",
      data: encodeBase64(bytes)
    });
  }

  async close(id: string, code?: number, reason?: string): Promise<void> {
    await this.connector.request("jupyter.ws.close", { id, code, reason });
  }
}

interface RemoteWebSocket {
  readonly url: string;
  readonly binaryType: BinaryType;
  opened(id: string, protocol: string): void;
  receive(event: RemoteSocketEvent): void;
  failed(): void;
}

function remoteFetch(
  connector: MobileComputeConnector
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" || request.method === "HEAD"
      ? null
      : new Uint8Array(await request.arrayBuffer());
    const remote = await connector.request<RemoteHttpResponse>(
      "jupyter.http",
      {
        path: `${url.pathname}${url.search}`,
        method: request.method,
        headers: Object.fromEntries(request.headers.entries()),
        ...(body === null ? {} : { bodyBase64: encodeBase64(body) })
      }
    );
    return new Response(ownedArrayBuffer(base64Bytes(remote.bodyBase64)), {
      status: remote.status,
      statusText: remote.statusText,
      headers: remote.headers
    });
  };
}

function decodeServerIdentity(value: unknown): JupyterServerIdentity {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Remote Jupyter server identity is invalid.");
  }
  const input = value as Record<string, unknown>;
  if (
    typeof input.baseUrl !== "string" ||
    typeof input.rootDir !== "string" ||
    (input.ownership !== "external" && input.ownership !== "owned")
  ) {
    throw new Error("Remote Jupyter server identity fields are invalid.");
  }
  return {
    baseUrl: input.baseUrl,
    rootDir: input.rootDir,
    ownership: input.ownership,
    ...(typeof input.pid === "number" ? { pid: input.pid } : {})
  };
}

function decodeSocketEvent(value: unknown): RemoteSocketEvent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const input = value as Record<string, unknown>;
  if (
    typeof input.id !== "string" ||
    (input.type !== "message" && input.type !== "close" && input.type !== "error")
  ) {
    return null;
  }
  return input as unknown as RemoteSocketEvent;
}

function remotePath(value: string): string {
  return value.startsWith("/vault/") ? value.slice(7) : value;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64Bytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeBase64(value: string, binaryType: BinaryType): ArrayBuffer | Blob {
  const bytes = base64Bytes(value);
  const buffer = ownedArrayBuffer(bytes);
  return binaryType === "blob" ? new Blob([buffer]) : buffer;
}

function ownedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
