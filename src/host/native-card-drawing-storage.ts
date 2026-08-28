import {
  CURRENT_DRAWING_SCHEMA,
  type DrawingDocument
} from "../core/drawing-document";
import {
  decodeDrawingDocument,
  encodeDrawingDocumentValue,
  inheritDrawingElementSource,
  normalizeDrawingDocument
} from "../core/drawing-codec";
import type {
  DrawingElement,
  JsonObject,
  JsonValue,
  KnownDrawingElement
} from "../core/drawing-element";
import { DrawingValidationError } from "../core/geometry";

export const NATIVE_CARD_DRAWING_KEY = "canvas-drawing" as const;

type UnknownRecord = Record<string, unknown>;

export interface EncodedDrawingStorage {
  readonly globalDocument: DrawingDocument;
  readonly globalValue: JsonObject;
  readonly cards: ReadonlyMap<string, JsonObject>;
}

const DRAWING_DOCUMENT_FIELDS = new Set([
  "schema",
  "owner",
  "elements",
  "extensions"
]);

/**
 * Reassembles the public drawing document from Canvas-global elements and the
 * card-local documents physically carried by native nodes.
 *
 * Native Canvas copies unknown node data verbatim. The persisted `owner`
 * distinguishes a copied card from its source without geometry heuristics;
 * copied child and group IDs are then derived deterministically from the new
 * native node ID.
 */
export function decodeDrawingStorage(
  globalDocument: DrawingDocument,
  nodes: readonly UnknownRecord[]
): DrawingDocument {
  const elements: DrawingElement[] = [...globalDocument.elements];

  for (const [index, node] of nodes.entries()) {
    const raw = node[NATIVE_CARD_DRAWING_KEY];
    if (raw === undefined) {
      continue;
    }
    const nodeId = expectString(node.id, `nodes[${String(index)}].id`);
    const record = expectRecord(
      raw,
      `nodes[${String(index)}].${NATIVE_CARD_DRAWING_KEY}`
    );
    const storedOwner = expectString(
      record.owner,
      `nodes[${String(index)}].${NATIVE_CARD_DRAWING_KEY}.owner`
    );
    const local = decodeDrawingDocument(raw);
    if (local.extensions !== undefined) {
      throw new DrawingValidationError(
        "native card drawing documents cannot own global extensions",
        `nodes[${String(index)}].${NATIVE_CARD_DRAWING_KEY}.extensions`
      );
    }

    for (const [elementIndex, element] of local.elements.entries()) {
      if (element.type === "opaque") {
        throw new DrawingValidationError(
          "native card drawing documents require known element types",
          `nodes[${String(index)}].${NATIVE_CARD_DRAWING_KEY}.elements[${String(elementIndex)}]`
        );
      }
      if (
        element.container !== undefined &&
        element.container.id !== storedOwner
      ) {
        throw new DrawingValidationError(
          `container must reference its owning native card "${storedOwner}"`,
          `nodes[${String(index)}].${NATIVE_CARD_DRAWING_KEY}.elements[${String(elementIndex)}].container`
        );
      }
      const owned =
        storedOwner === nodeId
          ? element
          : remapCopiedCardElement(element, nodeId);
      const contained = {
        ...owned,
        plane: "foreground",
        container: { kind: "native", id: nodeId }
      } as KnownDrawingElement;
      elements.push(inheritDrawingElementSource(owned, contained));
    }
  }

  return normalizeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements,
    ...(globalDocument.extensions === undefined
      ? {}
      : { extensions: globalDocument.extensions })
  });
}

