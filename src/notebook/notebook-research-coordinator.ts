import {
  RESEARCH_METADATA_NAMESPACE,
  assessResearchFreshness,
  decodeNotebookResearchMetadata,
  encodeResearchMetadata,
  recordSuccessfulCleanRun,
  refreshResearchDataSources,
  trackResearchDataSource
} from "./research-provenance";

import type { NotebookRunReceipt } from "./jupyter-runtime";
import type {
  NotebookSession,
  NotebookSessionEvent
} from "./notebook-session";
import type { ProjectEnvironmentStatus } from "./project-environment-contract";
import type {
  ResearchDataSource,
  ResearchMetadataV1,
  ResearchProvenancePorts
} from "./research-provenance";

const DATA_SOURCES_CELL_ROLE = "data_sources";
const DATA_SOURCES_CELL_VERSION = 1;

export interface NotebookResearchSummary {
  readonly status: "clean" | "stale" | "none";
  readonly label: string;
  readonly dataSources: readonly string[];
}

export interface NotebookResearchRunGuard {
  complete(receipt: NotebookRunReceipt): Promise<void>;
}

export interface NotebookResearchEnvironmentPort {
  inspect(notebookPath: string): Promise<ProjectEnvironmentStatus>;
}

export type NotebookResearchSessionPort = Pick<
  NotebookSession,
  | "path"
  | "state"
  | "ready"
  | "cells"
  | "metadata"
  | "updateMetadata"
  | "setSource"
  | "add"
  | "save"
  | "subscribe"
>;

export interface NotebookResearchCoordinatorOptions {
  readonly path: string;
  readonly session: NotebookResearchSessionPort;
  readonly provenance: ResearchProvenancePorts;
  readonly environments: NotebookResearchEnvironmentPort;
  readonly onError: (message: string, error: unknown) => void;
}

class NotebookResearchRunInvalidatedError extends Error {
  constructor(
    readonly reason:
      | "data_changed"
      | "environment_changed",
    message: string
  ) {
    super(message);
    this.name = "NotebookResearchRunInvalidatedError";
  }
}

interface ResearchRunBasis {
  readonly dataSources: readonly ResearchDataSource[];
  readonly dataEpoch: number;
}

/**
 * One serialized research/provenance lifecycle for one canonical notebook
 * session. Surfaces observe its summary; none of them owns an independent
 * refresh queue or clean-run receipt.
 */
export class NotebookResearchCoordinator {
  private readonly listeners =
    new Set<(summary: NotebookResearchSummary) => void>();
  private readonly unsubscribeSession: () => void;
  private tail: Promise<void> = Promise.resolve();
  private summaryValue: NotebookResearchSummary | null = null;
  private dataEpoch = 0;
  private disposed = false;

  constructor(private readonly options: NotebookResearchCoordinatorOptions) {
    this.unsubscribeSession = options.session.subscribe(
      this.onSessionEvent
    );
    this.queueBackground(
      () => this.refresh(true),
      "Notebook reproducibility state could not be initialized."
    );
  }

  get path(): string {
    return this.options.path;
  }

