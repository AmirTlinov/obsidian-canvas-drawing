import * as widgetBase from "@jupyter-widgets/base";
import { ManagerBase } from "@jupyter-widgets/base-manager";
import * as widgetControls from "@jupyter-widgets/controls";
import * as widgetOutput from "@jupyter-widgets/output";
import { Widget } from "@lumino/widgets";

import { createObsidianLatexTypesetter } from "./obsidian-latex";
import { reconcileLuminoAttachment } from "./lumino-lifecycle";

import type {
  Kernel,
  KernelMessage
} from "@jupyterlab/services";
import type {
  IClassicComm,
  WidgetModel,
  WidgetView
} from "@jupyter-widgets/base";
import type {
  JSONObject,
  JSONValue
} from "@lumino/coreutils";

export const JUPYTER_WIDGET_MIME =
  "application/vnd.jupyter.widget-view+json" as const;

export interface WidgetViewLease {
  readonly ready: Promise<void>;
  dispose(): void;
}

export interface NotebookWidgetRenderer {
  render(modelId: string, parent: HTMLElement): WidgetViewLease;
}

interface ManagerState {
  readonly manager: KernelWidgetManagerOwner;
  readonly ready: Promise<void>;
  references: number;
  disposed: boolean;
}

interface KernelWidgetManagerOwner extends NotebookWidgetRenderer {
  start(): Promise<void>;
  dispose(): void;
}

type KernelWidgetManagerFactory = (
  kernel: Kernel.IKernelConnection
) => KernelWidgetManagerOwner;

/**
 * There must be exactly one widget comm target for a kernel connection.
 * Surfaces lease that owner instead of registering competing comm handlers.
 */
export class KernelWidgetManagerRegistry {
  private readonly managers =
    new Map<Kernel.IKernelConnection, ManagerState>();
  private disposed = false;

  constructor(
    private readonly createManager: KernelWidgetManagerFactory = (kernel) =>
      new KernelWidgetManager(kernel)
  ) {}

  async acquire(
    kernel: Kernel.IKernelConnection
  ): Promise<NotebookWidgetRenderer & { release(): void }> {
    this.assertLive();
    let state = this.managers.get(kernel);
    if (state === undefined) {
      const manager = this.createManager(kernel);
      state = {
        manager,
        ready: Promise.resolve().then(() => manager.start()),
        references: 0,
        disposed: false
      };
      this.managers.set(kernel, state);
    }
    // Reserve this lease before yielding to manager startup. Otherwise a
    // ready manager can be released and disposed by an earlier caller while
    // this acquire is still waiting to increment its reference.
    state.references += 1;

    try {
      await state.ready;
    } catch (error) {
      state.references -= 1;
      if (this.managers.get(kernel) === state) {
        this.managers.delete(kernel);
      }
      this.disposeState(state);
      throw error;
    }
    if (this.disposed || this.managers.get(kernel) !== state) {
      state.references -= 1;
      this.disposeState(state);
      throw new Error(
        "The widget manager registry was disposed while acquiring a kernel."
      );
    }

    let released = false;
    return {
      render: (modelId, parent) => state.manager.render(modelId, parent),
      release: () => {
        if (released) {
          return;
        }
        released = true;
        state.references -= 1;
        if (state.references === 0) {
          if (this.managers.get(kernel) === state) {
            this.managers.delete(kernel);
          }
          this.disposeState(state);
        }
      }
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const state of this.managers.values()) {
      this.disposeState(state);
    }
    this.managers.clear();
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("The widget manager registry has been disposed.");
    }
  }

  private disposeState(state: ManagerState): void {
    if (state.disposed) {
      return;
    }
    state.disposed = true;
    state.manager.dispose();
  }
}

/**
 * Minimal live ipywidgets manager for the built-in ipywidgets 8 modules.
 * It deliberately does not load arbitrary notebook JavaScript.
 */
