import type {
  CanvasHost,
  NativeCanvasContentNode,
  NativeCanvasContentNodeMount,
  NativeCanvasFileNode
} from "../host/index";
import type { NotebookSurface } from "./notebook-surface";

export interface NotebookSurfaceMount {
  readonly surface: NotebookSurface;
  release(): void;
}

export interface NotebookSurfaceMounter {
  mount(
    parent: HTMLElement,
    notebookPath: string
  ): Promise<NotebookSurfaceMount>;
}

/**
 * Owns the Canvas-card side of notebook mounting. It translates native file
 * node lifecycles into surface leases without acquiring notebook, runtime, or
 * research responsibilities.
 */
export class NotebookCanvasMountRegistry {
  private readonly hosts = new Map<CanvasHost, CanvasNotebookHostMount>();

  constructor(private readonly surfaces: NotebookSurfaceMounter) {}

  openHost(host: CanvasHost): void {
    this.closeHost(host);
    this.hosts.set(
      host,
      new CanvasNotebookHostMount(host, this.surfaces)
    );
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

class CanvasNotebookHostMount {
  private readonly cards = new Map<string, CanvasNotebookCardMount>();
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(
    private readonly host: CanvasHost,
    private readonly surfaces: NotebookSurfaceMounter
  ) {
    this.unsubscribe = host.observeNativeContentNodes((nodes) => {
      this.reconcile(nodes);
    });
    this.reconcile(host.listNativeContentNodes());
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribe();
    for (const card of this.cards.values()) {
      card.dispose();
    }
    this.cards.clear();
  }

  private reconcile(nodes: readonly NativeCanvasContentNode[]): void {
    if (this.disposed) {
      return;
    }
    const notebooks = new Map(
      nodes
        .filter(
          (node): node is NativeCanvasFileNode =>
            node.type === "file" &&
            node.file.toLowerCase().endsWith(".ipynb")
        )
        .map((node) => [node.id, node])
    );
    for (const [nodeId, card] of this.cards) {
      const node = notebooks.get(nodeId);
      if (node === undefined || node.file !== card.file) {
        card.dispose();
        this.cards.delete(nodeId);
      }
    }
    for (const node of notebooks.values()) {
      if (this.cards.has(node.id)) {
        continue;
      }
      const hostMount = this.host.acquireNativeContentNodeMount(node.id);
      if (hostMount !== null) {
        this.cards.set(
          node.id,
          new CanvasNotebookCardMount(
            node.file,
            hostMount,
            this.surfaces
          )
        );
      }
    }
  }
}

class CanvasNotebookCardMount {
  private surface: NotebookSurfaceMount | null = null;
  private disposed = false;

  constructor(
    readonly file: string,
    private readonly hostMount: NativeCanvasContentNodeMount,
    surfaces: NotebookSurfaceMounter
  ) {
    void surfaces.mount(hostMount.parent, file).then(
      (surface) => {
        if (this.disposed) {
          surface.release();
        } else {
          this.surface = surface;
        }
      },
      (error: unknown) => {
        if (!this.disposed) {
          renderNotebookMountError(hostMount.parent, error);
        }
      }
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.surface?.release();
    this.surface = null;
    this.hostMount.release();
  }
}

export function renderNotebookMountError(
  parent: HTMLElement,
  error: unknown
): void {
  const message = parent.ownerDocument.createElement("div");
  message.className = "canvas-notebook-error";
  message.textContent = `Notebook unavailable: ${
    error instanceof Error ? error.message : String(error)
  }`;
  parent.replaceChildren(message);
}
