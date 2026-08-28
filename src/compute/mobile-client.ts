import { requestUrl, type SecretStorage } from "obsidian";

import {
  COMPUTE_PROTOCOL_VERSION,
  answerSignaturePayload,
  decodeMacRuntimeDescriptor,
  offerSignaturePayload
} from "./contract";
import {
  loadComputeIdentity,
  signComputePayload,
  verifyComputePayload
} from "./identity";
import { ComputeRpcPeer } from "./rpc";
import {
  CANVAS_PEER_CHANNEL_LABEL,
  CanvasPeerChannel
} from "./canvas-peer";

import type {
  CodexAccountState,
  CodexClient,
  CodexConnectionStatus,
  CodexLoginStart,
  CodexNotification,
  CodexServerRequest,
  CodexThreadResult,
  CodexTurn,
  CodexTurnStartInput,
  CodexTurnSteerInput,
  ServerRequestHandler
} from "../agent/codex-app-server-client";
import type { WorkspaceAgentFileHost } from "../agent/workspace-agent-feature";
import type {
  ComputeOfferRequest,
  ComputeOfferResponse,
  ComputeRuntimeInfo,
  MacRuntimeDescriptor
} from "./contract";
import type { ComputeDataChannel } from "./rpc";
import type {
  CanvasPeerDataChannel,
  CanvasPeerFrame
} from "./canvas-peer";

export type ComputeConnectorStatus =
  | "idle"
  | "connecting"
  | "ready"
  | "failed"
  | "disposed";

type ConnectorStatusListener = (
  status: ComputeConnectorStatus,
  error: Error | null
) => void;

type TopicListener = (payload: unknown) => void;
type RequestHandler = (params: unknown) => unknown;
type CanvasPeerListener = (frame: CanvasPeerFrame) => void;

const RECONNECT_DELAY_MS = 2_000;
const RUNTIME_HOST_SECRET_ID = "canvas-drawing-runtime-host";

export interface MobileComputeConnectorOptions {
  readonly secrets: SecretStorage;
  readonly deviceName: string;
  readonly descriptor: MacRuntimeDescriptor | null;
  readonly peerFactory?: () => RTCPeerConnection;
}

/** Owns discovery, authenticated WebRTC setup and automatic transport reuse. */
export class MobileComputeConnector {
  private descriptorValue: MacRuntimeDescriptor | null;
  private readonly statusListeners = new Set<ConnectorStatusListener>();
  private readonly topicListeners = new Map<string, Set<TopicListener>>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly canvasPeerListeners = new Set<CanvasPeerListener>();
  private readonly peerTopicCleanups = new Map<string, () => void>();
  private readonly peerHandlerCleanups = new Map<string, () => void>();
  private connection: RTCPeerConnection | null = null;
  private peer: ComputeRpcPeer | null = null;
  private canvasPeer: CanvasPeerChannel | null = null;
  private connectPromise: Promise<ComputeRuntimeInfo> | null = null;
  private infoValue: ComputeRuntimeInfo | null = null;
  private statusValue: ComputeConnectorStatus = "idle";
  private errorValue: Error | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private persistent = false;

  constructor(private readonly options: MobileComputeConnectorOptions) {
    this.descriptorValue = resolveMobileRuntimeDescriptor(
      options.secrets,
      options.descriptor
    );
  }

  get status(): ComputeConnectorStatus {
    return this.statusValue;
  }

  get error(): Error | null {
    return this.errorValue;
  }

  get info(): ComputeRuntimeInfo | null {
    return this.infoValue;
  }

  updateDescriptor(descriptor: MacRuntimeDescriptor | null): void {
    const next = descriptor === null
      ? this.descriptorValue
      : resolveMobileRuntimeDescriptor(this.options.secrets, descriptor);
    const changedHost = next?.hostId !== this.descriptorValue?.hostId;
    this.descriptorValue = next;
    if (changedHost && (this.peer !== null || this.connection !== null)) {
      this.reset(new Error("The configured Mac runtime changed."));
      this.updateStatus("idle", null);
    }
    if (next !== null && this.statusValue === "failed") {
      this.updateStatus("idle", null);
    }
    if (next === null) {
      this.clearReconnect();
    } else {
      this.scheduleReconnect(0);
    }
  }

