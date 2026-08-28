import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ELEMENT_STYLE,
  getWorkspaceRevision
} from "../../src/core";
import type {
  DrawingWorkspace,
  KnownDrawingElement,
  ShapeElement,
  StrokeElement
} from "../../src/core";
import {
  ADVANCED_CANVAS_TARGET_VERSION,
  ADVANCED_JSON_CANVAS_TARGET_VERSION,
  AdvancedCanvasHost
} from "../../src/host/advanced-canvas-host";
import { CanvasSession } from "../../src/view/canvas-session";
import type {
  CanvasHost,
  CanvasHostCapabilities,
  CanvasHostChangeEvent,
  NativeCanvasSelection
} from "../../src/host";

type AdvancedHostCanvas = ConstructorParameters<
  typeof AdvancedCanvasHost
>[0];
type AdvancedHostData = ConstructorParameters<
  typeof AdvancedCanvasHost
>[1];

const lifecycle = vi.hoisted(() => ({
  failToolbar: false,
  failToolbarDestroy: false,
  sceneDispose: vi.fn(),
  toolDispose: vi.fn(),
  toolCancel: vi.fn(),
  toolChanges: [] as (string | null)[],
  editLabel: null as ((id: string) => void) | null,
  labelEditorCommit: null as
    | ((id: string, label: string | null) => void)
    | null,
  labelEditorOpen: vi.fn(),
  labelEditorDestroy: vi.fn(),
  labelEditorActiveId: null as string | null,
  toolbarDestroy: vi.fn(),
  inspectorDestroy: vi.fn(),
  inspectorSelections: [] as string[][],
  inspectorPreview: null as
    | ((operations: readonly unknown[] | null) => void)
    | null,
  toolPreview: null as ((preview: unknown) => void) | null,
  resizeHover: null as
    | ((hover:
        | {
            readonly kind: "drawing";
            readonly id: string;
            readonly handle: "east";
            readonly cursor: "ew-resize";
          }
        | {
            readonly kind: "selection";
            readonly bounds: {
              readonly x: number;
              readonly y: number;
              readonly width: number;
              readonly height: number;
            };
            readonly handle: "east";
            readonly cursor: "ew-resize";
          }
        | null) => void)
    | null,
  activeResizeCursor: null as
    | ((cursor: "ew-resize" | null) => void)
    | null,
  resizeBoundaryTarget: null as
    | {
        readonly kind: "drawing";
        readonly id: string;
      }
    | {
        readonly kind: "selection";
        readonly bounds: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        };
      }
    | null,
  toolbarPropertiesMount: { owner: "toolbar-properties" },
  inspectorParent: null as unknown,
  selectionRect: null as DOMRectReadOnly | null,
  sceneSelections: [] as {
    ids: readonly string[];
    resizeBounds?: { x: number; y: number; width: number; height: number };
  }[],
  toolbarAnchors: [] as (DOMRectReadOnly | null)[],
  scenePreviews: [] as unknown[],
  scenePeerPreview: [] as (readonly KnownDrawingElement[])[],
  sceneResizeHovers: [] as unknown[],
  sceneFileLinks: [] as unknown[],
  sceneFileLinksVisible: [] as boolean[],
  toolbarFileLinksChange: null as ((visible: boolean) => void) | null
}));

vi.mock("obsidian", () => ({
  setIcon: vi.fn(),
  setTooltip: vi.fn()
}));

vi.mock("../../src/render/index", () => ({
  SvgScene: class {
    setScale(): void {}
    setWorkspace(): void {}
    setFileLinks(links: unknown): void {
      lifecycle.sceneFileLinks.push(links);
    }
    setFileLinksVisible(visible: boolean): void {
      lifecycle.sceneFileLinksVisible.push(visible);
    }
    setSelection(
      ids: readonly string[],
      options: {
        readonly resizeBounds?: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        };
      } = {}
    ): void {
      lifecycle.sceneSelections.push({
        ids: [...ids],
        ...(options.resizeBounds === undefined
          ? {}
          : { resizeBounds: { ...options.resizeBounds } })
      });
    }
    setPreview(preview: unknown): void {
      lifecycle.scenePreviews.push(preview);
    }
    setPeerPreview(elements: readonly KnownDrawingElement[]): void {
      lifecycle.scenePeerPreview.push(elements);
    }
    setResizeHover(hover: unknown): void {
      lifecycle.sceneResizeHovers.push(hover);
    }
    getSelectionClientRect(): DOMRectReadOnly | null {
      return lifecycle.selectionRect;
    }
    getLabelClientPlacement(): null {
      return null;
    }
    setLabelEditing(): void {}
    dispose(): void {
      lifecycle.sceneDispose();
    }
  }
}));

vi.mock("../../src/view/tool-session", () => ({
  ToolSession: class {
    selection: readonly string[] = [];
    activeTool = "select";
    isDelegatingNativeMarquee = false;
    get resizeBoundaryTarget() {
      return lifecycle.resizeBoundaryTarget;
    }
    constructor(
      private readonly options: {
        readonly onPreview?: (preview: unknown) => void;
        readonly onSelectionChange?: (
          ids: readonly string[],
          mode?: "exclusive" | "native-sync"
        ) => void;
        readonly onEditLabel?: (id: string) => void;
        readonly onResizeBoundaryHover?: (
          hover:
            | {
                readonly kind: "drawing";
                readonly id: string;
                readonly handle: "east";
                readonly cursor: "ew-resize";
              }
            | {
                readonly kind: "selection";
                readonly bounds: {
                  readonly x: number;
                  readonly y: number;
                  readonly width: number;
                  readonly height: number;
                };
                readonly handle: "east";
                readonly cursor: "ew-resize";
              }
            | null
        ) => void;
        readonly onActiveResizeCursor?: (
          cursor: "ew-resize" | null
        ) => void;
      }
    ) {
      lifecycle.editLabel = options.onEditLabel ?? null;
      lifecycle.toolPreview = options.onPreview ?? null;
      lifecycle.resizeHover = options.onResizeBoundaryHover ?? null;
      lifecycle.activeResizeCursor =
        options.onActiveResizeCursor ?? null;
    }
    setTool(tool: string | null): void {
      this.activeTool = tool ?? "select";
      lifecycle.toolChanges.push(this.activeTool);
    }
    setPlane(): void {}
    setToolStyle(): void {}
    setSelection(
      ids: readonly string[],
      mode: "exclusive" | "native-sync" = "exclusive"
    ): void {
      this.selection = [...ids];
      this.options.onSelectionChange?.(this.selection, mode);
    }
    handleKeyboardInput(): boolean {
      return false;
    }
    enterSelectedGroup(): boolean {
      return false;
    }
    exitActiveGroup(): boolean {
      return false;
    }
    cancel(): void {
      lifecycle.toolCancel();
    }
    dispose(): void {
      lifecycle.toolDispose();
    }
  }
}));

