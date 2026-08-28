import type { JsonValue } from "../core/drawing-element";
import type {
  CanvasHost,
  NativeCanvasContentNode,
  NativeCanvasContentNodeMount,
  NativeCanvasContentPresentation
} from "../host/index";
import {
  CanvasWebRouteBroker,
  type CanvasWebNodeBridge
} from "./web-embed-broker";
import { CANVAS_WEB_NODE_KEY } from "./web-embed-document";

export interface CanvasWebSurfaceMount {
  readonly presentation: NativeCanvasContentPresentation;
  release(): void;
}

export interface CanvasWebSurfaceMounter {
  mount(
    parent: HTMLElement,
    node: NativeCanvasContentNode,
    document: JsonValue,
    bridge: CanvasWebNodeBridge
  ): CanvasWebSurfaceMount;
}

/** Maps node-local canvas-web declarations onto native content-node leases. */
export class CanvasWebCanvasMountRegistry {
  private readonly hosts = new Map<CanvasHost, CanvasWebHostMount>();

  constructor(private readonly surfaces: CanvasWebSurfaceMounter) {}

  openHost(host: CanvasHost): void {
    this.closeHost(host);
    this.hosts.set(host, new CanvasWebHostMount(host, this.surfaces));
  }

  closeHost(host: CanvasHost): void {
    this.hosts.get(host)?.dispose();
    this.hosts.delete(host);
  }

  dispose(): void {
    for (const mount of this.hosts.values()) {
      mount.dispose();
    }
    this.hosts.clear();
  }
}

class CanvasWebHostMount {
  private readonly mounts = new Map<string, CanvasWebNodeMount>();
  private readonly broker: CanvasWebRouteBroker;
  private readonly unsubscribeNodes: () => void;
  private readonly unsubscribeHost: () => void;
  private disposed = false;

  constructor(
    private readonly host: CanvasHost,
    private readonly surfaces: CanvasWebSurfaceMounter
  ) {
    this.broker = new CanvasWebRouteBroker(host);
    this.unsubscribeHost = host.subscribe((event) => {
      if (event.source === "closed") {
        this.dispose();
      } else if (event.source === "selection") {
        this.syncSelection();
      } else if (
        event.source === "loaded" ||
        event.source === "committed" ||
        event.source === "undo" ||
        event.source === "redo" ||
        event.source === "native"
      ) {
        this.broker.reconcile();
        this.reconcile(host.listNativeContentNodes());
      }
    });
    this.unsubscribeNodes = host.observeNativeContentNodes((nodes) => {
      this.reconcile(nodes);
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeNodes();
    this.unsubscribeHost();
    for (const mount of this.mounts.values()) {
      mount.dispose();
    }
    this.mounts.clear();
    this.broker.dispose();
  }

  private reconcile(nodes: readonly NativeCanvasContentNode[]): void {
    if (this.disposed) {
      return;
    }
    const candidates = new Map<string, CanvasWebCandidate>();
    for (const node of nodes) {
      const data = this.host.readNativeNodeData(node.id);
      const document = data?.[CANVAS_WEB_NODE_KEY];
      if (document === undefined) {
        continue;
      }
      candidates.set(node.id, {
        node,
        document,
        identity: `${contentIdentity(node)}:${JSON.stringify(document)}`
      });
    }

    for (const [nodeId, mount] of this.mounts) {
      const candidate = candidates.get(nodeId);
      if (candidate === undefined || candidate.identity !== mount.identity) {
        mount.dispose();
        this.mounts.delete(nodeId);
      }
    }
    for (const candidate of candidates.values()) {
      if (this.mounts.has(candidate.node.id)) {
        continue;
      }
      const hostMount = this.host.acquireNativeContentNodeMount(
        candidate.node.id
      );
      if (hostMount === null) {
        continue;
      }
      let bridge: CanvasWebNodeBridge | null = null;
      try {
        bridge = this.broker.openNode(candidate.node.id);
        this.mounts.set(
          candidate.node.id,
          new CanvasWebNodeMount(
            candidate,
            hostMount,
            this.surfaces,
            bridge
          )
        );
      } catch (error) {
        bridge?.release();
        hostMount.release();
        console.error("Canvas web surface failed to mount:", error);
      }
    }
    this.syncSelection();
  }

  private syncSelection(): void {
    if (this.disposed) {
      return;
    }
    const selected = new Set(this.host.getNativeSelection().nodeIds);
    for (const [id, mount] of this.mounts) {
      mount.setInteractive(selected.has(id));
    }
  }
}

interface CanvasWebCandidate {
  readonly node: NativeCanvasContentNode;
  readonly document: JsonValue;
  readonly identity: string;
}

class CanvasWebNodeMount {
  readonly identity: string;
  private readonly surface: CanvasWebSurfaceMount;
  private interactive = false;
  private disposed = false;

  constructor(
    candidate: CanvasWebCandidate,
    private readonly hostMount: NativeCanvasContentNodeMount,
    surfaces: CanvasWebSurfaceMounter,
    private readonly bridge: CanvasWebNodeBridge
  ) {
    this.identity = candidate.identity;
    this.surface = surfaces.mount(
      hostMount.parent,
      candidate.node,
      candidate.document,
      bridge
    );
    this.hostMount.setPresentation(this.surface.presentation);
  }

  setInteractive(interactive: boolean): void {
    // A widget follows the same native Canvas rhythm as every other embedded
    // card: the unselected surface belongs to move/select, while selection
    // hands its interior to the controls. The optional native grip remains a
    // precise move target while the selected interior is interactive.
    const next = interactive;
    if (this.disposed) {
      return;
    }
    if (next === this.interactive) {
      if (next) {
        this.hostMount.setInteractive(true);
      }
      return;
    }
    this.hostMount.setInteractive(next);
    this.interactive = next;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    try {
      this.surface.release();
    } finally {
      try {
        this.bridge.release();
      } finally {
        this.hostMount.release();
      }
    }
  }
}

function contentIdentity(node: NativeCanvasContentNode): string {
  return node.type === "file"
    ? `file:${node.file}`
    : `text:${node.text}`;
}
