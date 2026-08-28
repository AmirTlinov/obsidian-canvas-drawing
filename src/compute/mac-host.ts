import { Platform } from "obsidian";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      http: require("node:http") as typeof import("node:http"),
      os: require("node:os") as typeof import("node:os")
    }
  : null;
if (nodeModules === null) {
  throw new Error("The Mac compute host is available on desktop only.");
}
const { createServer } = nodeModules.http;
const { networkInterfaces } = nodeModules.os;

type IncomingMessage = import("node:http").IncomingMessage;
type ServerResponse = import("node:http").ServerResponse;

import {
  COMPUTE_PROTOCOL_VERSION,
  answerSignaturePayload,
  offerSignaturePayload,
  stableMacRuntimePorts
} from "./contract";
import {
  loadComputeIdentity,
  publicKeyFingerprint,
  signComputePayload,
  verifyComputePayload
} from "./identity";
import { ComputeRpcPeer } from "./rpc";
import { MacJupyterProxy } from "./mac-jupyter-proxy";
import {
  CANVAS_FILE_APPLY_METHOD,
  CanvasFileSynchronizer
} from "./canvas-file-sync";
import {
  CANVAS_PEER_CHANNEL_LABEL,
  CanvasPeerChannel
} from "./canvas-peer";

import type { App } from "obsidian";
import type {
  CodexClient,
  JsonValue
} from "../agent/codex-app-server-client";
import type { WorkspaceAgentFileHost } from "../agent/workspace-agent-feature";
import type { NotebookRuntimeHost } from "../notebook/runtime-host";
import type {
  ComputeOfferRequest,
  ComputeOfferResponse,
  ComputeRuntimeInfo,
  MacRuntimeDescriptor
} from "./contract";
import type {
  CanvasPeerDataChannel,
  CanvasPeerFrame
} from "./canvas-peer";
const OFFER_PATH = "/canvas-drawing/compute/offer";
const COMPUTE_CHANNEL_LABEL = "canvas-drawing-compute";
const MAX_SIGNALING_BYTES = 1_000_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export interface MacComputeHostOptions {
  readonly app: App;
  readonly hostName: string;
  readonly files: WorkspaceAgentFileHost;
  readonly createCodexClient: () => CodexClient;
  readonly notebookRuntimeHost: NotebookRuntimeHost;
  readonly onCanvasSyncError: (message: string, error: unknown) => void;
  readonly onCanvasPeer: (frame: CanvasPeerFrame) => void;
  readonly approveDevice: (device: {
    readonly id: string;
    readonly name: string;
    readonly fingerprint: string;
  }) => Promise<boolean>;
  readonly publishDescriptor: (
    descriptor: MacRuntimeDescriptor
  ) => Promise<void>;
  readonly port?: number;
  readonly peerFactory?: () => RTCPeerConnection;
}

/**
 * One Mac-side execution owner. Signaling only establishes an authenticated
 * WebRTC channel; every executable capability is an explicit RPC handler.
 */
export class MacComputeHost {
  private readonly connections = new Set<RTCPeerConnection>();
  private readonly sessions = new Set<MacComputeSession>();
  private server: ReturnType<typeof createServer> | null = null;
  private identity: Awaited<ReturnType<typeof loadComputeIdentity>> | null = null;
  private descriptorValue: MacRuntimeDescriptor | null = null;
  private disposed = false;

  constructor(private readonly options: MacComputeHostOptions) {}

  get descriptor(): MacRuntimeDescriptor | null {
    return this.descriptorValue;
  }

  getDiagnostics(): {
    readonly running: boolean;
    readonly descriptor: MacRuntimeDescriptor | null;
    readonly connections: number;
    readonly sessions: number;
  } {
    return {
      running: this.server?.listening === true,
      descriptor: this.descriptorValue,
      connections: [...this.connections].filter(
        (connection) => connection.connectionState === "connected"
      ).length,
      sessions: this.sessions.size
    };
  }

  /** Sends one local Canvas interaction frame to every connected mobile view. */
  sendCanvasPeer(frame: CanvasPeerFrame): boolean {
    let sent = false;
    for (const session of this.sessions) {
      sent = session.sendCanvasPeer(frame) || sent;
    }
    return sent;
  }

