import { describe, expect, it } from "vitest";

import {
  NotebookExecutionConflict,
  NotebookExecutionController
} from "../../src/notebook/notebook-execution";

import type * as nbformat from "@jupyterlab/nbformat";
import type { IExecutionState } from "@jupyter/ydoc";
import type { NotebookCellSnapshot } from "../../src/notebook/notebook-document";
import type { NotebookExecutionResult } from "../../src/notebook/notebook-session";

describe("NotebookExecutionController", () => {
  it("applies clear-wait and coalesces adjacent streams in the canonical cell", () => {
    const session = new FakeExecutionSession([codeCell("a", "print('a')")]);
    const document = new NotebookExecutionController(session);
    const snapshot = document.snapshotCodeCells();
    const sink = document.beginCellExecution({
      cellId: "a",
      source: "print('a')",
      sourceRevision: snapshot.sourceRevision
    });

    sink.apply({
      type: "append_output",
      output: { output_type: "stream", name: "stdout", text: "old" }
    });
    sink.apply({ type: "clear_output", wait: true });
    sink.apply({
      type: "append_output",
      output: { output_type: "stream", name: "stdout", text: "one" }
    });
    sink.apply({
      type: "append_output",
      output: { output_type: "stream", name: "stdout", text: " two" }
    });
    sink.apply({ type: "complete", status: "ok", executionCount: 3 });

    expect(session.cells[0]).toMatchObject({
      executionCount: 3,
      outputs: [
        {
          output_type: "stream",
          name: "stdout",
          text: "one two"
        }
      ]
    });
    expect(session.states).toEqual(["running", "idle"]);
  });

  it("updates every live display target without inventing an output", () => {
    const session = new FakeExecutionSession([
      codeCell("a", "display(x)"),
      codeCell("b", "update(x)")
    ]);
    const document = new NotebookExecutionController(session);

    const first = document.snapshotCodeCells();
    document
      .beginCellExecution({
        cellId: "a",
        source: "display(x)",
        sourceRevision: first.sourceRevision
      })
      .apply({
        type: "append_output",
        displayId: "shared",
        output: {
          output_type: "display_data",
          data: { "text/plain": "before" },
          metadata: {}
        }
      });

    const second = document.snapshotCodeCells();
    document
      .beginCellExecution({
        cellId: "b",
        source: "update(x)",
        sourceRevision: second.sourceRevision
      })
      .apply({
        type: "update_display_data",
        displayId: "shared",
        data: { "text/plain": "after" },
        metadata: { updated: true }
      });

    expect(session.cells[0]?.outputs[0]).toMatchObject({
      output_type: "display_data",
      data: { "text/plain": "after" },
      metadata: { updated: true }
    });
    expect(session.cells[1]?.outputs).toEqual([]);
  });

  it("rejects late output after the researcher changes source", () => {
    const session = new FakeExecutionSession([codeCell("a", "slow()")]);
    const document = new NotebookExecutionController(session);
    const snapshot = document.snapshotCodeCells();
    const sink = document.beginCellExecution({
      cellId: "a",
      source: "slow()",
      sourceRevision: snapshot.sourceRevision
    });
    session.setSource("a", "new_question()");

    expect(() =>
      sink.apply({
        type: "append_output",
        output: { output_type: "stream", name: "stdout", text: "stale" }
      })
    ).toThrow(NotebookExecutionConflict);
    expect(session.cells[0]?.outputs).toEqual([]);
  });
});

class FakeExecutionSession {
  readonly states: IExecutionState[] = [];
  private value: NotebookCellSnapshot[];

  constructor(cells: readonly NotebookCellSnapshot[]) {
    this.value = structuredClone([...cells]);
  }

  get cells(): readonly NotebookCellSnapshot[] {
    return this.value;
  }

  replaceExecutionResult(
    cellId: string,
    result: NotebookExecutionResult
  ): boolean {
    const index = this.index(cellId);
    const cell = this.value[index];
    if (cell === undefined) {
      return false;
    }
    this.value[index] = {
      ...cell,
      outputs: structuredClone([...result.outputs]),
      executionCount: result.executionCount
    };
    return true;
  }

  setExecutionState(
    _cellId: string,
    state: IExecutionState
  ): boolean {
    this.states.push(state);
    return true;
  }

  setCellMetadata(
    cellId: string,
    metadata: Partial<nbformat.ICellMetadata>
  ): boolean {
    const index = this.index(cellId);
    const cell = this.value[index];
    if (cell === undefined) {
      return false;
    }
    this.value[index] = {
      ...cell,
      metadata: structuredClone(metadata)
    };
    return true;
  }

  setSource(cellId: string, source: string): void {
    const index = this.index(cellId);
    const cell = this.value[index];
    if (cell !== undefined) {
      this.value[index] = { ...cell, source };
    }
  }

  private index(cellId: string): number {
    const index = this.value.findIndex((cell) => cell.id === cellId);
    if (index === -1) {
      throw new Error(`Missing cell ${cellId}`);
    }
    return index;
  }
}

const codeCell = (
  id: string,
  source: string,
  outputs: readonly nbformat.IOutput[] = []
): NotebookCellSnapshot => ({
  id,
  type: "code",
  source,
  executionCount: null,
  outputs,
  metadata: {}
});