  maintainConnection(): void {
    if (this.statusValue === "disposed") {
      throw new Error("Mobile compute connector is disposed.");
    }
    this.persistent = true;
    this.scheduleReconnect(0);
  }

  subscribeStatus(listener: ConnectorStatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.statusValue, this.errorValue);
    return () => this.statusListeners.delete(listener);
  }

  subscribe(topic: string, listener: TopicListener): () => void {
    const listeners = this.topicListeners.get(topic) ?? new Set<TopicListener>();
    listeners.add(listener);
    this.topicListeners.set(topic, listeners);
    this.bindTopic(topic);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.topicListeners.delete(topic);
        this.peerTopicCleanups.get(topic)?.();
        this.peerTopicCleanups.delete(topic);
      }
    };
  }

  handle(method: string, handler: RequestHandler | null): void {
    this.peerHandlerCleanups.get(method)?.();
    this.peerHandlerCleanups.delete(method);
    if (handler === null) {
      this.requestHandlers.delete(method);
      return;
    }
    this.requestHandlers.set(method, handler);
    this.bindHandler(method);
  }

  subscribeCanvasPeer(listener: CanvasPeerListener): () => void {
    this.canvasPeerListeners.add(listener);
    return () => this.canvasPeerListeners.delete(listener);
  }

  sendCanvasPeer(frame: CanvasPeerFrame): boolean {
    return this.canvasPeer?.send(frame) ?? false;
  }

  connect(): Promise<ComputeRuntimeInfo> {
    if (this.infoValue !== null && this.peer !== null) {
      return Promise.resolve(this.infoValue);
    }
    if (this.statusValue === "disposed") {
      return Promise.reject(new Error("Mobile compute connector is disposed."));
    }
    if (this.connectPromise !== null) {
      return this.connectPromise;
    }
    const pending = this.open().catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error));
      if (this.statusValue === "disposed") {
        throw normalized;
      }
      this.reset(normalized);
      this.updateStatus("failed", normalized);
      throw normalized;
    }).finally(() => {
      if (this.connectPromise === pending) {
        this.connectPromise = null;
      }
      this.scheduleReconnect(RECONNECT_DELAY_MS);
    });
    this.connectPromise = pending;
    return pending;
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    await this.connect();
    const peer = this.peer;
    if (peer === null) {
      throw new Error("Mac compute channel is unavailable.");
    }
    return peer.request<T>(method, params);
  }

  dispose(): void {
    if (this.statusValue === "disposed") {
      return;
    }
    this.persistent = false;
    this.clearReconnect();
    this.updateStatus("disposed", null);
    const peer = this.peer;
    this.peer = null;
    this.canvasPeer?.dispose();
    this.canvasPeer = null;
    this.clearPeerBindings();
    peer?.dispose();
    const connection = this.connection;
    this.connection = null;
    connection?.close();
    this.infoValue = null;
    this.statusListeners.clear();
    this.topicListeners.clear();
    this.requestHandlers.clear();
    this.canvasPeerListeners.clear();
  }

  private async open(): Promise<ComputeRuntimeInfo> {
    const descriptor = this.descriptorValue;
    if (descriptor === null) {
      throw new Error("No Mac runtime is published for this vault yet.");
    }
    this.updateStatus("connecting", null);
    const identity = await loadComputeIdentity(
      this.options.secrets,
      "canvas-drawing-ipad-identity"
    );
    const connection = this.options.peerFactory?.() ??
      new RTCPeerConnection({ iceServers: [] });
    this.connection = connection;
    const channel = connection.createDataChannel("canvas-drawing-compute", {
      ordered: true
    });
    channel.binaryType = "arraybuffer";
    const canvasPeerChannel = connection.createDataChannel(
      CANVAS_PEER_CHANNEL_LABEL,
      { ordered: true }
    );
    canvasPeerChannel.binaryType = "arraybuffer";
    const canvasPeer = new CanvasPeerChannel(
      canvasPeerChannel as unknown as CanvasPeerDataChannel,
      (frame) => {
        for (const listener of this.canvasPeerListeners) {
          listener(frame);
        }
      }
    );
    this.canvasPeer = canvasPeer;
    canvasPeerChannel.addEventListener("close", () => {
      if (this.canvasPeer === canvasPeer) {
        canvasPeer.dispose();
        this.canvasPeer = null;
      }
      if (
        this.connection === connection &&
        this.statusValue !== "disposed"
      ) {
        const error = new Error("Mac Canvas peer data channel was closed.");
        this.reset(error);
        this.updateStatus("failed", error);
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      }
    }, { once: true });
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    await waitForIceGathering(connection);
    const localOffer = connection.localDescription;
    if (localOffer === null) {
      throw new Error("iPad WebRTC offer is unavailable.");
    }
    const unsigned: Omit<ComputeOfferRequest, "signature"> = {
      protocol: COMPUTE_PROTOCOL_VERSION,
      hostId: descriptor.hostId,
      deviceId: identity.id,
      deviceName: this.options.deviceName,
      devicePublicKey: identity.publicKey,
      nonce: randomNonce(),
      offer: localOffer.toJSON()
    };
    const request: ComputeOfferRequest = {
      ...unsigned,
      signature: await signComputePayload(
        identity,
        offerSignaturePayload(unsigned)
      )
    };
    const response = await signal(descriptor.endpoints, request);
    if (
      response.hostId !== descriptor.hostId ||
      response.deviceId !== identity.id ||
      response.nonce !== request.nonce ||
      !(await verifyComputePayload(
        descriptor.publicKey,
        answerSignaturePayload(
          {
            protocol: response.protocol,
            hostId: response.hostId,
            deviceId: response.deviceId,
            nonce: response.nonce,
            answer: response.answer
          },
          request.offer
        ),
        response.signature
      ))
    ) {
      throw new Error("Mac compute answer identity is invalid.");
    }
    await connection.setRemoteDescription(response.answer);
    await Promise.all([
      waitForDataChannel(channel),
      waitForDataChannel(canvasPeerChannel)
    ]);
    if (this.statusValue === "disposed" || this.connection !== connection) {
      connection.close();
      throw new Error("Mobile compute connection was cancelled.");
    }
    const peer = new ComputeRpcPeer(channel as unknown as ComputeDataChannel);
    this.peer = peer;
    channel.addEventListener("close", () => {
      if (
        this.connection === connection &&
        this.statusValue !== "disposed"
      ) {
        const error = new Error("Mac compute data channel was closed.");
        this.reset(error);
        this.updateStatus("failed", error);
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      }
    }, { once: true });
    peer.handle("runtime.ping", () => null);
    for (const topic of this.topicListeners.keys()) {
      this.bindTopic(topic);
    }
    for (const method of this.requestHandlers.keys()) {
      this.bindHandler(method);
    }
    connection.addEventListener("connectionstatechange", () => {
      if (
        this.connection === connection &&
        this.statusValue !== "disposed" &&
        ["failed", "disconnected", "closed"].includes(connection.connectionState)
      ) {
        const error = new Error("Mac compute connection was lost.");
        this.reset(error);
        this.updateStatus("failed", error);
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      }
    });
    const info = decodeRuntimeInfo(
      await peer.request<unknown>("runtime.info", null)
    );
    if (info.hostId !== descriptor.hostId) {
      throw new Error("Mac runtime handshake is incompatible.");
    }
    this.infoValue = info;
    this.updateStatus("ready", null);
    this.clearReconnect();
    return info;
  }

  private reset(error: Error): void {
    const peer = this.peer;
    this.peer = null;
    this.canvasPeer?.dispose();
    this.canvasPeer = null;
    this.clearPeerBindings();
    peer?.dispose();
    const connection = this.connection;
    this.connection = null;
    connection?.close();
    this.infoValue = null;
    this.errorValue = error;
  }

  private bindTopic(topic: string): void {
    if (this.peer === null || this.peerTopicCleanups.has(topic)) {
      return;
    }
    this.peerTopicCleanups.set(
      topic,
      this.peer.subscribe(topic, (payload) => {
        for (const listener of this.topicListeners.get(topic) ?? []) {
          listener(payload);
        }
      })
    );
  }

  private bindHandler(method: string): void {
    const handler = this.requestHandlers.get(method);
    if (
      this.peer === null ||
      handler === undefined ||
      this.peerHandlerCleanups.has(method)
    ) {
      return;
    }
    this.peerHandlerCleanups.set(method, this.peer.handle(method, handler));
  }

  private clearPeerBindings(): void {
    for (const cleanup of this.peerTopicCleanups.values()) {
      cleanup();
    }
    for (const cleanup of this.peerHandlerCleanups.values()) {
      cleanup();
    }
    this.peerTopicCleanups.clear();
    this.peerHandlerCleanups.clear();
  }

  private scheduleReconnect(delayMs: number): void {
    if (
      !this.persistent ||
      this.statusValue === "disposed" ||
      this.descriptorValue === null ||
      this.peer !== null ||
      this.connectPromise !== null ||
      this.reconnectTimer !== null
    ) {
      return;
    }
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => undefined);
    }, delayMs);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private updateStatus(status: ComputeConnectorStatus, error: Error | null): void {
    this.statusValue = status;
    this.errorValue = error;
    for (const listener of this.statusListeners) {
      listener(status, error);
    }
  }
}

