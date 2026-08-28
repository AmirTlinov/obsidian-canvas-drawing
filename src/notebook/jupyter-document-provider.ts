import { ServerConnection } from "@jupyterlab/services";
import { WebsocketProvider } from "y-websocket";

import type { YNotebook } from "@jupyter/ydoc";
import type {
  NotebookDocumentConnection,
  NotebookDocumentProvider,
  NotebookProviderStatus
} from "./notebook-session";

const DOCUMENT_SESSION_PATH = "api/collaboration/session";
const DOCUMENT_ROOM_PATH = "api/collaboration/room";
const CONTENTS_PATH = "api/contents";
const RAW_MESSAGE_TYPE = 2;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_SAVE_TIMEOUT_MS = 10_000;

export interface JupyterDocumentProviderOptions {
  readonly serverSettings: ServerConnection.ISettings;
  readonly websocketUrl?: string;
  readonly connectTimeoutMs?: number;
  readonly saveTimeoutMs?: number;
}

/**
 * Headless jupyter_server_ydoc adapter for Obsidian.
 *
 * This implements the same document-session and Y-WebSocket wire contract as
 * Jupyter's official document provider without importing JupyterLab's dialog,
 * React, icon, and window-reload UI runtime into the plugin. It owns no kernel
 * or execution session.
 */
export class JupyterDocumentProvider
  implements NotebookDocumentProvider
{
  private readonly connections = new Set<JupyterDocumentConnection>();
  private disposed = false;

  constructor(
    private readonly options: JupyterDocumentProviderOptions
  ) {}

  connect(path: string, model: YNotebook): NotebookDocumentConnection {
    if (this.disposed) {
      throw new Error("The Jupyter document provider is disposed.");
    }
    const connection = new JupyterDocumentConnection(
      path,
      model,
      this.options,
      () => {
        this.connections.delete(connection);
      }
    );
    this.connections.add(connection);
    return connection;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const connections = [...this.connections];
    this.connections.clear();
    for (const connection of connections) {
      connection.dispose();
    }
  }
}

