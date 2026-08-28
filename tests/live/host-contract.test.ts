import { describe, expect, it, vi } from "vitest";
import {
  ADVANCED_CANVAS_TARGET_VERSION,
  ADVANCED_JSON_CANVAS_TARGET_VERSION,
  AdvancedCanvasHost,
  AdvancedCanvasHostRegistry
} from "../../src/host/advanced-canvas-host";
import type {
  CanvasHostCapabilities,
  CanvasHostError
} from "../../src/host/canvas-host";
import {
  CURRENT_DRAWING_SCHEMA,
  createEmptyDrawingDocument,
  type DrawingWorkspace
} from "../../src/core/drawing-document";
import { DEFAULT_ELEMENT_STYLE } from "../../src/core/drawing-element";
import { resolveWorkspaceBindings } from "../../src/core/resolve-bindings";

type HostCanvas = ConstructorParameters<typeof AdvancedCanvasHost>[0];
type HostData = ConstructorParameters<typeof AdvancedCanvasHost>[1];

describe("AdvancedCanvasHost contract", () => {
  it("exposes live bounds only for cards in the current native scene", () => {
    const fixture = createFixture();

    expect(fixture.host.getNativeNodeBounds("node-a")).toEqual({
      x: 0,
      y: 0,
      width: 320,
      height: 220
    });

    fixture.canvas.nodes.delete("node-a");

    expect(fixture.host.readWorkspace().nativeNodes).toContainEqual(
      expect.objectContaining({ id: "node-a" })
    );
    expect(fixture.host.getNativeNodeBounds("node-a")).toBeUndefined();
  });

  it("fails availability when native spatial hit testing is absent", () => {
    const fixture = createFixture();
    const runtimeWithoutHitTest = {
      ...fixture.canvas,
      hitTestNode: undefined
    };
    const leaf = { view: { canvas: runtimeWithoutHitTest } };
    const unavailable: CanvasHostCapabilities[] = [];
    const workspace = {
      on: () => ({}),
      offref: () => undefined,
      getLeavesOfType: () => [leaf],
      getMostRecentLeaf: () => leaf
    };
    const app = {
      workspace,
      plugins: {
        getPlugin: () => ({
          manifest: { version: "6.4.0" }
        })
      }
    } as unknown as ConstructorParameters<
      typeof AdvancedCanvasHostRegistry
    >[0];
    const registry = new AdvancedCanvasHostRegistry(app, {
      onHostUnavailable: (capabilities) => unavailable.push(capabilities)
    });

    registry.start();

    expect(registry.getHosts()).toEqual([]);
    expect(unavailable).toHaveLength(1);
    expect(unavailable[0]?.ok).toBe(false);
    expect(unavailable[0]?.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "canvas_contract_missing",
        capability: "runtime"
      })
    );
    expect(unavailable[0]?.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "advanced_canvas_version_mismatch",
        capability: "advanced-canvas.version"
      })
    );
    registry.stop();
  });

  it("commits drawing, native bounds and native edge in one history snapshot", () => {
    const fixture = createFixture();
    const before = fixture.host.readSnapshot();
    const workspace: DrawingWorkspace = {
      document: {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          {
            id: "draw:mechanism",
            type: "shape",
            shape: "rectangle",
            plane: "background",
            zIndex: 0,
            style: DEFAULT_ELEMENT_STYLE,
            geometry: {
              kind: "shape",
              bounds: { x: -40, y: -40, width: 1_000, height: 360 },
              rotation: 0,
              cornerRadius: 0
            },
            label: "Research mechanism"
          }
        ]
      },
      nativeNodes: before.workspace.nativeNodes.map((node) =>
        node.id === "node-a"
          ? {
              ...node,
              bounds: { x: 80, y: 40, width: 320, height: 220 }
            }
          : node
      ),
      nativeEdges: [
        ...before.workspace.nativeEdges,
        {
          id: "edge-agent",
          fromNode: "node-a",
          toNode: "node-b",
          label: "tests"
        }
      ]
    };

    const receipt = fixture.host.commitWorkspace(workspace, {
      expectedRevision: before.revision,
      transactionId: "contract-commit"
    });

    expect(fixture.importCount).toBe(1);
    expect(fixture.history).toHaveLength(1);
    expect(fixture.nativeHistory).toHaveLength(2);
    expect(fixture.pendingHistoryFlushCount).toBe(1);
    expect(fixture.saveArguments).toEqual([false]);
    expect(fixture.saveCount).toBe(1);
    expect(fixture.immediateSaveCount).toBe(1);
    expect(receipt).toMatchObject({
      transactionId: "contract-commit",
      previousRevision: before.revision,
      drawingChanged: true,
      nativeNodeIds: ["node-a"],
      createdNativeEdgeIds: ["edge-agent"],
      historyRecorded: true,
      saveRequested: true
    });

    const persisted = fixture.currentData();
    expect(persisted.nodes[0]).toMatchObject({
      id: "node-a",
      type: "file",
      file: "Notes/Hypothesis.md",
      customNodeField: { retained: true },
      x: 80,
      y: 40,
      width: 320,
      height: 220
    });
    expect(persisted.metadata).toMatchObject({
      version: ADVANCED_JSON_CANVAS_TARGET_VERSION,
      frontmatter: { cssclasses: ["research"] },
      unrelatedMetadata: { retained: true }
    });
    expect(persisted.edges).toContainEqual(
      expect.objectContaining({
        id: "edge-agent",
        fromNode: "node-a",
        fromSide: "right",
        toNode: "node-b",
        toSide: "left",
        toEnd: "arrow",
        label: "tests"
      })
    );
    expect(
      (persisted.metadata["canvas-drawing"] as { elements: unknown[] })
        .elements
    ).toHaveLength(1);
    expect(persisted.metadata["canvas-drawing"]).toMatchObject({
      futureEnvelope: { retained: true }
    });

    const after = fixture.host.readSnapshot();
    expect(after.revision).toBe(receipt.revision);

    fixture.undo();
    const undone = fixture.host.readSnapshot();
    expect(undone.revision).toBe(before.revision);
    expect(undone.workspace.document.elements).toHaveLength(0);
    expect(undone.workspace.nativeNodes[0]?.bounds).toMatchObject({
      x: 0,
      y: 0
    });

    fixture.redo();
    const redone = fixture.host.readSnapshot();
    expect(redone.revision).toBe(receipt.revision);
    expect(redone.workspace.document.elements).toHaveLength(1);
    expect(redone.workspace.nativeNodes[0]?.bounds).toMatchObject({
      x: 80,
      y: 40
    });
  });

  it("steps the one native Canvas history used by controls and persistence", () => {
    const fixture = createFixture();
    const before = fixture.host.readSnapshot();
    const moved: DrawingWorkspace = {
      ...before.workspace,
      nativeNodes: before.workspace.nativeNodes.map((node) => ({
        ...node,
        bounds: { ...node.bounds, x: node.bounds.x + 40 }
      }))
    };
    const receipt = fixture.host.commitWorkspace(moved, {
      expectedRevision: before.revision
    });

    expect(fixture.host.stepHistory("undo")).toBe(true);
    expect(fixture.host.readSnapshot().revision).toBe(before.revision);
    expect(fixture.host.stepHistory("undo")).toBe(false);

    fixture.canvas.readonly = true;
    expect(fixture.host.stepHistory("redo")).toBe(false);
    fixture.canvas.readonly = false;
    expect(fixture.host.stepHistory("redo")).toBe(true);
    expect(fixture.host.readSnapshot().revision).toBe(receipt.revision);
    expect(fixture.host.stepHistory("redo")).toBe(false);
  });

  it("flushes a native gesture only after Canvas marks it settled", async () => {
    const fixture = createFixture();

    fixture.canvas.isDragging = true;
    fixture.host.handleNativeChanged();
    await flushMicrotasks();

    expect(fixture.immediateSaveCount).toBe(0);

    fixture.canvas.isDragging = false;
    fixture.host.handleNativeGestureSettled();
    await flushMicrotasks();

    expect(fixture.saveArguments).toEqual([false]);
    expect(fixture.immediateSaveCount).toBe(1);
  });

  it("projects peer card movement without history, then records one native commit", async () => {
    const fixture = createFixture();
    const sources: string[] = [];
    fixture.host.subscribe((event) => sources.push(event.source));
    const root = new HostElement("div", "canvas-node");
    const runtime = {
      id: "node-a",
      zIndex: 0,
      nodeEl: root as unknown as HTMLElement,
      initialized: true,
      destroyed: false,
      x: 0,
      y: 0,
      width: 320,
      height: 220,
      color: "",
      aspectRatio: 320 / 220,
      get rect() {
        return {
          x: runtime.x,
          y: runtime.y,
          width: runtime.width,
          height: runtime.height
        };
      },
      get isAttached() {
        return true;
      },
      getData: () => fixture.currentData().nodes.find(
        (node) => node.id === "node-a"
      ),
      moveAndResize: vi.fn((bounds: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => {
        runtime.x = bounds.x;
        runtime.y = bounds.y;
        runtime.width = bounds.width;
        runtime.height = bounds.height;
        const data = fixture.currentData();
        data.nodes = data.nodes.map((node) =>
          node.id === "node-a"
            ? { ...node, ...bounds }
            : node
        );
        fixture.setRuntimeData(data);
        fixture.host.handleNativeChanged();
      }),
      render: vi.fn()
    };
    fixture.canvas.nodes.set("node-a", runtime);
    const finalBounds = { x: 180, y: 90, width: 360, height: 240 };

    fixture.host.setPeerNativePreview([{
      id: "node-a",
      bounds: { x: 80, y: 40, width: 340, height: 230 }
    }]);
    await flushMicrotasks();

    expect(fixture.currentData().nodes[0]).toMatchObject({
      x: 80,
      y: 40,
      width: 340,
      height: 230
    });
    expect(fixture.history).toHaveLength(0);
    expect(fixture.saveCount).toBe(0);
    expect(sources).toEqual([]);

    const receipt = fixture.host.commitPeerNativeBounds([{
      id: "node-a",
      bounds: finalBounds
    }], { transactionId: "peer:native:proof" });
    await flushMicrotasks();

    expect(runtime.moveAndResize).toHaveBeenCalledTimes(2);
    expect(fixture.currentData().nodes[0]).toMatchObject(finalBounds);
    expect(fixture.history).toHaveLength(1);
    expect(fixture.saveArguments).toEqual([false]);
    expect(receipt).toMatchObject({
      transactionId: "peer:native:proof",
      nativeNodeIds: ["node-a"],
      historyRecorded: true,
      saveRequested: true
    });
    expect(sources).toEqual(["committed"]);
  });

  it("applies peer camera and selection without publishing an echo", async () => {
    const fixture = createFixture();
    const sources: string[] = [];
    fixture.host.subscribe((event) => sources.push(event.source));

    fixture.host.setPeerViewport({
      x: -140,
      y: 80,
      zoom: -0.75
    });
    fixture.host.setNativeSelection({ nodeIds: ["node-a"], edgeIds: [] });
    fixture.host.emitChange("selection");
    await flushMicrotasks();

    expect(fixture.host.getViewportState()).toMatchObject({
      x: -140,
      y: 80,
      zoom: -0.75
    });
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: ["node-a"],
      edgeIds: []
    });
    expect(sources).toEqual([]);

    fixture.canvas.x = -100;
    fixture.host.handleViewportChanged();
    fixture.canvas.selection.clear();
    const nodeB = fixture.canvas.nodes.get("node-b");
    if (nodeB === undefined) {
      throw new Error("fixture node-b is missing");
    }
    fixture.canvas.selection.add(nodeB);
    fixture.host.emitChange("selection");
    await flushMicrotasks();

    expect(sources).toEqual(["selection", "viewport"]);
  });

  it("opens the exact persisted revision for an external agent", async () => {
    const fixture = createFixture();

    await expect(fixture.host.prepareExternalFileAccess()).resolves.toMatchObject({
      filePath: "Canvas Drawing Lab.canvas",
      revision: fixture.host.readSnapshot().revision
    });
    expect(fixture.pendingHistoryFlushCount).toBe(1);
    expect(fixture.saveArguments).toEqual([false]);
  });

  it("adopts one externally loaded file version as one undoable native snapshot", async () => {
    const fixture = createFixture();
    const sources: string[] = [];
    fixture.host.subscribe((event) => sources.push(event.source));
    const external = fixture.currentData();
    external.nodes.push({
      id: "node-agent",
      type: "text",
      text: "Agent-authored card",
      x: 960,
      y: 40,
      width: 320,
      height: 220,
      "canvas-drawing": {
        schema: CURRENT_DRAWING_SCHEMA,
        owner: "node-agent",
        elements: [
          {
            id: "draw:agent-child",
            type: "shape",
            shape: "ellipse",
            plane: "foreground",
            zIndex: 0,
            container: { kind: "native", id: "node-agent" },
            style: DEFAULT_ELEMENT_STYLE,
            geometry: {
              kind: "shape",
              bounds: { x: 32, y: 48, width: 140, height: 90 },
              rotation: 0,
              innerRadius: 0.5,
              rings: 2
            }
          }
        ]
      }
    });
    external.edges.push({
      id: "edge-agent-file",
      fromNode: "node-b",
      fromSide: "right",
      toNode: "node-agent",
      toSide: "left",
      toEnd: "arrow"
    });

    fixture.canvas.importData(external);
    await flushMicrotasks();

    expect(fixture.history).toHaveLength(1);
    expect(fixture.nativeHistory).toHaveLength(2);
    expect(fixture.pendingHistoryFlushCount).toBe(1);
    expect(fixture.saveCount).toBe(0);
    expect(sources).toEqual(["loaded"]);
    const loadedWorkspace = fixture.host.readWorkspace();
    expect(
      loadedWorkspace.nativeNodes.some(
        (node) =>
          node.id === "node-agent" && node.text === "Agent-authored card"
      )
    ).toBe(true);
    expect(
      loadedWorkspace.nativeEdges.some(
        (edge) => edge.id === "edge-agent-file"
      )
    ).toBe(true);
    expect(
      loadedWorkspace.document.elements.some(
        (element) =>
          element.id === "draw:agent-child" &&
          element.type !== "opaque" &&
          element.container?.id === "node-agent"
      )
    ).toBe(true);

    fixture.undo();
    await flushMicrotasks();

    expect(fixture.nativeHistory).toHaveLength(2);
    expect(fixture.host.readWorkspace().nativeNodes).not.toContainEqual(
      expect.objectContaining({ id: "node-agent" })
    );
    expect(fixture.host.readWorkspace().document.elements).not.toContainEqual(
      expect.objectContaining({ id: "draw:agent-child" })
    );
  });

  it("treats transient undefined Canvas fields as absent when comparing loaded versions", async () => {
    const fixture = createFixture();
    Object.assign(fixture.nativeHistory[0]?.nodes[0] ?? {}, {
      collapsed: undefined,
      subpath: undefined
    });

    fixture.canvas.importData(fixture.currentData());
    await flushMicrotasks();

    expect(fixture.history).toEqual([]);
    expect(fixture.nativeHistory).toHaveLength(1);
  });

  it("creates, updates and deletes native text cards atomically", () => {
    const fixture = createFixture();
    const before = fixture.host.readSnapshot();
    const created: DrawingWorkspace = {
      ...before.workspace,
      nativeNodes: [
        ...before.workspace.nativeNodes,
        {
          id: "note-question",
          type: "text",
          text: "Research question",
          bounds: { x: 720, y: 40, width: 300, height: 120 }
        }
      ]
    };

    const createReceipt = fixture.host.commitWorkspace(created, {
      expectedRevision: before.revision,
      transactionId: "native-text-create"
    });
    expect(createReceipt.nativeNodeIds).toEqual(["note-question"]);
    expect(fixture.currentData().nodes).toContainEqual(
      expect.objectContaining({
        id: "note-question",
        type: "text",
        text: "Research question",
        x: 720,
        y: 40,
        width: 300,
        height: 120
      })
    );
    expect(fixture.history).toHaveLength(1);

    const createdSnapshot = fixture.host.readSnapshot();
    const updated: DrawingWorkspace = {
      ...createdSnapshot.workspace,
      nativeNodes: createdSnapshot.workspace.nativeNodes.map((node) =>
        node.id === "note-question"
          ? { ...node, text: "Changed question" }
          : node
      )
    };
    fixture.host.commitWorkspace(updated, {
      expectedRevision: createdSnapshot.revision,
      transactionId: "native-text-update"
    });
    expect(fixture.currentData().nodes).toContainEqual(
      expect.objectContaining({
        id: "note-question",
        text: "Changed question"
      })
    );

    const updatedSnapshot = fixture.host.readSnapshot();
    fixture.host.commitWorkspace({
      ...updatedSnapshot.workspace,
      nativeNodes: updatedSnapshot.workspace.nativeNodes.filter(
        (node) => node.id !== "note-question"
      ),
      document: { schema: 1, elements: [] }
    }, {
      expectedRevision: updatedSnapshot.revision,
      transactionId: "native-text-delete"
    });
    expect(fixture.currentData().nodes).not.toContainEqual(
      expect.objectContaining({ id: "note-question" })
    );
    expect(fixture.history).toHaveLength(3);
  });

  it("lets native cards carry, clone and delete their drawing children", () => {
    const fixture = createFixture();
    const before = fixture.host.readSnapshot();
    fixture.host.commitWorkspace(
      {
        ...before.workspace,
        document: {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [
            {
              id: "draw:inside-a",
              type: "shape",
              shape: "rectangle",
              plane: "foreground",
              zIndex: 0,
              style: DEFAULT_ELEMENT_STYLE,
              container: { kind: "native", id: "node-a" },
              geometry: {
                kind: "shape",
                bounds: { x: 24, y: 36, width: 120, height: 80 },
                rotation: 0,
                cornerRadius: 0
              }
            }
          ]
        }
      },
      {
        expectedRevision: before.revision,
        transactionId: "native-card-child"
      }
    );

    const stored = fixture.currentData();
    expect(stored.metadata).toHaveProperty("canvas-drawing.elements", []);
    const storedBlock = stored.nodes.find((node) => node.id === "node-a")?.[
      "canvas-drawing"
    ] as {
      schema: number;
      owner: string;
      elements: readonly {
        id: string;
        geometry: { bounds: unknown };
      }[];
    };
    expect(storedBlock.schema).toBe(CURRENT_DRAWING_SCHEMA);
    expect(storedBlock.owner).toBe("node-a");
    expect(storedBlock.elements).toHaveLength(1);
    expect(storedBlock.elements[0]).toMatchObject({
      id: "draw:inside-a",
      container: { kind: "native", id: "node-a" },
      geometry: {
        bounds: { x: 24, y: 36, width: 120, height: 80 }
      }
    });
    fixture.host.readSnapshot();

    const sourceNode = stored.nodes.find((node) => node.id === "node-a");
    if (sourceNode === undefined) {
      throw new Error("Expected persisted source card");
    }
    const duplicated = clone(stored);
    duplicated.nodes.push({
      ...clone(sourceNode),
      id: "node-copy",
      x: 900
    });
    fixture.setRuntimeData(duplicated);
    fixture.host.handleNativeChanged();

    const copiedWorkspace = fixture.host.readWorkspace();
    const sourceChildren = copiedWorkspace.document.elements.filter(
      (element) =>
        element.type !== "opaque" && element.container?.id === "node-a"
    );
    const copiedChildren = copiedWorkspace.document.elements.filter(
      (element) =>
        element.type !== "opaque" && element.container?.id === "node-copy"
    );
    expect(sourceChildren.map((element) => element.id)).toEqual([
      "draw:inside-a"
    ]);
    expect(copiedChildren).toHaveLength(1);
    expect(copiedChildren[0]?.id).not.toBe("draw:inside-a");

    const requestedClone = clone(duplicated);
    fixture.host.handleDataRequested(requestedClone);
    expect(
      requestedClone.nodes.find((node) => node.id === "node-copy")
    ).toHaveProperty("canvas-drawing", {
      schema: CURRENT_DRAWING_SCHEMA,
      owner: "node-copy",
      elements: [
        expect.objectContaining({ id: copiedChildren[0]?.id })
      ]
    });

    const withoutSource = clone(duplicated);
    withoutSource.nodes = withoutSource.nodes.filter(
      (node) => node.id !== "node-a"
    );
    withoutSource.edges = withoutSource.edges.filter(
      (edge) => edge.fromNode !== "node-a" && edge.toNode !== "node-a"
    );
    fixture.setRuntimeData(withoutSource);
    fixture.host.handleNativeChanged();
    const afterNativeDelete = fixture.host.readWorkspace();
    expect(afterNativeDelete.document.elements).toHaveLength(1);
    expect(afterNativeDelete.document.elements[0]).toMatchObject({
      id: copiedChildren[0]?.id,
      container: { kind: "native", id: "node-copy" }
    });
  });

  it("keeps consecutive commits coherent while native getData lags an accepted import", () => {
    const fixture = createFixture();
    const nativeGetData = fixture.canvas.getData.bind(fixture.canvas);
    const nativeImportData = fixture.canvas.importData.bind(fixture.canvas);
    let laggedData: HostData | null = null;
    let laggedReads = 0;

    fixture.canvas.getData = () => {
      if (laggedData !== null && laggedReads > 0) {
        laggedReads -= 1;
        return clone(laggedData);
      }
      return nativeGetData();
    };
    fixture.canvas.importData = (next: HostData) => {
      laggedData = nativeGetData();
      nativeImportData(next);
      laggedReads = 4;
    };

    const before = fixture.host.readSnapshot();
    fixture.host.commitWorkspace({
      ...before.workspace,
      nativeNodes: [
        ...before.workspace.nativeNodes,
        {
          id: "note-question",
          type: "text",
          text: "Research question",
          bounds: { x: 720, y: 40, width: 300, height: 120 }
        }
      ]
    }, {
      expectedRevision: before.revision,
      transactionId: "native-import-first"
    });

    const afterFirst = fixture.host.readSnapshot();
    expect(afterFirst.workspace.nativeNodes.map((node) => node.id)).toContain(
      "note-question"
    );
    fixture.host.commitWorkspace({
      ...afterFirst.workspace,
      nativeNodes: [
        ...afterFirst.workspace.nativeNodes,
        {
          id: "note-evidence",
          type: "text",
          text: "Evidence",
          bounds: { x: 1_100, y: 40, width: 300, height: 120 }
        }
      ]
    }, {
      expectedRevision: afterFirst.revision,
      transactionId: "native-import-second"
    });

    const afterSecond = fixture.host.readSnapshot();
    expect(afterSecond.workspace.nativeNodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["note-question", "note-evidence"])
    );
    expect(fixture.currentData().nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["note-question", "note-evidence"])
    );
    expect(fixture.history).toHaveLength(2);
  });

  it("waits through incomplete native import envelopes without publishing stale state", async () => {
    const fixture = createFixture();
    const nativeGetData = fixture.canvas.getData.bind(fixture.canvas);
    const sources: string[] = [];
    fixture.host.subscribe((event) => {
      sources.push(event.source);
    });

    fixture.canvas.getData = () =>
      ({ nodes: [], edges: [] }) as unknown as HostData;
    expect(() => fixture.host.handleNativeChanged()).not.toThrow();
    await flushMicrotasks();
    expect(sources).toEqual([]);

    fixture.canvas.getData = nativeGetData;
    fixture.host.handleNativeChanged();
    await flushMicrotasks();
    expect(sources).toEqual(["native"]);
  });

  it("rejects stale and readonly commits without importing or saving", () => {
    const fixture = createFixture();
    const snapshot = fixture.host.readSnapshot();

    expect(() =>
      fixture.host.commitWorkspace(snapshot.workspace, {
        expectedRevision: "fnv1a64:stale"
      })
    ).toThrow(
      expect.objectContaining<Partial<CanvasHostError>>({
        code: "stale_revision"
      })
    );

    fixture.canvas.readonly = true;
    expect(() =>
      fixture.host.commitDrawing(createEmptyDrawingDocument())
    ).toThrow(
      expect.objectContaining<Partial<CanvasHostError>>({
        code: "readonly"
      })
    );
    expect(fixture.importCount).toBe(0);
    expect(fixture.history).toHaveLength(0);
    expect(fixture.saveCount).toBe(0);
  });

  it("does not materialize inferred sides on an untouched native edge", () => {
    const initial = createInitialData();
    const edge = initial.edges[0];
    if (edge === undefined) {
      throw new Error("Expected native edge fixture.");
    }
    delete edge.fromSide;
    delete edge.toSide;
    const fixture = createFixture(initial);
    const before = fixture.host.readSnapshot();

    fixture.host.commitDrawing({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        {
          id: "draw:annotation",
          type: "shape",
          shape: "rectangle",
          plane: "foreground",
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE,
          geometry: {
            kind: "shape",
            bounds: { x: 20, y: 20, width: 120, height: 80 },
            rotation: 0,
            cornerRadius: 0
          }
        }
      ]
    }, {
      expectedRevision: before.revision,
      transactionId: "drawing-only"
    });

    expect(fixture.currentData().edges[0]).toEqual(edge);
  });

  it("keeps drawing metadata sparse until drawing state actually changes", () => {
    const initial = createInitialData();
    delete initial.metadata["canvas-drawing"];
    const fixture = createFixture(initial);
    const before = fixture.host.readSnapshot();

    expect(before.workspace.document).toEqual(createEmptyDrawingDocument());
    expect(fixture.canvas.getData()).not.toHaveProperty(
      "metadata.canvas-drawing"
    );

    fixture.host.commitWorkspace(
      {
        ...before.workspace,
        nativeNodes: before.workspace.nativeNodes.map((node) =>
          node.id === "node-a"
            ? {
                ...node,
                bounds: { ...node.bounds, x: node.bounds.x + 40 }
              }
            : node
        )
      },
      {
        expectedRevision: before.revision,
        transactionId: "native-only"
      }
    );
    expect(fixture.currentData()).not.toHaveProperty(
      "metadata.canvas-drawing"
    );

    const nativeRevision = fixture.host.readSnapshot().revision;
    fixture.host.commitDrawing(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          {
            id: "draw:first",
            type: "shape",
            shape: "rectangle",
            plane: "foreground",
            zIndex: 0,
            style: DEFAULT_ELEMENT_STYLE,
            geometry: {
              kind: "shape",
              bounds: { x: 20, y: 20, width: 120, height: 80 },
              rotation: 0,
              cornerRadius: 0
            }
          }
        ]
      },
      {
        expectedRevision: nativeRevision,
        transactionId: "first-drawing"
      }
    );
    expect(fixture.currentData()).toHaveProperty(
      "metadata.canvas-drawing.elements",
      [expect.objectContaining({ id: "draw:first" })]
    );

    fixture.undo();
    expect(fixture.canvas.getData()).not.toHaveProperty(
      "metadata.canvas-drawing"
    );

    fixture.redo();
    expect(fixture.canvas.getData()).toHaveProperty(
      "metadata.canvas-drawing.elements",
      [expect.objectContaining({ id: "draw:first" })]
    );
  });

  it("preserves undecodable drawing metadata and fails closed", () => {
    const invalid = createInitialData();
    invalid.metadata["canvas-drawing"] = {
      schema: 999,
      elements: [{ id: "future", type: "future-element" }]
    };
    const fixture = createFixture(invalid);

    expect(fixture.host.getCapabilities()).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ code: "drawing_decode_failed" })
      ]
    });
    expect(() => fixture.host.readWorkspace()).toThrow(
      expect.objectContaining<Partial<CanvasHostError>>({
        code: "host_unavailable"
      })
    );

    const requested = fixture.currentData();
    fixture.host.handleDataRequested(requested);
    expect(requested.metadata["canvas-drawing"]).toEqual({
      schema: 999,
      elements: [{ id: "future", type: "future-element" }]
    });
    expect(fixture.importCount).toBe(0);
    expect(fixture.saveCount).toBe(0);
  });

  it("keeps passive native saves from migrating the global drawing block", () => {
    const initial = createInitialData();
    initial.metadata["canvas-drawing"] = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        {
          id: "draw:legacy-bend",
          type: "connector",
          routing: "straight",
          plane: "foreground",
          zIndex: 0,
          style: { ...DEFAULT_ELEMENT_STYLE, markerEnd: "arrow" },
          geometry: {
            kind: "connector",
            start: { point: { x: 40, y: 60 } },
            end: { point: { x: 360, y: 160 } },
            waypoints: [],
            bend: 35
          }
        }
      ]
    };
    const fixture = createFixture(initial);

    const decoded = fixture.host.readWorkspace().document.elements[0];
    expect(decoded).toMatchObject({
      id: "draw:legacy-bend",
      geometry: {
        curve: {
          kind: "multiscale",
          controls: [{ level: 1, index: 1, amplitude: 35 }]
        }
      }
    });

    const passivelyRequested = fixture.canvas.getData() as HostData;
    expect(passivelyRequested).toHaveProperty(
      "metadata.canvas-drawing.elements.0.geometry.bend",
      35
    );
    expect(passivelyRequested).not.toHaveProperty(
      "metadata.canvas-drawing.elements.0.geometry.curve"
    );
    expect(fixture.importCount).toBe(0);
    expect(fixture.saveCount).toBe(0);

    const beforeNative = fixture.host.readSnapshot();
    fixture.host.commitWorkspace(
      {
        ...beforeNative.workspace,
        nativeNodes: beforeNative.workspace.nativeNodes.map((node) =>
          node.id === "node-a"
            ? {
                ...node,
                bounds: { ...node.bounds, x: node.bounds.x + 8 }
              }
            : node
        )
      },
      {
        expectedRevision: beforeNative.revision,
        transactionId: "native-only-with-legacy-global"
      }
    );
    expect(fixture.currentData()).toHaveProperty(
      "metadata.canvas-drawing.elements.0.geometry.bend",
      35
    );

    const beforeDrawing = fixture.host.readSnapshot();
    fixture.host.commitWorkspace(
      {
        ...beforeDrawing.workspace,
        document: {
          ...beforeDrawing.workspace.document,
          elements: beforeDrawing.workspace.document.elements.map((element) =>
            element.id === "draw:legacy-bend"
              ? { ...element, zIndex: element.zIndex + 1 }
              : element
          )
        }
      },
      {
        expectedRevision: beforeDrawing.revision,
        transactionId: "canonicalize-on-drawing-commit"
      }
    );
    const committed = fixture.currentData();
    expect(committed).not.toHaveProperty(
      "metadata.canvas-drawing.elements.0.geometry.bend"
    );
    expect(committed).toHaveProperty(
      "metadata.canvas-drawing.elements.0.geometry.curve.controls",
      [{ level: 1, index: 1, amplitude: 35 }]
    );
  });

  it("keeps a visual binding detached through native deletion and resolves it after restore", () => {
    const initial = createInitialData();
    initial.metadata["canvas-drawing"] = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        {
          id: "draw:sticky-arrow",
          type: "connector",
          routing: "straight",
          plane: "foreground",
          zIndex: 0,
          style: { ...DEFAULT_ELEMENT_STYLE, markerEnd: "arrow" },
          geometry: {
            kind: "connector",
            start: {
              point: { x: 333, y: 444 },
              binding: {
                target: { kind: "native", id: "node-a" },
                anchor: "right"
              }
            },
            end: {
              point: { x: 560, y: 110 },
              binding: {
                target: { kind: "native", id: "node-b" },
                anchor: "left"
              }
            },
            waypoints: []
          }
        }
      ]
    };
    const fixture = createFixture(initial);
    const deleted = fixture.currentData();
    deleted.nodes = deleted.nodes.filter((node) => node.id !== "node-a");
    deleted.edges = deleted.edges.filter(
      (edge) => edge.fromNode !== "node-a" && edge.toNode !== "node-a"
    );

    fixture.canvas.importData(deleted);
    const detached = fixture.host.readSnapshot();
    const detachedArrow = detached.workspace.document.elements[0];
    expect(detached.workspace.nativeNodes.map((node) => node.id)).toEqual([
      "node-b"
    ]);
    expect(detachedArrow?.type).toBe("connector");
    if (detachedArrow?.type !== "connector") {
      throw new Error("Expected detached connector");
    }
    expect(detachedArrow.geometry.start).toEqual({
      point: { x: 333, y: 444 },
      binding: {
        target: { kind: "native", id: "node-a" },
        anchor: "right"
      }
    });
    expect(fixture.host.getCapabilities().ok).toBe(true);

    fixture.canvas.importData(initial);
    const restored = fixture.host.readSnapshot();
    const resolved = resolveWorkspaceBindings(restored.workspace);
    const restoredArrow = resolved.elements[0];
    if (restoredArrow?.type !== "connector") {
      throw new Error("Expected restored connector");
    }
    expect(restoredArrow.geometry.start).toEqual({
      ...detachedArrow.geometry.start,
      point: { x: 320, y: 110 }
    });
  });

  it("delegates coordinates and coalesces viewport changes to one frame", async () => {
    const fixture = createFixture();
    const sources: string[] = [];
    fixture.host.subscribe((event) => {
      sources.push(event.source);
    });
    expect(fixture.host.clientToWorld({ x: 25, y: 40 })).toEqual({
      x: 125,
      y: 240
    });
    expect(fixture.host.getViewportBounds()).toEqual({
      x: -100,
      y: -200,
      width: 1_000,
      height: 800
    });

    fixture.notifyViewportDomMutation();
    fixture.notifyViewportDomMutation();
    await Promise.resolve();
    expect(sources).toEqual(["viewport"]);
  });

  it("releases native selection through the Canvas owner", () => {
    const fixture = createFixture();
    const node = fixture.canvas.nodes.get("node-a");
    if (node === undefined) {
      throw new Error("Expected native node fixture.");
    }
    fixture.canvas.selection.add(node);

    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: ["node-a"],
      edgeIds: []
    });

    fixture.host.clearNativeSelection();

    expect(fixture.canvas.selection.size).toBe(0);
    expect(fixture.host.getNativeSelection()).toEqual({
      nodeIds: [],
      edgeIds: []
    });
  });

  it("leases one view-local left rail without touching native Canvas actions", () => {
    const fixture = createFixture();
    const cardMenu = fixture.cardMenu;
    const firstAction = fixture.nativeActions[0];
    if (cardMenu === null || firstAction === undefined) {
      throw new Error("Expected native card-menu fixture.");
    }
    const originalActions = [...cardMenu.children];
    const originalCanvasChildren = [...fixture.wrapper.children];
    let clicks = 0;
    firstAction.addEventListener("click", () => {
      clicks += 1;
    });

    const first = fixture.host.acquireToolbarMount();
    const second = fixture.host.acquireToolbarMount();

    expect(first.parent).toBe(fixture.wrapper as unknown as HTMLElement);
    expect(first.placement).toBe("left-rail");
    expect(second.parent).toBe(first.parent);
    expect(cardMenu.children).toEqual(originalActions);
    expect(fixture.wrapper.children).toEqual(originalCanvasChildren);
    firstAction.dispatchEvent(new Event("click"));
    expect(clicks).toBe(1);

    first.release();
    second.release();
    expect(cardMenu.children).toEqual(originalActions);
    expect(fixture.wrapper.children).toEqual(originalCanvasChildren);
    firstAction.dispatchEvent(new Event("click"));
    expect(clicks).toBe(2);
  });

  it("keeps the left rail mount stable without a card menu and across dispose", () => {
    const local = createFixture();
    delete (local.canvas as { cardMenuEl?: HTMLElement }).cardMenuEl;
    const localRail = local.host.acquireToolbarMount();
    expect(localRail).toMatchObject({
      parent: local.wrapper as unknown as HTMLElement,
      placement: "left-rail"
    });
    localRail.release();

    const fallback = createFixture(createInitialData(), {
      nativeDock: false
    });
    const rail = fallback.host.acquireToolbarMount();
    expect(rail).toMatchObject({
      parent: fallback.wrapper as unknown as HTMLElement,
      placement: "left-rail"
    });
    rail.release();

    const native = createFixture();
    const mount = native.host.acquireToolbarMount();
    native.host.dispose();
    expect(() => mount.release()).not.toThrow();
  });

  it("classifies native bottom and right chrome without exposing its selectors", () => {
    const fixture = createFixture();
    const action = fixture.nativeActions[0];
    const control = fixture.nativeControls[0];
    if (action === undefined || control === undefined) {
      throw new Error("Expected native Canvas chrome fixture.");
    }

    expect(
      fixture.host.isCanvasChromeTarget(action as unknown as EventTarget)
    ).toBe(true);
    expect(
      fixture.host.isCanvasChromeTarget(control as unknown as EventTarget)
    ).toBe(true);
    expect(
      fixture.host.isCanvasChromeTarget(
        fixture.wrapper as unknown as EventTarget
      )
    ).toBe(false);
    expect(
      fixture.host.isCanvasChromeTarget(
        fixture.canvasElement as unknown as EventTarget
      )
    ).toBe(false);
    expect(fixture.host.isCanvasChromeTarget(null)).toBe(false);
  });

  it("classifies native node and semantic-edge DOM through the host boundary", () => {
    const fixture = createFixture();
    const nodeRoot = new HostElement("div", "canvas-node");
    const nodePort = new HostElement("div", "canvas-node-port");
    const nodeLabel = new HostElement("div", "canvas-node-label");
    nodeRoot.append(nodePort);
    const edgeRoot = new HostElement("g");
    const edgePath = new HostElement("path", "canvas-interaction-path");
    const edgeLabel = new HostElement("div", "canvas-path-label-wrapper");
    const interactionLayer = new HostElement(
      "div",
      "canvas-node-interaction-layer"
    );
    const resizeControl = new HostElement("div", "canvas-node-resizer");
    edgeRoot.append(edgePath);
    interactionLayer.append(resizeControl);
    fixture.canvasElement.append(interactionLayer);
    (
      fixture.canvas as unknown as {
        nodeInteractionLayer: {
          interactionEl: HTMLElement;
          target: unknown;
        };
      }
    ).nodeInteractionLayer = {
      interactionEl: interactionLayer as unknown as HTMLElement,
      target: fixture.canvas.nodes.get("node-a") ?? null
    };

    Object.assign(fixture.canvas.nodes.get("node-a") ?? {}, {
      nodeEl: nodeRoot as unknown as Element,
      labelEl: nodeLabel as unknown as Element
    });
    (
      fixture.canvas.edges as unknown as Map<
        string,
        {
          id: string;
          lineGroupEl: Element;
          labelElement: { wrapperEl: Element };
        }
      >
    ).set("edge-existing", {
      id: "edge-existing",
      lineGroupEl: edgeRoot as unknown as Element,
      labelElement: {
        wrapperEl: edgeLabel as unknown as Element
      }
    });

    expect(
      fixture.host.isNativeCanvasTarget(
        nodePort as unknown as EventTarget
      )
    ).toBe(true);
    expect(
      fixture.host.isNativeCanvasTarget(
        nodeLabel as unknown as EventTarget
      )
    ).toBe(true);
    expect(
      fixture.host.isNativeCanvasTarget(
        edgePath as unknown as EventTarget
      )
    ).toBe(true);
    expect(
      fixture.host.isNativeCanvasTarget(
        edgeLabel as unknown as EventTarget
      )
    ).toBe(true);
    expect(
      fixture.host.isNativeCanvasTarget(
        resizeControl as unknown as EventTarget
      )
    ).toBe(true);
    expect(
      fixture.host.isNativeCanvasTarget(
        fixture.canvasElement as unknown as EventTarget
      )
    ).toBe(false);
    expect(fixture.host.isNativeCanvasTarget(null)).toBe(false);
  });

  it("projects and observes native content nodes without exposing runtime objects", async () => {
    const fixture = createFixture();
    const snapshots: string[][] = [];
    const stop = fixture.host.observeNativeContentNodes((nodes) => {
      snapshots.push(
        nodes.map(
          (node) =>
            `${node.id}:${
              node.type === "file" ? node.file : node.text
            }:${String(node.bounds.width)}`
        )
      );
    });

    const initial = fixture.host.listNativeContentNodes();
    expect(initial).toEqual([
      {
        id: "node-a",
        type: "file",
        bounds: { x: 0, y: 0, width: 320, height: 220 },
        file: "Notes/Hypothesis.md"
      },
      {
        id: "node-b",
        type: "file",
        bounds: { x: 560, y: 0, width: 320, height: 220 },
        file: "Notes/Mechanism.md"
      }
    ]);
    expect(Object.isFrozen(initial)).toBe(true);
    expect(Object.isFrozen(initial[0]?.bounds)).toBe(true);
    const rawNode = fixture.host.readNativeNodeData("node-a");
    expect(rawNode).toMatchObject({
      id: "node-a",
      customNodeField: { retained: true }
    });
    if (rawNode !== null) {
      (rawNode.customNodeField as { retained: boolean }).retained = false;
    }
    expect(fixture.host.readNativeNodeData("node-a")).toMatchObject({
      customNodeField: { retained: true }
    });
    const getData = fixture.canvas.getData.bind(fixture.canvas);
    fixture.canvas.getData = () => {
      throw new Error("transient canvas data");
    };
    expect(fixture.host.readNativeNodeData("node-a")).toMatchObject({
      id: "node-a",
      customNodeField: { retained: true }
    });
    fixture.canvas.getData = getData;

    const changed = fixture.currentData();
    changed.nodes = [
      {
        ...changed.nodes[0],
        file: "Research/Hypothesis.ipynb",
        width: 720
      },
      {
        id: "text-node",
        type: "text",
        text: "Not a file",
        x: 0,
        y: 400,
        width: 240,
        height: 120
      },
      {
        id: "group-context",
        type: "group",
        label: "Causal chain",
        x: -40,
        y: -40,
        width: 920,
        height: 300,
        futureGroupField: { retained: true }
      }
    ];
    fixture.setRuntimeData(changed);
    fixture.host.handleNativeChanged();
    await flushMicrotasks();

    expect(fixture.host.listNativeContentNodes()).toEqual([
      {
        id: "node-a",
        type: "file",
        bounds: { x: 0, y: 0, width: 720, height: 220 },
        file: "Research/Hypothesis.ipynb"
      },
      {
        id: "text-node",
        type: "text",
        bounds: { x: 0, y: 400, width: 240, height: 120 },
        text: "Not a file"
      }
    ]);
    expect(fixture.host.readNativeNodeData("group-context")).toMatchObject({
      id: "group-context",
      type: "group",
      label: "Causal chain",
      futureGroupField: { retained: true }
    });
    expect(snapshots).toEqual([
      [
        "node-a:Notes/Hypothesis.md:320",
        "node-b:Notes/Mechanism.md:320"
      ],
      [
        "node-a:Research/Hypothesis.ipynb:720",
        "text-node:Not a file:240"
      ]
    ]);

    fixture.host.handleNativeChanged();
    await flushMicrotasks();
    expect(snapshots).toHaveLength(2);

    const loaded = fixture.currentData();
    loaded.nodes.push({
      id: "node-loaded",
      type: "file",
      file: "Research/Loaded.ipynb",
      x: 800,
      y: 0,
      width: 640,
      height: 480
    });
    fixture.setRuntimeData(loaded);
    fixture.host.handleDataLoaded(loaded);
    await flushMicrotasks();
    expect(snapshots.at(-1)).toEqual([
      "node-a:Research/Hypothesis.ipynb:720",
      "node-loaded:Research/Loaded.ipynb:640",
      "text-node:Not a file:240"
    ]);
    stop();
  });

  it("finishes the native lifecycle for the first external node on an empty board", () => {
    const fixture = createFixture({
      nodes: [],
      edges: [],
      metadata: {
        version: ADVANCED_JSON_CANVAS_TARGET_VERSION,
        frontmatter: {}
      }
    });
    const loaded = fixture.currentData();
    const nodeData = {
      id: "first-widget",
      type: "text",
      text: "First widget",
      x: 0,
      y: 0,
      width: 320,
      height: 80
    };
    loaded.nodes.push(nodeData);
    const root = new HostElement("div", "canvas-node");
    const content = new HostElement("div", "canvas-node-content");
    const runtime = {
      id: nodeData.id,
      zIndex: 0,
      nodeEl: root as unknown as HTMLElement,
      contentEl: content as unknown as HTMLElement,
      initialized: false,
      destroyed: false,
      get isAttached() {
        return root.parentElement === fixture.canvasElement;
      },
      getData: () => clone(nodeData),
      moveAndResize: vi.fn(),
      render: vi.fn(() => {
        runtime.initialized = true;
        root.append(content);
      }),
      attach: vi.fn(() => fixture.canvasElement.append(root))
    };
    fixture.canvas.nodes.set(nodeData.id, runtime);
    fixture.setRuntimeData(loaded);

    fixture.host.handleDataLoaded(loaded);
    fixture.host.handleDataLoaded(loaded);

    expect(runtime.render).toHaveBeenCalledOnce();
    expect(runtime.attach).toHaveBeenCalledOnce();
    expect(runtime.render.mock.invocationCallOrder[0]).toBeLessThan(
      runtime.attach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
    const mount = fixture.host.acquireNativeContentNodeMount(nodeData.id);
    expect(mount).not.toBeNull();
    mount?.release();
  });

  it("keeps one stable content mount across native file-node rerenders", () => {
    const fixture = createFixture();
    const firstRoot = new HostElement("div", "canvas-node");
    const firstContent = new HostElement(
      "div",
      "canvas-node-content markdown-embed"
    );
    const firstBlocker = new HostElement(
      "div",
      "canvas-node-content-blocker"
    );
    firstRoot.append(firstContent, firstBlocker);
    fixture.canvasElement.append(firstRoot);
    const runtime = fixture.canvas.nodes.get("node-a");
    if (runtime === undefined) {
      throw new Error("Expected node-a runtime fixture.");
    }
    const setIsEditing = vi.fn((editing: boolean) => {
      Object.assign(runtime, { isEditing: editing });
    });
    const blur = vi.fn(() => {
      Object.assign(runtime, { isFocused: false });
    });
    Object.assign(runtime, {
      nodeEl: firstRoot as unknown as Element,
      contentEl: firstContent as unknown as Element,
      contentBlockerEl: firstBlocker as unknown as Element,
      isEditing: false,
      isFocused: false,
      setIsEditing,
      blur
    });
    fixture.host.handleNativeChanged();

    const first = fixture.host.acquireNativeContentNodeMount("node-a");
    const second = fixture.host.acquireNativeContentNodeMount("node-a");
    if (first === null || second === null) {
      throw new Error("Expected a native content-node mount.");
    }
    expect(second.parent).toBe(first.parent);
    expect(firstContent.children).toEqual([
      first.parent as unknown as HostElement
    ]);
    expect(first.parent.getAttribute("data-canvas-drawing-native-content-node"))
      .toBe("node-a");
    first.setInteractive(true);
    second.setInteractive(true);
    first.setInteractive(false);
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(true);
    expect(setIsEditing).toHaveBeenLastCalledWith(true);
    expect(firstBlocker.classList.contains(
      "canvas-drawing-native-content-blocker--interactive"
    )).toBe(true);
    Object.assign(runtime, { isEditing: false });
    second.setInteractive(true);
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(true);

    const notebookRoot = new HostElement("section", "notebook-surface");
    (first.parent as unknown as HostElement).append(notebookRoot);
    expect(
      fixture.host.isNativeCanvasTarget(
        notebookRoot as unknown as EventTarget
      )
    ).toBe(true);

    const secondRoot = new HostElement("div", "canvas-node");
    const secondContent = new HostElement("div", "canvas-node-content");
    const secondBlocker = new HostElement(
      "div",
      "canvas-node-content-blocker"
    );
    secondRoot.append(secondContent, secondBlocker);
    firstRoot.remove();
    fixture.canvasElement.append(secondRoot);
    Object.assign(runtime, {
      nodeEl: secondRoot as unknown as Element,
      contentEl: secondContent as unknown as Element,
      contentBlockerEl: secondBlocker as unknown as Element
    });
    fixture.notifyNativeDomMutation();

    expect(secondContent.children).toEqual([
      first.parent as unknown as HostElement
    ]);
    expect(
      (first.parent as unknown as HostElement).contains(notebookRoot)
    ).toBe(true);
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(true);
    expect(firstBlocker.classList.contains(
      "canvas-drawing-native-content-blocker--interactive"
    )).toBe(false);
    expect(secondBlocker.classList.contains(
      "canvas-drawing-native-content-blocker--interactive"
    )).toBe(true);
    first.release();
    expect(secondContent.children).toHaveLength(1);
    Object.assign(runtime, { isFocused: true });
    second.release();
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(false);
    expect((runtime as { isFocused?: boolean }).isFocused).toBe(false);
    expect(blur).toHaveBeenCalledOnce();
    expect(setIsEditing).toHaveBeenLastCalledWith(false);
    expect(secondBlocker.classList.contains(
      "canvas-drawing-native-content-blocker--interactive"
    )).toBe(false);
    expect(secondContent.children).toHaveLength(0);
  });

  it("mounts an inline web surface on a native text card", () => {
    const initial = createInitialData();
    initial.nodes = [
      {
        id: "inline-web",
        type: "text",
        text: "Interactive period",
        x: 40,
        y: 60,
        width: 480,
        height: 320,
        "canvas-web": {
          schema: 1,
          source: { kind: "inline", html: "<button>Step</button>" }
        }
      }
    ];
    initial.edges = [];
    const fixture = createFixture(initial);
    const root = new HostElement("div", "canvas-node");
    const content = new HostElement("div", "canvas-node-content");
    root.append(content);
    fixture.canvasElement.append(root);
    const runtime = fixture.canvas.nodes.get("inline-web");
    if (runtime === undefined) {
      throw new Error("Expected inline-web runtime fixture.");
    }
    Object.assign(runtime, {
      nodeEl: root as unknown as Element,
      contentEl: content as unknown as Element
    });
    fixture.host.handleNativeChanged();

    const mount = fixture.host.acquireNativeContentNodeMount("inline-web");
    expect(mount?.node).toMatchObject({
      id: "inline-web",
      type: "text",
      text: "Interactive period"
    });
    expect(mount?.parent.parentElement).toBe(
      content as unknown as HTMLElement
    );
    expect(fixture.host.readNativeNodeData("inline-web")).toMatchObject({
      "canvas-web": {
        schema: 1,
        source: { kind: "inline" }
      }
    });
    mount?.release();
  });

  it("projects a native widget grip and restores direct interaction after its drag", async () => {
    const fixture = createFixture();
    const root = new HostElement("div", "canvas-node");
    const container = new HostElement("div", "canvas-node-container");
    const content = new HostElement("div", "canvas-node-content");
    container.append(content);
    root.append(container);
    fixture.canvasElement.append(root);
    const runtime = fixture.canvas.nodes.get("node-a");
    if (runtime === undefined) {
      throw new Error("Expected node-a runtime fixture.");
    }
    Object.assign(runtime, {
      nodeEl: root as unknown as Element,
      contentEl: content as unknown as Element,
      isEditing: false,
      isFocused: false,
      setIsEditing: (editing: boolean) => {
        Object.assign(runtime, { isEditing: editing });
      }
    });
    fixture.host.handleNativeChanged();

    const mount = fixture.host.acquireNativeContentNodeMount("node-a");
    if (mount === null) {
      throw new Error("Expected node-a native content mount.");
    }
    mount.setInteractive(true);
    mount.setPresentation("widget");
    expect(root.classList.contains("canvas-drawing-native-widget-node"))
      .toBe(true);
    expect(
      container.classList.contains("canvas-drawing-native-widget-container")
    ).toBe(true);
    expect(
      content.classList.contains("canvas-drawing-native-widget-content")
    ).toBe(true);
    const grip = root.querySelector(
      ".canvas-drawing-native-widget-grip"
    );
    expect(grip?.getAttribute("data-canvas-drawing-widget-grip")).toBe(
      "node-a"
    );
    expect(
      fixture.host.isNativeCanvasTarget(grip as unknown as EventTarget)
    ).toBe(true);
    expect(grip?.parentElement).toBe(container);
    const pointerDown = new Event("pointerdown");
    Object.defineProperties(pointerDown, {
      button: { value: 0 },
      isPrimary: { value: true },
      pointerId: { value: 7 }
    });
    grip?.dispatchEvent(pointerDown);
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(false);
    expect(
      grip?.getAttribute("data-canvas-drawing-widget-dragging")
    ).toBe("true");
    const pointerUp = new Event("pointerup");
    Object.defineProperty(pointerUp, "pointerId", { value: 7 });
    grip?.dispatchEvent(pointerUp);
    await flushMicrotasks();
    expect((runtime as { isEditing?: boolean }).isEditing).toBe(true);
    expect(
      grip?.getAttribute("data-canvas-drawing-widget-dragging")
    ).toBeNull();

    mount.setPresentation("card");
    expect(root.classList.contains("canvas-drawing-native-widget-node"))
      .toBe(false);
    expect(
      container.classList.contains("canvas-drawing-native-widget-container")
    ).toBe(false);
    expect(
      content.classList.contains("canvas-drawing-native-widget-content")
    ).toBe(false);
    expect(grip?.parentElement).toBeNull();
    mount.release();
  });

  it("projects canvas-web edge routes from stable loaded and history snapshots", async () => {
    const initial = createInitialData();
    initial.edges[0] = {
      ...initial.edges[0],
      "canvas-web": {
        schema: 1,
        routes: [
          {
            source: { end: "from", port: "selection" },
            target: { end: "to", port: "filter" },
            delivery: "state"
          }
        ]
      }
    };
    const fixture = createFixture(initial);
    const first = fixture.host.listNativeEdgeData();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      id: "edge-existing",
      fromNode: "node-a",
      toNode: "node-b",
      data: {
        styleAttributes: { path: "square" },
        "canvas-web": {
          routes: [
            {
              target: { end: "to", port: "filter" }
            }
          ]
        }
      }
    });
    const exposed = first[0]?.data as unknown as Record<string, unknown>;
    exposed.label = "must not enter host state";
    expect(fixture.host.listNativeEdgeData()[0]?.data).not.toHaveProperty(
      "label"
    );

    const changed = fixture.currentData();
    const changedEdge = changed.edges[0];
    if (changedEdge === undefined) {
      throw new Error("Expected edge fixture.");
    }
    changedEdge["canvas-web"] = {
      schema: 1,
      routes: [
        {
          source: { end: "from", port: "selection" },
          target: { end: "to", port: "filter-v2" },
          delivery: "state"
        }
      ]
    };
    fixture.setRuntimeData(changed);
    fixture.host.handleDataLoaded(changed);
    await flushMicrotasks();
    expect(fixture.host.listNativeEdgeData()[0]?.data).toMatchObject({
      "canvas-web": {
        routes: [{ target: { port: "filter-v2" } }]
      }
    });

    fixture.undo();
    expect(fixture.host.listNativeEdgeData()[0]?.data).toMatchObject({
      "canvas-web": {
        routes: [{ target: { port: "filter" } }]
      }
    });
  });

  it("detaches content-node mounts on removal and host disposal", () => {
    const fixture = createFixture();
    const nodeRoot = new HostElement("div", "canvas-node");
    const content = new HostElement("div", "canvas-node-content");
    nodeRoot.append(content);
    fixture.canvasElement.append(nodeRoot);
    const runtime = fixture.canvas.nodes.get("node-a");
    if (runtime === undefined) {
      throw new Error("Expected node-a runtime fixture.");
    }
    Object.assign(runtime, {
      nodeEl: nodeRoot as unknown as Element,
      contentEl: content as unknown as Element
    });
    fixture.host.handleNativeChanged();
    const mount = fixture.host.acquireNativeContentNodeMount("node-a");
    if (mount === null) {
      throw new Error("Expected a native content-node mount.");
    }
    const snapshots: string[][] = [];
    fixture.host.observeNativeContentNodes((nodes) => {
      snapshots.push(nodes.map((node) => node.id));
    });

    const withoutNodeA = fixture.currentData();
    withoutNodeA.nodes = withoutNodeA.nodes.filter(
      (node) => node.id !== "node-a"
    );
    fixture.setRuntimeData(withoutNodeA);
    fixture.canvas.nodes.delete("node-a");
    nodeRoot.remove();
    fixture.host.handleNativeChanged();

    expect((mount.parent as unknown as HostElement).parentElement).toBeNull();
    expect(snapshots.at(-1)).toEqual(["node-b"]);
    mount.release();

    const nodeBRoot = new HostElement("div", "canvas-node");
    const nodeBContent = new HostElement("div", "canvas-node-content");
    nodeBRoot.append(nodeBContent);
    fixture.canvasElement.append(nodeBRoot);
    const runtimeB = fixture.canvas.nodes.get("node-b");
    if (runtimeB === undefined) {
      throw new Error("Expected node-b runtime fixture.");
    }
    Object.assign(runtimeB, {
      nodeEl: nodeBRoot as unknown as Element,
      contentEl: nodeBContent as unknown as Element
    });
    const nodeBMount =
      fixture.host.acquireNativeContentNodeMount("node-b");
    if (nodeBMount === null) {
      throw new Error("Expected node-b native content mount.");
    }
    fixture.host.dispose();
    expect(
      (nodeBMount.parent as unknown as HostElement).parentElement
    ).toBeNull();
    expect(snapshots.at(-1)).toEqual([]);
    expect(fixture.nativeDomObserverDisconnected).toBe(true);
    nodeBMount.release();
  });

  it("leases one card-owned SVG across text-card rerenders and delete/undo DOM cycles", () => {
    const fixture = createFixture();
    const runtime = fixture.canvas.nodes.get("node-a");
    if (runtime === undefined) {
      throw new Error("Expected node-a runtime fixture.");
    }
    const firstRoot = new HostElement("div", "canvas-node");
    const firstContainer = new HostElement("div", "canvas-node-container");
    const nativeText = new HostElement("div", "canvas-node-content");
    firstContainer.append(nativeText);
    firstRoot.append(firstContainer);
    fixture.canvasElement.append(firstRoot);
    Object.assign(runtime, { nodeEl: firstRoot as unknown as Element });

    expect(
      fixture.host.getNativeNodeTarget(nativeText as unknown as EventTarget)
    ).toMatchObject({ id: "node-a" });
    const first = fixture.host.acquireNativeDrawingMount("node-a");
    const second = fixture.host.acquireNativeDrawingMount("node-a");
    if (first === null || second === null) {
      throw new Error("Expected a native drawing mount.");
    }
    expect(second.parent).toBe(first.parent);
    expect(firstContainer.children[0]).toBe(
      first.parent as unknown as HostElement
    );
    expect(first.parent.getAttribute("data-canvas-drawing-native-card")).toBe(
      "node-a"
    );

    const secondRoot = new HostElement("div", "canvas-node");
    const secondContainer = new HostElement("div", "canvas-node-container");
    secondRoot.append(secondContainer);
    firstRoot.remove();
    fixture.canvasElement.append(secondRoot);
    Object.assign(runtime, { nodeEl: secondRoot as unknown as Element });
    fixture.notifyNativeDomMutation();
    expect(secondContainer.children[0]).toBe(
      first.parent as unknown as HostElement
    );

    fixture.canvas.nodes.delete("node-a");
    secondRoot.remove();
    fixture.host.handleNativeChanged();
    expect((first.parent as unknown as HostElement).parentElement).toBeNull();

    const restoredRoot = new HostElement("div", "canvas-node");
    const restoredContainer = new HostElement("div", "canvas-node-container");
    restoredRoot.append(restoredContainer);
    fixture.canvasElement.append(restoredRoot);
    Object.assign(runtime, { nodeEl: restoredRoot as unknown as Element });
    fixture.canvas.nodes.set("node-a", runtime);
    fixture.host.handleNativeChanged();
    expect(restoredContainer.children[0]).toBe(
      first.parent as unknown as HostElement
    );

    first.release();
    expect(restoredContainer.children).toHaveLength(1);
    second.release();
    expect(restoredContainer.children).toHaveLength(0);
  });

  it("keeps a pending card drawing mount until an externally loaded node materializes", () => {
    const fixture = createFixture();
    const id = "node-late";
    const mount = fixture.host.acquireNativeDrawingMount(id);
    if (mount === null) {
      throw new Error("Expected a pending native drawing mount.");
    }
    expect((mount.parent as unknown as HostElement).parentElement).toBeNull();

    const root = new HostElement("div", "canvas-node");
    const container = new HostElement("div", "canvas-node-container");
    root.append(container);
    fixture.canvasElement.append(root);
    const runtime = {
      id,
      zIndex: fixture.canvas.nodes.size,
      getData: () => ({
        id,
        type: "text",
        text: "Loaded later",
        x: 400,
        y: 40,
        width: 320,
        height: 220
      })
    };
    Object.assign(runtime, { nodeEl: root as unknown as Element });
    fixture.canvas.nodes.set(id, runtime);

    fixture.notifyNativeDomMutation();

    expect((mount.parent as unknown as HostElement).parentElement).toBe(
      container
    );
    mount.release();
  });

  it("leaves card resize surfaces and connection points native", () => {
    const fixture = createFixture();
    const nodeRoot = new HostElement("div", "canvas-node");
    const nodeContainer = new HostElement("div", "canvas-node-container");
    nodeRoot.append(nodeContainer);
    fixture.canvasElement.append(nodeRoot);
    Object.assign(fixture.canvas.nodes.get("node-a") ?? {}, {
      nodeEl: nodeRoot as unknown as HTMLElement
    });
    const interactionLayer = new HostElement(
      "div",
      "canvas-node-interaction-layer"
    );
    const resizer = new HostElement("div", "canvas-node-resizer");
    const connectionPoint = new HostElement(
      "div",
      "canvas-node-connection-point"
    );
    const connectionPointChild = new HostElement("span");
    const ordinaryNodeControl = new HostElement("button");
    const foreignConnectionPoint = new HostElement(
      "div",
      "canvas-node-connection-point"
    );
    connectionPoint.setAttribute("data-side", "right");
    foreignConnectionPoint.setAttribute("data-side", "left");
    connectionPoint.append(connectionPointChild);
    resizer.append(connectionPoint);
    interactionLayer.append(resizer, ordinaryNodeControl);
    fixture.canvasElement.append(interactionLayer);
    (
      fixture.canvas as unknown as {
        nodeInteractionLayer: {
          interactionEl: HTMLElement;
          target: unknown;
        };
      }
    ).nodeInteractionLayer = {
      interactionEl: interactionLayer as unknown as HTMLElement,
      target: fixture.canvas.nodes.get("node-a") ?? null
    };
    fixture.notifyNativeDomMutation();

    const surface = nodeRoot.querySelector(
      ".canvas-drawing-native-resize-surface"
    );
    expect(surface).toBeNull();

    expect(
      fixture.host.getNativeConnectionHandle(
        connectionPointChild as unknown as EventTarget
      )
    ).toEqual({
      id: "node-a",
      bounds: { x: 0, y: 0, width: 320, height: 220 },
      anchor: "right"
    });
    expect(
      fixture.host.getNativeConnectionHandle(
        ordinaryNodeControl as unknown as EventTarget
      )
    ).toBeNull();
    expect(
      fixture.host.getNativeConnectionHandle(
        foreignConnectionPoint as unknown as EventTarget
      )
    ).toBeNull();

    fixture.host.dispose();
    expect(
      fixture.host.getNativeConnectionHandle(
        connectionPoint as unknown as EventTarget
      )
    ).toBeNull();
    expect(fixture.host.getNativeConnectionHandle(null)).toBeNull();
  });

  it("delegates native hit testing to the runtime spatial z-order owner", () => {
    const initial = createInitialData();
    initial.nodes = [
      {
        id: "node-z-bottom",
        type: "text",
        text: "Bottom despite reverse lexical order",
        x: 100,
        y: 100,
        width: 240,
        height: 160
      },
      {
        id: "node-a-top",
        type: "text",
        text: "Top despite normalized workspace order",
        x: 100,
        y: 100,
        width: 240,
        height: 160
      }
    ];
    initial.edges = [];
    const fixture = createFixture(initial);

    expect(
      fixture.host.readWorkspace().nativeNodes.map((node) => node.id)
    ).toEqual(["node-a-top", "node-z-bottom"]);
    expect(fixture.host.hitNativeNode({ x: 180, y: 140 })).toEqual({
      id: "node-a-top",
      bounds: { x: 100, y: 100, width: 240, height: 160 }
    });
    expect(fixture.host.hitNativeNode({ x: 90, y: 140 }, 12)?.id).toBe(
      "node-a-top"
    );
    expect(fixture.host.hitNativeNode({ x: 20, y: 20 })).toBeNull();
  });

  it("publishes one stable native refresh after a transient connection edge resolves", async () => {
    const fixture = createFixture();
    const initialWorkspace = fixture.host.readWorkspace();
    let observedWorkspace = initialWorkspace;
    const refreshErrors: unknown[] = [];
    const nativeSources: string[] = [];
    let edgeData = {
      id: "edge-connecting",
      fromNode: "node-a",
      toNode: "T5"
    };
    const runtimeEdge = {
      id: edgeData.id,
      getData: () => clone(edgeData)
    };

    fixture.host.subscribe((event) => {
      if (event.source !== "native") {
        return;
      }
      nativeSources.push(event.source);
      try {
        observedWorkspace = event.host.readWorkspace();
      } catch (error) {
        refreshErrors.push(error);
      }
    });

    fixture.canvasElement.classList.add("is-connecting");
    fixture.setRuntimeData({
      ...fixture.currentData(),
      edges: [...fixture.currentData().edges, clone(edgeData)]
    });
    fixture.host.handleNativeEdgeChanged(runtimeEdge);
    fixture.host.handleNativeChanged();
    await flushMicrotasks();

    expect(nativeSources).toEqual([]);
    expect(refreshErrors).toEqual([]);
    expect(observedWorkspace).toBe(initialWorkspace);

    edgeData = {
      id: "edge-connecting",
      fromNode: "node-a",
      toNode: "node-b"
    };
    fixture.setRuntimeData({
      ...fixture.currentData(),
      edges: [
        ...fixture.currentData().edges.filter(
          (edge) => edge.id !== edgeData.id
        ),
        clone(edgeData)
      ]
    });
    fixture.canvasElement.classList.remove("is-connecting");
    fixture.host.handleNativeChanged();
    fixture.host.handleNativeEdgeChanged(runtimeEdge);
    fixture.host.handleNativeEdgeChanged(runtimeEdge);
    await flushMicrotasks();

    expect(refreshErrors).toEqual([]);
    expect(nativeSources).toEqual(["native"]);
    expect(observedWorkspace.nativeEdges).toContainEqual(
      expect.objectContaining({
        id: "edge-connecting",
        fromNode: "node-a",
        toNode: "node-b"
      })
    );
  });

  it("withholds an rAF-late placeholder edge after a quick pointer release", async () => {
    const fixture = createFixture();
    const nativeEvents: string[] = [];
    const refreshErrors: unknown[] = [];
    const placeholderEdge = {
      id: "edge-quick-release",
      fromNode: "node-a",
      toNode: "T5"
    };
    const dummyNode = new HostElement("div", "canvas-node is-dummy");
    const runtimeEdge = {
      id: placeholderEdge.id,
      getData: () => clone(placeholderEdge),
      to: {
        node: {
          nodeEl: dummyNode
        }
      }
    };
    fixture.host.subscribe((event) => {
      if (event.source !== "native") {
        return;
      }
      nativeEvents.push(event.source);
      try {
        event.host.readWorkspace();
      } catch (error) {
        refreshErrors.push(error);
      }
    });

    fixture.canvasElement.classList.add("is-connecting");
    fixture.canvasElement.classList.remove("is-connecting");
    fixture.canvas.edges.set(placeholderEdge.id, runtimeEdge);
    fixture.setRuntimeData({
      ...fixture.currentData(),
      edges: [...fixture.currentData().edges, placeholderEdge]
    });
    fixture.host.handleNativeEdgeAdded(runtimeEdge);
    await flushMicrotasks();

    expect(nativeEvents).toEqual([]);
    expect(refreshErrors).toEqual([]);

    fixture.setRuntimeData({
      ...fixture.currentData(),
      edges: fixture
        .currentData()
        .edges.filter((edge) => edge.id !== placeholderEdge.id)
    });
    fixture.canvas.edges.delete(placeholderEdge.id);
    fixture.host.handleNativeEdgeRemoved(runtimeEdge);
    await flushMicrotasks();

    expect(nativeEvents).toEqual(["native"]);
    expect(refreshErrors).toEqual([]);

    fixture.canvasElement.classList.add("is-connecting");
    fixture.host.handleNativeEdgeAdded(runtimeEdge);
    fixture.canvasElement.classList.remove("is-connecting");
    fixture.host.handleNativeChanged();
    await flushMicrotasks();

    expect(nativeEvents).toEqual(["native", "native"]);
    expect(refreshErrors).toEqual([]);
  });

  it("does not hide an invalid native edge outside a connection gesture", async () => {
    const fixture = createFixture();
    const invalidEdge = {
      id: "edge-invalid",
      fromNode: "node-a",
      toNode: "missing-node"
    };
    const nativeEvents: string[] = [];
    const refreshErrors: unknown[] = [];
    fixture.host.subscribe((event) => {
      if (event.source !== "native") {
        return;
      }
      nativeEvents.push(event.source);
      try {
        event.host.readWorkspace();
      } catch (error) {
        refreshErrors.push(error);
      }
    });
    fixture.setRuntimeData({
      ...fixture.currentData(),
      edges: [...fixture.currentData().edges, invalidEdge]
    });
    const runtimeEdge = {
      id: invalidEdge.id,
      getData: () => clone(invalidEdge)
    };
    fixture.canvas.edges.set(invalidEdge.id, runtimeEdge);

    fixture.host.handleNativeEdgeAdded(runtimeEdge);
    await flushMicrotasks();

    expect(nativeEvents).toEqual(["native"]);
    expect(refreshErrors).toHaveLength(1);
    const refreshError = refreshErrors[0];
    expect(refreshError).toBeInstanceOf(Error);
    if (!(refreshError instanceof Error)) {
      throw new Error("Expected strict native topology validation to fail.");
    }
    expect(refreshError.message).toContain("references missing node");
  });
});

