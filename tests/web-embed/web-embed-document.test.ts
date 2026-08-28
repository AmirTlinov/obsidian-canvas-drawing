import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  canvasWebSourcePaths,
  CURRENT_CANVAS_WEB_SCHEMA,
  decodeCanvasWebDocument,
  resolveCanvasWebHtmlPath
} from "../../src/web-embed/web-embed-document";

import type { NativeCanvasContentNode } from "../../src/host/index";

const FILE_NODE: NativeCanvasContentNode = {
  id: "web-file",
  type: "file",
  file: "Demos/period.html",
  bounds: { x: 0, y: 0, width: 640, height: 420 }
};

const TEXT_NODE: NativeCanvasContentNode = {
  id: "web-inline",
  type: "text",
  text: "Interactive period",
  bounds: { x: 0, y: 0, width: 640, height: 420 }
};

describe("canvas-web document", () => {
  it("decodes a compact inline HTML/CSS/TypeScript declaration", () => {
    expect(
      decodeCanvasWebDocument({
        schema: 1,
        presentation: "widget",
        source: {
          kind: "inline",
          html: "<button id=next>Next</button>",
          css: "button { color: tomato; }",
          script: "const next: HTMLButtonElement = document.querySelector('#next')!;",
          language: "typescript",
          futureSourceField: { retained: true }
        },
        futureEnvelopeField: true
      })
    ).toEqual({
      schema: 1,
      presentation: "widget",
      source: {
        kind: "inline",
        html: "<button id=next>Next</button>",
        css: "button { color: tomato; }",
        script: "const next: HTMLButtonElement = document.querySelector('#next')!;",
        language: "typescript"
      }
    });
  });

  it("uses the native HTML file as owner and watches declared CSS and TypeScript", () => {
    const document = decodeCanvasWebDocument({
      schema: 1,
      source: {
        kind: "files",
        css: ["Demos/period.css"],
        script: {
          file: "Demos/period.ts",
          language: "typescript"
        }
      }
    });

    expect(document.presentation).toBe("card");

    expect(canvasWebSourcePaths(document, FILE_NODE)).toEqual([
      "Demos/period.html",
      "Demos/period.css",
      "Demos/period.ts"
    ]);
  });

  it("does not accept a script language without an inline script", () => {
    expect(() =>
      decodeCanvasWebDocument({
        schema: 1,
        source: {
          kind: "inline",
          html: "<p>Static content</p>",
          language: "typescript"
        }
      })
    ).toThrow("language requires source.script");
  });

  it("allows a text card to name an external HTML owner explicitly", () => {
    const document = decodeCanvasWebDocument({
      schema: 1,
      source: {
        kind: "files",
        html: "Demos/period.html"
      }
    });
    if (document.source.kind !== "files") {
      throw new Error("Expected file-backed source.");
    }
    expect(resolveCanvasWebHtmlPath(document.source, TEXT_NODE)).toBe(
      "Demos/period.html"
    );
  });

  it("rejects traversal, unsupported schema and an ownerless files source", () => {
    expect(() =>
      decodeCanvasWebDocument({
        schema: 1,
        source: { kind: "files", html: "../outside.html" }
      })
    ).toThrow("normalized vault-relative path");
    expect(() =>
      decodeCanvasWebDocument({
        schema: 1,
        source: { kind: "files", html: "C:/outside.html" }
      })
    ).toThrow("normalized vault-relative path");
    expect(() =>
      decodeCanvasWebDocument({
        schema: 2,
        source: { kind: "inline", html: "" }
      })
    ).toThrow("schema must be 1");
    expect(() =>
      decodeCanvasWebDocument({
        schema: 1,
        presentation: "panel",
        source: { kind: "inline", html: "" }
      })
    ).toThrow('presentation must be "card" or "widget"');

    const ownerless = decodeCanvasWebDocument({
      schema: 1,
      source: { kind: "files" }
    });
    expect(() => canvasWebSourcePaths(ownerless, TEXT_NODE)).toThrow(
      "source.html is required"
    );
  });

  it("ships a readable JSON Schema for the same node extension", () => {
    const schema = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "schemas/canvas-web.schema.json"),
        "utf8"
      )
    ) as {
      $defs: {
        nodeExtension: { properties: { schema: { const: number } } };
        edgeExtension: unknown;
      } & Record<string, unknown>;
    };
    expect(schema.$defs.nodeExtension.properties.schema.const).toBe(
      CURRENT_CANVAS_WEB_SCHEMA
    );
    expect(schema.$defs.nodeExtension).toHaveProperty(
      "properties.presentation.enum",
      ["card", "widget"]
    );
    expect(schema.$defs).toHaveProperty("inlineSource");
    expect(schema.$defs).toHaveProperty("fileSource");
    expect(schema.$defs).toHaveProperty("edgeExtension");
    expect(schema.$defs).toHaveProperty("route");
  });
});