  subscribe(
    listener: (summary: NotebookResearchSummary) => void
  ): () => void {
    this.assertLive();
    this.listeners.add(listener);
    if (this.summaryValue !== null) {
      listener(this.summaryValue);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  attachDataSources(paths: readonly string[]): Promise<void> {
    if (paths.length > 0) {
      this.dataEpoch += 1;
    }
    return this.enqueue(async () => {
      await this.options.session.ready;
      this.assertLive();
      let metadata = decodeNotebookResearchMetadata(
        this.options.session.metadata()
      );
      for (const sourcePath of paths) {
        metadata = await trackResearchDataSource(
          metadata,
          sourcePath,
          this.options.provenance
        );
        this.assertLive();
      }
      await this.persistMetadataAndProjection(metadata);
      await this.publishSummary(metadata);
    });
  }

  prepareCleanRun(): Promise<NotebookResearchRunGuard> {
    return this.enqueue(async () => {
      await this.options.session.ready;
      this.assertLive();
      const dataEpoch = this.dataEpoch;
      const metadata = await this.refreshTrackedSources(
        decodeNotebookResearchMetadata(this.options.session.metadata())
      );
      await this.persistMetadataAndProjection(metadata);
      await this.publishSummary(metadata);
      const basis: ResearchRunBasis = {
        dataSources: cloneDataSources(metadata.dataSources),
        dataEpoch
      };
      return {
        complete: (receipt) =>
          this.enqueue(() => this.completeCleanRun(basis, receipt))
      };
    });
  }

  notifyDataSourceChanged(filePath: string): void {
    if (this.disposed) {
      return;
    }
    let tracked = false;
    try {
      tracked = decodeNotebookResearchMetadata(
        this.options.session.metadata()
      ).dataSources.some((source) => source.path === filePath);
    } catch (error) {
      this.options.onError(
        "Notebook research metadata is invalid.",
        error
      );
      return;
    }
    if (!tracked) {
      return;
    }
    this.dataEpoch += 1;
    this.queueBackground(async () => {
      await this.options.session.ready;
      await this.refresh(true);
    }, "Notebook data-source state could not be refreshed.");
  }

  notifyEnvironmentChanged(): void {
    this.queueBackground(
      () => this.refresh(false),
      "Notebook environment state could not be refreshed."
    );
  }

  async whenIdle(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.tail;
      await current;
    } while (current !== this.tail);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeSession();
    this.listeners.clear();
  }

  private async completeCleanRun(
    basis: ResearchRunBasis,
    receipt: NotebookRunReceipt
  ): Promise<void> {
    await this.options.session.ready;
    this.assertLive();
    if (receipt.cells.some((cell) => cell.status !== "ok")) {
      await this.refresh(false);
      return;
    }

    let current = decodeNotebookResearchMetadata(
      this.options.session.metadata()
    );
    current = await this.refreshTrackedSources(current);
    this.assertLive();
    const dataChanged = !sameDataSources(
      basis.dataSources,
      current.dataSources
    ) || basis.dataEpoch !== this.dataEpoch;
    const environment = await this.options.environments.inspect(
      this.options.path
    );
    this.assertLive();
    const environmentChanged =
      !environment.ready ||
      environment.lockHash !== receipt.environmentLockHash;

    if (dataChanged || environmentChanged) {
      await this.persistMetadataAndProjection(current);
      await this.publishSummary(current);
      if (dataChanged) {
        throw new NotebookResearchRunInvalidatedError(
          "data_changed",
          "A tracked data source changed during the fresh run."
        );
      }
      throw new NotebookResearchRunInvalidatedError(
        "environment_changed",
        "The locked Python environment changed during the fresh run."
      );
    }

    const recorded = await recordSuccessfulCleanRun(
      current,
      receipt.executedCodeCells.map((cell) => ({
        id: cell.id,
        type: "code",
        source: cell.source
      })),
      {
        kernelId: receipt.kernelId,
        environmentHash: receipt.environmentLockHash,
        executedCellIds: receipt.cells.map((cell) => cell.cellId)
      },
      this.options.provenance
    );
    this.assertLive();
    await this.persistMetadataAndProjection(recorded);
    await this.publishSummary(recorded);
  }

  private async refresh(refreshSources: boolean): Promise<void> {
    await this.options.session.ready;
    this.assertLive();
    let metadata = decodeNotebookResearchMetadata(
      this.options.session.metadata()
    );
    if (refreshSources) {
      try {
        metadata = await this.refreshTrackedSources(metadata);
      } catch {
        this.publish({
          status: "stale",
          label: "Stale - a tracked data source is unavailable",
          dataSources: metadata.dataSources.map((source) => source.path)
        });
        return;
      }
      this.assertLive();
      await this.persistMetadataAndProjection(metadata);
    }
    await this.publishSummary(metadata);
  }

  private async refreshTrackedSources(
    metadata: ResearchMetadataV1
  ): Promise<ResearchMetadataV1> {
    const refreshed = await refreshResearchDataSources(
      metadata,
      this.options.provenance
    );
    this.assertLive();
    return refreshed;
  }

  private async persistMetadataAndProjection(
    metadata: ResearchMetadataV1
  ): Promise<void> {
    this.assertLive();
    if (this.options.session.state !== "writable") {
      return;
    }
    const notebookMetadata = this.options.session.metadata();
    if (
      !Object.prototype.hasOwnProperty.call(
        notebookMetadata,
        RESEARCH_METADATA_NAMESPACE
      ) &&
      metadata.dataSources.length === 0 &&
      metadata.cleanRun === undefined
    ) {
      return;
    }
    const metadataChanged = this.options.session.updateMetadata(
      RESEARCH_METADATA_NAMESPACE,
      encodeResearchMetadata(metadata)
    );
    const projectionChanged = this.updateDataSourcesProjection(metadata);
    if (metadataChanged || projectionChanged) {
      await this.options.session.save();
      this.assertLive();
    }
  }

  private updateDataSourcesProjection(
    metadata: ResearchMetadataV1
  ): boolean {
    if (metadata.dataSources.length === 0) {
      return false;
    }
    const source = renderDataSourcesMarkdown(metadata.dataSources);
    const existing = this.options.session.cells.find(
      (cell) =>
        cell.type === "markdown" &&
        isDataSourcesProjectionMetadata(cell.metadata)
    );
    if (existing !== undefined) {
      return this.options.session.setSource(existing.id, source);
    }
    this.options.session.add("markdown", {
      source,
      metadata: {
        [RESEARCH_METADATA_NAMESPACE]: {
          version: DATA_SOURCES_CELL_VERSION,
          role: DATA_SOURCES_CELL_ROLE
        }
      }
    });
    return true;
  }

  private async publishSummary(
    metadata: ResearchMetadataV1
  ): Promise<void> {
    const freshness = await assessResearchFreshness(
      metadata,
      this.options.session.cells,
      this.options.provenance
    );
    this.assertLive();
    let environmentChanged = false;
    if (metadata.cleanRun !== undefined) {
      try {
        const environment = await this.options.environments.inspect(
          this.options.path
        );
        environmentChanged =
          !environment.ready ||
          environment.lockHash !==
            metadata.cleanRun.hashes.environment;
      } catch {
        environmentChanged = true;
      }
      this.assertLive();
    }
    const staleReasons = [
      ...freshness.reasons.map(humanStaleReason),
      ...(environmentChanged ? ["environment changed"] : [])
    ];
    const clean =
      metadata.cleanRun !== undefined &&
      freshness.status === "clean" &&
      !environmentChanged;
    this.publish({
      status:
        metadata.cleanRun === undefined
          ? "none"
          : clean
            ? "clean"
            : "stale",
      label:
        clean
          ? `Reproducible clean run - ${String(metadata.dataSources.length)} sources`
          : metadata.cleanRun === undefined
            ? `${String(metadata.dataSources.length)} sources - no fresh run`
            : `Stale - ${staleReasons.join(", ")}`,
      dataSources: metadata.dataSources.map((source) => source.path)
    });
  }

  private publish(summary: NotebookResearchSummary): void {
    this.summaryValue = summary;
    for (const listener of this.listeners) {
      listener(summary);
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      this.assertLive();
      return operation();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private queueBackground(
    operation: () => Promise<void>,
    message: string
  ): void {
    void this.enqueue(operation).catch((error: unknown) => {
      if (!this.disposed) {
        this.options.onError(message, error);
      }
    });
  }

  private readonly onSessionEvent = (
    event: NotebookSessionEvent
  ): void => {
    if (event.type === "document") {
      this.queueBackground(
        () => this.refresh(false),
        "Notebook reproducibility state could not be updated."
      );
    }
  };

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("NotebookResearchCoordinator is disposed.");
    }
  }
}

export interface NotebookResearchLease {
  readonly coordinator: NotebookResearchCoordinator;
  release(): void;
}

export interface NotebookResearchRegistryOptions {
  readonly provenance: ResearchProvenancePorts;
  readonly environments: NotebookResearchEnvironmentPort;
  readonly onError: (message: string, error: unknown) => void;
}

interface NotebookResearchRegistryEntry {
  readonly coordinator: NotebookResearchCoordinator;
  references: number;
}

/**
 * Ref-counts the coordinator by the canonical NotebookSession object already
 * owned by NotebookSessionRegistry.
 */
export class NotebookResearchRegistry {
  private readonly entries =
    new Map<NotebookResearchSessionPort, NotebookResearchRegistryEntry>();
  private disposed = false;

