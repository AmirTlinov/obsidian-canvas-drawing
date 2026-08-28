import type { CanvasHost, NativeCanvasEdgeData } from "../host/index";
import {
  resolveCanvasWebEdgeRoutes,
  type ResolvedCanvasWebRoute
} from "./web-embed-route";

export const CANVAS_WEB_BRIDGE_CHANNEL = "canvas-web" as const;
export const CURRENT_CANVAS_WEB_BRIDGE_SCHEMA = 1 as const;

export interface CanvasWebRuntimeAddress {
  readonly channel: typeof CANVAS_WEB_BRIDGE_CHANNEL;
  readonly schema: typeof CURRENT_CANVAS_WEB_BRIDGE_SCHEMA;
  readonly nodeId: string;
  readonly token: string;
}

/** The mount-owned endpoint used by exactly one iframe for one native node. */
export interface CanvasWebNodeBridge {
  attach(frame: HTMLIFrameElement): void;
  beginDocument(): CanvasWebRuntimeAddress;
  suspend(): void;
  release(): void;
}

interface CanvasWebNodeSession {
  readonly nodeId: string;
  frame: HTMLIFrameElement | null;
  contentWindow: Window | null;
  token: string | null;
  ready: boolean;
  released: boolean;
}

interface CanvasWebBridgeMessage {
  readonly channel: typeof CANVAS_WEB_BRIDGE_CHANNEL;
  readonly schema: typeof CURRENT_CANVAS_WEB_BRIDGE_SCHEMA;
  readonly nodeId: string;
  readonly token: string;
  readonly kind: "ready" | "emit";
  readonly port?: string;
  readonly json?: string;
}

/**
 * One host-owned data plane for one open Canvas. Native edges supply topology;
 * sandboxed frames can only emit and receive JSON through their named ports.
 */
export class CanvasWebRouteBroker {
  private readonly sessions = new Map<string, CanvasWebNodeSession>();
  private readonly sourceWindows = new Map<Window, CanvasWebNodeSession>();
  private readonly outputState = new Map<string, string>();
  private routes = new Map<string, ResolvedCanvasWebRoute>();
  private routesBySource = new Map<string, readonly ResolvedCanvasWebRoute[]>();
  private parentWindow: Window | null = null;
  private routeErrors = new Set<string>();
  private disposed = false;

  constructor(private readonly host: CanvasHost) {
    this.reconcile(host.listNativeEdgeData());
  }

  openNode(nodeId: string): CanvasWebNodeBridge {
    this.assertLive();
    if (this.sessions.has(nodeId)) {
      throw new Error(`Canvas web node "${nodeId}" is already connected.`);
    }
    const session: CanvasWebNodeSession = {
      nodeId,
      frame: null,
      contentWindow: null,
      token: null,
      ready: false,
      released: false
    };
    this.sessions.set(nodeId, session);
    return {
      attach: (frame) => this.attach(session, frame),
      beginDocument: () => this.beginDocument(session),
      suspend: () => this.suspend(session),
      release: () => this.release(session)
    };
  }

