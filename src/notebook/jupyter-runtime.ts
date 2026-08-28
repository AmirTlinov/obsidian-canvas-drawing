import {
  KernelManager,
  KernelMessage,
  SessionManager
} from "@jupyterlab/services";

import { createJupyterServerSettings } from "./server-settings";

import type * as nbformat from "@jupyterlab/nbformat";
import type { Kernel, ServerConnection, Session } from "@jupyterlab/services";
import type {
  JupyterServerConnection,
  JupyterServerIdentity
} from "./jupyter-server";
import type {
  ProjectEnvironmentIdentity
} from "./project-environment-contract";

export interface NotebookCodeCellSnapshot {
  readonly id: string;
  readonly source: string;
}

export interface NotebookCodeSnapshot {
  /** A revision which changes when code or cell order changes. */
  readonly sourceRevision: string;
  readonly cells: readonly NotebookCodeCellSnapshot[];
}

export type NotebookExecutionStatus =
  | "ok"
  | "error"
  | "abort"
  | "transport_error";

export type NotebookExecutionEvent =
  | {
      readonly type: "execution_count";
      readonly executionCount: nbformat.ExecutionCount;
    }
  | {
      readonly type: "append_output";
      readonly output: nbformat.IOutput;
      readonly displayId?: string;
    }
  | {
      readonly type: "clear_output";
      readonly wait: boolean;
    }
  | {
      readonly type: "update_display_data";
      readonly displayId: string;
      readonly data: nbformat.IMimeBundle;
      readonly metadata: nbformat.OutputMetadata;
    }
  | {
      readonly type: "complete";
      readonly status: NotebookExecutionStatus;
      readonly executionCount: nbformat.ExecutionCount;
    };

/**
 * A document-owned execution sink. Its implementation is responsible for
 * rejecting events when the captured cell source is no longer current.
 */
export interface NotebookCellExecutionSink {
  apply(event: NotebookExecutionEvent): void | Promise<void>;
}

export interface NotebookExecutionDocument {
  snapshotCodeCells(): NotebookCodeSnapshot;
  beginCellExecution(request: {
    readonly cellId: string;
    readonly source: string;
    readonly sourceRevision: string;
  }): NotebookCellExecutionSink | Promise<NotebookCellExecutionSink>;
}

export interface JupyterSessionManagerPort {
  readonly ready: Promise<void>;
  refreshRunning(): Promise<void>;
  running(): IterableIterator<Session.IModel>;
  connectTo(options: { readonly model: Session.IModel }): Session.ISessionConnection;
  startNew(options: Session.ISessionOptions): Promise<Session.ISessionConnection>;
  dispose(): void;
}

export interface JupyterServicesBundle {
  readonly sessions: JupyterSessionManagerPort;
  readonly serverSettings: ServerConnection.ISettings;
  dispose(): void;
}

export type JupyterServicesFactory = (
  server: JupyterServerConnection
) => JupyterServicesBundle;

export interface JupyterRuntimeEnvironmentPort {
  resolveNotebookPath(notebookPath: string): string;
  connect(notebookPath: string): Promise<ProjectEnvironmentIdentity>;
  refresh(notebookPath: string): Promise<ProjectEnvironmentIdentity>;
}

export interface JupyterRuntimeServerPort {
  ensureServer(): Promise<JupyterServerConnection>;
  isReady?(connection: JupyterServerConnection): Promise<boolean>;
  dispose(): Promise<void>;
}

export interface JupyterRuntimeOptions {
  readonly servers: JupyterRuntimeServerPort;
  readonly environments: JupyterRuntimeEnvironmentPort;
  readonly servicesFactory?: JupyterServicesFactory;
  readonly createServerSettings?: (
    server: JupyterServerConnection
  ) => ServerConnection.ISettings;
}

