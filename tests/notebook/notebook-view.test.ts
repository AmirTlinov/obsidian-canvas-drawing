import { describe, expect, it, vi } from "vitest";

import {
  CanvasNotebookFileView
} from "../../src/notebook/notebook-view";

import type { TFile, WorkspaceLeaf } from "obsidian";
import type {
  NotebookSurfaceMount
} from "../../src/notebook/notebook-canvas-mount";
import type { NotebookFeature } from "../../src/notebook/notebook-feature";
import type { NotebookFeatureLoader } from "../../src/notebook/notebook-loader";
import type { NotebookSurface } from "../../src/notebook/notebook-surface";

const dom = vi.hoisted(() => {
  class TestElement {
    readonly ownerDocument: {
      createElement: () => TestElement;
    };
    readonly children: TestElement[] = [];
    className = "";
    textContent = "";
    parent: TestElement | null = null;

    constructor() {
      this.ownerDocument = {
        createElement: () => new TestElement()
      };
    }

    replaceChildren(...children: readonly TestElement[]): void {
      for (const child of this.children) {
        child.parent = null;
      }
      this.children.splice(0, this.children.length, ...children);
      for (const child of children) {
        child.parent = this;
      }
    }

    remove(): void {
      const parent = this.parent;
      if (parent === null) {
        return;
      }
      const index = parent.children.indexOf(this);
      if (index !== -1) {
        parent.children.splice(index, 1);
      }
      this.parent = null;
    }
  }

  return {
    TestElement
  };
});

vi.mock("obsidian", () => ({
  FileView: class {
    readonly contentEl = new dom.TestElement();
    readonly containerEl = new dom.TestElement();
    file: TFile | null = null;

    constructor(readonly leaf: WorkspaceLeaf) {}
  }
}));

describe("CanvasNotebookFileView", () => {
  it("releases a surface whose mount resolves after the file was unloaded", async () => {
    const pending = deferred<NotebookSurfaceMount>();
    const mount = vi.fn(() => pending.promise);
    const view = new CanvasNotebookFileView(
      {} as WorkspaceLeaf,
      loader({ mount } as unknown as NotebookFeature)
    );
    const loading = view.onLoadFile({
      path: "Research/Study.ipynb",
      basename: "Study"
    } as TFile);

    await Promise.resolve();
    await view.onUnloadFile();
    const release = vi.fn();
    pending.resolve({
      surface: {} as NotebookSurface,
      release
    });
    await loading;

    expect(release).toHaveBeenCalledOnce();
    expect(mount).toHaveBeenCalledWith(
      expect.objectContaining({
        className: "canvas-notebook-view-mount"
      }),
      "Research/Study.ipynb"
    );
  });

  it("ignores a stale mount failure after the view closes", async () => {
    const pending = deferred<NotebookSurfaceMount>();
    const view = new CanvasNotebookFileView(
      {} as WorkspaceLeaf,
      loader({
        mount: vi.fn(() => pending.promise)
      } as unknown as NotebookFeature)
    );
    const loading = view.onLoadFile({
      path: "Research/Study.ipynb",
      basename: "Study"
    } as TFile);

    await view.onClose();
    pending.reject(new Error("late mount failure"));

    await expect(loading).resolves.toBeUndefined();
  });

  it("keeps a current mount failure visible in the notebook view", async () => {
    const reportError = vi.fn();
    const view = new CanvasNotebookFileView(
      {} as WorkspaceLeaf,
      loader(
        {
          mount: vi.fn(() =>
            Promise.reject(new Error("CodeMirror could not start"))
          )
        } as unknown as NotebookFeature,
        reportError
      )
    );

    await expect(view.onLoadFile({
      path: "Research/Study.ipynb",
      basename: "Study"
    } as TFile)).resolves.toBeUndefined();

    const mount = view.contentEl.children[0];
    expect(mount?.children[0]).toMatchObject({
      className: "canvas-notebook-error",
      textContent:
        "Notebook unavailable: CodeMirror could not start"
    });
    expect(reportError).toHaveBeenCalledWith(
      "Notebook Research/Study.ipynb could not open.",
      expect.objectContaining({ message: "CodeMirror could not start" })
    );
  });

  it("rebinds the standalone surface to the renamed notebook path", async () => {
    const releases = [vi.fn(), vi.fn()];
    const mount = vi.fn(
      (...args: [HTMLElement, string]) => {
        void args;
        return Promise.resolve({
          surface: {} as NotebookSurface,
          release: releases[mount.mock.calls.length - 1] ?? vi.fn()
        });
      }
    );
    const view = new CanvasNotebookFileView(
      {} as WorkspaceLeaf,
      loader({ mount } as unknown as NotebookFeature)
    );

    await view.onLoadFile({
      path: "Research/Before.ipynb",
      basename: "Before"
    } as TFile);
    await view.onRename({
      path: "Research/After.ipynb",
      basename: "After"
    } as TFile);

    expect(mount.mock.calls.map((call) => call[1])).toEqual([
      "Research/Before.ipynb",
      "Research/After.ipynb"
    ]);
    expect(releases[0]).toHaveBeenCalledOnce();
    expect(releases[1]).not.toHaveBeenCalled();
  });
});

function loader(
  feature: NotebookFeature,
  reportError = vi.fn()
): NotebookFeatureLoader {
  return {
    load: () => Promise.resolve(feature),
    reportError
  } as unknown as NotebookFeatureLoader;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