vi.mock("../../src/view/toolbar", () => ({
  DrawingToolbar: class {
    readonly element = { dataset: {} };
    readonly propertiesMount = lifecycle.toolbarPropertiesMount;

    constructor(options: {
      readonly onFileLinksVisibleChange?: (visible: boolean) => void;
    }) {
      if (lifecycle.failToolbar) {
        throw new Error("toolbar construction failed");
      }
      lifecycle.toolbarFileLinksChange =
        options.onFileLinksVisibleChange ?? null;
    }

    setActiveTool(): void {}
    setFollowPeer(): void {}
    setFileLinksVisible(): void {}
    setPlane(): void {}
    setDisabled(): void {}
    setSelection(): void {}
    setSelectionAnchor(bounds: DOMRectReadOnly | null): void {
      lifecycle.toolbarAnchors.push(bounds);
    }
    destroy(): void {
      lifecycle.toolbarDestroy();
      if (lifecycle.failToolbarDestroy) {
        throw new Error("toolbar cleanup failed");
      }
    }
  }
}));

vi.mock("../../src/view/selection-inspector", () => ({
  SelectionInspector: class {
    constructor(options: {
      readonly parent: unknown;
      readonly onPreview: (
        operations: readonly unknown[] | null
      ) => void;
    }) {
      lifecycle.inspectorParent = options.parent;
      lifecycle.inspectorPreview = options.onPreview;
    }
    update(
      _workspace: DrawingWorkspace,
      selection: readonly string[]
    ): void {
      lifecycle.inspectorSelections.push([...selection]);
    }
    destroy(): void {
      lifecycle.inspectorDestroy();
    }
  }
}));

vi.mock("../../src/view/inline-label-editor", () => ({
  InlineLabelEditor: class {
    constructor(options: {
      readonly onCommit: (id: string, label: string | null) => void;
    }) {
      lifecycle.labelEditorCommit = options.onCommit;
    }
    get activeId(): string | null {
      return lifecycle.labelEditorActiveId;
    }
    open(element: { readonly id: string }): boolean {
      lifecycle.labelEditorActiveId = element.id;
      lifecycle.labelEditorOpen(element);
      return true;
    }
    refresh(): void {}
    reposition(): boolean {
      return lifecycle.labelEditorActiveId !== null;
    }
    destroy(): void {
      lifecycle.labelEditorActiveId = null;
      lifecycle.labelEditorDestroy();
    }
  }
}));

vi.mock("../../src/view/snap-engine", () => ({
  SnapEngine: class {
    snap(request: { readonly point: { readonly x: number; readonly y: number } }) {
      return { point: request.point, guides: [] };
    }
  },
  snapTargetsFromWorkspace: () => []
}));

beforeEach(() => {
  lifecycle.failToolbar = false;
  lifecycle.failToolbarDestroy = false;
  lifecycle.sceneDispose.mockClear();
  lifecycle.toolDispose.mockClear();
  lifecycle.toolCancel.mockClear();
  lifecycle.toolChanges.length = 0;
  lifecycle.editLabel = null;
  lifecycle.labelEditorCommit = null;
  lifecycle.labelEditorOpen.mockClear();
  lifecycle.labelEditorDestroy.mockClear();
  lifecycle.labelEditorActiveId = null;
  lifecycle.toolbarDestroy.mockClear();
  lifecycle.inspectorDestroy.mockClear();
  lifecycle.inspectorSelections.length = 0;
  lifecycle.inspectorPreview = null;
  lifecycle.toolPreview = null;
  lifecycle.resizeHover = null;
  lifecycle.activeResizeCursor = null;
  lifecycle.resizeBoundaryTarget = null;
  lifecycle.inspectorParent = null;
  lifecycle.selectionRect = null;
  lifecycle.sceneSelections.length = 0;
  lifecycle.toolbarAnchors.length = 0;
  lifecycle.scenePreviews.length = 0;
  lifecycle.scenePeerPreview.length = 0;
  lifecycle.sceneResizeHovers.length = 0;
  lifecycle.sceneFileLinks.length = 0;
  lifecycle.sceneFileLinksVisible.length = 0;
  lifecycle.toolbarFileLinksChange = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CanvasSession readonly boundary", () => {
  it("rejects every human mutation command before touching selection state", () => {
    const session = Object.create(
      CanvasSession.prototype
    ) as CanvasSession;
    Object.assign(session, {
      host: { readonly: true }
    });

    expect(session.align("left")).toBe(false);
    expect(session.distribute("horizontal")).toBe(false);
    expect(session.groupSelection()).toBe(false);
    expect(session.ungroupSelection()).toBe(false);
    expect(session.setSelectionPlane("background")).toBe(false);
    expect(session.patchSelectionStyle(DEFAULT_ELEMENT_STYLE)).toBe(false);
    expect(session.applyOperations([{ type: "delete_elements", ids: ["draw:a"] }])).toBe(false);
    expect(session.insertSvg("not parsed in readonly mode")).toBe(false);
    expect(session.deleteSelection()).toBe(false);
    expect(session.duplicateSelection()).toBe(false);
  });
});

