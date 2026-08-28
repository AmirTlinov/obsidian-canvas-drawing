import { describe, expect, it, vi } from "vitest";

import {
  NotebookSessionRegistry,
  canonicalNotebookPath
} from "../../src/notebook/notebook-session";
import { decodeNotebookDocument } from "../../src/notebook/notebook-document";

import type { YNotebook } from "@jupyter/ydoc";
import type {
  NotebookDocumentConnection,
  NotebookDocumentProvider,
  NotebookProviderStatus,
  NotebookSessionError
} from "../../src/notebook/notebook-session";

const LEGACY_NOTEBOOK = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 4,
  metadata: {
    kernelspec: {
      name: "python3",
      display_name: "Python 3"
    }
  },
  cells: [
    {
      cell_type: "markdown",
      source: ["# Study\n", "A reproducible question"],
      metadata: {}
    },
    {
      cell_type: "code",
      source: "print(42)",
      metadata: {},
      execution_count: null,
      outputs: []
    }
  ]
});

describe("NotebookSession", () => {
  it("opens a provider-backed 4.4 notebook without a save, id rewrite, or initial undo step", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const readSnapshot = vi.fn(() =>
      Promise.resolve(LEGACY_NOTEBOOK)
    );
    const registry = new NotebookSessionRegistry({
      readSnapshot,
      provider: fixture.provider
    });

    const lease = await registry.acquire(
      "Research//./Treatment.ipynb"
    );
    await lease.session.ready;

    expect(lease.session.path).toBe("Research/Treatment.ipynb");
    expect(lease.session.state).toBe("writable");
    expect(lease.session.providerTrustVerified).toBe(true);
    expect(lease.session.read().toJSON()).toMatchObject({
      nbformat: 4,
      nbformat_minor: 4,
      metadata: {
        kernelspec: {
          name: "python3",
          display_name: "Python 3"
        }
      },
      cells: [
        {
          cell_type: "markdown",
          source: "# Study\nA reproducible question",
          metadata: {}
        },
        {
          cell_type: "code",
          source: "print(42)",
          metadata: {},
          execution_count: null,
          outputs: []
        }
      ]
    });
    expect(lease.session.cells.every((cell) => cell.id.length > 0)).toBe(
      true
    );
    expect(
      lease.session.read().toJSON().cells.every((cell) => cell.id === undefined)
    ).toBe(true);
    expect(lease.session.canUndo).toBe(false);
    expect(fixture.connection.save).not.toHaveBeenCalled();
    expect(readSnapshot).toHaveBeenCalledOnce();

    lease.release();
  });

  it("promotes 4.4 cell ids only inside the first explicit edit and undoes it as one change", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const markdownId = lease.session.cells[0]?.id;
    if (markdownId === undefined) {
      throw new Error("Expected a markdown cell.");
    }

    expect(
      lease.session.setSource(markdownId, "# Revised study")
    ).toBe(true);

    const edited = lease.session.read().toJSON();
    expect(edited.nbformat_minor).toBe(5);
    expect(edited.cells[0]).toMatchObject({
      id: markdownId,
      source: "# Revised study"
    });
    expect(edited.cells[1]?.id).toBeTypeOf("string");
    expect(lease.session.canUndo).toBe(true);

    expect(lease.session.undo()).toBe(true);
    const undone = lease.session.read().toJSON();
    // The first real edit deliberately upgrades the document to the
    // cell-id-bearing 4.5 schema. Undo reverts the user's content change, not
    // that one-way format upgrade.
    expect(undone.nbformat_minor).toBe(5);
    expect(undone.cells[0]?.source).toBe(
      "# Study\nA reproducible question"
    );
    expect(undone.cells[0]).toHaveProperty("id", markdownId);

    expect(lease.session.redo()).toBe(true);
    const redone = lease.session.read().toJSON();
    expect(redone.nbformat_minor).toBe(5);
    expect(redone.cells[0]).toMatchObject({
      id: markdownId,
      source: "# Revised study"
    });
    lease.release();
  });

  it("applies cell, execution, and research metadata changes through the same model", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const codeId = lease.session.cells[1]?.id;
    if (codeId === undefined) {
      throw new Error("Expected a code cell.");
    }

    const addedId = withoutDetachedYjsWarnings(() =>
      lease.session.add("markdown", {
        at: 1,
        source: "## Method"
      })
    );
    expect(lease.session.move(addedId, 0)).toBe(true);
    expect(
      lease.session.replaceExecutionResult(codeId, {
        executionCount: 1,
        outputs: [
          {
            output_type: "stream",
            name: "stdout",
            text: "42\n"
          }
        ]
      })
    ).toBe(true);
    expect(
      lease.session.updateMetadata("canvas_drawing", {
        dataSources: [
          {
            path: "data/input.csv",
            sha256: "abc"
          }
        ]
      })
    ).toBe(true);
    await lease.session.save();

    expect(lease.session.cells.map((cell) => cell.id)).toEqual([
      addedId,
      expect.any(String),
      codeId
    ]);
    expect(
      lease.session.cells.find((cell) => cell.id === codeId)
    ).toMatchObject({
      executionCount: 1,
      outputs: [
        {
          output_type: "stream",
          text: "42\n"
        }
      ]
    });
    expect(lease.session.metadata()).toMatchObject({
      canvas_drawing: {
        dataSources: [
          {
            path: "data/input.csv",
            sha256: "abc"
          }
        ]
      }
    });
    expect(fixture.connection.save).toHaveBeenCalledOnce();

    expect(lease.session.clearOutputs(codeId)).toBe(true);
    expect(
      lease.session.cells.find((cell) => cell.id === codeId)
    ).toMatchObject({
      executionCount: null,
      outputs: []
    });
    lease.session.delete(addedId);
    expect(lease.session.cells.some((cell) => cell.id === addedId)).toBe(
      false
    );
    lease.release();
  });

  it("preserves attachments, unknown metadata, and rich output fields through a real edit", async () => {
    const source = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        custom_research: {
          protocol: "double-blind",
          nested: { retained: true }
        }
      },
      cells: [
        {
          id: "method",
          cell_type: "markdown",
          source: "## Method",
          metadata: { custom: { role: "protocol" } },
          attachments: {
            "diagram.svg": {
              "image/svg+xml": "<svg><circle r=\"4\"/></svg>"
            }
          }
        },
        {
          id: "analysis",
          cell_type: "code",
          source: "estimate = 0.42",
          metadata: { custom: ["keep", "me"] },
          execution_count: 1,
          outputs: [
            {
              output_type: "display_data",
              data: {
                "application/vnd.example+json": {
                  estimate: 0.42
                },
                "image/svg+xml": "<svg></svg>"
              },
              metadata: { needs_background: "light" },
              transient: { display_id: "estimate" }
            }
          ]
        }
      ]
    });
    const fixture = createProviderFixture(source);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(source),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Rich.ipynb");
    await lease.session.ready;

    lease.session.setSource("analysis", "estimate = 0.43");
    const edited = lease.session.read().toJSON();

    expect(edited.metadata).toMatchObject({
      custom_research: {
        protocol: "double-blind",
        nested: { retained: true }
      }
    });
    expect(edited.cells[0]).toMatchObject({
      attachments: {
        "diagram.svg": {
          "image/svg+xml": "<svg><circle r=\"4\"/></svg>"
        }
      },
      metadata: { custom: { role: "protocol" } }
    });
    expect(edited.cells[1]).toMatchObject({
      source: "estimate = 0.43",
      metadata: { custom: ["keep", "me"] },
      outputs: [
        {
          data: {
            "application/vnd.example+json": {
              estimate: 0.42
            },
            "image/svg+xml": "<svg></svg>"
          },
          metadata: { needs_background: "light" },
          transient: { display_id: "estimate" }
        }
      ]
    });
    lease.release();
  });

  it("keeps streamed execution state out of the human edit undo history", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const codeId = lease.session.cells[1]?.id;
    if (codeId === undefined) {
      throw new Error("Expected a code cell.");
    }

    lease.session.setExecutionState(codeId, "running");
    lease.session.replaceExecutionResult(codeId, {
      executionCount: 1,
      outputs: [
        {
          output_type: "stream",
          name: "stdout",
          text: "one\n"
        }
      ]
    });
    lease.session.replaceExecutionResult(codeId, {
      executionCount: 1,
      outputs: [
        {
          output_type: "stream",
          name: "stdout",
          text: "one\ntwo\n"
        }
      ]
    });
    lease.session.setExecutionState(codeId, "idle");

    expect(lease.session.canUndo).toBe(false);
    expect(
      lease.session.cells.find((cell) => cell.id === codeId)
    ).toMatchObject({
      executionCount: 1,
      outputs: [
        {
          output_type: "stream",
          text: "one\ntwo\n"
        }
      ]
    });
    lease.release();
  });

  it("keeps a failed provider snapshot read-only instead of creating a Vault writer", async () => {
    const provider: NotebookDocumentProvider = {
      connect: vi.fn(() => {
        throw new Error("Jupyter collaboration is offline");
      })
    };
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider
    });
    const lease = await registry.acquire("Research/Offline.ipynb");
    await lease.session.ready;

    expect(lease.session.state).toBe("readonly");
    expect(lease.session.providerTrustVerified).toBe(false);
    expect(lease.session.readonlyReason).toBe(
      "Jupyter collaboration is offline"
    );
    expect(lease.session.cells).toHaveLength(2);
    expect(() =>
      lease.session.setSource(
        lease.session.cells[0]?.id ?? "",
        "must not write"
      )
    ).toThrow(
      expect.objectContaining<Partial<NotebookSessionError>>({
        code: "readonly"
      })
    );
    lease.release();
  });

  it("makes disconnect read-only and resumes the same shared document after reconnect", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const firstId = lease.session.cells[0]?.id ?? "";
    const events: string[] = [];
    lease.session.subscribe((event) => {
      events.push(`${event.type}:${event.state}`);
    });

    fixture.connection.emit("disconnected");
    expect(lease.session.state).toBe("readonly");
    expect(() => lease.session.setSource(firstId, "offline edit")).toThrow(
      expect.objectContaining<Partial<NotebookSessionError>>({
        code: "readonly"
      })
    );

    fixture.connection.emit("connected");
    expect(lease.session.state).toBe("writable");
    expect(lease.session.cells[0]?.id).toBe(firstId);
    expect(lease.session.setSource(firstId, "connected edit")).toBe(true);
    expect(events).toEqual([
      "state:readonly",
      "state:writable",
      "document:writable"
    ]);
    lease.release();
  });

  it("fails closed when Jupyter reports a document conflict", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const firstId = lease.session.cells[0]?.id ?? "";

    fixture.connection.emit("conflict");

    expect(lease.session.state).toBe("readonly");
    expect(lease.session.readonlyReason).toContain(
      "changed outside the shared Jupyter document"
    );
    expect(() =>
      lease.session.setSource(firstId, "must not fork")
    ).toThrow(
      expect.objectContaining<Partial<NotebookSessionError>>({
        code: "readonly"
      })
    );
    lease.release();
  });

  it("persists before delegating explicit trust to Jupyter Notary", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const trustEvents: number[] = [];
    lease.session.subscribe((event) => {
      if (event.type === "trust") {
        trustEvents.push(event.revision);
      }
    });

    await lease.session.trust();

    expect(fixture.connection.save).toHaveBeenCalledOnce();
    expect(fixture.connection.trust).toHaveBeenCalledOnce();
    expect(
      fixture.connection.save.mock.invocationCallOrder[0]
    ).toBeLessThan(
      fixture.connection.trust.mock.invocationCallOrder[0] ?? 0
    );
    expect(lease.session.explicitlyTrusted).toBe(true);
    expect(trustEvents).toEqual([0]);

    const laterSurface =
      await registry.acquire("Research/./Study.ipynb");
    expect(laterSurface.session.explicitlyTrusted).toBe(true);
    expect(laterSurface.session.execution).toBe(
      lease.session.execution
    );

    const cellId = laterSurface.session.cells[0]?.id ?? "";
    laterSurface.session.setSource(cellId, "# Trust invalidated by edit");
    expect(lease.session.explicitlyTrusted).toBe(false);
    expect(laterSurface.session.explicitlyTrusted).toBe(false);

    lease.release();
    laterSurface.release();
  });

  it("does not treat provider state hashes as notebook edits", async () => {
    const connection = new FakeConnection();
    const provider: NotebookDocumentProvider = {
      connect: vi.fn((_path: string, model: YNotebook) => {
        withoutDetachedYjsWarnings(() => {
          model.fromJSON(
            decodeNotebookDocument(LEGACY_NOTEBOOK).toJSON()
          );
        });
        connection.save.mockImplementation(() => {
          model.setState("hash", `saved-${String(Date.now())}`);
          return Promise.resolve();
        });
        return connection;
      })
    };
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const cellId = lease.session.cells[0]?.id ?? "";
    const documentEvents: number[] = [];
    lease.session.subscribe((event) => {
      if (event.type === "document") {
        documentEvents.push(event.revision);
      }
    });

    lease.session.setSource(cellId, "# Saved once");
    await lease.session.save();

    expect(lease.session.revision).toBe(1);
    expect(documentEvents).toEqual([1]);
    lease.release();
    await vi.waitFor(() => {
      expect(lease.session.state).toBe("disposed");
    });
    expect(connection.save).toHaveBeenCalledOnce();
  });
});

