import { Platform } from "obsidian";
import pluginManifest from "../../manifest.json";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      childProcess: require("node:child_process") as typeof import("node:child_process"),
      fileSystem: require("node:fs") as typeof import("node:fs"),
      os: require("node:os") as typeof import("node:os"),
      path: require("node:path") as typeof import("node:path"),
      readline: require("node:readline") as typeof import("node:readline")
    }
  : null;
if (nodeModules === null) {
  throw new Error("The local Codex client is available on desktop only.");
}
const { spawn } = nodeModules.childProcess;
const { accessSync, constants } = nodeModules.fileSystem;
const { os, path, readline } = nodeModules;

type ChildProcessWithoutNullStreams =
  import("node:child_process").ChildProcessWithoutNullStreams;
type ReadlineInterface = import("node:readline").Interface;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface CodexAccountState {
  readonly signedIn: boolean;
  readonly requiresOpenaiAuth: boolean;
  readonly accountType: string | null;
  readonly planType: string | null;
}

export type CodexConnectionStatus =
  | "idle"
  | "starting"
  | "ready"
  | "failed"
  | "disposed";

export interface CodexNotification {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface CodexServerRequest {
  readonly id: number | string;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface CodexThreadItem {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface CodexTurn {
  readonly id: string;
  readonly status: string;
  readonly items: readonly CodexThreadItem[];
}

export interface CodexThread {
  readonly id: string;
  readonly cwd: string;
  readonly turns: readonly CodexTurn[];
  readonly name: string | null;
}

export interface CodexThreadResult {
  readonly thread: CodexThread;
}

export interface CodexTurnStartInput {
  readonly threadId: string;
  readonly prompt: string;
  readonly applicationContext: string;
  readonly imagePaths?: readonly string[];
}

export interface CodexTurnSteerInput {
  readonly threadId: string;
  readonly turnId: string;
  readonly prompt: string;
  readonly imagePaths: readonly string[];
}

export interface CodexLoginStart {
  readonly loginId: string;
  readonly authUrl: string;
}

export interface CodexAppServerClientOptions {
  readonly command?: string;
  readonly requestTimeoutMs?: number;
  readonly spawnProcess?: () => ChildProcessWithoutNullStreams;
}

/**
 * Product-facing Codex contract. The desktop implementation owns a local
 * app-server process; mobile implementations can carry the same protocol over
 * a trusted compute connection without changing the chat domain.
 */
export interface CodexClient {
  readonly connectionStatus: CodexConnectionStatus;
  readonly connectionError: Error | null;
  readonly accountState: CodexAccountState;
  subscribeNotifications(listener: NotificationListener): () => void;
  subscribeStatus(listener: StatusListener): () => void;
  setServerRequestHandler(handler: ServerRequestHandler | null): void;
  start(): Promise<CodexAccountState>;
  readAccount(): Promise<CodexAccountState>;
  loginChatGPT(): Promise<CodexLoginStart>;
  startThread(input: {
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult>;
  resumeThread(input: {
    readonly threadId: string;
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult>;
  readThread(threadId: string): Promise<CodexThreadResult>;
  nameThread(threadId: string, name: string): Promise<void>;
  startTurn(input: CodexTurnStartInput): Promise<CodexTurn>;
  steerTurn(input: CodexTurnSteerInput): Promise<string>;
  compactThread(threadId: string): Promise<void>;
  interruptTurn(threadId: string, turnId: string): Promise<void>;
  dispose(): void;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

export type NotificationListener = (notification: CodexNotification) => void;
export type StatusListener = (
  status: CodexConnectionStatus,
  error: Error | null
) => void;
export type ServerRequestHandler = (
  request: CodexServerRequest
) => Promise<JsonValue> | JsonValue;

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * The single owner of the local `codex app-server` process and its JSON-RPC
 * stream. Product code consumes narrow thread, turn, auth and notification
 * methods instead of depending on protocol framing or process lifetime.
 */
export class CodexAppServerClient implements CodexClient {
  private readonly notifications = new Set<NotificationListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly pending = new Map<number, PendingRequest>();
  private process: ChildProcessWithoutNullStreams | null = null;
  private lines: ReadlineInterface | null = null;
  private startPromise: Promise<CodexAccountState> | null = null;
  private requestId = 0;
  private status: CodexConnectionStatus = "idle";
  private statusError: Error | null = null;
  private serverRequestHandler: ServerRequestHandler | null = null;
  private account: CodexAccountState = {
    signedIn: false,
    requiresOpenaiAuth: true,
    accountType: null,
    planType: null
  };

  constructor(private readonly options: CodexAppServerClientOptions = {}) {}

  get connectionStatus(): CodexConnectionStatus {
    return this.status;
  }

  get connectionError(): Error | null {
    return this.statusError;
  }

  get accountState(): CodexAccountState {
    return this.account;
  }

  subscribeNotifications(listener: NotificationListener): () => void {
    this.notifications.add(listener);
    return () => this.notifications.delete(listener);
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status, this.statusError);
    return () => this.statusListeners.delete(listener);
  }

  setServerRequestHandler(handler: ServerRequestHandler | null): void {
    this.serverRequestHandler = handler;
  }

  start(): Promise<CodexAccountState> {
    if (this.status === "disposed") {
      return Promise.reject(new Error("Codex app-server client is disposed."));
    }
    if (this.status === "ready") {
      return Promise.resolve(this.account);
    }
    if (this.startPromise !== null) {
      return this.startPromise;
    }
    this.startPromise = this.startProcess().catch((error: unknown) => {
      const normalized = errorMessage(error, "Codex app-server could not start.");
      this.fail(normalized);
      throw normalized;
    }).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async readAccount(): Promise<CodexAccountState> {
    await this.requireReady();
    const result = await this.request("account/read", {
      refreshToken: false
    });
    this.account = decodeAccountState(result);
    return this.account;
  }

  async loginChatGPT(): Promise<CodexLoginStart> {
    await this.requireReady();
    const result = asRecord(await this.request("account/login/start", {
      type: "chatgpt",
      useHostedLoginSuccessPage: true,
      appBrand: "codex"
    }), "account/login/start result");
    const loginId = stringField(result, "loginId");
    const authUrl = stringField(result, "authUrl");
    return { loginId, authUrl };
  }

  async startThread(input: {
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult> {
    await this.requireReady();
    const result = await this.request("thread/start", {
      cwd: input.cwd,
      sandbox: "read-only",
      approvalPolicy: "on-request",
      developerInstructions: input.developerInstructions,
      serviceName: "Obsidian Codex",
      threadSource: "obsidian-codex"
    });
    return decodeThreadResult(result);
  }

  async resumeThread(input: {
    readonly threadId: string;
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<CodexThreadResult> {
    await this.requireReady();
    const result = await this.request("thread/resume", {
      threadId: input.threadId,
      cwd: input.cwd,
      sandbox: "read-only",
      approvalPolicy: "on-request",
      developerInstructions: input.developerInstructions
    });
    return decodeThreadResult(result);
  }

  async readThread(threadId: string): Promise<CodexThreadResult> {
    await this.requireReady();
    return decodeThreadResult(await this.request("thread/read", {
      threadId,
      includeTurns: true
    }));
  }

  async nameThread(threadId: string, name: string): Promise<void> {
    await this.requireReady();
    await this.request("thread/name/set", { threadId, name });
  }

  async startTurn(input: CodexTurnStartInput): Promise<CodexTurn> {
    await this.requireReady();
    const result = asRecord(await this.request("turn/start", {
      threadId: input.threadId,
      input: turnInputs(
        input.prompt,
        input.applicationContext,
        input.imagePaths ?? []
      ),
      sandboxPolicy: {
        type: "readOnly",
        networkAccess: false
      }
    }), "turn/start result");
    return decodeTurn(asRecord(result.turn, "turn/start turn"));
  }

  async steerTurn(input: CodexTurnSteerInput): Promise<string> {
    await this.requireReady();
    const result = asRecord(await this.request("turn/steer", {
      threadId: input.threadId,
      expectedTurnId: input.turnId,
      input: turnInputs(input.prompt, null, input.imagePaths)
    }), "turn/steer result");
    return stringField(result, "turnId");
  }

  async compactThread(threadId: string): Promise<void> {
    await this.requireReady();
    await this.request("thread/compact/start", { threadId });
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.requireReady();
    await this.request("turn/interrupt", { threadId, turnId });
  }

  dispose(): void {
    if (this.status === "disposed") {
      return;
    }
    this.updateStatus("disposed", null);
    const error = new Error("Codex app-server client was disposed.");
    this.rejectPending(error);
    this.lines?.close();
    this.lines = null;
    this.process?.kill("SIGTERM");
    this.process = null;
    this.notifications.clear();
    this.statusListeners.clear();
    this.serverRequestHandler = null;
  }

  private async startProcess(): Promise<CodexAccountState> {
    this.updateStatus("starting", null);
    const process = this.options.spawnProcess?.() ?? spawn(
      this.options.command ?? resolveCodexCommand(),
      ["app-server"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    this.process = process;
    this.lines = readline.createInterface({ input: process.stdout });
    this.lines.on("line", (line) => this.receiveLine(line));
    // app-server speaks JSON-RPC on stdout. Drain diagnostic stderr so a long
    // conversation cannot block the child process on a full pipe.
    process.stderr.resume();
    process.once("error", (error) => this.onProcessFailure(error));
    process.once("exit", (code, signal) => {
      if (this.status === "disposed") {
        return;
      }
      this.onProcessFailure(new Error(
        `Codex app-server exited (${code === null ? signal ?? "unknown" : String(code)}).`
      ));
    });

    await this.request("initialize", {
      clientInfo: {
        name: "canvas_drawing",
        title: "Canvas Drawing",
        version: pluginManifest.version
      }
    });
    this.notify("initialized", {});
    const result = await this.request("account/read", {
      refreshToken: false
    });
    this.account = decodeAccountState(result);
    this.updateStatus("ready", null);
    return this.account;
  }

  private requireReady(): Promise<void> {
    if (this.status === "ready") {
      return Promise.resolve();
    }
    return this.start().then(() => undefined);
  }

  private request(method: string, params: JsonValue): Promise<unknown> {
    if (this.process === null) {
      return Promise.reject(new Error("Codex app-server is not running."));
    }
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request ${method} timed out.`));
      }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      this.pending.set(id, { method, resolve, reject, timeout });
      try {
        this.write({ method, id, params });
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(errorMessage(error, `Codex app-server request ${method} failed.`));
      }
    });
  }

  private notify(method: string, params: JsonValue): void {
    this.write({ method, params });
  }

  private write(message: Record<string, unknown>): void {
    const process = this.process;
    if (process === null || process.stdin.destroyed) {
      throw new Error("Codex app-server input is closed.");
    }
    process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receiveLine(line: string): void {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.onProcessFailure(new Error("Codex app-server emitted invalid JSON."));
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    if (hasRequestId(value) && typeof value.method === "string") {
      void this.handleServerRequest({
        id: value.id,
        method: value.method,
        params: recordField(value, "params", {})
      });
      return;
    }
    if (hasRequestId(value)) {
      this.handleResponse(value);
      return;
    }
    if (typeof value.method === "string") {
      const notification = {
        method: value.method,
        params: recordField(value, "params", {})
      } satisfies CodexNotification;
      this.observeAccountNotification(notification);
      for (const listener of this.notifications) {
        listener(notification);
      }
    }
  }

  private handleResponse(value: Record<string, unknown>): void {
    if (typeof value.id !== "number") {
      return;
    }
    const pending = this.pending.get(value.id);
    if (pending === undefined) {
      return;
    }
    clearTimeout(pending.timeout);
    this.pending.delete(value.id);
    if (isRecord(value.error)) {
      const message = typeof value.error.message === "string"
        ? value.error.message
        : `${pending.method} failed.`;
      pending.reject(new Error(message));
      return;
    }
    pending.resolve(value.result);
  }

  private async handleServerRequest(request: CodexServerRequest): Promise<void> {
    try {
      const result = this.serverRequestHandler === null
        ? defaultServerRequestResponse(request.method)
        : await this.serverRequestHandler(request);
      this.write({ id: request.id, result });
    } catch (error) {
      this.write({
        id: request.id,
        error: {
          code: -32_000,
          message: errorMessage(error, "Canvas Drawing could not answer Codex.").message
        }
      });
    }
  }

  private observeAccountNotification(notification: CodexNotification): void {
    if (notification.method !== "account/updated") {
      return;
    }
    const authMode = nullableString(notification.params.authMode);
    this.account = {
      ...this.account,
      signedIn: authMode !== null,
      accountType: authMode,
      planType: nullableString(notification.params.planType)
    };
  }

  private onProcessFailure(error: Error): void {
    if (this.status === "failed" || this.status === "disposed") {
      return;
    }
    this.fail(error);
  }

  private fail(error: Error): void {
    this.rejectPending(error);
    this.lines?.close();
    this.lines = null;
    this.process?.kill("SIGTERM");
    this.process = null;
    this.updateStatus("failed", error);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private updateStatus(
    status: CodexConnectionStatus,
    error: Error | null
  ): void {
    this.status = status;
    this.statusError = error;
    for (const listener of this.statusListeners) {
      listener(status, error);
    }
  }
}

export function resolveCodexCommand(): string {
  const executable = process.platform === "win32" ? "codex.exe" : "codex";
  const candidates = [
    ...(process.env.PATH ?? "")
      .split(path.delimiter)
      .filter((directory) => directory.length > 0)
      .map((directory) => path.join(directory, executable)),
    path.join(os.homedir(), ".local", "bin", executable),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    "/Applications/Codex.app/Contents/Resources/codex",
    "/Applications/ChatGPT.app/Contents/Resources/codex"
  ];
  for (const candidate of new Set(candidates)) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return executable;
}

function decodeAccountState(value: unknown): CodexAccountState {
  const result = asRecord(value, "account/read result");
  const account = isRecord(result.account) ? result.account : null;
  return {
    signedIn: account !== null,
    requiresOpenaiAuth: result.requiresOpenaiAuth === true,
    accountType: account === null ? null : nullableString(account.type),
    planType: account === null ? null : nullableString(account.planType)
  };
}

function turnInputs(
  prompt: string,
  applicationContext: string | null,
  imagePaths: readonly string[]
): JsonValue[] {
  return [
    {
      type: "text",
      text: prompt,
      text_elements: []
    },
    ...imagePaths.map((imagePath) => ({
      type: "localImage",
      path: imagePath,
      detail: "original"
    })),
    ...(applicationContext === null
      ? []
      : [{
          type: "text",
          text: `\n\n${applicationContext}`,
          text_elements: []
        }])
  ];
}

function decodeThreadResult(value: unknown): CodexThreadResult {
  const result = asRecord(value, "thread result");
  return { thread: decodeThread(asRecord(result.thread, "thread")) };
}

function decodeThread(value: Record<string, unknown>): CodexThread {
  const turns = Array.isArray(value.turns)
    ? value.turns.filter(isRecord).map(decodeTurn)
    : [];
  return {
    id: stringField(value, "id"),
    cwd: typeof value.cwd === "string" ? value.cwd : "",
    turns,
    name: nullableString(value.name)
  };
}

function decodeTurn(value: Record<string, unknown>): CodexTurn {
  const items = Array.isArray(value.items)
    ? value.items.filter(isRecord).map((item) => ({
        ...item,
        type: typeof item.type === "string" ? item.type : "unknown"
      }))
    : [];
  return {
    id: stringField(value, "id"),
    status: typeof value.status === "string" ? value.status : "unknown",
    items
  };
}

function defaultServerRequestResponse(method: string): JsonValue {
  if (method === "item/fileChange/requestApproval") {
    return { decision: "decline" };
  }
  if (method === "item/commandExecution/requestApproval") {
    return { decision: "decline" };
  }
  if (method === "item/permissions/requestApproval") {
    return { permissions: {}, scope: "turn" };
  }
  if (method === "item/tool/requestUserInput") {
    return { answers: {} };
  }
  return {};
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Codex app-server returned an invalid ${label}.`);
  }
  return value;
}

function recordField(
  value: Record<string, unknown>,
  key: string,
  fallback: Record<string, unknown>
): Record<string, unknown> {
  return isRecord(value[key]) ? value[key] : fallback;
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) {
    throw new Error(`Codex app-server response has no ${key}.`);
  }
  return field;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasRequestId(
  value: Record<string, unknown>
): value is Record<string, unknown> & { readonly id: number | string } {
  return typeof value.id === "number" || typeof value.id === "string";
}

function errorMessage(value: unknown, fallback: string): Error {
  return value instanceof Error ? value : new Error(fallback, { cause: value });
}
