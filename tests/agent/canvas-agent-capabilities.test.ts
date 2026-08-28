import { describe, expect, it } from "vitest";

import {
  CANVAS_AGENT_CAPABILITIES,
  CANVAS_AGENT_CAPABILITY_INSTRUCTIONS
} from "../../src/agent/canvas-agent-capabilities";
import { WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS } from "../../src/agent/workspace-agent-contract";
import { BOUNDS_SHAPE_KINDS } from "../../src/core/drawing-element";

describe("Canvas capability contract", () => {
  it("carries every canonical drawing family and shape kind", () => {
    const encoded = JSON.stringify(CANVAS_AGENT_CAPABILITIES.drawing);

    for (const type of ["stroke", "shape", "connector", "dimension", "angle", "svg"]) {
      expect(encoded).toContain(`"${type}"`);
    }
    for (const shape of [...BOUNDS_SHAPE_KINDS, "polyline"]) {
      expect(encoded).toContain(`"${shape}"`);
    }
    expect(encoded).toContain('"brush":{"enum":["pen","marker"]}');
  });

  it("gives complex and animated SVG one ordinary drawing owner", () => {
    const svg = CANVAS_AGENT_CAPABILITIES.drawing.svg;

    expect(svg.owner).toContain("type svg");
    expect(svg.source).toContain("complete declarative <svg>");
    expect(svg.geometry).toContain("bounds and rotation");
    expect(svg.behavior).toContain("resizable");
    expect(svg.behavior).toContain("timeline survives");
    expect(svg.isolation).toContain("namespaced");
    expect(svg.timeline).toContain("directly in the SVG");
    expect(svg.interactionOwner).toContain("canvas-web");
    expect(WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS).toMatch(
      /one first-class\s+SVG Drawing element/u
    );
  });

  it("provides complete inline HTML, CSS, JavaScript and TypeScript construction", () => {
    const web = CANVAS_AGENT_CAPABILITIES.canvasWeb;
    const encoded = JSON.stringify(web.extensionSchema);

    expect(web.creation.selfContainedExample.fields).toEqual([
      "html",
      "css",
      "script",
      "language"
    ]);
    expect(web.creation.selfContainedExample.languages).toEqual([
      "javascript",
      "typescript"
    ]);
    expect(web.creation.selfContainedExample.presentations.widget).toContain(
      "selection activates"
    );
    expect(encoded).toContain('"kind":{"const":"inline"}');
    expect(encoded).toContain('"presentation":{"enum":["card","widget"]}');
    expect(encoded).toContain('"delivery":{"enum":["event","state"]}');
    expect(web.runtime.emit).toContain("canvasWeb.emit");
    expect(web.runtime.on).toContain("canvasWeb.on");
  });

  it("gives the agent one native owner for text, static groups and interaction", () => {
    const capabilities = CANVAS_AGENT_CAPABILITIES;

    expect(capabilities.nativeCanvas.visualText).toMatchObject({
      owner: "ordinary native text node",
      presentation: { styleAttributes: { border: "invisible" } }
    });
    expect(capabilities.nativeCanvas.visualText.content).toContain("MathJax");
    expect(capabilities.drawing.groupInteraction.storage).toContain("groupId");
    expect(capabilities.drawing.groupInteraction.enter).toContain("Enter");
    expect(capabilities.drawing.groupInteraction.directHit).toContain(
      "node.canvas-drawing"
    );
    expect(capabilities.constructionChoice.visual).toContain(
      "one shared groupId"
    );
    expect(WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS).toContain(
      'styleAttributes.border is "invisible"'
    );
  });

  it("loads the machine contract into every new and resumed Codex thread", () => {
    expect(CANVAS_AGENT_CAPABILITY_INSTRUCTIONS).toContain(
      "https://canvas-drawing.local/schemas/drawing-document.schema.json"
    );
    expect(CANVAS_AGENT_CAPABILITY_INSTRUCTIONS).toContain(
      "https://canvas-drawing.local/schemas/canvas-web.schema.json"
    );
    expect(WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS).toContain(
      CANVAS_AGENT_CAPABILITY_INSTRUCTIONS
    );
  });

  it("makes every panel boundary and empty region carry semantic work", () => {
    expect(WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS).toContain(
      "A panel boundary means an independently movable object"
    );
    expect(WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS).toContain(
      "reclaim unused interior space"
    );
  });
});
