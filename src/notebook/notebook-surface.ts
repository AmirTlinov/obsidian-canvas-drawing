import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  keymap
} from "@codemirror/view";
import { setIcon } from "obsidian";

import { notebookOutputTrusted } from "./notebook-trust";

import type {
  CellExecutionReceipt,
  JupyterRuntime
} from "./jupyter-runtime";
import type { NotebookCellSnapshot } from "./notebook-document";
import type {
  NotebookResearchRunGuard,
  NotebookResearchSummary
} from "./notebook-research-coordinator";
import type { NotebookSession } from "./notebook-session";
import type {
  RichOutputLease,
  RichOutputRenderer
} from "./rich-output";

export interface NotebookMarkdownLease {
  dispose(): void;
}

export type NotebookMarkdownRenderer = (
  source: string,
  parent: HTMLElement
) => Promise<NotebookMarkdownLease>;

export interface NotebookDataDrop {
  readonly dataTransfer: DataTransfer;
}

export interface NotebookRuntimeSummary {
  readonly status: "unprepared" | "ready" | "running" | "stopped";
  readonly label: string;
}

export interface NotebookSurfaceOptions {
  readonly parent: HTMLElement;
  readonly session: NotebookSession;
  readonly runtime: Pick<
    JupyterRuntime,
    | "executeCell"
    | "runAll"
    | "runAllClean"
    | "interrupt"
    | "restart"
  >;
  readonly renderMarkdown: NotebookMarkdownRenderer;
  readonly outputRenderer: RichOutputRenderer;
  readonly onDataDrop?: (drop: NotebookDataDrop) => Promise<void>;
  readonly prepareCleanRun: () => Promise<NotebookResearchRunGuard>;
  readonly onPrepareEnvironment: () => Promise<void>;
  readonly onRuntimeReady: () => Promise<void>;
  readonly onTrustNotebook: () => Promise<void>;
  readonly onStopRuntime: () => Promise<void>;
  readonly onActivate?: (surface: NotebookSurface) => void;
  readonly onError: (message: string, error: unknown) => void;
}

type SurfaceMode = "passive" | "focused";

interface CellViewCallbacks {
  readonly activate: (cellId: string) => void;
  readonly run: (cellId: string) => void;
  readonly remove: (cellId: string) => void;
  readonly move: (cellId: string, offset: -1 | 1) => void;
  readonly sourceChanged: (cellId: string, source: string) => void;
}

/**
 * Adaptive notebook card: a compact research result while passive and a full
 * cell editor/executor after the researcher enters it.
 */
export class NotebookSurface {
  readonly element: HTMLElement;
  private readonly header: HTMLElement;
  private readonly title: HTMLElement;
  private readonly status: HTMLElement;
  private readonly research: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly cellsElement: HTMLElement;
  private readonly unsubscribeSession: () => void;
  private readonly cellViews = new Map<string, NotebookCellView>();
  private outputRenderer: RichOutputRenderer;
  private runtimeSummary: NotebookRuntimeSummary = {
    status: "unprepared",
    label: "Checking Python environment..."
  };
  private mode: SurfaceMode = "passive";
  private busy = false;
  private lastStatus: string | null = null;
  private activeCellIdValue: string | null = null;
  private disposed = false;

  constructor(private readonly options: NotebookSurfaceOptions) {
    const document = options.parent.ownerDocument;
    this.outputRenderer = options.outputRenderer;

    this.element = document.createElement("section");
    this.element.className = "canvas-notebook";
    this.element.dataset.mode = this.mode;
    this.element.tabIndex = 0;
    this.element.setAttribute("role", "region");
    this.element.setAttribute(
      "aria-label",
      `Jupyter notebook ${notebookName(options.session.path)}`
    );

    this.header = document.createElement("header");
    this.header.className = "canvas-notebook__header";
    const identity = document.createElement("div");
    identity.className = "canvas-notebook__identity";
    const mark = document.createElement("span");
    mark.className = "canvas-notebook__mark";
    mark.textContent = "J";
    mark.setAttribute("aria-hidden", "true");
    this.title = document.createElement("strong");
    this.title.className = "canvas-notebook__title";
    this.title.textContent = notebookName(options.session.path);
    this.status = document.createElement("span");
    this.status.className = "canvas-notebook__status";
    this.research = document.createElement("span");
    this.research.className = "canvas-notebook__research";
    this.research.dataset.status = "none";
    this.research.hidden = true;
    identity.append(mark, this.title, this.status, this.research);

    this.toolbar = document.createElement("div");
    this.toolbar.className = "canvas-notebook__toolbar";
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "Notebook actions");
    this.appendToolbarButtons();
    this.header.append(identity, this.toolbar);