  async start(): Promise<MacRuntimeDescriptor> {
    if (this.descriptorValue !== null) {
      return this.descriptorValue;
    }
    if (this.disposed) {
      throw new Error("Mac compute host is disposed.");
    }
    this.identity = await loadComputeIdentity(
      this.options.app.secretStorage,
      "canvas-drawing-mac-identity"
    );
    const server = createServer((request, response) => {
      void this.handleHttp(request, response);
    });
    this.server = server;
    const configuredPort = this.options.port;
    await listenForSignaling(
      server,
      configuredPort === undefined
        ? stableMacRuntimePorts(
            this.identity.id,
            this.options.app.vault.getName()
          )
        : [configuredPort]
    );
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Mac compute host did not receive a TCP port.");
    }
    const endpoints = runtimeEndpoints(this.options.hostName, address.port);
    const descriptor: MacRuntimeDescriptor = {
      protocol: COMPUTE_PROTOCOL_VERSION,
      hostId: this.identity.id,
      name: this.options.hostName,
      endpoints,
      publicKey: this.identity.publicKey,
      updatedAt: new Date().toISOString()
    };
    this.descriptorValue = descriptor;
    await this.options.publishDescriptor(descriptor);
    return descriptor;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const session of this.sessions) {
      session.dispose();
    }
    this.sessions.clear();
    for (const connection of this.connections) {
      connection.close();
    }
    this.connections.clear();
    this.server?.close();
    this.server = null;
    this.descriptorValue = null;
  }

  private async handleHttp(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "content-type");
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "OPTIONS") {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method !== "POST" || request.url !== OFFER_PATH) {
      respondJson(response, 404, { error: "not_found" });
      return;
    }
    try {
      const body = await readRequestBody(request, MAX_SIGNALING_BYTES);
      const offer = decodeOfferRequest(JSON.parse(body) as unknown);
      const answer = await this.acceptOffer(offer);
      respondJson(response, 200, answer);
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private async acceptOffer(
    offer: ComputeOfferRequest
  ): Promise<ComputeOfferResponse> {
    const identity = this.identity;
    if (identity === null || offer.hostId !== identity.id) {
      throw new Error("The compute offer names a different Mac host.");
    }
    const unsignedOffer: Omit<ComputeOfferRequest, "signature"> = {
      protocol: offer.protocol,
      hostId: offer.hostId,
      deviceId: offer.deviceId,
      deviceName: offer.deviceName,
      devicePublicKey: offer.devicePublicKey,
      nonce: offer.nonce,
      offer: offer.offer
    };
    if (
      !(await verifyComputePayload(
        offer.devicePublicKey,
        offerSignaturePayload(unsignedOffer),
        offer.signature
      ))
    ) {
      throw new Error("The iPad compute offer signature is invalid.");
    }
    const fingerprint = await publicKeyFingerprint(offer.devicePublicKey);
    const approvalId = approvalSecretId(fingerprint);
    if (this.options.app.secretStorage.getSecret(approvalId) !== "approved") {
      const approved = await this.options.approveDevice({
        id: offer.deviceId,
        name: offer.deviceName,
        fingerprint
      });
      if (!approved) {
        throw new Error("Mac owner declined this iPad compute request.");
      }
      this.options.app.secretStorage.setSecret(approvalId, "approved");
    }

    const connection = this.options.peerFactory?.() ??
      new RTCPeerConnection({ iceServers: [] });
    this.connections.add(connection);
    let controlSession: MacComputeSession | null = null;
    let pendingCanvasPeerChannel: RTCDataChannel | null = null;
    let disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
    let connectionClosed = false;
    const handshakeTimer = globalThis.setTimeout(() => {
      if (connection.connectionState !== "connected") {
        closeConnection();
      }
    }, 30_000);
    const closeConnection = (): void => {
      if (connectionClosed) {
        return;
      }
      connectionClosed = true;
      globalThis.clearTimeout(handshakeTimer);
      if (disconnectedTimer !== null) {
        globalThis.clearTimeout(disconnectedTimer);
        disconnectedTimer = null;
      }
      controlSession?.dispose();
      controlSession = null;
      if (
        pendingCanvasPeerChannel !== null &&
        pendingCanvasPeerChannel.readyState !== "closed"
      ) {
        pendingCanvasPeerChannel.close();
      }
      pendingCanvasPeerChannel = null;
      this.connections.delete(connection);
      if (connection.connectionState !== "closed") {
        connection.close();
      }
    };
    const startControlChannel = (channel: RTCDataChannel): void => {
      if (connectionClosed || controlSession !== null) {
        channel.close();
        return;
      }
      channel.addEventListener("close", closeConnection, { once: true });
      const session = new MacComputeSession({
        channel,
        app: this.options.app,
        files: this.options.files,
        workspaceRoot: this.options.files.workspaceRoot,
        hostId: identity.id,
        createCodexClient: this.options.createCodexClient,
        notebookRuntimeHost: this.options.notebookRuntimeHost,
        onCanvasSyncError: this.options.onCanvasSyncError,
        onCanvasPeer: (frame) => {
          this.options.onCanvasPeer(frame);
          for (const peer of this.sessions) {
            if (peer !== session) {
              peer.sendCanvasPeer(frame);
            }
          }
        },
        onDispose: (disposed) => {
          if (controlSession === disposed) {
            controlSession = null;
          }
          this.sessions.delete(disposed);
        }
      });
      if (session.isDisposed) {
        channel.close();
        return;
      }
      controlSession = session;
      this.sessions.add(session);
      if (pendingCanvasPeerChannel !== null) {
        session.attachCanvasPeerChannel(pendingCanvasPeerChannel);
        pendingCanvasPeerChannel = null;
      }
    };
    const startCanvasPeerChannel = (channel: RTCDataChannel): void => {
      if (connectionClosed) {
        channel.close();
        return;
      }
      if (controlSession !== null) {
        controlSession.attachCanvasPeerChannel(channel);
        return;
      }
      if (pendingCanvasPeerChannel !== null) {
        pendingCanvasPeerChannel.close();
      }
      pendingCanvasPeerChannel = channel;
      channel.addEventListener("close", () => {
        if (pendingCanvasPeerChannel === channel) {
          pendingCanvasPeerChannel = null;
        }
      }, { once: true });
    };
    connection.addEventListener("datachannel", (event) => {
      const channel = event.channel;
      channel.binaryType = "arraybuffer";
      const start = (): void => {
        if (channel.label === COMPUTE_CHANNEL_LABEL) {
          startControlChannel(channel);
        } else if (channel.label === CANVAS_PEER_CHANNEL_LABEL) {
          startCanvasPeerChannel(channel);
        } else {
          channel.close();
        }
      };
      if (channel.readyState === "open") {
        start();
      } else {
        channel.addEventListener("open", start, { once: true });
      }
    });
    connection.addEventListener("connectionstatechange", () => {
      if (connection.connectionState === "connected") {
        globalThis.clearTimeout(handshakeTimer);
        if (disconnectedTimer !== null) {
          globalThis.clearTimeout(disconnectedTimer);
          disconnectedTimer = null;
        }
      } else if (connection.connectionState === "disconnected") {
        disconnectedTimer ??= globalThis.setTimeout(closeConnection, 15_000);
      } else if (["closed", "failed"].includes(connection.connectionState)) {
        closeConnection();
      }
    });
    await connection.setRemoteDescription(offer.offer);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    await waitForIceGathering(connection);
    const local = connection.localDescription;
    if (local === null) {
      throw new Error("Mac WebRTC answer is unavailable.");
    }
    const unsignedResponse: Omit<ComputeOfferResponse, "signature"> = {
      protocol: COMPUTE_PROTOCOL_VERSION,
      hostId: identity.id,
      deviceId: offer.deviceId,
      nonce: offer.nonce,
      answer: local.toJSON()
    };
    return {
      ...unsignedResponse,
      signature: await signComputePayload(
        identity,
        answerSignaturePayload(unsignedResponse, offer.offer)
      )
    };
  }
}