export interface JupyterProjectIdentity {
  readonly notebookPath: string;
  readonly serverPath: string;
  readonly server: JupyterServerIdentity;
  readonly projectRoot: string;
  readonly kernelSpecName: string;
  readonly kernelSpecDisplayName: string;
  readonly environmentLockHash: string;
  readonly sessionId: string;
  readonly kernelId: string;
  readonly kernelName: string;
  readonly sessionOwnership: "attached" | "owned";
}

/** The UI and widget manager must reuse this exact kernel connection. */
export interface JupyterProjectLease {
  readonly identity: JupyterProjectIdentity;
  readonly kernel: Kernel.IKernelConnection;
  /** Shared with the document provider; never include this object in receipts. */
  readonly serverSettings: ServerConnection.ISettings;
}

export interface CellExecutionReceipt {
  readonly notebookPath: string;
  readonly cellId: string;
  readonly sourceRevision: string;
  readonly kernelId: string;
  readonly status: NotebookExecutionStatus;
  readonly executionCount: nbformat.ExecutionCount;
}

export interface ExecuteCellRequest {
  readonly cellId: string;
  readonly sourceRevision: string;
}

export interface RunNotebookRequest {
  readonly sourceRevision: string;
}

export interface NotebookRunReceipt {
  readonly notebookPath: string;
  readonly sourceRevision: string;
  /** Exact code snapshot whose outputs the receipt describes. */
  readonly executedCodeCells: readonly NotebookCodeCellSnapshot[];
  readonly kernelId: string;
  readonly kernelSpecName: string;
  readonly environmentLockHash: string;
  readonly cells: readonly CellExecutionReceipt[];
}

class JupyterRuntimeError extends Error {
  constructor(
    readonly code:
      | "disposed"
      | "invalid_server_root"
      | "kernel_unavailable"
      | "session_not_found"
      | "cell_not_found"
      | "stale_revision"
      | "foreign_kernel_activity",
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "JupyterRuntimeError";
  }
}

class NotebookCleanRunInvalidatedError extends JupyterRuntimeError {
  readonly reason = "foreign_execution" as const;

  constructor(readonly foreignMessageId: string) {
    super(
      "foreign_kernel_activity",
      `Fresh run was invalidated by execution from another kernel client (${foreignMessageId}).`
    );
    this.name = "NotebookCleanRunInvalidatedError";
  }
}

interface RuntimeEntry {
  readonly notebookPath: string;
  readonly serverPath: string;
  environment: ProjectEnvironmentIdentity;
  readonly server: JupyterServerConnection;
  readonly serverSettings: ServerConnection.ISettings;
  readonly session: Session.ISessionConnection;
  readonly createdByRuntime: boolean;
  tail: Promise<void>;
  closing: boolean;
}

interface RuntimeSlot {
  readonly opening: Promise<RuntimeEntry>;
  closing: Promise<void> | null;
}

const runtimeSlotClosing = (
  slot: RuntimeSlot
): Promise<void> | null => slot.closing;

/**
 * One execution owner for all notebook cards. A notebook path maps to exactly
 * one Jupyter session connection and one serialized execution queue.
 */
export class JupyterRuntime {
  private readonly servers: JupyterRuntimeServerPort;
  private readonly environments: JupyterRuntimeEnvironmentPort;
  private readonly servicesFactory: JupyterServicesFactory;
  private readonly entries = new Map<string, RuntimeSlot>();
  private services: JupyterServicesBundle | null = null;
  private servicesServerUrl: string | null = null;
  private disposePromise: Promise<void> | null = null;
  private disposed = false;

  constructor(options: JupyterRuntimeOptions) {
    this.servers = options.servers;
    this.environments = options.environments;
    this.servicesFactory = options.servicesFactory ?? ((server) =>
      createJupyterLabServicesBundle(
        server,
        options.createServerSettings ?? createJupyterServerSettings
      )
    );
  }

