import { Platform } from "obsidian";

import { createResearchCommandEnvironment } from "./research-command-environment";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      childProcess: require("node:child_process") as typeof import("node:child_process"),
      crypto: require("node:crypto") as typeof import("node:crypto"),
      path: require("node:path") as typeof import("node:path"),
      util: require("node:util") as typeof import("node:util")
    }
  : null;
if (nodeModules === null) {
  throw new Error("The local Jupyter server is available on desktop only.");
}
const { execFile, spawn } = nodeModules.childProcess;
const { randomBytes } = nodeModules.crypto;
const { path } = nodeModules;
const { promisify } = nodeModules.util;

const execFileAsync = promisify(execFile);
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const JUPYTER_COMMAND = "jupyter";

export type JupyterServerOwnership = "external" | "owned";

export interface JupyterServerIdentity {
  readonly baseUrl: string;
  readonly rootDir: string;
  readonly pid?: number;
  readonly ownership: JupyterServerOwnership;
}

/**
 * An authenticated connection is intentionally kept separate from the public
 * identity so callers do not accidentally include the token in receipts or UI.
 */
export interface JupyterServerConnection {
  readonly identity: JupyterServerIdentity;
  authorizationToken(): string;
}

export interface JupyterSecretStore {
  setSecret(id: string, secret: string): void;
}

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface SpawnedProcess {
  readonly pid?: number;
  readonly exited: Promise<{
    readonly exitCode: number | null;
    readonly signal: NodeJS.Signals | null;
  }>;
  stop(): Promise<void>;
}

export interface JupyterProcessPort {
  run(
    command: string,
    args: readonly string[],
    options: { readonly cwd: string }
  ): Promise<CommandResult>;
  spawn(
    command: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly environment?: Readonly<Record<string, string>>;
    }
  ): SpawnedProcess;
}

export interface JupyterServerProbePort {
  isReady(connection: JupyterServerConnection): Promise<boolean>;
}

export interface JupyterServerCoordinatorOptions {
  readonly vaultRoot: string;
  readonly process?: JupyterProcessPort;
  readonly probe?: JupyterServerProbePort;
  readonly randomToken?: () => string;
  readonly secretStore?: JupyterSecretStore;
  readonly secretId?: string;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly startupTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

interface ListedJupyterServer {
  readonly baseUrl: string;
  readonly rootDir: string;
  readonly token: string;
  readonly pid?: number;
  readonly passwordProtected: boolean;
}

interface RawJupyterServer {
  readonly base_url?: unknown;
  readonly hostname?: unknown;
  readonly password?: unknown;
  readonly pid?: unknown;
  readonly port?: unknown;
  readonly root_dir?: unknown;
  readonly secure?: unknown;
  readonly token?: unknown;
  readonly url?: unknown;
}

export class JupyterServerError extends Error {
  constructor(
    readonly code:
      | "discovery_failed"
      | "invalid_vault_root"
      | "jupyter_unavailable"
      | "startup_failed"
      | "startup_timeout",
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "JupyterServerError";
  }
}

/**
 * Finds one loopback Jupyter Server that can see the vault, or starts exactly
 * one owned server. It never stops a server it did not start.
 */
export class JupyterServerCoordinator {
  private readonly vaultRoot: string;
  private readonly process: JupyterProcessPort;
  private readonly probe: JupyterServerProbePort;
  private readonly randomToken: () => string;
  private readonly secretStore: JupyterSecretStore | null;
  private readonly secretId: string;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly startupTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private connection: JupyterServerConnection | null = null;
  private ownedProcess: SpawnedProcess | null = null;
  private ensurePromise: Promise<JupyterServerConnection> | null = null;
  private disposePromise: Promise<void> | null = null;
  private disposed = false;