describe("CanvasSession toolbar mount lifecycle", () => {
  it("projects live file links and toggles them without Canvas history", () => {
    const workspace: DrawingWorkspace = {
      document: { schema: 1, elements: [] },
      nativeNodes: [
        {
          id: "card-a",
          type: "file",
          file: "A.md",
          bounds: { x: 0, y: 0, width: 120, height: 80 }
        },
        {
          id: "card-b",
          type: "file",
          file: "B.md",
          bounds: { x: 300, y: 0, width: 120, height: 80 }
        }
      ],
      nativeEdges: []
    };
    const projected = [{
      fromNode: "card-a",
      toNode: "card-b"
    }];
    const read = vi.fn((nodes: readonly { readonly id: string }[]) =>
      nodes.length === 2 ? projected : []
    );
    const unsubscribe = vi.fn();
    const refresh: { current: (() => void) | null } = { current: null };
    const fixture = createSessionFixture(false, workspace);
    const visibilityChanges: boolean[] = [];
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn(),
      fileLinks: {
        read,
        subscribe: (listener) => {
          refresh.current = listener;
          return unsubscribe;
        }
      },
      onFileLinksVisibleChange: (visible) => {
        visibilityChanges.push(visible);
      }
    });

    expect(read).toHaveBeenCalledWith(workspace.nativeNodes);
    expect(lifecycle.sceneFileLinks.at(-1)).toEqual(projected);
    lifecycle.toolbarFileLinksChange?.(false);
    expect(lifecycle.sceneFileLinksVisible.at(-1)).toBe(false);
    expect(visibilityChanges).toEqual([false]);
    refresh.current?.();
    expect(read).toHaveBeenCalledTimes(2);

    fixture.setVisibleNativeNodes(["card-a"]);
    expect(read).toHaveBeenLastCalledWith([workspace.nativeNodes[0]]);
    expect(lifecycle.sceneFileLinks.at(-1)).toEqual([]);

    fixture.setVisibleNativeNodes(["card-a", "card-b"]);
    expect(read).toHaveBeenLastCalledWith(workspace.nativeNodes);
    expect(lifecycle.sceneFileLinks.at(-1)).toEqual(projected);
    expect(fixture.commitWorkspace).not.toHaveBeenCalled();
    expect(session.readWorkspace()).toBe(workspace);

    session.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.unsubscribeNativeContentNodes).toHaveBeenCalledOnce();
  });

  it("projects remote peer ink without changing the Canvas workspace", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const before = session.readWorkspace();
    const remote: StrokeElement = {
      id: "draw:pen:remote-live",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke",
        points: [{ x: 10, y: 20 }, { x: 30, y: 40 }]
      }
    };

    session.setPeerDrawingPreview([remote]);

    expect(lifecycle.scenePeerPreview).toEqual([[remote]]);
    expect(session.readWorkspace()).toBe(before);
    expect(fixture.commitWorkspace).not.toHaveBeenCalled();
    session.dispose();
    session.setPeerDrawingPreview([]);
    expect(lifecycle.scenePeerPreview).toHaveLength(1);
  });

  it("adopts one finished remote stroke through native Canvas history", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const remote: StrokeElement = {
      id: "draw:pen:remote-finished",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke",
        points: [{ x: 10, y: 20 }, { x: 30, y: 40 }]
      }
    };

    expect(session.acceptRemoteStroke(remote)).toBe("applied");
    expect(session.readWorkspace().document.elements).toEqual([remote]);
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    expect(session.acceptRemoteStroke(remote)).toBe(
      "already-applied"
    );
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    session.dispose();
  });

  it("keeps a maximum-length stroke id inside the native transaction contract", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const remote: StrokeElement = {
      id: "s".repeat(256),
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke",
        points: [{ x: 10, y: 20 }, { x: 30, y: 40 }]
      }
    };

    expect(session.acceptRemoteStroke(remote)).toBe("applied");
    expect(session.readWorkspace().document.elements).toEqual([remote]);
    session.dispose();
  });

  it("adopts one peer DrawingTransaction idempotently without echoing it as local", () => {
    const fixture = createSessionFixture();
    const onTransaction = vi.fn();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn(),
      onTransaction
    });
    const element: ShapeElement = {
      id: "draw:shape:peer-finished",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 10, y: 20, width: 120, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const transaction = {
      baseRevision: getWorkspaceRevision(session.readWorkspace()),
      transactionId: "human:peer-shape-finished",
      operations: [{ type: "create_shape" as const, element }]
    };

    expect(
      session.acceptPeerTransaction(
        transaction,
        "fnv1a64:fedcba9876543210"
      )
    ).toBe("applied");
    expect(session.readWorkspace().document.elements).toEqual([element]);
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    expect(onTransaction).not.toHaveBeenCalled();
    expect(
      session.acceptPeerTransaction(
        transaction,
        "fnv1a64:fedcba9876543210"
      )
    ).toBe("already-applied");
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();

    expect(session.insertSvg(
      "<svg viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>"
    )).toBe(true);
    expect(onTransaction).toHaveBeenCalledOnce();
    session.dispose();
  });

  it("merges a unique remote stroke after an independent local revision", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    expect(session.insertSvg(
      "<svg viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>"
    )).toBe(true);
    const remote: StrokeElement = {
      id: "draw:pen:concurrent-remote",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 1,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke",
        points: [{ x: 5, y: 6 }, { x: 9, y: 12 }]
      }
    };

    expect(session.acceptRemoteStroke(remote)).toBe("applied");
    expect(
      session.readWorkspace().document.elements.map((element) => element.id)
    ).toContain(remote.id);
    expect(fixture.commitWorkspace).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it("recognizes the same card-owned stroke after storing local coordinates", () => {
    const fixture = createSessionFixture(false, {
      document: { schema: 1, elements: [] },
      nativeNodes: [{
        id: "card-a",
        bounds: { x: 100, y: 200, width: 240, height: 120 }
      }],
      nativeEdges: []
    });
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const remote: StrokeElement = {
      id: "draw:pen:remote-in-card",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      container: { kind: "native", id: "card-a" },
      geometry: {
        kind: "stroke",
        points: [{ x: 120, y: 220 }, { x: 140, y: 235 }]
      }
    };

    expect(session.acceptRemoteStroke(remote)).toBe("applied");
    expect(
      session.readWorkspace().document.elements[0]
    ).toMatchObject({
      container: { kind: "native", id: "card-a" },
      geometry: {
        points: [{ x: 20, y: 20 }, { x: 40, y: 35 }]
      }
    });
    expect(session.acceptRemoteStroke(remote)).toBe(
      "already-applied"
    );
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    session.dispose();
  });

  it("inserts clipboard SVG as one selected drawing in the visible viewport", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });

    expect(
      session.insertSvg(
        "<svg viewBox='0 0 100 50'><circle cx='50' cy='25' r='20' fill='#7c3aed'/></svg>"
      )
    ).toBe(true);
    const element = session.readWorkspace().document.elements[0];
    expect(element).toMatchObject({
      type: "svg",
      plane: "foreground",
      geometry: {
        kind: "svg",
        bounds: { x: 420, y: 360, width: 160, height: 80 },
        rotation: 0
      }
    });
    expect(element?.type === "svg" ? element.content : "").toContain(
      'viewBox="0 0 100 50"'
    );
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    expect(lifecycle.sceneSelections.at(-1)?.ids).toEqual([element?.id]);
    expect(lifecycle.toolChanges.at(-1)).toBe("select");
    session.dispose();
  });

  it("mounts the sole exact-value inspector in the toolbar flyout", () => {
    const fixture = createSessionFixture();
    new CanvasSession(fixture.host, {
      onError: vi.fn()
    });

    expect(lifecycle.inspectorParent).toBe(
      lifecycle.toolbarPropertiesMount
    );
    expect(lifecycle.inspectorParent).not.toBe(fixture.surface);
  });

  it("edits a double-clicked label on-canvas through one ordinary transaction", () => {
    const element = {
      id: "draw:inline-label",
      type: "shape" as const,
      shape: "rectangle" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 100, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const fixture = createSessionFixture(false, {
      document: { schema: 1, elements: [element] },
      nativeNodes: [],
      nativeEdges: []
    });
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const tools = (
      session as unknown as {
        readonly tools: { setSelection(ids: readonly string[]): void };
      }
    ).tools;
    tools.setSelection([element.id]);
    expect(lifecycle.inspectorSelections.at(-1)).toEqual([element.id]);
    lifecycle.editLabel?.(element.id);
    expect(lifecycle.labelEditorOpen).toHaveBeenCalledWith(element);
    expect(lifecycle.inspectorSelections.at(-1)).toEqual([]);

    lifecycle.labelEditorCommit?.(element.id, "Direct label");
    expect(session.readWorkspace().document.elements[0]).toMatchObject({
      id: element.id,
      label: "Direct label"
    });
    expect(fixture.commitWorkspace).toHaveBeenCalledOnce();
    expect(lifecycle.inspectorSelections.at(-1)).toEqual([]);
    session.dispose();
  });

  it("projects inspector gestures without writing intermediate history", () => {
    const element = {
      id: "draw:previewed",
      type: "shape" as const,
      shape: "wave" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 300, height: 80 },
        rotation: 0,
        cycles: 3,
        phase: 0,
        details: [
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 },
          { amplitude: 0, shift: 0 }
        ]
      }
    };
    const fixture = createSessionFixture(false, {
      document: { schema: 1, elements: [element] },
      nativeNodes: [],
      nativeEdges: []
    });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      (callback: FrameRequestCallback) => {
        frames.push(callback);
        return frames.length;
      }
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    const tools = (
      session as unknown as {
        readonly tools: { setSelection(ids: readonly string[]): void };
      }
    ).tools;
    tools.setSelection([element.id]);

    lifecycle.inspectorPreview?.([
      {
        type: "set_geometry",
        id: element.id,
        geometry: { ...element.geometry, phase: 90 }
      }
    ]);
    expect(fixture.commitWorkspace).not.toHaveBeenCalled();
    frames.shift()?.(0);
    expect(lifecycle.scenePreviews.at(-1)).toMatchObject({
      selectionIds: [element.id],
      elements: [
        {
          id: element.id,
          geometry: { phase: 90 }
        }
      ]
    });

    lifecycle.inspectorPreview?.(null);
    frames.shift()?.(0);
    expect(lifecycle.scenePreviews.at(-1)).toBeNull();
    expect(fixture.commitWorkspace).not.toHaveBeenCalled();
    session.dispose();
  });

  it("keeps Select as the readonly fallback", () => {
    const fixture = createSessionFixture(true);
    new CanvasSession(fixture.host, {
      onError: vi.fn()
    });

    expect(lifecycle.toolChanges).toEqual([]);
    expect(fixture.surface.dataset.canvasDrawingTool).toBe("select");
  });

  it("keeps native and drawing selection mutually exclusive", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    const tools = (
      session as unknown as {
        readonly tools: {
          readonly selection: readonly string[];
          setSelection(ids: readonly string[]): void;
        };
      }
    ).tools;

    fixture.selectNative(["node-a"]);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: ["node-a"],
      edgeIds: []
    });

    tools.setSelection(["draw:a"]);
    expect(fixture.clearNativeSelection).toHaveBeenCalledOnce();
    expect(tools.selection).toEqual(["draw:a"]);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: [],
      edgeIds: []
    });

    fixture.selectNative(["node-b"]);
    expect(tools.selection).toEqual([]);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: ["node-b"],
      edgeIds: []
    });
  });

  it("follows peer camera and selection as presentation, not document state", () => {
    const element: ShapeElement = {
      id: "draw:followed",
      type: "shape",
      shape: "rectangle",
      plane: "foreground",
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape",
        bounds: { x: 20, y: 30, width: 100, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const fixture = createSessionFixture(false, {
      document: { schema: 1, elements: [element] },
      nativeNodes: [{
        id: "node-a",
        bounds: { x: 300, y: 40, width: 320, height: 220 }
      }],
      nativeEdges: []
    });
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const viewport = {
      x: -120,
      y: 80,
      zoom: -0.5
    };
    const before = session.readWorkspace();

    session.applyPeerPresence(
      viewport,
      [element.id],
      { nodeIds: ["node-a"], edgeIds: [] }
    );

    expect(fixture.setPeerViewport).toHaveBeenCalledWith(viewport);
    expect(session.getSelection()).toEqual([element.id]);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: [],
      edgeIds: []
    });

    session.applyPeerPresence(
      viewport,
      [],
      { nodeIds: ["node-a"], edgeIds: [] }
    );

    expect(session.getSelection()).toEqual([]);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: ["node-a"],
      edgeIds: []
    });
    expect(session.readWorkspace()).toBe(before);
    expect(fixture.commitWorkspace).not.toHaveBeenCalled();
    session.dispose();
  });

  it("projects silhouette hover separately from the captured resize cursor", () => {
    const fixture = createSessionFixture(
      false,
      {
        document: { schema: 1, elements: [] },
        nativeNodes: [],
        nativeEdges: []
      },
      null
    );
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const hover = {
      kind: "drawing" as const,
      id: "draw:hover",
      handle: "east" as const,
      cursor: "ew-resize" as const
    };

    lifecycle.resizeHover?.(hover);
    expect(lifecycle.sceneResizeHovers.at(-1)).toEqual({
      kind: hover.kind,
      id: hover.id,
      handle: hover.handle
    });
    expect(
      fixture.surface.style.getPropertyValue(
        "--canvas-drawing-active-resize-cursor"
      )
    ).toBe("");
    expect(
      fixture.surface.dataset.canvasDrawingActiveResize
    ).toBeUndefined();

    lifecycle.activeResizeCursor?.("ew-resize");
    expect(
      fixture.surface.style.getPropertyValue(
        "--canvas-drawing-active-resize-cursor"
      )
    ).toBe("ew-resize");
    expect(fixture.surface.dataset.canvasDrawingActiveResize).toBe("true");

    lifecycle.resizeHover?.(null);
    expect(lifecycle.sceneResizeHovers.at(-1)).toBeNull();
    expect(
      fixture.surface.style.getPropertyValue(
        "--canvas-drawing-active-resize-cursor"
      )
    ).toBe("ew-resize");
    lifecycle.activeResizeCursor?.(null);
    expect(
      fixture.surface.style.getPropertyValue(
        "--canvas-drawing-active-resize-cursor"
      )
    ).toBe("");
    expect(
      fixture.surface.dataset.canvasDrawingActiveResize
    ).toBeUndefined();
    session.dispose();
  });

  it("releases the host lease when toolbar construction fails", () => {
    const fixture = createSessionFixture();
    lifecycle.failToolbar = true;

    expect(
      () =>
        new CanvasSession(fixture.host, {
          onError: vi.fn()
        })
    ).toThrow("toolbar construction failed");

    expect(fixture.acquireToolbarMount).toHaveBeenCalledOnce();
    expect(fixture.releaseToolbarMount).toHaveBeenCalledOnce();
    expect(fixture.marker.active).toBe(false);
    expect(lifecycle.toolDispose).toHaveBeenCalledOnce();
    expect(lifecycle.sceneDispose).toHaveBeenCalledOnce();
    expect(fixture.surface.hasClass("canvas-drawing-host")).toBe(false);
    expect(fixture.surface.dataset.canvasDrawingTool).toBeUndefined();
    expect(fixture.subscribe).not.toHaveBeenCalled();
  });

  it("disposes every resource once without consulting a closed host", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    expect(fixture.marker.active).toBe(true);

    fixture.interactionElement.mockImplementation(() => {
      throw new Error("host already closed");
    });
    session.dispose();
    session.dispose();

    expect(fixture.releaseToolbarMount).toHaveBeenCalledOnce();
    expect(fixture.marker.active).toBe(false);
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
    expect(lifecycle.inspectorDestroy).toHaveBeenCalledOnce();
    expect(lifecycle.toolbarDestroy).toHaveBeenCalledOnce();
    expect(lifecycle.toolDispose).toHaveBeenCalledOnce();
    expect(lifecycle.sceneDispose).toHaveBeenCalledOnce();
    expect(fixture.surface.removeEventListener).toHaveBeenCalledTimes(4);
    expect(fixture.surface.hasClass("canvas-drawing-host")).toBe(false);
  });

  it("still releases the mount when another cleanup step fails", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    lifecycle.failToolbarDestroy = true;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    session.dispose();

    expect(consoleError).toHaveBeenCalledWith(
      "Canvas Drawing session cleanup failed:",
      expect.objectContaining({ message: "toolbar cleanup failed" })
    );
    expect(fixture.releaseToolbarMount).toHaveBeenCalledOnce();
    expect(fixture.marker.active).toBe(false);
    expect(lifecycle.toolDispose).toHaveBeenCalledOnce();
    expect(lifecycle.sceneDispose).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("releases the toolbar mount when the host closes the live session", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    const listener = fixture.hostListener.current;
    if (listener === null) {
      throw new Error("Expected a host subscription.");
    }

    listener({ source: "closed", host: fixture.host });
    session.dispose();

    expect(fixture.marker.active).toBe(false);
    expect(fixture.releaseToolbarMount).toHaveBeenCalledOnce();
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
  });

  it("reanchors selection chrome after a Canvas viewport change", () => {
    const fixture = createSessionFixture();
    new CanvasSession(fixture.host, {
      onError: vi.fn()
    });
    const listener = fixture.hostListener.current;
    if (listener === null) {
      throw new Error("Expected a host subscription.");
    }
    const rect = {
      left: 120,
      top: 90,
      right: 360,
      bottom: 240
    } as DOMRectReadOnly;
    lifecycle.selectionRect = rect;

    listener({ source: "viewport", host: fixture.host });

    expect(lifecycle.toolbarAnchors).toEqual([rect]);
  });

  it("routes mobile finger chords through the host's native history owner", () => {
    const fixture = createSessionFixture();
    const session = new CanvasSession(fixture.host, {
      onError: vi.fn(),
      touchHistoryGestures: true
    });

    touchChord(fixture.surface, [1, 2]);
    touchChord(fixture.surface, [3, 4, 5]);

    expect(fixture.stepHistory.mock.calls).toEqual([["undo"], ["redo"]]);
    expect(lifecycle.toolCancel).toHaveBeenCalledTimes(2);

    session.dispose();
    touchChord(fixture.surface, [6, 7]);
    expect(fixture.stepHistory).toHaveBeenCalledTimes(2);
  });

  it("routes duplicate, nudge, select-all and delete keys through drawing transactions", async () => {
    const first = {
      id: "draw:a",
      type: "shape" as const,
      shape: "rectangle" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 100, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const fixture = createSessionFixture(false, {
      document: { schema: 1, elements: [first] },
      nativeNodes: [],
      nativeEdges: []
    });
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const tools = (
      session as unknown as {
        readonly tools: {
          readonly selection: readonly string[];
          setSelection(ids: readonly string[]): void;
        };
      }
    ).tools;
    tools.setSelection([first.id]);

    const duplicatePreventDefault = vi.fn();
    const duplicate = keyEvent("d", {
      metaKey: true,
      preventDefault: duplicatePreventDefault
    });
    fixture.surface.dispatch("keydown", duplicate);
    expect(duplicatePreventDefault).toHaveBeenCalledOnce();
    expect(session.readWorkspace().document.elements).toHaveLength(2);
    const duplicateId = tools.selection[0];
    expect(duplicateId).toMatch(/^draw:duplicate:/u);

    const nativePreclaimedDuplicate = keyEvent("d", {
      defaultPrevented: true,
      metaKey: true
    });
    fixture.surface.dispatch("keydown", nativePreclaimedDuplicate);
    expect(session.readWorkspace().document.elements).toHaveLength(3);
    const preclaimedDuplicateId = tools.selection[0];
    expect(preclaimedDuplicateId).toMatch(/^draw:duplicate:/u);
    expect(preclaimedDuplicateId).not.toBe(duplicateId);

    const nudgePreventDefault = vi.fn();
    const nudge = keyEvent("ArrowRight", {
      preventDefault: nudgePreventDefault
    });
    fixture.surface.dispatch("keydown", nudge);
    const moved = session
      .readWorkspace()
      .document.elements.find((element) => element.id === preclaimedDuplicateId);
    expect(
      moved?.type === "shape" && moved.geometry.kind === "shape"
        ? moved.geometry.bounds.x
        : null
    ).toBe(59);
    expect(nudgePreventDefault).toHaveBeenCalledOnce();

    fixture.surface.dispatch("keydown", keyEvent("a", { metaKey: true }));
    await Promise.resolve();
    expect(new Set(tools.selection)).toEqual(
      new Set(session.readWorkspace().document.elements.map((element) => element.id))
    );

    const deletionPreventDefault = vi.fn();
    const deletion = keyEvent("Delete", {
      preventDefault: deletionPreventDefault
    });
    fixture.surface.dispatch("keydown", deletion);
    expect(session.readWorkspace().document.elements).toEqual([]);
    expect(deletionPreventDefault).toHaveBeenCalledOnce();
    session.dispose();
  });

  it("receives drawing commands from the owner window before Canvas stops descent", () => {
    const keyboardTarget = new SessionSurface();
    const element = {
      id: "draw:a",
      type: "shape" as const,
      shape: "rectangle" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 100, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const fixture = createSessionFixture(
      false,
      {
        document: { schema: 1, elements: [element] },
        nativeNodes: [],
        nativeEdges: []
      },
      keyboardTarget
    );
    const session = new CanvasSession(fixture.host, { onError: vi.fn() });
    const tools = (
      session as unknown as {
        readonly tools: {
          readonly selection: readonly string[];
          setSelection(ids: readonly string[]): void;
        };
      }
    ).tools;
    tools.setSelection([element.id]);
    expect(
      keyboardTarget.addEventListener.mock.calls.filter(
        ([type]) => type === "keydown"
      )
    ).toHaveLength(1);
    expect(
      fixture.surface.addEventListener.mock.calls.filter(
        ([type]) => type === "keydown"
      )
    ).toHaveLength(0);

    keyboardTarget.dispatch(
      "keydown",
      keyEvent("d", { defaultPrevented: true, metaKey: true })
    );
    expect(session.readWorkspace().document.elements).toHaveLength(2);

    session.dispose();
    expect(
      keyboardTarget.removeEventListener.mock.calls.filter(
        ([type]) => type === "keydown"
      )
    ).toHaveLength(1);
    keyboardTarget.dispatch(
      "keydown",
      keyEvent("d", { defaultPrevented: true, metaKey: true })
    );
    expect(session.readWorkspace().document.elements).toHaveLength(2);
  });
});

