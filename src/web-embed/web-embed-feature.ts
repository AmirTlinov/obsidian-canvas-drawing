import type { App, EventRef } from "obsidian";

import type { JsonValue } from "../core/drawing-element";
import type {
  CanvasHost,
  NativeCanvasContentNode
} from "../host/index";
import {
  CanvasWebCanvasMountRegistry,
  type CanvasWebSurfaceMount,
  type CanvasWebSurfaceMounter
} from "./web-embed-canvas-mount";
import type { CanvasWebNodeBridge } from "./web-embed-broker";
import {
  canvasWebSourcePaths,
  decodeCanvasWebDocument,
  type CanvasWebDocument
} from "./web-embed-document";
import { CanvasWebSourceLoader } from "./web-embed-source";
import { CanvasWebSurface } from "./web-embed-surface";

interface MountedCanvasWebSurface {
  readonly node: NativeCanvasContentNode;
  readonly document: CanvasWebDocument;
  paths: ReadonlySet<string>;
  readonly surface: CanvasWebSurface;
  loadToken: number;
  released: boolean;
}

/** Composition owner for node declaration, vault sources and iframe surface. */
export class CanvasWebFeature implements CanvasWebSurfaceMounter {
  private readonly loader: CanvasWebSourceLoader;
  private readonly canvasMounts: CanvasWebCanvasMountRegistry;
  private readonly surfaces = new Set<MountedCanvasWebSurface>();
  private readonly vaultRefs: readonly EventRef[];
  private readonly workspaceRef: EventRef;
  private disposed = false;

  constructor(private readonly app: App) {
    this.loader = new CanvasWebSourceLoader(app);
    this.canvasMounts = new CanvasWebCanvasMountRegistry(this);
    this.vaultRefs = [
      app.vault.on("create", (file) => this.notifyPath(file.path)),
      app.vault.on("modify", (file) => this.notifyPath(file.path)),
      app.vault.on("delete", (file) => this.notifyPath(file.path)),
      app.vault.on("rename", (file, oldPath) => {
        this.notifyPath(oldPath);
        this.notifyPath(file.path);
      })
    ];
    this.workspaceRef = app.workspace.on("css-change", () =>
      this.refreshThemes()
    );
  }

  openHost(host: CanvasHost): void {
    this.assertLive();
    this.canvasMounts.openHost(host);
  }

  closeHost(host: CanvasHost): void {
    this.canvasMounts.closeHost(host);
  }

  mount(
    parent: HTMLElement,
    node: NativeCanvasContentNode,
    value: JsonValue,
    bridge: CanvasWebNodeBridge
  ): CanvasWebSurfaceMount {
    this.assertLive();
    let document: CanvasWebDocument;
    let paths: ReadonlySet<string>;
    try {
      document = decodeCanvasWebDocument(value);
      paths = new Set(canvasWebSourcePaths(document, node));
    } catch (error) {
      const surface = new CanvasWebSurface(parent, node, bridge);
      surface.showError(error);
      return {
        presentation: surface.presentation,
        release: () => surface.dispose()
      };
    }
    const surface = new CanvasWebSurface(
      parent,
      node,
      bridge,
      document.presentation
    );

    const state: MountedCanvasWebSurface = {
      node,
      document,
      paths,
      surface,
      loadToken: 0,
      released: false
    };
    this.surfaces.add(state);
    this.reload(state);
    return {
      presentation: surface.presentation,
      release: () => {
        if (state.released) {
          return;
        }
        state.released = true;
        state.loadToken += 1;
        this.surfaces.delete(state);
        surface.dispose();
      }
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.canvasMounts.dispose();
    for (const state of this.surfaces) {
      state.released = true;
      state.loadToken += 1;
      state.surface.dispose();
    }
    this.surfaces.clear();
    for (const ref of this.vaultRefs) {
      this.app.vault.offref(ref);
    }
    this.app.workspace.offref(this.workspaceRef);
  }

  private notifyPath(path: string): void {
    if (this.disposed) {
      return;
    }
    for (const state of this.surfaces) {
      if (state.paths.has(path)) {
        this.reload(state);
      }
    }
  }

  private refreshThemes(): void {
    if (this.disposed) {
      return;
    }
    for (const state of this.surfaces) {
      state.surface.refreshTheme();
    }
  }

  private reload(state: MountedCanvasWebSurface): void {
    const token = ++state.loadToken;
    state.surface.showLoading();
    void this.loader.load(state.document, state.node).then(
      (loaded) => {
        if (
          !this.disposed &&
          !state.released &&
          token === state.loadToken
        ) {
          try {
            state.paths = new Set([
              ...canvasWebSourcePaths(state.document, state.node),
              ...(loaded.dependencies ?? [])
            ]);
            state.surface.render(loaded);
          } catch (error) {
            state.surface.showError(error);
          }
        }
      },
      (error: unknown) => {
        if (
          !this.disposed &&
          !state.released &&
          token === state.loadToken
        ) {
          state.surface.showError(error);
        }
      }
    );
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("Canvas web feature has been disposed.");
    }
  }
}
