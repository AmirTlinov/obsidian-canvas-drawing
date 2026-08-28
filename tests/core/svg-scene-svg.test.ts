import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE
} from "../../src/core";
import { SvgScene } from "../../src/render/svg-scene";
import { svg } from "./fixtures";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("declarative SVG scene", () => {
  it("renders resolved file links once as faint background geometry", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const scene = new SvgScene({ background, foreground });
    scene.setWorkspace({
      document: { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      nativeNodes: [
        {
          id: "card-a",
          type: "file",
          file: "A.md",
          bounds: { x: 0, y: 0, width: 100, height: 80 }
        },
        {
          id: "card-b",
          type: "file",
          file: "B.md",
          bounds: { x: 300, y: 0, width: 100, height: 80 }
        }
      ],
      nativeEdges: []
    });
    scene.setFileLinks([
      {
        fromNode: "card-a",
        toNode: "card-b"
      },
      {
        fromNode: "card-b",
        toNode: "card-a"
      }
    ]);

    const layer = background.querySelector(
      '[data-drawing-layer="file-links"]'
    );
    const paths = layer?.querySelectorAll(
      '[data-canvas-file-link="true"]'
    );
    expect(paths).toHaveLength(1);
    const path = paths?.[0];
    expect(path?.getAttribute("d")).toBe("M 100 40 L 300 40");
    expect(path?.getAttribute("stroke")).toBe("var(--text-faint)");
    expect(path?.getAttribute("stroke-dasharray")).toBe("4 7");
    expect(path?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    expect(path?.getAttribute("marker-end")).toBeNull();
    expect(layer?.nextElementSibling?.getAttribute("data-drawing-layer"))
      .toBe("elements");

    scene.setFileLinksVisible(false);
    expect(layer?.getAttribute("visibility")).toBe("hidden");
    expect(layer?.querySelector("path")).toBe(path);

    scene.setWorkspace({
      document: { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
      nativeNodes: [
        {
          id: "card-a",
          type: "file",
          file: "A.md",
          bounds: { x: 0, y: 0, width: 100, height: 80 }
        },
        {
          id: "card-b",
          type: "file",
          file: "B.md",
          bounds: { x: 300, y: 200, width: 100, height: 80 }
        }
      ],
      nativeEdges: []
    });
    expect(layer?.querySelector("path")).toBe(path);
    expect(path?.getAttribute("d")).not.toBe("M 100 40 L 300 40");

    scene.setFileLinks([]);
    expect(layer?.querySelectorAll("path")).toHaveLength(0);
    scene.dispose();
    expect(background.contains(layer)).toBe(false);
  });

  it("renders peer ink beside local preview until the receiver reconciles it", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const live = {
      id: "draw:pen:remote-live",
      type: "stroke" as const,
      brush: "pen" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke" as const,
        points: [{ x: 0, y: 0 }, { x: 30, y: 20 }]
      }
    };
    const scene = new SvgScene({ background, foreground });
    scene.setDocument({ schema: CURRENT_DRAWING_SCHEMA, elements: [] });

    scene.setPeerPreview([live]);
    scene.setPreview({
      elements: [{ ...live, id: "draw:pen:local-preview", zIndex: 1 }]
    });

    expect(
      foreground.querySelector(
        '[data-drawing-layer="peer-preview"] [data-drawing-id="draw:pen:remote-live"]'
      )
    ).not.toBeNull();
    expect(
      foreground.querySelector(
        '[data-drawing-layer="preview"] [data-drawing-id="draw:pen:local-preview"]'
      )
    ).not.toBeNull();

    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [live]
    });
    scene.setPeerPreview([]);

    expect(
      foreground.querySelector(
        '[data-drawing-layer="peer-preview"] [data-drawing-id="draw:pen:remote-live"]'
      )
    ).toBeNull();
    expect(
      foreground.querySelectorAll(
        '[data-drawing-id="draw:pen:remote-live"]'
      )
    ).toHaveLength(1);
    scene.dispose();
  });

  it("projects a peer transform over the persisted element without mutating it", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://canvas-drawing.test"
    });
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const base = {
      id: "draw:peer-move",
      type: "shape" as const,
      shape: "rectangle" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 120, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const moved = {
      ...base,
      geometry: {
        ...base.geometry,
        bounds: { x: 210, y: 120, width: 120, height: 80 }
      }
    };
    const scene = new SvgScene({ background, foreground });
    scene.setDocument({ schema: CURRENT_DRAWING_SCHEMA, elements: [base] });
    scene.setSelection([base.id]);
    const selectionBefore = foreground.querySelector(
      `[data-selection-contour="${base.id}"]`
    );

    scene.setPeerPreview([moved]);

    expect(
      foreground.querySelector(
        '[data-drawing-layer="elements"] [data-drawing-id="draw:peer-move"]'
      )?.getAttribute("visibility")
    ).toBe("hidden");
    expect(
      foreground.querySelector(
        '[data-drawing-layer="peer-preview"] [data-drawing-id="draw:peer-move"]'
      )
    ).not.toBeNull();
    expect(
      foreground.querySelector(`[data-selection-contour="${base.id}"]`)
    ).not.toBe(selectionBefore);

    scene.setPeerPreview([]);
    expect(
      foreground.querySelector(
        '[data-drawing-layer="elements"] [data-drawing-id="draw:peer-move"]'
      )?.hasAttribute("visibility")
    ).toBe(false);
    scene.dispose();
  });

  it("keeps unrelated selection chrome stable while peer ink streams", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://canvas-drawing.test"
    });
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const selected = {
      id: "draw:selected",
      type: "shape" as const,
      shape: "rectangle" as const,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "shape" as const,
        bounds: { x: 10, y: 20, width: 120, height: 80 },
        rotation: 0,
        cornerRadius: 0
      }
    };
    const live = {
      id: "draw:pen:remote-live",
      type: "stroke" as const,
      brush: "pen" as const,
      plane: "foreground" as const,
      zIndex: 1,
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "stroke" as const,
        points: [{ x: 200, y: 100 }, { x: 220, y: 120 }]
      }
    };
    const scene = new SvgScene({ background, foreground });
    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [selected]
    });
    scene.setSelection([selected.id]);
    const contour = foreground.querySelector(
      `[data-selection-contour="${selected.id}"]`
    );
    expect(contour).not.toBeNull();

    scene.setPeerPreview([live]);
    scene.setPeerPreview([{
      ...live,
      geometry: {
        ...live.geometry,
        points: [...live.geometry.points, { x: 240, y: 130 }]
      }
    }]);

    expect(
      foreground.querySelector(`[data-selection-contour="${selected.id}"]`)
    ).toBe(contour);
    scene.dispose();
  });

  it("builds safe SVG nodes in the drawing plane and keeps one resize owner", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const element = svg("draw:svg", 10, 20);
    const scene = new SvgScene({ background, foreground });

    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [element]
    });

    const group = foreground.querySelector(
      `[data-drawing-id="${element.id}"]`
    );
    const nested = group?.querySelector("svg");
    const gradient = nested?.querySelector("linearGradient");
    expect(nested?.getAttribute("x")).toBe("10");
    expect(nested?.getAttribute("y")).toBe("20");
    expect(nested?.getAttribute("width")).toBe("200");
    expect(nested?.getAttribute("height")).toBe("100");
    expect(nested?.getAttribute("pointer-events")).toBe("none");
    expect(gradient?.id).toMatch(/^canvas-drawing-svg-/u);
    expect(nested?.querySelector("rect")?.getAttribute("fill")).toBe(
      `url(#${gradient?.id ?? ""})`
    );
    expect(group?.querySelectorAll("[data-selection-resize-hit='true']"))
      .toHaveLength(8);
    expect(group?.querySelector("script, foreignObject")).toBeNull();

    scene.dispose();
  });

  it("keeps the same animated SVG node through move, resize and preview", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const base = svg("draw:animated", 10, 20);
    const animated = {
      ...base,
      content:
        "<svg viewBox='0 0 100 50'><circle cx='10' cy='25' r='8' fill='#7c3aed'><animate attributeName='cx' from='10' to='90' dur='800ms' repeatCount='indefinite'/></circle></svg>"
    };
    const moved = {
      ...animated,
      geometry: {
        ...animated.geometry,
        bounds: { x: 60, y: 70, width: 260, height: 130 },
        rotation: 30
      }
    };
    const previewed = {
      ...moved,
      geometry: {
        ...moved.geometry,
        bounds: { x: 90, y: 100, width: 300, height: 150 }
      }
    };
    const scene = new SvgScene({ background, foreground });

    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [animated]
    });
    const mounted = foreground.querySelector(
      '[data-drawing-svg-root="true"]'
    );

    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [moved]
    });
    const afterCommit = foreground.querySelector(
      '[data-drawing-svg-root="true"]'
    );
    expect(afterCommit).toBe(mounted);
    expect(afterCommit?.getAttribute("x")).toBe("60");
    expect(afterCommit?.getAttribute("width")).toBe("260");
    expect(
      foreground
        .querySelector('[data-drawing-svg-placement="true"]')
        ?.getAttribute("transform")
    ).toContain("rotate(30");

    scene.setPreview({ elements: [previewed], selectionIds: [previewed.id] });
    const duringPreview = foreground.querySelector(
      '[data-drawing-svg-root="true"]'
    );
    expect(duringPreview).toBe(mounted);
    expect(duringPreview?.getAttribute("x")).toBe("90");
    expect(foreground.querySelector('[data-drawing-layer="preview"] svg'))
      .toBeNull();

    scene.setPreview(null);
    const restored = foreground.querySelector(
      '[data-drawing-svg-root="true"]'
    );
    expect(restored).toBe(mounted);
    expect(restored?.getAttribute("x")).toBe("60");
    expect(restored?.querySelector("animate")).not.toBeNull();

    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [{
        ...moved,
        geometry: { ...moved.geometry, rotation: 0 }
      }]
    });
    expect(foreground.querySelector('[data-drawing-svg-root="true"]')).toBe(
      mounted
    );
    expect(
      foreground
        .querySelector('[data-drawing-svg-placement="true"]')
        ?.hasAttribute("transform")
    ).toBe(false);

    scene.dispose();
  });

  it("projects a card-owned SVG preview back into the card's local coordinates", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("document", dom.window.document);
    const background = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const foreground = dom.window.document.createElementNS(
      SVG_NAMESPACE,
      "svg"
    );
    const native = dom.window.document.createElementNS(SVG_NAMESPACE, "svg");
    const release = vi.fn();
    const cardId = "card:animated";
    const base = svg("draw:card:animated", 48, 72);
    const element = {
      ...base,
      container: { kind: "native" as const, id: cardId },
      content:
        "<svg viewBox='0 0 100 50'><circle cx='10' cy='25' r='8'><animate attributeName='cx' from='10' to='90' dur='800ms' repeatCount='indefinite'/></circle></svg>"
    };
    const scene = new SvgScene({
      background,
      foreground,
      acquireNativeContainer: (id) =>
        id === cardId ? { parent: native, release } : null
    });

    scene.setWorkspace({
      document: { schema: CURRENT_DRAWING_SCHEMA, elements: [element] },
      nativeNodes: [{
        id: cardId,
        bounds: { x: 400, y: 220, width: 360, height: 240 }
      }],
      nativeEdges: []
    });
    const mounted = native.querySelector('[data-drawing-svg-root="true"]');
    expect(mounted?.getAttribute("x")).toBe("48");

    scene.setPreview({
      elements: [{
        ...element,
        geometry: {
          ...element.geometry,
          bounds: { x: 472, y: 292, width: 212, height: 110 }
        }
      }],
      selectionIds: [element.id]
    });
    const previewed = native.querySelector('[data-drawing-svg-root="true"]');
    expect(previewed).toBe(mounted);
    expect(previewed?.getAttribute("x")).toBe("72");
    expect(previewed?.getAttribute("y")).toBe("72");
    expect(previewed?.getAttribute("width")).toBe("212");

    scene.setPreview(null);
    expect(native.querySelector('[data-drawing-svg-root="true"]')).toBe(mounted);
    expect(mounted?.getAttribute("x")).toBe("48");
    expect(mounted?.getAttribute("width")).toBe("200");

    scene.dispose();
    expect(release).toHaveBeenCalledOnce();
  });
});
