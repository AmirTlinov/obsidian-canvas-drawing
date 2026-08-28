import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import {
  ADVANCED_CANVAS_TARGET_VERSION,
  ADVANCED_JSON_CANVAS_TARGET_VERSION,
  AdvancedCanvasHost
} from "../../src/host/advanced-canvas-host";
import type { CanvasHostCapabilities } from "../../src/host/canvas-host";

type HostCanvas = ConstructorParameters<typeof AdvancedCanvasHost>[0];
type HostData = ConstructorParameters<typeof AdvancedCanvasHost>[1];

describe("native Canvas interaction ownership", () => {
  it("leaves requestSave and cloneData identities untouched", () => {
    const fixture = createFixture();

    expect(fixture.canvas.requestSave).toBe(fixture.nativeSave);
    expect(fixture.canvas.cloneData).toBe(fixture.nativeCloneData);
    expect(fixture.nativeSave).not.toHaveBeenCalled();

    fixture.host.dispose();

    expect(fixture.canvas.requestSave).toBe(fixture.nativeSave);
    expect(fixture.canvas.cloneData).toBe(fixture.nativeCloneData);
  });

  it("puts one native group around the cards from a native folder drop", () => {
    const fixture = createFixture();
    fixture.dragManager.draggable = {
      type: "folder",
      file: { name: "Research", path: "Research" }
    };

    const cards = fixture.canvas.createFileNodes(
      [
        { path: "Research/Question.md" },
        { path: "Research/Evidence.md" }
      ],
      { x: 100, y: 200 }
    );

    expect(cards).toHaveLength(2);
    expect(fixture.nativeCreateFileNodes).toHaveBeenCalledOnce();
    expect(fixture.nativeCreateGroupNode).toHaveBeenCalledWith({
      pos: { x: 80, y: 180 },
      size: { width: 725, height: 260 },
      label: "Research",
      save: false,
      focus: false
    });
    expect(fixture.nativeSave).not.toHaveBeenCalled();
    expect(fixture.canvas.getData().nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "file",
          file: "Research/Question.md"
        }),
        expect.objectContaining({
          type: "file",
          file: "Research/Evidence.md"
        }),
        expect.objectContaining({
          type: "group",
          label: "Research",
          x: 80,
          y: 180,
          width: 725,
          height: 260
        })
      ])
    );

    // This is the one save already issued by Obsidian's surrounding drop.
    fixture.canvas.requestSave();
    expect(fixture.nativeSave).toHaveBeenCalledOnce();
  });

  it("leaves non-folder card creation unchanged and restores its factory", () => {
    const fixture = createFixture();
    fixture.dragManager.draggable = {
      type: "files",
      files: [{ path: "One.md" }, { path: "Two.md" }]
    };

    fixture.canvas.createFileNodes([{ path: "One.md" }], { x: 40, y: 60 });

    expect(fixture.nativeCreateFileNodes).toHaveBeenCalledOnce();
    expect(fixture.nativeCreateGroupNode).not.toHaveBeenCalled();
    expect(fixture.canvas.createFileNodes).not.toBe(
      fixture.nativeCreateFileNodes
    );

    fixture.host.dispose();

    expect(fixture.canvas.createFileNodes).toBe(
      fixture.nativeCreateFileNodes
    );
  });

  it("keeps an empty folder as one native group at the drop point", () => {
    const fixture = createFixture();
    fixture.dragManager.draggable = {
      type: "folder",
      file: { name: "Empty", path: "Empty" }
    };

    expect(
      fixture.canvas.createFileNodes([], { x: 240, y: 360 })
    ).toEqual([]);
    expect(fixture.nativeCreateGroupNode).toHaveBeenCalledWith({
      pos: { x: 240, y: 360 },
      label: "Empty",
      save: false,
      focus: false
    });
  });

  it("leaves native card selection and resize surfaces to Canvas", async () => {
    const fixture = createFixture();
    fixture.card.attach();
    await Promise.resolve();

    expect(
      fixture.canvas.canvasEl.querySelectorAll(
        ".canvas-drawing-native-resize-surface"
      )
    ).toHaveLength(0);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: [],
      edgeIds: []
    });

    fixture.card.select();

    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: [fixture.card.id],
      edgeIds: []
    });
    expect(fixture.canvas.selection).toEqual(new Set([fixture.card]));

    fixture.host.dispose();
  });
});

