import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import type * as nbformat from "@jupyterlab/nbformat";

import {
  NotebookResearchCoordinator,
  NotebookResearchRegistry
} from "../../src/notebook/notebook-research-coordinator";
import {
  RESEARCH_METADATA_NAMESPACE,
  decodeNotebookResearchMetadata
} from "../../src/notebook/research-provenance";

import type { NotebookRunReceipt } from "../../src/notebook/jupyter-runtime";
import type { NotebookCellSnapshot } from "../../src/notebook/notebook-document";
import type {
  AddNotebookCellOptions,
  NotebookMetadataValue,
  NotebookSessionEvent
} from "../../src/notebook/notebook-session";
import type {
  NotebookResearchEnvironmentPort,
  NotebookResearchSessionPort,
  NotebookResearchSummary
} from "../../src/notebook/notebook-research-coordinator";
import type {
  ResearchProvenancePorts
} from "../../src/notebook/research-provenance";

const NOTEBOOK = "Research/Study.ipynb";
const ENVIRONMENT_HASH = "e".repeat(64);
const PREVIOUS_ENVIRONMENT_HASH = "p".repeat(64);

describe("NotebookResearchCoordinator", () => {
  it("does not write owned metadata while opening an unowned notebook", async () => {
    const session = new FakeResearchSession();
    const fixture = researchFixture(session);

    await fixture.coordinator.whenIdle();

    expect(session.updateMetadata).not.toHaveBeenCalled();
    expect(session.save).not.toHaveBeenCalled();
    expect(session.add).not.toHaveBeenCalled();
    expect(session.metadata()).toEqual({
      custom_research: { keep: true }
    });
  });

  it("records the executed snapshot but never reports clean when code changes with the same cell id", async () => {
    const session = new FakeResearchSession();
    const fixture = researchFixture(session);
    await fixture.coordinator.whenIdle();
    await recordFirstCleanRun(fixture.coordinator);
    const previous = structuredClone(
      decodeNotebookResearchMetadata(session.metadata()).cleanRun
    );

    const guard = await fixture.coordinator.prepareCleanRun();
    session.setCodeSource("analysis", "estimate = 2");

    await guard.complete(runReceipt("estimate = 1", "kernel-2"));
    await fixture.coordinator.whenIdle();

    const current = decodeNotebookResearchMetadata(
      session.metadata()
    ).cleanRun;
    expect(current?.kernelId).toBe("kernel-2");
    expect(current?.hashes.cells).toBe(previous?.hashes.cells);
    expect(fixture.summaries.at(-1)).toMatchObject({
      status: "stale"
    });
  });

  it("captures data before execution, rejects an in-flight change, and maintains a readable Markdown projection", async () => {
    const session = new FakeResearchSession();
    const files = new Map([["data/results.csv", "estimate\n1"]]);
    const fixture = researchFixture(session, { files });
    await fixture.coordinator.whenIdle();
    await fixture.coordinator.attachDataSources(["data/results.csv"]);

    const projection = session.cells.find(
      (cell) => cell.type === "markdown"
    );
    expect(projection?.source).toContain("## Research data sources");
    expect(projection?.source).toContain("data/results.csv");
    expect(projection?.source).toContain("| CSV |");
    expect(projection?.source).toContain(
      createHash("sha256").update("estimate\n1").digest("hex")
    );

    await recordFirstCleanRun(fixture.coordinator);
    const previous = structuredClone(
      decodeNotebookResearchMetadata(session.metadata()).cleanRun
    );
    const guard = await fixture.coordinator.prepareCleanRun();
    files.set("data/results.csv", "estimate\n2");

    await expect(
      guard.complete(runReceipt("estimate = 1"))
    ).rejects.toMatchObject({
      reason: "data_changed"
    });
    await fixture.coordinator.whenIdle();

    const metadata = decodeNotebookResearchMetadata(session.metadata());
    expect(metadata.cleanRun).toEqual(previous);
    expect(metadata.dataSources[0]?.sha256).toBe(
      createHash("sha256").update("estimate\n2").digest("hex")
    );
    expect(
      session.cells.find((cell) => cell.type === "markdown")?.source
    ).toContain(metadata.dataSources[0]?.sha256);
    expect(fixture.summaries.at(-1)).toMatchObject({
      status: "stale"
    });
  });

  it("rejects a tracked-source event even when bytes return to the captured value, but ignores unrelated paths", async () => {
    const session = new FakeResearchSession();
    const files = new Map([["data/results.csv", "stable"]]);
    const fixture = researchFixture(session, { files });
    await fixture.coordinator.whenIdle();
    await fixture.coordinator.attachDataSources(["data/results.csv"]);
    await recordFirstCleanRun(fixture.coordinator);
    const previous = structuredClone(
      decodeNotebookResearchMetadata(session.metadata()).cleanRun
    );

    const invalidated = await fixture.coordinator.prepareCleanRun();
    files.set("data/results.csv", "temporary");
    fixture.coordinator.notifyDataSourceChanged("data/results.csv");
    files.set("data/results.csv", "stable");
    await expect(
      invalidated.complete(runReceipt("estimate = 1", "kernel-2"))
    ).rejects.toMatchObject({ reason: "data_changed" });
    await fixture.coordinator.whenIdle();
    expect(
      decodeNotebookResearchMetadata(session.metadata()).cleanRun
    ).toEqual(previous);

    const valid = await fixture.coordinator.prepareCleanRun();
    fixture.coordinator.notifyDataSourceChanged("data/unrelated.csv");
    await expect(
      valid.complete(runReceipt("estimate = 1", "kernel-3"))
    ).resolves.toBeUndefined();
    await fixture.coordinator.whenIdle();
    expect(
      decodeNotebookResearchMetadata(session.metadata()).cleanRun?.kernelId
    ).toBe("kernel-3");
    expect(fixture.summaries.at(-1)?.status).toBe("clean");
  });

  it("shares one serialized coordinator across two surface leases so a late old read cannot overwrite a newer descriptor", async () => {
    const oldBytes = new TextEncoder().encode("old");
    const newBytes = new TextEncoder().encode("new");
    const firstRead = deferred<Uint8Array>();
    let reads = 0;
    let activeReads = 0;
    let maximumActiveReads = 0;
    const session = new FakeResearchSession({
      [RESEARCH_METADATA_NAMESPACE]: {
        version: 1,
        dataSources: [
          {
            path: "data/results.csv",
            kind: "csv",
            bytes: oldBytes.byteLength,
            sha256: hashBytes(oldBytes)
          }
        ]
      }
    });
    const environment = environmentFixture();
    const registry = new NotebookResearchRegistry({
      environments: environment.port,
      provenance: {
        readBytes: async () => {
          reads += 1;
          activeReads += 1;
          maximumActiveReads = Math.max(maximumActiveReads, activeReads);
          try {
            return reads === 1 ? await firstRead.promise : newBytes;
          } finally {
            activeReads -= 1;
          }
        },
        sha256: hashBytes,
        now: () => new Date("2026-07-30T11:00:00.000Z")
      },
      onError: vi.fn()
    });

    const first = registry.acquire(session);
    const second = registry.acquire(session);
    expect(second.coordinator).toBe(first.coordinator);
    registry.notifyDataSourceChanged("data/results.csv");
    firstRead.resolve(oldBytes);
    await first.coordinator.whenIdle();

    expect(maximumActiveReads).toBe(1);
    expect(reads).toBe(2);
    expect(
      decodeNotebookResearchMetadata(session.metadata()).dataSources[0]
        ?.sha256
    ).toBe(hashBytes(newBytes));

    first.release();
    await expect(second.coordinator.whenIdle()).resolves.toBeUndefined();
    second.release();
    registry.dispose();
  });

  it("invalidates the visible state when the owned uv.lock changes or disappears", async () => {
    const session = new FakeResearchSession();
    const environment = environmentFixture();
    const fixture = researchFixture(session, { environment });
    await fixture.coordinator.whenIdle();
    await recordFirstCleanRun(fixture.coordinator);
    expect(fixture.summaries.at(-1)).toMatchObject({ status: "clean" });

    environment.lockHash = PREVIOUS_ENVIRONMENT_HASH;
    fixture.coordinator.notifyEnvironmentChanged();
    await fixture.coordinator.whenIdle();
    expect(fixture.summaries.at(-1)?.status).toBe("stale");
    expect(fixture.summaries.at(-1)?.label).toContain(
      "environment changed"
    );

    environment.ready = false;
    fixture.coordinator.notifyEnvironmentChanged();
    await fixture.coordinator.whenIdle();
    expect(fixture.summaries.at(-1)).toMatchObject({ status: "stale" });
  });
});