function createFixture(
  initial = createInitialData(),
  options: { readonly nativeDock?: boolean } = {}
) {
  let data = clone(initial);
  const hostRef: { current?: AdvancedCanvasHost } = {};
  let importCount = 0;
  let saveCount = 0;
  let immediateSaveCount = 0;
  let pendingHistoryFlushCount = 0;
  const domMutationObservers: {
    readonly callback: MutationCallback;
    readonly options: MutationObserverInit;
  }[] = [];
  let nativeDomObserverDisconnected = false;
  const saveArguments: boolean[] = [];
  const history: HostData[] = [];
  const nativeHistory: HostData[] = [clone(data)];
  let nativeHistoryCurrent = 0;
  const wrapper = new HostElement("div", "canvas-wrapper");
  const canvasElement = new HostElement("div", "canvas");
  Object.assign(canvasElement.ownerDocument, {
    defaultView: {
      MutationObserver: class {
        private options: MutationObserverInit | null = null;

        constructor(private readonly callback: MutationCallback) {}

        observe(
          _target: Node,
          options: MutationObserverInit
        ): void {
          this.options = options;
          domMutationObservers.push({
            callback: this.callback,
            options
          });
        }

        disconnect(): void {
          nativeDomObserverDisconnected = true;
          if (this.options === null) {
            return;
          }
          const index = domMutationObservers.findIndex(
            (observer) =>
              observer.callback === this.callback &&
              observer.options === this.options
          );
          if (index >= 0) {
            domMutationObservers.splice(index, 1);
          }
        }
      }
    }
  });
  const controls = new HostElement("div", "canvas-controls");
  const nativeControls = [
    new HostElement("div", "canvas-control-item"),
    new HostElement("div", "canvas-control-item")
  ];
  controls.append(...nativeControls);
  wrapper.append(canvasElement, controls);

  const cardMenu =
    options.nativeDock === false
      ? null
      : new HostElement("div", "canvas-card-menu");
  const nativeActions =
    cardMenu === null
      ? []
      : [
          new HostElement("div", "canvas-card-menu-button"),
          new HostElement("div", "canvas-card-menu-button"),
          new HostElement("div", "canvas-card-menu-button")
        ];
  if (cardMenu !== null) {
    cardMenu.append(...nativeActions);
    wrapper.append(cardMenu);
  }

  const runtimeNodes = new Map(
    data.nodes.map((node, zIndex) => [
      node.id as string,
      {
        id: node.id,
        zIndex,
        getData: () =>
          clone(data.nodes.find((candidate) => candidate.id === node.id))
      }
    ])
  );
  const canvas = {
    view: {
      file: { path: "Canvas Drawing Lab.canvas" },
      saveImmediately() {
        immediateSaveCount += 1;
        return Promise.resolve();
      }
    },
    canvasEl: canvasElement as unknown as HTMLElement,
    wrapperEl: wrapper as unknown as HTMLElement,
    ...(cardMenu === null
      ? {}
      : { cardMenuEl: cardMenu as unknown as HTMLElement }),
    nodes: runtimeNodes,
    edges: new Map(),
    selection: new Set<{ id: unknown }>(),
    history: {
      get current() {
        return nativeHistoryCurrent;
      },
      data: nativeHistory
    },
    isDragging: false,
    readonly: false,
    x: 0,
    y: 0,
    zoom: 0,
    getData() {
      // Match Obsidian 1.12.7: getData() creates fresh native arrays but
      // reuses the current metadata object. The host must not mutate that
      // shared object while injecting its extension block.
      const requested = {
        ...clone(data),
        metadata: data.metadata
      };
      hostRef.current?.handleDataRequested(requested);
      return requested;
    },
    importData(next: HostData) {
      importCount += 1;
      data = clone(next);
      hostRef.current?.handleDataLoaded(data);
    },
    pushHistory(next: HostData) {
      const snapshot = clone(next);
      history.push(snapshot);
      nativeHistory.splice(nativeHistoryCurrent + 1);
      nativeHistory.push(snapshot);
      nativeHistoryCurrent = nativeHistory.length - 1;
    },
    requestPushHistory: {
      run() {
        pendingHistoryFlushCount += 1;
      }
    },
    requestSave(addHistory = true) {
      saveCount += 1;
      saveArguments.push(addHistory);
      if (addHistory) {
        const snapshot = clone(data);
        nativeHistory.splice(nativeHistoryCurrent + 1);
        nativeHistory.push(snapshot);
        nativeHistoryCurrent = nativeHistory.length - 1;
      }
    },
    undo() {
      assertCanUndo(nativeHistoryCurrent);
      nativeHistoryCurrent -= 1;
      const snapshot = nativeHistory[nativeHistoryCurrent];
      if (snapshot === undefined) {
        throw new Error("Fixture history snapshot is missing.");
      }
      data = clone(snapshot);
      // Advanced Canvas 6.5.0 calls importData(getData(), true) after native
      // Undo; the host recovers the selected drawing history snapshot.
      this.importData(this.getData());
      hostRef.current?.handleHistory("undo");
    },
    redo() {
      assertCanRedo(nativeHistoryCurrent, nativeHistory.length);
      nativeHistoryCurrent += 1;
      const snapshot = nativeHistory[nativeHistoryCurrent];
      if (snapshot === undefined) {
        throw new Error("Fixture history snapshot is missing.");
      }
      data = clone(snapshot);
      this.importData(this.getData());
      hostRef.current?.handleHistory("redo");
    },
    posFromClient(point: { x: number; y: number }) {
      return { x: point.x + 100, y: point.y + 200 };
    },
    hitTestNode(
      point: { x: number; y: number },
      tolerance = 0
    ) {
      return [...runtimeNodes.values()]
        .filter((node) => {
          const value = node.getData();
          if (
            value === undefined ||
            typeof value.x !== "number" ||
            typeof value.y !== "number" ||
            typeof value.width !== "number" ||
            typeof value.height !== "number"
          ) {
            return false;
          }
          return (
            point.x >= value.x - tolerance &&
            point.x <= value.x + value.width + tolerance &&
            point.y >= value.y - tolerance &&
            point.y <= value.y + value.height + tolerance
          );
        })
        .sort((left, right) => right.zIndex - left.zIndex)[0] ?? null;
    },
    getViewportBBox() {
      return { minX: -100, minY: -200, maxX: 900, maxY: 600 };
    },
    setViewport(x: number, y: number, zoom: number) {
      this.x = x;
      this.y = y;
      this.zoom = zoom;
      hostRef.current?.handleViewportChanged();
    },
    deselectAll() {
      this.selection.clear();
    },
    updateSelection(update: () => void) {
      update();
    }
  };

  const vault = {
    getFileByPath(filePath: string) {
      return filePath === "Canvas Drawing Lab.canvas"
        ? { path: filePath }
        : null;
    },
    read() {
      return Promise.resolve(JSON.stringify(data));
    }
  } as unknown as NonNullable<
    ConstructorParameters<typeof AdvancedCanvasHost>[3]
  >;
  const host = new AdvancedCanvasHost(
    canvas as HostCanvas,
    data,
    readyCapabilities(),
    vault
  );
  hostRef.current = host;

  return {
    host,
    canvas,
    wrapper,
    canvasElement,
    cardMenu,
    nativeActions,
    nativeControls,
    history,
    nativeHistory,
    saveArguments,
    undo() {
      canvas.undo();
    },
    redo() {
      canvas.redo();
    },
    get importCount() {
      return importCount;
    },
    get saveCount() {
      return saveCount;
    },
    get immediateSaveCount() {
      return immediateSaveCount;
    },
    get pendingHistoryFlushCount() {
      return pendingHistoryFlushCount;
    },
    notifyNativeDomMutation() {
      notifyDomMutation((options) => options.childList === true);
    },
    notifyViewportDomMutation() {
      notifyDomMutation(
        (options) =>
          options.attributes === true &&
          options.attributeFilter?.includes("style") === true
      );
    },
    get nativeDomObserverDisconnected() {
      return nativeDomObserverDisconnected;
    },
    setRuntimeData(next: HostData) {
      data = clone(next);
    },
    currentData: () => clone(data)
  };

  function notifyDomMutation(
    matches: (options: MutationObserverInit) => boolean
  ): void {
    for (const observer of domMutationObservers.filter(({ options }) =>
      matches(options)
    )) {
      observer.callback([], {} as MutationObserver);
    }
  }
}