    this.cellsElement = document.createElement("div");
    this.cellsElement.className = "canvas-notebook__cells";
    this.element.append(this.header, this.cellsElement);
    options.parent.append(this.element);

    this.element.addEventListener("focusin", this.onFocusIn);
    this.element.addEventListener("focusout", this.onFocusOut);
    this.element.addEventListener("pointerdown", stopNotebookGesture);
    this.element.addEventListener("dblclick", stopNotebookGesture);
    this.element.addEventListener("wheel", stopNotebookGesture, {
      passive: true
    });
    this.element.addEventListener("keydown", this.onKeyDown);
    this.element.addEventListener("dragover", this.onDragOver);
    this.element.addEventListener("dragleave", this.onDragLeave);
    this.element.addEventListener("drop", this.onDrop);

    this.unsubscribeSession = options.session.subscribe(() => {
      this.render();
    });
    void options.session.ready.then(() => {
      if (!this.disposed) {
        this.render();
      }
    });
    this.render();
  }

  setOutputRenderer(renderer: RichOutputRenderer): void {
    this.outputRenderer = renderer;
    for (const cellView of this.cellViews.values()) {
      cellView.setOutputRenderer(renderer);
    }
  }

  setResearchSummary(summary: NotebookResearchSummary): void {
    this.research.dataset.status = summary.status;
    this.research.textContent = summary.label;
    this.research.title =
      summary.dataSources.length === 0
        ? summary.label
        : `${summary.label}\n${summary.dataSources.join("\n")}`;
    this.research.hidden = false;
  }

  setRuntimeSummary(summary: NotebookRuntimeSummary): void {
    this.runtimeSummary = summary;
    this.render();
  }

  focus(): void {
    this.element.focus();
  }

  runFresh(): Promise<void> {
    return this.runAll(true);
  }

  prepareEnvironment(): Promise<void> {
    return this.perform("Connecting environment", async () => {
      await this.options.onPrepareEnvironment();
      this.lastStatus = "Python environment connected";
    });
  }

  canRunActiveCell(): boolean {
    return this.activeCodeCellId() !== null;
  }

  runActiveCell(): Promise<void> {
    const cellId = this.activeCodeCellId();
    return cellId === null ? Promise.resolve() : this.runCell(cellId);
  }

  interruptKernel(): Promise<void> {
    return this.perform("Interrupting", async () => {
      await this.options.runtime.interrupt(this.options.session.path);
    });
  }

  restartKernel(): Promise<void> {
    return this.perform("Restarting", async () => {
      await this.options.runtime.restart(this.options.session.path);
      await this.options.onRuntimeReady();
      this.lastStatus = "Kernel restarted";
    });
  }

  trustNotebook(): Promise<void> {
    return this.perform("Trusting notebook", async () => {
      await this.options.onTrustNotebook();
      this.lastStatus = "Notebook trusted";
    });
  }

  stopRuntime(): Promise<void> {
    return this.perform("Stopping kernel", async () => {
      await this.options.onStopRuntime();
      this.lastStatus = "Kernel stopped";
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeSession();
    for (const cellView of this.cellViews.values()) {
      cellView.dispose();
    }
    this.cellViews.clear();
    this.element.removeEventListener("focusin", this.onFocusIn);
    this.element.removeEventListener("focusout", this.onFocusOut);
    this.element.removeEventListener("pointerdown", stopNotebookGesture);
    this.element.removeEventListener("dblclick", stopNotebookGesture);
    this.element.removeEventListener("wheel", stopNotebookGesture);
    this.element.removeEventListener("keydown", this.onKeyDown);
    this.element.removeEventListener("dragover", this.onDragOver);
    this.element.removeEventListener("dragleave", this.onDragLeave);
    this.element.removeEventListener("drop", this.onDrop);
    this.element.remove();
  }

  private appendToolbarButtons(): void {
    this.toolbar.append(
      this.actionButton("plug-zap", "Connect Python environment", () => {
        void this.prepareEnvironment();
      }),
      this.actionButton("play", "Run all cells", () => {
        void this.runAll(false);
      }),
      this.actionButton("refresh-cw", "Fresh run", () => {
        void this.runAll(true);
      }),
      this.actionButton("square", "Interrupt kernel", () => {
        void this.perform("Interrupting", async () => {
          await this.options.runtime.interrupt(this.options.session.path);
        });
      }),
      this.actionButton("rotate-ccw", "Restart kernel", () => {
        void this.restartKernel();
      }),
      this.actionButton("shield-check", "Trust notebook outputs", () => {
        void this.trustNotebook();
      }),
      this.actionButton("power", "Stop notebook kernel", () => {
        void this.stopRuntime();
      }),
      this.actionButton("undo-2", "Undo notebook edit", () => {
        this.applyNotebookHistory("undo");
      }),
      this.actionButton("redo-2", "Redo notebook edit", () => {
        this.applyNotebookHistory("redo");
      }),
      this.actionButton("file-code-2", "Add code cell", () => {
        this.addCell("code");
      }),
      this.actionButton("text", "Add Markdown cell", () => {
        this.addCell("markdown");
      })
    );
  }

  private actionButton(
    icon: string,
    label: string,
    action: () => void
  ): HTMLButtonElement {
    const button = this.element.ownerDocument.createElement("button");
    button.type = "button";
    button.className =
      "clickable-icon canvas-notebook__action";
    button.setAttribute("aria-label", label);
    button.title = label;
    setIcon(button, icon);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.busy && this.options.session.state === "writable") {
        action();
      }
    });
    return button;
  }

  private render(): void {
    if (this.disposed) {
      return;
    }
    const session = this.options.session;
    const cells = session.cells;
    this.element.dataset.mode = this.mode;
    this.element.dataset.state = session.state;
    this.element.dataset.runtime = this.runtimeSummary.status;
    this.status.textContent = statusText(
      session.state,
      cells.length,
      session.readonlyReason,
      this.busy,
      this.lastStatus,
      this.runtimeSummary.label
    );
    this.toolbar.hidden = this.mode !== "focused";
    for (const button of this.toolbar.querySelectorAll("button")) {
      button.disabled =
        this.busy || session.state !== "writable";
    }

    const retained = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const [index, cell] of cells.entries()) {
      const trusted =
        notebookOutputTrusted(
          session.explicitlyTrusted,
          session.providerTrustVerified,
          cell.metadata.trusted === true
        );
      retained.add(cell.id);
      let view = this.cellViews.get(cell.id);
      if (
        view === undefined ||
        view.cellType !== cell.type ||
        view.mode !== this.mode ||
        view.writable !== (session.state === "writable") ||
        view.trusted !== trusted
      ) {
        view?.dispose();
        view = new NotebookCellView({
          parent: this.cellsElement,
          cell,
          index,
          mode: this.mode,
          writable: session.state === "writable",
          trusted,
          renderMarkdown: this.options.renderMarkdown,
          outputRenderer: this.outputRenderer,
          callbacks: {
            activate: (cellId) => {
              this.activeCellIdValue = cellId;
            },
            run: (cellId) => {
              void this.runCell(cellId);
            },
            remove: (cellId) => this.removeCell(cellId),
            move: (cellId, offset) => this.moveCell(cellId, offset),
            sourceChanged: (cellId, source) => {
              session.setSource(cellId, source);
            }
          }
        });
        this.cellViews.set(cell.id, view);
      } else {
        view.update(cell, index, session.state === "writable");
      }
      ordered.push(view.element);
    }
    for (const [cellId, view] of this.cellViews) {
      if (!retained.has(cellId)) {
        view.dispose();
        this.cellViews.delete(cellId);
      }
    }
    reconcileCellElements(this.cellsElement, ordered);

    if (cells.length === 0) {
      const empty = this.element.ownerDocument.createElement("button");
      empty.type = "button";
      empty.className = "canvas-notebook__empty";
      empty.textContent =
        session.state === "writable"
          ? "Add the first research cell"
          : "This notebook has no cells";
      empty.disabled = session.state !== "writable";
      empty.addEventListener("click", () => this.addCell("markdown"));
      this.cellsElement.append(empty);
    }
  }

  private addCell(kind: "code" | "markdown"): void {
    const id = this.options.session.add(kind);
    this.render();
    queueMicrotask(() => this.cellViews.get(id)?.focusEditor());
  }

  private removeCell(cellId: string): void {
    this.options.session.delete(cellId);
  }

  private moveCell(cellId: string, offset: -1 | 1): void {
    const index = this.options.session.cells.findIndex(
      (cell) => cell.id === cellId
    );
    const target = index + offset;
    if (
      index !== -1 &&
      target >= 0 &&
      target < this.options.session.cells.length
    ) {
      this.options.session.move(cellId, target);
    }
  }

  private async runCell(cellId: string): Promise<void> {
    const execution = this.options.session.execution;
    const sourceRevision =
      execution.snapshotCodeCells().sourceRevision;
    await this.perform("Running cell", async () => {
      await this.ensureRuntimeForExecution();
      const receipt = await this.options.runtime.executeCell(
        this.options.session.path,
        execution,
        { cellId, sourceRevision }
      );
      await this.options.onRuntimeReady();
      await this.options.session.save();
      this.reflectReceipt(receipt);
    });
  }

  private async runAll(clean: boolean): Promise<void> {
    await this.perform(clean ? "Starting fresh run" : "Running notebook", async () => {
      await this.ensureRuntimeForExecution();
      const cleanRun = clean
        ? await this.options.prepareCleanRun()
        : null;
      const execution = this.options.session.execution;
      const sourceRevision =
        execution.snapshotCodeCells().sourceRevision;
      const receipt = clean
        ? await this.options.runtime.runAllClean(
            this.options.session.path,
            execution,
            { sourceRevision }
          )
        : await this.options.runtime.runAll(
            this.options.session.path,
            execution,
            { sourceRevision }
          );
      await this.options.onRuntimeReady();
      await this.options.session.save();
      if (clean && cleanRun !== null) {
        await cleanRun.complete(receipt);
        await this.options.session.save();
      }
      const last = receipt.cells.at(-1);
      if (last !== undefined) {
        this.reflectReceipt(last);
      }
    });
  }

  private async ensureRuntimeForExecution(): Promise<void> {
    if (this.runtimeSummary.status !== "running") {
      await this.options.onPrepareEnvironment();
    }
  }

  private async perform(
    activity: string,
    operation: () => Promise<void>
  ): Promise<void> {
    if (this.busy || this.options.session.state !== "writable") {
      return;
    }
    this.busy = true;
    this.status.textContent = `${activity}...`;
    this.render();
    try {
      await operation();
    } catch (error) {
      this.lastStatus =
        error instanceof Error
          ? error.message
          : `${activity} failed`;
      this.options.onError(`${activity} failed.`, error);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private reflectReceipt(receipt: CellExecutionReceipt): void {
    this.lastStatus =
      receipt.status === "ok"
        ? `Kernel ${shortId(receipt.kernelId)} completed`
        : `Kernel ${shortId(receipt.kernelId)}: ${receipt.status}`;
    this.status.textContent = this.lastStatus;
  }

  private activeCodeCellId(): string | null {
    const active = this.element.ownerDocument.activeElement;
    const cellElement = active?.closest(".canvas-notebook-cell");
    const cellId =
      cellElement?.getAttribute("data-cell-id") ??
      this.activeCellIdValue;
    if (cellId === null) {
      return null;
    }
    return this.options.session.cells.some(
      (cell) => cell.id === cellId && cell.type === "code"
    )
      ? cellId
      : null;
  }

  private setMode(mode: SurfaceMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    for (const cellView of this.cellViews.values()) {
      cellView.dispose();
    }
    this.cellViews.clear();
    this.render();
  }

  private readonly onFocusIn = (): void => {
    this.options.onActivate?.(this);
    this.setMode("focused");
  };

  private readonly onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && this.element.contains(next)) {
      return;
    }
    queueMicrotask(() => {
      if (
        !this.disposed &&
        !this.element.contains(this.element.ownerDocument.activeElement)
      ) {
        this.setMode("passive");
      }
    });
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      this.applyNotebookHistory(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (event.key === "Escape") {
      (this.element.ownerDocument.activeElement as HTMLElement | null)?.blur();
      this.element.focus();
    }
  };

  private applyNotebookHistory(direction: "undo" | "redo"): void {
    if (direction === "undo") {
      this.options.session.undo();
    } else {
      this.options.session.redo();
    }
  }

  private readonly onDragOver = (event: DragEvent): void => {
    if (
      this.options.onDataDrop !== undefined &&
      event.dataTransfer !== null
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.element.dataset.dropTarget = "true";
    }
  };

  private readonly onDragLeave = (event: DragEvent): void => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !this.element.contains(next)) {
      delete this.element.dataset.dropTarget;
    }
  };

  private readonly onDrop = (event: DragEvent): void => {
    delete this.element.dataset.dropTarget;
    const transfer = event.dataTransfer;
    if (this.options.onDataDrop === undefined || transfer === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void this.options.onDataDrop({ dataTransfer: transfer }).catch(
      (error: unknown) => {
        this.options.onError("Data source could not be attached.", error);
      }
    );
  };
}

