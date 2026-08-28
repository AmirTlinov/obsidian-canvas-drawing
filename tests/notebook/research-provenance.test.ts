import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  RESEARCH_METADATA_NAMESPACE,
  assessResearchFreshness,
  decodeNotebookResearchMetadata,
  encodeResearchMetadata,
  isResearchDataSourcePath,
  recordSuccessfulCleanRun,
  researchDataSourceRenamePaths,
  refreshResearchDataSources,
  trackResearchDataSource
} from "../../src/notebook/research-provenance";

import type { NotebookMetadataValue } from "../../src/notebook/notebook-session";
import type {
  ResearchCell,
  ResearchMetadataV1,
  ResearchProvenancePorts
} from "../../src/notebook/research-provenance";

const NOW = new Date("2026-07-30T11:00:00.000Z");
const ENVIRONMENT_HASH = "e".repeat(64);

const cells: readonly ResearchCell[] = [
  {
    id: "question",
    type: "markdown",
    source: "# Question"
  },
  {
    id: "load",
    type: "code",
    source: "data = load('data/results.csv')"
  },
  {
    id: "model",
    type: "code",
    source: "fit(data)"
  }
];

function makePorts(
  files: Readonly<Record<string, string>> = {}
): ResearchProvenancePorts {
  return {
    readBytes: vi.fn((path: string) => {
      const source = files[path];
      if (source === undefined) {
        throw new Error(`Missing fixture: ${path}`);
      }
      return new TextEncoder().encode(source);
    }),
    sha256: (bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    now: () => new Date(NOW)
  };
}

const emptyMetadata = (): ResearchMetadataV1 =>
  decodeNotebookResearchMetadata({});

describe("research metadata v1", () => {
  it("strictly decodes its namespace, sorts sources, and leaves foreign metadata untouched", () => {
    const notebookMetadata = {
      kernelspec: {
        name: "python3",
        display_name: "Python 3"
      },
      custom_extension: {
        nested: ["keep"]
      },
      [RESEARCH_METADATA_NAMESPACE]: {
        version: 1,
        dataSources: [
          sourceRecord("z/data.json", "json", "b"),
          sourceRecord("a/data.csv", "csv", "a")
        ]
      }
    };

    const decoded = decodeNotebookResearchMetadata(notebookMetadata);
    expect(decoded.dataSources.map(({ path }) => path)).toEqual([
      "a/data.csv",
      "z/data.json"
    ]);
    expect(notebookMetadata).toMatchObject({
      kernelspec: {
        name: "python3",
        display_name: "Python 3"
      },
      custom_extension: {
        nested: ["keep"]
      }
    });

    const encoded: NotebookMetadataValue =
      encodeResearchMetadata(decoded);
    expect(encoded).toMatchObject({
      version: 1,
      dataSources: [
        { path: "a/data.csv" },
        { path: "z/data.json" }
      ]
    });
  });

  it.each([
    {
      version: 2,
      dataSources: []
    },
    {
      version: 1,
      dataSources: [],
      guessedFutureField: true
    },
    {
      version: 1,
      dataSources: [sourceRecord("../outside.csv", "csv", "a")]
    },
    {
      version: 1,
      dataSources: [sourceRecord("data/results.csv", "json", "a")]
    },
    {
      version: 1,
      dataSources: [
        {
          path: "data/results.csv",
          kind: "csv",
          bytes: 1,
          sha256: "not-a-hash"
        }
      ]
    }
  ])("rejects malformed owned metadata", (canvasDrawing) => {
    expect(() =>
      decodeNotebookResearchMetadata({
        [RESEARCH_METADATA_NAMESPACE]: canvasDrawing
      })
    ).toThrow(TypeError);
  });
});

describe("research data sources", () => {
  it.each([
    ["data/table.csv", "csv"],
    ["data/workbook.XLSX", "xlsx"],
    ["inputs/records.json", "json"]
  ] as const)(
    "tracks vault-local %s as %s",
    async (path, kind) => {
      const ports = makePorts({
        [path]: "research bytes"
      });
      const tracked = await trackResearchDataSource(
        emptyMetadata(),
        path,
        ports
      );

      expect(tracked.dataSources).toEqual([
        {
          path,
          kind,
          bytes: 14,
          sha256: createHash("sha256")
            .update("research bytes")
            .digest("hex")
        }
      ]);
      expect(ports.readBytes).toHaveBeenCalledWith(path);
    }
  );

  it.each([
    "/absolute/data.csv",
    "C:/outside.csv",
    "../outside.csv",
    "data/../outside.csv",
    "https://example.test/data.csv",
    "data/table.xls",
    "data/table.parquet",
    "data\\table.csv"
  ])("has one predicate for unsupported path %s", (path) => {
    expect(isResearchDataSourcePath(path)).toBe(false);
  });

  it.each([
    "data/table.csv",
    "data/workbook.XLSX",
    "inputs/records.json"
  ])("recognizes supported path %s", (path) => {
    expect(isResearchDataSourcePath(path)).toBe(true);
  });

  it("refreshes both observable sides of a data-source rename", () => {
    expect(
      researchDataSourceRenamePaths(
        "data/old.csv",
        "data/new.csv"
      )
    ).toEqual(["data/old.csv", "data/new.csv"]);
    expect(
      researchDataSourceRenamePaths(
        "data/same.csv",
        "data/same.csv"
      )
    ).toEqual(["data/same.csv"]);
    expect(
      researchDataSourceRenamePaths(
        "notes/context.md",
        "data/context.csv"
      )
    ).toEqual(["data/context.csv"]);
  });
});

describe("clean-run receipt and freshness", () => {
  it("records the minimal receipt and hashes only ordered code cells", async () => {
    const ports = makePorts({
      "data/results.csv": "x\n1"
    });
    const tracked = await trackResearchDataSource(
      emptyMetadata(),
      "data/results.csv",
      ports
    );
    const run = {
      kernelId: "kernel-project-1",
      environmentHash: ENVIRONMENT_HASH,
      executedCellIds: ["load", "model"]
    } as const;
    const recorded = await recordSuccessfulCleanRun(
      tracked,
      cells,
      run,
      ports
    );
    const repeated = await recordSuccessfulCleanRun(
      tracked,
      cells.map((cell) => ({ ...cell })),
      run,
      ports
    );

    expect(recorded.cleanRun).toMatchObject({
      kernelId: "kernel-project-1",
      executedCellIds: ["load", "model"],
      completedAt: NOW.toISOString()
    });
    expect(recorded.cleanRun?.hashes.cells).toMatch(
      /^[a-f0-9]{64}$/u
    );
    expect(recorded.cleanRun?.hashes.dataSources).toMatch(
      /^[a-f0-9]{64}$/u
    );
    expect(recorded.cleanRun?.hashes.environment).toBe(
      ENVIRONMENT_HASH
    );
    expect(recorded.cleanRun?.hashes).toEqual(
      repeated.cleanRun?.hashes
    );
    expect(recorded.cleanRun).not.toHaveProperty("sourceRevision");
    expect(recorded.cleanRun).not.toHaveProperty("kernelSpecName");

    await expect(
      assessResearchFreshness(recorded, cells, ports)
    ).resolves.toMatchObject({ status: "clean", reasons: [] });

    const markdownChanged = cells.map((cell) =>
      cell.type === "markdown"
        ? { ...cell, source: "# Revised narrative" }
        : cell
    );
    await expect(
      assessResearchFreshness(recorded, markdownChanged, ports)
    ).resolves.toMatchObject({ status: "clean", reasons: [] });

    const codeChanged = cells.map((cell) =>
      cell.id === "model"
        ? { ...cell, source: "fit(data, robust=True)" }
        : cell
    );
    await expect(
      assessResearchFreshness(recorded, codeChanged, ports)
    ).resolves.toMatchObject({
      status: "stale",
      reasons: ["code_cells_changed"]
    });

    await expect(
      assessResearchFreshness(
        recorded,
        [cellAt(0), cellAt(2), cellAt(1)],
        ports
      )
    ).resolves.toMatchObject({
      status: "stale",
      reasons: ["code_cells_changed"]
    });
  });

  it("becomes stale when a tracked source hash changes", async () => {
    const originalPorts = makePorts({
      "data/results.csv": "x\n1"
    });
    const tracked = await trackResearchDataSource(
      emptyMetadata(),
      "data/results.csv",
      originalPorts
    );
    const recorded = await recordSuccessfulCleanRun(
      tracked,
      cells,
      {
        kernelId: "kernel-project-1",
        environmentHash: ENVIRONMENT_HASH,
        executedCellIds: ["load", "model"]
      },
      originalPorts
    );

    const changedPorts = makePorts({
      "data/results.csv": "x\n2"
    });
    const refreshed = await refreshResearchDataSources(
      recorded,
      changedPorts
    );
    const freshness = await assessResearchFreshness(
      refreshed,
      cells,
      changedPorts
    );
    expect(refreshed.dataSources[0]?.sha256).not.toBe(
      recorded.dataSources[0]?.sha256
    );
    expect(freshness).toMatchObject({
      status: "stale",
      reasons: ["data_sources_changed"]
    });
  });

  it.each([
    ["model"],
    ["model", "load"]
  ] as const)("rejects partial or out-of-order execution %j", async (...ids) => {
    await expect(
      recordSuccessfulCleanRun(
        emptyMetadata(),
        cells,
        {
          kernelId: "kernel-project-1",
          environmentHash: ENVIRONMENT_HASH,
          executedCellIds: ids
        },
        makePorts()
      )
    ).rejects.toThrow(
      "A clean run must execute every current code cell exactly once"
    );
  });
});

function sourceRecord(
  path: string,
  kind: string,
  hashCharacter: string
): Record<string, unknown> {
  return {
    path,
    kind,
    bytes: 1,
    sha256: hashCharacter.repeat(64)
  };
}

function cellAt(index: number): ResearchCell {
  const cell = cells[index];
  if (cell === undefined) {
    throw new Error(`Missing cell fixture at index ${String(index)}.`);
  }
  return cell;
}
