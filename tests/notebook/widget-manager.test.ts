import { describe, expect, it, vi } from "vitest";

const widgetMocks = vi.hoisted(() => ({
  attach: vi.fn(),
  clearState: vi.fn(() => Promise.resolve()),
  createView: vi.fn<(model: unknown) => Promise<unknown>>(),
  disconnect: vi.fn(),
  getModel: vi.fn<(modelId: string) => Promise<unknown>>(
    () => Promise.resolve({})
  ),
  loadFromKernel: vi.fn(() => Promise.resolve()),
  makeView: vi.fn(),
  registerCommTarget: vi.fn(),
  removeCommTarget: vi.fn()
}));

vi.mock("@jupyter-widgets/base", () => {
  class DOMWidgetView {
    readonly luminoWidget = {};
    readonly remove = vi.fn();
  }
  widgetMocks.makeView.mockImplementation(() => new DOMWidgetView());
  class Comm {
    readonly comm_id = "comm-id";
    kernel: unknown;

    constructor(readonly value: unknown) {}
    close(): void {}
  }
  class CommManager {
    register_comm = vi.fn();
  }
  return {
    DOMWidgetView,
    shims: {
      services: {
        Comm,
        CommManager
      }
    },
    uuid: () => "model-id"
  };
});
vi.mock("@jupyter-widgets/base-manager", () => {
  class ManagerBase {
    readonly comm_target_name = "jupyter.widget";

    _loadFromKernel(): Promise<void> {
      return widgetMocks.loadFromKernel();
    }

    clear_state(): Promise<void> {
      return widgetMocks.clearState();
    }

    get_model(modelId: string): Promise<unknown> {
      return widgetMocks.getModel(modelId);
    }

    create_view(model: unknown): Promise<unknown> {
      return widgetMocks.createView(model);
    }

    disconnect(): void {
      widgetMocks.disconnect();
    }
  }
  return { ManagerBase };
});
vi.mock("@jupyter-widgets/controls", () => ({}));
vi.mock("@jupyter-widgets/output", () => ({}));
vi.mock("obsidian", () => ({
  finishRenderMath: vi.fn(() => Promise.resolve()),
  loadMathJax: vi.fn(() => Promise.resolve()),
  renderMath: vi.fn()
}));
vi.mock("@lumino/widgets", () => {
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class
  class Widget {
    constructor() {
      throw new Error("Widget is not used by registry tests.");
    }

    static attach(): void {}
  }
  Widget.attach = widgetMocks.attach;
  return { Widget };
});

import {
  KernelWidgetManagerRegistry
} from "../../src/notebook/widget-manager";

import type {
  Kernel,
  KernelMessage
} from "@jupyterlab/services";

