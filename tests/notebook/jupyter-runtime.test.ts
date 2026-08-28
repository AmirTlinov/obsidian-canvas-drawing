import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type {
  Kernel,
  KernelMessage,
  ServerConnection,
  Session
} from "@jupyterlab/services";
import {
  JupyterRuntime
} from "../../src/notebook/jupyter-runtime";

import type {
  JupyterServicesBundle,
  NotebookCellExecutionSink,
  NotebookExecutionDocument,
  NotebookExecutionEvent
} from "../../src/notebook/jupyter-runtime";
import type { JupyterServerConnection } from "../../src/notebook/jupyter-server";
import type { ProjectEnvironmentIdentity } from "../../src/notebook/project-environment-contract";

const NOTEBOOK = "/vault/Research/Study.ipynb";
const ENVIRONMENT: ProjectEnvironmentIdentity = {
  projectRoot: "/vault/Research",
  pyprojectPath: "/vault/Research/pyproject.toml",
  lockPath: "/vault/Research/uv.lock",
  pythonPath: "/vault/Research/.venv/bin/python",
  kernelName: "canvas-research-abc123",
  kernelDisplayName: "Canvas Research (Research)",
  lockHash: "lock-hash"
};
const SERVER: JupyterServerConnection = {
  identity: {
    baseUrl: "http://127.0.0.1:8888/",
    rootDir: "/vault",
    pid: 42,
    ownership: "external"
  },
  authorizationToken: () => "secret"
};

interface ExecutionFixture {
  readonly messages: readonly KernelMessage.IIOPubMessage[];
  readonly status?: "ok" | "error" | "abort";
  readonly executionCount?: number | null;
  readonly awaitIOPubHandlers?: boolean;
  readonly waitFor?: Promise<void>;
}

interface FakeExecutionFuture {
  readonly msg: KernelMessage.IExecuteRequestMsg;
  onIOPub: (
    message: KernelMessage.IIOPubMessage
  ) => void | PromiseLike<void>;
  readonly done: Promise<KernelMessage.IExecuteReplyMsg>;
}

type FakeRequestExecute = (
  request: KernelMessage.IExecuteRequestMsg["content"]
) => FakeExecutionFuture;

interface FakeKernelFixture {
  readonly kernel: Kernel.IKernelConnection;
  readonly requestExecute: Mock<FakeRequestExecute>;
  readonly interrupt: Mock<() => Promise<void>>;
  readonly restart: Mock<() => Promise<void>>;
  emitAnyMessage(args: Kernel.IAnyMessageArgs): void;
}

function fakeKernel(executions: readonly ExecutionFixture[]): FakeKernelFixture {
  const interrupt = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const restart = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const messageListeners = new Set<
    (
      sender: Kernel.IKernelConnection,
      args: Kernel.IAnyMessageArgs
    ) => void
  >();
  const emitAnyMessage = (args: Kernel.IAnyMessageArgs): void => {
    for (const listener of messageListeners) {
      listener(kernelConnection, args);
    }
  };
  let executionIndex = 0;
  const requestExecute = vi.fn<FakeRequestExecute>((request) => {
    const execution = executions[executionIndex];
    executionIndex += 1;
    if (execution === undefined) {
      throw new Error("Missing execution fixture.");
    }
    const requestMessage = {
      channel: "shell",
      header: {
        date: new Date(0).toISOString(),
        msg_id: `ui-execute-${String(executionIndex)}`,
        msg_type: "execute_request",
        session: "canvas-drawing-test",
        username: "test",
        version: "5.3"
      },
      parent_header: {},
      metadata: {},
      content: request,
      buffers: []
    } as unknown as KernelMessage.IExecuteRequestMsg;
    let onIOPub: (
      message: KernelMessage.IIOPubMessage
    ) => void | PromiseLike<void> = () => undefined;
    const future = {
      msg: requestMessage,
      get onIOPub() {
        return onIOPub;
      },
      set onIOPub(callback: typeof onIOPub) {
        onIOPub = callback;
      },
      done: (async () => {
        await Promise.resolve();
        await execution.waitFor;
        for (const message of execution.messages) {
          const parentHeader = (
            message as unknown as {
              readonly parent_header?: {
                readonly msg_id?: unknown;
              };
            }
          ).parent_header;
          const delivered =
            typeof parentHeader?.msg_id === "string"
              ? message
              : ({
                  ...message,
                  parent_header: requestMessage.header
                } as KernelMessage.IIOPubMessage);
          emitAnyMessage({ msg: delivered, direction: "recv" });
          const handled = onIOPub(delivered);
          if (execution.awaitIOPubHandlers !== false) {
            await handled;
          }
        }
        return {
          content: {
            status: execution.status ?? "ok",
            execution_count: execution.executionCount ?? 1
          }
        } as KernelMessage.IExecuteReplyMsg;
      })()
    };
    return future;
  });
  const anyMessage = {
    connect: (
      listener: (
        sender: Kernel.IKernelConnection,
        args: Kernel.IAnyMessageArgs
      ) => void
    ) => {
      messageListeners.add(listener);
      return true;
    },
    disconnect: (
      listener: (
        sender: Kernel.IKernelConnection,
        args: Kernel.IAnyMessageArgs
      ) => void
    ) => messageListeners.delete(listener)
  };
  const kernelConnection = {
    id: "kernel-1",
    name: "canvas-research-abc123",
    status: "idle",
    isDisposed: false,
    anyMessage,
    requestExecute,
    interrupt,
    restart
  } as unknown as Kernel.IKernelConnection;
  return {
    kernel: kernelConnection,
    requestExecute,
    interrupt,
    restart,
    emitAnyMessage
  };
}