describe("NotebookSessionRegistry", () => {
  it("shares one provider session for canonical path aliases until the final lease releases", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const readSnapshot = vi.fn(() =>
      Promise.resolve(LEGACY_NOTEBOOK)
    );
    const registry = new NotebookSessionRegistry({
      readSnapshot,
      provider: fixture.provider
    });

    const [first, second] = await Promise.all([
      registry.acquire("Research/./Study.ipynb"),
      registry.acquire("Research/Notes/../Study.ipynb")
    ]);
    await Promise.all([first.session.ready, second.session.ready]);

    expect(first.session).toBe(second.session);
    expect(first.session.execution).toBe(second.session.execution);
    expect(readSnapshot).toHaveBeenCalledOnce();
    expect(fixture.provider.connect).toHaveBeenCalledOnce();

    first.release();
    expect(first.session.state).toBe("writable");
    expect(fixture.connection.dispose).not.toHaveBeenCalled();

    second.release();
    await vi.waitFor(() => {
      expect(first.session.state).toBe("disposed");
    });
    expect(fixture.connection.dispose).toHaveBeenCalledOnce();
  });

  it("reserves a pending acquire before another lease can start closing the session", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const first = await registry.acquire("Research/Study.ipynb");
    await first.session.ready;

    const secondPending = registry.acquire("Research/./Study.ipynb");
    first.release();
    const second = await secondPending;

    expect(second.session).toBe(first.session);
    expect(second.session.state).toBe("writable");
    expect(fixture.provider.connect).toHaveBeenCalledOnce();
    expect(fixture.connection.dispose).not.toHaveBeenCalled();

    second.release();
    await registry.dispose();
    expect(fixture.connection.dispose).toHaveBeenCalledOnce();
  });

  it("keeps the canonical autosave alive after the editing lease releases", async () => {
    vi.useFakeTimers();
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });

    try {
      const [editingLease, survivingLease] = await Promise.all([
        registry.acquire("Research/Study.ipynb"),
        registry.acquire("Research/./Study.ipynb")
      ]);
      await editingLease.session.ready;
      editingLease.session.setSource(
        editingLease.session.cells[0]?.id ?? "",
        "# Saved by the shared session"
      );

      editingLease.release();
      expect(survivingLease.session.state).toBe("writable");

      await vi.advanceTimersByTimeAsync(649);
      expect(fixture.connection.save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(fixture.connection.save).toHaveBeenCalledOnce();
      expect(survivingLease.session.state).toBe("writable");

      survivingLease.release();
      await registry.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not save on open and coalesces edits while history changes still autosave", async () => {
    vi.useFakeTimers();
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });

    try {
      const lease = await registry.acquire("Research/Study.ipynb");
      await lease.session.ready;
      const cellId = lease.session.cells[0]?.id ?? "";

      await vi.advanceTimersByTimeAsync(1_300);
      expect(fixture.connection.save).not.toHaveBeenCalled();

      expect(lease.session.setSource(cellId, "# First draft")).toBe(true);
      expect(lease.session.setSource(cellId, "# Final draft")).toBe(true);
      expect(lease.session.setSource(cellId, "# Final draft")).toBe(false);
      await vi.advanceTimersByTimeAsync(650);
      expect(fixture.connection.save).toHaveBeenCalledTimes(1);

      expect(lease.session.undo()).toBe(true);
      await vi.advanceTimersByTimeAsync(650);
      expect(fixture.connection.save).toHaveBeenCalledTimes(2);

      expect(lease.session.redo()).toBe(true);
      await vi.advanceTimersByTimeAsync(650);
      expect(fixture.connection.save).toHaveBeenCalledTimes(3);

      expect(
        lease.session.setSource(cellId, "# Explicitly saved")
      ).toBe(true);
      await lease.session.save();
      await vi.advanceTimersByTimeAsync(1_300);
      expect(fixture.connection.save).toHaveBeenCalledTimes(4);

      expect(
        lease.session.setSource(cellId, "# Saved on final close")
      ).toBe(true);
      lease.release();
      await registry.dispose();
      await vi.advanceTimersByTimeAsync(1_300);
      expect(fixture.connection.save).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed session autosave through the registry callback", async () => {
    vi.useFakeTimers();
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const saveFailure = new Error("Jupyter save rejected");
    fixture.connection.save.mockRejectedValueOnce(saveFailure);
    const onSaveError = vi.fn();
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider,
      onSaveError
    });

    try {
      const lease = await registry.acquire("Research/Study.ipynb");
      await lease.session.ready;
      lease.session.setSource(
        lease.session.cells[0]?.id ?? "",
        "# Retry on close"
      );

      await vi.advanceTimersByTimeAsync(650);

      expect(onSaveError).toHaveBeenCalledOnce();
      expect(onSaveError).toHaveBeenCalledWith(
        "Research/Study.ipynb",
        saveFailure
      );

      lease.release();
      await registry.dispose();
      expect(fixture.connection.save).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for an active autosave before disposing its provider", async () => {
    vi.useFakeTimers();
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const activeSave = deferred<undefined>();
    fixture.connection.save.mockImplementation(() => activeSave.promise);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });

    try {
      const lease = await registry.acquire("Research/Study.ipynb");
      await lease.session.ready;
      lease.session.setSource(
        lease.session.cells[0]?.id ?? "",
        "# Saving"
      );
      await vi.advanceTimersByTimeAsync(650);
      expect(fixture.connection.save).toHaveBeenCalledOnce();

      const disposing = registry.dispose();
      await Promise.resolve();
      expect(fixture.connection.dispose).not.toHaveBeenCalled();

      activeSave.resolve(undefined);
      await disposing;

      expect(fixture.connection.save).toHaveBeenCalledOnce();
      expect(fixture.connection.dispose).toHaveBeenCalledOnce();
      expect(lease.session.state).toBe("disposed");
      lease.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes saves and persists the newest dirty revision", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const firstSave = deferred<undefined>();
    const secondSave = deferred<undefined>();
    fixture.connection.save
      .mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(() => secondSave.promise);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    const cellId = lease.session.cells[0]?.id ?? "";

    lease.session.setSource(cellId, "revision one");
    const savingFirst = lease.session.save();
    await vi.waitFor(() => {
      expect(fixture.connection.save).toHaveBeenCalledTimes(1);
    });
    lease.session.setSource(cellId, "revision two");
    const savingSecond = lease.session.save();
    expect(fixture.connection.save).toHaveBeenCalledTimes(1);

    firstSave.resolve(undefined);
    await savingFirst;
    await vi.waitFor(() => {
      expect(fixture.connection.save).toHaveBeenCalledTimes(2);
    });
    secondSave.resolve(undefined);
    await savingSecond;

    lease.release();
    await vi.waitFor(() => {
      expect(lease.session.state).toBe("disposed");
    });
    expect(fixture.connection.save).toHaveBeenCalledTimes(2);
  });

  it("holds reopen behind the final dirty save and never creates two writable sessions", async () => {
    let persisted = LEGACY_NOTEBOOK;
    let activeConnections = 0;
    let maximumActiveConnections = 0;
    const closeSave = deferred<undefined>();
    const connections: FakeConnection[] = [];
    const connect = vi.fn((_path: string, model: YNotebook) => {
      withoutDetachedYjsWarnings(() => {
        model.fromJSON(decodeNotebookDocument(persisted).toJSON());
      });
      activeConnections += 1;
      maximumActiveConnections = Math.max(
        maximumActiveConnections,
        activeConnections
      );
      const connection = new FakeConnection();
      const originalDispose = connection.dispose.getMockImplementation();
      connection.dispose.mockImplementation(() => {
        originalDispose?.();
        activeConnections -= 1;
      });
      if (connections.length === 0) {
        connection.save.mockImplementationOnce(async () => {
          await closeSave.promise;
          persisted = JSON.stringify(model.toJSON());
        });
      }
      connections.push(connection);
      return connection;
    });
    const provider: NotebookDocumentProvider = {
      connect
    };
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(persisted),
      provider
    });
    const first = await registry.acquire("Research/Study.ipynb");
    await first.session.ready;
    const cellId = first.session.cells[0]?.id ?? "";
    first.session.setSource(cellId, "# Persist before reopen");

    first.release();
    const reopening = registry.acquire("Research/Study.ipynb");
    await vi.waitFor(() => {
      expect(connections[0]?.save).toHaveBeenCalledOnce();
    });
    expect(connect).toHaveBeenCalledOnce();
    expect(activeConnections).toBe(1);

    closeSave.resolve(undefined);
    const second = await reopening;
    await second.session.ready;

    expect(connect).toHaveBeenCalledTimes(2);
    expect(maximumActiveConnections).toBe(1);
    expect(second.session.cells[0]?.source).toBe(
      "# Persist before reopen"
    );
    second.release();
  });

  it("does not rewrite a clean notebook when its final lease closes", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;

    lease.release();
    await vi.waitFor(() => {
      expect(lease.session.state).toBe("disposed");
    });

    expect(fixture.connection.save).not.toHaveBeenCalled();
  });

  it("reconnects a dirty disconnected document before final close", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const onSaveError = vi.fn();
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider,
      onSaveError
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    lease.session.setSource(
      lease.session.cells[0]?.id ?? "",
      "# Persist after reconnect"
    );
    fixture.connection.emit("disconnected");

    lease.release();
    await vi.waitFor(() => {
      expect(lease.session.state).toBe("disposed");
    });

    expect(fixture.connection.reconnect).toHaveBeenCalledOnce();
    expect(fixture.connection.save).toHaveBeenCalledOnce();
    expect(onSaveError).not.toHaveBeenCalled();
  });

  it("reports unsaved conflict edits instead of silently discarding them", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const onSaveError = vi.fn();
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider,
      onSaveError
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    lease.session.setSource(
      lease.session.cells[0]?.id ?? "",
      "# Rejected branch"
    );
    fixture.connection.emit("conflict");

    lease.release();
    await vi.waitFor(() => {
      expect(lease.session.state).toBe("disposed");
    });

    expect(fixture.connection.save).not.toHaveBeenCalled();
    expect(onSaveError).toHaveBeenCalledWith(
      "Research/Study.ipynb",
      expect.objectContaining<Partial<NotebookSessionError>>({
        code: "readonly"
      })
    );
  });

  it.each([
    "",
    "/absolute.ipynb",
    "../outside.ipynb",
    "Research/../../outside.ipynb"
  ])("rejects a non-vault-relative path: %s", (path) => {
    expect(() => canonicalNotebookPath(path)).toThrow(
      expect.objectContaining<Partial<NotebookSessionError>>({
        code: "invalid_path"
      })
    );
  });

  it("saves a dirty retired path before disposal even while a stale lease remains", async () => {
    const fixture = createProviderFixture(LEGACY_NOTEBOOK);
    const registry = new NotebookSessionRegistry({
      readSnapshot: () => Promise.resolve(LEGACY_NOTEBOOK),
      provider: fixture.provider
    });
    const lease = await registry.acquire("Research/Study.ipynb");
    await lease.session.ready;
    lease.session.setSource(
      lease.session.cells[0]?.id ?? "",
      "# Persist before path retirement"
    );

    await registry.close("Research/./Study.ipynb");

    expect(lease.session.state).toBe("disposed");
    expect(fixture.connection.dispose).toHaveBeenCalledOnce();
    expect(fixture.connection.save).toHaveBeenCalledOnce();

    lease.release();
    expect(fixture.connection.dispose).toHaveBeenCalledOnce();
  });
});

