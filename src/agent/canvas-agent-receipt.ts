import type {
  DrawingElement,
  DrawingWorkspace,
  JsonObject,
  NativeCanvasEdge,
  NativeCanvasNode
} from "../core/index";
import { canvasNodeTitle } from "./canvas-agent-context";

export interface CanvasAgentReceipt {
  readonly text: string;
  readonly revision: string;
}

export interface CanvasAgentNativeDataSnapshot {
  readonly nodes: readonly JsonObject[];
  readonly edges: readonly JsonObject[];
}

type IdentifiedJsonObject = JsonObject & { readonly id: string };

/** Derives a human receipt from the authoritative before/after workspaces. */
export function createCanvasAgentReceipt(input: {
  readonly before: DrawingWorkspace;
  readonly after: DrawingWorkspace;
  readonly beforeNativeData?: CanvasAgentNativeDataSnapshot;
  readonly afterNativeData?: CanvasAgentNativeDataSnapshot;
  readonly revision: string;
}): CanvasAgentReceipt | null {
  const createdNodes = createdById(
    input.before.nativeNodes,
    input.after.nativeNodes
  );
  const deletedNodes = createdById(
    input.after.nativeNodes,
    input.before.nativeNodes
  );
  const updatedNodes = updatedById(
    input.before.nativeNodes,
    input.after.nativeNodes
  );
  const createdEdges = createdById(
    input.before.nativeEdges,
    input.after.nativeEdges
  );
  const deletedEdges = createdById(
    input.after.nativeEdges,
    input.before.nativeEdges
  );
  const updatedEdges = updatedById(
    input.before.nativeEdges,
    input.after.nativeEdges
  );
  const createdDrawing = createdById(
    input.before.document.elements,
    input.after.document.elements
  );
  const deletedDrawing = createdById(
    input.after.document.elements,
    input.before.document.elements
  );
  const updatedDrawing = updatedById(
    input.before.document.elements,
    input.after.document.elements
  );
  const beforeRawNodes = identified(input.beforeNativeData?.nodes ?? []);
  const afterRawNodes = identified(input.afterNativeData?.nodes ?? []);
  const beforeRawEdges = identified(input.beforeNativeData?.edges ?? []);
  const afterRawEdges = identified(input.afterNativeData?.edges ?? []);
  const createdRawNodes = createdById(beforeRawNodes, afterRawNodes);
  const updatedRawNodes = updatedById(
    beforeRawNodes,
    afterRawNodes
  );
  const createdRawEdges = createdById(beforeRawEdges, afterRawEdges);
  const updatedRawEdges = updatedById(
    beforeRawEdges,
    afterRawEdges
  );
  const interactiveNativeNodeIds = interactiveNodeIds({
    afterNodes: afterRawNodes,
    changedNodes: [...createdRawNodes, ...updatedRawNodes],
    changedEdges: [...createdRawEdges, ...updatedRawEdges]
  });
  const webChanged = interactiveNativeNodeIds.length > 0;

  if (
    createdNodes.length === 0 &&
    deletedNodes.length === 0 &&
    updatedNodes.length === 0 &&
    createdEdges.length === 0 &&
    deletedEdges.length === 0 &&
    updatedEdges.length === 0 &&
    createdDrawing.length === 0 &&
    deletedDrawing.length === 0 &&
    updatedDrawing.length === 0 &&
    !webChanged
  ) {
    return null;
  }

  const text = describeDelta({
    after: input.after,
    createdNodes,
    deletedNodes,
    updatedNodes,
    createdEdges,
    deletedEdges,
    updatedEdges,
    createdDrawing,
    deletedDrawing,
    updatedDrawing,
    interactiveNativeNodeIds
  });
  return {
    text,
    revision: input.revision
  };
}

