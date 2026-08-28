export interface ProductionProofApplyRequest {
  readonly file: string;
  readonly baseRevision: string;
  readonly transactionId: string;
  readonly operations: readonly Readonly<Record<string, unknown>>[];
}

export function createProductionProofApplyRequest(options: {
  readonly file: string;
  readonly baseRevision: string;
  readonly presentDrawingIds: readonly string[];
  readonly presentNativeNodeIds: readonly string[];
  readonly presentNativeEdges: readonly Readonly<
    Record<string, unknown>
  >[];
  readonly runId: string;
}): ProductionProofApplyRequest;

export function assertLiveVaultIdentity(options: {
  readonly expectedVaultRoot: string;
  readonly expectedVaultName: string;
  readonly identity: unknown;
}): Promise<{
  readonly name: string;
  readonly basePath: string;
}>;

export function verifyInstalledBuild(options: {
  readonly vaultRoot: string;
  readonly releaseReceiptPath: string;
}): Promise<{
  readonly receipt: string;
  readonly archive: string;
  readonly archiveSha256: string;
  readonly version: string;
  readonly installedDirectory: string;
  readonly files: Readonly<Record<string, string>>;
}>;

export function runProductionProof(
  arguments_?: readonly string[]
): Promise<Readonly<Record<string, unknown>>>;