  async ensureProject(notebookPath: string): Promise<JupyterProjectLease> {
    this.assertLive();
    const absolutePath = this.environments.resolveNotebookPath(notebookPath);
    for (;;) {
      this.assertLive();
      const slot =
        this.entries.get(absolutePath) ??
        this.createSlot(absolutePath);
      if (slot.closing !== null) {
        await slot.closing;
        continue;
      }

      let entry: RuntimeEntry;
      try {
        entry = await slot.opening;
      } catch (error) {
        if (
          this.entries.get(absolutePath) === slot &&
          runtimeSlotClosing(slot) === null
        ) {
          this.entries.delete(absolutePath);
        }
        throw error;
      }
      this.assertLive();
      const closingAfterOpen = runtimeSlotClosing(slot);
      if (closingAfterOpen !== null) {
        await closingAfterOpen;
        continue;
      }
      if (this.entries.get(absolutePath) !== slot) {
        continue;
      }
      if (isEntryLive(entry)) {
        return leaseForEntry(entry);
      }
      await this.closeSlot(absolutePath, slot);
    }
  }

  async getExistingProject(
    notebookPath: string
  ): Promise<JupyterProjectLease | null> {
    this.assertLive();
    const absolutePath = this.environments.resolveNotebookPath(notebookPath);
    const slot = this.entries.get(absolutePath);
    if (slot === undefined || slot.closing !== null) {
      return null;
    }
    const entry = await slot.opening;
    this.assertLive();
    return (
      runtimeSlotClosing(slot) === null &&
      this.entries.get(absolutePath) === slot &&
      isEntryLive(entry)
    )
      ? leaseForEntry(entry)
      : null;
  }

  async executeCell(
    notebookPath: string,
    document: NotebookExecutionDocument,
    request: ExecuteCellRequest
  ): Promise<CellExecutionReceipt> {
    const entry = await this.requireExistingEntry(notebookPath);
    return this.enqueue(entry, async () => {
      const snapshot = document.snapshotCodeCells();
      assertSourceRevision(snapshot, request.sourceRevision);
      const cell = snapshot.cells.find(
        (candidate) => candidate.id === request.cellId
      );
      if (cell === undefined) {
        throw new JupyterRuntimeError(
          "cell_not_found",
          `Notebook cell ${request.cellId} does not exist.`
        );
      }
      return this.executeNow(entry, document, snapshot, cell);
    });
  }

  async runAll(
    notebookPath: string,
    document: NotebookExecutionDocument,
    request: RunNotebookRequest
  ): Promise<NotebookRunReceipt> {
    return this.runSnapshot(notebookPath, document, request, false);
  }

  async runAllClean(
    notebookPath: string,
    document: NotebookExecutionDocument,
    request: RunNotebookRequest
  ): Promise<NotebookRunReceipt> {
    return this.runSnapshot(notebookPath, document, request, true);
  }

  async interrupt(notebookPath: string): Promise<void> {
    const entry = await this.requireExistingEntry(notebookPath);
    const kernel = requireKernel(entry.session);
    await kernel.interrupt();
  }

  async restart(notebookPath: string): Promise<JupyterProjectLease> {
    const entry = await this.requireExistingEntry(notebookPath);
    return this.enqueue(entry, async () => {
      await requireKernel(entry.session).restart();
      return leaseForEntry(entry);
    });
  }

  async stopNotebook(notebookPath: string): Promise<void> {
    const absolutePath = this.environments.resolveNotebookPath(notebookPath);
    const slot = this.entries.get(absolutePath);
    if (slot === undefined) {
      return;
    }
    await this.closeSlot(absolutePath, slot);
  }

  async dispose(): Promise<void> {
    if (this.disposePromise !== null) {
      return this.disposePromise;
    }
    this.disposed = true;
    this.disposePromise = this.disposeOwnedResources();
    return this.disposePromise;
  }

  private async disposeOwnedResources(): Promise<void> {
    const entries = [...this.entries.entries()];
    await Promise.allSettled(
      entries.map(([notebookPath, slot]) =>
        this.closeSlot(notebookPath, slot)
      )
    );
    this.entries.clear();
    this.services?.dispose();
    this.services = null;
    this.servicesServerUrl = null;
    await this.servers.dispose();
  }