function deferred(): {
  readonly promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
} {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function fakeKernel(): Kernel.IKernelConnection {
  return {} as Kernel.IKernelConnection;
}

describe("KernelWidgetManagerRegistry", () => {
  it("shares one ready manager across concurrent leases", async () => {
    const started = deferred();
    const manager = {
      start: vi.fn(() => started.promise),
      render: vi.fn(),
      dispose: vi.fn()
    };
    const createManager = vi.fn(() => manager);
    const registry = new KernelWidgetManagerRegistry(createManager);
    const kernel = fakeKernel();

    const first = registry.acquire(kernel);
    const second = registry.acquire(kernel);
    let secondResolved = false;
    void second.then(() => {
      secondResolved = true;
    });
    await Promise.resolve();

    expect(createManager).toHaveBeenCalledOnce();
    expect(manager.start).toHaveBeenCalledOnce();
    expect(secondResolved).toBe(false);

    started.resolve();
    const [firstLease, secondLease] = await Promise.all([first, second]);
    firstLease.release();
    expect(manager.dispose).not.toHaveBeenCalled();
    secondLease.release();
    expect(manager.dispose).toHaveBeenCalledOnce();
  });

  it("fails every concurrent lease when startup fails", async () => {
    const started = deferred();
    const manager = {
      start: vi.fn(() => started.promise),
      render: vi.fn(),
      dispose: vi.fn()
    };
    const registry = new KernelWidgetManagerRegistry(() => manager);
    const kernel = fakeKernel();

    const first = registry.acquire(kernel);
    const second = registry.acquire(kernel);
    const failure = new Error("comm discovery failed");
    started.reject(failure);

    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);
    expect(manager.dispose).toHaveBeenCalledOnce();
  });

  it("reserves a new lease before yielding on an already-ready manager", async () => {
    const manager = {
      start: vi.fn(() => Promise.resolve()),
      render: vi.fn(),
      dispose: vi.fn()
    };
    const registry = new KernelWidgetManagerRegistry(() => manager);
    const kernel = fakeKernel();
    const first = await registry.acquire(kernel);

    const secondPending = registry.acquire(kernel);
    first.release();
    const second = await secondPending;

    expect(manager.dispose).not.toHaveBeenCalled();
    second.release();
    expect(manager.dispose).toHaveBeenCalledOnce();
  });

  it("does not hand out a lease after disposal during startup", async () => {
    const started = deferred();
    const manager = {
      start: vi.fn(() => started.promise),
      render: vi.fn(),
      dispose: vi.fn()
    };
    const registry = new KernelWidgetManagerRegistry(() => manager);
    const acquiring = registry.acquire(fakeKernel());

    registry.dispose();
    started.resolve();

    await expect(acquiring).rejects.toThrow(
      "disposed while acquiring"
    );
    expect(manager.dispose).toHaveBeenCalledOnce();
  });

  it("returns a pending view before the shared manager is released", async () => {
    widgetMocks.attach.mockClear();
    widgetMocks.createView.mockReset();
    widgetMocks.getModel.mockReset();
    widgetMocks.getModel.mockResolvedValue({});
    const created = deferredValue<{
      readonly luminoWidget: object;
      readonly remove: ReturnType<typeof vi.fn>;
    }>();
    widgetMocks.createView.mockReturnValue(created.promise);
    const kernel = {
      registerCommTarget: widgetMocks.registerCommTarget,
      removeCommTarget: widgetMocks.removeCommTarget,
      statusChanged: {
        connect: vi.fn(),
        disconnect: vi.fn()
      }
    } as unknown as Kernel.IKernelConnection;
    const registry = new KernelWidgetManagerRegistry();
    const managerLease = await registry.acquire(kernel);
    const viewLease = managerLease.render(
      "pending-view",
      {} as HTMLElement
    );
    await vi.waitFor(() => {
      expect(widgetMocks.createView).toHaveBeenCalledOnce();
    });

    viewLease.dispose();
    managerLease.release();
    const view = widgetMocks.makeView() as {
      readonly luminoWidget: object;
      readonly remove: ReturnType<typeof vi.fn>;
    };
    created.resolve(view);
    await expect(viewLease.ready).resolves.toBeUndefined();

    expect(widgetMocks.attach).not.toHaveBeenCalled();
    expect(view.remove).toHaveBeenCalledOnce();
  });

  it("clears stale widget state when the shared kernel restarts", async () => {
    widgetMocks.clearState.mockClear();
    widgetMocks.disconnect.mockClear();
    widgetMocks.registerCommTarget.mockClear();
    widgetMocks.removeCommTarget.mockClear();
    const statusHandler: {
      current:
        | ((
          kernel: Kernel.IKernelConnection,
          status: KernelMessage.Status
        ) => void)
        | null;
    } = { current: null };
    const disconnectStatus = vi.fn();
    const kernel = {
      registerCommTarget: widgetMocks.registerCommTarget,
      removeCommTarget: widgetMocks.removeCommTarget,
      statusChanged: {
        connect: vi.fn((
          handler: (
            kernel: Kernel.IKernelConnection,
            status: KernelMessage.Status
          ) => void
        ) => {
          statusHandler.current = handler;
        }),
        disconnect: disconnectStatus
      }
    } as unknown as Kernel.IKernelConnection;
    const registry = new KernelWidgetManagerRegistry();
    const lease = await registry.acquire(kernel);

    expect(widgetMocks.registerCommTarget).toHaveBeenCalledOnce();
    const handler = statusHandler.current;
    expect(handler).not.toBeNull();
    if (handler === null) {
      throw new Error("The widget manager did not observe kernel status.");
    }
    handler(kernel, "restarting");
    await Promise.resolve();
    await Promise.resolve();

    expect(widgetMocks.clearState).toHaveBeenCalledOnce();
    lease.release();
    expect(disconnectStatus).toHaveBeenCalledOnce();
    expect(widgetMocks.removeCommTarget).toHaveBeenCalledOnce();
  });
});

function deferredValue<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolvePromise: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === null) {
        throw new Error("Deferred promise was not initialized.");
      }
      resolvePromise(value);
    }
  };
}