interface NotebookCellViewOptions {
  readonly parent: HTMLElement;
  readonly cell: NotebookCellSnapshot;
  readonly index: number;
  readonly mode: SurfaceMode;
  readonly writable: boolean;
  readonly trusted: boolean;
  readonly renderMarkdown: NotebookMarkdownRenderer;
  readonly outputRenderer: RichOutputRenderer;
  readonly callbacks: CellViewCallbacks;
}

class NotebookCellView {
  readonly element: HTMLElement;
  readonly cellType: string;
  readonly mode: SurfaceMode;
  readonly writable: boolean;
  readonly trusted: boolean;
  private readonly prompt: HTMLElement;
  private readonly body: HTMLElement;
  private readonly source: HTMLElement;
  private readonly preview: HTMLElement;
  private readonly outputs: HTMLElement;
  private readonly controls: HTMLElement | null;
  private readonly renderMarkdown: NotebookMarkdownRenderer;
  private readonly callbacks: CellViewCallbacks;
  private editor: EditorView | null = null;
  private markdownLease: NotebookMarkdownLease | null = null;
  private outputLeases: RichOutputLease[] = [];
  private outputRenderer: RichOutputRenderer;
  private cell: NotebookCellSnapshot;
  private outputSignature = "";
  private markdownSignature = "";
  private markdownGeneration = 0;
  private syncingEditor = false;
  private disposed = false;

