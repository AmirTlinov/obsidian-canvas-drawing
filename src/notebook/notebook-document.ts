import {
  isCode,
  isMarkdown,
  isRaw
} from "@jupyterlab/nbformat";

import type * as nbformat from "@jupyterlab/nbformat";
import type { YNotebook } from "@jupyter/ydoc";

export type NotebookDocumentErrorCode =
  | "invalid_json"
  | "invalid_notebook"
  | "unsupported_notebook";

export class NotebookDocumentError extends Error {
  constructor(
    readonly code: NotebookDocumentErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "NotebookDocumentError";
  }
}

export interface NotebookCellSnapshot {
  readonly id: string;
  readonly type: string;
  readonly source: string;
  readonly executionCount: number | null;
  readonly outputs: readonly nbformat.IOutput[];
  readonly metadata: Readonly<Partial<nbformat.ICellMetadata>>;
}

/**
 * An immutable semantic view of one NBFormat document.
 *
 * The original JSON shape is retained separately from the convenient cell
 * view. In particular, multiline strings are not rewritten merely because a
 * notebook was opened.
 */
export class NotebookDocumentSnapshot {
  readonly nbformat: number;
  readonly nbformatMinor: number;
  readonly cells: readonly NotebookCellSnapshot[];
  readonly writableIssue: string | null;
  private readonly content: nbformat.INotebookContent;

  constructor(
    content: nbformat.INotebookContent,
    cellIds?: readonly string[]
  ) {
    this.content = deepFreeze(cloneJson(content));
    this.nbformat = content.nbformat;
    this.nbformatMinor = content.nbformat_minor;
    const resolvedCellIds = resolveCellIds(content.cells, cellIds);
    this.cells = deepFreeze(
      content.cells.map((cell, index) =>
        snapshotCell(
          cell,
          resolvedCellIds[index] ??
            `legacy-cell-${String(index)}`
        )
      )
    );
    this.writableIssue = findWritableCompatibilityIssue(content);
  }

  /**
   * Return a detached copy suitable for serialization or an external reader.
   */
  toJSON(): nbformat.INotebookContent {
    return cloneJson(this.content);
  }
}