  private async createEntry(notebookPath: string): Promise<RuntimeEntry> {
    const environment = await this.environments.connect(notebookPath);
    const server = await this.servers.ensureServer();
    const serverPath = jupyterServerPath(
      server.identity.rootDir,
      notebookPath
    );
    const services = this.servicesFor(server);
    await services.sessions.ready;
    await services.sessions.refreshRunning();

    const model = [...services.sessions.running()].find(
      (candidate) => normalizeServerPath(candidate.path) === serverPath
    );
    const createdByRuntime = model === undefined;
    const session =
      model === undefined
        ? await services.sessions.startNew({
            path: serverPath,
            name: portableBasename(notebookPath),
            type: "notebook",
            kernel: { name: environment.kernelName }
          })
        : services.sessions.connectTo({ model });

    try {
      if (
        session.kernel === null ||
        session.kernel.name !== environment.kernelName
      ) {
        await session.changeKernel({ name: environment.kernelName });
      }
      requireKernel(session);
      return {
        notebookPath,
        serverPath,
        environment,
        server,
        serverSettings: services.serverSettings,
        session,
        createdByRuntime,
        tail: Promise.resolve(),
        closing: false
      };
    } catch (error) {
      if (createdByRuntime) {
        await session.shutdown().catch(() => undefined);
      }
      session.dispose();
      throw error;
    }
  }

  private createSlot(notebookPath: string): RuntimeSlot {
    const slot: RuntimeSlot = {
      opening: this.createEntry(notebookPath),
      closing: null
    };
    this.entries.set(notebookPath, slot);
    void slot.opening.catch(() => {
      if (
        this.entries.get(notebookPath) === slot &&
        slot.closing === null
      ) {
        this.entries.delete(notebookPath);
      }
    });
    return slot;
  }

  private closeSlot(
    notebookPath: string,
    slot: RuntimeSlot
  ): Promise<void> {
    if (slot.closing !== null) {
      return slot.closing;
    }
    slot.closing = slot.opening
      .then(
        (entry) => closeEntry(entry, this.servers),
        () => undefined
      )
      .finally(() => {
        if (this.entries.get(notebookPath) === slot) {
          this.entries.delete(notebookPath);
        }
      });
    return slot.closing;
  }

  private servicesFor(server: JupyterServerConnection): JupyterServicesBundle {
    if (this.services !== null) {
      if (this.servicesServerUrl !== server.identity.baseUrl) {
        throw new JupyterRuntimeError(
          "kernel_unavailable",
          "The Jupyter server changed while notebook sessions were active."
        );
      }
      return this.services;
    }
    const services = this.servicesFactory(server);
    this.services = services;
    this.servicesServerUrl = server.identity.baseUrl;
    return services;
  }

  private async requireExistingEntry(
    notebookPath: string
  ): Promise<RuntimeEntry> {
    this.assertLive();
    const absolutePath = this.environments.resolveNotebookPath(notebookPath);
    const slot = this.entries.get(absolutePath);
    if (slot === undefined || slot.closing !== null) {
      throw new JupyterRuntimeError(
        "session_not_found",
        "No live Jupyter session exists for this notebook."
      );
    }
    const entry = await slot.opening;
    this.assertLive();
    if (
      runtimeSlotClosing(slot) !== null ||
      this.entries.get(absolutePath) !== slot ||
      !isEntryLive(entry)
    ) {
      throw new JupyterRuntimeError(
        "session_not_found",
        "No live Jupyter session exists for this notebook."
      );
    }
    return entry;
  }

