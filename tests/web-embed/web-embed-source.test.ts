import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
  TFile: class TFile {
    readonly kind = "file";
  }
}));

import { TFile, type App } from "obsidian";

import {
  CanvasWebSourceLoader,
  transformCanvasWebScript
} from "../../src/web-embed/web-embed-source";

import type { NativeCanvasContentNode } from "../../src/host/index";

const NODE: NativeCanvasContentNode = {
  id: "web",
  type: "file",
  file: "Demos/period.html",
  bounds: { x: 0, y: 0, width: 640, height: 420 }
};

describe("CanvasWebSourceLoader", () => {
  it("reads HTML/CSS/TypeScript from the vault and strips types without a compiler bundle", async () => {
    const files = new Map([
      ["Demos/period.html", file("Demos/period.html")],
      ["Demos/period.css", file("Demos/period.css")],
      ["Demos/assets/grid.svg", file("Demos/assets/grid.svg")],
      ["Demos/period.ts", file("Demos/period.ts")]
    ]);
    const content = new Map([
      ["Demos/period.html", "<main id=app></main>"],
      [
        "Demos/period.css",
        '#app { color: tomato; background-image: url("./assets/grid.svg#dot"); mask-image: url(data:image/svg+xml;base64,PHN2Zy8+); }'
      ],
      [
        "Demos/period.ts",
        "enum Phase { Pixel, Frame }\nconst phase: Phase = Phase.Frame;"
      ]
    ]);
    const loader = new CanvasWebSourceLoader({
      vault: {
        getAbstractFileByPath: (path: string) => files.get(path) ?? null,
        cachedRead: (target: TFile) =>
          Promise.resolve(content.get(target.path) ?? ""),
        getResourcePath: (target: TFile) =>
          `app://vault/${encodeURI(target.path)}`
      }
    } as unknown as App);

    const loaded = await loader.load(
      {
        schema: 1,
        presentation: "card",
        source: {
          kind: "files",
          css: ["Demos/period.css"],
          script: {
            file: "Demos/period.ts",
            language: "typescript"
          }
        }
      },
      NODE
    );

    expect(loaded.html).toBe("<main id=app></main>");
    expect(loaded.css).toContain(
      'url("app://vault/Demos/assets/grid.svg#dot")'
    );
    expect(loaded.css).toContain(
      "url(data:image/svg+xml;base64,PHN2Zy8+)"
    );
    expect(loaded.dependencies).toEqual(["Demos/assets/grid.svg"]);
    expect(loaded.baseUrl).toBe("app://vault/Demos/period.html");
    expect(loaded.script).toContain("var Phase");
    expect(loaded.script).not.toContain(": Phase");
    expect(loaded.script).toContain(
      "sourceURL=canvas-web://Demos/period.ts"
    );
  });

  it("transforms inline TypeScript and reports a missing vault source", async () => {
    expect(
      transformCanvasWebScript(
        "const count: number = 1;",
        "typescript",
        "inline"
      )
    ).toContain("const count = 1;");

    const loader = new CanvasWebSourceLoader({
      vault: {
        getAbstractFileByPath: () => null
      }
    } as unknown as App);
    await expect(
      loader.load(
        {
          schema: 1,
          presentation: "card",
          source: { kind: "files" }
        },
        NODE
      )
    ).rejects.toThrow('source "Demos/period.html" does not exist');
  });
});

function file(path: string): TFile {
  const parts = path.split("/");
  const name = parts.at(-1) ?? path;
  return Object.assign(new TFile(), {
    path,
    name,
    basename: name.replace(/\.[^.]+$/u, ""),
    extension: name.includes(".") ? (name.split(".").at(-1) ?? "") : ""
  });
}