class FakeResearchSession implements NotebookResearchSessionPort {
  readonly path = NOTEBOOK;
  readonly ready = Promise.resolve();
  state = "writable" as const;
  readonly updateMetadata = vi.fn(
    (namespace: string, value: NotebookMetadataValue): boolean => {
      if (
        JSON.stringify(this.notebookMetadata[namespace]) ===
        JSON.stringify(value)
      ) {
        return false;
      }
      this.notebookMetadata[namespace] = structuredClone(value);
      this.emit("document");
      return true;
    }
  );
  readonly save = vi.fn(() => Promise.resolve());
  readonly add = vi.fn(
    (
      kind: "code" | "markdown" | "raw",
      options: AddNotebookCellOptions = {}
    ): string => {
      const id = `generated-${String(this.cellValues.length + 1)}`;
      this.cellValues.push(
        cellSnapshot(id, kind, options.source ?? "", options.metadata ?? {})
      );
      this.emit("document");
      return id;
    }
  );
  private readonly listeners =
    new Set<(event: NotebookSessionEvent) => void>();
  private readonly cellValues: NotebookCellSnapshot[] = [
    cellSnapshot("analysis", "code", "estimate = 1", {})
  ];
  private revision = 0;

  constructor(
    private readonly notebookMetadata: nbformat.INotebookMetadata = {
      custom_research: { keep: true }
    }
  ) {}