  constructor(options: JupyterServerCoordinatorOptions) {
    if (!path.isAbsolute(options.vaultRoot)) {
      throw new JupyterServerError(
        "invalid_vault_root",
        "The Obsidian vault root must be an absolute path."
      );
    }
    this.vaultRoot = path.resolve(options.vaultRoot);
    this.process = options.process ?? new NodeJupyterProcessPort();
    this.probe = options.probe ?? new FetchJupyterServerProbe();
    this.randomToken =
      options.randomToken ?? (() => randomBytes(32).toString("base64url"));
    this.secretStore = options.secretStore ?? null;
    this.secretId = options.secretId ?? "canvas-drawing-jupyter-token";
    this.sleep =
      options.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds)));
    this.startupTimeoutMs =
      options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  async ensureServer(): Promise<JupyterServerConnection> {
    this.assertLive();
    if (this.connection !== null) {
      return this.connection;
    }
    if (this.ensurePromise !== null) {
      return this.ensurePromise;
    }

    const pending = this.findOrStartServer();
    this.ensurePromise = pending;
    try {
      const connection = await pending;
      this.connection = connection;
      return connection;
    } finally {
      if (this.ensurePromise === pending) {
        this.ensurePromise = null;
      }
    }
  }

  async isReady(connection: JupyterServerConnection): Promise<boolean> {
    try {
      return await this.probe.isReady(connection);
    } catch {
      return false;
    }
  }

  async discoverServers(): Promise<readonly JupyterServerConnection[]> {
    this.assertLive();
    const result = await this.runDiscovery();
    const candidates = result
      .filter((server) => coversPath(server.rootDir, this.vaultRoot))
      .filter((server) => {
        const hostname = new URL(server.baseUrl).hostname;
        return isLoopbackHostname(hostname);
      })
      .filter((server) => !server.passwordProtected || server.token.length > 0)
      .sort((left, right) => right.rootDir.length - left.rootDir.length);

    const reachable: JupyterServerConnection[] = [];
    for (const server of candidates) {
      const connection = toConnection(server, "external");
      try {
        if (await this.probe.isReady(connection)) {
          reachable.push(connection);
        }
      } catch {
        // A stale runtime file must not prevent discovery of another server.
      }
    }
    return reachable;
  }

  async stop(): Promise<void> {
    await this.ensurePromise?.catch(() => undefined);
    const process = this.ownedProcess;
    this.connection = null;
    this.ownedProcess = null;
    if (process !== null) {
      await process.stop();
    }
  }

  async dispose(): Promise<void> {
    if (this.disposePromise !== null) {
      return this.disposePromise;
    }
    this.disposed = true;
    this.disposePromise = this.stop();
    return this.disposePromise;
  }

  private async findOrStartServer(): Promise<JupyterServerConnection> {
    const discovered = await this.discoverServers();
    const external = discovered[0];
    if (external !== undefined) {
      return external;
    }
    return this.startOwnedServer();
  }

  private async startOwnedServer(): Promise<JupyterServerConnection> {
    const token = this.randomToken();
    if (token.length < 16) {
      throw new JupyterServerError(
        "startup_failed",
        "The generated Jupyter authentication token is too short."
      );
    }
    this.secretStore?.setSecret(this.secretId, token);

    const process = this.process.spawn(
      JUPYTER_COMMAND,
      ownedServerArguments(this.vaultRoot),
      {
        cwd: this.vaultRoot,
        environment: { JUPYTER_TOKEN: token }
      }
    );
    this.ownedProcess = process;

    const deadline = Date.now() + this.startupTimeoutMs;
    try {
      while (Date.now() <= deadline) {
        const listed = await this.runDiscovery();
        const owned = listed.find(
          (server) =>
            path.resolve(server.rootDir) === this.vaultRoot &&
            server.token === token &&
            (process.pid === undefined ||
              server.pid === undefined ||
              server.pid === process.pid)
        );
        if (owned !== undefined) {
          const connection = toConnection(owned, "owned");
          if (await this.probe.isReady(connection)) {
            return connection;
          }
        }

        const outcome = await Promise.race([
          this.sleep(this.pollIntervalMs).then(() => "poll" as const),
          process.exited.then(() => "exited" as const)
        ]);
        if (outcome === "exited") {
          throw new JupyterServerError(
            "startup_failed",
            "The managed Jupyter Server exited before it became ready."
          );
        }
      }
      throw new JupyterServerError(
        "startup_timeout",
        "The managed Jupyter Server did not become ready in time."
      );
    } catch (error) {
      if (this.ownedProcess === process) {
        this.ownedProcess = null;
      }
      await process.stop().catch(() => undefined);
      throw error;
    }
  }

  private async runDiscovery(): Promise<readonly ListedJupyterServer[]> {
    let result: CommandResult;
    try {
      result = await this.process.run(
        JUPYTER_COMMAND,
        ["server", "list", "--jsonlist"],
        { cwd: this.vaultRoot }
      );
    } catch (error) {
      if (isExecutableUnavailable(error)) {
        throw new JupyterServerError(
          "jupyter_unavailable",
          "The `jupyter` command is unavailable to Obsidian. Install Jupyter Server and restart Obsidian before opening a writable notebook.",
          { cause: error }
        );
      }
      throw new JupyterServerError(
        "discovery_failed",
        "Could not query installed Jupyter servers.",
        { cause: error }
      );
    }
    if (result.exitCode !== 0) {
      throw new JupyterServerError(
        "discovery_failed",
        "The Jupyter server discovery command failed."
      );
    }
    try {
      return parseJupyterServerList(result.stdout);
    } catch (error) {
      throw new JupyterServerError(
        "discovery_failed",
        "Jupyter returned an invalid server list.",
        { cause: error }
      );
    }
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("JupyterServerCoordinator is disposed.");
    }
  }
}