interface MacComputeSessionOptions {
  readonly channel: RTCDataChannel;
  readonly app: App;
  readonly files: WorkspaceAgentFileHost;
  readonly workspaceRoot: string;
  readonly hostId: string;
  readonly createCodexClient: () => CodexClient;
  readonly notebookRuntimeHost: NotebookRuntimeHost;
  readonly onCanvasSyncError: (message: string, error: unknown) => void;
  readonly onCanvasPeer: (frame: CanvasPeerFrame) => void;
  readonly onDispose: (session: MacComputeSession) => void;
}

class MacComputeSession {
  private readonly rpc: ComputeRpcPeer;
  private readonly codex: CodexClient;
  private readonly jupyter: MacJupyterProxy;
  private readonly canvasFiles: CanvasFileSynchronizer;
  private readonly canvasFilesReady: Promise<void>;
  private readonly unsubscribes: (() => void)[] = [];
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private canvasPeer: CanvasPeerChannel | null = null;
  private canvasPeerDataChannel: RTCDataChannel | null = null;
  private heartbeatPending = false;
  private disposed = false;

  constructor(private readonly options: MacComputeSessionOptions) {
    this.rpc = new ComputeRpcPeer(options.channel);
    this.jupyter = new MacJupyterProxy(this.rpc, options.notebookRuntimeHost);
    this.canvasFiles = new CanvasFileSynchronizer({
      app: options.app,
      send: (version) => this.rpc.request(CANVAS_FILE_APPLY_METHOD, version),
      onError: options.onCanvasSyncError
    });
    this.canvasFilesReady = this.canvasFiles.start();
    this.codex = options.createCodexClient();
    this.codex.setServerRequestHandler((request) =>
      this.rpc.request<JsonValue>("codex.serverRequest", request)
    );
    this.unsubscribes.push(
      this.codex.subscribeNotifications((notification) => {
        this.rpc.emit("codex.notification", notification);
      }),
      this.codex.subscribeStatus((status, error) => {
        this.rpc.emit("codex.status", {
          status,
          error: error?.message ?? null,
          account: this.codex.accountState
        });
      })
    );
    this.registerHandlers();
    this.heartbeat = globalThis.setInterval(() => {
      void this.checkHeartbeat();
    }, 10_000);
    options.channel.addEventListener("close", () => this.dispose(), {
      once: true
    });
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  attachCanvasPeerChannel(channel: RTCDataChannel): void {
    if (this.disposed) {
      channel.close();
      return;
    }
    this.canvasPeer?.dispose(true);
    const canvasPeer = new CanvasPeerChannel(
      channel as unknown as CanvasPeerDataChannel,
      this.options.onCanvasPeer
    );
    this.canvasPeer = canvasPeer;
    this.canvasPeerDataChannel = channel;
    channel.addEventListener("close", () => {
      if (this.canvasPeer === canvasPeer) {
        canvasPeer.dispose();
        this.canvasPeer = null;
        this.canvasPeerDataChannel = null;
      }
    }, { once: true });
  }

  sendCanvasPeer(frame: CanvasPeerFrame): boolean {
    return this.canvasPeer?.send(frame) ?? false;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    globalThis.clearInterval(this.heartbeat);
    this.options.onDispose(this);
    for (const unsubscribe of this.unsubscribes) {
      unsubscribe();
    }
    this.codex.setServerRequestHandler(null);
    this.codex.dispose();
    this.jupyter.dispose();
    this.canvasFiles.dispose();
    this.canvasPeer?.dispose();
    this.canvasPeer = null;
    if (
      this.canvasPeerDataChannel !== null &&
      this.canvasPeerDataChannel.readyState !== "closed"
    ) {
      this.canvasPeerDataChannel.close();
    }
    this.canvasPeerDataChannel = null;
    this.rpc.dispose();
  }

  private async checkHeartbeat(): Promise<void> {
    if (this.disposed || this.heartbeatPending) {
      return;
    }
    this.heartbeatPending = true;
    try {
      await this.rpc.request("runtime.ping", null, 5_000);
    } catch {
      this.dispose();
    } finally {
      this.heartbeatPending = false;
    }
  }

  private registerHandlers(): void {
    const handle = (method: string, action: (params: unknown) => unknown) => {
      this.unsubscribes.push(this.rpc.handle(method, action));
    };
    handle("runtime.info", () => ({
      protocol: COMPUTE_PROTOCOL_VERSION,
      hostId: this.options.hostId,
      workspaceRoot: this.options.workspaceRoot,
      codexAvailable: true,
      jupyterAvailable: true
    } satisfies ComputeRuntimeInfo));
    handle("files.writeImage", async (params) => {
      const input = record(params, "files.writeImage");
      const label = stringField(input, "label");
      const bytes = decodeBase64(stringField(input, "base64"));
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new Error("Remote image exceeds the 20 MB limit.");
      }
      return this.options.files.writeImage(label, bytes);
    });
    handle(CANVAS_FILE_APPLY_METHOD, async (params) => {
      await this.canvasFilesReady;
      return this.canvasFiles.receive(params);
    });
    handle("codex.start", () => this.codex.start());
    handle("codex.readAccount", () => this.codex.readAccount());
    handle("codex.loginChatGPT", () => this.codex.loginChatGPT());
    handle("codex.startThread", (params) => {
      const input = record(params, "codex.startThread");
      return this.codex.startThread({
        cwd: this.options.workspaceRoot,
        developerInstructions: stringField(input, "developerInstructions")
      });
    });
    handle("codex.resumeThread", (params) => {
      const input = record(params, "codex.resumeThread");
      return this.codex.resumeThread({
        threadId: stringField(input, "threadId"),
        cwd: this.options.workspaceRoot,
        developerInstructions: stringField(input, "developerInstructions")
      });
    });
    handle("codex.readThread", (params) =>
      this.codex.readThread(stringField(record(params, "codex.readThread"), "threadId"))
    );
    handle("codex.nameThread", async (params) => {
      const input = record(params, "codex.nameThread");
      await this.codex.nameThread(
        stringField(input, "threadId"),
        stringField(input, "name")
      );
      return null;
    });
    handle("codex.startTurn", (params) =>
      this.codex.startTurn(params as Parameters<CodexClient["startTurn"]>[0])
    );
    handle("codex.steerTurn", (params) =>
      this.codex.steerTurn(params as Parameters<CodexClient["steerTurn"]>[0])
    );
    handle("codex.compactThread", async (params) => {
      await this.codex.compactThread(
        stringField(record(params, "codex.compactThread"), "threadId")
      );
      return null;
    });
    handle("codex.interruptTurn", async (params) => {
      const input = record(params, "codex.interruptTurn");
      await this.codex.interruptTurn(
        stringField(input, "threadId"),
        stringField(input, "turnId")
      );
      return null;
    });
  }
}

