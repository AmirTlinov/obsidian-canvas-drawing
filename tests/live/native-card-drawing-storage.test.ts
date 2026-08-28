import { describe, expect, it } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  normalizeDrawingDocument,
  type BoundsShapeElement,
  type DrawingDocument,
  type ShapeElement
} from "../../src/core";
import {
  NATIVE_CARD_DRAWING_KEY,
  decodeDrawingStorage,
  encodeDrawingStorage,
  writeNativeCardDrawingStorage
} from "../../src/host/native-card-drawing-storage";

describe("native card drawing storage", () => {
  it("persists contained geometry on its native card and reassembles the public document", () => {
    const global = rectangle("draw:global", 600, 40);
    const first = contained(rectangle("draw:first", 20, 30), "node-a", "group:a");
    const second = contained(rectangle("draw:second", 120, 30), "node-a", "group:a");
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [global, first, second],
      extensions: { research: { state: "kept-global" } }
    };

    const encoded = encodeDrawingStorage(document, ["node-a", "node-b"]);
    const nodes = writeNativeCardDrawingStorage(
      [
        { id: "node-a", custom: { retained: true } },
        { id: "node-b", text: "ordinary card" }
      ],
      encoded.cards
    );

    expect(encoded.globalDocument.elements.map((element) => element.id)).toEqual([
      global.id
    ]);
    expect(encoded.globalDocument.extensions).toEqual(document.extensions);
    expect(nodes[0]).toMatchObject({
      id: "node-a",
      custom: { retained: true },
      [NATIVE_CARD_DRAWING_KEY]: {
        schema: CURRENT_DRAWING_SCHEMA,
        owner: "node-a",
        elements: [
          expect.objectContaining({ id: first.id, groupId: "group:a" }),
          expect.objectContaining({ id: second.id, groupId: "group:a" })
        ]
      }
    });
    const localElements = (
      nodes[0]?.[NATIVE_CARD_DRAWING_KEY] as {
        elements: readonly { container?: unknown }[];
      }
    ).elements;
    expect(localElements).toHaveLength(2);
    expect(localElements.every((element) =>
      element.container !== undefined
    )).toBe(true);
    expect(localElements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          container: { kind: "native", id: "node-a" }
        })
      ])
    );
    expect(nodes[1]).not.toHaveProperty(NATIVE_CARD_DRAWING_KEY);

    expect(decodeDrawingStorage(encoded.globalDocument, nodes)).toEqual(
      normalizeDrawingDocument(document)
    );
  });

  it("uses copied node ownership to give native card clones stable independent children", () => {
    const sourceChildren = [
      contained(rectangle("draw:first", 20, 30), "node-a", "group:a"),
      contained(rectangle("draw:second", 120, 30), "node-a", "group:a")
    ];
    const source = encodeDrawingStorage(
      { schema: CURRENT_DRAWING_SCHEMA, elements: sourceChildren },
      ["node-a"]
    );
    const sourceNode = writeNativeCardDrawingStorage(
      [{ id: "node-a", x: 0, y: 0 }],
      source.cards
    )[0];
    if (sourceNode === undefined) {
      throw new Error("Expected encoded source card");
    }
    const copiedNode = {
      ...sourceNode,
      id: "node-copy",
      x: 500
    };
    const nativeClone = [sourceNode, copiedNode];

    const firstRead = decodeDrawingStorage(
      source.globalDocument,
      nativeClone
    );
    const secondRead = decodeDrawingStorage(
      source.globalDocument,
      nativeClone
    );
    expect(secondRead).toEqual(firstRead);

    const originals = firstRead.elements.filter(
      (element): element is BoundsShapeElement =>
        element.type === "shape" &&
        element.shape !== "polyline" &&
        element.container?.id === "node-a"
    );
    const copies = firstRead.elements.filter(
      (element): element is BoundsShapeElement =>
        element.type === "shape" &&
        element.shape !== "polyline" &&
        element.container?.id === "node-copy"
    );
    expect(originals.map((element) => element.id)).toEqual([
      "draw:first",
      "draw:second"
    ]);
    expect(copies).toHaveLength(2);
    expect(copies.map((element) => element.id)).not.toEqual(
      originals.map((element) => element.id)
    );
    expect(new Set(copies.map((element) => element.groupId))).toHaveLength(1);
    expect(copies[0]?.groupId).not.toBe("group:a");
    expect(
      copies
        .map((element) => element.geometry.bounds.x)
        .sort((left, right) => left - right)
    ).toEqual(
      originals
        .map((element) => element.geometry.bounds.x)
        .sort((left, right) => left - right)
    );

    const canonical = encodeDrawingStorage(firstRead, ["node-a", "node-copy"]);
    const canonicalNodes = writeNativeCardDrawingStorage(
      nativeClone,
      canonical.cards
    );
    expect(canonicalNodes[1]).toHaveProperty(
      `${NATIVE_CARD_DRAWING_KEY}.owner`,
      "node-copy"
    );
    expect(
      decodeDrawingStorage(canonical.globalDocument, [canonicalNodes[0] ?? {}])
        .elements.map((element) => element.id)
    ).toEqual(["draw:first", "draw:second"]);
    expect(
      decodeDrawingStorage(canonical.globalDocument, canonicalNodes)
    ).toEqual(firstRead);
  });

  it("retains future card-envelope and known-element fields during a focused rewrite", () => {
    const local = rectangle("draw:future-card-child", 20, 30);
    const node = {
      id: "node-a",
      [NATIVE_CARD_DRAWING_KEY]: {
        schema: CURRENT_DRAWING_SCHEMA,
        owner: "node-a",
        futureEnvelope: { retained: true },
        elements: [
          {
            ...local,
            container: { kind: "native", id: "node-a" },
            futureElementRole: "retained"
          }
        ]
      }
    };
    const decoded = decodeDrawingStorage(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      [node]
    );
    const encoded = encodeDrawingStorage(decoded, ["node-a"]);
    const rewritten = writeNativeCardDrawingStorage([node], encoded.cards);

    expect(rewritten[0]?.[NATIVE_CARD_DRAWING_KEY]).toMatchObject({
      schema: CURRENT_DRAWING_SCHEMA,
      owner: "node-a",
      futureEnvelope: { retained: true },
      elements: [
        expect.objectContaining({
          id: "draw:future-card-child",
          container: { kind: "native", id: "node-a" },
          futureElementRole: "retained"
        })
      ]
    });
  });
});

const rectangle = (id: string, x: number, y: number): ShapeElement => ({
  id,
  type: "shape",
  shape: "rectangle",
  plane: "foreground",
  zIndex: 0,
  style: DEFAULT_ELEMENT_STYLE,
  geometry: {
    kind: "shape",
    bounds: { x, y, width: 80, height: 50 },
    rotation: 0,
    cornerRadius: 0
  }
});

const contained = (
  element: ShapeElement,
  nativeId: string,
  groupId: string
): ShapeElement => ({
  ...element,
  groupId,
  container: { kind: "native", id: nativeId }
});
