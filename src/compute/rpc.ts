const CHUNK_CHARACTERS = 12_000;
const MAX_CHUNKS_PER_MESSAGE = 4_096;
const MAX_INCOMING_MESSAGES = 64;
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

interface DataChannelMessageEvent {
  readonly data: unknown;
}

export interface ComputeDataChannel {
  readonly readyState: string;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "message",
    listener: (event: DataChannelMessageEvent) => void
  ): void;
  addEventListener(type: "close", listener: () => void): void;
  removeEventListener(
    type: "message",
    listener: (event: DataChannelMessageEvent) => void
  ): void;
  removeEventListener(type: "close", listener: () => void): void;
}

type RpcHandler = (params: unknown) => unknown;
type EventListener = (payload: unknown) => void;

type RpcMessage =
  | { readonly type: "request"; readonly id: number; readonly method: string; readonly params: unknown }
  | { readonly type: "response"; readonly id: number; readonly result: unknown }
  | { readonly type: "error"; readonly id: number; readonly message: string }
  | { readonly type: "event"; readonly topic: string; readonly payload: unknown };

interface ChunkEnvelope {
  readonly channel: "canvas-drawing-compute";
  readonly messageId: number;
  readonly index: number;
  readonly count: number;
  readonly payload: string;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

interface IncomingChunks {
  readonly count: number;
  readonly values: (string | undefined)[];
}

/** Symmetric request/event owner over one ordered reliable data channel. */
export class ComputeRpcPeer {
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly listeners = new Map<string, Set<EventListener>>();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly incoming = new Map<number, IncomingChunks>();
  private requestSequence = 0;
  private messageSequence = 0;
  private closed = false;

  constructor(
    private readonly channel: ComputeDataChannel,
    private readonly requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  ) {
    channel.addEventListener("message", this.onMessage);
    channel.addEventListener("close", this.onClose);
  }

  handle(method: string, handler: RpcHandler): () => void {
    if (this.handlers.has(method)) {
      throw new Error(`Compute handler "${method}" is already registered.`);
    }
    this.handlers.set(method, handler);
    return () => {
      if (this.handlers.get(method) === handler) {
        this.handlers.delete(method);
      }
    };
  }

  subscribe(topic: string, listener: EventListener): () => void {
    const listeners = this.listeners.get(topic) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(topic, listeners);
    return () => listeners.delete(listener);
  }

