import { TFile, type App } from "obsidian";
import postcss from "postcss";
import valueParser from "postcss-value-parser";
import { transform } from "sucrase";

import type { NativeCanvasContentNode } from "../host/index";
import {
  canvasWebSourcePaths,
  type CanvasWebDocument,
  type CanvasWebScriptLanguage
} from "./web-embed-document";

export interface LoadedCanvasWebDocument {
  readonly html: string;
  readonly css: string;
  readonly dependencies?: readonly string[];
  readonly script?: string;
  readonly baseUrl?: string;
}

class CanvasWebSourceError extends Error {
  constructor(
    readonly code:
      | "missing_source_file"
      | "source_read_failed"
      | "css_transform_failed"
      | "typescript_transform_failed",
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "CanvasWebSourceError";
  }
}

/** Reads declared vault sources and produces one self-contained iframe input. */
export class CanvasWebSourceLoader {
  constructor(private readonly app: App) {}

  async load(
    document: CanvasWebDocument,
    node: NativeCanvasContentNode
  ): Promise<LoadedCanvasWebDocument> {
    const source = document.source;
    if (source.kind === "inline") {
      return {
        html: source.html,
        css: source.css ?? "",
        ...(source.script === undefined
          ? {}
          : {
              script: transformCanvasWebScript(
                source.script,
                source.language ?? "javascript",
                `${node.id}.canvas-web`
              )
            })
      };
    }

    const paths = canvasWebSourcePaths(document, node);
    const htmlPath = paths[0];
    if (htmlPath === undefined) {
      throw new CanvasWebSourceError(
        "missing_source_file",
        "Canvas web HTML source is missing."
      );
    }
    const htmlFile = this.requireFile(htmlPath);
    const html = await this.read(htmlFile);
    const cssDependencies = new Set<string>();
    const css = await Promise.all(
      (source.css ?? []).map(async (path) => {
        const file = this.requireFile(path);
        return this.rewriteCssUrls(
          await this.read(file),
          file,
          cssDependencies
        );
      })
    );
    let script: string | undefined;
    if (source.script !== undefined) {
      const scriptFile = this.requireFile(source.script.file);
      script = transformCanvasWebScript(
        await this.read(scriptFile),
        source.script.language,
        scriptFile.path
      );
    }
    return {
      html,
      css: css.join("\n"),
      ...(cssDependencies.size === 0
        ? {}
        : { dependencies: [...cssDependencies] }),
      ...(script === undefined ? {} : { script }),
      baseUrl: this.app.vault.getResourcePath(htmlFile)
    };
  }

  private requireFile(path: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      throw new CanvasWebSourceError(
        "missing_source_file",
        `Canvas web source "${path}" does not exist in the vault.`
      );
    }
    return file;
  }

  private async read(file: TFile): Promise<string> {
    try {
      return await this.app.vault.cachedRead(file);
    } catch (error) {
      throw new CanvasWebSourceError(
        "source_read_failed",
        `Canvas web source "${file.path}" could not be read.`,
        { cause: error }
      );
    }
  }

  private rewriteCssUrls(
    source: string,
    stylesheet: TFile,
    dependencies: Set<string>
  ): string {
    let root: postcss.Root;
    try {
      root = postcss.parse(source, { from: stylesheet.path });
    } catch (error) {
      throw new CanvasWebSourceError(
        "css_transform_failed",
        `Canvas web CSS "${stylesheet.path}" could not be parsed.`,
        { cause: error }
      );
    }
    root.walkDecls((declaration) => {
      const parsed = valueParser(declaration.value);
      parsed.walk((node) => {
        if (node.type !== "function" || node.value.toLowerCase() !== "url") {
          return;
        }
        const values = node.nodes.filter(
          (child) => child.type !== "space" && child.type !== "comment"
        );
        const value = values.length === 1 ? values[0] : undefined;
        if (value?.type !== "word" && value?.type !== "string") {
          return false;
        }
        const resolved = this.resolveCssUrl(
          value.value,
          stylesheet,
          dependencies
        );
        if (resolved === value.value) {
          return false;
        }
        value.value =
          value.type === "string" ? resolved : JSON.stringify(resolved);
        return false;
      });
      declaration.value = valueParser.stringify(parsed.nodes);
    });
    return root.toString();
  }

  private resolveCssUrl(
    value: string,
    stylesheet: TFile,
    dependencies: Set<string>
  ): string {
    if (value.length === 0 || value.startsWith("#")) {
      return value;
    }
    const origin = "https://canvas-web.local";
    const basePath = stylesheet.path
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    let resolved: URL;
    try {
      resolved = new URL(value, `${origin}/${basePath}`);
    } catch {
      return value;
    }
    if (resolved.origin !== origin) {
      return value;
    }
    let vaultPath: string;
    try {
      vaultPath = resolved.pathname
        .slice(1)
        .split("/")
        .map((part) => decodeURIComponent(part))
        .join("/");
    } catch (error) {
      throw new CanvasWebSourceError(
        "css_transform_failed",
        `Canvas web CSS URL "${value}" in "${stylesheet.path}" is invalid.`,
        { cause: error }
      );
    }
    const asset = this.requireFile(vaultPath);
    dependencies.add(vaultPath);
    const resource = this.app.vault.getResourcePath(asset);
    const query = resolved.search.slice(1);
    return `${resource}${
      query.length === 0
        ? ""
        : `${resource.includes("?") ? "&" : "?"}${query}`
    }${resolved.hash}`;
  }
}

export function transformCanvasWebScript(
  source: string,
  language: CanvasWebScriptLanguage,
  sourceName: string
): string {
  if (language === "javascript") {
    return withSourceUrl(source, sourceName);
  }
  try {
    return withSourceUrl(
      transform(source, {
        transforms: ["typescript"],
        filePath: sourceName
      }).code,
      sourceName
    );
  } catch (error) {
    throw new CanvasWebSourceError(
      "typescript_transform_failed",
      `Canvas web TypeScript "${sourceName}" could not be transformed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }
}

function withSourceUrl(source: string, sourceName: string): string {
  return `${source}\n//# sourceURL=canvas-web://${encodeURI(sourceName)}`;
}
