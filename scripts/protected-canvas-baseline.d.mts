export const PROTECTED_CANVAS_BASELINE_FORMAT:
  "canvas-drawing-protected-baseline/v2";

export interface ProtectedCanvasSnapshot {
  readonly sha256: string;
  readonly bytes: number;
  readonly contentsBase64: string;
}

export interface ProtectedCanvasBaseline {
  readonly format: typeof PROTECTED_CANVAS_BASELINE_FORMAT;
  readonly vaultRoot: string;
  readonly excluded: readonly string[];
  readonly capturedAt: string;
  readonly canvases: Readonly<Record<string, ProtectedCanvasSnapshot>>;
}

export function captureProtectedCanvasBaseline(options: {
  readonly vaultRoot: string;
  readonly excluded?: readonly string[];
}): Promise<ProtectedCanvasBaseline>;

export function readProtectedCanvasBaseline(
  target: string
): Promise<ProtectedCanvasBaseline>;

export function assertProtectedCanvasBaseline(
  baseline: ProtectedCanvasBaseline,
  options: {
    readonly vaultRoot: string;
    readonly excluded?: readonly string[];
  }
): Promise<Readonly<Record<string, string>>>;

/** Byte-for-byte assertion intended for the separate post-quit recovery gate. */
export function assertProtectedCanvasExactBytes(
  baseline: ProtectedCanvasBaseline,
  options: {
    readonly vaultRoot: string;
    readonly excluded?: readonly string[];
  }
): Promise<Readonly<Record<string, string>>>;

export function assertProtectedCanvasExactBytesFromFile(options: {
  readonly baselinePath: string;
  readonly vaultRoot: string;
  readonly excluded?: readonly string[];
}): Promise<Readonly<Record<string, string>>>;

export function hashProtectedCanvases(
  vaultRoot: string,
  excluded?: readonly string[]
): Promise<Readonly<Record<string, string>>>;

export interface ProtectedCanvasQuietWindow {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly canvases: Readonly<Record<string, string>>;
  readonly unchanged: boolean;
}

export function assertProtectedCanvasQuietWindow(
  baseline: ProtectedCanvasBaseline,
  options: {
    readonly vaultRoot: string;
    readonly excluded?: readonly string[];
    readonly quietMs?: number;
  }
): Promise<ProtectedCanvasQuietWindow>;

export function resolveProtectedCanvasBaselineOutput(options: {
  readonly vaultRoot: string;
  readonly output: string;
}): Promise<{
  readonly vaultRoot: string;
  readonly output: string;
}>;