  private async runSnapshot(
    notebookPath: string,
    document: NotebookExecutionDocument,
    request: RunNotebookRequest,
    clean: boolean
  ): Promise<NotebookRunReceipt> {
    const entry = await this.requireExistingEntry(notebookPath);
    return this.enqueue(entry, async () => {
      let activityFence: CleanRunKernelActivityFence | null = null;
      try {
        let snapshot = document.snapshotCodeCells();
        assertSourceRevision(snapshot, request.sourceRevision);
        if (clean) {
          entry.environment = await this.environments.refresh(
            entry.notebookPath
          );
          snapshot = document.snapshotCodeCells();
          assertSourceRevision(snapshot, request.sourceRevision);
          const kernel = requireKernel(entry.session);
          await kernel.restart();
          activityFence = new CleanRunKernelActivityFence(kernel);
          snapshot = document.snapshotCodeCells();
          assertSourceRevision(snapshot, request.sourceRevision);
        }
        const receipts: CellExecutionReceipt[] = [];
        for (const cell of snapshot.cells) {
          activityFence?.assertUncontaminated();
          const receipt = await this.executeNow(
            entry,
            document,
            snapshot,
            cell,
            activityFence
          );
          activityFence?.assertUncontaminated();
          receipts.push(receipt);
          if (receipt.status !== "ok") {
            break;
          }
        }
        activityFence?.assertUncontaminated();
        const kernel = requireKernel(entry.session);
        return {
          notebookPath: entry.notebookPath,
          sourceRevision: snapshot.sourceRevision,
          executedCodeCells: snapshot.cells.map((cell) => ({ ...cell })),
          kernelId: kernel.id,
          kernelSpecName: entry.environment.kernelName,
          environmentLockHash: entry.environment.lockHash,
          cells: receipts
        };
      } finally {
        activityFence?.dispose();
      }
    });
  }

  private async executeNow(
    entry: RuntimeEntry,
    document: NotebookExecutionDocument,
    snapshot: NotebookCodeSnapshot,
    cell: NotebookCodeCellSnapshot,
    activityFence: CleanRunKernelActivityFence | null = null
  ): Promise<CellExecutionReceipt> {
    const kernel = requireKernel(entry.session);
    const sink = await document.beginCellExecution({
      cellId: cell.id,
      source: cell.source,
      sourceRevision: snapshot.sourceRevision
    });
    let executionCount: nbformat.ExecutionCount = null;
    let completed = false;
    let eventTail = Promise.resolve();

    try {
      const future = kernel.requestExecute({
        code: cell.source,
        silent: false,
        store_history: true,
        allow_stdin: false,
        stop_on_error: true
      });
      activityFence?.registerOwnedMessage(
        future.msg.header.msg_id
      );
      future.onIOPub = (message) => {
        const event = kernelMessageEvent(message);
        if (event !== null) {
          eventTail = eventTail.then(async () => {
            if (event.type === "execution_count") {
              executionCount = event.executionCount;
            }
            await sink.apply(event);
          });
        }
      };
      const reply = await future.done;
      // JupyterLab futures do not await promises returned by onIOPub. Keep the
      // document sink on one explicit tail so persisted outputs cannot be
      // overtaken by the execute reply or the following notebook save.
      await eventTail;
      executionCount = reply.content.execution_count;
      const status = normalizeExecutionStatus(reply.content.status);
      await sink.apply({ type: "complete", status, executionCount });
      completed = true;
      return {
        notebookPath: entry.notebookPath,
        cellId: cell.id,
        sourceRevision: snapshot.sourceRevision,
        kernelId: kernel.id,
        status,
        executionCount
      };
    } catch (error) {
      if (!completed) {
        await Promise.resolve(
          sink.apply({
            type: "complete",
            status: "transport_error",
            executionCount
          })
        ).catch(() => undefined);
      }
      throw error;
    }
  }

  private async enqueue<T>(
    entry: RuntimeEntry,
    operation: () => Promise<T>
  ): Promise<T> {
    assertEntryAcceptsWork(entry);
    const previous = entry.tail;
    let release: () => void = () => undefined;
    entry.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    try {
      assertEntryAcceptsWork(entry);
      return await operation();
    } finally {
      release();
    }
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new JupyterRuntimeError("disposed", "JupyterRuntime is disposed.");
    }
  }
}

