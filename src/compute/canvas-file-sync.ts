import type { App, TFile } from "obsidian";
import { stableStringify } from "../core/index";

import type { JsonValue } from "../core/index";

export const CANVAS_FILE_APPLY_METHOD = "canvas.applyFile" as const;

const MAX_CANVAS_FILE_BYTES = 20 * 1024 * 1024;
const RETRY_DELAY_MS = 1_500;
const CONTENT_REVISION_PATTERN = /^fnv1a64:[0-9a-f]{16}$/;

export interface CanvasFileVersion {
  readonly path: string;
  readonly baseRevision: string;
  readonly revision: string;
  readonly content: string;
}

export interface CanvasFileApplyResult {
  readonly status: "applied" | "already-applied" | "conflict";
  readonly revision: string;
}

export interface CanvasFileSynchronizerOptions {
  readonly app: App;
  readonly send: (
    version: CanvasFileVersion
  ) => Promise<CanvasFileApplyResult>;
  readonly onError: (message: string, error: unknown) => void;
  readonly retryDelayMs?: number;
}

interface OutboundCanvasState {
  file: TFile;
  remoteRevision: string;
  inboundCount: number;
  pending: boolean;
  running: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  reportedError: string | null;
}

/**
 * Durable convergence for complete Canvas file versions. The peer channel owns
 * immediate open-view interaction; this owner carries closed boards, unknown
 * JSON fields and any action too large for the bounded interaction channel.
 */
export class CanvasFileSynchronizer {
  private readonly states = new Map<string, OutboundCanvasState>();
  private readonly seedPromises = new Map<string, Promise<void>>();
  private readonly pendingSeeds = new Set<string>();
  private readonly cleanups: (() => void)[] = [];
  private started = false;
  private disposed = false;

  constructor(private readonly options: CanvasFileSynchronizerOptions) {}

  start(): Promise<void> {
    if (this.disposed) {
      throw new Error("Canvas file synchronizer is disposed.");
    }
    if (this.started) {
      return Promise.resolve();
    }
    this.started = true;
    const vault = this.options.app.vault;
    const workspace = this.options.app.workspace;
    const vaultRefs = [
      vault.on("modify", (file) => {
        if (isCanvasFile(file)) {
          this.enqueue(file);
        }
      }),
      vault.on("rename", (file, oldPath) => {
        this.pendingSeeds.delete(oldPath);
        const previous = this.states.get(oldPath);
        if (previous !== undefined) {
          this.clearRetry(previous);
          this.states.delete(oldPath);
        }
        if (isCanvasFile(file)) {
          void this.seed(file).catch((error: unknown) => {
            this.report(file.path, error);
          });
        }
      }),
      vault.on("delete", (file) => {
        this.pendingSeeds.delete(file.path);
        const state = this.states.get(file.path);
        if (state !== undefined) {
          this.clearRetry(state);
          this.states.delete(file.path);
        }
      })
    ];
    for (const ref of vaultRefs) {
      this.cleanups.push(() => vault.offref(ref));
    }
    const fileOpenRef = workspace.on("file-open", (file) => {
      if (file !== null && isCanvasFile(file)) {
        this.track(file);
      }
    });
    this.cleanups.push(() => workspace.offref(fileOpenRef));
    const active = workspace.getActiveFile();
    if (active !== null && isCanvasFile(active)) {
      return this.seed(active).catch((error: unknown) => {
        this.report(active.path, error);
      });
    }
    return Promise.resolve();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.pendingSeeds.clear();
    for (const state of this.states.values()) {
      this.clearRetry(state);
    }
    this.states.clear();
  }