function describeDelta(input: {
  readonly after: DrawingWorkspace;
  readonly createdNodes: readonly NativeCanvasNode[];
  readonly deletedNodes: readonly NativeCanvasNode[];
  readonly updatedNodes: readonly NativeCanvasNode[];
  readonly createdEdges: readonly NativeCanvasEdge[];
  readonly deletedEdges: readonly NativeCanvasEdge[];
  readonly updatedEdges: readonly NativeCanvasEdge[];
  readonly createdDrawing: readonly DrawingElement[];
  readonly deletedDrawing: readonly DrawingElement[];
  readonly updatedDrawing: readonly DrawingElement[];
  readonly interactiveNativeNodeIds: readonly string[];
}): string {
  if (input.interactiveNativeNodeIds.length > 0) {
    const byId = new Map(input.after.nativeNodes.map((node) => [node.id, node]));
    const titles = input.interactiveNativeNodeIds.flatMap((id) => {
      const node = byId.get(id);
      return node === undefined ? [] : [nodeTitle(node)];
    });
    return titles.length === 1
      ? `Интерактивный пример «${titles[0] ?? "Canvas"}» готов.`
      : `Интерактивные поверхности готовы: ${joinTitles(titles)}.`;
  }
  const bridge = describeSingleBridge(
    input.after,
    input.createdNodes,
    input.createdEdges
  );
  if (bridge !== null) {
    return bridge;
  }
  if (input.createdNodes.length > 0) {
    const titles = input.createdNodes.map(nodeTitle);
    const relationCount = input.createdEdges.length;
    return relationCount === 0
      ? `Добавлено: ${joinTitles(titles)}.`
      : `Добавлено: ${joinTitles(titles)}; отношений — ${String(relationCount)}.`;
  }
  if (input.updatedNodes.length > 0) {
    return `Обновлено: ${joinTitles(input.updatedNodes.map(nodeTitle))}.`;
  }
  if (input.deletedNodes.length > 0) {
    return `Убрано: ${joinTitles(input.deletedNodes.map(nodeTitle))}.`;
  }
  if (input.createdEdges.length > 0) {
    return relationPhrase("Добавлено", input.createdEdges.length);
  }
  if (input.deletedEdges.length > 0) {
    return relationPhrase("Убрано", input.deletedEdges.length);
  }
  const drawingChanged =
    input.createdDrawing.length +
    input.deletedDrawing.length +
    input.updatedDrawing.length;
  if (drawingChanged > 0) {
    return describeDrawingDelta(
      input.createdDrawing,
      input.updatedDrawing,
      input.deletedDrawing
    );
  }
  if (input.updatedEdges.length > 0) {
    return relationPhrase("Обновлено", input.updatedEdges.length);
  }
  return "Canvas обновлён.";
}

function describeDrawingDelta(
  created: readonly DrawingElement[],
  updated: readonly DrawingElement[],
  deleted: readonly DrawingElement[]
): string {
  if (created.length > 0) {
    const kinds = [...new Set(created.map(drawingName))];
    return `Добавлено на чертёж: ${kinds.join(", ")}.`;
  }
  if (updated.length > 0) {
    return `Обновлено на чертеже: ${[...new Set(updated.map(drawingName))].join(", ")}.`;
  }
  return `Убрано с чертежа: ${[...new Set(deleted.map(drawingName))].join(", ")}.`;
}

function drawingName(element: DrawingElement): string {
  if (element.type === "opaque") {
    return "элемент";
  }
  if (element.type === "stroke") {
    return element.brush === "marker" ? "маркер" : "штрих";
  }
  if (element.type === "shape") {
    return element.label?.trim() || `фигура ${element.shape}`;
  }
  const names: Record<string, string> = {
    connector: "визуальная связь",
    dimension: "размер",
    angle: "угол"
  };
  return element.label?.trim() || names[element.type] || element.type;
}