describe("CanvasSession native refresh boundary", () => {
  it("keeps the last valid workspace during a native connection placeholder and refreshes once after resolution", async () => {
    const fixture = createTransientNativeSessionFixture();
    const onError = vi.fn();
    const onChange = vi.fn();
    const session = new CanvasSession(fixture.host, {
      onError,
      onChange
    });
    const initialWorkspace = session.readWorkspace();

    fixture.beginConnection();
    fixture.host.handleNativeEdgeChanged(fixture.runtimeEdge);
    fixture.host.handleNativeChanged();
    await flushMicrotasks();

    expect(onError).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(session.readWorkspace()).toBe(initialWorkspace);
    expect(session.readWorkspace().nativeEdges).toEqual([]);

    fixture.resolveConnection();
    fixture.host.handleNativeChanged();
    fixture.host.handleNativeEdgeChanged(fixture.runtimeEdge);
    fixture.host.handleNativeEdgeChanged(fixture.runtimeEdge);
    await flushMicrotasks();

    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledOnce();
    expect(session.readWorkspace().nativeEdges).toContainEqual(
      expect.objectContaining({
        id: "edge-connecting",
        fromNode: "node-a",
        toNode: "node-b"
      })
    );

    session.dispose();
    fixture.host.dispose();
  });
});

