import { describe, expect, it, vi } from "vitest";

import {
  CanvasWebCanvasMountRegistry,
  type CanvasWebSurfaceMounter
} from "../../src/web-embed/web-embed-canvas-mount";

import type { JsonObject } from "../../src/core/drawing-element";
import type {
  CanvasHost,
  CanvasHostChangeEvent,
  CanvasHostListener,
  NativeCanvasContentNode,
  NativeCanvasContentNodeListener,
  NativeCanvasTextNode
} from "../../src/host/index";

const INLINE_NODE: NativeCanvasTextNode = {
  id: "inline",
  type: "text",
  text: "Interactive period",
  bounds: { x: 0, y: 0, width: 500, height: 320 }
};

describe("CanvasWebCanvasMountRegistry", () => {
  it("mounts node-local canvas-web and follows native selection and loaded versions", () => {
    const host = new FakeCanvasHost(
      [INLINE_NODE],
      new Map([
        [
          INLINE_NODE.id,
          nodeData("<button id=step>Step</button>")
        ]
      ])
    );
    const surfaceReleases: ReturnType<typeof vi.fn>[] = [];
    const mount = vi.fn<CanvasWebSurfaceMounter["mount"]>(
      () => {
        const release = vi.fn();
        surfaceReleases.push(release);
        return { presentation: "card", release };
      }
    );
    const registry = new CanvasWebCanvasMountRegistry({ mount });

    registry.openHost(host.asCanvasHost());
    expect(mount).toHaveBeenCalledOnce();
    expect(mount.mock.calls[0]?.[1]).toBe(INLINE_NODE);
    expect(mount.mock.calls[0]?.[2]).toMatchObject({
      schema: 1,
      presentation: "card",
      source: { kind: "inline" }
    });
    expect(host.presentations[0]).toHaveBeenLastCalledWith("card");

    host.select([INLINE_NODE.id]);
    expect(host.interactions[0]).toHaveBeenLastCalledWith(true);
    host.select([]);
    expect(host.interactions[0]).toHaveBeenLastCalledWith(false);

    host.setNodeData(
      INLINE_NODE.id,
      nodeData("<input type=range>")
    );
    host.emit("loaded");
    expect(mount).toHaveBeenCalledTimes(2);
    expect(surfaceReleases[0]).toHaveBeenCalledOnce();
    expect(host.mountReleases[0]).toHaveBeenCalledOnce();

    host.publish([]);
    expect(surfaceReleases[1]).toHaveBeenCalledOnce();
    expect(host.mountReleases[1]).toHaveBeenCalledOnce();
    registry.dispose();
  });

  it("gives an unselected widget to native movement and its selected interior to controls", () => {
    const host = new FakeCanvasHost(
      [INLINE_NODE],
      new Map([
        [INLINE_NODE.id, nodeData("<input type=range>", "widget")]
      ])
    );
    const registry = new CanvasWebCanvasMountRegistry({
      mount: () => ({ presentation: "widget", release: vi.fn() })
    });

    registry.openHost(host.asCanvasHost());
    expect(host.presentations[0]).toHaveBeenLastCalledWith("widget");
    expect(host.interactions[0]).not.toHaveBeenCalled();
    host.select([INLINE_NODE.id]);
    expect(host.interactions[0]).toHaveBeenLastCalledWith(true);
    host.select([]);
    expect(host.interactions[0]).toHaveBeenCalledTimes(2);
    expect(host.interactions[0]).toHaveBeenLastCalledWith(false);

    registry.dispose();
  });

  it("leaves an ordinary native card untouched when it has no canvas-web block", () => {
    const host = new FakeCanvasHost(
      [INLINE_NODE],
      new Map([
        [
          INLINE_NODE.id,
          {
            id: INLINE_NODE.id,
            type: "text",
            text: INLINE_NODE.text,
            x: 0,
            y: 0,
            width: 500,
            height: 320
          }
        ]
      ])
    );
    const mount = vi.fn<CanvasWebSurfaceMounter["mount"]>(() => ({
      presentation: "card",
      release: vi.fn()
    }));
    const registry = new CanvasWebCanvasMountRegistry({ mount });
    registry.openHost(host.asCanvasHost());
    expect(mount).not.toHaveBeenCalled();
    expect(host.mountReleases).toHaveLength(0);
    registry.dispose();
  });

  it("releases the native content lease when a surface mount fails", () => {
    const host = new FakeCanvasHost(
      [INLINE_NODE],
      new Map([
        [INLINE_NODE.id, nodeData("<button>Step</button>")]
      ])
    );
    const failure = new Error("surface failed");
    const mount = vi.fn<CanvasWebSurfaceMounter["mount"]>(() => {
      throw failure;
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const registry = new CanvasWebCanvasMountRegistry({ mount });

    expect(() => registry.openHost(host.asCanvasHost())).not.toThrow();
    expect(host.mountReleases[0]).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(
      "Canvas web surface failed to mount:",
      failure
    );

    registry.dispose();
    error.mockRestore();
  });
});

class FakeCanvasHost {
  readonly interactions: ReturnType<typeof vi.fn>[] = [];
  readonly presentations: ReturnType<typeof vi.fn>[] = [];
  readonly mountReleases: ReturnType<typeof vi.fn>[] = [];
  private nodeListener: NativeCanvasContentNodeListener = () => undefined;
  private hostListener: CanvasHostListener = () => undefined;
  private selected: readonly string[] = [];

  constructor(
    private nodes: readonly NativeCanvasContentNode[],
    private readonly data: Map<string, JsonObject>
  ) {}

  asCanvasHost(): CanvasHost {
    return this as unknown as CanvasHost;
  }

  listNativeContentNodes(): readonly NativeCanvasContentNode[] {
    return this.nodes;
  }

  listNativeEdgeData() {
    return [];
  }

  observeNativeContentNodes(
    listener: NativeCanvasContentNodeListener
  ): () => void {
    this.nodeListener = listener;
    listener(this.nodes);
    return vi.fn();
  }

  subscribe(listener: CanvasHostListener): () => void {
    this.hostListener = listener;
    return vi.fn();
  }

  readNativeNodeData(id: string): JsonObject | null {
    return this.data.get(id) ?? null;
  }

  acquireNativeContentNodeMount(id: string) {
    const node = this.nodes.find((candidate) => candidate.id === id);
    if (node === undefined) {
      return null;
    }
    const setInteractive = vi.fn();
    const setPresentation = vi.fn();
    const release = vi.fn();
    this.interactions.push(setInteractive);
    this.presentations.push(setPresentation);
    this.mountReleases.push(release);
    return {
      node,
      parent: {} as HTMLElement,
      setInteractive,
      setPresentation,
      release
    };
  }

  getNativeSelection() {
    return { nodeIds: this.selected, edgeIds: [] };
  }

  select(ids: readonly string[]): void {
    this.selected = ids;
    this.emit("selection");
  }

  setNodeData(id: string, data: JsonObject): void {
    this.data.set(id, data);
  }

  publish(nodes: readonly NativeCanvasContentNode[]): void {
    this.nodes = nodes;
    this.nodeListener(nodes);
  }

  emit(source: CanvasHostChangeEvent["source"]): void {
    this.hostListener({ source, host: this.asCanvasHost() });
  }
}

function nodeData(
  html: string,
  presentation: "card" | "widget" = "card"
): JsonObject {
  return {
    id: INLINE_NODE.id,
    type: "text",
    text: INLINE_NODE.text,
    x: 0,
    y: 0,
    width: 500,
    height: 320,
    "canvas-web": {
      schema: 1,
      presentation,
      source: { kind: "inline", html }
    }
  };
}