class KernelWidgetManager
  extends ManagerBase
  implements NotebookWidgetRenderer
{
  // Built-in controls look for the JupyterLab manager's `_rendermime`
  // typesetter before falling back to the obsolete MathJax 2 global API.
  readonly _rendermime = {
    latexTypesetter: createObsidianLatexTypesetter()
  };
  private readonly comms: widgetBase.shims.services.CommManager;
  private readonly views = new Set<widgetBase.DOMWidgetView>();
  private readonly kernelCommTarget: (
    comm: Kernel.IComm,
    message: KernelMessage.ICommOpenMsg
  ) => void;
  private resetTail = Promise.resolve();
  private disposed = false;

  constructor(private readonly kernel: Kernel.IKernelConnection) {
    super();
    this.comms = new widgetBase.shims.services.CommManager(kernel);
    this.kernelCommTarget = (kernelComm, message) => {
      const comm = new widgetBase.shims.services.Comm(kernelComm);
      this.comms.register_comm(comm);
      void this.handle_comm_open(comm, message).catch((error: unknown) => {
        console.error("Canvas Drawing: widget comm failed to open.", error);
        comm.close();
      });
    };
    this.kernel.registerCommTarget(
      this.comm_target_name,
      this.kernelCommTarget
    );
    this.kernel.statusChanged.connect(
      this.onKernelStatusChanged
    );
  }

  async start(): Promise<void> {
    this.assertLive();
    await this._loadFromKernel();
    if (this.disposed) {
      this.queueStateReset();
    }
    await this.resetTail;
    this.assertLive();
  }

  render(
    modelId: string,
    parent: HTMLElement
  ): WidgetViewLease {
    this.assertLive();
    let view: widgetBase.DOMWidgetView | null = null;
    const lifecycle = { disposed: false };
    const isDisposed = (): boolean => lifecycle.disposed;
    const ready = (async (): Promise<void> => {
      await this.resetTail;
      this.assertLive();
      const model = await this.get_model(modelId);
      if (isDisposed()) {
        return;
      }
      this.assertLive();
      const candidate = await this.create_view(model);
      if (!(candidate instanceof widgetBase.DOMWidgetView)) {
        throw new Error(
          `Widget model "${modelId}" did not create a DOM widget view.`
        );
      }
      if (isDisposed()) {
        candidate.remove();
        return;
      }
      try {
        this.assertLive();
      } catch (error) {
        candidate.remove();
        throw error;
      }
      try {
        Widget.attach(candidate.luminoWidget, parent);
      } catch (error) {
        candidate.remove();
        throw error;
      }
      view = candidate;
      this.views.add(candidate);
    })();
    return {
      ready,
      dispose: () => {
        if (lifecycle.disposed) {
          return;
        }
        lifecycle.disposed = true;
        if (view !== null) {
          this.views.delete(view);
          releaseWidgetView(view);
          view = null;
        }
      }
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.kernel.statusChanged.disconnect(
      this.onKernelStatusChanged
    );
    for (const view of this.views) {
      releaseWidgetView(view);
    }
    this.views.clear();
    this.kernel.removeCommTarget(
      this.comm_target_name,
      this.kernelCommTarget
    );
    this.disconnect();
    this.queueStateReset();
  }

  protected loadClass(
    className: string,
    moduleName: string,
    moduleVersion: string
  ): Promise<typeof WidgetModel | typeof WidgetView> {
    void moduleVersion;
    const module =
      moduleName === "@jupyter-widgets/base"
        ? widgetBase
        : moduleName === "@jupyter-widgets/controls"
          ? widgetControls
          : moduleName === "@jupyter-widgets/output"
            ? widgetOutput
            : null;
    if (module === null) {
      throw new Error(
        `Widget module "${moduleName}" is not part of the supported built-in ipywidgets surface.`
      );
    }
    const candidate = (module as Record<string, unknown>)[className];
    if (typeof candidate !== "function") {
      throw new Error(
        `Widget class "${className}" is unavailable in "${moduleName}".`
      );
    }
    return Promise.resolve(
      candidate as typeof WidgetModel | typeof WidgetView
    );
  }

  protected async _create_comm(
    targetName: string,
    modelId = widgetBase.uuid(),
    data?: JSONObject,
    metadata?: JSONObject,
    buffers?: ArrayBuffer[] | ArrayBufferView[]
  ): Promise<IClassicComm> {
    this.assertLive();
    if (data === undefined && metadata === undefined) {
      const comm = new widgetBase.shims.services.Comm(
        this.kernel.createComm(targetName, modelId)
      );
      this.comms.register_comm(comm);
      return comm;
    }
    return this.comms.new_comm(
      targetName,
      data as JSONValue,
      undefined,
      metadata,
      modelId,
      buffers
    );
  }

  protected async _get_comm_info(): Promise<Record<string, unknown>> {
    this.assertLive();
    const reply = await this.kernel.requestCommInfo({
      target_name: this.comm_target_name
    });
    return reply.content.status === "ok" ? reply.content.comms : {};
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("The widget manager has been disposed.");
    }
  }

  private readonly onKernelStatusChanged = (
    _kernel: Kernel.IKernelConnection,
    status: KernelMessage.Status
  ): void => {
    if (status !== "restarting" && status !== "autorestarting") {
      return;
    }
    for (const view of this.views) {
      releaseWidgetView(view);
    }
    this.views.clear();
    this.queueStateReset();
  };

  private queueStateReset(): void {
    this.resetTail = this.resetTail
      .catch(() => undefined)
      .then(() => this.clear_state())
      .catch((error: unknown) => {
        console.warn(
          "Canvas Drawing: widget state cleanup failed.",
          error
        );
      });
  }
}

function releaseWidgetView(view: widgetBase.DOMWidgetView): void {
  reconcileLuminoAttachment(view.luminoWidget);
  view.remove();
}