/** Keeps discovery local after the first valid shared-vault descriptor. */
export function resolveMobileRuntimeDescriptor(
  secrets: SecretStorage,
  published: MacRuntimeDescriptor | null
): MacRuntimeDescriptor | null {
  if (published !== null) {
    secrets.setSecret(RUNTIME_HOST_SECRET_ID, JSON.stringify(published));
    return published;
  }
  const cached = secrets.getSecret(RUNTIME_HOST_SECRET_ID);
  if (cached === null) {
    return null;
  }
  try {
    return decodeMacRuntimeDescriptor(JSON.parse(cached) as unknown);
  } catch {
    return null;
  }
}

export class RemoteCodexClient implements CodexClient {
  private readonly notifications = new Set<(value: CodexNotification) => void>();
  private readonly statuses = new Set<(
    status: CodexConnectionStatus,
    error: Error | null
  ) => void>();
  private account: CodexAccountState = {
    signedIn: false,
    requiresOpenaiAuth: true,
    accountType: null,
    planType: null
  };
  private serverRequestHandler: ServerRequestHandler | null = null;
  private readonly connectorCleanups: (() => void)[] = [];
  private disposed = false;

  constructor(private readonly connector: MobileComputeConnector) {
    this.connectorCleanups.push(
      connector.subscribe("codex.notification", (payload) => {
        const notification = payload as CodexNotification;
        for (const listener of this.notifications) {
          listener(notification);
        }
      }),
      connector.subscribe("codex.status", (payload) => {
        const value = payload as {
          readonly status?: CodexConnectionStatus;
          readonly error?: string | null;
          readonly account?: CodexAccountState;
        };
        if (value.account !== undefined) {
          this.account = value.account;
        }
        if (value.status !== undefined) {
          this.emitStatus(
            value.status,
            value.error == null ? null : new Error(value.error)
          );
        }
      }),
      connector.subscribeStatus((status, error) => {
        this.emitStatus(connectorCodexStatus(status), error);
      })
    );
    connector.handle("codex.serverRequest", (params) => {
      if (this.serverRequestHandler === null) {
        return null;
      }
      return this.serverRequestHandler(params as CodexServerRequest);
    });
  }

