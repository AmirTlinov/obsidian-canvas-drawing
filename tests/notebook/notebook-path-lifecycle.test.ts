import { describe, expect, it, vi } from "vitest";

import {
  NotebookPathLifecycle
} from "../../src/notebook/notebook-path-lifecycle";

describe("NotebookPathLifecycle", () => {
  it("detaches surfaces before saving the document and stopping its runtime", async () => {
    const calls: string[] = [];
    const detachSurfaces = vi.fn(() => {
      calls.push("detach");
    });
    const closeSession = vi.fn(() => {
      calls.push("close");
      return Promise.resolve();
    });
    const stopRuntime = vi.fn((path: string) => {
      void path;
      return Promise.resolve();
    });
    const lifecycle = new NotebookPathLifecycle({
      detachSurfaces,
      closeSession,
      stopRuntime: async (path) => {
        calls.push("stop");
        await stopRuntime(path);
      },
      onError: vi.fn()
    });

    await expect(
      lifecycle.retireIfNotebook("Research/Old.ipynb")
    ).resolves.toBe(true);
    expect(closeSession).toHaveBeenCalledWith(
      "Research/Old.ipynb"
    );
    expect(detachSurfaces).toHaveBeenCalledWith(
      "Research/Old.ipynb"
    );
    expect(stopRuntime).toHaveBeenCalledWith(
      "Research/Old.ipynb"
    );
    expect(calls).toEqual(["detach", "close", "stop"]);
  });

  it("reports stop failure and ignores non-notebook paths", async () => {
    const failure = new Error("kernel shutdown failed");
    const onError = vi.fn();
    const detachSurfaces = vi.fn();
    const closeSession = vi.fn(() => Promise.resolve());
    const stopRuntime = vi.fn(() => Promise.reject(failure));
    const lifecycle = new NotebookPathLifecycle({
      detachSurfaces,
      closeSession,
      stopRuntime,
      onError
    });

    await expect(
      lifecycle.retireIfNotebook("Research/Old.ipynb")
    ).resolves.toBe(true);
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining("Research/Old.ipynb"),
      failure
    );
    await expect(
      lifecycle.retireIfNotebook("Research/notes.md")
    ).resolves.toBe(false);
    expect(closeSession).toHaveBeenCalledOnce();
    expect(stopRuntime).toHaveBeenCalledOnce();
  });

  it("still stops the runtime when session retirement reports an error", async () => {
    const failure = new Error("session close failed");
    const stopRuntime = vi.fn(() => Promise.resolve());
    const onError = vi.fn();
    const lifecycle = new NotebookPathLifecycle({
      detachSurfaces: vi.fn(),
      closeSession: () => Promise.reject(failure),
      stopRuntime,
      onError
    });

    await lifecycle.retireIfNotebook("Research/Old.ipynb");

    expect(stopRuntime).toHaveBeenCalledWith(
      "Research/Old.ipynb"
    );
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining("session"),
      failure
    );
  });

  it("continues through close and stop after a surface detach failure", async () => {
    const failure = new Error("surface detach failed");
    const closeSession = vi.fn(() => Promise.resolve());
    const stopRuntime = vi.fn(() => Promise.resolve());
    const onError = vi.fn();
    const lifecycle = new NotebookPathLifecycle({
      detachSurfaces: () => {
        throw failure;
      },
      closeSession,
      stopRuntime,
      onError
    });

    await lifecycle.retireIfNotebook("Research/Old.ipynb");

    expect(closeSession).toHaveBeenCalledOnce();
    expect(stopRuntime).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining("surfaces"),
      failure
    );
  });

  it("lets plugin teardown await one in-flight retirement per path", async () => {
    let finishStop: () => void = () => undefined;
    const stop = new Promise<void>((resolve) => {
      finishStop = resolve;
    });
    const stopRuntime = vi.fn(() => stop);
    const lifecycle = new NotebookPathLifecycle({
      detachSurfaces: vi.fn(),
      closeSession: vi.fn(() => Promise.resolve()),
      stopRuntime,
      onError: vi.fn()
    });

    const first = lifecycle.retireIfNotebook("Research/Old.ipynb");
    const second = lifecycle.retireIfNotebook("Research/Old.ipynb");
    let settled = false;
    const teardown = lifecycle.settle().then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(first).toBe(second);
    expect(stopRuntime).toHaveBeenCalledOnce();
    expect(settled).toBe(false);

    finishStop();
    await expect(first).resolves.toBe(true);
    await teardown;
    expect(settled).toBe(true);
  });
});