function createJupyterLabServicesBundle(
  server: JupyterServerConnection,
  createServerSettings: (
    server: JupyterServerConnection
  ) => ServerConnection.ISettings
): JupyterServicesBundle {
  const serverSettings = createServerSettings(server);
  const kernels = new KernelManager({
    serverSettings,
    standby: "never"
  });
  const sessions = new SessionManager({
    kernelManager: kernels,
    serverSettings,
    standby: "never"
  });
  return {
    sessions,
    serverSettings,
    dispose: () => {
      sessions.dispose();
      kernels.dispose();
    }
  };
}

class CleanRunKernelActivityFence {
  private readonly ownedMessageIds = new Set<string>();
  private foreignMessageId: string | null = null;
  private disposed = false;

  constructor(private readonly kernel: Kernel.IKernelConnection) {
    kernel.anyMessage.connect(this.onAnyMessage);
  }

  registerOwnedMessage(messageId: string): void {
    this.ownedMessageIds.add(messageId);
  }

  assertUncontaminated(): void {
    if (this.foreignMessageId !== null) {
      throw new NotebookCleanRunInvalidatedError(
        this.foreignMessageId
      );
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.kernel.anyMessage.disconnect(this.onAnyMessage);
  }

  private readonly onAnyMessage = (
    _kernel: Kernel.IKernelConnection,
    args: Kernel.IAnyMessageArgs
  ): void => {
    if (args.direction !== "recv") {
      return;
    }
    const parent = args.msg.parent_header;
    if (
      parent.msg_type !== "execute_request" ||
      typeof parent.msg_id !== "string" ||
      this.ownedMessageIds.has(parent.msg_id)
    ) {
      return;
    }
    this.foreignMessageId ??= parent.msg_id;
  };
}

function kernelMessageEvent(
  message: KernelMessage.IIOPubMessage
): NotebookExecutionEvent | null {
  if (KernelMessage.isExecuteInputMsg(message)) {
    return {
      type: "execution_count",
      executionCount: message.content.execution_count
    };
  }
  if (KernelMessage.isStreamMsg(message)) {
    return {
      type: "append_output",
      output: {
        output_type: "stream",
        name: message.content.name,
        text: message.content.text
      }
    };
  }
  if (KernelMessage.isErrorMsg(message)) {
    return {
      type: "append_output",
      output: {
        output_type: "error",
        ename: message.content.ename,
        evalue: message.content.evalue,
        traceback: message.content.traceback
      }
    };
  }
  if (KernelMessage.isExecuteResultMsg(message)) {
    const displayId = message.content.transient?.display_id;
    return {
      type: "append_output",
      output: {
        output_type: "execute_result",
        execution_count: message.content.execution_count,
        data: message.content.data,
        metadata: message.content.metadata
      },
      ...(displayId === undefined ? {} : { displayId })
    };
  }
  if (KernelMessage.isDisplayDataMsg(message)) {
    const displayId = message.content.transient?.display_id;
    return {
      type: "append_output",
      output: {
        output_type: "display_data",
        data: message.content.data,
        metadata: message.content.metadata
      },
      ...(displayId === undefined ? {} : { displayId })
    };
  }
  if (KernelMessage.isUpdateDisplayDataMsg(message)) {
    return {
      type: "update_display_data",
      displayId: message.content.transient.display_id,
      data: message.content.data,
      metadata: message.content.metadata
    };
  }
  if (KernelMessage.isClearOutputMsg(message)) {
    return {
      type: "clear_output",
      wait: message.content.wait
    };
  }
  return null;
}

function normalizeExecutionStatus(
  status: "ok" | "error" | "abort"
): NotebookExecutionStatus {
  return status;
}

function leaseForEntry(entry: RuntimeEntry): JupyterProjectLease {
  const kernel = requireKernel(entry.session);
  const identity: JupyterProjectIdentity = {
    notebookPath: entry.notebookPath,
    serverPath: entry.serverPath,
    server: entry.server.identity,
    projectRoot: entry.environment.projectRoot,
    kernelSpecName: entry.environment.kernelName,
    kernelSpecDisplayName: entry.environment.kernelDisplayName,
    environmentLockHash: entry.environment.lockHash,
    sessionId: entry.session.id,
    kernelId: kernel.id,
    kernelName: kernel.name,
    sessionOwnership: entry.createdByRuntime ? "owned" : "attached"
  };
  const lease = { identity } as JupyterProjectLease;
  Object.defineProperties(lease, {
    kernel: {
      value: kernel,
      enumerable: false
    },
    serverSettings: {
      value: entry.serverSettings,
      enumerable: false
    }
  });
  return lease;
}

function requireKernel(
  session: Session.ISessionConnection
): Kernel.IKernelConnection {
  const kernel = session.kernel;
  if (kernel === null || kernel.isDisposed || kernel.status === "dead") {
    throw new JupyterRuntimeError(
      "kernel_unavailable",
      "The notebook session has no live kernel."
    );
  }
  return kernel;
}

function isEntryLive(entry: RuntimeEntry): boolean {
  if (entry.session.isDisposed) {
    return false;
  }
  const kernel = entry.session.kernel;
  return kernel !== null && !kernel.isDisposed && kernel.status !== "dead";
}

async function closeEntry(
  entry: RuntimeEntry,
  servers: JupyterRuntimeServerPort
): Promise<void> {
  entry.closing = true;
  if (!entry.createdByRuntime) {
    await entry.tail.catch(() => undefined);
    entry.session.dispose();
    return;
  }
  const kernel = entry.session.kernel;
  if (kernel !== null) {
    await kernel.interrupt().catch(() => undefined);
  }
  await entry.tail.catch(() => undefined);
  try {
    if (!entry.session.isDisposed) {
      try {
        await entry.session.shutdown();
      } catch (error) {
        if (
          entry.server.identity.ownership !== "owned" ||
          servers.isReady === undefined ||
          await servers.isReady(entry.server)
        ) {
          throw error;
        }
      }
    }
  } finally {
    entry.session.dispose();
  }
}

function assertEntryAcceptsWork(entry: RuntimeEntry): void {
  if (entry.closing) {
    throw new JupyterRuntimeError(
      "session_not_found",
      "The Jupyter session is closing and cannot accept more work."
    );
  }
}

export function jupyterServerPath(
  rootDir: string,
  notebookPath: string
): string {
  const normalizedRoot = normalizeAbsolutePath(rootDir).replace(/\/+$/u, "");
  const normalizedNotebook = normalizeAbsolutePath(notebookPath);
  const relative = normalizedNotebook.startsWith(`${normalizedRoot}/`)
    ? normalizedNotebook.slice(normalizedRoot.length + 1)
    : `../${normalizedNotebook}`;
  if (
    relative === "" ||
    relative.startsWith("..") ||
    isAbsolutePath(relative)
  ) {
    throw new JupyterRuntimeError(
      "invalid_server_root",
      "The selected Jupyter Server cannot access this notebook path."
    );
  }
  return normalizeServerPath(relative);
}

function portableBasename(value: string): string {
  return value.replaceAll("\\", "/").split("/").at(-1) ?? value;
}

function normalizeAbsolutePath(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const prefix = /^[A-Za-z]:\//u.test(normalized)
    ? ""
    : normalized.startsWith("/") ? "/" : "";
  return `${prefix}${parts.join("/")}`;
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value);
}

function normalizeServerPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\/+/, "");
}

function assertSourceRevision(
  snapshot: NotebookCodeSnapshot,
  expectedRevision: string
): void {
  if (snapshot.sourceRevision !== expectedRevision) {
    throw new JupyterRuntimeError(
      "stale_revision",
      "Notebook code changed after execution was approved."
    );
  }
}
