import { describe, expect, it, vi } from "vitest";
import { YNotebook } from "@jupyter/ydoc";

import {
  decodeNotebookDocument,
  snapshotYNotebook
} from "../../src/notebook/notebook-document";
import type { NotebookDocumentError } from "../../src/notebook/notebook-document";

describe("notebook document", () => {
  it("decodes NBFormat 4 without rewriting multiline source or rich output data", () => {
    const content = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: {
          name: "python3",
          display_name: "Python 3"
        },
        canvas_drawing: {
          dataSources: ["data/results.csv"]
        }
      },
      cells: [
        {
          id: "question",
          cell_type: "markdown",
          source: ["# Question\n", "Does the treatment work?"],
          metadata: {
            tags: ["research-question"]
          },
          attachments: {
            "diagram.svg": {
              "image/svg+xml": "<svg></svg>"
            }
          }
        },
        {
          id: "analysis",
          cell_type: "code",
          source: ["print(", "'ok'", ")"],
          metadata: {
            collapsed: false
          },
          execution_count: 3,
          outputs: [
            {
              output_type: "display_data",
              data: {
                "text/plain": ["research ", "result"],
                "application/vnd.example+json": {
                  estimate: 0.42
                }
              },
              metadata: {
                needs_background: "light"
              },
              transient: {
                display_id: "result-1"
              }
            }
          ]
        }
      ]
    };

    const snapshot = decodeNotebookDocument(JSON.stringify(content));

    expect(snapshot.toJSON()).toEqual(content);
    expect(snapshot.cells).toMatchObject([
      {
        id: "question",
        type: "markdown",
        source: "# Question\nDoes the treatment work?",
        executionCount: null,
        outputs: []
      },
      {
        id: "analysis",
        type: "code",
        source: "print('ok')",
        executionCount: 3
      }
    ]);
    expect(snapshot.writableIssue).toBeNull();

    const detached = snapshot.toJSON();
    detached.metadata = {};
    expect(snapshot.toJSON()).toEqual(content);
  });

  it("keeps extension documents viewable but marks lossy YNotebook shapes read-only", () => {
    const snapshot = decodeNotebookDocument(
      JSON.stringify({
        nbformat: 4,
        nbformat_minor: 4,
        metadata: {},
        cells: [
          {
            cell_type: "research-step",
            source: "custom",
            metadata: {},
            evidence: {
              sha256: "abc"
            }
          }
        ]
      })
    );

    expect(snapshot.toJSON().cells[0]).toMatchObject({
      cell_type: "research-step",
      evidence: { sha256: "abc" }
    });
    expect(snapshot.writableIssue).toContain(
      "Unsupported cell type"
    );
  });

  it("exposes YNotebook internal ids without adding them to a 4.4 serialization", () => {
    const warn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const model = YNotebook.create({
      data: {
        nbformat: 4,
        nbformat_minor: 4,
        metadata: {},
        cells: [
          {
            cell_type: "markdown",
            source: "Legacy cell",
            metadata: {}
          }
        ]
      }
    });
    warn.mockRestore();
    model.clearUndoHistory();

    const snapshot = snapshotYNotebook(model);

    expect(snapshot.cells[0]?.id).toBe(model.cells[0]?.id);
    expect(snapshot.toJSON().cells[0]).not.toHaveProperty("id");
    expect(snapshot.nbformatMinor).toBe(4);
    model.dispose();
  });

  it.each([
    ["not JSON", "invalid_json"],
    [
      JSON.stringify({
        nbformat: 3,
        nbformat_minor: 0,
        metadata: {},
        cells: []
      }),
      "unsupported_notebook"
    ],
    [
      JSON.stringify({
        nbformat: 4,
        nbformat_minor: 5,
        metadata: {},
        cells: [
          {
            id: "broken",
            cell_type: "code",
            source: "x = 1",
            metadata: {},
            execution_count: null
          }
        ]
      }),
      "invalid_notebook"
    ]
  ])("rejects malformed content with a domain error", (source, code) => {
    expect(() => decodeNotebookDocument(source)).toThrow(
      expect.objectContaining<Partial<NotebookDocumentError>>({
        code: code as NotebookDocumentError["code"]
      })
    );
  });
});
