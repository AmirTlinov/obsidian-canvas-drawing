import type { PartialJSONObject } from "@lumino/coreutils";

export const RESEARCH_METADATA_NAMESPACE = "canvas_drawing";
const RESEARCH_METADATA_VERSION = 1 as const;

export type ResearchDataSourceKind = "csv" | "xlsx" | "json";

export interface ResearchDataSource {
  readonly path: string;
  readonly kind: ResearchDataSourceKind;
  readonly bytes: number;
  readonly sha256: string;
}

interface ResearchContentHashes {
  readonly cells: string;
  readonly dataSources: string;
}

interface ResearchCleanRunHashes extends ResearchContentHashes {
  readonly environment: string;
}

interface ResearchCleanRunReceipt {
  readonly kernelId: string;
  readonly executedCellIds: readonly string[];
  readonly completedAt: string;
  readonly hashes: ResearchCleanRunHashes;
}

export interface ResearchCleanRunInput {
  readonly kernelId: string;
  readonly environmentHash: string;
  readonly executedCellIds: readonly string[];
}

export interface ResearchMetadataV1 {
  readonly version: typeof RESEARCH_METADATA_VERSION;
  readonly dataSources: readonly ResearchDataSource[];
  readonly cleanRun?: ResearchCleanRunReceipt;
}

export interface ResearchCell {
  readonly id: string;
  readonly type: string;
  readonly source: string;
}

export interface ResearchProvenancePorts {
  readonly readBytes: (
    path: string
  ) => Uint8Array | Promise<Uint8Array>;
  readonly sha256: (
    bytes: Uint8Array
  ) => string | Promise<string>;
  readonly now: () => Date;
}

export type ResearchStaleReason =
  | "no_clean_run"
  | "code_cells_changed"
  | "data_sources_changed";

export interface ResearchFreshness {
  readonly status: "clean" | "stale";
  readonly reasons: readonly ResearchStaleReason[];
  readonly currentHashes: ResearchContentHashes;
}

/**
 * Decode the owned namespace without interpreting or rewriting other notebook
 * metadata. A missing namespace is an empty v1 record; a present invalid one
 * is rejected rather than silently repaired.
 */
export function decodeNotebookResearchMetadata(
  notebookMetadata: unknown
): ResearchMetadataV1 {
  if (!isRecord(notebookMetadata)) {
    invalid("Notebook metadata must be an object.");
  }
  return decodeResearchMetadata(
    notebookMetadata[RESEARCH_METADATA_NAMESPACE]
  );
}

/** A detached value accepted directly by NotebookSession.updateMetadata. */
export function encodeResearchMetadata(
  metadata: ResearchMetadataV1
): PartialJSONObject {
  const decoded = decodeResearchMetadata(metadata);
  const dataSources = decoded.dataSources.map((source) => ({
    path: source.path,
    kind: source.kind,
    bytes: source.bytes,
    sha256: source.sha256
  }));
  if (decoded.cleanRun === undefined) {
    return {
      version: RESEARCH_METADATA_VERSION,
      dataSources
    };
  }
  return {
    version: RESEARCH_METADATA_VERSION,
    dataSources,
    cleanRun: {
      kernelId: decoded.cleanRun.kernelId,
      executedCellIds: [...decoded.cleanRun.executedCellIds],
      completedAt: decoded.cleanRun.completedAt,
      hashes: {
        cells: decoded.cleanRun.hashes.cells,
        dataSources: decoded.cleanRun.hashes.dataSources,
        environment: decoded.cleanRun.hashes.environment
      }
    }
  };
}