  constructor(private readonly options: NotebookResearchRegistryOptions) {}

  acquire(session: NotebookResearchSessionPort): NotebookResearchLease {
    this.assertLive();
    let entry = this.entries.get(session);
    if (entry === undefined) {
      entry = {
        coordinator: new NotebookResearchCoordinator({
          path: session.path,
          session,
          provenance: this.options.provenance,
          environments: this.options.environments,
          onError: this.options.onError
        }),
        references: 0
      };
      this.entries.set(session, entry);
    }
    entry.references += 1;
    let released = false;
    return {
      coordinator: entry.coordinator,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        entry.references -= 1;
        if (
          entry.references === 0 &&
          this.entries.get(session) === entry
        ) {
          this.entries.delete(session);
          entry.coordinator.dispose();
        }
      }
    };
  }

  notifyDataSourceChanged(filePath: string): void {
    for (const entry of this.entries.values()) {
      entry.coordinator.notifyDataSourceChanged(filePath);
    }
  }

  notifyEnvironmentChanged(): void {
    for (const entry of this.entries.values()) {
      entry.coordinator.notifyEnvironmentChanged();
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const entry of this.entries.values()) {
      entry.coordinator.dispose();
    }
    this.entries.clear();
  }

  private assertLive(): void {
    if (this.disposed) {
      throw new Error("NotebookResearchRegistry is disposed.");
    }
  }
}