  get cells(): readonly NotebookCellSnapshot[] {
    return structuredClone(this.cellValues);
  }

  metadata(): Readonly<nbformat.INotebookMetadata> {
    return structuredClone(this.notebookMetadata);
  }

  setSource(cellId: string, source: string): boolean {
    const cell = this.cellValues.find((candidate) => candidate.id === cellId);
    if (cell === undefined || cell.source === source) {
      return false;
    }
    const index = this.cellValues.indexOf(cell);
    this.cellValues[index] = cellSnapshot(
      cell.id,
      cell.type,
      source,
      cell.metadata
    );
    this.emit("document");
    return true;
  }

  setCodeSource(cellId: string, source: string): void {
    expect(this.setSource(cellId, source)).toBe(true);
  }

  subscribe(
    listener: (event: NotebookSessionEvent) => void
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(type: NotebookSessionEvent["type"]): void {
    this.revision += 1;
    const event: NotebookSessionEvent = {
      type,
      revision: this.revision,
      state: this.state
    };
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

function researchFixture(
  session: FakeResearchSession,
  options: {
    readonly files?: Map<string, string>;
    readonly environment?: ReturnType<typeof environmentFixture>;
  } = {}
): {
  readonly coordinator: NotebookResearchCoordinator;
  readonly summaries: NotebookResearchSummary[];
} {
  const files = options.files ?? new Map<string, string>();
  const environment = options.environment ?? environmentFixture();
  const summaries: NotebookResearchSummary[] = [];
  const coordinator = new NotebookResearchCoordinator({
    path: NOTEBOOK,
    session,
    environments: environment.port,
    provenance: provenanceFixture(files),
    onError: vi.fn()
  });
  coordinator.subscribe((summary) => summaries.push(summary));
  return { coordinator, summaries };
}

function provenanceFixture(
  files: ReadonlyMap<string, string>
): ResearchProvenancePorts {
  return {
    readBytes: (path) => {
      const value = files.get(path);
      if (value === undefined) {
        throw new Error(`Missing source: ${path}`);
      }
      return new TextEncoder().encode(value);
    },
    sha256: hashBytes,
    now: () => new Date("2026-07-30T11:00:00.000Z")
  };
}

function environmentFixture(): {
  ready: boolean;
  lockHash: string;
  readonly port: NotebookResearchEnvironmentPort;
} {
  const fixture = {
    ready: true,
    lockHash: ENVIRONMENT_HASH,
    port: {
      inspect: vi.fn(() =>
        Promise.resolve({
          projectRoot: "/vault/Research",
          pyprojectPath: "/vault/Research/pyproject.toml",
          lockPath: "/vault/Research/uv.lock",
          pythonPath: "/vault/Research/.venv/bin/python",
          kernelName: "canvas-research-test",
          kernelDisplayName: "Canvas Research (Research)",
          ready: fixture.ready,
          ...(fixture.ready ? { lockHash: fixture.lockHash } : {})
        })
      )
    }
  };
  return fixture;
}

async function recordFirstCleanRun(
  coordinator: NotebookResearchCoordinator
): Promise<void> {
  const guard = await coordinator.prepareCleanRun();
  await guard.complete(runReceipt("estimate = 1"));
  await coordinator.whenIdle();
}

function runReceipt(
  source: string,
  kernelId = "kernel-1"
): NotebookRunReceipt {
  return {
    notebookPath: `/vault/${NOTEBOOK}`,
    sourceRevision: "executed-revision",
    executedCodeCells: [{ id: "analysis", source }],
    kernelId,
    kernelSpecName: "canvas-research-test",
    environmentLockHash: ENVIRONMENT_HASH,
    cells: [
      {
        notebookPath: `/vault/${NOTEBOOK}`,
        cellId: "analysis",
        sourceRevision: "executed-revision",
        kernelId,
        status: "ok",
        executionCount: 1
      }
    ]
  };
}

function cellSnapshot(
  id: string,
  type: string,
  source: string,
  metadata: Readonly<Partial<nbformat.ICellMetadata>>
): NotebookCellSnapshot {
  return {
    id,
    type,
    source,
    executionCount: null,
    outputs: [],
    metadata: structuredClone(metadata)
  };
}

function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