class JupyterDocumentConnection
  implements NotebookDocumentConnection
{
  readonly ready: Promise<void>;
  private readonly listeners = new Set<
    (status: NotebookProviderStatus) => void
  >();
  private readonly pendingSaveRejections = new Set<
    (error: Error) => void
  >();
  private statusValue: NotebookProviderStatus = "disconnected";
  private websocket: WebsocketProvider | null = null;
  private rawMessageSocket: WebSocket | null = null;
  private disposed = false;
  private generation = 0;
  private saveCounter = 0;

  constructor(
    private readonly path: string,
    private readonly model: YNotebook,
    private readonly options: JupyterDocumentProviderOptions,
    private readonly onDispose: () => void
  ) {
    this.ready = this.open(this.generation);
  }

  get status(): NotebookProviderStatus {
    return this.statusValue;
  }

  subscribeStatus(
    listener: (status: NotebookProviderStatus) => void
  ): () => void {
    if (this.disposed) {
      listener("closed");
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async save(): Promise<void> {
    this.assertLive();
    const socket = await this.connectedSaveSocket();

    const timeoutMs =
      this.options.saveTimeoutMs ?? DEFAULT_SAVE_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const target = canonicalNotebook(this.model.toJSON());
    if (target === null) {
      throw new Error("Cannot verify an invalid notebook model.");
    }
    const saveId = ++this.saveCounter;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        globalThis.clearTimeout(timeout);
        socket.removeEventListener("message", onMessage);
        this.pendingSaveRejections.delete(rejectPending);
        if (error === undefined) {
          resolve();
        } else {
          reject(error);
        }
      };
      const rejectPending = (error: Error): void => {
        finish(error);
      };
      const onMessage = (event: MessageEvent): void => {
        const reply = decodeSaveReply(event.data);
        if (reply === null || reply.responseTo !== saveId) {
          return;
        }
        if (reply.status === "success") {
          finish();
          return;
        }
        finish(
          new Error(
            reply.status === "skipped"
              ? "Jupyter skipped the save because another save is in progress."
              : "Jupyter failed to save the notebook."
          )
        );
      };
      const timeout = globalThis.setTimeout(() => {
        finish(new Error("Jupyter notebook save timed out."));
      }, timeoutMs);

      this.pendingSaveRejections.add(rejectPending);
      socket.addEventListener("message", onMessage);
      try {
        socket.send(encodeSaveRequest(saveId));
      } catch (error) {
        finish(
          error instanceof Error
            ? error
            : new Error("Jupyter notebook save could not be sent.")
        );
      }
    });
    await this.waitForPersistedDocument(
      target,
      deadline
    );
  }

  private async connectedSaveSocket(): Promise<WebSocket> {
    let socket = this.websocket?.ws;
    if (
      socket !== null &&
      socket !== undefined &&
      socket.readyState === this.options.serverSettings.WebSocket.OPEN &&
      this.statusValue === "connected"
    ) {
      return socket;
    }
    await this.reconnect();
    socket = this.websocket?.ws;
    if (
      socket === null ||
      socket === undefined ||
      socket.readyState !== this.options.serverSettings.WebSocket.OPEN ||
      this.statusValue !== "connected"
    ) {
      throw new Error(
        "The Jupyter document connection is not ready to save."
      );
    }
    return socket;
  }

  async trust(): Promise<void> {
    this.assertLive();
    const response = await ServerConnection.makeRequest(
      joinUrl(
        this.options.serverSettings.baseUrl,
        `${CONTENTS_PATH}/${encodeServerPath(this.path)}/trust`
      ),
      { method: "POST" },
      this.options.serverSettings
    );
    if (!response.ok) {
      throw await ServerConnection.ResponseError.create(response);
    }
  }

  async reconnect(): Promise<void> {
    this.assertLive();
    this.generation += 1;
    this.closeWebsocket();
    this.setStatus("disconnected");
    await this.open(this.generation);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.generation += 1;
    this.closeWebsocket();
    const error = new Error("The Jupyter document connection was closed.");
    for (const reject of [...this.pendingSaveRejections]) {
      reject(error);
    }
    this.setStatus("closed");
    this.listeners.clear();
    this.onDispose();
  }

  private async open(generation: number): Promise<void> {
    const timeoutMs =
      this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const session = await withTimeout(
      requestDocumentSession(
        this.path,
        this.options.serverSettings
      ),
      timeoutMs,
      "Jupyter document collaboration did not become ready in time."
    );
    if (!this.isCurrent(generation)) {
      return;
    }

    const params: Record<string, string> = {
      sessionId: session.sessionId
    };
    const settings = this.options.serverSettings;
    if (settings.appendToken && settings.token !== "") {
      params.token = settings.token;
    }

    const roomName =
      `${session.format}:${session.type}:${session.fileId}`;
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        const websocket = new WebsocketProvider(
          this.options.websocketUrl ??
            joinUrl(settings.wsUrl, DOCUMENT_ROOM_PATH),
          roomName,
          this.model.ydoc,
          {
            disableBc: true,
            params,
            awareness: this.model.awareness,
            WebSocketPolyfill: settings.WebSocket
          }
        );
        this.websocket = websocket;
        let synchronized = false;

        const onSync = (isSynchronized: unknown): void => {
          if (isSynchronized !== true || !this.isCurrent(generation)) {
            return;
          }
          synchronized = true;
          this.model.ydoc
            .getMap("state")
            .set("document_id", roomName);
          this.attachRawMessageListener();
          this.setStatus("connected");
          resolve();
        };
        const onStatus = (event: unknown): void => {
          if (
            !isWebsocketStatusEvent(event) ||
            !this.isCurrent(generation)
          ) {
            return;
          }
          if (event.status === "disconnected") {
            this.detachRawMessageListener();
            this.setStatus("disconnected");
          }
        };
        const onClose = (event: unknown): void => {
          if (!isCloseEvent(event) || !this.isCurrent(generation)) {
            return;
          }
          this.setStatus("disconnected");
          if (
            !synchronized &&
            [4400, 4404, 4500].includes(event.code)
          ) {
            reject(
              new Error(
                event.reason.length > 0
                  ? event.reason
                  : `Jupyter document connection closed with code ${String(event.code)}.`
              )
            );
          }
        };

        websocket.on("sync", onSync);
        websocket.on("status", onStatus);
        websocket.on("connection-close", onClose);
      }),
      Math.max(1, deadline - Date.now()),
      "Jupyter document collaboration did not become ready in time."
    );
  }

  private closeWebsocket(): void {
    this.detachRawMessageListener();
    const websocket = this.websocket;
    this.websocket = null;
    websocket?.destroy();
  }

  private attachRawMessageListener(): void {
    const socket = this.websocket?.ws ?? null;
    if (socket === this.rawMessageSocket) {
      return;
    }
    this.detachRawMessageListener();
    this.rawMessageSocket = socket;
    socket?.addEventListener("message", this.onRawMessage);
  }

  private detachRawMessageListener(): void {
    this.rawMessageSocket?.removeEventListener(
      "message",
      this.onRawMessage
    );
    this.rawMessageSocket = null;
  }

  private readonly onRawMessage = (event: MessageEvent): void => {
    const payload = decodeRawPayload(event.data);
    if (!isRecord(payload) || payload.type !== "conflict") {
      return;
    }
    const error = new Error(
      "Jupyter rejected local edits because the notebook changed outside the shared document."
    );
    for (const reject of [...this.pendingSaveRejections]) {
      reject(error);
    }
    this.generation += 1;
    this.closeWebsocket();
    this.setStatus("conflict");
  };

  private async waitForPersistedDocument(
    target: string,
    deadline: number
  ): Promise<void> {
    while (Date.now() < deadline) {
      this.assertLive();
      const remaining = deadline - Date.now();
      const persisted = await requestNotebookContents(
        this.path,
        this.options.serverSettings,
        remaining
      );
      const persistedDocument = canonicalNotebook(persisted.content);
      const currentDocument = canonicalNotebook(this.model.toJSON());
      if (
        persistedDocument === target ||
        (currentDocument !== null &&
          persistedDocument === currentDocument)
      ) {
        return;
      }
      await delay(Math.min(25, Math.max(0, deadline - Date.now())));
    }
    throw new Error(
      "Jupyter acknowledged the save, but the notebook did not become observable on disk."
    );
  }

  private setStatus(status: NotebookProviderStatus): void {
    if (this.statusValue === status) {
      return;
    }
    this.statusValue = status;
    for (const listener of this.listeners) {
      listener(status);
    }
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("The Jupyter document connection is disposed.");
    }
  }

  private isCurrent(generation: number): boolean {
    return !this.disposed && this.generation === generation;
  }
}

