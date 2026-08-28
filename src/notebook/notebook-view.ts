import { FileView } from "obsidian";
import { renderNotebookMountError } from "./notebook-canvas-mount";

import type { WorkspaceLeaf } from "obsidian";
import type { NotebookSurfaceMount } from "./notebook-canvas-mount";
import type { NotebookFeatureLoader } from "./notebook-loader";

export const CANVAS_NOTEBOOK_VIEW_TYPE =
  "canvas-drawing-notebook" as const;

/**
 * Public file-view registration makes .ipynb a first-class vault file.
 * Canvas cards still use the isolated host mount because Obsidian exposes no
 * public Canvas embed registration API.
 */
export class CanvasNotebookFileView extends FileView {
  private mount: NotebookSurfaceMount | null = null;
  private mountGeneration = 0;
  private closed = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly notebooks: NotebookFeatureLoader
  ) {
    super(leaf);
  }

  getViewType(): string {
    return CANVAS_NOTEBOOK_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "Jupyter Notebook";
  }

  override async onLoadFile(
    file: NonNullable<CanvasNotebookFileView["file"]>
  ): Promise<void> {
    const generation = ++this.mountGeneration;
    this.releaseMount();
    const parent = this.contentEl.ownerDocument.createElement("div");
    parent.className = "canvas-notebook-view-mount";
    this.contentEl.replaceChildren(parent);

    let mount: NotebookSurfaceMount;
    try {
      const feature = await this.notebooks.load();
      mount = await feature.mount(parent, file.path);
    } catch (error) {
      if (
        this.closed ||
        generation !== this.mountGeneration
      ) {
        parent.remove();
        return;
      }
      renderNotebookMountError(parent, error);
      this.notebooks.reportError(
        `Notebook ${file.path} could not open.`,
        error
      );
      return;
    }
    if (
      this.closed ||
      generation !== this.mountGeneration
    ) {
      mount.release();
      parent.remove();
      return;
    }
    this.mount = mount;
  }

  override onUnloadFile(): Promise<void> {
    this.mountGeneration += 1;
    this.releaseMount();
    this.contentEl.replaceChildren();
    return Promise.resolve();
  }

  override onRename(
    file: NonNullable<CanvasNotebookFileView["file"]>
  ): Promise<void> {
    return this.onLoadFile(file);
  }

  override onClose(): Promise<void> {
    this.closed = true;
    this.mountGeneration += 1;
    this.releaseMount();
    this.contentEl.replaceChildren();
    return Promise.resolve();
  }

  private releaseMount(): void {
    this.mount?.release();
    this.mount = null;
  }
}
