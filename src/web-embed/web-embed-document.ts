import type { JsonValue } from "../core/drawing-element";
import type { NativeCanvasContentNode } from "../host/index";

export const CANVAS_WEB_NODE_KEY = "canvas-web" as const;
export const CURRENT_CANVAS_WEB_SCHEMA = 1 as const;

export type CanvasWebScriptLanguage = "javascript" | "typescript";
export type CanvasWebPresentation = "card" | "widget";

interface InlineCanvasWebSourceBase {
  readonly kind: "inline";
  readonly html: string;
  readonly css?: string;
}

export type InlineCanvasWebSource = InlineCanvasWebSourceBase &
  (
    | {
        readonly script?: undefined;
        readonly language?: undefined;
      }
    | {
        readonly script: string;
        readonly language?: CanvasWebScriptLanguage;
      }
  );

export interface FileCanvasWebScript {
  readonly file: string;
  readonly language: CanvasWebScriptLanguage;
}

export interface FileCanvasWebSource {
  readonly kind: "files";
  /** Defaults to the native file card's own .html/.htm file. */
  readonly html?: string;
  readonly css?: readonly string[];
  readonly script?: FileCanvasWebScript;
}

export type CanvasWebSource =
  | InlineCanvasWebSource
  | FileCanvasWebSource;

export interface CanvasWebDocument {
  readonly schema: typeof CURRENT_CANVAS_WEB_SCHEMA;
  readonly presentation: CanvasWebPresentation;
  readonly source: CanvasWebSource;
}

class CanvasWebDocumentError extends Error {
  constructor(
    readonly code:
      | "invalid_canvas_web"
      | "unsupported_canvas_web"
      | "missing_html_source",
    message: string
  ) {
    super(message);
    this.name = "CanvasWebDocumentError";
  }
}

export function decodeCanvasWebDocument(value: JsonValue): CanvasWebDocument {
  const root = expectRecord(value, CANVAS_WEB_NODE_KEY);
  if (root.schema !== CURRENT_CANVAS_WEB_SCHEMA) {
    throw new CanvasWebDocumentError(
      "unsupported_canvas_web",
      `${CANVAS_WEB_NODE_KEY}.schema must be ${String(
        CURRENT_CANVAS_WEB_SCHEMA
      )}.`
    );
  }
  const source = expectRecord(
    root.source,
    `${CANVAS_WEB_NODE_KEY}.source`
  );
  const presentation = expectPresentation(
    root.presentation,
    `${CANVAS_WEB_NODE_KEY}.presentation`
  );
  if (source.kind === "inline") {
    const script = optionalString(
      source.script,
      `${CANVAS_WEB_NODE_KEY}.source.script`
    );
    const language = optionalLanguage(
      source.language,
      `${CANVAS_WEB_NODE_KEY}.source.language`
    );
    if (script === undefined && language !== undefined) {
      throw invalid(
        `${CANVAS_WEB_NODE_KEY}.source.language requires source.script.`
      );
    }
    const inline = {
      kind: "inline" as const,
      html: expectString(
        source.html,
        `${CANVAS_WEB_NODE_KEY}.source.html`
      ),
      ...(source.css === undefined
        ? {}
        : {
            css: expectString(
              source.css,
              `${CANVAS_WEB_NODE_KEY}.source.css`
            )
          })
    };
    return {
      schema: CURRENT_CANVAS_WEB_SCHEMA,
      presentation,
      source:
        script === undefined
          ? inline
          : {
              ...inline,
              script,
              ...(language === undefined ? {} : { language })
            }
    };
  }
  if (source.kind === "files") {
    return {
      schema: CURRENT_CANVAS_WEB_SCHEMA,
      presentation,
      source: {
        kind: "files",
        ...(source.html === undefined
          ? {}
          : {
              html: expectPath(
                source.html,
                `${CANVAS_WEB_NODE_KEY}.source.html`
              )
            }),
        ...(source.css === undefined
          ? {}
          : {
              css: expectPathArray(
                source.css,
                `${CANVAS_WEB_NODE_KEY}.source.css`
              )
            }),
        ...(source.script === undefined
          ? {}
          : {
              script: decodeFileScript(
                source.script,
                `${CANVAS_WEB_NODE_KEY}.source.script`
              )
            })
      }
    };
  }
  throw invalid(
    `${CANVAS_WEB_NODE_KEY}.source.kind must be "inline" or "files".`
  );
}

function expectPresentation(
  value: unknown,
  path: string
): CanvasWebPresentation {
  if (value === undefined || value === "card") {
    return "card";
  }
  if (value === "widget") {
    return value;
  }
  throw invalid(`${path} must be "card" or "widget".`);
}

export function canvasWebSourcePaths(
  document: CanvasWebDocument,
  node: NativeCanvasContentNode
): readonly string[] {
  if (document.source.kind === "inline") {
    return [];
  }
  const html = resolveCanvasWebHtmlPath(document.source, node);
  return Object.freeze([
    html,
    ...(document.source.css ?? []),
    ...(document.source.script === undefined
      ? []
      : [document.source.script.file])
  ]);
}

export function resolveCanvasWebHtmlPath(
  source: FileCanvasWebSource,
  node: NativeCanvasContentNode
): string {
  if (source.html !== undefined) {
    return source.html;
  }
  if (
    node.type === "file" &&
    /\.html?$/iu.test(node.file)
  ) {
    return node.file;
  }
  throw new CanvasWebDocumentError(
    "missing_html_source",
    `${CANVAS_WEB_NODE_KEY}.source.html is required unless the native card itself references an .html or .htm file.`
  );
}

function decodeFileScript(value: unknown, path: string): FileCanvasWebScript {
  const script = expectRecord(value, path);
  return {
    file: expectPath(script.file, `${path}.file`),
    language: expectLanguage(script.language, `${path}.language`)
  };
}

function expectPathArray(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw invalid(`${path} must be an array of vault-relative paths.`);
  }
  return Object.freeze(
    value.map((entry, index) => expectPath(entry, `${path}[${String(index)}]`))
  );
}

function expectPath(value: unknown, path: string): string {
  const result = expectString(value, path);
  if (result.length === 0) {
    throw invalid(`${path} must not be empty.`);
  }
  if (
    result.startsWith("/") ||
    /^[a-z]:\//iu.test(result) ||
    result.includes("\\") ||
    result.split("/").some((part) => part === "." || part === "..")
  ) {
    throw invalid(`${path} must be a normalized vault-relative path.`);
  }
  return result;
}

function expectLanguage(
  value: unknown,
  path: string
): CanvasWebScriptLanguage {
  if (value !== "javascript" && value !== "typescript") {
    throw invalid(`${path} must be "javascript" or "typescript".`);
  }
  return value;
}

function optionalLanguage(
  value: unknown,
  path: string
): CanvasWebScriptLanguage | undefined {
  return value === undefined ? undefined : expectLanguage(value, path);
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : expectString(value, path);
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw invalid(`${path} must be a string.`);
  }
  return value;
}

function expectRecord(
  value: unknown,
  path: string
): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    throw invalid(`${path} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function invalid(message: string): CanvasWebDocumentError {
  return new CanvasWebDocumentError("invalid_canvas_web", message);
}
