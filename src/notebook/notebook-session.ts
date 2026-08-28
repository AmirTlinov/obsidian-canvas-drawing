import { YNotebook } from "@jupyter/ydoc";

import {
  decodeNotebookDocument,
  snapshotYNotebook
} from "./notebook-document";
import { NotebookExecutionController } from "./notebook-execution";

import type * as nbformat from "@jupyterlab/nbformat";
import type {
  IExecutionState,
  YCellType,
  YCodeCell
} from "@jupyter/ydoc";
import type {
  NotebookCellSnapshot,
  NotebookDocumentSnapshot
} from "./notebook-document";

const NOTEBOOK_AUTOSAVE_DELAY_MS = 650;

export type NotebookSessionState =
  | "connecting"
  | "writable"
  | "readonly"
  | "disposed";

export type NotebookProviderStatus =
  | "connected"
  | "disconnected"
  | "conflict"
  | "closed";

export interface NotebookDocumentConnection {
  readonly ready: Promise<void>;
  readonly status?: NotebookProviderStatus;
  save(): Promise<void>;
  trust?(): Promise<void>;
  reconnect?(): Promise<void>;
  subscribeStatus?(
    listener: (status: NotebookProviderStatus) => void
  ): () => void;
  dispose(): void;
}

/**
 * The Jupyter-specific adapter lives outside the notebook domain. It receives
 * the only writable model and owns transport/session details.
 */
export interface NotebookDocumentProvider {
  connect(
    path: string,
    model: YNotebook
  ): NotebookDocumentConnection | Promise<NotebookDocumentConnection>;
}

export interface NotebookSessionRegistryOptions {
  readonly readSnapshot: (path: string) => Promise<string>;
  readonly provider?: NotebookDocumentProvider;
  readonly onSaveError?: (path: string, error: unknown) => void;
}

export interface NotebookSessionEvent {
  readonly type: "document" | "state" | "trust";
  readonly revision: number;
  readonly state: NotebookSessionState;
}

export type NotebookCellKind = "code" | "markdown" | "raw";

export interface AddNotebookCellOptions {
  readonly at?: number;
  readonly source?: string;
  readonly metadata?: Partial<nbformat.ICellMetadata>;
}

export interface NotebookExecutionResult {
  readonly outputs: readonly nbformat.IOutput[];
  readonly executionCount: number | null;
}

export type NotebookMetadataValue = Exclude<
  nbformat.INotebookMetadata[string],
  undefined
>;

export type NotebookSessionErrorCode =
  | "disposed"
  | "invalid_path"
  | "readonly"
  | "cell_not_found"
  | "wrong_cell_type"
  | "invalid_index";

export class NotebookSessionError extends Error {
  constructor(
    readonly code: NotebookSessionErrorCode,
    message: string
  ) {
    super(message);
    this.name = "NotebookSessionError";
  }
}

export interface NotebookSessionLease {
  readonly session: NotebookSession;
  release(): void;
}

/**
 * One live notebook path. All edits enter through this owner and land in one
 * YNotebook; the Vault snapshot is never promoted to a competing writer.
 */
export class NotebookSession {
  readonly ready: Promise<void>;
  readonly execution: NotebookExecutionController;
  private readonly readyResult: {
    readonly resolve: () => void;
  };
  private readonly listeners = new Set<
    (event: NotebookSessionEvent) => void
  >();
  private stateValue: NotebookSessionState;
  private readonlySnapshot: NotebookDocumentSnapshot;
  private readonlyReasonValue: string | null = null;
  private model: YNotebook | null = null;
  private connection: NotebookDocumentConnection | null = null;
  private unsubscribeConnection: (() => void) | null = null;
  private acceptModelChanges = false;
  private providerReady = false;
  private explicitlyTrustedValue = false;
  private revisionValue = 0;
  private documentVersion = "";
  private savedDocumentVersion = "";
  private saveTail: Promise<void> = Promise.resolve();
  private autosaveTimer:
    | ReturnType<typeof globalThis.setTimeout>
    | null = null;
  private closePromise: Promise<void> | null = null;
  private closing = false;
  private generation = 0;