function createProviderFixture(source: string): {
  readonly provider: NotebookDocumentProvider & {
    connect: ReturnType<typeof vi.fn>;
  };
  readonly connection: FakeConnection;
} {
  const connection = new FakeConnection();
  const provider = {
    connect: vi.fn((_path: string, model: YNotebook) => {
      withoutDetachedYjsWarnings(() => {
        model.fromJSON(decodeNotebookDocument(source).toJSON());
      });
      return connection;
    })
  };
  return { provider, connection };
}

function withoutDetachedYjsWarnings<T>(change: () => T): T {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    return change();
  } finally {
    warn.mockRestore();
  }
}

class FakeConnection implements NotebookDocumentConnection {
  readonly ready = Promise.resolve();
  status: NotebookProviderStatus = "connected";
  readonly save = vi.fn(() => Promise.resolve());
  readonly trust = vi.fn(() => Promise.resolve());
  readonly reconnect = vi.fn(() => {
    this.emit("connected");
    return Promise.resolve();
  });
  readonly dispose = vi.fn();
  private readonly listeners = new Set<
    (status: NotebookProviderStatus) => void
  >();

  subscribeStatus(
    listener: (status: NotebookProviderStatus) => void
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(status: NotebookProviderStatus): void {
    this.status = status;
    for (const listener of this.listeners) {
      listener(status);
    }
  }
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
