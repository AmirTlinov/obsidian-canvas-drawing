import { describe, expect, it, vi } from "vitest";

import {
  BOUNDS_SHAPE_KINDS,
  CURRENT_DRAWING_SCHEMA,
  DEFAULT_ELEMENT_STYLE,
  createBoundsShapeElement
} from "../../src/core/index";
import {
  outlineToSvgPath,
  strokeToSvgPath
} from "../../src/render/freehand";
import {
  renderDrawingToSvg,
  renderWorkspaceToSvg,
  SvgScene
} from "../../src/render/svg-scene";

import type {
  AngleElement,
  BoundsShapeKind,
  BoundsShapeElement,
  ConnectorElement,
  DimensionElement,
  DrawingDocument,
  DrawingWorkspace,
  ElementStyle,
  OrdinaryBoundsShapeElement,
  ShapeElement,
  StrokeElement
} from "../../src/core/index";
import { svg as svgElementFixture } from "./fixtures";

const CLOSED_HUMAN_BOUNDS_SHAPES = [
  "rectangle",
  "rounded-rectangle",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "parallelogram",
  "cylinder"
] as const satisfies readonly BoundsShapeKind[];

const HUMAN_BOUNDS_SHAPES = [
  ...CLOSED_HUMAN_BOUNDS_SHAPES,
  "cycle"
] as const satisfies readonly BoundsShapeKind[];

const style = (overrides: Partial<ElementStyle> = {}): ElementStyle => ({
  ...DEFAULT_ELEMENT_STYLE,
  dash: [],
  ...overrides
});

describe("first-class SVG drawings", () => {
  it("exports SVG inside ordinary board bounds with isolated definitions", () => {
    const first = svgElementFixture("draw:svg:first", 10, 20);
    const second = svgElementFixture("draw:svg:second", 260, 20);
    const output = renderDrawingToSvg({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [first, second]
    }, { padding: 0 });
    const gradientIds = [
      ...output.matchAll(/<linearGradient[^>]* id="([^"]+)"/gu)
    ].map((match) => match[1]);

    expect(gradientIds).toHaveLength(2);
    expect(new Set(gradientIds).size).toBe(2);
    for (const id of gradientIds) {
      expect(output).toContain(`fill="url(#${id ?? ""})"`);
    }
    expect(output).toMatch(
      /<svg[^>]*height="100"[^>]*width="200"[^>]*x="10"[^>]*y="20"/u
    );
    expect(output).toMatch(
      /<svg[^>]*height="100"[^>]*width="200"[^>]*x="260"[^>]*y="20"/u
    );
    expect(output).not.toContain("url(#paint)");
  });

  it("exports board rotation and whole-element opacity without changing SVG internals", () => {
    const base = svgElementFixture("draw:svg:rotated", 10, 20);
    const element = {
      ...base,
      style: { ...base.style, opacity: 0.6 },
      geometry: { ...base.geometry, rotation: 30 }
    };
    const output = renderDrawingToSvg({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [element]
    }, { padding: 0 });

    expect(output).toContain('opacity="0.6"');
    expect(output).toContain('transform="rotate(30 110 70)"');
    expect(output).toContain('viewBox="0 0 100 50"');
  });

  it("preserves native SVG animation in vector export", () => {
    const base = svgElementFixture("draw:svg:animated", 10, 20);
    const element = {
      ...base,
      content:
        "<svg viewBox='0 0 100 50'><circle id='dot' cx='10' cy='25' r='8'><animate id='travel' attributeName='cx' from='10' to='90' dur='800ms' repeatCount='1'/><animate attributeName='opacity' begin='travel.end+200ms' from='1' to='.2' dur='400ms' fill='freeze'/></circle></svg>"
    };
    const output = renderDrawingToSvg(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [element] },
      { padding: 0 }
    );
    const travelId = /<animate[^>]* id="([^"]+)"/u.exec(output)?.[1];

    expect(travelId).toBeDefined();
    expect(output).toContain("<animate");
    expect(output).toContain(`begin="${travelId ?? ""}.end+200ms"`);
    expect(output).not.toContain('begin="travel.end+200ms"');
  });
});

const boundsShape = (
  id: string,
  x: number,
  plane: "background" | "foreground" = "foreground",
  shape: (typeof HUMAN_BOUNDS_SHAPES)[number] = "rectangle"
): OrdinaryBoundsShapeElement =>
  createBoundsShapeElement(
    {
      id,
      plane,
      zIndex: 0,
      style: style({ fill: "#ffffff" })
    },
    shape,
    { x, y: 20, width: 80, height: 40 }
  );

const rectangle = (
  id: string,
  x: number,
  plane: "background" | "foreground" = "foreground"
) =>
  createBoundsShapeElement(
    {
      id,
      plane,
      zIndex: 0,
      style: style({ fill: "#ffffff" })
    },
    "rectangle",
    { x, y: 20, width: 80, height: 40 }
  );

const parseViewBox = (
  svg: string
): readonly [number, number, number, number] => {
  const match = /\bviewBox="([^"]+)"/u.exec(svg);
  expect(match?.[1]).toBeDefined();
  const values = (match?.[1] ?? "").split(" ").map(Number);
  expect(values).toHaveLength(4);
  return [
    values[0] ?? Number.NaN,
    values[1] ?? Number.NaN,
    values[2] ?? Number.NaN,
    values[3] ?? Number.NaN
  ];
};

interface ExpectedSvgPrimitive {
  readonly tag: "rect" | "ellipse" | "polygon" | "path";
  readonly attributes: Readonly<Record<string, string>>;
}

const EXPECTED_SHAPE_PRIMITIVES: Readonly<
  Record<(typeof HUMAN_BOUNDS_SHAPES)[number], readonly ExpectedSvgPrimitive[]>
> = {
  rectangle: [
    {
      tag: "rect",
      attributes: {
        x: "10",
        y: "20",
        width: "80",
        height: "40",
        rx: "0"
      }
    }
  ],
  "rounded-rectangle": [
    {
      tag: "rect",
      attributes: {
        x: "10",
        y: "20",
        width: "80",
        height: "40",
        rx: "6.667"
      }
    }
  ],
  ellipse: [
    {
      tag: "ellipse",
      attributes: { cx: "50", cy: "40", rx: "40", ry: "20" }
    }
  ],
  diamond: [
    {
      tag: "polygon",
      attributes: { points: "50,20 90,40 50,60 10,40" }
    }
  ],
  triangle: [
    {
      tag: "polygon",
      attributes: { points: "50,20 90,60 10,60" }
    }
  ],
  hexagon: [
    {
      tag: "polygon",
      attributes: { points: "30,20 70,20 90,40 70,60 30,60 10,40" }
    }
  ],
  parallelogram: [
    {
      tag: "polygon",
      attributes: { points: "26,20 90,20 74,60 10,60" }
    }
  ],
  cylinder: [
    {
      tag: "path",
      attributes: {
        d: "M 10 25 A 40 5 0 0 1 90 25 L 90 55 A 40 5 0 0 1 10 55 Z"
      }
    },
    {
      tag: "path",
      attributes: { d: "M 10 25 A 40 5 0 0 0 90 25" }
    }
  ],
  cycle: [
    {
      tag: "path",
      attributes: {
        d: "M 11.363 34.824 A 40 20 0 0 1 88.637 34.824"
      }
    },
    {
      tag: "path",
      attributes: {
        d: "M 88.637 45.176 A 40 20 0 0 1 11.363 45.176"
      }
    }
  ]
};

class FakeSvgElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeSvgElement[] = [];
  readonly dataset: Record<string, string> = {};
  private bounds: Omit<DOMRect, "toJSON"> = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0
  };
  private screenMatrix = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: 0,
    f: 0
  };
  private svgBounds: Omit<DOMRect, "toJSON"> = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0
  };

  constructor(readonly tagName: string) {}

  append(...children: FakeSvgElement[]): void {
    this.children.push(...children);
  }

  replaceChildren(...children: FakeSvgElement[]): void {
    this.children.splice(0, this.children.length, ...children);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  querySelectorAll(selector: string): FakeSvgElement[] {
    if (selector !== "[data-drawing-label]") {
      return [];
    }
    return descendants(this).filter(
      (candidate) => candidate.dataset.drawingLabel !== undefined
    );
  }

  getScreenCTM(): DOMMatrix {
    return this.screenMatrix as DOMMatrix;
  }

  setScreenCTM(matrix: typeof this.screenMatrix): void {
    this.screenMatrix = matrix;
  }

  getBoundingClientRect(): DOMRect {
    return {
      ...this.bounds,
      toJSON: () => ({ ...this.bounds })
    } as DOMRect;
  }

  getBBox(): DOMRect {
    return {
      ...this.svgBounds,
      toJSON: () => ({ ...this.svgBounds })
    } as DOMRect;
  }

  setBBox(
    bounds: { x: number; y: number; width: number; height: number }
  ): void {
    this.svgBounds = {
      ...bounds,
      left: bounds.x,
      top: bounds.y,
      right: bounds.x + bounds.width,
      bottom: bounds.y + bounds.height
    };
  }

  setBoundingClientRect(bounds: Omit<DOMRect, "toJSON">): void {
    this.bounds = bounds;
  }
}

const descendants = (root: FakeSvgElement): readonly FakeSvgElement[] => {
  const result: FakeSvgElement[] = [];
  const visit = (element: FakeSvgElement): void => {
    for (const child of element.children) {
      result.push(child);
      visit(child);
    }
  };
  visit(root);
  return result;
};

const renderShapeDomPrimitives = (
  element: BoundsShapeElement
): readonly FakeSvgElement[] => {
  vi.stubGlobal("document", {
    createElementNS: (_namespace: string, tagName: string) =>
      new FakeSvgElement(tagName)
  });
  try {
    const background = new FakeSvgElement("svg");
    const foreground = new FakeSvgElement("svg");
    const scene = new SvgScene({
      background: background as unknown as SVGSVGElement,
      foreground: foreground as unknown as SVGSVGElement
    });
    scene.setDocument({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [element]
    });
    const elementGroup = descendants(foreground).find(
      (candidate) => candidate.dataset.drawingId === element.id
    );
    expect(
      elementGroup === undefined
        ? []
        : descendants(elementGroup).filter(
            (candidate) => candidate.dataset.drawingHit !== undefined
          )
    ).toEqual([]);
    const visible = elementGroup?.children[0];
    if (visible === undefined) {
      throw new Error("SVG scene did not render the shape.");
    }
    return descendants(visible).filter((candidate) =>
      ["rect", "ellipse", "polygon", "path"].includes(candidate.tagName)
    );
  } finally {
    vi.unstubAllGlobals();
  }
};

const serializedDomAttribute = (
  element: FakeSvgElement,
  name: string
): string | null => {
  const value = element.getAttribute(name);
  if (
    value === null ||
    name === "points" ||
    name === "d" ||
    Number.isNaN(Number(value))
  ) {
    return value;
  }
  return String(Math.round(Number(value) * 1_000) / 1_000);
};