  constructor(options: NotebookCellViewOptions) {
    this.cell = options.cell;
    this.cellType = options.cell.type;
    this.mode = options.mode;
    this.writable = options.writable;
    this.trusted = options.trusted;
    this.renderMarkdown = options.renderMarkdown;
    this.outputRenderer = options.outputRenderer;
    this.callbacks = options.callbacks;
    const document = options.parent.ownerDocument;

    this.element = document.createElement("article");
    this.element.className = "canvas-notebook-cell";
    this.element.dataset.cellType = options.cell.type;
    this.element.dataset.cellId = options.cell.id;
    this.element.addEventListener("pointerdown", () => {
      this.callbacks.activate(this.cell.id);
    });

    this.prompt = document.createElement("span");
    this.prompt.className = "canvas-notebook-cell__prompt";
    this.body = document.createElement("div");
    this.body.className = "canvas-notebook-cell__body";
    this.source = document.createElement("div");
    this.source.className = "canvas-notebook-cell__source";
    this.preview = document.createElement("div");
    this.preview.className = "canvas-notebook-cell__preview markdown-rendered";
    this.outputs = document.createElement("div");
    this.outputs.className = "canvas-notebook-cell__outputs";
    this.body.append(this.source, this.preview, this.outputs);

    this.controls =
      options.mode === "focused"
        ? this.createControls(document)
        : null;
    this.element.append(this.prompt, this.body);
    if (this.controls !== null) {
      for (const button of this.controls.querySelectorAll("button")) {
        button.disabled = !options.writable;
      }
      this.element.append(this.controls);
    }
    options.parent.append(this.element);
    this.buildSource(options.writable);
    this.update(options.cell, options.index, options.writable);
  }