function createSessionFixture(
  readonly = false,
  workspace: DrawingWorkspace = {
    document: { schema: 1 as const, elements: [] },
    nativeNodes: [],
    nativeEdges: []
  },
  keyboardTarget: SessionSurface | null = null
) {
  let currentWorkspace = workspace;
  let visibleNativeNodeIds = new Set(
    workspace.nativeNodes.map((node) => node.id)
  );
  const marker = { active: false };
  const surface = new SessionSurface(keyboardTarget);
  const releaseToolbarMount = vi.fn(() => {
    marker.active = false;
  });
  const acquireToolbarMount = vi.fn(() => {
    marker.active = true;
    return {
      parent: surface as unknown as HTMLElement,
      placement: "left-rail" as const,
      release: releaseToolbarMount
    };
  });
  const unsubscribe = vi.fn();
  const unsubscribeNativeContentNodes = vi.fn();
  const nativeContentNodeListener: {
    current: (() => void) | null;
  } = { current: null };
  const hostListener: {
    current: ((event: CanvasHostChangeEvent) => void) | null;
  } = { current: null };
  const subscribe = vi.fn((listener: (event: CanvasHostChangeEvent) => void) => {
    hostListener.current = listener;
    return unsubscribe;
  });
  const interactionElement = vi.fn(
    () => surface as unknown as HTMLElement
  );
  let nativeSelection: NativeCanvasSelection = { nodeIds: [], edgeIds: [] };
  const clearNativeSelection = vi.fn(() => {
    nativeSelection = { nodeIds: [], edgeIds: [] };
  });
  const selectNativeNode = vi.fn((id: string) => {
    if (!currentWorkspace.nativeNodes.some((node) => node.id === id)) {
      return false;
    }
    nativeSelection = { nodeIds: [id], edgeIds: [] };
    return true;
  });
  const setNativeSelection = vi.fn((selection: NativeCanvasSelection) => {
    nativeSelection = {
      nodeIds: [...selection.nodeIds],
      edgeIds: [...selection.edgeIds]
    };
  });
  const setPeerViewport = vi.fn();
  const stepHistory = vi.fn(() => true);
  const commitWorkspace = vi.fn((next: DrawingWorkspace) => {
    const previousRevision = getWorkspaceRevision(currentWorkspace);
    currentWorkspace = next;
    return {
      filePath: "Lifecycle.canvas",
      previousRevision,
      revision: getWorkspaceRevision(next),
      drawingChanged: true,
      nativeNodeIds: [],
      createdNativeEdgeIds: [],
      updatedNativeEdgeIds: [],
      deletedNativeEdgeIds: [],
      historyRecorded: true,
      saveRequested: true
    };
  });
  const host = {
    filePath: "Lifecycle.canvas",
    readonly,
    readWorkspace: () => currentWorkspace,
    stepHistory,
    commitWorkspace,
    interactionElement,
    mountLayer: () => ({} as SVGSVGElement),
    acquireToolbarMount,
    isCanvasChromeTarget: () => false,
    isNativeCanvasTarget: () => false,
    getNativeSelection: () => nativeSelection,
    clearNativeSelection,
    setNativeSelection,
    selectNativeNode,
    hitNativeNode: (
      point: { readonly x: number; readonly y: number },
      tolerance = 0
    ) => {
      const target = [...currentWorkspace.nativeNodes]
        .reverse()
        .find(
          (node) =>
            point.x >= node.bounds.x - tolerance &&
            point.x <= node.bounds.x + node.bounds.width + tolerance &&
            point.y >= node.bounds.y - tolerance &&
            point.y <= node.bounds.y + node.bounds.height + tolerance
        );
      return target ?? null;
    },
    clientToWorld: (point: { readonly x: number; readonly y: number }) => point,
    getViewportBounds: () => ({ x: 0, y: 0, width: 1_000, height: 800 }),
    getViewportState: () => ({
      x: 0,
      y: 0,
      zoom: 0
    }),
    getNativeNodeBounds: (id: string) => {
      if (!visibleNativeNodeIds.has(id)) {
        return undefined;
      }
      return currentWorkspace.nativeNodes.find((node) => node.id === id)
        ?.bounds;
    },
    observeNativeContentNodes: (listener: () => void) => {
      nativeContentNodeListener.current = listener;
      listener();
      return unsubscribeNativeContentNodes;
    },
    setPeerViewport,
    subscribe
  } as unknown as CanvasHost;

  return {
    host,
    commitWorkspace,
    surface,
    marker,
    acquireToolbarMount,
    releaseToolbarMount,
    subscribe,
    unsubscribe,
    unsubscribeNativeContentNodes,
    hostListener,
    interactionElement,
    clearNativeSelection,
    setNativeSelection,
    setPeerViewport,
    stepHistory,
    selectNativeNode,
    setVisibleNativeNodes(ids: readonly string[]) {
      visibleNativeNodeIds = new Set(ids);
      nativeContentNodeListener.current?.();
    },
    selectNative(nodeIds: readonly string[], edgeIds: readonly string[] = []) {
      nativeSelection = {
        nodeIds: [...nodeIds],
        edgeIds: [...edgeIds]
      };
      hostListener.current?.({
        source: "selection",
        host: host as unknown as CanvasHost
      });
    }
  };
}