  private constructor(
    readonly path: string,
    snapshot: NotebookDocumentSnapshot,
    provider: NotebookDocumentProvider | undefined,
    private readonly reportSaveError: (error: unknown) => void
  ) {
    this.execution = new NotebookExecutionController(this);
    this.readonlySnapshot = snapshot;
    this.stateValue =
      provider === undefined || snapshot.writableIssue !== null
        ? "readonly"
        : "connecting";
    const readyResult = promiseWithResolver();
    this.ready = readyResult.promise;
    this.readyResult = readyResult;

    if (provider === undefined) {
      this.readonlyReasonValue = "Jupyter document provider is unavailable.";
      readyResult.resolve();
      return;
    }
    if (snapshot.writableIssue !== null) {
      this.readonlyReasonValue = snapshot.writableIssue;
      readyResult.resolve();
      return;
    }

    this.model = new YNotebook();
    this.model.ydoc.on("update", this.onModelUpdate);
    void this.connect(provider, this.generation);
  }

  static async open(
    path: string,
    options: NotebookSessionRegistryOptions
  ): Promise<NotebookSession> {
    const source = await options.readSnapshot(path);
    const snapshot = decodeNotebookDocument(source);
    return new NotebookSession(
      path,
      snapshot,
      options.provider,
      (error) => {
        options.onSaveError?.(path, error);
      }
    );
  }

  get state(): NotebookSessionState {
    return this.stateValue;
  }

  get revision(): number {
    return this.revisionValue;
  }

  get readonlyReason(): string | null {
    return this.readonlyReasonValue;
  }

  /**
   * True only after Jupyter loaded the notebook through its ContentsManager,
   * which replaces any persisted cell trust flags from the file with the
   * NotebookNotary result.
   */
  get providerTrustVerified(): boolean {
    return this.providerReady;
  }

  /**
   * Explicit trust belongs to this canonical document session, not to a
   * particular Canvas card. Any document edit invalidates the assertion.
   */
  get explicitlyTrusted(): boolean {
    return this.explicitlyTrustedValue;
  }

  get cells(): readonly NotebookCellSnapshot[] {
    return this.read().cells;
  }

  get canUndo(): boolean {
    return this.stateValue === "writable" && (this.model?.canUndo() ?? false);
  }

  get canRedo(): boolean {
    return this.stateValue === "writable" && (this.model?.canRedo() ?? false);
  }

  metadata(): Readonly<nbformat.INotebookMetadata> {
    return structuredClone(this.read().toJSON().metadata);
  }

  read(): NotebookDocumentSnapshot {
    this.assertLive();
    return this.model !== null && this.stateValue !== "connecting"
      ? snapshotYNotebook(this.model)
      : this.readonlySnapshot;
  }

