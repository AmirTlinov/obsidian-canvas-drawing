import type { DrawingWorkspace, JsonObject, Rect } from "../core/index";
import type { CanvasSession } from "../view/canvas-session";

export const CANVAS_AGENT_CONTEXT_VERSION = 7 as const;

export interface CanvasAgentTurnContext {
  readonly canvasPath: string;
  readonly absoluteCanvasPath: string;
  readonly revision: string;
  readonly readonly: boolean;
  readonly viewport: Rect;
  readonly contextLabel: string;
  readonly nativeNodeIds: readonly string[];
  readonly nativeEdgeIds: readonly string[];
  readonly drawingElementIds: readonly string[];
  readonly workspace: DrawingWorkspace;
  readonly visualViewport: CanvasAgentVisualViewport | null;
  readonly applicationContext: string;
}

export interface CanvasAgentVisualViewport {
  readonly viewport: Rect;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

interface SelectedNativeNodeContext {
  readonly id: string;
  readonly title: string;
  readonly data: JsonObject | null;
}

interface SelectedNativeEdgeContext {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly label: string | null;
  readonly data: JsonObject;
}

/** Builds one immutable referent for the user message being submitted now. */
export function buildCanvasAgentTurnContext(
  session: CanvasSession,
  vaultRoot: string,
  visualViewport: CanvasAgentVisualViewport | null = null,
  resolveFilePath?: (path: string) => string
): CanvasAgentTurnContext {
  const snapshot = session.host.readSnapshot();
  const workspace = snapshot.workspace;
  const nativeSelection = session.host.getNativeSelection();
  const nativeNodeIds = [...nativeSelection.nodeIds].sort();
  const nativeEdgeIds = [...nativeSelection.edgeIds].sort();
  const drawingElementIds = [...session.getSelection()].sort();
  const nativeNodes = nativeNodeIds.map((id) => selectedNativeNode(session, id));
  const edgeById = new Map(
    session.host.listNativeEdgeData().map((edge) => [edge.id, edge])
  );
  const nativeEdges = nativeEdgeIds.flatMap((id) => {
    const edge = edgeById.get(id);
    if (edge === undefined) {
      return [];
    }
    return [{
      id: edge.id,
      fromNode: edge.fromNode,
      toNode: edge.toNode,
      label: typeof edge.data.label === "string" ? edge.data.label : null,
      data: edge.data
    } satisfies SelectedNativeEdgeContext];
  });
  const drawingById = new Map(
    workspace.document.elements.map((element) => [element.id, element])
  );
  const drawingElements = drawingElementIds.flatMap((id) => {
    const element = drawingById.get(id);
    return element === undefined ? [] : [element];
  });
  const endpointIds = new Set(
    nativeEdges.flatMap((edge) => [edge.fromNode, edge.toNode])
  );
  const endpointNodes = [...endpointIds]
    .filter((id) => !nativeNodeIds.includes(id))
    .map((id) => selectedNativeNode(session, id));
  const contextLabel = describeSelection(
    [...nativeNodes, ...endpointNodes],
    nativeEdges,
    drawingElements
  );
  const absoluteCanvasPath = resolveFilePath?.(session.filePath) ??
    `${vaultRoot.replace(/[\\/]+$/u, "")}/${session.filePath.replace(/^\/+/, "")}`;
  const viewport = visualViewport?.viewport ?? session.getViewportBounds();
  const payload = {
    contractVersion: CANVAS_AGENT_CONTEXT_VERSION,
    authority: "The current file and revision below supersede earlier thread state.",
    vaultRoot,
    canvasPath: session.filePath,
    absoluteCanvasPath,
    revision: snapshot.revision,
    readonly: session.readonly,
    viewport,
    visualViewport: visualViewport === null
      ? {
          attached: false,
          meaning: "The live Canvas image was unavailable for this turn."
        }
      : {
          attached: true,
          pixelWidth: visualViewport.pixelWidth,
          pixelHeight: visualViewport.pixelHeight,
          viewport: visualViewport.viewport,
          meaning:
            "The attached image is the live visible Canvas at this revision. Its pixels are authoritative for overlap, clipping, spacing and visual hierarchy."
        },
    referent: contextLabel,
    selection: {
      nativeNodes,
      nativeEdges,
      drawingElements,
      edgeEndpointNodes: endpointNodes
    }
  };
  const applicationContext = [
    `<canvas-application-context version="${String(CANVAS_AGENT_CONTEXT_VERSION)}">`,
    JSON.stringify(payload, null, 2),
    "</canvas-application-context>"
  ].join("\n");
  return {
    canvasPath: session.filePath,
    absoluteCanvasPath,
    revision: snapshot.revision,
    readonly: session.readonly,
    viewport,
    contextLabel,
    nativeNodeIds,
    nativeEdgeIds,
    drawingElementIds,
    workspace,
    visualViewport,
    applicationContext
  };
}

function selectedNativeNode(
  session: CanvasSession,
  id: string
): SelectedNativeNodeContext {
  const data = session.host.readNativeNodeData(id);
  return {
    id,
    title: canvasNodeTitle(data, id),
    data
  };
}

function describeSelection(
  nodes: readonly SelectedNativeNodeContext[],
  edges: readonly SelectedNativeEdgeContext[],
  drawingElements: readonly {
    readonly id: string;
    readonly type: string;
    readonly label?: string;
  }[]
): string {
  if (edges.length === 1) {
    const edge = edges[0];
    if (edge !== undefined) {
      const byId = new Map(nodes.map((node) => [node.id, node.title]));
      const from = byId.get(edge.fromNode) ?? shortId(edge.fromNode);
      const to = byId.get(edge.toNode) ?? shortId(edge.toNode);
      return `${from} —${edge.label ?? "связано с"}→ ${to}`;
    }
  }
  const names = [
    ...nodes.map((node) => node.title),
    ...drawingElements.map((element) =>
      element.label?.trim() || drawingTypeName(element.type)
    )
  ];
  if (names.length === 0) {
    return "Вся доска";
  }
  if (names.length <= 3) {
    return names.join(" · ");
  }
  return `${names.slice(0, 3).join(" · ")} · ещё ${String(names.length - 3)}`;
}

export function canvasNodeTitle(data: JsonObject | null, id: string): string {
  if (data === null) {
    return shortId(id);
  }
  if (typeof data.text === "string") {
    const firstLine = data.text
      .split(/\r?\n/u)
      .map((line) => cleanMarkdownTitle(line))
      .find((line) => line.length > 0);
    if (firstLine !== undefined) {
      return truncate(semanticLead(firstLine), 64);
    }
  }
  if (typeof data.file === "string") {
    return data.file
      .replaceAll("\\", "/")
      .split("/")
      .at(-1)
      ?.replace(/\.[^.]+$/u, "") ?? data.file;
  }
  if (typeof data.label === "string" && data.label.trim().length > 0) {
    return truncate(data.label.trim(), 64);
  }
  if (typeof data.url === "string") {
    return truncate(data.url, 64);
  }
  return shortId(id);
}

function cleanMarkdownTitle(value: string): string {
  return value
    .trim()
    .replace(/^#{1,6}\s+/u, "")
    .replace(/^[-*+]\s+/u, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/[*_`~]/gu, "")
    .trim();
}

function semanticLead(value: string): string {
  const separator = value.indexOf(":");
  if (separator >= 3 && separator <= 40) {
    return value.slice(0, separator).trim();
  }
  return value;
}

function drawingTypeName(type: string): string {
  const names: Record<string, string> = {
    shape: "Фигура",
    stroke: "Штрих",
    connector: "Визуальная связь",
    dimension: "Размер",
    angle: "Угол"
  };
  return names[type] ?? type;
}

function shortId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 10)}…`;
}

function truncate(value: string, length: number): string {
  return value.length <= length ? value : `${value.slice(0, length - 1)}…`;
}