function createTransientNativeSessionFixture() {
  let data: AdvancedHostData = {
    nodes: [
      {
        id: "node-a",
        type: "text",
        text: "Source",
        x: 0,
        y: 0,
        width: 240,
        height: 160
      },
      {
        id: "node-b",
        type: "text",
        text: "Target",
        x: 480,
        y: 0,
        width: 240,
        height: 160
      }
    ],
    edges: [],
    metadata: {
      version: ADVANCED_JSON_CANVAS_TARGET_VERSION,
      "canvas-drawing": { schema: 1, elements: [] }
    }
  };
  let edgeData = {
    id: "edge-connecting",
    fromNode: "node-a",
    toNode: "T5"
  };
  const surface = new SessionSurface();
  const canvasElement = new SessionSurface();
  const runtimeEdge = {
    id: edgeData.id,
    getData: () => cloneValue(edgeData)
  };
  const runtimeNodes = new Map(
    data.nodes.map((node) => [
      node.id as string,
      {
        id: node.id,
        getData: () =>
          cloneValue(
            data.nodes.find((candidate) => candidate.id === node.id)
          )
      }
    ])
  );
  const canvas = {
    view: { file: { path: "Transient Native.canvas" } },
    canvasEl: canvasElement as unknown as HTMLElement,
    wrapperEl: surface as unknown as HTMLElement,
    nodes: runtimeNodes,
    edges: new Map([[runtimeEdge.id, runtimeEdge]]),
    selection: new Set<{ id: unknown }>(),
    history: { current: 0, data: [cloneValue(data)] },
    readonly: false,
    getData: () => cloneValue(data),
    importData: () => undefined,
    pushHistory: () => undefined,
    requestPushHistory: { run: () => undefined },
    requestSave: () => undefined,
    posFromClient: (point: { readonly x: number; readonly y: number }) =>
      point,
    hitTestNode: () => null,
    getViewportBBox: () => ({
      minX: 0,
      minY: 0,
      maxX: 1_000,
      maxY: 800
    }),
    deselectAll() {
      this.selection.clear();
    }
  };
  const host = new AdvancedCanvasHost(
    canvas as unknown as AdvancedHostCanvas,
    data,
    readyAdvancedHostCapabilities()
  );
  const releaseToolbarMount = vi.fn();
  Object.assign(host, {
    mountLayer: () => ({} as SVGSVGElement),
    acquireToolbarMount: () => ({
      parent: surface as unknown as HTMLElement,
      placement: "left-rail" as const,
      release: releaseToolbarMount
    })
  });

  return {
    host,
    runtimeEdge,
    beginConnection() {
      canvasElement.classList.add("is-connecting");
      data = {
        ...data,
        edges: [cloneValue(edgeData)]
      };
    },
    resolveConnection() {
      edgeData = {
        id: "edge-connecting",
        fromNode: "node-a",
        toNode: "node-b"
      };
      data = {
        ...data,
        edges: [cloneValue(edgeData)]
      };
      canvasElement.classList.remove("is-connecting");
    }
  };
}