  subscribe(
    listener: (event: NotebookSessionEvent) => void
  ): () => void {
    this.assertLive();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setSource(cellId: string, source: string): boolean {
    const model = this.writableModel();
    const cell = findCell(model, cellId);
    if (cell.source === source) {
      return false;
    }
    this.transact(model, () => {
      cell.source = source;
    });
    return true;
  }

  setCellMetadata(
    cellId: string,
    metadata: Partial<nbformat.ICellMetadata>
  ): boolean {
    const model = this.writableModel();
    const cell = findCell(model, cellId);
    if (jsonEqual(cell.metadata, metadata)) {
      return false;
    }
    this.transact(model, () => {
      cell.metadata = structuredClone(metadata);
    });
    return true;
  }

  updateMetadata(
    namespace: string,
    value: NotebookMetadataValue
  ): boolean {
    const model = this.writableModel();
    if (namespace.length === 0) {
      throw new NotebookSessionError(
        "invalid_path",
        "Notebook metadata namespace cannot be empty."
      );
    }
    if (jsonEqual(model.getMetadata(namespace), value)) {
      return false;
    }
    this.transact(model, () => {
      model.setMetadata(namespace, structuredClone(value));
    });
    return true;
  }

  add(
    kind: NotebookCellKind,
    options: AddNotebookCellOptions = {}
  ): string {
    const model = this.writableModel();
    const index = options.at ?? model.cells.length;
    assertInsertionIndex(index, model.cells.length);
    const cell = makeCell(kind, options);
    let id = "";
    this.transact(model, () => {
      id = model.insertCell(index, cell).id;
    });
    return id;
  }

  delete(cellId: string): void {
    const model = this.writableModel();
    const index = findCellIndex(model, cellId);
    this.transact(model, () => {
      model.deleteCell(index);
    });
  }

  move(cellId: string, toIndex: number): boolean {
    const model = this.writableModel();
    assertExistingIndex(toIndex, model.cells.length);
    const fromIndex = findCellIndex(model, cellId);
    if (fromIndex === toIndex) {
      return false;
    }
    this.transact(model, () => {
      model.moveCell(fromIndex, toIndex);
    });
    return true;
  }

  clearOutputs(cellId: string): boolean {
    const model = this.writableModel();
    const cell = findCodeCell(model, cellId);
    if (cell.outputs.length === 0 && cell.execution_count === null) {
      return false;
    }
    this.transact(model, () => {
      cell.clearOutputs();
      cell.execution_count = null;
    });
    return true;
  }

  replaceExecutionResult(
    cellId: string,
    result: NotebookExecutionResult
  ): boolean {
    const model = this.writableModel();
    const cell = findCodeCell(model, cellId);
    if (
      cell.execution_count === result.executionCount &&
      jsonEqual(cell.outputs, result.outputs)
    ) {
      return false;
    }
    this.transact(
      model,
      () => {
        cell.outputs = structuredClone([...result.outputs]);
        cell.execution_count = result.executionCount;
      },
      false
    );
    return true;
  }

  setExecutionState(
    cellId: string,
    state: IExecutionState
  ): boolean {
    const model = this.writableModel();
    const cell = findCodeCell(model, cellId);
    if (cell.executionState === state) {
      return false;
    }
    this.transact(
      model,
      () => {
        cell.executionState = state;
      },
      false
    );
    return true;
  }

  undo(): boolean {
    const model = this.writableModel();
    const revision = this.revisionValue;
    const changed = model.undo();
    if (changed && this.revisionValue !== revision) {
      this.scheduleAutosave();
    }
    return changed;
  }

  redo(): boolean {
    const model = this.writableModel();
    const revision = this.revisionValue;
    const changed = model.redo();
    if (changed && this.revisionValue !== revision) {
      this.scheduleAutosave();
    }
    return changed;
  }

  async save(): Promise<void> {
    this.writableModel();
    this.cancelAutosave();
    return this.queueSave(false);
  }

  async trust(): Promise<void> {
    this.writableModel();
    this.cancelAutosave();
    const connection = this.connection;
    if (connection?.trust === undefined) {
      throw new NotebookSessionError(
        "readonly",
        "The notebook provider cannot trust this notebook."
      );
    }
    await this.queueSave(true);
    const trustedDocumentVersion = this.savedDocumentVersion;
    await connection.trust();
    if (
      this.documentVersion === trustedDocumentVersion &&
      !this.explicitlyTrustedValue
    ) {
      this.explicitlyTrustedValue = true;
      this.emit("trust");
    }
  }

  async reconnect(): Promise<void> {
    this.assertLive();
    const connection = this.connection;
    if (connection?.reconnect === undefined) {
      throw new NotebookSessionError(
        "readonly",
        "The notebook provider cannot reconnect this session."
      );
    }
    this.transition(
      "readonly",
      "The Jupyter document provider is reconnecting."
    );
    await connection.reconnect();
    if (connection.subscribeStatus === undefined) {
      this.transition("writable", null);
    }
  }

  private finishDispose(): void {
    if (this.stateValue === "disposed") {
      return;
    }
    this.cancelAutosave();
    this.generation += 1;
    this.acceptModelChanges = false;
    this.providerReady = false;
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    this.connection?.dispose();
    this.connection = null;
    if (this.model !== null) {
      this.model.ydoc.off("update", this.onModelUpdate);
      this.model.dispose();
      this.model = null;
    }
    this.transition("disposed", "The notebook session was closed.");
    this.listeners.clear();
    this.readyResult.resolve();
  }

  /**
   * Finish the final writable lease without racing a subsequent open of the
   * same path. A clean document is never saved merely because its view closed.
   */
  close(saveDirty: boolean): Promise<void> {
    if (this.closePromise !== null) {
      return this.closePromise;
    }
    if (this.stateValue === "disposed") {
      return Promise.resolve();
    }
    this.cancelAutosave();
    this.closing = true;
    this.closePromise = (async () => {
      try {
        if (saveDirty) {
          await this.saveDirtyBeforeClose();
        } else {
          await this.waitForSaveTail();
        }
      } finally {
        this.finishDispose();
      }
    })();
    return this.closePromise;
  }

  private async connect(
    provider: NotebookDocumentProvider,
    generation: number
  ): Promise<void> {
    const model = this.model;
    if (model === null) {
      return;
    }
    let connection: NotebookDocumentConnection | null = null;
    try {
      connection = await provider.connect(this.path, model);
      if (!this.isCurrent(generation)) {
        connection.dispose();
        return;
      }
      this.connection = connection;
      this.unsubscribeConnection =
        connection.subscribeStatus?.(this.onProviderStatus) ?? null;
      await connection.ready;
      if (!this.isCurrent(generation)) {
        return;
      }
      const providerSnapshot = snapshotYNotebook(model);
      if (providerSnapshot.writableIssue !== null) {
        throw new Error(providerSnapshot.writableIssue);
      }
      model.clearUndoHistory();
      this.readonlySnapshot = providerSnapshot;
      this.revisionValue = 0;
      this.documentVersion = notebookVersion(model);
      this.savedDocumentVersion = this.documentVersion;
      this.providerReady = true;
      this.acceptModelChanges = true;
      const status = connection.status ?? "connected";
      this.onProviderStatus(status);
    } catch (error) {
      if (!this.isCurrent(generation)) {
        return;
      }
      this.acceptModelChanges = false;
      this.providerReady = false;
      this.unsubscribeConnection?.();
      this.unsubscribeConnection = null;
      connection?.dispose();
      this.connection = null;
      model.ydoc.off("update", this.onModelUpdate);
      model.dispose();
      this.model = null;
      this.transition("readonly", errorMessage(error));
    } finally {
      this.readyResult.resolve();
    }
  }

  private readonly onProviderStatus = (
    status: NotebookProviderStatus
  ): void => {
    if (!this.providerReady) {
      return;
    }
    if (status === "connected") {
      this.transition("writable", null);
      return;
    }
    this.transition(
      "readonly",
      status === "disconnected"
        ? "The Jupyter document provider is disconnected."
        : status === "conflict"
          ? "The notebook changed outside the shared Jupyter document. Reopen it before editing further."
          : "The Jupyter document provider closed the document."
    );
  };

  private readonly onModelUpdate = (): void => {
    if (!this.acceptModelChanges || this.stateValue === "disposed") {
      return;
    }
    const model = this.model;
    if (model === null) {
      return;
    }
    const nextVersion = notebookVersion(model);
    if (nextVersion === this.documentVersion) {
      return;
    }
    this.documentVersion = nextVersion;
    this.explicitlyTrustedValue = false;
    this.revisionValue += 1;
    this.emit("document");
  };

  private queueSave(force: boolean): Promise<void> {
    const save = this.saveTail
      .catch(() => undefined)
      .then(async () => {
        this.assertLive();
        const connection = this.connection;
        if (
          connection === null ||
          this.stateValue !== "writable"
        ) {
          throw readonlyError(this.readonlyReasonValue);
        }
        const documentVersion = this.documentVersion;
        if (
          !force &&
          documentVersion === this.savedDocumentVersion
        ) {
          return;
        }
        await connection.save();
        this.savedDocumentVersion = documentVersion;
      });
    this.saveTail = save;
    return save;
  }

  private async saveDirtyBeforeClose(): Promise<void> {
    await this.ready;
    await this.waitForSaveTail();
    if (this.savedDocumentVersion === this.documentVersion) {
      return;
    }
    if (
      this.stateValue !== "writable" &&
      this.connection?.status === "disconnected" &&
      this.connection.reconnect !== undefined
    ) {
      await this.connection.reconnect();
    }
    if (this.stateValue !== "writable") {
      throw readonlyError(
        this.readonlyReasonValue ??
          "The notebook has unsaved changes but its Jupyter document is not writable."
      );
    }
    while (this.savedDocumentVersion !== this.documentVersion) {
      const documentVersion = this.documentVersion;
      await this.queueSave(false);
      if (this.savedDocumentVersion !== documentVersion) {
        throw new Error(
          "The notebook changed faster than its close save could complete."
        );
      }
    }
  }

  private transact(
    model: YNotebook,
    change: () => void,
    undoable = true
  ): void {
    const revision = this.revisionValue;
    model.transact(
      () => {
        if (model.nbformat_minor < 5) {
          model.nbformat_minor = 5;
        }
        change();
      },
      undoable
    );
    if (this.revisionValue !== revision) {
      this.scheduleAutosave();
    }
  }

  private scheduleAutosave(): void {
    this.cancelAutosave();
    this.autosaveTimer = globalThis.setTimeout(() => {
      this.autosaveTimer = null;
      void this.queueSave(false).catch((error: unknown) => {
        this.reportSaveError(error);
      });
    }, NOTEBOOK_AUTOSAVE_DELAY_MS);
  }

  private cancelAutosave(): void {
    if (this.autosaveTimer === null) {
      return;
    }
    globalThis.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = null;
  }

  private async waitForSaveTail(): Promise<void> {
    await this.saveTail.catch(() => undefined);
  }

  private writableModel(): YNotebook {
    this.assertLive();
    if (this.stateValue !== "writable" || this.model === null) {
      throw readonlyError(this.readonlyReasonValue);
    }
    if (this.closing) {
      throw readonlyError(
        "The notebook session is saving before close."
      );
    }
    return this.model;
  }

  private assertLive(): void {
    if (this.stateValue === "disposed") {
      throw new NotebookSessionError(
        "disposed",
        "The notebook session is disposed."
      );
    }
  }

  private isCurrent(generation: number): boolean {
    return (
      this.generation === generation &&
      this.stateValue !== "disposed"
    );
  }

  private transition(
    state: NotebookSessionState,
    readonlyReason: string | null
  ): void {
    const changed =
      this.stateValue !== state ||
      this.readonlyReasonValue !== readonlyReason;
    this.stateValue = state;
    this.readonlyReasonValue = readonlyReason;
    if (changed) {
      this.emit("state");
    }
  }

  private emit(type: NotebookSessionEvent["type"]): void {
    const event: NotebookSessionEvent = {
      type,
      revision: this.revisionValue,
      state: this.stateValue
    };
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

/**
 * Ref-counted owner of canonical notebook paths. Multiple Canvas cards lease
 * the same session; the provider and YNotebook are disposed after the final
 * lease is released.
 */
export class NotebookSessionRegistry {
  private readonly entries = new Map<string, RegistryEntry>();

  constructor(private readonly options: NotebookSessionRegistryOptions) {}

  async acquire(path: string): Promise<NotebookSessionLease> {
    const canonicalPath = canonicalNotebookPath(path);
    const entry = await this.reserveEntry(canonicalPath);

    let session: NotebookSession;
    try {
      session = await entry.promise;
    } catch (error) {
      entry.references -= 1;
      throw error;
    }

    let released = false;
    return {
      session,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        entry.references -= 1;
        if (
          entry.references === 0 &&
          this.entries.get(canonicalPath) === entry
        ) {
          void this.beginClose(canonicalPath, entry, true);
        }
      }
    };
  }

  close(path: string): Promise<void> {
    const canonicalPath = canonicalNotebookPath(path);
    const entry = this.entries.get(canonicalPath);
    if (entry === undefined) {
      return Promise.resolve();
    }
    return this.beginClose(canonicalPath, entry, true);
  }

  async dispose(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(
      entries.map(async (entry) => {
        try {
          const session = await entry.promise;
          await session.close(true);
        } catch (error) {
          this.reportSaveError(entry.path, error);
        }
      })
    );
  }

  private async reserveEntry(
    canonicalPath: string
  ): Promise<RegistryEntry> {
    for (;;) {
      const existing = this.entries.get(canonicalPath);
      if (existing?.closing !== null && existing?.closing !== undefined) {
        await existing.closing;
        continue;
      }
      if (existing !== undefined) {
        existing.references += 1;
        return existing;
      }

      const promise = NotebookSession.open(canonicalPath, this.options);
      const created: RegistryEntry = {
        path: canonicalPath,
        promise,
        references: 1,
        closing: null
      };
      this.entries.set(canonicalPath, created);
      void promise.catch(() => {
        if (
          this.entries.get(canonicalPath) === created &&
          created.closing === null
        ) {
          this.entries.delete(canonicalPath);
        }
      });
      return created;
    }
  }

  private beginClose(
    canonicalPath: string,
    entry: RegistryEntry,
    saveDirty: boolean
  ): Promise<void> {
    if (entry.closing !== null) {
      return entry.closing;
    }
    entry.closing = entry.promise
      .then(async (session) => {
        await session.close(saveDirty);
      })
      .catch((error: unknown) => {
        this.reportSaveError(canonicalPath, error);
      })
      .finally(() => {
        if (this.entries.get(canonicalPath) === entry) {
          this.entries.delete(canonicalPath);
        }
      });
    return entry.closing;
  }

  private reportSaveError(path: string, error: unknown): void {
    this.options.onSaveError?.(path, error);
  }
}

export function canonicalNotebookPath(path: string): string {
  if (path.length === 0 || path.startsWith("/")) {
    throw invalidPath(path);
  }
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length === 0) {
        throw invalidPath(path);
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw invalidPath(path);
  }
  return segments.join("/");
}

interface RegistryEntry {
  readonly path: string;
  readonly promise: Promise<NotebookSession>;
  references: number;
  closing: Promise<void> | null;
}

function makeCell(
  kind: NotebookCellKind,
  options: AddNotebookCellOptions
):
  | Partial<nbformat.ICodeCell>
  | Partial<nbformat.IMarkdownCell>
  | Partial<nbformat.IRawCell> {
  const source = options.source ?? "";
  const metadata = structuredClone(options.metadata ?? {});
  if (kind === "code") {
    return {
      cell_type: "code",
      source,
      metadata,
      outputs: [],
      execution_count: null
    };
  }
  return {
    cell_type: kind,
    source,
    metadata
  };
}

function findCell(model: YNotebook, cellId: string): YCellType {
  const cell = model.cells.find((candidate) => candidate.id === cellId);
  if (cell === undefined) {
    throw new NotebookSessionError(
      "cell_not_found",
      `Notebook cell not found: ${cellId}`
    );
  }
  return cell;
}

function findCodeCell(model: YNotebook, cellId: string): YCodeCell {
  const cell = findCell(model, cellId);
  if (cell.cell_type !== "code") {
    throw new NotebookSessionError(
      "wrong_cell_type",
      `Notebook cell ${cellId} is not a code cell.`
    );
  }
  return cell;
}

function findCellIndex(model: YNotebook, cellId: string): number {
  const index = model.cells.findIndex(
    (candidate) => candidate.id === cellId
  );
  if (index === -1) {
    throw new NotebookSessionError(
      "cell_not_found",
      `Notebook cell not found: ${cellId}`
    );
  }
  return index;
}

function assertInsertionIndex(index: number, length: number): void {
  if (!Number.isInteger(index) || index < 0 || index > length) {
    throw new NotebookSessionError(
      "invalid_index",
      `Cell insertion index ${String(index)} is outside 0..${String(length)}.`
    );
  }
}

function assertExistingIndex(index: number, length: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new NotebookSessionError(
      "invalid_index",
      `Cell index ${String(index)} is outside 0..${String(Math.max(0, length - 1))}.`
    );
  }
}

function readonlyError(reason: string | null): NotebookSessionError {
  return new NotebookSessionError(
    "readonly",
    reason ?? "The notebook session is read-only."
  );
}

function invalidPath(path: string): NotebookSessionError {
  return new NotebookSessionError(
    "invalid_path",
    `Notebook path must be vault-relative: ${path}`
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The Jupyter document provider could not open this notebook.";
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function notebookVersion(model: YNotebook): string {
  return JSON.stringify(model.toJSON());
}

function promiseWithResolver(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