  request<T>(
    method: string,
    params: unknown,
    timeoutMs = this.requestTimeoutMs
  ): Promise<T> {
    if (this.closed || this.channel.readyState !== "open") {
      return Promise.reject(new Error("Mac compute channel is closed."));
    }
    const id = ++this.requestSequence;
    return new Promise<T>((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Compute request ${method} timed out.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout
      });
      try {
        this.send({ type: "request", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        globalThis.clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  emit(topic: string, payload: unknown): void {
    this.send({ type: "event", topic, payload });
  }

  dispose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.channel.removeEventListener("message", this.onMessage);
    this.channel.removeEventListener("close", this.onClose);
    this.rejectPending(new Error("Mac compute channel was disposed."));
    this.handlers.clear();
    this.listeners.clear();
    this.incoming.clear();
    this.channel.close();
  }

  private send(message: RpcMessage): void {
    if (this.closed || this.channel.readyState !== "open") {
      throw new Error("Mac compute channel is closed.");
    }
    const serialized = JSON.stringify(message);
    const count = Math.max(1, Math.ceil(serialized.length / CHUNK_CHARACTERS));
    const messageId = ++this.messageSequence;
    for (let index = 0; index < count; index += 1) {
      const envelope: ChunkEnvelope = {
        channel: "canvas-drawing-compute",
        messageId,
        index,
        count,
        payload: serialized.slice(
          index * CHUNK_CHARACTERS,
          (index + 1) * CHUNK_CHARACTERS
        )
      };
      this.channel.send(JSON.stringify(envelope));
    }
  }

  private readonly onMessage = (event: DataChannelMessageEvent): void => {
    if (typeof event.data !== "string") {
      return;
    }
    const envelope = decodeChunkEnvelope(event.data);
    if (envelope === null) {
      return;
    }
    let chunks = this.incoming.get(envelope.messageId);
    if (chunks === undefined) {
      if (this.incoming.size >= MAX_INCOMING_MESSAGES) {
        this.incoming.delete(this.incoming.keys().next().value as number);
      }
      chunks = {
        count: envelope.count,
        values: new Array<string | undefined>(envelope.count).fill(undefined)
      };
    }
    if (chunks.count !== envelope.count) {
      this.incoming.delete(envelope.messageId);
      return;
    }
    chunks.values[envelope.index] = envelope.payload;
    this.incoming.set(envelope.messageId, chunks);
    if (chunks.values.some((value) => value === undefined)) {
      return;
    }
    this.incoming.delete(envelope.messageId);
    const message = decodeRpcMessage(chunks.values.join(""));
    if (message !== null) {
      void this.receive(message);
    }
  };

  private readonly onClose = (): void => {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectPending(new Error("Mac compute channel disconnected."));
  };

  private async receive(message: RpcMessage): Promise<void> {
    if (message.type === "response" || message.type === "error") {
      const pending = this.pending.get(message.id);
      if (pending === undefined) {
        return;
      }
      this.pending.delete(message.id);
      globalThis.clearTimeout(pending.timeout);
      if (message.type === "response") {
        pending.resolve(message.result);
      } else {
        pending.reject(new Error(message.message));
      }
      return;
    }
    if (message.type === "event") {
      for (const listener of this.listeners.get(message.topic) ?? []) {
        listener(message.payload);
      }
      return;
    }
    const handler = this.handlers.get(message.method);
    if (handler === undefined) {
      this.send({
        type: "error",
        id: message.id,
        message: `Unknown compute method: ${message.method}`
      });
      return;
    }
    try {
      this.send({
        type: "response",
        id: message.id,
        result: await handler(message.params)
      });
    } catch (error) {
      this.send({
        type: "error",
        id: message.id,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      globalThis.clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function decodeChunkEnvelope(value: string): ChunkEnvelope | null {
  try {
    const decoded: unknown = JSON.parse(value);
    if (
      !isRecord(decoded) ||
      decoded.channel !== "canvas-drawing-compute" ||
      typeof decoded.messageId !== "number" ||
      typeof decoded.index !== "number" ||
      typeof decoded.count !== "number" ||
      typeof decoded.payload !== "string" ||
      decoded.count < 1 ||
      decoded.count > MAX_CHUNKS_PER_MESSAGE ||
      !Number.isSafeInteger(decoded.messageId) ||
      !Number.isSafeInteger(decoded.index) ||
      !Number.isSafeInteger(decoded.count) ||
      decoded.index < 0 ||
      decoded.index >= decoded.count
    ) {
      return null;
    }
    return decoded as unknown as ChunkEnvelope;
  } catch {
    return null;
  }
}

function decodeRpcMessage(value: string): RpcMessage | null {
  try {
    const decoded: unknown = JSON.parse(value);
    if (!isRecord(decoded) || typeof decoded.type !== "string") {
      return null;
    }
    if (
      decoded.type === "request" &&
      validMessageId(decoded.id) &&
      typeof decoded.method === "string" &&
      decoded.method.length > 0 &&
      "params" in decoded
    ) {
      return decoded as unknown as RpcMessage;
    }
    if (
      decoded.type === "response" &&
      validMessageId(decoded.id)
    ) {
      return decoded as unknown as RpcMessage;
    }
    if (
      decoded.type === "error" &&
      validMessageId(decoded.id) &&
      typeof decoded.message === "string"
    ) {
      return decoded as unknown as RpcMessage;
    }
    if (
      decoded.type === "event" &&
      typeof decoded.topic === "string" &&
      decoded.topic.length > 0 &&
      "payload" in decoded
    ) {
      return decoded as unknown as RpcMessage;
    }
    return null;
  } catch {
    return null;
  }
}

function validMessageId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