function createFixture() {
  const dom = new JSDOM("<!doctype html><body></body>");
  const document = dom.window.document;
  const canvasEl = document.createElement("div");
  const wrapperEl = document.createElement("div");
  const menuEl = document.createElement("div");
  menuEl.classList.add("canvas-menu");
  wrapperEl.append(canvasEl);
  wrapperEl.append(menuEl);
  document.body.append(wrapperEl);
  const nativeSave = vi.fn();
  const menuRender = vi.fn();
  const nativeCloneData = vi.fn(
    (
      value: unknown,
      shift?: { readonly x: number; readonly y: number }
    ) => {
      void shift;
      return structuredClone(value);
    }
  );
  const metadata = {
    version: ADVANCED_JSON_CANVAS_TARGET_VERSION,
    "canvas-drawing": { schema: 1, elements: [] }
  };
  const dragManager: { draggable: unknown } = { draggable: null };
  let createdNodeCount = 0;
  const nativeCreateFileNodes = vi.fn(
    (
      files: readonly { readonly path: string }[],
      position: { readonly x: number; readonly y: number }
    ): RuntimeNode[] =>
      files.map((file, index) => {
        const node = new RuntimeNode(
          canvas,
          `dropped-file-${String(++createdNodeCount)}`
        );
        Object.assign(node, {
          type: "file" as const,
          file: file.path,
          x: position.x + 365 * (index % 10),
          y: position.y + 265 * Math.trunc(index / 10),
          width: 320,
          height: 220
        });
        canvas.nodes.set(node.id, node);
        return node;
      })
  );
  const nativeCreateGroupNode = vi.fn(
    (options: {
      readonly pos: { readonly x: number; readonly y: number };
      readonly size?: { readonly width: number; readonly height: number };
      readonly label?: string;
    }): RuntimeNode => {
      const node = new RuntimeNode(
        canvas,
        `dropped-group-${String(++createdNodeCount)}`
      );
      Object.assign(node, {
        type: "group" as const,
        label: options.label ?? "Untitled group",
        x: options.pos.x,
        y: options.pos.y,
        width: options.size?.width ?? 400,
        height: options.size?.height ?? 400
      });
      canvas.nodes.set(node.id, node);
      return node;
    }
  );
  const canvas = {
    app: { dragManager },
    view: { file: { path: "Native Selection.canvas" } },
    canvasEl,
    wrapperEl,
    nodes: new Map<string, RuntimeNode>(),
    edges: new Map(),
    selection: new Set<RuntimeNode>(),
    history: { current: 0, data: [] as HostData[] },
    readonly: false,
    menu: { menuEl, render: menuRender },
    getData(): HostData {
      return {
        nodes: [...this.nodes.values()].map((node) => node.getData()),
        edges: [],
        metadata: structuredClone(metadata)
      };
    },
    importData: vi.fn(),
    pushHistory: vi.fn(),
    requestPushHistory: { run: vi.fn() },
    requestSave: nativeSave,
    cloneData: nativeCloneData,
    createFileNodes: nativeCreateFileNodes,
    createGroupNode: nativeCreateGroupNode,
    posFromClient: (point: { readonly x: number; readonly y: number }) => point,
    hitTestNode: () => null,
    getViewportBBox: () => ({ minX: 0, minY: 0, maxX: 1_000, maxY: 800 }),
    deselectAll() {
      this.selection.clear();
    },
    updateSelection(update: () => void) {
      update();
    },
    zoomToSelection: vi.fn()
  };
  const card = new RuntimeNode(canvas, "node-a");
  Object.assign(card, {
    x: 0,
    y: 0,
    width: 320,
    height: 220,
    text: "Native card"
  });
  canvas.nodes.set(card.id, card);
  canvas.history.data.push(canvas.getData());

  const host = new AdvancedCanvasHost(
    canvas as unknown as HostCanvas,
    canvas.getData(),
    readyCapabilities()
  );
  return {
    host,
    canvas,
    card,
    nativeSave,
    nativeCloneData,
    nativeCreateFileNodes,
    nativeCreateGroupNode,
    dragManager,
    menuRender,
    menuEl
  };
}

