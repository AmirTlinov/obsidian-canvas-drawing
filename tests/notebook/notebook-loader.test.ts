import { describe, expect, it, vi } from "vitest";

import {
  NotebookFeatureLoader,
  NotebookRestartRequiredError,
  retainNotebookVendor
} from "../../src/notebook/notebook-loader";

import type { App } from "obsidian";
import type { DrawingWorkspace } from "../../src/core";
import type {
  CanvasHost,
  CanvasHostChangeEvent
} from "../../src/host";
import type {
  NotebookFeature,
  NotebookFeatureOptions
} from "../../src/notebook/notebook-feature";
import type { NotebookVendorApi } from "../../src/notebook/notebook-loader";
import type { NotebookRuntimeHost } from "../../src/notebook/runtime-host";

const runtimeHost = {} as NotebookRuntimeHost;

class FakeNotebookFeature {
  readonly openHost = vi.fn();
  readonly closeHost = vi.fn();
  readonly dispose = vi.fn(() => Promise.resolve());
  readonly getActiveNotebookPath = vi.fn(() => null);
  readonly getActiveSurface = vi.fn(() => null);

  constructor(readonly options: NotebookFeatureOptions) {}
}

describe("NotebookFeatureLoader", () => {
  it("stays cold for ordinary Canvas and loads when an ipynb card appears", async () => {
    const features: FakeNotebookFeature[] = [];
    const vendor = fakeVendor(features);
    const loadVendor = vi.fn(() => vendor);
    const onError = vi.fn();
    const loader = new NotebookFeatureLoader({
      app: {} as App,
      keepKernelsAlive: () => false,
      onError,
      runtimeHost,
      loadVendor
    });
    const host = hostFixture();

    loader.openHost(host.host);
    expect(loadVendor).not.toHaveBeenCalled();
    host.emit("viewport");
    expect(loadVendor).not.toHaveBeenCalled();

    host.workspace.nativeNodes = [
      {
        id: "notebook-card",
        type: "file",
        file: "Research/Mechanism.ipynb",
        bounds: { x: 0, y: 0, width: 640, height: 480 }
      }
    ];
    host.emit("native");
    await Promise.resolve();
    await Promise.resolve();

    expect(loadVendor).toHaveBeenCalledOnce();
    expect(features).toHaveLength(1);
    expect(features[0]?.openHost).toHaveBeenCalledOnce();
    expect(features[0]?.openHost).toHaveBeenCalledWith(host.host);
    expect(host.unsubscribe).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();

    loader.closeHost(host.host);
    expect(features[0]?.closeHost).toHaveBeenCalledWith(host.host);
    loader.dispose();
    expect(vendor.publishNotebookTeardown).toHaveBeenCalledOnce();
  });

  it("creates one feature for concurrent explicit notebook commands", async () => {
    const features: FakeNotebookFeature[] = [];
    const vendor = fakeVendor(features);
    const loadVendor = vi.fn(() => vendor);
    const loader = new NotebookFeatureLoader({
      app: {} as App,
      keepKernelsAlive: () => true,
      onError: vi.fn(),
      runtimeHost,
      loadVendor
    });

    const [first, second] = await Promise.all([
      loader.load(),
      loader.load()
    ]);

    expect(first).toBe(second);
    expect(loader.peek()).toBe(first);
    expect(loadVendor).toHaveBeenCalledOnce();
    expect(vendor.waitForPreviousNotebookTeardown).toHaveBeenCalledOnce();
    expect(features).toHaveLength(1);
  });

  it("retains one vendor identity and requires a cold restart for a new hash", () => {
    const firstApi = fakeVendor([]);
    const firstLoad = vi.fn(() => firstApi);

    expect(retainNotebookVendor("loader-test-build-a", firstLoad)).toBe(firstApi);
    expect(
      retainNotebookVendor("loader-test-build-a", () => fakeVendor([]))
    ).toBe(firstApi);
    expect(firstLoad).toHaveBeenCalledOnce();
    expect(() =>
      retainNotebookVendor("loader-test-build-b", () => fakeVendor([]))
    ).toThrow(NotebookRestartRequiredError);
  });
});

function fakeVendor(features: FakeNotebookFeature[]): NotebookVendorApi {
  const Constructor = class extends FakeNotebookFeature {
    constructor(options: NotebookFeatureOptions) {
      super(options);
      features.push(this);
    }
  };
  return {
    NOTEBOOK_VENDOR_IDENTITY: {},
    NotebookFeature: Constructor as unknown as new (
      options: NotebookFeatureOptions
    ) => NotebookFeature,
    waitForPreviousNotebookTeardown: vi.fn(() => Promise.resolve()),
    publishNotebookTeardown: vi.fn()
  };
}

function hostFixture() {
  const workspace: {
    document: DrawingWorkspace["document"];
    nativeNodes: DrawingWorkspace["nativeNodes"];
    nativeEdges: DrawingWorkspace["nativeEdges"];
  } = {
    document: { schema: 1, elements: [] },
    nativeNodes: [],
    nativeEdges: []
  };
  let listener: ((event: CanvasHostChangeEvent) => void) | null = null;
  const unsubscribe = vi.fn();
  const host = {
    readWorkspace: () => workspace,
    subscribe: (next: (event: CanvasHostChangeEvent) => void) => {
      listener = next;
      return unsubscribe;
    }
  } as unknown as CanvasHost;
  return {
    host,
    workspace,
    unsubscribe,
    emit(source: CanvasHostChangeEvent["source"]) {
      listener?.({ source, host });
    }
  };
}
