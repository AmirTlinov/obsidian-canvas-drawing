export const RELEASE_FILES: readonly [
  "main.js",
  "manifest.json",
  "styles.css"
];

export interface ReleaseReceipt {
  readonly format: 1;
  readonly plugin: string;
  readonly version: string;
  readonly archive: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly files: readonly string[];
  readonly fileSha256: Readonly<Record<string, string>>;
}

export function packageRelease(options?: {
  readonly root?: string;
}): Promise<ReleaseReceipt>;

export function listArchiveEntries(archive: string): string[];

export function assertExactEntries(
  actual: readonly string[],
  expected: readonly string[]
): void;

export function sha256(bytes: ArrayBufferView | string): string;
