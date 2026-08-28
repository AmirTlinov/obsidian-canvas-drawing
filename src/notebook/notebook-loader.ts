import pluginManifest from "../../manifest.json";
import type { CanvasHost } from "../host/index";
import type {
  NotebookFeature,
  NotebookFeatureOptions
} from "./notebook-feature";

const NOTEBOOK_VENDOR_KEY = Symbol.for(
  "obsidian-canvas-drawing.notebook-vendor"
);

type NotebookFeatureConstructor = new (
  options: NotebookFeatureOptions
) => NotebookFeature;

export interface NotebookVendorApi {
  readonly NOTEBOOK_VENDOR_IDENTITY: object;
  readonly NOTEBOOK_VENDOR_BUILD_ID?: string;
  readonly NotebookFeature: NotebookFeatureConstructor;
  readonly waitForPreviousNotebookTeardown: () => Promise<void>;
  readonly publishNotebookTeardown: (
    teardown: Promise<void>,
    reportError: (error: unknown) => void
  ) => void;
}

interface SharedNotebookVendor {
  readonly buildId: string;
  readonly api: NotebookVendorApi;
}

export interface NotebookFeatureLoaderOptions extends NotebookFeatureOptions {
  readonly loadVendor?: () => NotebookVendorApi | Promise<NotebookVendorApi>;
}

export class NotebookRestartRequiredError extends Error {
  constructor() {
    super(
      "Canvas Drawing notebook code changed. Restart Obsidian before opening another notebook."
    );
    this.name = "NotebookRestartRequiredError";
  }
}

/**
 * Portable notebook gate. Heavy notebook modules initialize on first use on
 * every platform, while the Community release remains one main.js file.
 */
export class NotebookFeatureLoader {
  private readonly activeHosts = new Set<CanvasHost>();
  private readonly hostDetectors = new Map<CanvasHost, () => void>();
  private readonly loadVendor: () => Promise<NotebookVendorApi>;
  private feature: NotebookFeature | null = null;
  private loading: Promise<NotebookFeature> | null = null;
  private vendor: NotebookVendorApi | null = null;
  private disposed = false;

  constructor(private readonly options: NotebookFeatureLoaderOptions) {
    this.loadVendor = options.loadVendor === undefined
      ? loadBundledNotebookVendor
      : async () => options.loadVendor?.() ?? loadBundledNotebookVendor();
  }

  peek(): NotebookFeature | null {
    return this.feature;
  }

  reportError(message: string, error: unknown): void {
    this.options.onError(message, error);
  }

  load(): Promise<NotebookFeature> {
    if (this.feature !== null) {
      return Promise.resolve(this.feature);
    }
    if (this.disposed) {
      return Promise.reject(new Error("Notebook loader is disposed."));
    }
    if (this.loading === null) {
      ensureNotebookScheduler();
      this.loading = this.createFeature().catch((error: unknown) => {
        this.loading = null;
        throw error;
      });
    }
    return this.loading;
  }

  openHost(host: CanvasHost): void {
    if (this.disposed || this.activeHosts.has(host)) {
      return;
    }
    this.activeHosts.add(host);
    if (this.feature !== null) {
      this.feature.openHost(host);
      return;
    }
    const detect = (): void => {
      if (hostContainsNotebook(host)) {
        void this.load().catch((error: unknown) => {
          this.options.onError(
            "Notebook support could not start for this Canvas.",
            error
          );
        });
      }
    };
    const unsubscribe = host.subscribe((event) => {
      if (event.source === "closed") {
        this.closeHost(host);
        return;
      }
      if (
        event.source === "loaded" ||
        event.source === "committed" ||
        event.source === "undo" ||
        event.source === "redo" ||
        event.source === "native"
      ) {
        detect();
      }
    });
    this.hostDetectors.set(host, unsubscribe);
    detect();
  }