function resolveCellIds(
  cells: readonly nbformat.ICell[],
  suppliedIds?: readonly string[]
): readonly string[] {
  const used = new Set<string>();
  return cells.map((cell, index) => {
    const supplied = suppliedIds?.[index];
    const contentId = cell.id;
    const preferred =
      supplied ??
      (typeof contentId === "string" ? contentId : undefined);
    if (preferred !== undefined && !used.has(preferred)) {
      used.add(preferred);
      return preferred;
    }

    const base = `legacy-cell-${String(index)}`;
    let candidate = base;
    let suffix = 1;
    while (used.has(candidate)) {
      candidate = `${base}-${String(suffix)}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

export function decodeNotebookDocument(
  source: string
): NotebookDocumentSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch (error) {
    throw new NotebookDocumentError(
      "invalid_json",
      "The notebook is not valid JSON.",
      { cause: error }
    );
  }

  return notebookDocumentFromValue(value);
}

function notebookDocumentFromValue(
  value: unknown
): NotebookDocumentSnapshot {
  assertNotebookContent(value);
  return new NotebookDocumentSnapshot(value);
}

export function snapshotYNotebook(
  model: YNotebook
): NotebookDocumentSnapshot {
  const value: unknown = model.toJSON();
  assertNotebookContent(value);
  return new NotebookDocumentSnapshot(
    value,
    model.cells.map((cell) => cell.id)
  );
}

function multilineStringToText(
  source: nbformat.MultilineString
): string {
  return Array.isArray(source) ? source.join("") : source;
}

function snapshotCell(
  cell: nbformat.ICell,
  id: string
): NotebookCellSnapshot {
  const snapshot: NotebookCellSnapshot = {
    id,
    type: cell.cell_type,
    source: multilineStringToText(cell.source),
    executionCount: isCode(cell) ? cell.execution_count : null,
    outputs: isCode(cell) ? cloneJson(cell.outputs) : [],
    metadata: cloneJson(cell.metadata)
  };
  return deepFreeze(snapshot);
}

function assertNotebookContent(
  value: unknown
): asserts value is nbformat.INotebookContent {
  if (!isRecord(value)) {
    invalid("The notebook root must be a JSON object.");
  }
  if (value.nbformat !== 4) {
    throw new NotebookDocumentError(
      "unsupported_notebook",
      `Only NBFormat 4.x is supported; received ${String(value.nbformat)}.`
    );
  }
  if (!isNonNegativeInteger(value.nbformat_minor)) {
    invalid("nbformat_minor must be a non-negative integer.");
  }
  if (!isRecord(value.metadata)) {
    invalid("Notebook metadata must be a JSON object.");
  }
  if (!Array.isArray(value.cells)) {
    invalid("Notebook cells must be an array.");
  }

  value.cells.forEach((cell, index) => {
    if (!isRecord(cell)) {
      invalid(`Cell ${String(index)} must be a JSON object.`);
    }
    if (typeof cell.cell_type !== "string" || cell.cell_type.length === 0) {
      invalid(`Cell ${String(index)} must have a non-empty cell_type.`);
    }
    if (!isMultilineString(cell.source)) {
      invalid(`Cell ${String(index)} has an invalid source.`);
    }
    if (!isRecord(cell.metadata)) {
      invalid(`Cell ${String(index)} metadata must be a JSON object.`);
    }
    if (cell.id !== undefined && typeof cell.id !== "string") {
      invalid(`Cell ${String(index)} id must be a string when present.`);
    }

    if (cell.cell_type === "code") {
      if (!Array.isArray(cell.outputs)) {
        invalid(`Code cell ${String(index)} outputs must be an array.`);
      }
      if (
        cell.execution_count !== null &&
        !isNonNegativeInteger(cell.execution_count)
      ) {
        invalid(
          `Code cell ${String(index)} execution_count must be null or a non-negative integer.`
        );
      }
    } else if (
      (cell.cell_type === "markdown" || cell.cell_type === "raw") &&
      cell.attachments !== undefined &&
      !isRecord(cell.attachments)
    ) {
      invalid(`Cell ${String(index)} attachments must be a JSON object.`);
    }
  });
}

/**
 * YNotebook deliberately owns a strict NBFormat model. Refuse writable mode
 * when serialization through that model would silently discard extension
 * fields or reinterpret an unknown cell kind. The original document remains
 * available through the read-only snapshot.
 */
function findWritableCompatibilityIssue(
  content: nbformat.INotebookContent
): string | null {
  const unknownRootField = firstUnknownKey(content, [
    "cells",
    "metadata",
    "nbformat",
    "nbformat_minor"
  ]);
  if (unknownRootField !== null) {
    return `Unsupported notebook field: ${unknownRootField}`;
  }

  const ids = new Set<string>();
  for (const [index, cell] of content.cells.entries()) {
    if (!isCode(cell) && !isMarkdown(cell) && !isRaw(cell)) {
      return `Unsupported cell type at index ${String(index)}: ${cell.cell_type}`;
    }
    const allowed = isCode(cell)
      ? [
          "cell_type",
          "execution_count",
          "id",
          "metadata",
          "outputs",
          "source"
        ]
      : ["attachments", "cell_type", "id", "metadata", "source"];
    const unknownCellField = firstUnknownKey(cell, allowed);
    if (unknownCellField !== null) {
      return `Unsupported field on cell ${String(index)}: ${unknownCellField}`;
    }
    if (content.nbformat_minor >= 5 && !isValidCellId(cell.id)) {
      return `Cell ${String(index)} requires a valid id in NBFormat 4.${String(content.nbformat_minor)}.`;
    }
    if (content.nbformat_minor < 5 && cell.id !== undefined) {
      return `Cell ${String(index)} has an id before NBFormat 4.5.`;
    }
    if (typeof cell.id === "string") {
      if (ids.has(cell.id)) {
        return `Duplicate cell id at index ${String(index)}: ${cell.id}`;
      }
      ids.add(cell.id);
    }
  }
  return null;
}

function firstUnknownKey(
  value: Record<string, unknown>,
  allowedKeys: readonly string[]
): string | null {
  const allowed = new Set(allowedKeys);
  return Object.keys(value).find((key) => !allowed.has(key)) ?? null;
}

function isValidCellId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 64 &&
    /^[A-Za-z0-9_-]+$/.test(id)
  );
}

function isMultilineString(
  value: unknown
): value is nbformat.MultilineString {
  return (
    typeof value === "string" ||
    (Array.isArray(value) &&
      value.every((line) => typeof line === "string"))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
  );
}

function invalid(message: string): never {
  throw new NotebookDocumentError("invalid_notebook", message);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}