function runtimeEndpoints(hostName: string, port: number): readonly string[] {
  const endpoints = new Set<string>([
    `http://${hostName.endsWith(".local") ? hostName : `${hostName}.local`}:${String(port)}${OFFER_PATH}`
  ]);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) {
        endpoints.add(`http://${address.address}:${String(port)}${OFFER_PATH}`);
      }
    }
  }
  return [...endpoints];
}

async function listenForSignaling(
  server: ReturnType<typeof createServer>,
  ports: readonly number[]
): Promise<void> {
  let lastError: unknown = null;
  for (const port of ports) {
    try {
      await listenOnPort(server, port);
      return;
    } catch (error) {
      lastError = error;
      if (errorCode(error) !== "EADDRINUSE") {
        throw error;
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Mac compute host found no available private port.");
}

function listenOnPort(
  server: ReturnType<typeof createServer>,
  port: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "0.0.0.0");
  });
}

function errorCode(error: unknown): string | null {
  return typeof error === "object" && error !== null && "code" in error &&
    typeof error.code === "string"
    ? error.code
    : null;
}

function approvalSecretId(fingerprint: string): string {
  return `canvas-drawing-approved-${fingerprint.slice(0, 32)}`;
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

function decodeOfferRequest(value: unknown): ComputeOfferRequest {
  const input = record(value, "compute offer");
  if (input.protocol !== COMPUTE_PROTOCOL_VERSION) {
    throw new Error("Unsupported compute protocol version.");
  }
  const offer = record(input.offer, "compute offer SDP");
  if (offer.type !== "offer" || typeof offer.sdp !== "string") {
    throw new Error("Compute offer SDP is invalid.");
  }
  return {
    protocol: COMPUTE_PROTOCOL_VERSION,
    hostId: stringField(input, "hostId"),
    deviceId: stringField(input, "deviceId"),
    deviceName: stringField(input, "deviceName"),
    devicePublicKey: record(input.devicePublicKey, "device public key"),
    nonce: stringField(input, "nonce"),
    offer: { type: "offer", sdp: offer.sdp },
    signature: stringField(input, "signature")
  };
}

async function readRequestBody(
  request: IncomingMessage,
  limit: number
): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const rawChunk of request) {
    const chunk: unknown = rawChunk;
    const buffer = typeof chunk === "string"
      ? Buffer.from(chunk)
      : chunk instanceof Uint8Array
        ? Buffer.from(chunk)
        : null;
    if (buffer === null) {
      throw new Error("Compute signaling request contains invalid bytes.");
    }
    bytes += buffer.byteLength;
    if (bytes > limit) {
      throw new Error("Compute signaling request is too large.");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function respondJson(
  response: ServerResponse,
  status: number,
  value: unknown
): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(value));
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

function decodeBase64(value: string): Uint8Array {
  const bytes = Buffer.from(value, "base64");
  return Uint8Array.from(bytes);
}
