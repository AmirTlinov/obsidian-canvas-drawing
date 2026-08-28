import type * as nbformat from "@jupyterlab/nbformat";
import type {
  IExecutionState
} from "@jupyter/ydoc";
import type {
  NotebookCodeSnapshot,
  NotebookExecutionDocument,
  NotebookExecutionEvent
} from "./jupyter-runtime";
import type { NotebookCellSnapshot } from "./notebook-document";
import type { NotebookExecutionResult } from "./notebook-session";

export interface NotebookExecutionSessionPort {
  readonly cells: readonly NotebookCellSnapshot[];
  replaceExecutionResult(
    cellId: string,
    result: NotebookExecutionResult
  ): boolean;
  setCellMetadata(
    cellId: string,
    metadata: Partial<nbformat.ICellMetadata>
  ): boolean;
  setExecutionState(cellId: string, state: IExecutionState): boolean;
}

export interface SynchronousNotebookCellExecutionSink {
  apply(event: NotebookExecutionEvent): void;
}

export class NotebookExecutionConflict extends Error {
  constructor(
    readonly cellId: string,
    message: string
  ) {
    super(message);
    this.name = "NotebookExecutionConflict";
  }
}

interface DisplayTarget {
  readonly cellId: string;
  readonly outputIndex: number;
}

/**
 * Adapts the canonical NotebookSession to the runtime's execution stream.
 * Clear-output, display updates and stream coalescing are applied to that same
 * document owner; there is no execution-side notebook copy.
 */