function renderDataSourcesMarkdown(
  dataSources: readonly ResearchDataSource[]
): string {
  const rows = [...dataSources]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map(
      (source) =>
        `| ${escapeMarkdownTable(source.path)} | ${source.kind.toUpperCase()} | ${String(source.bytes)} | \`${source.sha256}\` |`
    );
  return [
    "## Research data sources",
    "",
    "This snapshot is maintained by Canvas Drawing from vault-local files.",
    "",
    "| Path | Type | Bytes | SHA-256 |",
    "| --- | --- | ---: | --- |",
    ...rows
  ].join("\n");
}

function isDataSourcesProjectionMetadata(
  metadata: Readonly<Record<string, unknown>>
): boolean {
  const value = metadata[RESEARCH_METADATA_NAMESPACE];
  return (
    isRecord(value) &&
    value.version === DATA_SOURCES_CELL_VERSION &&
    value.role === DATA_SOURCES_CELL_ROLE
  );
}

function sameDataSources(
  left: readonly ResearchDataSource[],
  right: readonly ResearchDataSource[]
): boolean {
  return (
    left.length === right.length &&
    left.every((source, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        source.path === candidate.path &&
        source.kind === candidate.kind &&
        source.bytes === candidate.bytes &&
        source.sha256 === candidate.sha256
      );
    })
  );
}

function cloneDataSources(
  sources: readonly ResearchDataSource[]
): readonly ResearchDataSource[] {
  return sources.map((source) => ({ ...source }));
}

function escapeMarkdownTable(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|");
}

function humanStaleReason(reason: string): string {
  return reason === "code_cells_changed"
    ? "notebook changed"
    : reason === "data_sources_changed"
      ? "data changed"
      : "fresh run required";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}