  reconcile(
    edges: readonly NativeCanvasEdgeData[] = this.host.listNativeEdgeData()
  ): void {
    if (this.disposed) {
      return;
    }
    const previousRoutes = this.routes;
    const next = new Map<string, ResolvedCanvasWebRoute>();
    const nextErrors = new Set<string>();
    for (const edge of edges) {
      try {
        for (const route of resolveCanvasWebEdgeRoutes(edge)) {
          next.set(route.id, route);
        }
      } catch (error) {
        const message = `edge ${edge.id}: ${errorMessage(error)}`;
        nextErrors.add(message);
        if (!this.routeErrors.has(message)) {
          console.error("Canvas web route ignored:", error);
        }
      }
    }

    for (const [id, previous] of previousRoutes) {
      const replacement = next.get(id);
      if (
        previous.delivery === "state" &&
        (replacement === undefined || replacement.delivery !== "state")
      ) {
        this.withdraw(previous);
      }
    }

    this.routes = next;
    this.routesBySource = indexRoutesBySource(next.values());
    this.routeErrors = nextErrors;

    for (const [id, route] of next) {
      const previous = previousRoutes.get(id);
      if (
        route.delivery === "state" &&
        (previous === undefined || previous.delivery !== "state")
      ) {
        this.deliverCached(route);
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.parentWindow !== null) {
      this.parentWindow.removeEventListener("message", this.handleMessage);
    }
    for (const session of this.sessions.values()) {
      session.released = true;
      session.ready = false;
      session.token = null;
    }
    this.sessions.clear();
    this.sourceWindows.clear();
    this.outputState.clear();
    this.routes.clear();
    this.routesBySource.clear();
    this.routeErrors.clear();
    this.parentWindow = null;
  }

  private readonly handleMessage = (event: MessageEvent<unknown>): void => {
    if (this.disposed || !isObject(event.data)) {
      return;
    }
    const source = event.source;
    if (source === null || !("postMessage" in source)) {
      return;
    }
    const session = this.sourceWindows.get(source as Window);
    if (session === undefined || session.released) {
      return;
    }
    const message = decodeBridgeMessage(event.data);
    if (
      message === null ||
      message.nodeId !== session.nodeId ||
      message.token !== session.token
    ) {
      return;
    }
    if (message.kind === "ready") {
      if (session.ready) {
        return;
      }
      session.ready = true;
      this.replayIncomingState(session.nodeId);
      return;
    }
    if (
      message.port === undefined ||
      message.json === undefined ||
      !isJsonText(message.json)
    ) {
      return;
    }
    this.emit(session.nodeId, message.port, message.json);
  };

  private attach(
    session: CanvasWebNodeSession,
    frame: HTMLIFrameElement
  ): void {
    this.assertSession(session);
    const parentWindow = frame.ownerDocument.defaultView;
    if (parentWindow === null) {
      throw new Error("Canvas web iframe has no parent window.");
    }
    if (this.parentWindow === null) {
      this.parentWindow = parentWindow;
      parentWindow.addEventListener("message", this.handleMessage);
    } else if (this.parentWindow !== parentWindow) {
      throw new Error("Canvas web nodes from one host must share one window.");
    }
    session.frame = frame;
    this.refreshContentWindow(session);
  }

  private beginDocument(
    session: CanvasWebNodeSession
  ): CanvasWebRuntimeAddress {
    this.assertSession(session);
    this.refreshContentWindow(session);
    const parentWindow = this.parentWindow;
    if (parentWindow === null) {
      throw new Error("Canvas web iframe is not attached.");
    }
    session.ready = false;
    session.token = secureToken(parentWindow);
    return Object.freeze({
      channel: CANVAS_WEB_BRIDGE_CHANNEL,
      schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
      nodeId: session.nodeId,
      token: session.token
    });
  }

  private suspend(session: CanvasWebNodeSession): void {
    if (session.released) {
      return;
    }
    session.ready = false;
    session.token = null;
  }

  private release(session: CanvasWebNodeSession): void {
    if (session.released) {
      return;
    }
    session.released = true;
    session.ready = false;
    session.token = null;
    if (session.contentWindow !== null) {
      this.sourceWindows.delete(session.contentWindow);
    }
    this.sessions.delete(session.nodeId);
    session.contentWindow = null;
    session.frame = null;
  }

  private refreshContentWindow(session: CanvasWebNodeSession): void {
    const next = session.frame?.contentWindow ?? null;
    if (next === null) {
      throw new Error("Canvas web iframe has no content window.");
    }
    if (session.contentWindow === next) {
      return;
    }
    if (session.contentWindow !== null) {
      this.sourceWindows.delete(session.contentWindow);
    }
    const existing = this.sourceWindows.get(next);
    if (existing !== undefined && existing !== session) {
      throw new Error("Canvas web iframe window is already connected.");
    }
    session.contentWindow = next;
    this.sourceWindows.set(next, session);
  }

  private emit(nodeId: string, port: string, json: string): void {
    const source = portIdentity(nodeId, port);
    this.outputState.set(source, json);
    for (const route of this.routesBySource.get(source) ?? []) {
      this.deliver(route, json);
    }
  }

  private replayIncomingState(nodeId: string): void {
    for (const route of this.routes.values()) {
      if (route.targetNodeId === nodeId && route.delivery === "state") {
        this.deliverCached(route);
      }
    }
  }

  private deliverCached(route: ResolvedCanvasWebRoute): void {
    const json = this.outputState.get(
      portIdentity(route.sourceNodeId, route.sourcePort)
    );
    if (json !== undefined) {
      this.deliver(route, json);
    }
  }

  private deliver(route: ResolvedCanvasWebRoute, json: string): void {
    const target = this.sessions.get(route.targetNodeId);
    if (
      target === undefined ||
      !target.ready ||
      target.token === null ||
      target.contentWindow === null
    ) {
      return;
    }
    target.contentWindow.postMessage(
      {
        channel: CANVAS_WEB_BRIDGE_CHANNEL,
        schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
        nodeId: target.nodeId,
        token: target.token,
        kind: "deliver",
        routeId: route.id,
        edgeId: route.edgeId,
        port: route.targetPort,
        source: {
          nodeId: route.sourceNodeId,
          port: route.sourcePort
        },
        delivery: route.delivery,
        json
      },
      "*"
    );
  }

  private withdraw(route: ResolvedCanvasWebRoute): void {
    const target = this.sessions.get(route.targetNodeId);
    if (
      target === undefined ||
      !target.ready ||
      target.token === null ||
      target.contentWindow === null
    ) {
      return;
    }
    target.contentWindow.postMessage(
      {
        channel: CANVAS_WEB_BRIDGE_CHANNEL,
        schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
        nodeId: target.nodeId,
        token: target.token,
        kind: "withdraw",
        routeId: route.id
      },
      "*"
    );
  }

  private assertSession(session: CanvasWebNodeSession): void {
    this.assertLive();
    if (session.released || this.sessions.get(session.nodeId) !== session) {
      throw new Error(`Canvas web node "${session.nodeId}" is disconnected.`);
    }
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("Canvas web route broker has been disposed.");
    }
  }
}