describe("SVG scene selection chrome", () => {
  it.each(BOUNDS_SHAPE_KINDS)(
    "derives native %s selection from the rendered silhouette",
    (shape) => {
      vi.stubGlobal("document", {
        createElementNS: (_namespace: string, tagName: string) =>
          new FakeSvgElement(tagName)
      });
      try {
        const foreground = new FakeSvgElement("svg");
        const element = createBoundsShapeElement(
          {
            id: `draw:selected:${shape}`,
            plane: "foreground",
            zIndex: 0,
            style: style({ fill: "#ffffff", dash: [8, 6] })
          },
          shape,
          { x: 10, y: 20, width: 80, height: 40 }
        );
        const scene = new SvgScene({
          background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
          foreground: foreground as unknown as SVGSVGElement
        });
        scene.setDocument({
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [element]
        });

        scene.setSelection([element.id]);

        const contour = descendants(foreground).find(
          (candidate) =>
            candidate.dataset.selectionContour === element.id
        );
        const halo = descendants(contour ?? foreground).find(
          (candidate) =>
            candidate.dataset.selectionContourHalo === "true"
        );
        const original = descendants(contour ?? foreground).find(
          (candidate) =>
            candidate.dataset.selectionContourOriginal === "true"
        );
        const primitives = descendants(halo ?? foreground).filter(
          (candidate) =>
            ["rect", "ellipse", "polygon", "path", "line"].includes(
              candidate.tagName
            )
        );
        const originalPrimitives = descendants(original ?? foreground).filter(
          (candidate) =>
            ["rect", "ellipse", "polygon", "path", "line"].includes(
              candidate.tagName
            )
        );
        expect(contour).toBeDefined();
        expect(halo).toBeDefined();
        expect(original).toBeDefined();
        expect(primitives.length).toBeGreaterThan(0);
        expect(
          primitives.every(
            (primitive) =>
              primitive.getAttribute("stroke") ===
              "var(--interactive-accent)"
          )
        ).toBe(true);
        expect(originalPrimitives).toHaveLength(primitives.length);
        expect(
          originalPrimitives.every(
            (primitive) =>
              primitive.getAttribute("stroke") === "var(--text-normal)"
          )
        ).toBe(true);
        expect(
          originalPrimitives.every(
            (primitive) =>
              primitive.getAttribute("stroke-dasharray") === "8 6"
          )
        ).toBe(true);
        expect(
          primitives.every(
            (primitive) =>
              primitive.getAttribute("stroke-dasharray") === null
          )
        ).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it("publishes the rotated resize cursor on the persistent silhouette before hover", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const ellipse = createBoundsShapeElement(
        {
          id: "draw:persistent-resize-cursor",
          plane: "foreground",
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE
        },
        "ellipse",
        { x: 20, y: 30, width: 120, height: 80 }
      );
      const rotated = {
        ...ellipse,
        geometry: { ...ellipse.geometry, rotation: 90 }
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });

      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [rotated]
      });

      const hits = descendants(foreground).filter(
        (candidate) =>
          candidate.dataset.selectionResizeHit === "true" &&
          candidate.dataset.resizeKind === "drawing" &&
          candidate.dataset.resizeId === rotated.id
      );
      expect(hits.map((hit) => hit.dataset.resizeHandle).sort()).toEqual([
        "east",
        "north",
        "north-east",
        "north-west",
        "south",
        "south-east",
        "south-west",
        "west"
      ]);
      expect(
        hits.find((hit) => hit.dataset.resizeHandle === "east")
          ?.getAttribute("cursor")
      ).toBe("ns-resize");
      expect(
        hits.every(
          (hit) =>
            hit.getAttribute("pointer-events") === "stroke" &&
            hit.getAttribute("stroke-width") === "24"
        )
      ).toBe(true);
      expect(
        descendants(foreground).some(
          (candidate) =>
            candidate.dataset.selectionResizeBoundary === "true"
        )
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("prepares one persistent outer perimeter for a multi-target resize", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const first = rectangle("draw:group:first", 0);
      const second = {
        ...rectangle("draw:group:second", 1),
        geometry: {
          ...rectangle("draw:group:second", 1).geometry,
          bounds: { x: 180, y: 120, width: 100, height: 60 }
        }
      };
      const bounds = { x: 10, y: 20, width: 270, height: 160 };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [first, second]
      });

      scene.setSelection([first.id, second.id], {
        resizeBounds: bounds
      });

      const hits = descendants(foreground).filter(
        (candidate) =>
          candidate.dataset.selectionResizeHit === "true" &&
          candidate.dataset.resizeKind === "selection"
      );
      expect(hits.map((hit) => hit.dataset.resizeHandle).sort()).toEqual([
        "east",
        "north",
        "north-east",
        "north-west",
        "south",
        "south-east",
        "south-west",
        "west"
      ]);
      expect(
        descendants(foreground).find(
          (candidate) =>
            candidate.dataset.selectionResizeBoundary === "true"
        )?.dataset.resizeHover
      ).toBeUndefined();

      scene.setResizeHover({
        kind: "selection",
        bounds,
        handle: "south-east"
      });
      const restoredBounds = { x: 10, y: 20, width: 220, height: 120 };
      scene.setSelection([first.id, second.id], {
        resizeBounds: restoredBounds
      });
      const restoredBoundary = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionResizeBoundary === "true"
      );
      const restoredGlow = descendants(
        restoredBoundary ?? foreground
      ).find((candidate) => candidate.tagName === "polyline");
      expect(restoredGlow?.getAttribute("points")).toBe(
        "10,20 230,20 230,140 10,140 10,20"
      );
      expect(restoredBoundary?.dataset.resizeHover).toBeUndefined();
      expect(
        descendants(restoredBoundary ?? foreground).filter(
          (candidate) =>
            candidate.dataset.selectionResizeHit === "true" &&
            candidate.dataset.resizeKind === "selection"
        )
      ).toHaveLength(8);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the exact selection contour solid over a dashed shape", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const dashed = {
        ...rectangle("draw:dashed", 10),
        style: style({ fill: "#ffffff", dash: [8, 6] })
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [dashed]
      });
      scene.setSelection([dashed.id]);

      const paintedShape = descendants(foreground).find(
        (candidate) =>
          candidate.getAttribute("stroke-dasharray") === "8 6"
      );
      const contour = descendants(foreground).find(
        (candidate) => candidate.dataset.selectionContour === dashed.id
      );
      const halo = descendants(contour ?? foreground).find(
        (candidate) =>
          candidate.dataset.selectionContourHalo === "true"
      );
      const frame = descendants(halo ?? foreground).find(
        (candidate) => candidate.tagName === "rect"
      );

      expect(paintedShape).toBeDefined();
      expect(frame?.getAttribute("stroke")).toBe(
        "var(--interactive-accent)"
      );
      expect(frame?.getAttribute("stroke-dasharray")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps every direct-manipulation role distinct against the canvas", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const connector: ConnectorElement = {
        id: "draw:curve-controls",
        type: "connector",
        routing: "straight",
        plane: "foreground",
        zIndex: 0,
        style: style(),
        geometry: {
          kind: "connector",
          start: { point: { x: 0, y: 100 } },
          end: { point: { x: 200, y: 100 } },
          waypoints: [],
          curve: {
            kind: "multiscale",
            controls: [{ level: 1, index: 1, amplitude: 40 }]
          }
        }
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [connector]
      });
      scene.setSelection([connector.id]);

      const byRole = (role: string): FakeSvgElement | undefined =>
        descendants(foreground).find(
          (candidate) => candidate.dataset.selectionVertexRole === role
        );
      const endpoint = byRole("endpoint");
      const control = byRole("control");
      const subdivision = byRole("subdivision");

      expect(endpoint?.getAttribute("r")).toBe("5.5");
      expect(endpoint?.getAttribute("fill")).toBe(
        "var(--background-primary)"
      );
      expect(endpoint?.getAttribute("stroke")).toBe(
        "var(--interactive-accent)"
      );
      expect(control?.getAttribute("r")).toBe("5");
      expect(control?.getAttribute("fill")).toBe(
        "var(--interactive-accent)"
      );
      expect(control?.getAttribute("stroke")).toBe(
        "var(--text-on-accent, #ffffff)"
      );
      expect(control?.getAttribute("stroke-width")).toBe("2");
      expect(control?.getAttribute("filter")).toBe(
        "drop-shadow(0 0 1px rgba(0, 0, 0, 0.35))"
      );
      expect(subdivision?.getAttribute("r")).toBe("4");
      expect(subdivision?.getAttribute("fill")).toBe(
        "var(--background-primary)"
      );
      expect(subdivision?.getAttribute("stroke")).toBe(
        "var(--interactive-accent)"
      );
      for (const vertex of [endpoint, control, subdivision]) {
        expect(vertex?.getAttribute("stroke-width")).toBe("2");
      }
      for (const vertex of [endpoint, subdivision]) {
        expect(vertex?.getAttribute("filter")).toBeNull();
      }
      for (const vertex of [endpoint, control, subdivision]) {
        expect(vertex?.getAttribute("vector-effect")).toBe(
          "non-scaling-stroke"
        );
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("traces the canonical ellipse instead of its rectangular CanvasNode bounds", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const ellipse = {
        ...boundsShape("draw:selected-ellipse", 10, "foreground", "ellipse"),
        label: "Period",
        style: style({ fill: "#ffffff", dash: [8, 6] })
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [ellipse]
      });

      scene.setSelection([ellipse.id]);

      const contour = descendants(foreground).find(
        (candidate) => candidate.dataset.selectionContour === ellipse.id
      );
      const halo = descendants(contour ?? foreground).find(
        (candidate) => candidate.dataset.selectionContourHalo === "true"
      );
      const original = descendants(contour ?? foreground).find(
        (candidate) =>
          candidate.dataset.selectionContourOriginal === "true"
      );
      const primitive = descendants(halo ?? foreground).find(
        (candidate) => candidate.tagName === "ellipse"
      );
      const originalPrimitive = descendants(original ?? foreground).find(
        (candidate) => candidate.tagName === "ellipse"
      );
      expect(contour).toBeDefined();
      expect(primitive?.getAttribute("cx")).toBe("50");
      expect(primitive?.getAttribute("cy")).toBe("40");
      expect(primitive?.getAttribute("rx")).toBe("40");
      expect(primitive?.getAttribute("ry")).toBe("20");
      expect(primitive?.getAttribute("stroke")).toBe(
        "var(--interactive-accent)"
      );
      expect(primitive?.getAttribute("fill")).toBe("none");
      expect(primitive?.getAttribute("stroke-dasharray")).toBeNull();
      expect(originalPrimitive?.getAttribute("stroke")).toBe(
        "var(--text-normal)"
      );
      expect(originalPrimitive?.getAttribute("stroke-width")).toBe("2");
      expect(originalPrimitive?.getAttribute("stroke-dasharray")).toBe(
        "8 6"
      );
      expect(
        descendants(contour ?? foreground).some(
          (candidate) => candidate.dataset.drawingLabel !== undefined
        )
      ).toBe(false);
      expect(
        descendants(contour ?? foreground).some((candidate) =>
          ["rect", "polygon"].includes(candidate.tagName)
        )
      ).toBe(false);
      expect(
        descendants(contour ?? foreground).some(
          (candidate) =>
            candidate.dataset.selectionResizeBoundary === "true"
        )
      ).toBe(false);

      scene.setResizeHover({
        kind: "drawing",
        id: ellipse.id,
        handle: "east"
      });
      const resizeBoundary = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionResizeBoundary === "true"
      );
      const resizeGlow = descendants(resizeBoundary ?? foreground).find(
        (candidate) => candidate.tagName === "polyline"
      );
      expect(resizeBoundary?.getAttribute("opacity")).toBe("0");
      expect(resizeBoundary?.dataset.resizeHover).toBe("east");
      expect(resizeGlow?.getAttribute("stroke-width")).toBe("14");
      expect(
        resizeGlow?.getAttribute("points")?.split(" ").length
      ).toBeGreaterThan(40);

      scene.setResizeHover(null);
      expect(
        descendants(foreground).some(
          (candidate) =>
            candidate.dataset.selectionResizeBoundary === "true"
        )
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("outlines connector markers without scaling their geometry", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const connector: ConnectorElement = {
        id: "draw:selected-arrow",
        type: "connector",
        routing: "straight",
        plane: "foreground",
        zIndex: 0,
        style: style({
          strokeWidth: 2,
          markerStart: "dot",
          markerEnd: "arrow"
        }),
        geometry: {
          kind: "connector",
          start: { point: { x: 10, y: 20 } },
          end: { point: { x: 110, y: 20 } },
          waypoints: []
        }
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [connector]
      });
      scene.setScale(0.5);

      scene.setSelection([connector.id]);

      const contour = descendants(foreground).find(
        (candidate) => candidate.dataset.selectionContour === connector.id
      );
      const halo = descendants(contour ?? foreground).find(
        (candidate) =>
          candidate.dataset.selectionContourHalo === "true"
      );
      const original = descendants(contour ?? foreground).find(
        (candidate) =>
          candidate.dataset.selectionContourOriginal === "true"
      );
      const definitions = descendants(contour ?? foreground).find(
        (candidate) =>
          candidate.tagName === "defs" &&
          candidate.dataset.markerPrefix?.includes("-selection-") === true
      );
      const selectionPrefix = definitions?.dataset.markerPrefix ?? "";
      const arrow = descendants(definitions ?? foreground).find(
        (candidate) =>
          candidate.tagName === "marker" &&
          candidate.getAttribute("id") === `${selectionPrefix}-arrow`
      );
      const dot = descendants(definitions ?? foreground).find(
        (candidate) =>
          candidate.tagName === "marker" &&
          candidate.getAttribute("id") === `${selectionPrefix}-dot`
      );
      const arrowPath = arrow?.children.find(
        (candidate) => candidate.tagName === "path"
      );
      const dotCircle = dot?.children.find(
        (candidate) => candidate.tagName === "circle"
      );
      const haloPath = descendants(halo ?? foreground).find(
        (candidate) => candidate.tagName === "path"
      );
      const originalPath = descendants(original ?? foreground).find(
        (candidate) => candidate.tagName === "path"
      );

      expect(selectionPrefix).not.toBe("");
      expect(haloPath?.getAttribute("stroke-width")).toBe("4");
      expect(haloPath?.getAttribute("marker-start")).toBe(
        `url(#${selectionPrefix}-dot)`
      );
      expect(haloPath?.getAttribute("marker-end")).toBe(
        `url(#${selectionPrefix}-arrow)`
      );
      for (const marker of [arrow, dot]) {
        expect(marker?.getAttribute("markerUnits")).toBe("userSpaceOnUse");
        expect(marker?.getAttribute("overflow")).toBe("visible");
      }
      expect(arrow?.getAttribute("markerWidth")).toBe("14");
      expect(arrow?.getAttribute("markerHeight")).toBe("14");
      expect(arrowPath?.getAttribute("stroke-width")).toBe("3.029");
      expect(dot?.getAttribute("markerWidth")).toBe("10");
      expect(dot?.getAttribute("markerHeight")).toBe("10");
      expect(dotCircle?.getAttribute("r")).toBe("4.25");
      expect(originalPath?.getAttribute("stroke-width")).toBe("2");
      expect(originalPath?.getAttribute("marker-start")).not.toContain(
        "-selection-"
      );
      expect(originalPath?.getAttribute("marker-end")).not.toContain(
        "-selection-"
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps one canonical contour per drawing in a native group selection", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const ellipse = boundsShape(
        "draw:group-ellipse",
        10,
        "foreground",
        "ellipse"
      );
      const diamond = boundsShape(
        "draw:group-diamond",
        130,
        "foreground",
        "diamond"
      );
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [ellipse, diamond]
      });

      scene.setSelection([ellipse.id, diamond.id]);

      const contours = descendants(foreground).filter(
        (candidate) => candidate.dataset.selectionContour !== undefined
      );
      expect(contours.map((contour) => contour.dataset.selectionContour)).toEqual([
        ellipse.id,
        diamond.id
      ]);
      expect(
        descendants(contours[0] ?? foreground).some(
          (candidate) => candidate.tagName === "ellipse"
        )
      ).toBe(true);
      expect(
        descendants(contours[1] ?? foreground).some(
          (candidate) => candidate.tagName === "polygon"
        )
      ).toBe(true);
      contours[0]?.setBoundingClientRect({
        x: 40,
        y: 60,
        left: 40,
        top: 60,
        right: 140,
        bottom: 140,
        width: 100,
        height: 80
      });
      contours[1]?.setBoundingClientRect({
        x: 180,
        y: 20,
        left: 180,
        top: 20,
        right: 260,
        bottom: 120,
        width: 80,
        height: 100
      });
      expect(scene.getSelectionClientRect()).toMatchObject({
        x: 40,
        y: 20,
        left: 40,
        top: 20,
        right: 260,
        bottom: 140,
        width: 220,
        height: 120
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("exposes the client rect of the one rendered selection adorner", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const background = new FakeSvgElement("svg");
      const foreground = new FakeSvgElement("svg");
      const scene = new SvgScene({
        background: background as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [rectangle("draw:selected", 10)]
      });
      expect(scene.getSelectionClientRect()).toBeNull();

      scene.setSelection(["draw:selected"]);
      const contour = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionContour === "draw:selected"
      );
      expect(contour).toBeDefined();
      const adorner = descendants(foreground).find(
        (candidate) => candidate.dataset.selectionAdorner !== undefined
      );
      if (adorner === undefined) {
        throw new Error("selection adorner was not rendered");
      }
      const bounds = {
        x: 120,
        y: 80,
        left: 120,
        top: 80,
        right: 320,
        bottom: 220,
        width: 200,
        height: 140
      };
      contour?.setBoundingClientRect(bounds);
      expect(scene.getSelectionClientRect()).toMatchObject(bounds);
      expect(
        adorner.children.some(
          (candidate) => candidate.dataset.selectionHandle !== undefined
        )
      ).toBe(false);
      const selectionAnchor = adorner.children.find(
        (candidate) => candidate.dataset.selectionAnchor === "true"
      );
      expect(selectionAnchor?.getAttribute("stroke")).toBe("none");
      expect(selectionAnchor?.getAttribute("fill")).toBe("transparent");
      expect(selectionAnchor?.getAttribute("opacity")).toBeNull();

      scene.setSelection([]);
      expect(scene.getSelectionClientRect()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("projects and temporarily hides the canonical inline label", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const foreground = new FakeSvgElement("svg");
      const element = {
        ...rectangle("draw:inline-label", 10),
        label: "Period",
        labelPosition: { x: 0.25, y: 0.5 },
        geometry: {
          ...rectangle("draw:inline-label", 10).geometry,
          rotation: 90
        }
      };
      const scene = new SvgScene({
        background: new FakeSvgElement("svg") as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setDocument({
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [element]
      });
      const group = descendants(foreground).find(
        (candidate) => candidate.dataset.drawingId === element.id
      );
      const label = descendants(group ?? foreground).find(
        (candidate) => candidate.dataset.drawingLabel === "true"
      );
      if (group === undefined || label === undefined) {
        throw new Error("inline label DOM was not rendered");
      }
      group.setScreenCTM({ a: 2, b: 0, c: 0, d: 2, e: 100, f: 50 });

      expect(scene.getLabelClientPlacement(element.id)).toEqual({
        point: { x: 200, y: 90 },
        scale: 2
      });
      label.setBBox({ x: 5, y: 31, width: 52, height: 18 });
      expect(scene.getLabelPaintInsets(element.id)).toEqual({
        left: 26.6,
        right: 28.6,
        top: 10.6,
        bottom: 10.6
      });
      scene.setLabelEditing(element.id);
      expect(label.getAttribute("visibility")).toBe("hidden");
      scene.setLabelEditing(null);
      expect(label.getAttribute("visibility")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders independent hover boundaries for drawings and group selection", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const background = new FakeSvgElement("svg");
      const foreground = new FakeSvgElement("svg");
      const ellipse = createBoundsShapeElement(
        {
          id: "draw:hover-without-selection",
          plane: "foreground",
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE
        },
        "ellipse",
        { x: 20, y: 30, width: 100, height: 80 }
      );
      const scene = new SvgScene({
        background: background as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement
      });
      scene.setWorkspace({
        document: { schema: CURRENT_DRAWING_SCHEMA, elements: [ellipse] },
        nativeNodes: [
          {
            id: "native:hover",
            bounds: { x: 200, y: 100, width: 120, height: 80 }
          }
        ],
        nativeEdges: []
      });

      scene.setResizeHover({
        kind: "drawing",
        id: ellipse.id,
        handle: "east"
      });
      expect(
        descendants(foreground).some(
          (candidate) => candidate.dataset.selectionContour !== undefined
        )
      ).toBe(false);
      let boundary = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionResizeBoundary === "true"
      );
      expect(boundary?.dataset.resizeHover).toBe("east");

      scene.setResizeHover({
        kind: "selection",
        bounds: { x: 10, y: 20, width: 140, height: 90 },
        handle: "south-east"
      });
      boundary = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionResizeBoundary === "true"
      );
      let glow = descendants(boundary ?? foreground).find(
        (candidate) => candidate.tagName === "polyline"
      );
      expect(glow?.getAttribute("points")).toBe(
        "10,20 150,20 150,110 10,110 10,20"
      );

      scene.setResizeHover({
        kind: "selection",
        bounds: { x: 10, y: 20, width: 220, height: 150 },
        handle: "south-east"
      });
      boundary = descendants(foreground).find(
        (candidate) =>
          candidate.dataset.selectionResizeBoundary === "true"
      );
      glow = descendants(boundary ?? foreground).find(
        (candidate) => candidate.tagName === "polyline"
      );
      expect(glow?.getAttribute("points")).toBe(
        "10,20 230,20 230,170 10,170 10,20"
      );
      scene.setResizeHover(null);
      expect(
        descendants(foreground).some(
          (candidate) =>
            candidate.dataset.selectionResizeBoundary === "true"
        )
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders persisted local geometry in a native-card mount while selection stays global", () => {
    vi.stubGlobal("document", {
      createElementNS: (_namespace: string, tagName: string) =>
        new FakeSvgElement(tagName)
    });
    try {
      const background = new FakeSvgElement("svg");
      const foreground = new FakeSvgElement("svg");
      const native = new FakeSvgElement("svg");
      const release = vi.fn();
      const contained = {
        ...rectangle("draw:contained", 20),
        container: { kind: "native" as const, id: "native:card" }
      };
      const scene = new SvgScene({
        background: background as unknown as SVGSVGElement,
        foreground: foreground as unknown as SVGSVGElement,
        acquireNativeContainer: () => ({
          parent: native as unknown as SVGSVGElement,
          release
        })
      });
      scene.setWorkspace({
        document: { schema: CURRENT_DRAWING_SCHEMA, elements: [contained] },
        nativeNodes: [
          {
            id: "native:card",
            bounds: { x: 100, y: 200, width: 240, height: 160 }
          }
        ],
        nativeEdges: []
      });

      expect(
        descendants(native).find(
          (candidate) => candidate.dataset.drawingId === contained.id
        )
      ).toBeDefined();
      expect(
        descendants(foreground).find(
          (candidate) => candidate.dataset.drawingId === contained.id
        )
      ).toBeUndefined();
      const localRect = descendants(native).find(
        (candidate) => candidate.tagName === "rect" && candidate.getAttribute("x") === "20"
      );
      expect(localRect?.getAttribute("y")).toBe("20");

      scene.setSelection([contained.id]);
      expect(
        descendants(foreground).find(
          (candidate) => candidate.dataset.selectionAdorner !== undefined
        )
      ).toBeDefined();

      scene.setWorkspace({
        document: { schema: CURRENT_DRAWING_SCHEMA, elements: [] },
        nativeNodes: [],
        nativeEdges: []
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("freehand SVG path", () => {
  it("closes a smooth outline and renders a pressure-aware pen", () => {
    expect(
      outlineToSvgPath([
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10]
      ])
    ).toMatch(/^M .* Q .* T .* Z$/);

    const stroke: StrokeElement = {
      id: "draw:pen",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: style({ strokeWidth: 4 }),
      geometry: {
        kind: "stroke",
        points: [
          { x: 0, y: 0, pressure: 0.2 },
          { x: 20, y: 10, pressure: 0.8 }
        ]
      }
    };

    expect(strokeToSvgPath(stroke)).toMatch(/^M .* Z$/);
  });

  it("renders a stroke label from the same general element contract", () => {
    const stroke: StrokeElement = {
      id: "draw:labelled-stroke",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: style({ strokeWidth: 4 }),
      label: "Trace",
      geometry: {
        kind: "stroke",
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 10 }
        ]
      }
    };

    const svg = renderDrawingToSvg(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [stroke] },
      { padding: 0 }
    );

    expect(svg).toContain(">Trace</text>");
    expect(svg).toContain('x="10" y="5"');
  });

  it("renders a bounds-shape label at its normalized position", () => {
    const element = {
      ...rectangle("draw:positioned-label", 0),
      label: "Frame",
      labelPosition: { x: 0.25, y: 0.75 }
    };

    const svg = renderDrawingToSvg(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [element] },
      { padding: 0 }
    );

    expect(svg).toContain('x="20" y="50"');
    expect(svg).toContain(">Frame</text>");
  });
});

describe("bounds-shape SVG silhouettes", () => {
  for (const shape of HUMAN_BOUNDS_SHAPES) {
    it(`renders ${shape} identically through the DOM scene and SVG export`, () => {
      const element = boundsShape(`draw:${shape}`, 10, "foreground", shape);
      const expected = EXPECTED_SHAPE_PRIMITIVES[shape];
      const svg = renderDrawingToSvg(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [element]
        },
        { padding: 0 }
      );
      const dom = renderShapeDomPrimitives(element);

      expect(dom.map((primitive) => primitive.tagName)).toEqual(
        expected.map((primitive) => primitive.tag)
      );
      for (const [index, primitive] of expected.entries()) {
        const domPrimitive = dom[index];
        expect(domPrimitive).toBeDefined();
        const attributePrefix = Object.entries(primitive.attributes)
          .map(([name, value]) => `${name}="${value}"`)
          .join(" ");
        expect(svg).toContain(`<${primitive.tag} ${attributePrefix}`);
        for (const [name, value] of Object.entries(primitive.attributes)) {
          expect(
            domPrimitive === undefined
              ? null
              : serializedDomAttribute(domPrimitive, name)
          ).toBe(value);
        }
      }
    });
  }

  it("renders any requested number of concentric ellipse rings", () => {
    const ellipse = createBoundsShapeElement(
      {
        id: "draw:ring",
        plane: "foreground",
        zIndex: 0,
        style: style({ fill: "#ffffff" })
      },
      "ellipse",
      { x: 10, y: 20, width: 80, height: 40 }
    );
    const ring = {
      ...ellipse,
      geometry: { ...ellipse.geometry, innerRadius: 0.5, rings: 3 }
    };
    const expectedPath =
      "M 90 40 A 40 20 0 1 0 10 40 A 40 20 0 1 0 90 40 " +
      "M 70 40 A 20 10 0 1 1 30 40 A 20 10 0 1 1 70 40 Z";
    const svg = renderDrawingToSvg(
      { schema: CURRENT_DRAWING_SCHEMA, elements: [ring] },
      { padding: 0 }
    );
    const dom = renderShapeDomPrimitives(ring);

    expect(dom).toHaveLength(3);
    expect(dom[0]?.tagName).toBe("path");
    expect(dom[0]?.getAttribute("d")).toBe(expectedPath);
    expect(dom[0]?.getAttribute("fill-rule")).toBe("evenodd");
    expect(dom.slice(1).map((primitive) => primitive.tagName)).toEqual([
      "ellipse",
      "ellipse"
    ]);
    expect(Number(dom[1]?.getAttribute("rx"))).toBeCloseTo(100 / 3);
    expect(Number(dom[2]?.getAttribute("rx"))).toBeCloseTo(80 / 3);
    expect(svg).toContain(
      `<path d="${expectedPath}" fill-rule="evenodd"`
    );
  });

  it("renders a cylinder as one exact closed silhouette and one cap seam", () => {
    const element = boundsShape(
      "draw:cylinder-seam",
      10,
      "foreground",
      "cylinder"
    );
    const svg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [element]
      },
      { padding: 0 }
    );
    const elementMarkup =
      /data-drawing-id="draw:cylinder-seam"[^>]*>(.*?)<\/g><\/g>/u.exec(
        svg
      )?.[1] ?? "";

    expect(elementMarkup.match(/<path\b/gu)).toHaveLength(2);
    expect(elementMarkup.match(/<ellipse\b/gu)).toBeNull();
    expect(elementMarkup).toContain(
      'd="M 10 25 A 40 5 0 0 1 90 25 L 90 55 A 40 5 0 0 1 10 55 Z"'
    );
    expect(elementMarkup).toContain(
      '<path d="M 10 25 A 40 5 0 0 0 90 25"'
    );
  });

  it("renders a cycle as two opposing canonical arcs with arrow heads", () => {
    const element = {
      ...boundsShape("draw:cycle-arrows", 10, "foreground", "cycle"),
      style: style({
        fill: "#ffffff",
        markerStart: "dot",
        markerEnd: "none"
      })
    };
    const svg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [element]
      },
      { padding: 0 }
    );
    const dom = renderShapeDomPrimitives(element);

    expect(dom).toHaveLength(2);
    expect(
      dom.every((primitive) =>
        /^url\(#canvas-drawing-\d+-foreground-arrow\)$/u.test(
          primitive.getAttribute("marker-end") ?? ""
        )
      )
    ).toBe(true);
    expect(
      dom.map((primitive) => primitive.getAttribute("marker-start"))
    ).toEqual([null, null]);
    expect(dom.map((primitive) => primitive.getAttribute("fill"))).toEqual([
      "none",
      "none"
    ]);
    const elementMarkup =
      /data-drawing-id="draw:cycle-arrows"[^>]*>(.*?)<\/g><\/g>/u.exec(
        svg
      )?.[1] ?? "";
    expect(elementMarkup.match(/<path\b/gu)).toHaveLength(2);
    expect(elementMarkup.match(/marker-end=/gu)).toHaveLength(2);
    expect(elementMarkup).not.toContain("marker-start=");
    expect(elementMarkup).toContain('fill="none"');
  });

  it("renders axis ticks, a regular wave, an exact arc and both brace styles", () => {
    const base = (id: string, zIndex: number) => ({
      id,
      plane: "foreground" as const,
      zIndex,
      style: style()
    });
    const axis = createBoundsShapeElement(
      base("draw:axis", 0),
      "axis",
      { x: 0, y: 0, width: 120, height: 80 }
    );
    const wave = createBoundsShapeElement(
      base("draw:wave", 1),
      "wave",
      { x: 160, y: 0, width: 240, height: 80 }
    );
    const arc = createBoundsShapeElement(
      base("draw:arc", 2),
      "arc",
      { x: 440, y: 0, width: 120, height: 80 }
    );
    const brace = createBoundsShapeElement(
      base("draw:brace", 3),
      "brace",
      { x: 0, y: 140, width: 240, height: 48 }
    );
    const svg = renderDrawingToSvg({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        { ...axis, geometry: { ...axis.geometry, tickStep: 20 } },
        {
          ...wave,
          geometry: {
            ...wave.geometry,
            cycles: 4,
            phase: 30,
            details: [
              { amplitude: 0.3, shift: 40 },
              { amplitude: 0.12, shift: -25 },
              { amplitude: 0, shift: 0 }
            ]
          }
        },
        {
          ...arc,
          geometry: {
            ...arc.geometry,
            startAngle: 0,
            sweepAngle: 270
          }
        },
        brace,
        {
          ...brace,
          id: "draw:bracket",
          zIndex: 4,
          geometry: {
            ...brace.geometry,
            bounds: { x: 280, y: 140, width: 240, height: 48 },
            variant: "square"
          }
        }
      ]
    });

    expect(svg.match(/<line /gu)?.length).toBeGreaterThan(4);
    expect(svg).toContain("A 60 40 0 1 1");
    expect(svg.match(/ C /gu)?.length).toBeGreaterThan(64);
    expect(svg).toContain("draw:wave");
    expect(svg).toContain("draw:brace");
    expect(svg).toContain("draw:bracket");
  });
});