interface FakeSessionFixture {
  readonly session: Session.ISessionConnection;
  readonly shutdown: Mock<() => Promise<void>>;
  readonly dispose: Mock<() => void>;
}

function fakeSession(kernel: Kernel.IKernelConnection): FakeSessionFixture {
  let disposed = false;
  const shutdown = vi.fn<() => Promise<void>>(() => {
    disposed = true;
    return Promise.resolve();
  });
  const dispose = vi.fn(() => {
    disposed = true;
  });
  const session = {
    id: "session-1",
    path: "Research/Study.ipynb",
    name: "Study.ipynb",
    type: "notebook",
    model: {
      id: "session-1",
      path: "Research/Study.ipynb",
      name: "Study.ipynb",
      type: "notebook",
      kernel: { id: kernel.id, name: kernel.name }
    },
    kernel,
    get isDisposed() {
      return disposed;
    },
    changeKernel: vi.fn(() => Promise.resolve(kernel)),
    shutdown,
    dispose
  } as unknown as Session.ISessionConnection;
  return { session, shutdown, dispose };
}

function runtimeFixture(options: {
  readonly executions: readonly ExecutionFixture[];
  readonly running?: readonly Session.IModel[];
  readonly server?: JupyterServerConnection;
  readonly serverReady?: boolean;
}): {
  readonly runtime: JupyterRuntime;
  readonly kernel: FakeKernelFixture;
  readonly session: FakeSessionFixture;
  readonly startNew: Mock<
    (options: Session.ISessionOptions) => Promise<Session.ISessionConnection>
  >;
  readonly connectTo: Mock<
    (options: { readonly model: Session.IModel }) => Session.ISessionConnection
  >;
  readonly connect: Mock<
    (notebookPath: string) => Promise<ProjectEnvironmentIdentity>
  >;
  readonly serverDispose: Mock<() => Promise<void>>;
  readonly serverReady: Mock<() => Promise<boolean>>;
  readonly bundleDispose: Mock<() => void>;
} {
  const kernel = fakeKernel(options.executions);
  const session = fakeSession(kernel.kernel);
  const models = [...(options.running ?? [])];
  const startNew = vi.fn<
    (options: Session.ISessionOptions) => Promise<Session.ISessionConnection>
  >(() => Promise.resolve(session.session));
  const connectTo = vi.fn<
    (options: { readonly model: Session.IModel }) => Session.ISessionConnection
  >(() => session.session);
  const bundleDispose = vi.fn();
  const bundle: JupyterServicesBundle = {
    serverSettings: {
      token: "secret"
    } as ServerConnection.ISettings,
    sessions: {
      ready: Promise.resolve(),
      refreshRunning: vi.fn(() => Promise.resolve()),
      running: () => models.values(),
      connectTo,
      startNew,
      dispose: vi.fn()
    },
    dispose: bundleDispose
  };
  const connect = vi.fn<
    (notebookPath: string) => Promise<ProjectEnvironmentIdentity>
  >(() => Promise.resolve(ENVIRONMENT));
  const serverDispose = vi.fn(() => Promise.resolve());
  const serverReady = vi.fn(() =>
    Promise.resolve(options.serverReady ?? true)
  );
  const runtime = new JupyterRuntime({
    servers: {
      ensureServer: vi.fn(() => Promise.resolve(options.server ?? SERVER)),
      isReady: serverReady,
      dispose: serverDispose
    },
    environments: {
      resolveNotebookPath: (notebookPath) =>
        notebookPath.startsWith("/")
          ? notebookPath
          : `/vault/${notebookPath}`,
      connect,
      refresh: vi.fn(() => Promise.resolve(ENVIRONMENT))
    },
    servicesFactory: () => bundle
  });
  return {
    runtime,
    kernel,
    session,
    startNew,
    connectTo,
    connect,
    serverDispose,
    serverReady,
    bundleDispose
  };
}