function interactiveNodeIds(input: {
  readonly afterNodes: readonly IdentifiedJsonObject[];
  readonly changedNodes: readonly IdentifiedJsonObject[];
  readonly changedEdges: readonly IdentifiedJsonObject[];
}): readonly string[] {
  const afterById = new Map(input.afterNodes.map((node) => [node.id, node]));
  const ids = new Set(
    input.changedNodes
      .filter(hasCanvasWeb)
      .map((node) => node.id)
  );
  for (const edge of input.changedEdges.filter(hasCanvasWeb)) {
    for (const endpoint of [edge.fromNode, edge.toNode]) {
      if (
        typeof endpoint === "string" &&
        hasCanvasWeb(afterById.get(endpoint))
      ) {
        ids.add(endpoint);
      }
    }
  }
  return [...ids];
}

function hasCanvasWeb(value: JsonObject | undefined): boolean {
  const extension = value?.["canvas-web"];
  return (
    typeof extension === "object" &&
    extension !== null &&
    !Array.isArray(extension)
  );
}

function identified(
  values: readonly JsonObject[]
): readonly IdentifiedJsonObject[] {
  return values.filter(
    (value): value is IdentifiedJsonObject => typeof value.id === "string"
  );
}

function describeSingleBridge(
  after: DrawingWorkspace,
  createdNodes: readonly NativeCanvasNode[],
  createdEdges: readonly NativeCanvasEdge[]
): string | null {
  if (createdNodes.length !== 1 || createdEdges.length !== 2) {
    return null;
  }
  const bridge = createdNodes[0];
  if (bridge === undefined) {
    return null;
  }
  const incident = createdEdges.filter(
    (edge) => edge.fromNode === bridge.id || edge.toNode === bridge.id
  );
  if (incident.length !== 2) {
    return null;
  }
  const otherIds = [
    incident[0]?.fromNode === bridge.id
      ? incident[0].toNode
      : incident[0]?.fromNode,
    incident[1]?.fromNode === bridge.id
      ? incident[1].toNode
      : incident[1]?.fromNode
  ].filter((id): id is string => typeof id === "string");
  if (otherIds.length !== 2 || otherIds[0] === otherIds[1]) {
    return null;
  }
  const byId = new Map(after.nativeNodes.map((node) => [node.id, node]));
  const left = byId.get(otherIds[0] ?? "");
  const right = byId.get(otherIds[1] ?? "");
  if (left === undefined || right === undefined) {
    return null;
  }
  return `«${nodeTitle(bridge)}» теперь связывает «${nodeTitle(left)}» и «${nodeTitle(right)}».`;
}

function nodeTitle(node: NativeCanvasNode): string {
  return canvasNodeTitle(node as unknown as JsonObject, node.id);
}

function createdById<T extends { readonly id: string }>(
  before: readonly T[],
  after: readonly T[]
): readonly T[] {
  const previous = new Set(before.map((value) => value.id));
  return after.filter((value) => !previous.has(value.id));
}

function updatedById<T extends { readonly id: string }>(
  before: readonly T[],
  after: readonly T[]
): readonly T[] {
  const previous = new Map(before.map((value) => [value.id, value]));
  return after.filter((value) => {
    const old = previous.get(value.id);
    return old !== undefined && JSON.stringify(old) !== JSON.stringify(value);
  });
}

function joinTitles(titles: readonly string[]): string {
  const quoted = titles.slice(0, 3).map((title) => `«${title}»`);
  if (titles.length > 3) {
    quoted.push(`ещё ${String(titles.length - 3)}`);
  }
  return quoted.join(", ");
}

function relationPhrase(verb: string, count: number): string {
  return `${verb} ${String(count)} ${russianCount(count, "отношение", "отношения", "отношений")}.`;
}

function russianCount(
  count: number,
  one: string,
  few: string,
  many: string
): string {
  const lastTwo = count % 100;
  if (lastTwo >= 11 && lastTwo <= 14) {
    return many;
  }
  const last = count % 10;
  if (last === 1) {
    return one;
  }
  return last >= 2 && last <= 4 ? few : many;
}