describe("bounded SVG export", () => {
  it("uses painted pressure outlines and bounds-shape strokes for zero-padding auto bounds", () => {
    const pressureStroke: StrokeElement = {
      id: "draw:pressure",
      type: "stroke",
      brush: "pen",
      plane: "foreground",
      zIndex: 0,
      style: style({ strokeWidth: 20 }),
      geometry: {
        kind: "stroke",
        points: [
          { x: 0, y: 0, pressure: 1 },
          { x: 100, y: 0, pressure: 1 }
        ]
      }
    };
    const strokeSvg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [pressureStroke]
      },
      { padding: 0 }
    );
    const [strokeX, strokeY, strokeWidth, strokeHeight] =
      parseViewBox(strokeSvg);
    expect(strokeX).toBeLessThan(-15);
    expect(strokeY).toBeLessThanOrEqual(-15.5);
    expect(strokeX + strokeWidth).toBeGreaterThan(109);
    expect(strokeY + strokeHeight).toBeGreaterThanOrEqual(15.5);

    const strokedRectangle: ShapeElement = {
      ...rectangle("draw:stroked-bounds", 10),
      style: style({ fill: "#ffffff", strokeWidth: 10 })
    };
    expect(
      renderDrawingToSvg(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [strokedRectangle]
        },
        { padding: 0 }
      )
    ).toContain('viewBox="5 15 90 50"');
  });

  it.each(CLOSED_HUMAN_BOUNDS_SHAPES)(
    "keeps the full painted %s silhouette inside zero-padding bounds",
    (shape) => {
      const element = {
        ...boundsShape(`draw:${shape}:bounds`, 10, "foreground", shape),
        style: style({
          fill: "#ffffff",
          strokeWidth: 10,
          lineJoin: "round"
        })
      };
      const svg = renderDrawingToSvg(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [element]
        },
        { padding: 0 }
      );

      expect(parseViewBox(svg)).toEqual([5, 15, 90, 50]);
    }
  );

  it("includes marker heads in zero-padding auto bounds", () => {
    const connector: ConnectorElement = {
      id: "draw:arrow",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 0,
      style: style({ strokeWidth: 4, markerEnd: "arrow" }),
      geometry: {
        kind: "connector",
        start: { point: { x: 0, y: 0 } },
        end: { point: { x: 100, y: 0 } },
        waypoints: []
      }
    };
    const svg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [connector]
      },
      { padding: 0 }
    );

    expect(svg).toContain('viewBox="-2 -14 104.8 28"');
  });

  it("renders a multiscale connector as joined cubic SVG segments", () => {
    const connector: ConnectorElement = {
      id: "draw:arc",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 0,
      style: style(),
      geometry: {
        kind: "connector",
        start: { point: { x: 0, y: 100 } },
        end: { point: { x: 200, y: 100 } },
        waypoints: [],
        curve: {
          kind: "multiscale",
          controls: [{ level: 1, index: 1, amplitude: 40 }]
        }
      }
    };
    const svg = renderDrawingToSvg({
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [connector]
    });

    expect(svg).toContain(
      'd="M 0 100 C 33.333 100 66.667 140 100 140 C 133.333 140 166.667 100 200 100"'
    );
    expect(svg).not.toContain("<polyline");
  });

  it("includes ordinary and computed measurement labels in auto bounds", () => {
    const labelledShape: BoundsShapeElement = {
      ...rectangle("draw:labelled", 0),
      label: "research",
      style: style({ fontSize: 20 }),
      geometry: {
        ...rectangle("draw:labelled", 0).geometry,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        rotation: 0
      }
    };
    const [shapeX, , shapeWidth] = parseViewBox(
      renderDrawingToSvg(
        {
          schema: CURRENT_DRAWING_SCHEMA,
          elements: [labelledShape]
        },
        { padding: 0 }
      )
    );
    expect(shapeX).toBeLessThan(-75);
    expect(shapeX + shapeWidth).toBeGreaterThan(85);

    const dimension: DimensionElement = {
      id: "draw:computed-dimension",
      type: "dimension",
      plane: "foreground",
      zIndex: 0,
      style: style(),
      geometry: {
        kind: "dimension",
        start: { point: { x: 0, y: 0 } },
        end: { point: { x: 20, y: 0 } },
        offset: 0
      },
      unit: "mm",
      scale: 1,
      precision: 1
    };
    const dimensionSvg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [dimension]
      },
      { padding: 0 }
    );
    expect(dimensionSvg).toContain("20.0 mm");
    expect(dimensionSvg).toContain(
      'viewBox="-47.6 -13.6 115.2 27.2"'
    );

    const angle: AngleElement = {
      id: "draw:computed-angle",
      type: "angle",
      plane: "foreground",
      zIndex: 0,
      style: style(),
      geometry: {
        kind: "angle",
        vertex: { point: { x: 0, y: 0 } },
        start: { point: { x: 10, y: 0 } },
        end: { point: { x: 0, y: 10 } },
        radius: 5
      },
      unit: "degrees",
      precision: 1
    };
    const angleSvg = renderDrawingToSvg(
      {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [angle]
      },
      { padding: 0 }
    );
    const [angleX, angleY, angleWidth, angleHeight] =
      parseViewBox(angleSvg);
    expect(angleSvg).toContain("90.0°");
    expect(angleX).toBeLessThan(-30);
    expect(angleY).toBeLessThan(-2);
    expect(angleX + angleWidth).toBeGreaterThan(53);
    expect(angleY + angleHeight).toBeGreaterThan(25);
  });

  it("keeps plane order, marker opacity, labels, axes and dimensions", () => {
    const marker: StrokeElement = {
      id: "draw:marker",
      type: "stroke",
      brush: "marker",
      plane: "foreground",
      zIndex: 1,
      style: style({
        stroke: "#ffd84d",
        strokeWidth: 18,
        opacity: 0.35
      }),
      geometry: {
        kind: "stroke",
        points: [
          { x: 10, y: 10 },
          { x: 80, y: 10 }
        ]
      }
    };
    const axis: ShapeElement = {
      id: "draw:axis",
      type: "shape",
      shape: "axis",
      plane: "background",
      zIndex: 2,
      style: style(),
      label: "x < y & z",
      geometry: {
        kind: "shape",
        bounds: { x: 0, y: 0, width: 100, height: 80 },
        rotation: 0,
        tickStep: 20
      }
    };
    const dimension: DimensionElement = {
      id: "draw:dimension",
      type: "dimension",
      plane: "foreground",
      zIndex: 3,
      style: style(),
      geometry: {
        kind: "dimension",
        start: { point: { x: 0, y: 100 } },
        end: { point: { x: 25, y: 100 } },
        offset: -15
      },
      unit: "mm",
      scale: 2,
      precision: 1
    };
    const angle: AngleElement = {
      id: "draw:angle",
      type: "angle",
      plane: "foreground",
      zIndex: 4,
      style: style(),
      geometry: {
        kind: "angle",
        vertex: { point: { x: 150, y: 100 } },
        start: { point: { x: 190, y: 100 } },
        end: { point: { x: 150, y: 140 } },
        radius: 24
      },
      unit: "degrees",
      precision: 1
    };
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        rectangle("draw:background", 5, "background"),
        marker,
        axis,
        dimension,
        angle
      ]
    };

    const svg = renderDrawingToSvg(document, { padding: 0 });
    expect(svg).toContain('data-plane="background"');
    expect(svg).toContain('data-drawing-id="draw:marker"');
    expect(svg).toContain('opacity="0.35"');
    expect(svg).toContain("x &lt; y &amp; z");
    expect(svg).toContain("50.0 mm");
    expect(svg).toContain("90.0°");
    expect(svg).toContain('data-drawing-id="draw:angle"');
    expect(svg).toContain('marker-end="url(#canvas-drawing-export-arrow)"');
    expect(svg.indexOf("draw:background")).toBeLessThan(
      svg.indexOf("draw:marker")
    );
  });

  it("does not serialize elements outside a requested world rectangle", () => {
    const document: DrawingDocument = {
      schema: CURRENT_DRAWING_SCHEMA,
      elements: [
        rectangle("draw:inside", 10),
        rectangle("draw:outside", 1_000)
      ]
    };

    const svg = renderDrawingToSvg(document, {
      bounds: { x: 0, y: 0, width: 200, height: 200 },
      padding: 0
    });
    expect(svg).toContain("draw:inside");
    expect(svg).not.toContain("draw:outside");
    expect(svg).toContain('viewBox="0 0 200 200"');
  });

  it("resolves native bindings before rendering a workspace", () => {
    const workspace: DrawingWorkspace = {
      document: {
        schema: CURRENT_DRAWING_SCHEMA,
        elements: [
          {
            id: "draw:bound",
            type: "connector",
            routing: "straight",
            plane: "foreground",
            zIndex: 0,
            style: style(),
            geometry: {
              kind: "connector",
              start: {
                point: { x: 0, y: 0 },
                binding: {
                  target: { kind: "native", id: "native:note" },
                  anchor: "right"
                }
              },
              end: { point: { x: 300, y: 80 } },
              waypoints: []
            }
          }
        ]
      },
      nativeNodes: [
        {
          id: "native:note",
          bounds: { x: 100, y: 50, width: 80, height: 60 }
        }
      ],
      nativeEdges: []
    };

    expect(renderWorkspaceToSvg(workspace, { padding: 0 })).toContain(
      'd="M 180 80 L 300 80"'
    );
  });

  it("clips contained drawings to their native card in workspace exports", () => {
    const contained = {
      ...rectangle("draw:contained", 80),
      container: { kind: "native" as const, id: "native:card" }
    };
    const svg = renderWorkspaceToSvg(
      {
        document: { schema: CURRENT_DRAWING_SCHEMA, elements: [contained] },
        nativeNodes: [
          {
            id: "native:card",
            bounds: { x: 100, y: 100, width: 100, height: 80 }
          }
        ],
        nativeEdges: []
      },
      { padding: 0 }
    );

    expect(svg).toContain(
      '<clipPath id="canvas-drawing-export-container-1" clipPathUnits="userSpaceOnUse"><rect x="100" y="100" width="100" height="80"/></clipPath>'
    );
    expect(svg).toContain(
      'data-drawing-container="native:card" clip-path="url(#canvas-drawing-export-container-1)"'
    );
    const [x, y, width, height] = parseViewBox(svg);
    expect(x).toBeGreaterThanOrEqual(100);
    expect(y).toBeGreaterThanOrEqual(100);
    expect(x + width).toBeLessThanOrEqual(200);
    expect(y + height).toBeLessThanOrEqual(180);
  });
});