  update(
    cell: NotebookCellSnapshot,
    index: number,
    writable: boolean
  ): void {
    this.cell = cell;
    this.prompt.textContent =
      cell.type === "code"
        ? `[${cell.executionCount === null ? " " : String(cell.executionCount)}]`
        : cell.type === "markdown"
          ? "M"
          : "R";
    this.prompt.title = `Cell ${String(index + 1)}: ${cell.type}`;
    this.element.dataset.trusted = String(this.trusted);

    if (this.editor !== null) {
      this.editor.contentDOM.setAttribute(
        "aria-label",
        `${cell.type} cell ${String(index + 1)}`
      );
      this.editor.contentDOM.setAttribute(
        "aria-readonly",
        String(!writable)
      );
      const current = this.editor.state.doc.toString();
      if (current !== cell.source) {
        this.syncingEditor = true;
        this.editor.dispatch({
          changes: { from: 0, to: current.length, insert: cell.source }
        });
        this.syncingEditor = false;
      }
    } else if (cell.type === "code") {
      this.source.textContent = passiveCodeSummary(cell);
    }
    this.renderMarkdownPreview();
    this.renderOutputs();
  }

  setOutputRenderer(renderer: RichOutputRenderer): void {
    this.outputRenderer = renderer;
    this.outputSignature = "";
    this.renderOutputs();
  }