class RuntimeNode {
  readonly nodeEl: HTMLElement;
  x = 0;
  y = 0;
  width = 1;
  height = 1;
  color = "";
  type: "text" | "file" | "group" = "text";
  text = "";
  file = "";
  label = "";
  aspectRatio = 1;
  destroyed = false;

  constructor(
    private readonly canvas: {
      readonly canvasEl: HTMLElement;
      selection: Set<RuntimeNode>;
      updateSelection(update: () => void): void;
    },
    readonly id: string
  ) {
    this.nodeEl = this.canvas.canvasEl.ownerDocument.createElement("div");
    this.nodeEl.classList.add("canvas-node");
    const container = this.canvas.canvasEl.ownerDocument.createElement("div");
    container.classList.add("canvas-node-container");
    this.nodeEl.append(container);
  }

  get rect() {
    return { x: this.x, y: this.y, width: this.width, height: this.height };
  }

  get isAttached(): boolean {
    return this.nodeEl.isConnected;
  }

  getBBox() {
    return {
      minX: this.x,
      minY: this.y,
      maxX: this.x + this.width,
      maxY: this.y + this.height
    };
  }

  render(): void {
    this.nodeEl.style.left = `${String(this.x)}px`;
    this.nodeEl.style.top = `${String(this.y)}px`;
    this.nodeEl.style.width = `${String(this.width)}px`;
    this.nodeEl.style.height = `${String(this.height)}px`;
  }

  attach(): void {
    this.canvas.canvasEl.append(this.nodeEl);
  }

  detach(): void {
    this.nodeEl.remove();
  }

  destroy(): void {
    this.destroyed = true;
    this.detach();
  }

  moveTo(position: { readonly x: number; readonly y: number }): void {
    this.moveAndResize({ ...this.rect, ...position });
  }

  moveAndResize(bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): void {
    Object.assign(this, bounds);
  }

  setColor(color: string): void {
    this.color = color;
  }

  focus(): void {}
  blur(): void {}

  select(): void {
    this.canvas.updateSelection(() => this.canvas.selection.add(this));
  }

  deselect(): void {
    this.canvas.updateSelection(() => this.canvas.selection.delete(this));
  }

  getData() {
    return {
      id: this.id,
      type: this.type,
      ...(this.type === "text" ? { text: this.text } : {}),
      ...(this.type === "file" ? { file: this.file } : {}),
      ...(this.type === "group" ? { label: this.label } : {}),
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      ...(this.color.length === 0 ? {} : { color: this.color })
    };
  }
}

function readyCapabilities(): CanvasHostCapabilities {
  return {
    ok: true,
    target: {
      obsidian: "1.12.7",
      advancedCanvas: ADVANCED_CANVAS_TARGET_VERSION,
      metadata: ADVANCED_JSON_CANVAS_TARGET_VERSION
    },
    detected: {
      obsidianApiCompatible: true,
      advancedCanvasActive: true,
      advancedCanvasVersion: ADVANCED_CANVAS_TARGET_VERSION,
      metadataVersion: ADVANCED_JSON_CANVAS_TARGET_VERSION,
      filePath: "Native Selection.canvas"
    },
    features: {
      lifecycleEvents: true,
      dataEvents: true,
      worldSvgPlanes: true,
      clientToWorld: true,
      viewportBounds: true,
      nativeHistory: true,
      nativeSaveScheduling: true,
      nativeSelection: true,
      readonlyState: true
    },
    diagnostics: []
  };
}