export class NotebookExecutionController
  implements NotebookExecutionDocument
{
  private readonly displayTargets =
    new Map<string, DisplayTarget[]>();

  constructor(private readonly session: NotebookExecutionSessionPort) {}

  snapshotCodeCells(): NotebookCodeSnapshot {
    const cells = this.session.cells
      .filter((cell) => cell.type === "code")
      .map((cell) => ({ id: cell.id, source: cell.source }));
    return {
      sourceRevision: codeSourceRevision(cells),
      cells
    };
  }

  beginCellExecution(request: {
    readonly cellId: string;
    readonly source: string;
    readonly sourceRevision: string;
  }): SynchronousNotebookCellExecutionSink {
    this.assertCurrent(request);
    const startingCell = this.session.cells.find(
      (cell) => cell.id === request.cellId
    );
    if (startingCell !== undefined) {
      this.session.setCellMetadata(request.cellId, {
        ...startingCell.metadata,
        trusted: true
      });
    }
    this.removeDisplayTargetsForCell(request.cellId);
    this.session.replaceExecutionResult(request.cellId, {
      outputs: [],
      executionCount: null
    });
    this.session.setExecutionState(request.cellId, "running");

    let outputs: nbformat.IOutput[] = [];
    let executionCount: nbformat.ExecutionCount = null;
    let clearOnNextOutput = false;
    let completed = false;

    const flush = (): void => {
      this.session.replaceExecutionResult(request.cellId, {
        outputs,
        executionCount
      });
    };

    return {
      apply: (event) => {
        if (completed) {
          return;
        }
        this.assertCurrent(request);

        if (event.type === "execution_count") {
          executionCount = event.executionCount;
          flush();
          return;
        }
        if (event.type === "clear_output") {
          if (event.wait) {
            clearOnNextOutput = true;
          } else {
            outputs = [];
            clearOnNextOutput = false;
            this.removeDisplayTargetsForCell(request.cellId);
            flush();
          }
          return;
        }
        if (event.type === "append_output") {
          if (clearOnNextOutput) {
            outputs = [];
            clearOnNextOutput = false;
            this.removeDisplayTargetsForCell(request.cellId);
          }
          const outputIndex = appendOutput(outputs, event.output);
          if (event.displayId !== undefined) {
            this.addDisplayTarget(event.displayId, {
              cellId: request.cellId,
              outputIndex
            });
          }
          flush();
          return;
        }
        if (event.type === "update_display_data") {
          this.applyDisplayUpdate(event);
          outputs = this.outputsFor(request.cellId);
          return;
        }

        executionCount = event.executionCount;
        flush();
        this.session.setExecutionState(request.cellId, "idle");
        completed = true;
      }
    };
  }

  private assertCurrent(request: {
    readonly cellId: string;
    readonly source: string;
    readonly sourceRevision: string;
  }): void {
    const snapshot = this.snapshotCodeCells();
    const cell = snapshot.cells.find(
      (candidate) => candidate.id === request.cellId
    );
    if (
      snapshot.sourceRevision !== request.sourceRevision ||
      cell?.source !== request.source
    ) {
      this.session.setExecutionState(request.cellId, "idle");
      throw new NotebookExecutionConflict(
        request.cellId,
        "Cell source changed while execution was in flight; stale outputs were not applied."
      );
    }
  }

  private applyDisplayUpdate(
    event: Extract<
      NotebookExecutionEvent,
      { readonly type: "update_display_data" }
    >
  ): void {
    const targets = this.displayTargets.get(event.displayId) ?? [];
    for (const target of targets) {
      const cell = this.session.cells.find(
        (candidate) => candidate.id === target.cellId
      );
      if (cell === undefined || cell.type !== "code") {
        continue;
      }
      const outputs = [...cell.outputs];
      const previous = outputs[target.outputIndex];
      if (
        previous === undefined ||
        (previous.output_type !== "display_data" &&
          previous.output_type !== "execute_result")
      ) {
        continue;
      }
      outputs[target.outputIndex] = {
        ...previous,
        data: structuredClone(event.data),
        metadata: structuredClone(event.metadata)
      };
      this.session.replaceExecutionResult(target.cellId, {
        outputs,
        executionCount: cell.executionCount
      });
    }
  }

  private outputsFor(cellId: string): nbformat.IOutput[] {
    const cell = this.session.cells.find(
      (candidate) => candidate.id === cellId
    );
    return cell?.type === "code"
      ? structuredClone([...cell.outputs])
      : [];
  }

  private addDisplayTarget(
    displayId: string,
    target: DisplayTarget
  ): void {
    const targets = this.displayTargets.get(displayId) ?? [];
    if (
      !targets.some(
        (candidate) =>
          candidate.cellId === target.cellId &&
          candidate.outputIndex === target.outputIndex
      )
    ) {
      targets.push(target);
      this.displayTargets.set(displayId, targets);
    }
  }

  private removeDisplayTargetsForCell(cellId: string): void {
    for (const [displayId, targets] of this.displayTargets) {
      const retained = targets.filter(
        (target) => target.cellId !== cellId
      );
      if (retained.length === 0) {
        this.displayTargets.delete(displayId);
      } else {
        this.displayTargets.set(displayId, retained);
      }
    }
  }
}

function codeSourceRevision(
  cells: readonly {
    readonly id: string;
    readonly source: string;
  }[]
): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cells));
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

const appendOutput = (
  outputs: nbformat.IOutput[],
  output: nbformat.IOutput
): number => {
  const previous = outputs.at(-1);
  if (
    isStream(output) &&
    previous !== undefined &&
    isStream(previous) &&
    previous.name === output.name
  ) {
    const index = outputs.length - 1;
    outputs[index] = {
      ...previous,
      text: `${multilineText(previous.text)}${multilineText(output.text)}`
    };
    return index;
  }
  outputs.push(structuredClone(output));
  return outputs.length - 1;
};

const multilineText = (
  value: nbformat.MultilineString
): string => (Array.isArray(value) ? value.join("") : value);

const isStream = (
  output: nbformat.IOutput
): output is nbformat.IStream =>
  output.output_type === "stream" &&
  (output.name === "stdout" || output.name === "stderr") &&
  (typeof output.text === "string" ||
    (Array.isArray(output.text) &&
      output.text.every((line) => typeof line === "string")));