  focusEditor(): void {
    this.editor?.focus();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.markdownGeneration += 1;
    this.editor?.destroy();
    this.editor = null;
    this.markdownLease?.dispose();
    this.markdownLease = null;
    for (const lease of this.outputLeases) {
      lease.dispose();
    }
    this.outputLeases = [];
    this.element.remove();
  }

  private buildSource(writable: boolean): void {
    if (this.mode === "focused") {
      this.editor = new EditorView({
        state: EditorState.create({
          doc: this.cell.source,
          extensions: [
            this.cell.type === "code" ? python() : markdown(),
            EditorView.lineWrapping,
            EditorState.readOnly.of(!writable),
            keymap.of([
              {
                key: "Shift-Enter",
                run: () => {
                  if (this.cell.type === "code") {
                    this.callbacks.run(this.cell.id);
                    return true;
                  }
                  return false;
                }
              },
              indentWithTab,
              ...defaultKeymap
            ]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !this.syncingEditor) {
                this.callbacks.sourceChanged(
                  this.cell.id,
                  update.state.doc.toString()
                );
              }
            }),
            EditorView.domEventHandlers({
              focus: () => {
                this.callbacks.activate(this.cell.id);
              }
            })
          ]
        }),
        parent: this.source
      });
    } else if (this.cell.type !== "markdown") {
      this.source.textContent = passiveCodeSummary(this.cell);
    }
  }

  private createControls(document: Document): HTMLElement {
    const controls = document.createElement("div");
    controls.className = "canvas-notebook-cell__controls";
    controls.setAttribute("role", "toolbar");
    controls.setAttribute("aria-label", "Cell actions");
    if (this.cell.type === "code") {
      controls.append(
        cellAction(document, "play", "Run cell", () => {
          this.callbacks.run(this.cell.id);
        })
      );
    }
    controls.append(
      cellAction(document, "arrow-up", "Move cell up", () => {
        this.callbacks.move(this.cell.id, -1);
      }),
      cellAction(document, "arrow-down", "Move cell down", () => {
        this.callbacks.move(this.cell.id, 1);
      }),
      cellAction(document, "trash-2", "Delete cell", () => {
        this.callbacks.remove(this.cell.id);
      })
    );
    return controls;
  }

  private renderMarkdownPreview(): void {
    if (this.cell.type !== "markdown") {
      this.preview.hidden = true;
      return;
    }
    // Focused mode keeps a live preview beneath the CodeMirror source.
    this.preview.hidden = false;
    const signature = this.cell.source;
    if (signature === this.markdownSignature) {
      return;
    }
    this.markdownSignature = signature;
    this.markdownLease?.dispose();
    this.markdownLease = null;
    this.preview.replaceChildren();
    const generation = ++this.markdownGeneration;
    void this.renderMarkdown(this.cell.source, this.preview).then((lease) => {
      if (this.disposed || generation !== this.markdownGeneration) {
        lease.dispose();
      } else {
        this.markdownLease = lease;
      }
    }).catch((error: unknown) => {
      if (!this.disposed && generation === this.markdownGeneration) {
        this.preview.textContent =
          error instanceof Error ? error.message : String(error);
      }
    });
  }

  private renderOutputs(): void {
    const signature = JSON.stringify({
      outputs: this.cell.outputs,
      trusted: this.trusted
    });
    if (signature === this.outputSignature) {
      return;
    }
    this.outputSignature = signature;
    for (const lease of this.outputLeases) {
      lease.dispose();
    }
    this.outputLeases = [];
    this.outputs.replaceChildren();
    this.outputs.hidden = this.cell.outputs.length === 0;
    this.outputLeases = this.cell.outputs.map((output) =>
      this.outputRenderer.render(output, this.outputs, {
        trusted: this.trusted
      })
    );
  }
}