/** Partitions the public document into its actual persistence owners. */
export function encodeDrawingStorage(
  document: DrawingDocument,
  nativeNodeIds: readonly string[]
): EncodedDrawingStorage {
  const normalized = normalizeDrawingDocument(document);
  const liveNodes = new Set(nativeNodeIds);
  const globalElements: DrawingElement[] = [];
  const byCard = new Map<string, KnownDrawingElement[]>();

  for (const element of normalized.elements) {
    if (element.type === "opaque" || element.container === undefined) {
      globalElements.push(element);
      continue;
    }
    const ownerId = element.container.id;
    if (!liveNodes.has(ownerId)) {
      throw new DrawingValidationError(
        `contained element "${element.id}" references missing native card "${ownerId}"`,
        `document.elements.${element.id}.container`
      );
    }
    const owned = byCard.get(ownerId) ?? [];
    owned.push(element);
    byCard.set(ownerId, owned);
  }

  const globalDocument = normalizeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements: globalElements,
    ...(normalized.extensions === undefined
      ? {}
      : { extensions: normalized.extensions })
  });
  const cards = new Map<string, JsonObject>();
  for (const [owner, elements] of byCard) {
    const encoded = encodeDrawingDocumentValue({
      schema: CURRENT_DRAWING_SCHEMA,
      elements
    });
    cards.set(owner, { ...encoded, owner });
  }

  return {
    globalDocument,
    globalValue: encodeDrawingDocumentValue(globalDocument),
    cards
  };
}

/** Replaces only this plugin's node-owned blocks and preserves all host data. */
export function writeNativeCardDrawingStorage(
  nodes: readonly UnknownRecord[],
  cards: ReadonlyMap<string, JsonObject>
): UnknownRecord[] {
  return nodes.map((node, index) => {
    const id = expectString(node.id, `nodes[${String(index)}].id`);
    const block = cards.get(id);
    if (block !== undefined) {
      return {
        ...node,
        [NATIVE_CARD_DRAWING_KEY]: mergeDrawingDocumentEnvelope(
          node[NATIVE_CARD_DRAWING_KEY],
          block
        )
      };
    }
    if (node[NATIVE_CARD_DRAWING_KEY] === undefined) {
      return node;
    }
    const cleaned = { ...node };
    Reflect.deleteProperty(cleaned, NATIVE_CARD_DRAWING_KEY);
    return cleaned;
  });
}

/**
 * Replaces the schema-owned document fields while retaining future fields in
 * the same namespaced envelope. Native JSON Canvas and other metadata never
 * pass through this function.
 */
export function mergeDrawingDocumentEnvelope(
  source: unknown,
  current: JsonObject
): JsonObject {
  const retained: Record<string, JsonValue> = {};
  if (source !== null && typeof source === "object" && !Array.isArray(source)) {
    for (const [key, value] of Object.entries(source)) {
      if (!DRAWING_DOCUMENT_FIELDS.has(key) && isJsonValue(value)) {
        retained[key] = cloneJsonValue(value);
      }
    }
  }
  return { ...retained, ...current };
}

function remapCopiedCardElement(
  element: KnownDrawingElement,
  ownerId: string
): KnownDrawingElement {
  const remapped = {
    ...element,
    id: copiedElementId(ownerId, element.id),
    container: { kind: "native", id: ownerId },
    ...(element.groupId === undefined
      ? {}
      : { groupId: copiedGroupId(ownerId, element.groupId) })
  } as KnownDrawingElement;
  return inheritDrawingElementSource(element, remapped) as KnownDrawingElement;
}

function copiedElementId(ownerId: string, elementId: string): string {
  return `draw:card:${fnv1a64(`${ownerId}\u0000${elementId}`)}`;
}

function copiedGroupId(ownerId: string, groupId: string): string {
  return `group:card:${fnv1a64(`${ownerId}\u0000${groupId}`)}`;
}

function fnv1a64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

function expectRecord(value: unknown, path: string): UnknownRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DrawingValidationError("expected an object", path);
  }
  return value as UnknownRecord;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new DrawingValidationError("expected a non-empty string", path);
  }
  return value;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return (
    typeof value === "object" &&
    Object.values(value).every(isJsonValue)
  );
}

function cloneJsonValue<T extends JsonValue>(value: T): T {
  return structuredClone(value);
}
