import { describe, expect, it } from "vitest";

import {
  buildCanvasAgentTurnContext
} from "../../src/agent/canvas-agent-context";
import { getWorkspaceRevision } from "../../src/core";
import { shape, workspace } from "../core/fixtures";

import type { JsonObject } from "../../src/core";
import type { CanvasHost } from "../../src/host";
import type { CanvasSession } from "../../src/view/canvas-session";

describe("Canvas agent turn context", () => {
  it("turns an edge selection into a semantic human referent and exact IDs", () => {
    const current = workspace(
      [],
      [
        { id: "hypothesis", bounds: bounds(0), type: "text" },
        { id: "experiment", bounds: bounds(480), type: "file" }
      ],
      [{
        id: "tests-edge",
        fromNode: "hypothesis",
        toNode: "experiment",
        label: "проверяется через"
      }]
    );
    const nodeData = new Map<string, JsonObject>([
      ["hypothesis", {
        id: "hypothesis",
        type: "text",
        text: "# Гипотеза\n\nСкрытый механизм"
      }],
      ["experiment", {
        id: "experiment",
        type: "file",
        file: "Research/Опыт.md"
      }]
    ]);
    const session = fakeSession({
      current,
      nativeNodeIds: [],
      nativeEdgeIds: ["tests-edge"],
      drawingIds: [],
      nodeData
    });

    const context = buildCanvasAgentTurnContext(session, "/Vault", {
      viewport: { x: -120, y: -90, width: 1_240, height: 820 },
      pixelWidth: 1_860,
      pixelHeight: 1_230
    });

    expect(context.contextLabel).toBe(
      "Гипотеза —проверяется через→ Опыт"
    );
    expect(context.nativeEdgeIds).toEqual(["tests-edge"]);
    expect(context.absoluteCanvasPath).toBe("/Vault/Models.canvas");
    expect(context.applicationContext).toContain(
      '"authority": "The current file and revision below supersede earlier thread state."'
    );
    expect(context.applicationContext).toContain('"edgeEndpointNodes"');
    expect(context.applicationContext).toContain('"file": "Research/Опыт.md"');
    expect(context.applicationContext).toContain('"attached": true');
    expect(context.applicationContext).toContain('"pixelWidth": 1860');
    expect(context.viewport).toEqual({
      x: -120,
      y: -90,
      width: 1_240,
      height: 820
    });
  });

  it("freezes native and drawing selection in the submitted context", () => {
    const drawing = shape("missing-mechanism", 40, 60);
    const current = workspace(
      [drawing],
      [{ id: "claim", bounds: bounds(0), type: "text" }]
    );
    const session = fakeSession({
      current,
      nativeNodeIds: ["claim"],
      nativeEdgeIds: [],
      drawingIds: [drawing.id],
      nodeData: new Map([
        ["claim", { id: "claim", type: "text", text: "**Следствие**" }]
      ])
    });

    const context = buildCanvasAgentTurnContext(session, "/Vault");

    expect(context.nativeNodeIds).toEqual(["claim"]);
    expect(context.drawingElementIds).toEqual(["missing-mechanism"]);
    expect(context.contextLabel).toBe("Следствие · Фигура");
    expect(context.workspace).toBe(current);
  });
});

function fakeSession(input: {
  readonly current: ReturnType<typeof workspace>;
  readonly nativeNodeIds: readonly string[];
  readonly nativeEdgeIds: readonly string[];
  readonly drawingIds: readonly string[];
  readonly nodeData: ReadonlyMap<string, JsonObject>;
}): CanvasSession {
  const edgeData = input.current.nativeEdges.map((edge) => ({
    id: edge.id,
    fromNode: edge.fromNode,
    toNode: edge.toNode,
    data: {
      id: edge.id,
      fromNode: edge.fromNode,
      toNode: edge.toNode,
      ...(edge.label === undefined ? {} : { label: edge.label })
    }
  }));
  const host = {
    readSnapshot: () => ({
      workspace: input.current,
      revision: getWorkspaceRevision(input.current)
    }),
    getNativeSelection: () => ({
      nodeIds: input.nativeNodeIds,
      edgeIds: input.nativeEdgeIds,
      drawingIds: input.drawingIds
    }),
    readNativeNodeData: (id: string) => input.nodeData.get(id) ?? null,
    listNativeEdgeData: () => edgeData
  } as unknown as CanvasHost;
  return {
    host,
    filePath: "Models.canvas",
    readonly: false,
    getSelection: () => input.drawingIds,
    getViewportBounds: () => ({
      x: -100,
      y: -80,
      width: 1_200,
      height: 800
    })
  } as unknown as CanvasSession;
}

function bounds(x: number) {
  return { x, y: 0, width: 320, height: 220 };
}