  get connectionStatus(): CodexConnectionStatus {
    return connectorCodexStatus(this.connector.status);
  }

  get connectionError(): Error | null {
    return this.connector.error;
  }

  get accountState(): CodexAccountState {
    return this.account;
  }

  subscribeNotifications(listener: (value: CodexNotification) => void): () => void {
    this.notifications.add(listener);
    return () => this.notifications.delete(listener);
  }

  subscribeStatus(listener: (
    status: CodexConnectionStatus,
    error: Error | null
  ) => void): () => void {
    this.statuses.add(listener);
    listener(this.connectionStatus, this.connectionError);
    return () => this.statuses.delete(listener);
  }

  setServerRequestHandler(handler: ServerRequestHandler | null): void {
    this.serverRequestHandler = handler;
  }

  async start(): Promise<CodexAccountState> {
    this.assertLive();
    this.account = await this.connector.request<CodexAccountState>(
      "codex.start",
      null
    );
    return this.account;
  }

  async readAccount(): Promise<CodexAccountState> {
    this.account = await this.connector.request<CodexAccountState>(
      "codex.readAccount",
      null
    );
    return this.account;
  }

  loginChatGPT(): Promise<CodexLoginStart> {
    return this.connector.request("codex.loginChatGPT", null);
  }

  startThread(input: {
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult> {
    return this.connector.request("codex.startThread", {
      developerInstructions: input.developerInstructions
    });
  }

  resumeThread(input: {
    readonly threadId: string;
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult> {
    return this.connector.request("codex.resumeThread", {
      threadId: input.threadId,
      developerInstructions: input.developerInstructions
    });
  }

  readThread(threadId: string): Promise<CodexThreadResult> {
    return this.connector.request("codex.readThread", { threadId });
  }

  nameThread(threadId: string, name: string): Promise<void> {
    return this.connector.request("codex.nameThread", { threadId, name });
  }

  startTurn(input: CodexTurnStartInput): Promise<CodexTurn> {
    return this.connector.request("codex.startTurn", input);
  }

  steerTurn(input: CodexTurnSteerInput): Promise<string> {
    return this.connector.request("codex.steerTurn", input);
  }

  compactThread(threadId: string): Promise<void> {
    return this.connector.request("codex.compactThread", { threadId });
  }

  interruptTurn(threadId: string, turnId: string): Promise<void> {
    return this.connector.request("codex.interruptTurn", { threadId, turnId });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const cleanup of this.connectorCleanups) {
      cleanup();
    }
    this.connectorCleanups.length = 0;
    this.connector.handle("codex.serverRequest", null);
    this.notifications.clear();
    this.statuses.clear();
    this.serverRequestHandler = null;
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("Remote Codex client is disposed.");
    }
  }

  private emitStatus(
    status: CodexConnectionStatus,
    error: Error | null
  ): void {
    for (const listener of this.statuses) {
      listener(status, error);
    }
  }
}

export class RemoteWorkspaceAgentFiles implements WorkspaceAgentFileHost {
  constructor(private readonly connector: MobileComputeConnector) {}

  get workspaceRoot(): string {
    return this.connector.info?.workspaceRoot ?? "/vault";
  }

  resolvePath(candidate: string): string {
    if (candidate.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(candidate)) {
      return candidate;
    }
    return `${this.workspaceRoot.replace(/[\\/]+$/u, "")}/${candidate.replace(/^\/+/, "")}`;
  }

  async writeImage(label: string, bytes: Uint8Array): Promise<string> {
    return this.connector.request("files.writeImage", {
      label,
      base64: encodeBase64(bytes)
    });
  }

  dispose(): void {}
}

async function signal(
  endpoints: readonly string[],
  offer: ComputeOfferRequest
): Promise<ComputeOfferResponse> {
  const errors: string[] = [];
  for (const endpoint of endpoints) {
    try {
      const response = await requestUrl({
        url: endpoint,
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify(offer),
        throw: false
      });
      if (response.status < 200 || response.status >= 300) {
        const detail = errorResponseMessage(response.json);
        errors.push(
          `${endpoint}: ${detail ?? `HTTP ${String(response.status)}`}`
        );
        continue;
      }
      return decodeOfferResponse(response.json);
    } catch (error) {
      errors.push(`${endpoint}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(
    errors.length === 0
      ? "The Mac runtime published no signaling endpoint."
      : `Mac runtime was not reached. ${errors.join("; ")}`
  );
}

function errorResponseMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const message = (value as Record<string, unknown>).error;
  return typeof message === "string" && message.length > 0 ? message : null;
}

function decodeOfferResponse(value: unknown): ComputeOfferResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Mac signaling response is invalid.");
  }
  const input = value as Record<string, unknown>;
  const answer = input.answer;
  if (
    input.protocol !== COMPUTE_PROTOCOL_VERSION ||
    typeof input.hostId !== "string" ||
    typeof input.deviceId !== "string" ||
    typeof input.nonce !== "string" ||
    typeof input.signature !== "string" ||
    typeof answer !== "object" ||
    answer === null ||
    Array.isArray(answer) ||
    (answer as Record<string, unknown>).type !== "answer" ||
    typeof (answer as Record<string, unknown>).sdp !== "string"
  ) {
    throw new Error("Mac signaling response fields are invalid.");
  }
  return {
    protocol: COMPUTE_PROTOCOL_VERSION,
    hostId: input.hostId,
    deviceId: input.deviceId,
    nonce: input.nonce,
    answer: {
      type: "answer",
      sdp: (answer as Record<string, unknown>).sdp as string
    },
    signature: input.signature
  };
}

function decodeRuntimeInfo(value: unknown): ComputeRuntimeInfo {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Mac runtime info is invalid.");
  }
  const input = value as Record<string, unknown>;
  if (
    input.protocol !== COMPUTE_PROTOCOL_VERSION ||
    typeof input.hostId !== "string" ||
    typeof input.workspaceRoot !== "string" ||
    typeof input.codexAvailable !== "boolean" ||
    typeof input.jupyterAvailable !== "boolean"
  ) {
    throw new Error("Mac runtime info fields are invalid.");
  }
  return {
    protocol: COMPUTE_PROTOCOL_VERSION,
    hostId: input.hostId,
    workspaceRoot: input.workspaceRoot,
    codexAvailable: input.codexAvailable,
    jupyterAvailable: input.jupyterAvailable
  };
}

function connectorCodexStatus(
  status: ComputeConnectorStatus
): CodexConnectionStatus {
  switch (status) {
    case "idle":
      return "idle";
    case "connecting":
      return "starting";
    case "ready":
      return "ready";
    case "failed":
      return "failed";
    case "disposed":
      return "disposed";
  }
}

async function waitForIceGathering(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === "complete") {
    return;
  }
  await new Promise<void>((resolve) => {
    const timeout = globalThis.setTimeout(finish, 5_000);
    function finish(): void {
      globalThis.clearTimeout(timeout);
      connection.removeEventListener("icegatheringstatechange", changed);
      resolve();
    }
    function changed(): void {
      if (connection.iceGatheringState === "complete") {
        finish();
      }
    }
    connection.addEventListener("icegatheringstatechange", changed);
  });
}

async function waitForDataChannel(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState === "open") {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      cleanup();
      reject(new Error("Mac compute data channel did not open in time."));
    }, 10_000);
    const opened = (): void => {
      cleanup();
      resolve();
    };
    const failed = (): void => {
      cleanup();
      reject(new Error("Mac compute data channel closed during setup."));
    };
    const cleanup = (): void => {
      globalThis.clearTimeout(timeout);
      channel.removeEventListener("open", opened);
      channel.removeEventListener("close", failed);
    };
    channel.addEventListener("open", opened);
    channel.addEventListener("close", failed);
  });
}

function randomNonce(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return encodeBase64(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function encodeBase64(bytes: Uint8Array): string {
  let result = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(result);
}
