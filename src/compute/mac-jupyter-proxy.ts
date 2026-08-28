import type { NotebookRuntimeHost } from "../notebook/runtime-host";
import type { ComputeRpcPeer } from "./rpc";
import { createJupyterServerSettings } from "../notebook/server-settings";

interface RemoteSocket {
  readonly socket: WebSocket;
}

/** Allowlisted Jupyter REST/kernel tunnel; the Jupyter token remains on Mac. */
export class MacJupyterProxy {
  private readonly sockets = new Map<string, RemoteSocket>();
  private readonly cleanups: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly rpc: ComputeRpcPeer,
    private readonly runtime: NotebookRuntimeHost
  ) {
    this.registerHandlers();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    for (const entry of this.sockets.values()) {
      entry.socket.close(1000, "Mac compute session closed");
    }
    this.sockets.clear();
  }

  private registerHandlers(): void {
    this.handle("jupyter.ensureServer", async () => {
      const server = await this.runtime.server.ensureServer();
      return {
        ...server.identity,
        baseUrl: "http://canvas-drawing-jupyter.local/",
        rootDir: "/vault"
      };
    });
    this.handle("jupyter.environment.inspect", (params) =>
      this.runtime.environments.inspect(pathParam(params))
    );
    this.handle("jupyter.environment.connect", (params) =>
      this.runtime.environments.connect(pathParam(params))
    );
    this.handle("jupyter.environment.refresh", (params) =>
      this.runtime.environments.refresh(pathParam(params))
    );
    this.handle("jupyter.http", (params) => this.request(params));
    this.handle("jupyter.ws.open", (params) => this.openSocket(params));
    this.handle("jupyter.ws.send", (params) => this.sendSocket(params));
    this.handle("jupyter.ws.close", (params) => this.closeSocket(params));
  }

  private handle(method: string, action: (params: unknown) => unknown): void {
    this.cleanups.push(this.rpc.handle(method, action));
  }

  private async request(params: unknown): Promise<unknown> {
    const input = record(params, "jupyter.http");
    const server = await this.runtime.server.ensureServer();
    const settings = this.serverSettings(server);
    const path = stringField(input, "path");
    const target = allowedJupyterUrl(server.identity.baseUrl, path);
    const method = stringField(input, "method");
    const headers = new Headers(stringRecord(input.headers));
    const token = server.authorizationToken();
    if (token.length > 0) {
      headers.set("Authorization", `token ${token}`);
    }
    const base64 = typeof input.bodyBase64 === "string"
      ? input.bodyBase64
      : null;
    const response = await settings.fetch.call(
      null,
      target,
      {
        method,
        headers,
        ...(base64 === null ? {} : { body: decodeBase64(base64) })
      }
    );
    const body = new Uint8Array(await response.arrayBuffer());
    return {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries()),
      bodyBase64: encodeBase64(body)
    };
  }

  private async openSocket(params: unknown): Promise<{
    readonly id: string;
    readonly protocol: string;
  }> {
    const input = record(params, "jupyter.ws.open");
    const server = await this.runtime.server.ensureServer();
    const settings = this.serverSettings(server);
    const path = stringField(input, "path");
    const target = new URL(allowedJupyterUrl(server.identity.baseUrl, path));
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    if (settings.token.length > 0) {
      target.searchParams.set("token", settings.token);
    }
    const protocols = Array.isArray(input.protocols)
      ? input.protocols.filter((value): value is string => typeof value === "string")
      : [];
    const socket = protocols.length === 0
      ? new settings.WebSocket(target.toString())
      : new settings.WebSocket(target.toString(), protocols);
    const id = globalThis.crypto.randomUUID();
    socket.binaryType = "arraybuffer";
    this.sockets.set(id, { socket });
    socket.addEventListener("message", (event) => {
      void this.forwardMessage(id, event.data);
    });
    socket.addEventListener("error", () => {
      this.emitSocket({ id, type: "error" });
    });
    socket.addEventListener("close", (event) => {
      this.sockets.delete(id);
      this.emitSocket({
        id,
        type: "close",
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean
      });
    });
    await new Promise<void>((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => {
        reject(new Error("Jupyter WebSocket did not open in time."));
      }, 30_000);
      socket.addEventListener("open", () => {
        globalThis.clearTimeout(timeout);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        globalThis.clearTimeout(timeout);
        reject(new Error("Jupyter WebSocket failed during setup."));
      }, { once: true });
    });
    return { id, protocol: socket.protocol };
  }

  private sendSocket(params: unknown): null {
    const input = record(params, "jupyter.ws.send");
    const socket = this.requireSocket(stringField(input, "id"));
    const kind = stringField(input, "kind");
    const data = stringField(input, "data");
    socket.send(kind === "text" ? data : decodeBase64(data));
    return null;
  }

  private closeSocket(params: unknown): null {
    const input = record(params, "jupyter.ws.close");
    const id = stringField(input, "id");
    const entry = this.sockets.get(id);
    if (entry !== undefined) {
      entry.socket.close(
        typeof input.code === "number" ? input.code : 1000,
        typeof input.reason === "string" ? input.reason : ""
      );
    }
    return null;
  }

  private requireSocket(id: string): WebSocket {
    const socket = this.sockets.get(id)?.socket;
    if (socket === undefined || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Remote Jupyter WebSocket is not open.");
    }
    return socket;
  }

  private async forwardMessage(id: string, data: unknown): Promise<void> {
    if (typeof data === "string") {
      this.emitSocket({ id, type: "message", kind: "text", data });
      return;
    }
    const bytes = data instanceof Blob
      ? new Uint8Array(await data.arrayBuffer())
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : null;
    if (bytes !== null) {
      this.emitSocket({
        id,
        type: "message",
        kind: "binary",
        data: encodeBase64(bytes)
      });
    }
  }

  private emitSocket(payload: unknown): void {
    if (!this.disposed) {
      this.rpc.emit("jupyter.ws", payload);
    }
  }

  private serverSettings(
    server: Awaited<ReturnType<NotebookRuntimeHost["server"]["ensureServer"]>>
  ) {
    return this.runtime.createServerSettings(
      server,
      createJupyterServerSettings(server)
    );
  }
}

function allowedJupyterUrl(baseUrl: string, path: string): string {
  const base = new URL(baseUrl);
  const target = new URL(path.replace(/^\/+/, ""), base);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) {
    throw new Error("Jupyter request escaped the managed server root.");
  }
  const relative = target.pathname.slice(base.pathname.length).replace(/^\/+/, "");
  if (!relative.startsWith("api/") && !relative.startsWith("api/collaboration/")) {
    throw new Error("Jupyter request path is outside the allowlist.");
  }
  return target.toString();
}

function pathParam(value: unknown): string {
  return stringField(record(value, "Jupyter environment request"), "notebookPath");
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function stringField(value: Record<string, unknown>, field: string): string {
  const result = value[field];
  if (typeof result !== "string") {
    throw new Error(`${field} must be a string.`);
  }
  return result;
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function decodeBase64(value: string): ArrayBuffer {
  const source = Buffer.from(value, "base64");
  const bytes = new Uint8Array(source.byteLength);
  bytes.set(source);
  return bytes.buffer;
}
