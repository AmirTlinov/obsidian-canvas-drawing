import { describe, expect, it } from "vitest";

import {
  DrawingValidationError,
  decodeSvgDocument,
  namespaceSvgDocument,
  serializeSvgNode
} from "../../src/core";

describe("declarative SVG content", () => {
  it("canonicalizes one complete SVG and derives a missing viewBox", () => {
    const decoded = decodeSvgDocument(
      "  <svg width='320px' height='180'><rect width='320' height='180' fill='#7c3aed'/></svg>  "
    );

    expect(decoded.viewBox).toEqual({
      x: 0,
      y: 0,
      width: 320,
      height: 180
    });
    expect(decoded.content).toBe(
      '<svg viewBox="0 0 320 180" xmlns="http://www.w3.org/2000/svg"><rect fill="#7c3aed" height="180" width="320"></rect></svg>'
    );
  });

  it("keeps rich vector primitives and local definitions", () => {
    const decoded = decodeSvgDocument(
      "<svg viewBox='0 0 100 100'><defs><linearGradient id='paint'><stop offset='0' stop-color='#fff'/><stop offset='1' stop-color='#000'/></linearGradient><clipPath id='clip'><circle cx='50' cy='50' r='45'/></clipPath></defs><g clip-path='url(#clip)'><path d='M0 0L100 100' stroke='url(#paint)'/><text x='50' y='50'>relation</text></g></svg>"
    );

    expect(decoded.content).toContain("<linearGradient");
    expect(decoded.content).toContain('clip-path="url(#clip)"');
    expect(decoded.content).toContain(">relation</text>");
  });

  it("namespaces definitions so separate board elements cannot collide", () => {
    const decoded = decodeSvgDocument(
      "<svg viewBox='0 0 10 10'><defs><path id='mark' d='M0 0L10 10'/></defs><use href='#mark'/><rect fill='url(#mark)'/></svg>"
    );
    const first = serializeSvgNode(
      namespaceSvgDocument(decoded, "drawing-a")
    );
    const second = serializeSvgNode(
      namespaceSvgDocument(decoded, "drawing-b")
    );

    expect(first).toContain('id="drawing-a-1"');
    expect(first).toContain('href="#drawing-a-1"');
    expect(first).toContain('fill="url(#drawing-a-1)"');
    expect(second).toContain('id="drawing-b-1"');
    expect(second).not.toContain("drawing-a-1");
  });

  it("keeps native clock-based animation and namespaces its local timeline", () => {
    const decoded = decodeSvgDocument(
      "<svg viewBox='0 0 100 40'><circle id='dot' cx='10' cy='20' r='8'><animate id='travel' attributeName='cx' from='10' to='90' dur='800ms' repeatCount='1'/><animate attributeName='opacity' begin='travel.end+200ms' dur='400ms' from='1' to='.2' fill='freeze'/></circle></svg>"
    );
    const namespaced = serializeSvgNode(
      namespaceSvgDocument(decoded, "drawing-motion")
    );

    expect(decoded.content).toContain("<animate");
    expect(decoded.content).toContain('repeatCount="1"');
    expect(namespaced).toContain('id="drawing-motion-2"');
    expect(namespaced).toContain('begin="drawing-motion-2.end+200ms"');
  });

  it("supports native transform and motion-path animation", () => {
    const decoded = decodeSvgDocument(
      "<svg viewBox='0 0 100 100'><defs><path id='orbit' d='M10 50 A40 40 0 1 1 90 50 A40 40 0 1 1 10 50'/></defs><g><animateTransform attributeName='transform' type='rotate' from='0 50 50' to='360 50 50' dur='2s' repeatCount='indefinite'/><circle r='5'><animateMotion dur='1s' repeatCount='indefinite'><mpath href='#orbit'/></animateMotion></circle></g></svg>"
    );

    expect(decoded.content).toContain("<animateTransform");
    expect(decoded.content).toContain("<animateMotion");
    expect(decoded.content).toContain('<mpath href="#orbit"');
  });

  it.each([
    ["script", "<svg viewBox='0 0 10 10'><script>alert(1)</script></svg>"],
    [
      "foreign object",
      "<svg viewBox='0 0 10 10'><foreignObject><div>web</div></foreignObject></svg>"
    ],
    [
      "event handler",
      "<svg viewBox='0 0 10 10'><rect onload='alert(1)'/></svg>"
    ],
    [
      "external image",
      "<svg viewBox='0 0 10 10'><image href='https://example.com/a.png'/></svg>"
    ],
    [
      "inline CSS",
      "<svg viewBox='0 0 10 10'><rect style='fill:red'/></svg>"
    ],
    [
      "missing local definition",
      "<svg viewBox='0 0 10 10'><rect fill='url(#missing)'/></svg>"
    ],
    [
      "event-driven timing",
      "<svg viewBox='0 0 10 10'><circle><animate attributeName='r' begin='click' from='1' to='4' dur='1s'/></circle></svg>"
    ],
    [
      "resource animation",
      "<svg viewBox='0 0 10 10'><image><animate attributeName='href' from='#a' to='https://example.com/a.png' dur='1s'/></image></svg>"
    ],
    [
      "missing timeline reference",
      "<svg viewBox='0 0 10 10'><circle><animate attributeName='r' begin='missing.end' from='1' to='4' dur='1s'/></circle></svg>"
    ]
  ])("rejects unsafe %s", (_name, source) => {
    expect(() => decodeSvgDocument(source)).toThrow(
      DrawingValidationError
    );
  });

  it("allows an embedded raster without granting network access", () => {
    const decoded = decodeSvgDocument(
      "<svg viewBox='0 0 1 1'><image width='1' height='1' href='data:image/png;base64,iVBORw0KGgo='/></svg>"
    );

    expect(decoded.content).toContain("data:image/png;base64,iVBORw0KGgo=");
  });
});