interface DocumentSession {
  readonly format: string;
  readonly type: string;
  readonly fileId: string;
  readonly sessionId: string;
}

async function requestDocumentSession(
  path: string,
  settings: ServerConnection.ISettings
): Promise<DocumentSession> {
  const response = await ServerConnection.makeRequest(
    joinUrl(
      settings.baseUrl,
      `${DOCUMENT_SESSION_PATH}/${encodeURIComponent(path)}`
    ),
    {
      method: "PUT",
      body: JSON.stringify({
        format: "json",
        type: "notebook"
      })
    },
    settings
  );
  const body = await response.text();
  if (!response.ok) {
    throw new ServerConnection.ResponseError(response, body);
  }

  let value: unknown;
  try {
    value = JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error(
      "Jupyter returned an invalid document-session response.",
      { cause: error }
    );
  }
  if (!isDocumentSession(value)) {
    throw new Error(
      "Jupyter returned an incomplete document-session response."
    );
  }
  return value;
}

async function requestNotebookContents(
  path: string,
  settings: ServerConnection.ISettings,
  timeoutMs: number
): Promise<{
  readonly content: unknown;
}> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, Math.max(1, timeoutMs));
  try {
    const encodedPath = encodeServerPath(path);
    const response = await ServerConnection.makeRequest(
      `${joinUrl(settings.baseUrl, `api/contents/${encodedPath}`)}?content=1`,
      {
        method: "GET",
        signal: controller.signal
      },
      settings
    );
    const body = await response.text();
    if (!response.ok) {
      throw new ServerConnection.ResponseError(response, body);
    }
    const value: unknown = JSON.parse(body) as unknown;
    if (!isRecord(value) || !("content" in value)) {
      throw new Error(
        "Jupyter returned an invalid notebook contents response."
      );
    }
    return { content: value.content };
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

function encodeServerPath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

interface SaveReply {
  readonly type: "save";
  readonly responseTo: number;
  readonly status: "success" | "failed" | "skipped";
}

function encodeSaveRequest(saveId: number): Uint8Array {
  return concatBytes(
    encodeVarUint(RAW_MESSAGE_TYPE),
    encodeVarString("save"),
    encodeVarUint(saveId)
  );
}

function decodeSaveReply(data: unknown): SaveReply | null {
  const value = decodeRawPayload(data);
  return isSaveReply(value) ? value : null;
}

function decodeRawPayload(data: unknown): unknown {
  const buffer = rawMessageBuffer(data);
  if (buffer === null) {
    return null;
  }
  try {
    const cursor = { offset: 0 };
    if (decodeVarUint(buffer, cursor) !== RAW_MESSAGE_TYPE) {
      return null;
    }
    return JSON.parse(decodeVarString(buffer, cursor)) as unknown;
  } catch {
    return null;
  }
}

function rawMessageBuffer(data: unknown): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (!ArrayBuffer.isView(data)) {
    return null;
  }
  return new Uint8Array(
    data.buffer,
    data.byteOffset,
    data.byteLength
  ).slice().buffer;
}

