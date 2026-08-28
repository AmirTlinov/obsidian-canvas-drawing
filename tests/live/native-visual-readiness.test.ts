import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import {
  documentFontsReady,
  hasPendingVisualContent
} from "../../src/host/advanced-canvas-host";

import type { NativeCanvasNode } from "../../src/core";

describe("native visual capture readiness", () => {
  it("waits for MathJax to replace formula source with loaded visual output", () => {
    const dom = new JSDOM("<!doctype html><div id=root></div>");
    const root = dom.window.document.querySelector("#root");
    if (root === null) {
      throw new Error("Expected visual root.");
    }
    const node: NativeCanvasNode = {
      id: "formula",
      type: "text",
      text: "$$y = \\frac{K}{1+K}r$$",
      bounds: { x: 0, y: 0, width: 320, height: 90 }
    };

    expect(hasPendingVisualContent(root, node)).toBe(true);
    root.innerHTML = '<span class="math">source</span>';
    expect(hasPendingVisualContent(root, node)).toBe(true);
    root.innerHTML =
      '<span class="math is-loaded"><mjx-container></mjx-container></span>';
    expect(hasPendingVisualContent(root, node)).toBe(false);
  });

  it("accepts rendered prose and keeps busy embedded content pending", () => {
    const dom = new JSDOM("<!doctype html><div id=root></div>");
    const root = dom.window.document.querySelector("#root");
    if (root === null) {
      throw new Error("Expected visual root.");
    }
    const node: NativeCanvasNode = {
      id: "heading",
      type: "text",
      text: "# Замкнутая связь",
      bounds: { x: 0, y: 0, width: 320, height: 90 }
    };

    expect(hasPendingVisualContent(root, node)).toBe(true);
    root.textContent = "Замкнутая связь";
    expect(hasPendingVisualContent(root, node)).toBe(false);
    root.innerHTML = '<iframe aria-busy="true"></iframe>';
    expect(hasPendingVisualContent(root, node)).toBe(true);
  });

  it("waits for the document font set that paints MathJax glyphs", () => {
    const dom = new JSDOM("<!doctype html>");
    Object.defineProperty(dom.window.document, "fonts", {
      configurable: true,
      value: { status: "loading" }
    });
    expect(documentFontsReady(dom.window.document)).toBe(false);
    Object.defineProperty(dom.window.document, "fonts", {
      configurable: true,
      value: { status: "loaded" }
    });
    expect(documentFontsReady(dom.window.document)).toBe(true);
  });
});
