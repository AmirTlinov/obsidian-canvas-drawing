import type { JsonValue } from "../core/drawing-element";
import type { NativeCanvasEdgeData } from "../host/index";
import {
  CANVAS_WEB_NODE_KEY,
  CURRENT_CANVAS_WEB_SCHEMA
} from "./web-embed-document";

const CANVAS_WEB_EDGE_KEY = CANVAS_WEB_NODE_KEY;

export type CanvasWebRouteEnd = "from" | "to";
export type CanvasWebRouteDelivery = "event" | "state";

export interface CanvasWebRouteEndpoint {
  readonly end: CanvasWebRouteEnd;
  readonly port: string;
}

export interface CanvasWebRoute {
  readonly source: CanvasWebRouteEndpoint;
  readonly target: CanvasWebRouteEndpoint;
  readonly delivery: CanvasWebRouteDelivery;
}

export interface CanvasWebEdgeDocument {
  readonly schema: typeof CURRENT_CANVAS_WEB_SCHEMA;
  readonly routes: readonly CanvasWebRoute[];
}

/** A route after the native edge endpoints have supplied concrete node IDs. */
export interface ResolvedCanvasWebRoute {
  readonly id: string;
  readonly edgeId: string;
  readonly sourceNodeId: string;
  readonly sourcePort: string;
  readonly targetNodeId: string;
  readonly targetPort: string;
  readonly delivery: CanvasWebRouteDelivery;
}

class CanvasWebRouteError extends Error {
  constructor(
    readonly code:
      | "invalid_canvas_web_route"
      | "unsupported_canvas_web_route",
    message: string
  ) {
    super(message);
    this.name = "CanvasWebRouteError";
  }
}

export function decodeCanvasWebEdgeDocument(
  value: JsonValue
): CanvasWebEdgeDocument {
  const root = expectRecord(value, CANVAS_WEB_EDGE_KEY);
  if (root.schema !== CURRENT_CANVAS_WEB_SCHEMA) {
    throw new CanvasWebRouteError(
      "unsupported_canvas_web_route",
      `${CANVAS_WEB_EDGE_KEY}.schema must be ${String(
        CURRENT_CANVAS_WEB_SCHEMA
      )}.`
    );
  }
  if (!Array.isArray(root.routes) || root.routes.length === 0) {
    throw invalid(`${CANVAS_WEB_EDGE_KEY}.routes must be a non-empty array.`);
  }
  const routes = root.routes.map((route, index) =>
    decodeRoute(route, `${CANVAS_WEB_EDGE_KEY}.routes[${String(index)}]`)
  );
  const identities = new Set<string>();
  for (const route of routes) {
    const identity = endpointIdentity(route.source) + endpointIdentity(route.target);
    if (identities.has(identity)) {
      throw invalid(
        `${CANVAS_WEB_EDGE_KEY}.routes must not repeat the same source and target ports.`
      );
    }
    identities.add(identity);
  }
  return {
    schema: CURRENT_CANVAS_WEB_SCHEMA,
    routes: Object.freeze(routes)
  };
}

export function resolveCanvasWebEdgeRoutes(
  edge: NativeCanvasEdgeData
): readonly ResolvedCanvasWebRoute[] {
  const extension = edge.data[CANVAS_WEB_EDGE_KEY];
  if (extension === undefined) {
    return [];
  }
  const document = decodeCanvasWebEdgeDocument(extension);
  return Object.freeze(
    document.routes.map((route) => {
      const sourceNodeId = nodeIdAt(edge, route.source.end);
      const targetNodeId = nodeIdAt(edge, route.target.end);
      return Object.freeze({
        id: routeIdentity(edge.id, sourceNodeId, targetNodeId, route),
        edgeId: edge.id,
        sourceNodeId,
        sourcePort: route.source.port,
        targetNodeId,
        targetPort: route.target.port,
        delivery: route.delivery
      });
    })
  );
}

function decodeRoute(value: unknown, path: string): CanvasWebRoute {
  const route = expectRecord(value, path);
  const source = decodeEndpoint(route.source, `${path}.source`);
  const target = decodeEndpoint(route.target, `${path}.target`);
  if (source.end === target.end) {
    throw invalid(
      `${path} must travel between the native edge's "from" and "to" endpoints.`
    );
  }
  return {
    source,
    target,
    delivery:
      route.delivery === undefined
        ? "event"
        : expectDelivery(route.delivery, `${path}.delivery`)
  };
}

function decodeEndpoint(
  value: unknown,
  path: string
): CanvasWebRouteEndpoint {
  const endpoint = expectRecord(value, path);
  return {
    end: expectEnd(endpoint.end, `${path}.end`),
    port: expectPort(endpoint.port, `${path}.port`)
  };
}

function expectEnd(value: unknown, path: string): CanvasWebRouteEnd {
  if (value !== "from" && value !== "to") {
    throw invalid(`${path} must be "from" or "to".`);
  }
  return value;
}

function expectDelivery(
  value: unknown,
  path: string
): CanvasWebRouteDelivery {
  if (value !== "event" && value !== "state") {
    throw invalid(`${path} must be "event" or "state".`);
  }
  return value;
}

function expectPort(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(`${path} must be a non-empty string.`);
  }
  return value;
}

function expectRecord(
  value: unknown,
  path: string
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid(`${path} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function nodeIdAt(
  edge: NativeCanvasEdgeData,
  end: CanvasWebRouteEnd
): string {
  return end === "from" ? edge.fromNode : edge.toNode;
}

function endpointIdentity(endpoint: CanvasWebRouteEndpoint): string {
  return `${String(endpoint.end.length)}:${endpoint.end}${String(endpoint.port.length)}:${endpoint.port}`;
}

function routeIdentity(
  edgeId: string,
  sourceNodeId: string,
  targetNodeId: string,
  route: CanvasWebRoute
): string {
  return `${lengthPrefixed(edgeId)}${lengthPrefixed(sourceNodeId)}${lengthPrefixed(targetNodeId)}${endpointIdentity(route.source)}${endpointIdentity(route.target)}`;
}

function lengthPrefixed(value: string): string {
  return `${String(value.length)}:${value}`;
}

function invalid(message: string): CanvasWebRouteError {
  return new CanvasWebRouteError("invalid_canvas_web_route", message);
}