  async receive(value: unknown): Promise<CanvasFileApplyResult> {
    const version = decodeCanvasFileVersion(value);
    const file = this.options.app.vault.getFileByPath(version.path);
    if (file === null) {
      throw new Error(`Canvas "${version.path}" is unavailable in this vault.`);
    }
    const state = await this.ensureState(file);
    state.inboundCount += 1;
    try {
      const receipt: { status: CanvasFileApplyResult["status"] } = {
        status: "conflict"
      };
      const content = await this.options.app.vault.process(file, (current) => {
        const currentRevision = canvasContentRevision(current);
        if (currentRevision === version.revision) {
          receipt.status = "already-applied";
          return current;
        }
        if (currentRevision !== version.baseRevision) {
          receipt.status = "conflict";
          return current;
        }
        receipt.status = "applied";
        return version.content;
      });
      const revision = canvasContentRevision(content);
      if (receipt.status !== "conflict") {
        state.remoteRevision = revision;
        state.reportedError = null;
      }
      return { status: receipt.status, revision };
    } finally {
      state.inboundCount -= 1;
      if (state.pending) {
        void this.drain(state);
      }
    }
  }

  private async seed(file: TFile): Promise<void> {
    const path = file.path;
    const existing = this.states.get(path);
    if (existing !== undefined) {
      existing.file = file;
      return;
    }
    const pending = this.seedPromises.get(path);
    if (pending !== undefined) {
      return pending;
    }
    const seedPromise = this.finishSeed(file, path).finally(() => {
      if (this.seedPromises.get(path) === seedPromise) {
        this.seedPromises.delete(path);
      }
    });
    this.seedPromises.set(path, seedPromise);
    return seedPromise;
  }

  private async finishSeed(file: TFile, path: string): Promise<void> {
    const content = await this.options.app.vault.cachedRead(file);
    if (this.disposed) {
      return;
    }
    const state: OutboundCanvasState = {
      file,
      remoteRevision: canvasContentRevision(content),
      inboundCount: 0,
      pending: this.pendingSeeds.delete(path),
      running: false,
      retryTimer: null,
      reportedError: null
    };
    this.states.set(path, state);
    if (state.pending) {
      void this.drain(state);
    }
  }

  private enqueue(file: TFile): void {
    const state = this.states.get(file.path);
    if (state === undefined) {
      this.pendingSeeds.add(file.path);
      void this.seed(file).catch((error: unknown) => {
        this.report(file.path, error);
      });
      return;
    }
    state.file = file;
    state.pending = true;
    void this.drain(state);
  }

  private track(file: TFile): void {
    const state = this.states.get(file.path);
    if (state !== undefined) {
      state.file = file;
      return;
    }
    void this.seed(file).catch((error: unknown) => {
      this.report(file.path, error);
    });
  }

  private async drain(state: OutboundCanvasState): Promise<void> {
    if (state.running || state.inboundCount > 0 || this.disposed) {
      return;
    }
    state.running = true;
    try {
      while (state.pending) {
        state.pending = false;
        const content = await this.options.app.vault.read(state.file);
        if (this.isDisposed()) {
          return;
        }
        const revision = canvasContentRevision(content);
        if (revision === state.remoteRevision) {
          continue;
        }
        const version: CanvasFileVersion = {
          path: state.file.path,
          baseRevision: state.remoteRevision,
          revision,
          content
        };
        const result = decodeCanvasFileApplyResult(
          await this.options.send(version)
        );
        if (result.status === "conflict") {
          throw new CanvasFileConflictError(
            "Both devices changed this Canvas. Both versions were preserved; reopen the board after vault sync resolves the conflict."
          );
        }
        if (result.revision !== revision) {
          throw new Error(
            `Peer acknowledged Canvas revision ${result.revision}, expected ${revision}.`
          );
        }
        state.remoteRevision = revision;
        state.reportedError = null;
      }
    } catch (error) {
      if (this.isDisposed()) {
        return;
      }
      this.reportState(state, error);
      if (!(error instanceof CanvasFileConflictError)) {
        state.pending = true;
        this.scheduleRetry(state);
      }
    } finally {
      state.running = false;
    }
  }

