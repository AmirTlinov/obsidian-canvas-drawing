import type { App, TFile, WorkspaceLeaf } from "obsidian";
import type { CanvasSession } from "../view/canvas-session";
import {
  buildCanvasAgentTurnContext,
  type CanvasAgentTurnContext,
  type CanvasAgentVisualViewport
} from "./canvas-agent-context";

export const WORKSPACE_AGENT_CONTEXT_VERSION = 1 as const;

const TEXT_CONTENT_LIMIT = 64_000;
const TEXT_EXTENSIONS = new Set([
  "base", "canvas", "c", "cc", "cpp", "css", "csv", "go", "h", "hpp",
  "html", "java", "js", "json", "jsonl", "jsx", "kt", "lua", "md",
  "mjs", "py", "rb", "rs", "sh", "sql", "svg", "toml", "ts", "tsx",
  "txt", "xml", "yaml", "yml"
]);
const IMAGE_EXTENSIONS = new Set([
  "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"
]);

export type WorkspaceAgentContextKind =
  | "canvas"
  | "markdown"
  | "graph"
  | "file"
  | "workspace";

export interface WorkspaceAgentTurnContext {
  readonly kind: WorkspaceAgentContextKind;
  readonly viewType: string;
  readonly contextKey: string;
  readonly contextLabel: string;
  readonly displayName: string;
  readonly filePath: string | null;
  readonly absoluteFilePath: string | null;
  readonly editableFilePath: string | null;
  readonly applicationContext: string;
  readonly canvas: CanvasAgentTurnContext | null;
  readonly sourceImagePath: string | null;
}

export interface WorkspaceAgentContextDescriptor {
  readonly kind: WorkspaceAgentContextKind;
  readonly viewType: string;
  readonly contextKey: string;
  readonly contextLabel: string;
  readonly displayName: string;
  readonly filePath: string | null;
}

export interface WorkspaceAgentContextInput {
  readonly app: App;
  readonly vaultRoot: string;
  readonly resolveFilePath?: (path: string) => string;
  readonly leaf: WorkspaceLeaf | null;
  readonly canvasSession: CanvasSession | null;
  readonly canvasVisualViewport?: CanvasAgentVisualViewport | null;
  readonly workspaceVisual?: {
    readonly pixelWidth: number;
    readonly pixelHeight: number;
  } | null;
  readonly userAttachmentNames?: readonly string[];
}