function assertCanUndo(current: number): void {
  if (current <= 0) {
    throw new Error("Fixture history cannot undo.");
  }
}

function assertCanRedo(current: number, length: number): void {
  if (current >= length - 1) {
    throw new Error("Fixture history cannot redo.");
  }
}

function createInitialData(): HostData {
  return {
    nodes: [
      {
        id: "node-a",
        type: "file",
        file: "Notes/Hypothesis.md",
        x: 0,
        y: 0,
        width: 320,
        height: 220,
        customNodeField: { retained: true }
      },
      {
        id: "node-b",
        type: "file",
        file: "Notes/Mechanism.md",
        x: 560,
        y: 0,
        width: 320,
        height: 220
      }
    ],
    edges: [
      {
        id: "edge-existing",
        fromNode: "node-a",
        fromSide: "right",
        toNode: "node-b",
        toSide: "left",
        toEnd: "arrow",
        styleAttributes: { path: "square" }
      }
    ],
    metadata: {
      version: ADVANCED_JSON_CANVAS_TARGET_VERSION,
      frontmatter: { cssclasses: ["research"] },
      unrelatedMetadata: { retained: true },
      "canvas-drawing": {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [],
        futureEnvelope: { retained: true }
      }
    }
  };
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
      filePath: "Canvas Drawing Lab.canvas"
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

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

class HostElement extends EventTarget {
  readonly nodeType = 1;
  readonly ownerDocument = {
    createElement: (tagName: string) => new HostElement(tagName),
    createElementNS: (_namespace: string, tagName: string) =>
      new HostElement(tagName)
  } as unknown as Document;
  readonly children: HostElement[] = [];
  readonly classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };
  readonly isConnected = true;
  readonly style = new HostStyle();
  parentElement: HostElement | null = null;
  private readonly classes = new Set<string>();
  private readonly attributes = new Map<string, string>();

  constructor(
    readonly tagName: string,
    className = ""
  ) {
    super();
    for (const token of className.split(/\s+/u)) {
      if (token.length > 0) {
        this.classes.add(token);
      }
    }
    this.classList = {
      add: (...tokens) => {
        for (const token of tokens) {
          this.classes.add(token);
        }
      },
      remove: (...tokens) => {
        for (const token of tokens) {
          this.classes.delete(token);
        }
      },
      contains: (token) => this.classes.has(token)
    };
  }

  append(...children: HostElement[]): void {
    for (const child of children) {
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }

  prepend(...children: HostElement[]): void {
    for (const child of [...children].reverse()) {
      child.remove();
      child.parentElement = this;
      this.children.unshift(child);
    }
  }

  remove(): void {
    const parent = this.parentElement;
    if (parent === null) {
      return;
    }
    const index = parent.children.indexOf(this);
    if (index >= 0) {
      parent.children.splice(index, 1);
    }
    this.parentElement = null;
  }

  contains(candidate: unknown): boolean {
    return (
      candidate === this ||
      this.children.some((child) => child.contains(candidate))
    );
  }

  querySelector(selector: string): HostElement | null {
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    for (const child of this.children) {
      if (
        className !== null
          ? child.classList.contains(className)
          : child.tagName.toLowerCase() === selector.toLowerCase()
      ) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }

  querySelectorAll(selector: string): HostElement[] {
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    const matches: HostElement[] = [];
    for (const child of this.children) {
      if (
        className !== null
          ? child.classList.contains(className)
          : child.tagName.toLowerCase() === selector.toLowerCase()
      ) {
        matches.push(child);
      }
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

class HostStyle {
  private readonly values = new Map<string, string>();
  private readonly priorities = new Map<string, string>();

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }

  getPropertyPriority(name: string): string {
    return this.priorities.get(name) ?? "";
  }

  setProperty(name: string, value: string, priority = ""): void {
    this.values.set(name, value);
    this.priorities.set(name, priority);
  }

  removeProperty(name: string): string {
    const previous = this.values.get(name) ?? "";
    this.values.delete(name);
    this.priorities.delete(name);
    return previous;
  }
}