export class NodeJupyterProcessPort implements JupyterProcessPort {
  async run(
    command: string,
    args: readonly string[],
    options: { readonly cwd: string }
  ): Promise<CommandResult> {
    try {
      const result = await execFileAsync(command, [...args], {
        cwd: options.cwd,
        encoding: "utf8",
        env: createResearchCommandEnvironment(),
        maxBuffer: 4 * 1024 * 1024
      });
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: 0
      };
    } catch (error) {
      if (isExecFileError(error)) {
        if (isExecutableUnavailable(error)) {
          throw error;
        }
        return {
          stdout: error.stdout ?? "",
          stderr: error.stderr ?? "",
          exitCode: typeof error.code === "number" ? error.code : 1
        };
      }
      throw error;
    }
  }

  spawn(
    command: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly environment?: Readonly<Record<string, string>>;
    }
  ): SpawnedProcess {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      detached: false,
      env: createResearchCommandEnvironment(
        options.environment === undefined
          ? {}
          : { overrides: options.environment }
      ),
      stdio: "ignore"
    });
    const exited = new Promise<{
      readonly exitCode: number | null;
      readonly signal: NodeJS.Signals | null;
    }>((resolve) => {
      child.once("exit", (exitCode, signal) => resolve({ exitCode, signal }));
      child.once("error", () => resolve({ exitCode: 1, signal: null }));
    });

    return {
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      exited,
      stop: async () => {
        if (child.exitCode !== null || child.signalCode !== null) {
          return;
        }
        child.kill("SIGTERM");
        const stopped = await Promise.race([
          exited.then(() => true),
          new Promise<false>((resolve) =>
            globalThis.setTimeout(() => resolve(false), 2_000)
          )
        ]);
        if (!stopped) {
          child.kill("SIGKILL");
          await exited;
        }
      }
    };
  }
}

class FetchJupyterServerProbe implements JupyterServerProbePort {
  async isReady(connection: JupyterServerConnection): Promise<boolean> {
    const url = new URL("api/status", connection.identity.baseUrl);
    const headers = new Headers();
    const token = connection.authorizationToken();
    if (token.length > 0) {
      headers.set("Authorization", `token ${token}`);
    }
    const response = await fetch(url, { headers });
    return response.ok;
  }
}

export function parseJupyterServerList(
  output: string
): readonly ListedJupyterServer[] {
  const trimmed = output.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const parsed = parseJsonList(trimmed);
  if (!Array.isArray(parsed)) {
    throw new TypeError("Expected a JSON array from jupyter server list.");
  }
  return parsed.flatMap((entry) => {
    const server = parseListedServer(entry);
    return server === null ? [] : [server];
  });
}

function parseJsonList(output: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    const start = output.indexOf("[");
    const end = output.lastIndexOf("]");
    if (start < 0 || end <= start) {
      throw new SyntaxError("Jupyter server list did not contain JSON.");
    }
    return JSON.parse(output.slice(start, end + 1)) as unknown;
  }
}

function parseListedServer(value: unknown): ListedJupyterServer | null {
  if (!isRecord(value)) {
    return null;
  }
  const raw: RawJupyterServer = value;
  if (typeof raw.root_dir !== "string") {
    return null;
  }

  const baseUrl = listedServerUrl(raw);
  if (baseUrl === null) {
    return null;
  }
  const url = new URL(baseUrl);
  const queryToken = url.searchParams.get("token") ?? "";
  url.search = "";
  url.hash = "";
  if (!url.pathname.endsWith("/")) {
    url.pathname = `${url.pathname}/`;
  }

  return {
    baseUrl: url.toString(),
    rootDir: path.resolve(raw.root_dir),
    token: typeof raw.token === "string" ? raw.token : queryToken,
    ...(typeof raw.pid === "number" && Number.isInteger(raw.pid)
      ? { pid: raw.pid }
      : {}),
    passwordProtected: raw.password === true
  };
}

function listedServerUrl(raw: RawJupyterServer): string | null {
  if (typeof raw.url === "string") {
    try {
      return new URL(raw.url).toString();
    } catch {
      return null;
    }
  }
  if (
    typeof raw.hostname !== "string" ||
    typeof raw.port !== "number" ||
    !Number.isInteger(raw.port)
  ) {
    return null;
  }
  const protocol = raw.secure === true ? "https" : "http";
  const host = raw.hostname.includes(":")
    ? `[${raw.hostname}]`
    : raw.hostname;
  const basePath =
    typeof raw.base_url === "string" ? raw.base_url : "/";
  try {
    return new URL(basePath, `${protocol}://${host}:${String(raw.port)}/`).toString();
  } catch {
    return null;
  }
}

function toConnection(
  server: ListedJupyterServer,
  ownership: JupyterServerOwnership
): JupyterServerConnection {
  const token = server.token;
  return {
    identity: {
      baseUrl: server.baseUrl,
      rootDir: server.rootDir,
      ...(server.pid === undefined ? {} : { pid: server.pid }),
      ownership
    },
    authorizationToken: () => token
  };
}

function ownedServerArguments(vaultRoot: string): string[] {
  return [
    "server",
    "--no-browser",
    "--ServerApp.ip=127.0.0.1",
    "--ServerApp.port=0",
    "--ServerApp.port_retries=0",
    `--ServerApp.root_dir=${vaultRoot}`,
    "--ServerApp.terminals_enabled=False",
    "--ServerApp.allow_remote_access=False",
    "--ServerApp.allow_origin=app://obsidian.md"
  ];
}

function coversPath(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExecFileError(
  value: unknown
): value is Error & {
  readonly code?: number | string;
  readonly stdout?: string;
  readonly stderr?: string;
} {
  return value instanceof Error;
}

function isExecutableUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