  private scheduleRetry(state: OutboundCanvasState): void {
    if (state.retryTimer !== null || this.disposed) {
      return;
    }
    state.retryTimer = globalThis.setTimeout(() => {
      state.retryTimer = null;
      void this.drain(state);
    }, this.options.retryDelayMs ?? RETRY_DELAY_MS);
  }

  private clearRetry(state: OutboundCanvasState): void {
    if (state.retryTimer !== null) {
      globalThis.clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
  }

  private isDisposed(): boolean {
    return this.disposed;
  }

  private async ensureState(file: TFile): Promise<OutboundCanvasState> {
    const existing = this.states.get(file.path);
    if (existing !== undefined) {
      existing.file = file;
      return existing;
    }
    await this.seed(file);
    const seeded = this.states.get(file.path);
    if (seeded === undefined) {
      throw new Error("Canvas file synchronizer was disposed during receipt.");
    }
    return seeded;
  }

  private reportState(state: OutboundCanvasState, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    if (state.reportedError === detail) {
      return;
    }
    state.reportedError = detail;
    this.report(state.file.path, error);
  }

  private report(path: string, error: unknown): void {
    this.options.onError(`Canvas document sync paused for "${path}".`, error);
  }
}

export function decodeCanvasFileVersion(value: unknown): CanvasFileVersion {
  if (!isRecord(value)) {
    throw new Error("Canvas file version must be an object.");
  }
  const path = value.path;
  const baseRevision = value.baseRevision;
  const revision = value.revision;
  const content = value.content;
  const decodedPath = decodeCanvasFilePath(path);
  if (
    !isCanvasRevision(baseRevision) ||
    !isCanvasRevision(revision) ||
    typeof content !== "string"
  ) {
    throw new Error("Canvas file revision is invalid.");
  }
  if (new TextEncoder().encode(content).byteLength > MAX_CANVAS_FILE_BYTES) {
    throw new Error("Canvas file exceeds the 20 MB fast-sync limit.");
  }
  const canvas = parseCanvasDocument(content);
  if (canvasDocumentRevision(canvas) !== revision) {
    throw new Error("Canvas file content does not match its revision.");
  }
  if (!Array.isArray(canvas.nodes) || !Array.isArray(canvas.edges)) {
    throw new Error("Canvas file must contain node and edge arrays.");
  }
  return { path: decodedPath, baseRevision, revision, content };
}

export function decodeCanvasFileApplyResult(
  value: unknown
): CanvasFileApplyResult {
  if (
    !isRecord(value) ||
    !["applied", "already-applied", "conflict"].includes(
      typeof value.status === "string" ? value.status : ""
    ) ||
    !isCanvasRevision(value.revision)
  ) {
    throw new Error("Mac returned an invalid Canvas sync receipt.");
  }
  return {
    status: value.status as CanvasFileApplyResult["status"],
    revision: value.revision
  };
}

export function canvasContentRevision(content: string): string {
  return canvasDocumentRevision(parseCanvasDocument(content));
}

function canvasDocumentRevision(canvas: Record<string, unknown>): string {
  let hash = 0xcbf29ce484222325n;
  const canonical = stableStringify(canvas as unknown as JsonValue);
  for (const byte of new TextEncoder().encode(canonical)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

export function decodeCanvasFilePath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.split("/").some((part) => part === "" || part === "." || part === "..") ||
    !value.toLowerCase().endsWith(".canvas")
  ) {
    throw new Error("Canvas file path is outside the vault contract.");
  }
  return value;
}

export function isCanvasRevision(value: unknown): value is string {
  return typeof value === "string" && CONTENT_REVISION_PATTERN.test(value);
}

class CanvasFileConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanvasFileConflictError";
  }
}

function isCanvasFile(file: { readonly path: string; readonly extension?: string }): file is TFile {
  return file.extension?.toLowerCase() === "canvas";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCanvasDocument(content: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(content);
    if (!isRecord(value)) {
      throw new Error("Canvas root is not an object.");
    }
    return value;
  } catch (error) {
    throw new Error("Canvas file is not valid JSON.", { cause: error });
  }
}
