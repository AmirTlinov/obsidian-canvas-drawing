import { describe, expect, it } from "vitest";

import {
  applyTransaction,
  createEmptyWorkspace,
  getWorkspaceRevision,
  resolveWorkspaceBindings
} from "../../src/core/index";
import {
  SCIENTIFIC_STYLE_PRESETS,
  technicalComponentTemplate,
  calibratedScaleTemplate,
  coordinateAxesTemplate,
  researchModelTemplate,
  scientificStyle
} from "../../src/scientific/index";

import type {
  DrawingOperation,
  DrawingWorkspace
} from "../../src/core/index";

const idFactory = (prefix: string) => (role: string): string =>
  `${prefix}:${role}`;

const apply = (
  operations: readonly DrawingOperation[]
): DrawingWorkspace => {
  const workspace = createEmptyWorkspace();
  return applyTransaction(workspace, {
    baseRevision: getWorkspaceRevision(workspace),
    transactionId: "scientific-template-test",
    operations
  }).workspace;
};

describe("scientific style presets", () => {
  it("provide immutable named styles and safe reusable copies", () => {
    expect(Object.keys(SCIENTIFIC_STYLE_PRESETS).sort()).toEqual([
      "annotation",
      "construction",
      "highlight",
      "technical"
    ]);
    expect(Object.isFrozen(SCIENTIFIC_STYLE_PRESETS.highlight)).toBe(true);
    expect(Object.isFrozen(SCIENTIFIC_STYLE_PRESETS.construction.dash)).toBe(
      true
    );

    const first = scientificStyle("construction");
    const second = scientificStyle("construction");
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.dash).not.toBe(second.dash);
  });
});

describe("scientific templates", () => {
  it("builds a deterministic, valid technical component", () => {
    const options = {
      origin: { x: 100, y: 200 },
      idFactory: idFactory("component"),
      width: 300,
      height: 160,
      label: "Sensor module",
      unit: "mm",
      displayUnitsPerWorldUnit: 0.5,
      precision: 1
    };
    const first = technicalComponentTemplate(options);
    const second = technicalComponentTemplate(options);
    expect(first).toEqual(second);
    expect(first).toHaveLength(7);

    const workspace = apply(first);
    expect(workspace.document.elements).toHaveLength(7);
    const body = workspace.document.elements.find(
      (element) => element.id === "component:component"
    );
    expect(body).toMatchObject({
      type: "shape",
      label: "Sensor module",
      geometry: {
        bounds: { x: 100, y: 200, width: 300, height: 160 }
      }
    });
    const dimensions = workspace.document.elements.filter(
      (element) => element.type === "dimension"
    );
    expect(dimensions).toHaveLength(2);
    expect(dimensions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ unit: "mm", scale: 0.5, precision: 1 })
      ])
    );
  });

  it("builds a bound hypothesis-evidence-mechanism chain", () => {
    const operations = researchModelTemplate({
      origin: { x: 0, y: 0 },
      idFactory: idFactory("research"),
      hypothesis: "H1",
      evidence: "Observed result",
      mechanism: "Candidate mechanism"
    });
    expect(operations).toEqual(
      researchModelTemplate({
        origin: { x: 0, y: 0 },
        idFactory: idFactory("research"),
        hypothesis: "H1",
        evidence: "Observed result",
        mechanism: "Candidate mechanism"
      })
    );

    const workspace = apply(operations);
    expect(workspace.document.elements).toHaveLength(5);
    const resolved = resolveWorkspaceBindings(workspace);
    const firstRelation = resolved.elements.find(
      (element) => element.id === "research:relation-tests"
    );
    expect(firstRelation).toMatchObject({
      type: "connector",
      label: "tests",
      geometry: {
        start: { point: { x: 220, y: 55 } },
        end: { point: { x: 320, y: 55 } }
      }
    });
  });

  it("builds positive-y-up axes with bounded construction grid", () => {
    const operations = coordinateAxesTemplate({
      origin: { x: 50, y: 400 },
      idFactory: idFactory("plot"),
      width: 120,
      height: 80,
      gridSpacing: 40
    });
    expect(operations).toEqual(
      coordinateAxesTemplate({
        origin: { x: 50, y: 400 },
        idFactory: idFactory("plot"),
        width: 120,
        height: 80,
        gridSpacing: 40
      })
    );
    expect(operations).toHaveLength(4);

    const workspace = apply(operations);
    const axes = workspace.document.elements.find(
      (element) => element.id === "plot:axes"
    );
    expect(axes).toMatchObject({
      type: "shape",
      shape: "axis",
      geometry: {
        bounds: { x: 50, y: 320, width: 120, height: 80 }
      }
    });
  });

  it("builds an alternating calibrated scale bar and dimension", () => {
    const operations = calibratedScaleTemplate({
      origin: { x: 20, y: 100 },
      idFactory: idFactory("scale"),
      worldLength: 200,
      segments: 4,
      barHeight: 12,
      displayUnitsPerWorldUnit: 2,
      unit: "µm",
      precision: 2
    });
    expect(operations).toEqual(
      calibratedScaleTemplate({
        origin: { x: 20, y: 100 },
        idFactory: idFactory("scale"),
        worldLength: 200,
        segments: 4,
        barHeight: 12,
        displayUnitsPerWorldUnit: 2,
        unit: "µm",
        precision: 2
      })
    );
    expect(operations).toHaveLength(5);

    const workspace = apply(operations);
    const segments = workspace.document.elements.filter(
      (element) => element.type === "shape"
    );
    expect(segments).toHaveLength(4);
    expect(segments.map((element) => element.style.fill)).toEqual([
      "#1f3a5f",
      "#ffffff",
      "#1f3a5f",
      "#ffffff"
    ]);
    const dimension = workspace.document.elements.find(
      (element) => element.id === "scale:scale-dimension"
    );
    expect(dimension).toMatchObject({
      type: "dimension",
      unit: "µm",
      scale: 2,
      precision: 2,
      geometry: {
        start: { point: { x: 20, y: 100 } },
        end: { point: { x: 220, y: 100 } }
      }
    });
  });

  it("rejects unbounded or degenerate template requests before operations", () => {
    expect(() =>
      coordinateAxesTemplate({
        origin: { x: 0, y: 0 },
        idFactory: idFactory("invalid"),
        width: 1_000,
        height: 100,
        gridSpacing: 1
      })
    ).toThrow(/200 construction lines/u);
    expect(() =>
      calibratedScaleTemplate({
        origin: { x: 0, y: 0 },
        idFactory: idFactory("invalid"),
        segments: 0
      })
    ).toThrow(/segments/u);
  });
});