function executionDocument(
  cells = [
    { id: "cell-1", source: "print('hello')" },
    { id: "cell-2", source: "2 + 2" }
  ]
): {
  readonly document: NotebookExecutionDocument;
  readonly events: NotebookExecutionEvent[];
  readonly begin: Mock<NotebookExecutionDocument["beginCellExecution"]>;
} {
  const events: NotebookExecutionEvent[] = [];
  const sink: NotebookCellExecutionSink = {
    apply: (event) => {
      events.push(event);
    }
  };
  const begin = vi.fn<NotebookExecutionDocument["beginCellExecution"]>(() =>
    Promise.resolve(sink)
  );
  return {
    document: {
      snapshotCodeCells: () => ({
        sourceRevision: "source-revision",
        cells
      }),
      beginCellExecution: begin
    },
    events,
    begin
  };
}

function iopub(
  msgType: string,
  content: Record<string, unknown>
): KernelMessage.IIOPubMessage {
  return {
    header: { msg_type: msgType },
    content
  } as unknown as KernelMessage.IIOPubMessage;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

describe("JupyterRuntime session ownership", () => {
  it("creates exactly one managed session per notebook path", async () => {
    const fixture = runtimeFixture({ executions: [] });

    const [first, second] = await Promise.all([
      fixture.runtime.ensureProject(NOTEBOOK),
      fixture.runtime.ensureProject(NOTEBOOK)
    ]);

    expect(first.kernel).toBe(fixture.kernel.kernel);
    expect(second.kernel).toBe(first.kernel);
    expect(JSON.stringify(first)).not.toContain("secret");
    expect(first.identity).toMatchObject({
      notebookPath: NOTEBOOK,
      serverPath: "Research/Study.ipynb",
      sessionId: "session-1",
      kernelId: "kernel-1",
      sessionOwnership: "owned"
    });
    expect(fixture.connect).toHaveBeenCalledOnce();
    expect(fixture.startNew).toHaveBeenCalledOnce();
    expect(fixture.startNew).toHaveBeenCalledWith({
      path: "Research/Study.ipynb",
      name: "Study.ipynb",
      type: "notebook",
      kernel: { name: ENVIRONMENT.kernelName }
    });
  });

  it("keeps a closing path reserved until an opening session is fully stopped", async () => {
    const fixture = runtimeFixture({ executions: [] });
    const firstConnect = deferred<ProjectEnvironmentIdentity>();
    fixture.connect
      .mockImplementationOnce(() => firstConnect.promise)
      .mockImplementation(() => Promise.resolve(ENVIRONMENT));

    const secondKernel = fakeKernel([]);
    const secondSession = fakeSession(secondKernel.kernel);
    const sessions = [fixture.session, secondSession];
    let activeSessions = 0;
    let maximumActiveSessions = 0;
    const markStarted = sessions.map((session) => {
      let active = false;
      const shutdown = session.shutdown.getMockImplementation();
      session.shutdown.mockImplementation(async () => {
        if (active) {
          active = false;
          activeSessions -= 1;
        }
        await shutdown?.();
      });
      return () => {
        active = true;
        activeSessions += 1;
        maximumActiveSessions = Math.max(
          maximumActiveSessions,
          activeSessions
        );
      };
    });
    fixture.startNew.mockImplementation(() => {
      const index = fixture.startNew.mock.calls.length - 1;
      const session = sessions[index];
      const start = markStarted[index];
      if (session === undefined || start === undefined) {
        throw new Error("Unexpected third Jupyter session.");
      }
      start();
      return Promise.resolve(session.session);
    });

    const opening = fixture.runtime.ensureProject(NOTEBOOK);
    const stopping = fixture.runtime.stopNotebook(NOTEBOOK);
    const reopening = fixture.runtime.ensureProject(NOTEBOOK);

    await Promise.resolve();
    expect(fixture.connect).toHaveBeenCalledOnce();
    expect(fixture.startNew).not.toHaveBeenCalled();

    firstConnect.resolve(ENVIRONMENT);
    const [firstLease, , secondLease] = await Promise.all([
      opening,
      stopping,
      reopening
    ]);

    expect(fixture.startNew).toHaveBeenCalledTimes(2);
    expect(fixture.session.shutdown).toHaveBeenCalledOnce();
    expect(firstLease.kernel).toBe(secondLease.kernel);
    expect(firstLease.kernel).toBe(secondKernel.kernel);
    expect(maximumActiveSessions).toBe(1);
    expect(activeSessions).toBe(1);

    await fixture.runtime.dispose();
    expect(secondSession.shutdown).toHaveBeenCalledOnce();
    expect(activeSessions).toBe(0);
  });

  it("attaches a running server session and never shuts it down", async () => {
    const model: Session.IModel = {
      id: "existing-session",
      path: "Research/Study.ipynb",
      name: "Study.ipynb",
      type: "notebook",
      kernel: { id: "kernel-1", name: ENVIRONMENT.kernelName }
    };
    const fixture = runtimeFixture({ executions: [], running: [model] });

    const lease = await fixture.runtime.ensureProject(NOTEBOOK);
    expect(lease.identity.sessionOwnership).toBe("attached");
    expect(fixture.connectTo).toHaveBeenCalledWith({ model });
    expect(fixture.startNew).not.toHaveBeenCalled();

    await fixture.runtime.dispose();
    expect(fixture.session.shutdown).not.toHaveBeenCalled();
    expect(fixture.session.dispose).toHaveBeenCalledOnce();
    expect(fixture.bundleDispose).toHaveBeenCalledOnce();
    expect(fixture.serverDispose).toHaveBeenCalledOnce();
  });

  it("lets an attached-session execution finish before disposing its connection", async () => {
    const model: Session.IModel = {
      id: "existing-session",
      path: "Research/Study.ipynb",
      name: "Study.ipynb",
      type: "notebook",
      kernel: { id: "kernel-1", name: ENVIRONMENT.kernelName }
    };
    const fixture = runtimeFixture({
      running: [model],
      executions: [
        {
          awaitIOPubHandlers: false,
          messages: [
            iopub("stream", { name: "stdout", text: "finishing\n" })
          ]
        }
      ]
    });
    let releaseOutput: () => void = () => undefined;
    const outputBarrier = new Promise<void>((resolve) => {
      releaseOutput = resolve;
    });
    let markOutputStarted: () => void = () => undefined;
    const outputStarted = new Promise<void>((resolve) => {
      markOutputStarted = resolve;
    });
    const document: NotebookExecutionDocument = {
      snapshotCodeCells: () => ({
        sourceRevision: "source-revision",
        cells: [{ id: "cell-1", source: "print('finishing')" }]
      }),
      beginCellExecution: () => ({
        apply: async (event) => {
          if (event.type === "append_output") {
            markOutputStarted();
            await outputBarrier;
          }
        }
      })
    };
    await fixture.runtime.ensureProject(NOTEBOOK);

    const execution = fixture.runtime.executeCell(NOTEBOOK, document, {
      cellId: "cell-1",
      sourceRevision: "source-revision"
    });
    await outputStarted;
    const stopping = fixture.runtime.stopNotebook(NOTEBOOK);

    await Promise.resolve();
    expect(fixture.session.dispose).not.toHaveBeenCalled();
    releaseOutput();
    await Promise.all([execution, stopping]);

    expect(fixture.session.shutdown).not.toHaveBeenCalled();
    expect(fixture.session.dispose).toHaveBeenCalledOnce();
  });

  it("shuts down a session it created before disposing its connection", async () => {
    const fixture = runtimeFixture({ executions: [] });
    await fixture.runtime.ensureProject(NOTEBOOK);

    await fixture.runtime.stopNotebook(NOTEBOOK);

    expect(fixture.session.shutdown).toHaveBeenCalledOnce();
    expect(fixture.session.dispose).toHaveBeenCalledOnce();
  });

  it("treats an unreachable owned server as the finished shutdown owner", async () => {
    const fixture = runtimeFixture({
      executions: [],
      server: {
        ...SERVER,
        identity: { ...SERVER.identity, ownership: "owned" }
      },
      serverReady: false
    });
    await fixture.runtime.ensureProject(NOTEBOOK);
    fixture.session.shutdown.mockRejectedValue(
      new TypeError("Failed to fetch")
    );

    await expect(fixture.runtime.stopNotebook(NOTEBOOK)).resolves.toBeUndefined();

    expect(fixture.serverReady).toHaveBeenCalledOnce();
    expect(fixture.session.dispose).toHaveBeenCalledOnce();
  });

  it("reports a shutdown failure while the owned server is still reachable", async () => {
    const fixture = runtimeFixture({
      executions: [],
      server: {
        ...SERVER,
        identity: { ...SERVER.identity, ownership: "owned" }
      }
    });
    const failure = new Error("session shutdown rejected");
    await fixture.runtime.ensureProject(NOTEBOOK);
    fixture.session.shutdown.mockRejectedValue(failure);

    await expect(fixture.runtime.stopNotebook(NOTEBOOK)).rejects.toBe(failure);

    expect(fixture.serverReady).toHaveBeenCalledOnce();
    expect(fixture.session.dispose).toHaveBeenCalledOnce();
  });
});

describe("JupyterRuntime execution", () => {
  it("streams standard Jupyter outputs into the document-owned sink", async () => {
    const fixture = runtimeFixture({
      executions: [
        {
          executionCount: 7,
          messages: [
            iopub("execute_input", { code: "print('hello')", execution_count: 7 }),
            iopub("stream", { name: "stdout", text: "hello\n" }),
            iopub("display_data", {
              data: { "text/plain": "figure" },
              metadata: {},
              transient: { display_id: "display-1" }
            }),
            iopub("update_display_data", {
              data: { "text/plain": "updated" },
              metadata: {},
              transient: { display_id: "display-1" }
            }),
            iopub("clear_output", { wait: true })
          ]
        }
      ]
    });
    const document = executionDocument();
    await fixture.runtime.ensureProject(NOTEBOOK);

    const receipt = await fixture.runtime.executeCell(
      NOTEBOOK,
      document.document,
      {
        cellId: "cell-1",
        sourceRevision: "source-revision"
      }
    );

    expect(document.begin).toHaveBeenCalledWith({
      cellId: "cell-1",
      source: "print('hello')",
      sourceRevision: "source-revision"
    });
    expect(document.events).toEqual([
      { type: "execution_count", executionCount: 7 },
      {
        type: "append_output",
        output: { output_type: "stream", name: "stdout", text: "hello\n" }
      },
      {
        type: "append_output",
        output: {
          output_type: "display_data",
          data: { "text/plain": "figure" },
          metadata: {}
        },
        displayId: "display-1"
      },
      {
        type: "update_display_data",
        displayId: "display-1",
        data: { "text/plain": "updated" },
        metadata: {}
      },
      { type: "clear_output", wait: true },
      { type: "complete", status: "ok", executionCount: 7 }
    ]);
    expect(receipt).toMatchObject({
      cellId: "cell-1",
      sourceRevision: "source-revision",
      kernelId: "kernel-1",
      status: "ok",
      executionCount: 7
    });
  });

  it("waits for asynchronous IOPub writes before completing execution", async () => {
    const fixture = runtimeFixture({
      executions: [
        {
          executionCount: 1,
          awaitIOPubHandlers: false,
          messages: [
            iopub("stream", { name: "stdout", text: "persist me\n" })
          ]
        }
      ]
    });
    const events: NotebookExecutionEvent[] = [];
    let releaseWrite: () => void = () => undefined;
    const writeBarrier = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let markWriteStarted: () => void = () => undefined;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const document: NotebookExecutionDocument = {
      snapshotCodeCells: () => ({
        sourceRevision: "source-revision",
        cells: [{ id: "cell-1", source: "print('persist me')" }]
      }),
      beginCellExecution: () => ({
        apply: async (event) => {
          if (event.type === "append_output") {
            markWriteStarted();
            await writeBarrier;
          }
          events.push(event);
        }
      })
    };
    await fixture.runtime.ensureProject(NOTEBOOK);

    let settled = false;
    const execution = fixture.runtime.executeCell(NOTEBOOK, document, {
      cellId: "cell-1",
      sourceRevision: "source-revision"
    }).finally(() => {
      settled = true;
    });
    await writeStarted;

    expect(settled).toBe(false);
    expect(events).toEqual([]);
    releaseWrite();
    await execution;

    expect(events).toEqual([
      {
        type: "append_output",
        output: {
          output_type: "stream",
          name: "stdout",
          text: "persist me\n"
        }
      },
      { type: "complete", status: "ok", executionCount: 1 }
    ]);
  });

  it("rejects queued execution instead of running it after stop begins", async () => {
    const fixture = runtimeFixture({
      executions: [
        {
          awaitIOPubHandlers: false,
          messages: [
            iopub("stream", { name: "stdout", text: "first\n" })
          ]
        },
        { messages: [] }
      ]
    });
    let releaseFirst: () => void = () => undefined;
    const firstBarrier = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstDocument: NotebookExecutionDocument = {
      snapshotCodeCells: () => ({
        sourceRevision: "first-revision",
        cells: [{ id: "first", source: "first()" }]
      }),
      beginCellExecution: () => ({
        apply: async (event) => {
          if (event.type === "append_output") {
            markFirstStarted();
            await firstBarrier;
          }
        }
      })
    };
    const secondDocument: NotebookExecutionDocument = {
      snapshotCodeCells: () => ({
        sourceRevision: "second-revision",
        cells: [{ id: "second", source: "second()" }]
      }),
      beginCellExecution: () => ({ apply: () => undefined })
    };
    await fixture.runtime.ensureProject(NOTEBOOK);

    const first = fixture.runtime.executeCell(NOTEBOOK, firstDocument, {
      cellId: "first",
      sourceRevision: "first-revision"
    });
    await firstStarted;
    const second = fixture.runtime.executeCell(NOTEBOOK, secondDocument, {
      cellId: "second",
      sourceRevision: "second-revision"
    });
    const stopping = fixture.runtime.stopNotebook(NOTEBOOK);
    const secondRejected = expect(second).rejects.toMatchObject({
      code: "session_not_found"
    });

    releaseFirst();
    await first;
    await secondRejected;
    await stopping;
    expect(fixture.kernel.requestExecute).toHaveBeenCalledOnce();
  });

  it("restarts once and executes the captured run-all snapshot in order", async () => {
    const fixture = runtimeFixture({
      executions: [
        { messages: [], executionCount: 1 },
        { messages: [], executionCount: 2 }
      ]
    });
    const document = executionDocument();
    await fixture.runtime.ensureProject(NOTEBOOK);

    const receipt = await fixture.runtime.runAllClean(
      NOTEBOOK,
      document.document,
      { sourceRevision: "source-revision" }
    );

    expect(fixture.kernel.restart).toHaveBeenCalledOnce();
    expect(fixture.kernel.requestExecute.mock.calls.map((call) => call[0].code)).toEqual([
      "print('hello')",
      "2 + 2"
    ]);
    expect(receipt.cells).toHaveLength(2);
    expect(receipt).toMatchObject({
      notebookPath: NOTEBOOK,
      sourceRevision: "source-revision",
      executedCodeCells: [
        { id: "cell-1", source: "print('hello')" },
        { id: "cell-2", source: "2 + 2" }
      ],
      kernelId: "kernel-1",
      kernelSpecName: "canvas-research-abc123",
      environmentLockHash: "lock-hash"
    });
  });

  it("does not invalidate a clean run with its own execute messages", async () => {
    const fixture = runtimeFixture({
      executions: [
        {
          messages: [
            iopub("execute_input", {
              code: "print('owned')",
              execution_count: 1
            })
          ],
          executionCount: 1
        }
      ]
    });
    const document = executionDocument([
      { id: "owned", source: "print('owned')" }
    ]);
    await fixture.runtime.ensureProject(NOTEBOOK);

    const receipt = await fixture.runtime.runAllClean(
      NOTEBOOK,
      document.document,
      { sourceRevision: "source-revision" }
    );

    expect(receipt.cells).toHaveLength(1);
    expect(receipt.cells[0]).toMatchObject({
      cellId: "owned",
      status: "ok"
    });
  });

  it("invalidates a clean run when another client executes on the shared kernel", async () => {
    const executionGate = deferred<undefined>();
    const fixture = runtimeFixture({
      executions: [
        {
          messages: [],
          executionCount: 1,
          waitFor: executionGate.promise
        }
      ]
    });
    const document = executionDocument();
    await fixture.runtime.ensureProject(NOTEBOOK);

    const running = fixture.runtime.runAllClean(
      NOTEBOOK,
      document.document,
      { sourceRevision: "source-revision" }
    );
    await vi.waitFor(() => {
      expect(fixture.kernel.requestExecute).toHaveBeenCalledOnce();
    });
    fixture.kernel.emitAnyMessage({
      direction: "recv",
      msg: {
        ...iopub("execute_input", {
          code: "external_change()",
          execution_count: 99
        }),
        parent_header: {
          msg_id: "foreign-execute-1",
          msg_type: "execute_request",
          session: "external-client"
        }
      } as KernelMessage.IIOPubMessage
    });
    executionGate.resolve(undefined);

    await expect(running).rejects.toMatchObject({
      code: "foreign_kernel_activity",
      reason: "foreign_execution",
      foreignMessageId: "foreign-execute-1"
    });
    expect(fixture.kernel.requestExecute).toHaveBeenCalledOnce();
  });

  it("interrupts the live shared kernel without waiting behind its queue", async () => {
    const fixture = runtimeFixture({ executions: [] });
    await fixture.runtime.ensureProject(NOTEBOOK);

    await fixture.runtime.interrupt(NOTEBOOK);

    expect(fixture.kernel.interrupt).toHaveBeenCalledOnce();
  });

  it("serializes restart behind active execution", async () => {
    const fixture = runtimeFixture({
      executions: [
        {
          awaitIOPubHandlers: false,
          messages: [
            iopub("stream", { name: "stdout", text: "running\n" })
          ]
        }
      ]
    });
    let releaseOutput: () => void = () => undefined;
    const outputBarrier = new Promise<void>((resolve) => {
      releaseOutput = resolve;
    });
    let markOutputStarted: () => void = () => undefined;
    const outputStarted = new Promise<void>((resolve) => {
      markOutputStarted = resolve;
    });
    const document: NotebookExecutionDocument = {
      snapshotCodeCells: () => ({
        sourceRevision: "source-revision",
        cells: [{ id: "cell-1", source: "long_running()" }]
      }),
      beginCellExecution: () => ({
        apply: async (event) => {
          if (event.type === "append_output") {
            markOutputStarted();
            await outputBarrier;
          }
        }
      })
    };
    await fixture.runtime.ensureProject(NOTEBOOK);

    const execution = fixture.runtime.executeCell(NOTEBOOK, document, {
      cellId: "cell-1",
      sourceRevision: "source-revision"
    });
    await outputStarted;
    const restart = fixture.runtime.restart(NOTEBOOK);
    await Promise.resolve();
    expect(fixture.kernel.restart).not.toHaveBeenCalled();

    releaseOutput();
    await Promise.all([execution, restart]);

    expect(fixture.kernel.restart).toHaveBeenCalledOnce();
  });

  it("rejects stale approval before sending any code to the kernel", async () => {
    const fixture = runtimeFixture({ executions: [] });
    const document = executionDocument();
    await fixture.runtime.ensureProject(NOTEBOOK);

    await expect(
      fixture.runtime.executeCell(NOTEBOOK, document.document, {
        cellId: "cell-1",
        sourceRevision: "older-revision"
      })
    ).rejects.toMatchObject({ code: "stale_revision" });

    expect(fixture.kernel.requestExecute).not.toHaveBeenCalled();
    expect(document.begin).not.toHaveBeenCalled();
  });

  it("does not connect an environment or kernel from an execution request", async () => {
    const fixture = runtimeFixture({ executions: [] });
    const document = executionDocument();

    await expect(
      fixture.runtime.executeCell(NOTEBOOK, document.document, {
        cellId: "cell-1",
        sourceRevision: "source-revision"
      })
    ).rejects.toMatchObject({ code: "session_not_found" });

    expect(fixture.connect).not.toHaveBeenCalled();
    expect(fixture.kernel.requestExecute).not.toHaveBeenCalled();
  });
});
