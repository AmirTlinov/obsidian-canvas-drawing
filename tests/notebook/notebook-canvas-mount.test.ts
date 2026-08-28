import { describe, expect, it, vi } from "vitest";

import {
  NotebookCanvasMountRegistry
} from "../../src/notebook/notebook-canvas-mount";

import type {
  CanvasHost,
  NativeCanvasContentNode,
  NativeCanvasContentNodeListener,
  NativeCanvasContentNodeMount,
  NativeCanvasFileNode
} from "../../src/host/index";
import type {
  NotebookSurfaceMount,
  NotebookSurfaceMounter
} from "../../src/notebook/notebook-canvas-mount";
import type { NotebookSurface } from "../../src/notebook/notebook-surface";

const NOTEBOOK_A: NativeCanvasFileNode = {
  id: "node-a",
  type: "file",
  file: "Research/A.ipynb",
  bounds: { x: 0, y: 0, width: 400, height: 300 }
};

describe("NotebookCanvasMountRegistry", () => {
  it("mounts only notebook cards and replaces a lease when its file changes", async () => {
    const host = new FakeCanvasHost([
      NOTEBOOK_A,
      {
        id: "note",
        type: "file",
        file: "Research/Note.md",
        bounds: { x: 0, y: 0, width: 200, height: 100 }
      }
    ]);
    const surfaceReleases: ReturnType<typeof vi.fn>[] = [];
    const mount = vi.fn<NotebookSurfaceMounter["mount"]>(
      () => {
        const release = vi.fn();
        surfaceReleases.push(release);
        return Promise.resolve({
          surface: {} as NotebookSurface,
          release
        });
      }
    );
    const registry = new NotebookCanvasMountRegistry({ mount });

    registry.openHost(host.asCanvasHost());
    await vi.waitFor(() => {
      expect(mount).toHaveBeenCalledOnce();
    });
    expect(mount.mock.calls[0]?.[1]).toBe("Research/A.ipynb");

    host.publish([
      {
        ...NOTEBOOK_A,
        file: "Research/B.ipynb"
      }
    ]);
    await vi.waitFor(() => {
      expect(mount).toHaveBeenCalledTimes(2);
    });

    expect(surfaceReleases[0]).toHaveBeenCalledOnce();
    expect(host.releases[0]).toHaveBeenCalledOnce();
    expect(mount.mock.calls[1]?.[1]).toBe("Research/B.ipynb");

    registry.closeHost(host.asCanvasHost());
    expect(surfaceReleases[1]).toHaveBeenCalledOnce();
    expect(host.releases[1]).toHaveBeenCalledOnce();
    expect(host.unsubscribe).toHaveBeenCalledOnce();
  });

  it("releases a surface that resolves after its Canvas card closed", async () => {
    const host = new FakeCanvasHost([NOTEBOOK_A]);
    const pending = deferred<NotebookSurfaceMount>();
    const mount = vi.fn<NotebookSurfaceMounter["mount"]>(
      () => pending.promise
    );
    const mounter: NotebookSurfaceMounter = { mount };
    const registry = new NotebookCanvasMountRegistry(mounter);

    registry.openHost(host.asCanvasHost());
    host.publish([]);
    const release = vi.fn();
    pending.resolve({
      surface: {} as NotebookSurface,
      release
    });

    await vi.waitFor(() => {
      expect(release).toHaveBeenCalledOnce();
    });
    expect(host.releases[0]).toHaveBeenCalledOnce();
    registry.dispose();
  });
});

class FakeCanvasHost {
  readonly releases: ReturnType<typeof vi.fn>[] = [];
  readonly unsubscribe = vi.fn();
  private listener: NativeCanvasContentNodeListener | null = null;

  constructor(private nodes: readonly NativeCanvasFileNode[]) {}

  asCanvasHost(): CanvasHost {
    return this as unknown as CanvasHost;
  }

  listNativeContentNodes(): readonly NativeCanvasContentNode[] {
    return this.nodes;
  }

  observeNativeContentNodes(
    listener: NativeCanvasContentNodeListener
  ): () => void {
    this.listener = listener;
    return this.unsubscribe;
  }

  acquireNativeContentNodeMount(
    id: string
  ): NativeCanvasContentNodeMount | null {
    const node = this.nodes.find((candidate) => candidate.id === id);
    if (node === undefined) {
      return null;
    }
    const release = vi.fn();
    this.releases.push(release);
    return {
      node,
      parent: {} as HTMLElement,
      setInteractive: vi.fn(),
      setPresentation: vi.fn(),
      release
    };
  }

  publish(nodes: readonly NativeCanvasFileNode[]): void {
    this.nodes = nodes;
    this.listener?.(nodes);
  }
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