function readyAdvancedHostCapabilities(): CanvasHostCapabilities {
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
      filePath: "Transient Native.canvas"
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

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

class SessionSurface {
  readonly dataset: Record<string, string> = {};
  private readonly styles = new Map<string, string>();
  readonly style = {
    setProperty: (name: string, value: string) => {
      this.styles.set(name, value);
    },
    removeProperty: (name: string) => this.styles.delete(name),
    getPropertyValue: (name: string) => this.styles.get(name) ?? ""
  };
  readonly clientWidth = 1_000;
  readonly ownerDocument: { readonly defaultView: SessionSurface | null };
  constructor(defaultView: SessionSurface | null = null) {
    this.ownerDocument = { defaultView };
  }
  private readonly listeners = new Map<string, Set<EventListener>>();
  readonly addEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      const listeners = this.listeners.get(type) ?? new Set<EventListener>();
      if (typeof listener === "function") {
        listeners.add(listener);
      }
      this.listeners.set(type, listeners);
    }
  );
  readonly removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function") {
        this.listeners.get(type)?.delete(listener);
      }
    }
  );
  private readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    contains: (name: string) => this.classes.has(name)
  };

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  querySelectorAll(): readonly never[] {
    return [];
  }

  dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

const keyEvent = (
  key: string,
  overrides: Partial<KeyboardEvent> = {}
): KeyboardEvent =>
  ({
    key,
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides
  }) as unknown as KeyboardEvent;

function touchChord(
  surface: SessionSurface,
  pointerIds: readonly number[]
): void {
  for (const [index, pointerId] of pointerIds.entries()) {
    surface.dispatch(
      "pointerdown",
      touchPointerEvent("pointerdown", pointerId, index * 20)
    );
  }
  for (const [index, pointerId] of pointerIds.entries()) {
    surface.dispatch(
      "pointerup",
      touchPointerEvent("pointerup", pointerId, index * 20)
    );
  }
}

function touchPointerEvent(
  type: "pointerdown" | "pointerup",
  pointerId: number,
  clientX: number
): PointerEvent {
  return {
    type,
    pointerId,
    pointerType: "touch",
    clientX,
    clientY: 0,
    target: { closest: () => null }
  } as unknown as PointerEvent;
}