const cellAction = (
  document: Document,
  icon: string,
  label: string,
  action: () => void
): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className =
    "clickable-icon canvas-notebook-cell__action";
  button.setAttribute("aria-label", label);
  button.title = label;
  setIcon(button, icon);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    action();
  });
  return button;
};

export const reconcileCellElements = (
  parent: HTMLElement,
  ordered: readonly HTMLElement[]
): void => {
  for (const [index, element] of ordered.entries()) {
    const current = parent.children.item(index);
    if (current !== element) {
      parent.insertBefore(element, current);
    }
  }
  while (parent.children.length > ordered.length) {
    parent.lastElementChild?.remove();
  }
};

const stopNotebookGesture = (event: Event): void => {
  event.stopPropagation();
};

const notebookName = (path: string): string => {
  const name = path.split("/").at(-1) ?? path;
  return name.endsWith(".ipynb") ? name.slice(0, -6) : name;
};

const statusText = (
  state: NotebookSession["state"],
  cellCount: number,
  readonlyReason: string | null,
  busy: boolean,
  lastStatus: string | null,
  runtimeLabel: string
): string => {
  if (busy) {
    return "Working...";
  }
  if (state === "connecting") {
    return "Connecting to Jupyter...";
  }
  if (state === "readonly") {
    return readonlyReason === null
      ? "Read only"
      : `Read only - ${readonlyReason}`;
  }
  if (state === "disposed") {
    return "Closed";
  }
  if (lastStatus !== null) {
    return lastStatus;
  }
  return `${String(cellCount)} ${cellCount === 1 ? "cell" : "cells"} - ${runtimeLabel}`;
};

const passiveCodeSummary = (cell: NotebookCellSnapshot): string => {
  const firstLine =
    cell.source
      .split(/\r?\n/u)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "Empty code cell";
  return firstLine.length > 120
    ? `${firstLine.slice(0, 117)}...`
    : firstLine;
};

const shortId = (id: string): string =>
  id.length <= 8 ? id : id.slice(0, 8);