export interface WorkspaceLeafCapture {
  readonly png: Uint8Array;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

/**
 * Captures the active Obsidian subject at submit time. A Canvas delegates its
 * exact model and settled pixels to CanvasHost; every other view contributes
 * its file/editor state plus the pixels of its own leaf.
 */
export async function buildWorkspaceAgentTurnContext(
  input: WorkspaceAgentContextInput
): Promise<WorkspaceAgentTurnContext> {
  const view = input.leaf?.view ?? null;
  const viewType = view === null ? "workspace" : view.getViewType();
  const file = fileFromView(view);
  const canvas =
    viewType === "canvas" &&
    input.canvasSession !== null &&
    input.canvasSession.filePath === file?.path
      ? buildCanvasAgentTurnContext(
          input.canvasSession,
          input.vaultRoot,
          input.canvasVisualViewport ?? null,
          input.resolveFilePath
        )
      : null;
  if (canvas !== null) {
    const displayName = withoutExtension(canvas.canvasPath);
    const workspacePayload = {
      contractVersion: WORKSPACE_AGENT_CONTEXT_VERSION,
      authority:
        "This is the active Obsidian view at submit time. The nested Canvas context is the exact board state.",
      kind: "canvas",
      viewType,
      displayName,
      filePath: canvas.canvasPath,
      absoluteFilePath: canvas.absoluteCanvasPath,
      referent: canvas.contextLabel,
      userAttachmentNames: input.userAttachmentNames ?? []
    };
    return {
      kind: "canvas",
      viewType,
      contextKey: `canvas:${canvas.canvasPath}`,
      contextLabel: canvas.contextLabel,
      displayName,
      filePath: canvas.canvasPath,
      absoluteFilePath: canvas.absoluteCanvasPath,
      editableFilePath: canvas.readonly ? null : canvas.absoluteCanvasPath,
      applicationContext: [
        workspaceContextMarkup(workspacePayload),
        canvas.applicationContext
      ].join("\n\n"),
      canvas,
      sourceImagePath: null
    };
  }

  const graph = viewType === "graph" || viewType === "localgraph";
  const editor = editorContext(view);
  const kind: WorkspaceAgentContextKind = graph
    ? "graph"
    : file?.extension === "md" || editor !== null
      ? "markdown"
      : file === null
        ? "workspace"
        : "file";
  const content =
    file !== null && TEXT_EXTENSIONS.has(file.extension.toLowerCase())
      ? await readTextContext(input.app, file)
      : null;
  const displayName = graph
    ? viewType === "localgraph" && file !== null
      ? `Граф: ${withoutExtension(file.path)}`
      : "Граф хранилища"
    : file === null
      ? view === null ? "Obsidian" : view.getDisplayText() || "Obsidian"
      : withoutExtension(file.path);
  const contextLabel = editor?.selection.trim()
    ? truncateSingleLine(editor.selection, 90)
    : graph
      ? displayName
      : editor?.line.trim()
        ? truncateSingleLine(editor.line, 90)
        : displayName;
  const absoluteFilePath = file === null
    ? null
    : resolveWorkspaceFile(
        input.vaultRoot,
        file.path,
        input.resolveFilePath
      );
  const payload = {
    contractVersion: WORKSPACE_AGENT_CONTEXT_VERSION,
    authority:
      "This is the active Obsidian view at submit time. Its file, editor selection and visible pixels supersede older thread context.",
    vaultRoot: input.vaultRoot,
    kind,
    viewType,
    displayName,
    filePath: file?.path ?? null,
    absoluteFilePath,
    referent: contextLabel,
    userAttachmentNames: input.userAttachmentNames ?? [],
    viewState: jsonValue(
      input.leaf === null ? null : input.leaf.getViewState().state
    ),
    editor,
    document: content,
    visualViewport: input.workspaceVisual === null || input.workspaceVisual === undefined
      ? {
          attached: false,
          meaning: "The active Obsidian view image was unavailable for this turn."
        }
      : {
          attached: true,
          pixelWidth: input.workspaceVisual.pixelWidth,
          pixelHeight: input.workspaceVisual.pixelHeight,
          meaning:
            "The attached image is the live visible active view. Its pixels are authoritative for layout, clipping, overlap and visual hierarchy."
        }
  };
  return {
    kind,
    viewType,
    contextKey: `${viewType}:${file?.path ?? displayName}`,
    contextLabel,
    displayName,
    filePath: file?.path ?? null,
    absoluteFilePath,
    editableFilePath:
      kind !== "graph" &&
      file !== null &&
      TEXT_EXTENSIONS.has(file.extension.toLowerCase())
        ? absoluteFilePath
        : null,
    applicationContext: workspaceContextMarkup(payload),
    canvas: null,
    sourceImagePath:
      file !== null && IMAGE_EXTENSIONS.has(file.extension.toLowerCase())
        ? absoluteFilePath
        : null
  };
}

/** Cheap synchronous label used by the sidebar while no turn is being sent. */
export function describeWorkspaceAgentContext(input: {
  readonly leaf: WorkspaceLeaf | null;
  readonly canvasSession: CanvasSession | null;
  readonly vaultRoot: string;
  readonly resolveFilePath?: (path: string) => string;
}): WorkspaceAgentContextDescriptor {
  const view = input.leaf?.view ?? null;
  const viewType = view === null ? "workspace" : view.getViewType();
  const file = fileFromView(view);
  if (
    viewType === "canvas" &&
    file !== null &&
    input.canvasSession?.filePath === file.path
  ) {
    try {
      const canvas = buildCanvasAgentTurnContext(
        input.canvasSession,
        input.vaultRoot,
        null,
        input.resolveFilePath
      );
      return {
        kind: "canvas",
        viewType,
        contextKey: `canvas:${file.path}`,
        contextLabel: canvas.contextLabel,
        displayName: withoutExtension(file.path),
        filePath: file.path
      };
    } catch {
      // The view identity remains useful while its host is still opening.
    }
  }
  const graph = viewType === "graph" || viewType === "localgraph";
  const editor = editorContext(view);
  const kind: WorkspaceAgentContextKind = graph
    ? "graph"
    : file?.extension === "md" || editor !== null
      ? "markdown"
      : file === null
        ? "workspace"
        : "file";
  const displayName = graph
    ? viewType === "localgraph" && file !== null
      ? `Граф: ${withoutExtension(file.path)}`
      : "Граф хранилища"
    : file === null
      ? view === null ? "Obsidian" : view.getDisplayText() || "Obsidian"
      : withoutExtension(file.path);
  const contextLabel = editor?.selection.trim()
    ? truncateSingleLine(editor.selection, 90)
    : graph
      ? displayName
      : editor?.line.trim()
        ? truncateSingleLine(editor.line, 90)
        : displayName;
  return {
    kind,
    viewType,
    contextKey: `${viewType}:${file?.path ?? displayName}`,
    contextLabel,
    displayName,
    filePath: file?.path ?? null
  };
}

export async function captureWorkspaceLeaf(
  leaf: WorkspaceLeaf | null
): Promise<WorkspaceLeafCapture | null> {
  const container = leaf?.view.containerEl;
  if (!(container instanceof HTMLElement) || !container.isConnected) {
    return null;
  }
  const target =
    container.querySelector<HTMLElement>(":scope .view-content") ?? container;
  const window = target.ownerDocument.defaultView;
  if (window === null) {
    return null;
  }
  await nextRenderTick(window);
  await waitForFonts(target.ownerDocument);
  await nextRenderTick(window);
  const rect = target.getBoundingClientRect();
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(window.innerWidth, Math.ceil(rect.right));
  const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
  if (right <= left || bottom <= top) {
    return null;
  }
  const webContents = currentElectronWebContents();
  if (webContents === null) {
    return null;
  }
  try {
    const image = await webContents.capturePage({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    });
    const size = image.getSize();
    const png = image.toPNG();
    return size.width > 0 && size.height > 0 && png.byteLength > 0
      ? {
          png: Uint8Array.from(png),
          pixelWidth: size.width,
          pixelHeight: size.height
        }
      : null;
  } catch {
    return null;
  }
}

function fileFromView(view: WorkspaceLeaf["view"] | null): TFile | null {
  const candidate = (view as { readonly file?: unknown } | null)?.file;
  return isTFile(candidate) ? candidate : null;
}

function isTFile(value: unknown): value is TFile {
  return typeof value === "object" &&
    value !== null &&
    typeof (value as { readonly path?: unknown }).path === "string" &&
    typeof (value as { readonly extension?: unknown }).extension === "string";
}

function editorContext(view: WorkspaceLeaf["view"] | null): {
  readonly selection: string;
  readonly cursor: { readonly line: number; readonly ch: number } | null;
  readonly line: string;
} | null {
  const editor = (view as { readonly editor?: unknown } | null)?.editor as {
    getSelection?: () => string;
    getCursor?: () => { readonly line: number; readonly ch: number };
    getLine?: (line: number) => string;
  } | undefined;
  if (editor === undefined || typeof editor.getSelection !== "function") {
    return null;
  }
  const cursor = typeof editor.getCursor === "function"
    ? editor.getCursor()
    : null;
  return {
    selection: editor.getSelection(),
    cursor,
    line:
      cursor !== null && typeof editor.getLine === "function"
        ? editor.getLine(cursor.line)
        : ""
  };
}

async function readTextContext(app: App, file: TFile): Promise<{
  readonly content: string;
  readonly truncated: boolean;
  readonly characters: number;
}> {
  const source = await app.vault.cachedRead(file);
  return {
    content: source.slice(0, TEXT_CONTENT_LIMIT),
    truncated: source.length > TEXT_CONTENT_LIMIT,
    characters: source.length
  };
}

function workspaceContextMarkup(payload: unknown): string {
  return [
    `<obsidian-workspace-context version="${String(WORKSPACE_AGENT_CONTEXT_VERSION)}">`,
    JSON.stringify(payload, null, 2),
    "</obsidian-workspace-context>"
  ].join("\n");
}

function jsonValue(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return null;
  }
}