function encodeVarString(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return concatBytes(encodeVarUint(bytes.length), bytes);
}

function decodeVarString(
  buffer: ArrayBuffer,
  cursor: { offset: number }
): string {
  const length = decodeVarUint(buffer, cursor);
  const bytes = new Uint8Array(buffer, cursor.offset, length);
  cursor.offset += length;
  return new TextDecoder().decode(bytes);
}

function encodeVarUint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Cannot encode an invalid unsigned integer.");
  }
  const bytes: number[] = [];
  let remaining = value;
  do {
    const byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    bytes.push(byte + (remaining > 0 ? 128 : 0));
  } while (remaining > 0);
  return Uint8Array.from(bytes);
}

function decodeVarUint(
  buffer: ArrayBuffer,
  cursor: { offset: number }
): number {
  const bytes = new Uint8Array(buffer);
  let value = 0;
  let multiplier = 1;
  while (cursor.offset < bytes.length) {
    const byte = bytes[cursor.offset];
    if (byte === undefined) {
      break;
    }
    cursor.offset += 1;
    value += (byte & 0x7f) * multiplier;
    if (byte < 0x80) {
      return value;
    }
    multiplier *= 128;
    if (!Number.isSafeInteger(value) || multiplier > 2 ** 49) {
      break;
    }
  }
  throw new Error("Invalid variable-length unsigned integer.");
}

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function canonicalNotebook(value: unknown): string | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.cells) ||
    !isRecord(value.metadata)
  ) {
    return null;
  }
  const cloned: unknown = JSON.parse(JSON.stringify(value)) as unknown;
  if (!isRecord(cloned) || !Array.isArray(cloned.cells)) {
    return null;
  }
  for (const cell of cloned.cells) {
    if (!isRecord(cell)) {
      return null;
    }
    if (isRecord(cell.metadata)) {
      // Jupyter Contents derives this transient value from NotebookNotary.
      // It is deliberately absent from .ipynb bytes and is not writable
      // document state, so it cannot participate in persistence equality.
      delete cell.metadata.trusted;
    }
    cell.source = canonicalMultilineString(cell.source);
    if (Array.isArray(cell.outputs)) {
      for (const output of cell.outputs) {
        if (!isRecord(output)) {
          continue;
        }
        if (output.output_type === "stream") {
          output.text = canonicalMultilineString(output.text);
        }
        canonicalMimeBundle(output.data);
      }
    }
    if (isRecord(cell.attachments)) {
      for (const bundle of Object.values(cell.attachments)) {
        canonicalMimeBundle(bundle);
      }
    }
  }
  return JSON.stringify(sortJson(cloned));
}

function canonicalMultilineString(value: unknown): unknown {
  return Array.isArray(value) &&
    value.every((part) => typeof part === "string")
    ? value.join("")
    : value;
}

function canonicalMimeBundle(value: unknown): void {
  if (!isRecord(value)) {
    return;
  }
  for (const [mimeType, mimeValue] of Object.entries(value)) {
    value[mimeType] = canonicalMultilineString(mimeValue);
  }
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sortJson(child)])
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, milliseconds);
  });
}

async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let rejectTimeout: (error: Error) => void = () => undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const timeout = globalThis.setTimeout(() => {
    rejectTimeout(new Error(message));
  }, Math.max(1, timeoutMs));
  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function isDocumentSession(value: unknown): value is DocumentSession {
  return (
    isRecord(value) &&
    typeof value.format === "string" &&
    typeof value.type === "string" &&
    typeof value.fileId === "string" &&
    typeof value.sessionId === "string"
  );
}

function isSaveReply(value: unknown): value is SaveReply {
  return (
    isRecord(value) &&
    value.type === "save" &&
    typeof value.responseTo === "number" &&
    Number.isSafeInteger(value.responseTo) &&
    (value.status === "success" ||
      value.status === "failed" ||
      value.status === "skipped")
  );
}

function isWebsocketStatusEvent(
  value: unknown
): value is { readonly status: "connected" | "disconnected" } {
  return (
    isRecord(value) &&
    (value.status === "connected" || value.status === "disconnected")
  );
}

function isCloseEvent(
  value: unknown
): value is { readonly code: number; readonly reason: string } {
  return (
    isRecord(value) &&
    typeof value.code === "number" &&
    typeof value.reason === "string"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}