  closeHost(host: CanvasHost): void {
    if (!this.activeHosts.delete(host)) {
      return;
    }
    this.releaseHostDetector(host);
    this.feature?.closeHost(host);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const host of [...this.hostDetectors.keys()]) {
      this.releaseHostDetector(host);
    }
    this.activeHosts.clear();
    const feature = this.feature;
    this.feature = null;
    if (feature === null || this.vendor === null) {
      return;
    }
    this.vendor.publishNotebookTeardown(
      feature.dispose(),
      (error: unknown) => {
        this.options.onError(
          "Notebook shutdown did not complete cleanly.",
          error
        );
      }
    );
  }

  private async createFeature(): Promise<NotebookFeature> {
    const vendor = await this.loadVendor();
    this.vendor = vendor;
    await vendor.waitForPreviousNotebookTeardown();
    if (this.disposed) {
      throw new Error("Notebook loader was disposed during startup.");
    }
    const feature = new vendor.NotebookFeature({
      app: this.options.app,
      runtimeHost: this.options.runtimeHost,
      keepKernelsAlive: this.options.keepKernelsAlive,
      onError: this.options.onError
    });
    this.feature = feature;
    this.loading = null;
    for (const host of this.activeHosts) {
      this.releaseHostDetector(host);
      feature.openHost(host);
    }
    return feature;
  }

  private releaseHostDetector(host: CanvasHost): void {
    this.hostDetectors.get(host)?.();
    this.hostDetectors.delete(host);
  }
}

function ensureNotebookScheduler(): void {
  const scheduler = globalThis as unknown as {
    setImmediate?: (
      callback: (...args: unknown[]) => void,
      ...args: unknown[]
    ) => ReturnType<typeof setTimeout>;
    clearImmediate?: (handle: ReturnType<typeof setTimeout>) => void;
  };
  scheduler.setImmediate ??= (
    callback: (...args: unknown[]) => void,
    ...args: unknown[]
  ) => globalThis.setTimeout(() => callback(...args), 0);
  scheduler.clearImmediate ??= (
    handle: ReturnType<typeof setTimeout>
  ) => globalThis.clearTimeout(handle);
}

async function loadBundledNotebookVendor(): Promise<NotebookVendorApi> {
  const shared = sharedNotebookVendor();
  if (shared !== undefined) {
    if (shared.buildId !== pluginManifest.version) {
      throw new NotebookRestartRequiredError();
    }
    return shared.api;
  }
  const module = await import("./notebook-vendor-entry");
  const buildId = module.NOTEBOOK_VENDOR_BUILD_ID;
  return retainNotebookVendor(buildId, () => module);
}

function sharedNotebookVendor(): SharedNotebookVendor | undefined {
  return (
    globalThis as typeof globalThis & {
      [key: symbol]: SharedNotebookVendor | undefined;
    }
  )[NOTEBOOK_VENDOR_KEY];
}

function hostContainsNotebook(host: CanvasHost): boolean {
  return host.readWorkspace().nativeNodes.some(
    (node) =>
      node.type === "file" &&
      typeof node.file === "string" &&
      node.file.toLowerCase().endsWith(".ipynb")
  );
}

export function retainNotebookVendor(
  buildId: string,
  load: () => NotebookVendorApi
): NotebookVendorApi {
  const registry = globalThis as typeof globalThis & {
    [key: symbol]: SharedNotebookVendor | undefined;
  };
  const shared = sharedNotebookVendor();
  if (shared !== undefined) {
    if (shared.buildId !== buildId) {
      throw new NotebookRestartRequiredError();
    }
    return shared.api;
  }
  const api = load();
  assertVendorApi(api);
  registry[NOTEBOOK_VENDOR_KEY] = { buildId, api };
  return api;
}

function assertVendorApi(
  api: Partial<NotebookVendorApi>
): asserts api is NotebookVendorApi {
  if (
    typeof api.NotebookFeature !== "function" ||
    typeof api.waitForPreviousNotebookTeardown !== "function" ||
    typeof api.publishNotebookTeardown !== "function" ||
    typeof api.NOTEBOOK_VENDOR_IDENTITY !== "object"
  ) {
    throw new Error("The bundled notebook module does not expose its contract.");
  }
}