function withoutExtension(filePath: string): string {
  return filePath
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.replace(/\.[^.]+$/u, "") ?? filePath;
}

function truncateSingleLine(value: string, length: number): string {
  const line = value.replace(/\s+/gu, " ").trim();
  return line.length <= length ? line : `${line.slice(0, length - 1)}…`;
}

interface ElectronNativeImage {
  getSize(): { readonly width: number; readonly height: number };
  toPNG(): Uint8Array;
}

interface ElectronWebContents {
  capturePage(bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): Promise<ElectronNativeImage>;
}

function currentElectronWebContents(): ElectronWebContents | null {
  try {
    const runtimeRequire = (
      globalThis as unknown as {
        readonly require?: (specifier: string) => unknown;
      }
    ).require;
    if (runtimeRequire === undefined) {
      return null;
    }
    const electron = runtimeRequire("electron") as {
      readonly remote?: {
        getCurrentWebContents?: () => ElectronWebContents;
      };
    };
    return electron.remote?.getCurrentWebContents?.() ?? null;
  } catch {
    return null;
  }
}

function resolveWorkspaceFile(
  root: string,
  filePath: string,
  resolveFilePath: ((path: string) => string) | undefined
): string {
  if (resolveFilePath !== undefined) {
    return resolveFilePath(filePath);
  }
  const normalizedRoot = root.replace(/[\\/]+$/u, "");
  const normalizedFile = filePath.replaceAll("\\", "/").replace(/^\/+/, "");
  return `${normalizedRoot}/${normalizedFile}`;
}

function nextRenderTick(window: Window): Promise<void> {
  return new Promise((resolve) => {
    const timeout = window.setTimeout(resolve, 50);
    window.requestAnimationFrame(() => {
      window.clearTimeout(timeout);
      resolve();
    });
  });
}

async function waitForFonts(document: Document): Promise<void> {
  const fonts = (document as unknown as {
    readonly fonts?: FontFaceSet;
  }).fonts;
  if (fonts === undefined) {
    return;
  }
  await Promise.race([
    fonts.ready.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 250))
  ]);
}