/** The single supported-file predicate for drop handling and Vault events. */
export function isResearchDataSourcePath(path: string): boolean {
  try {
    canonicalDataSourcePath(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A rename can invalidate the old tracked path and introduce bytes at the new
 * tracked path. Return both observable sides, without duplicate refreshes.
 */
export function researchDataSourceRenamePaths(
  oldPath: string,
  newPath: string
): readonly string[] {
  return [...new Set([oldPath, newPath])].filter(
    isResearchDataSourcePath
  );
}

/**
 * Add or refresh one vault-local source. The previous receipt remains in place
 * so the new source descriptor makes that run observably stale.
 */
export async function trackResearchDataSource(
  metadata: ResearchMetadataV1,
  path: string,
  ports: ResearchProvenancePorts
): Promise<ResearchMetadataV1> {
  const current = decodeResearchMetadata(metadata);
  const source = await inspectDataSource(path, ports);
  return withDataSources(
    current,
    current.dataSources
      .filter((candidate) => candidate.path !== source.path)
      .concat(source)
  );
}

/** Re-read every tracked source while retaining the previous run receipt. */
export async function refreshResearchDataSources(
  metadata: ResearchMetadataV1,
  ports: ResearchProvenancePorts
): Promise<ResearchMetadataV1> {
  const current = decodeResearchMetadata(metadata);
  const dataSources = await Promise.all(
    current.dataSources.map((source) =>
      inspectDataSource(source.path, ports)
    )
  );
  return withDataSources(current, dataSources);
}

/**
 * Persist a receipt only for a successful ordered execution of every current
 * code cell. The runtime remains the owner of execution success and calls this
 * after its clean run completes.
 */
export async function recordSuccessfulCleanRun(
  metadata: ResearchMetadataV1,
  cells: readonly ResearchCell[],
  run: ResearchCleanRunInput,
  ports: ResearchProvenancePorts
): Promise<ResearchMetadataV1> {
  const current = decodeResearchMetadata(metadata);
  const codeCells = orderedCodeCells(cells);
  const expectedIds = codeCells.map((cell) => cell.id);
  assertNonEmpty(run.kernelId, "cleanRun.kernelId");
  assertSha256(run.environmentHash, "cleanRun environment hash");
  assertExecutedCellIds(run.executedCellIds);
  if (!sameStrings(run.executedCellIds, expectedIds)) {
    throw new Error(
      "A clean run must execute every current code cell exactly once and in notebook order."
    );
  }
  const completedAt = ports.now();
  if (
    !(completedAt instanceof Date) ||
    !Number.isFinite(completedAt.getTime())
  ) {
    throw new TypeError("The provenance clock must return a valid Date.");
  }
  const hashes = await computeContentHashes(
    codeCells,
    current.dataSources,
    ports
  );
  return {
    version: RESEARCH_METADATA_VERSION,
    dataSources: current.dataSources,
    cleanRun: {
      kernelId: run.kernelId,
      executedCellIds: [...run.executedCellIds],
      completedAt: completedAt.toISOString(),
      hashes: {
        ...hashes,
        environment: run.environmentHash
      }
    }
  };
}

export async function assessResearchFreshness(
  metadata: ResearchMetadataV1,
  cells: readonly ResearchCell[],
  ports: ResearchProvenancePorts
): Promise<ResearchFreshness> {
  const current = decodeResearchMetadata(metadata);
  const codeCells = orderedCodeCells(cells);
  const currentHashes = await computeContentHashes(
    codeCells,
    current.dataSources,
    ports
  );
  const receipt = current.cleanRun;
  if (receipt === undefined) {
    return {
      status: "stale",
      reasons: ["no_clean_run"],
      currentHashes
    };
  }

  const reasons: ResearchStaleReason[] = [];
  if (
    receipt.hashes.cells !== currentHashes.cells ||
    !sameStrings(
      receipt.executedCellIds,
      codeCells.map((cell) => cell.id)
    )
  ) {
    reasons.push("code_cells_changed");
  }
  if (receipt.hashes.dataSources !== currentHashes.dataSources) {
    reasons.push("data_sources_changed");
  }
  return {
    status: reasons.length === 0 ? "clean" : "stale",
    reasons,
    currentHashes
  };
}

function decodeResearchMetadata(value: unknown): ResearchMetadataV1 {
  if (value === undefined) {
    return {
      version: RESEARCH_METADATA_VERSION,
      dataSources: []
    };
  }
  if (!isRecord(value)) {
    invalid("canvas_drawing metadata must be an object.");
  }
  assertExactKeys(
    value,
    ["version", "dataSources", "cleanRun"],
    "canvas_drawing metadata"
  );
  if (value.version !== RESEARCH_METADATA_VERSION) {
    invalid(
      `Only canvas_drawing metadata version ${String(RESEARCH_METADATA_VERSION)} is supported.`
    );
  }
  if (!isUnknownArray(value.dataSources)) {
    invalid("canvas_drawing.dataSources must be an array.");
  }
  const dataSources = value.dataSources
    .map((source, index) => decodeDataSource(source, index))
    .sort(compareDataSources);
  assertUniquePaths(dataSources);
  const cleanRun =
    value.cleanRun === undefined
      ? undefined
      : decodeCleanRun(value.cleanRun);
  return cleanRun === undefined
    ? {
        version: RESEARCH_METADATA_VERSION,
        dataSources
      }
    : {
        version: RESEARCH_METADATA_VERSION,
        dataSources,
        cleanRun
      };
}

function decodeDataSource(
  value: unknown,
  index: number
): ResearchDataSource {
  const label = `canvas_drawing.dataSources[${String(index)}]`;
  if (!isRecord(value)) {
    invalid(`${label} must be an object.`);
  }
  assertExactKeys(
    value,
    ["path", "kind", "bytes", "sha256"],
    label
  );
  if (typeof value.path !== "string") {
    invalid(`${label}.path must be a string.`);
  }
  const path = canonicalDataSourcePath(value.path);
  const kind = dataSourceKind(path);
  if (value.kind !== kind) {
    invalid(`${label}.kind must match its file extension.`);
  }
  if (!isNonNegativeSafeInteger(value.bytes)) {
    invalid(`${label}.bytes must be a non-negative safe integer.`);
  }
  assertSha256(value.sha256, `${label}.sha256`);
  return {
    path,
    kind,
    bytes: value.bytes,
    sha256: value.sha256
  };
}

function decodeCleanRun(value: unknown): ResearchCleanRunReceipt {
  if (!isRecord(value)) {
    invalid("canvas_drawing.cleanRun must be an object.");
  }
  assertExactKeys(
    value,
    ["kernelId", "executedCellIds", "completedAt", "hashes"],
    "canvas_drawing.cleanRun"
  );
  assertNonEmpty(value.kernelId, "canvas_drawing.cleanRun.kernelId");
  if (!isUnknownArray(value.executedCellIds)) {
    invalid("canvas_drawing.cleanRun.executedCellIds must be an array.");
  }
  assertExecutedCellIds(value.executedCellIds);
  if (
    typeof value.completedAt !== "string" ||
    !isCanonicalIsoDate(value.completedAt)
  ) {
    invalid(
      "canvas_drawing.cleanRun.completedAt must be a canonical ISO timestamp."
    );
  }
  if (!isRecord(value.hashes)) {
    invalid("canvas_drawing.cleanRun.hashes must be an object.");
  }
  assertExactKeys(
    value.hashes,
    ["cells", "dataSources", "environment"],
    "canvas_drawing.cleanRun.hashes"
  );
  assertSha256(
    value.hashes.cells,
    "canvas_drawing.cleanRun.hashes.cells"
  );
  assertSha256(
    value.hashes.dataSources,
    "canvas_drawing.cleanRun.hashes.dataSources"
  );
  assertSha256(
    value.hashes.environment,
    "canvas_drawing.cleanRun.hashes.environment"
  );
  return {
    kernelId: value.kernelId,
    executedCellIds: [...value.executedCellIds],
    completedAt: value.completedAt,
    hashes: {
      cells: value.hashes.cells,
      dataSources: value.hashes.dataSources,
      environment: value.hashes.environment
    }
  };
}

async function inspectDataSource(
  path: string,
  ports: ResearchProvenancePorts
): Promise<ResearchDataSource> {
  const canonicalPath = canonicalDataSourcePath(path);
  let bytes: Uint8Array;
  try {
    bytes = await ports.readBytes(canonicalPath);
  } catch (error) {
    throw new Error(`Unable to read data source: ${canonicalPath}`, {
      cause: error
    });
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("readBytes must return a Uint8Array.");
  }
  return {
    path: canonicalPath,
    kind: dataSourceKind(canonicalPath),
    bytes: bytes.byteLength,
    sha256: await hashBytes(bytes, ports)
  };
}

function withDataSources(
  metadata: ResearchMetadataV1,
  sources: readonly ResearchDataSource[]
): ResearchMetadataV1 {
  const dataSources = [...sources].sort(compareDataSources);
  return metadata.cleanRun === undefined
    ? {
        version: RESEARCH_METADATA_VERSION,
        dataSources
      }
    : {
        version: RESEARCH_METADATA_VERSION,
        dataSources,
        cleanRun: metadata.cleanRun
      };
}

async function computeContentHashes(
  codeCells: readonly ResearchCell[],
  dataSources: readonly ResearchDataSource[],
  ports: ResearchProvenancePorts
): Promise<ResearchContentHashes> {
  const sources = [...dataSources].sort(compareDataSources);
  const [cellsHash, sourcesHash] = await Promise.all([
    hashCanonical(
      {
        version: RESEARCH_METADATA_VERSION,
        cells: codeCells.map((cell) => ({
          id: cell.id,
          source: cell.source
        }))
      },
      ports
    ),
    hashCanonical(
      {
        version: RESEARCH_METADATA_VERSION,
        dataSources: sources.map((source) => ({
          path: source.path,
          kind: source.kind,
          bytes: source.bytes,
          sha256: source.sha256
        }))
      },
      ports
    )
  ]);
  return {
    cells: cellsHash,
    dataSources: sourcesHash
  };
}

function orderedCodeCells(
  cells: readonly ResearchCell[]
): readonly ResearchCell[] {
  if (!Array.isArray(cells)) {
    invalid("Notebook cells must be an array.");
  }
  const ids = new Set<string>();
  const codeCells: ResearchCell[] = [];
  cells.forEach((cell, index) => {
    if (
      !isRecord(cell) ||
      typeof cell.id !== "string" ||
      cell.id.length === 0 ||
      typeof cell.type !== "string" ||
      typeof cell.source !== "string"
    ) {
      invalid(`Notebook cell ${String(index)} is invalid.`);
    }
    if (ids.has(cell.id)) {
      invalid(`Duplicate notebook cell id: ${cell.id}`);
    }
    ids.add(cell.id);
    if (cell.type === "code") {
      codeCells.push({
        id: cell.id,
        type: cell.type,
        source: cell.source
      });
    }
  });
  return codeCells;
}

function canonicalDataSourcePath(path: string): string {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    /^[A-Za-z]:\//u.test(path)
  ) {
    invalid(`Data source must be a vault-relative path: ${path}`);
  }
  if (
    path
      .split("/")
      .some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === ".."
      )
  ) {
    invalid(
      `Data source must be a canonical vault-relative path: ${path}`
    );
  }
  dataSourceKind(path);
  return path;
}

function dataSourceKind(path: string): ResearchDataSourceKind {
  const extension = path
    .slice(path.lastIndexOf(".") + 1)
    .toLowerCase();
  if (
    extension === "csv" ||
    extension === "xlsx" ||
    extension === "json"
  ) {
    return extension;
  }
  invalid("Research data sources must be CSV, XLSX, or JSON files.");
}

async function hashCanonical(
  value: unknown,
  ports: ResearchProvenancePorts
): Promise<string> {
  return hashBytes(
    new TextEncoder().encode(JSON.stringify(value)),
    ports
  );
}

async function hashBytes(
  bytes: Uint8Array,
  ports: ResearchProvenancePorts
): Promise<string> {
  const hash = await ports.sha256(bytes);
  assertSha256(hash, "sha256 result");
  return hash;
}

function assertUniquePaths(
  dataSources: readonly ResearchDataSource[]
): void {
  for (let index = 1; index < dataSources.length; index += 1) {
    if (dataSources[index - 1]?.path === dataSources[index]?.path) {
      invalid(`Duplicate data source path: ${String(dataSources[index]?.path)}`);
    }
  }
}

function compareDataSources(
  left: ResearchDataSource,
  right: ResearchDataSource
): number {
  return left.path < right.path
    ? -1
    : left.path > right.path
      ? 1
      : 0;
}

function assertExecutedCellIds(
  value: readonly unknown[]
): asserts value is readonly string[] {
  const ids = new Set<string>();
  for (const id of value) {
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      ids.has(id)
    ) {
      invalid(
        "cleanRun.executedCellIds must contain unique, non-empty strings."
      );
    }
    ids.add(id);
  }
}

function assertNonEmpty(
  value: unknown,
  label: string
): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    invalid(`${label} must be a non-empty string.`);
  }
}

function assertSha256(
  value: unknown,
  label: string
): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value)
  ) {
    invalid(`${label} must be a lowercase SHA-256 digest.`);
  }
}

function isCanonicalIsoDate(value: string): boolean {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function sameStrings(
  left: readonly string[],
  right: readonly string[]
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function assertExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string
): void {
  const allowedKeys = new Set(allowed);
  const unknown = Object.keys(value).find(
    (key) => !allowedKeys.has(key)
  );
  if (unknown !== undefined) {
    invalid(`${label} has an unknown field: ${unknown}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function invalid(message: string): never {
  throw new TypeError(message);
}