function indexRoutesBySource(
  routes: Iterable<ResolvedCanvasWebRoute>
): Map<string, readonly ResolvedCanvasWebRoute[]> {
  const mutable = new Map<string, ResolvedCanvasWebRoute[]>();
  for (const route of routes) {
    const key = portIdentity(route.sourceNodeId, route.sourcePort);
    const existing = mutable.get(key);
    if (existing === undefined) {
      mutable.set(key, [route]);
    } else {
      existing.push(route);
    }
  }
  return new Map(
    [...mutable].map(([key, values]) => [key, Object.freeze(values)])
  );
}

function decodeBridgeMessage(value: object): CanvasWebBridgeMessage | null {
  const message = value as Record<string, unknown>;
  if (
    message.channel !== CANVAS_WEB_BRIDGE_CHANNEL ||
    message.schema !== CURRENT_CANVAS_WEB_BRIDGE_SCHEMA ||
    typeof message.nodeId !== "string" ||
    typeof message.token !== "string" ||
    (message.kind !== "ready" && message.kind !== "emit")
  ) {
    return null;
  }
  if (message.kind === "ready") {
    return {
      channel: CANVAS_WEB_BRIDGE_CHANNEL,
      schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
      nodeId: message.nodeId,
      token: message.token,
      kind: "ready"
    };
  }
  if (typeof message.port !== "string" || message.port.length === 0) {
    return null;
  }
  if (typeof message.json !== "string") {
    return null;
  }
  return {
    channel: CANVAS_WEB_BRIDGE_CHANNEL,
    schema: CURRENT_CANVAS_WEB_BRIDGE_SCHEMA,
    nodeId: message.nodeId,
    token: message.token,
    kind: "emit",
    port: message.port,
    json: message.json
  };
}

function isJsonText(value: string): boolean {
  try {
    return isJsonValue(JSON.parse(value) as unknown, new Set<object>());
  } catch {
    return false;
  }
}

function isJsonValue(value: unknown, seen: Set<object>): boolean {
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
  if (typeof value !== "object" || seen.has(value)) {
    return false;
  }
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((entry) => isJsonValue(entry, seen))
    : Object.values(value).every((entry) => isJsonValue(entry, seen));
  seen.delete(value);
  return valid;
}

function secureToken(window: Window): string {
  const bytes = new Uint8Array(24);
  window.crypto.getRandomValues(bytes);
  return [...bytes]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function portIdentity(nodeId: string, port: string): string {
  return `${String(nodeId.length)}:${nodeId}${String(port.length)}:${port}`;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
