import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import type {
  DrawingOperation,
  OrdinaryBoundsShapeElement
} from "../../src/core";
import {
  DEFAULT_ELEMENT_STYLE,
  createBoundsShapeElement
} from "../../src/core";
import { SelectionInspector } from "../../src/view/selection-inspector";
import {
  angle,
  dimension,
  shape,
  workspace
} from "../core/fixtures";
import {
  FakeDocument,
  FakeElement,
  FakeInputElement,
  FakeSelectElement,
  asElement,
  asParent
} from "./fake-dom";

describe("SelectionInspector measurement fields", () => {
  beforeEach(() => {
    vi.stubGlobal("document", new FakeDocument());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows calibrated dimension fields and emits one absolute operation", () => {
    const harness = createInspector();
    const element = {
      ...dimension("draw:length"),
      unit: "mm",
      scale: 0.0025,
      precision: 2
    };
    harness.inspector.update(workspace([element]), [element.id], false);

    const unit = input(harness.inspector, "Unit");
    const angleUnit = select(harness.inspector, "Angle unit");
    const scale = input(harness.inspector, "Scale");
    const precision = input(harness.inspector, "Precision");
    expect(unit.parentElement?.hidden).toBe(false);
    expect(angleUnit.parentElement?.hidden).toBe(true);
    expect(scale.parentElement?.hidden).toBe(false);
    expect(precision.parentElement?.hidden).toBe(false);
    expect(unit.value).toBe("mm");
    expect(scale.value).toBe("0.0025");
    expect(precision.value).toBe("2");

    unit.value = "m";
    precision.value = "3";
    precision.dispatchEvent(new Event("change"));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_measurement",
          id: element.id,
          measurement: {
            kind: "dimension",
            unit: "m",
            scale: 0.0025,
            precision: 3
          }
        }
      ]
    ]);
  });

  it("shows only angle unit and precision for an angle", () => {
    const harness = createInspector();
    const element = angle("draw:angle");
    harness.inspector.update(workspace([element]), [element.id], false);

    const unit = input(harness.inspector, "Unit");
    const angleUnit = select(harness.inspector, "Angle unit");
    const scale = input(harness.inspector, "Scale");
    const precision = input(harness.inspector, "Precision");
    expect(unit.parentElement?.hidden).toBe(true);
    expect(angleUnit.parentElement?.hidden).toBe(false);
    expect(scale.parentElement?.hidden).toBe(true);
    expect(precision.parentElement?.hidden).toBe(false);
    expect(angleUnit.value).toBe("degrees");

    angleUnit.value = "radians";
    precision.value = "4";
    angleUnit.dispatchEvent(new Event("change"));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_measurement",
          id: element.id,
          measurement: {
            kind: "angle",
            unit: "radians",
            precision: 4
          }
        }
      ]
    ]);
  });

  it("leaves appearance to the toolbar so no property has two homes", () => {
    const harness = createInspector();
    const element = shape("draw:shape", 0, 0);
    harness.inspector.update(workspace([element]), [element.id], false);

    const labels = asElement(harness.inspector.element)
      .querySelectorAll("input, select")
      .map((control) => control.getAttribute("aria-label"));

    expect(labels).not.toContain("Stroke");
    expect(labels).not.toContain("Stroke width");
    expect(labels).not.toContain("Line style");
    expect(labels).not.toContain("Plane");
    expect(labels).toContain("Label");
    expect(labels).toContain("X");
  });

  it("edits rotated shape geometry in its stable local bounds", () => {
    const harness = createInspector();
    const base = shape("draw:rotated", 10, 20, 100, 50);
    const element = {
      ...base,
      geometry: { ...base.geometry, rotation: 90 }
    };
    harness.inspector.update(workspace([element]), [element.id], false);

    expect(input(harness.inspector, "X").value).toBe("10");
    expect(input(harness.inspector, "Y").value).toBe("20");
    expect(input(harness.inspector, "Width").value).toBe("100");
    expect(input(harness.inspector, "Height").value).toBe("50");
    expect(input(harness.inspector, "Rotation").value).toBe("90");

    const width = input(harness.inspector, "Width");
    const rotation = input(harness.inspector, "Rotation");
    width.value = "120";
    rotation.value = "45";
    rotation.dispatchEvent(new Event("change"));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: element.id,
          geometry: {
            kind: "shape",
            bounds: { x: 10, y: 20, width: 120, height: 50 },
            rotation: 45,
            cornerRadius: 0
          }
        }
      ]
    ]);
  });

  it("scrubs a numeric caption and commits one ordinary history operation", () => {
    const harness = createInspector();
    const element = shape("draw:scrubbed", 10, 20, 100, 50);
    harness.inspector.update(workspace([element]), [element.id], false);

    const width = input(harness.inspector, "Width");
    const widthCaption = caption(width);
    harness.previews.length = 0;
    expect(
      widthCaption.classList.contains(
        "canvas-drawing-inspector__scrubbable-caption"
      )
    ).toBe(true);

    widthCaption.dispatchEvent(pointerEvent("pointerdown", 100));
    widthCaption.dispatchEvent(pointerEvent("pointermove", 125));

    expect(width.value).toBe("125");
    expect(widthCaption.dataset.scrubbing).toBe("true");
    expect(harness.commits).toEqual([]);
    expect(harness.previews.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: element.id,
        geometry: {
          ...element.geometry,
          bounds: { x: 10, y: 20, width: 125, height: 50 }
        }
      }
    ]);

    widthCaption.dispatchEvent(pointerEvent("pointerup", 125));

    expect(widthCaption.dataset.scrubbing).toBeUndefined();
    expect(harness.previews.at(-1)).toBeNull();
    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: element.id,
          geometry: {
            ...element.geometry,
            bounds: { x: 10, y: 20, width: 125, height: 50 }
          }
        }
      ]
    ]);
  });

  it("offers fine scrubbing and cancels without changing the element", () => {
    const harness = createInspector();
    const element = shape("draw:fine-scrub", 10, 20, 100, 50);
    harness.inspector.update(workspace([element]), [element.id], false);

    const x = input(harness.inspector, "X");
    const xCaption = caption(x);
    harness.previews.length = 0;
    xCaption.dispatchEvent(pointerEvent("pointerdown", 40));
    xCaption.dispatchEvent(
      pointerEvent("pointermove", 55, { altKey: true })
    );
    expect(x.value).toBe("11.5");
    expect(harness.previews.at(-1)).not.toBeNull();

    xCaption.dispatchEvent(pointerEvent("pointercancel", 55));

    expect(x.value).toBe("10");
    expect(harness.previews.at(-1)).toBeNull();
    expect(harness.commits).toEqual([]);
  });

  it("scrubs bounded scientific values instead of requiring typing", () => {
    const base = {
      id: "draw:scrubbed-wave",
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    };
    const harness = createInspector();
    const wave = createBoundsShapeElement(base, "wave", {
      x: 0,
      y: 0,
      width: 300,
      height: 80
    });
    harness.inspector.update(workspace([wave]), [wave.id], false);

    const detail = input(harness.inspector, "Detail strength");
    const detailCaption = caption(detail);
    detailCaption.dispatchEvent(pointerEvent("pointerdown", 0));
    detailCaption.dispatchEvent(pointerEvent("pointermove", 100));
    expect(detail.value).toBe("100");
    detailCaption.dispatchEvent(pointerEvent("pointerup", 100));

    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: wave.id,
          geometry: {
            ...wave.geometry,
            details: [
              { amplitude: 1, shift: 0 },
              { amplitude: 0, shift: 0 },
              { amplitude: 0, shift: 0 }
            ]
          }
        }
      ]
    ]);
  });

  it("previews wave sliders live and commits only when the gesture ends", () => {
    const base = {
      id: "draw:slider-wave",
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    };
    const harness = createInspector();
    const wave = createBoundsShapeElement(base, "wave", {
      x: 0,
      y: 0,
      width: 300,
      height: 80
    });
    harness.inspector.update(workspace([wave]), [wave.id], false);
    harness.previews.length = 0;

    const phase = input(harness.inspector, "Phase");
    const phaseSlider = input(harness.inspector, "Phase slider");
    phaseSlider.value = "90";
    phaseSlider.dispatchEvent(new Event("input"));

    expect(phase.value).toBe("90");
    expect(harness.commits).toEqual([]);
    expect(harness.previews.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: wave.id,
        geometry: { ...wave.geometry, phase: 90 }
      }
    ]);

    phaseSlider.dispatchEvent(new Event("change"));
    expect(harness.commits).toEqual([
      [
        {
          type: "set_geometry",
          id: wave.id,
          geometry: { ...wave.geometry, phase: 90 }
        }
      ]
    ]);
    expect(harness.previews.at(-1)).toBeNull();
  });

  it("edits every ordinary form through one live slider and one commit", () => {
    const cases = [
      ["rectangle", "Corners", "cornerRadius", 30, 0.3],
      ["rounded-rectangle", "Corners", "cornerRadius", 40, 0.4],
      ["ellipse", "Rings", "rings", 4, 4],
      ["ellipse", "Inner", "innerRadius", 60, 0.6, { rings: 2 }],
      ["diamond", "Corners", "cornerRadius", 20, 0.2],
      ["triangle", "Corners", "cornerRadius", 25, 0.25],
      ["hexagon", "Sides", "sides", 9, 9],
      ["parallelogram", "Vertical", "verticalSkew", -25, -0.25],
      ["cylinder", "Levels", "levels", 4, 4],
      ["cycle", "Gap", "gapAngle", 30, 30]
    ] as const;

    for (const [index, testCase] of cases.entries()) {
      const [shape, label, parameter, target, expected, overrides] = testCase;
      const harness = createInspector();
      const created = createBoundsShapeElement(
        {
          id: `draw:inspector:${shape}:${String(index)}`,
          plane: "foreground",
          zIndex: 0,
          style: DEFAULT_ELEMENT_STYLE
        },
        shape,
        { x: 0, y: 0, width: 100, height: 100 }
      );
      const element = (
        overrides === undefined
          ? created
          : {
              ...created,
              geometry: { ...created.geometry, ...overrides }
            }
      ) as OrdinaryBoundsShapeElement;
      harness.inspector.update(
        workspace([element]),
        [element.id],
        false
      );
      harness.previews.length = 0;

      const value = input(harness.inspector, label);
      const slider = input(harness.inspector, `${label} slider`);
      slider.value = String(target);
      slider.dispatchEvent(new Event("input"));

      expect(value.value, shape).toBe(String(target));
      expect(harness.commits, shape).toEqual([]);
      expect(harness.previews.at(-1), shape).toMatchObject([
        {
          type: "set_geometry",
          id: element.id,
          geometry: { [parameter]: expected }
        }
      ]);

      slider.dispatchEvent(new Event("change"));
      expect(harness.commits, shape).toHaveLength(1);
      expect(harness.commits[0], shape).toMatchObject([
        {
          type: "set_geometry",
          id: element.id,
          geometry: { [parameter]: expected }
        }
      ]);
      expect(harness.previews.at(-1), shape).toBeNull();
    }
  });

  it("selects a nested scale without treating UI focus as geometry", () => {
    const base = {
      id: "draw:direct-wave",
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    };
    const harness = createInspector();
    const wave = createBoundsShapeElement(base, "wave", {
      x: 0,
      y: 0,
      width: 300,
      height: 80
    });
    harness.inspector.update(workspace([wave]), [wave.id], false);

    button(harness.inspector, "Increase Cycles").click();
    expect(input(harness.inspector, "Cycles").value).toBe("4");
    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.[0]).toMatchObject({
      type: "set_geometry",
      id: wave.id,
      geometry: { cycles: 4 }
    });

    button(harness.inspector, "Detail level: 1/4").click();
    expect(input(harness.inspector, "Detail level").value).toBe("1");
    expect(input(harness.inspector, "Detail strength").value).toBe("0");
    expect(input(harness.inspector, "Detail shift").value).toBe("0");
    expect(harness.commits).toHaveLength(1);
  });

  it("marks the exact-property sections for contextual tray layout", () => {
    const harness = createInspector();
    const element = dimension("draw:sections");
    harness.inspector.update(workspace([element]), [element.id], false);

    expect(
      input(harness.inspector, "Label").parentElement?.parentElement?.dataset
        .inspectorSection
    ).toBe("label");
    expect(
      input(harness.inspector, "X").parentElement?.parentElement?.dataset
        .inspectorSection
    ).toBe("geometry");
    expect(
      input(harness.inspector, "Precision").parentElement?.parentElement
        ?.dataset.inspectorSection
    ).toBe("measurement");
  });

  it("hides the measurement row for other element kinds", () => {
    const harness = createInspector();
    const element = shape("draw:shape", 0, 0);
    harness.inspector.update(workspace([element]), [element.id], false);

    const precision = input(harness.inspector, "Precision");
    expect(precision.parentElement?.parentElement?.hidden).toBe(true);
  });

  it("disables every control and rejects programmatic writes in readonly", () => {
    const harness = createInspector();
    const element = dimension("draw:readonly-length");
    harness.inspector.update(workspace([element]), [element.id], true);

    const controls = asElement(harness.inspector.element).querySelectorAll(
      "input, select, button"
    );
    expect(controls.every((control) => control.disabled)).toBe(true);

    const scale = input(harness.inspector, "Scale");
    scale.value = "10";
    scale.dispatchEvent(new Event("change"));
    const label = input(harness.inspector, "Label");
    label.value = "mutated";
    label.dispatchEvent(new Event("change"));
    const x = input(harness.inspector, "X");
    x.value = "250";
    x.dispatchEvent(new Event("change"));

    expect(harness.commits).toEqual([]);
  });

  it("restores invalid scientific values without committing", () => {
    const harness = createInspector();
    const element = dimension("draw:length");
    harness.inspector.update(workspace([element]), [element.id], false);

    const scale = input(harness.inspector, "Scale");
    const precision = input(harness.inspector, "Precision");
    scale.value = "0";
    precision.value = "13";
    scale.dispatchEvent(new Event("change"));

    expect(harness.commits).toEqual([]);
    expect(scale.value).toBe("1");
    expect(precision.value).toBe("2");
  });

  it("edits the exact scientific and directional parameters from one contextual row", () => {
    const base = (id: string) => ({
      id,
      plane: "foreground" as const,
      zIndex: 0,
      style: DEFAULT_ELEMENT_STYLE
    });
    const harness = createInspector();
    const wave = createBoundsShapeElement(
      base("draw:wave"),
      "wave",
      { x: 0, y: 0, width: 300, height: 80 }
    );
    harness.inspector.update(workspace([wave]), [wave.id], false);

    const cycles = input(harness.inspector, "Cycles");
    const phase = input(harness.inspector, "Phase");
    const level = input(harness.inspector, "Detail level");
    const detail = input(harness.inspector, "Detail strength");
    const shift = input(harness.inspector, "Detail shift");
    expect(cycles.value).toBe("3");
    expect(phase.value).toBe("0");
    expect(level.value).toBe("0");
    expect(detail.value).toBe("0");
    expect(shift.value).toBe("0");
    cycles.value = "5";
    phase.value = "45";
    button(harness.inspector, "Detail level: 1/4").click();
    detail.value = "30";
    shift.value = "75";
    shift.dispatchEvent(new Event("change"));
    expect(harness.commits.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: wave.id,
        geometry: {
          ...wave.geometry,
          cycles: 5,
          phase: 45,
          details: [
            { amplitude: 0, shift: 0 },
            { amplitude: 0.3, shift: 75 },
            { amplitude: 0, shift: 0 }
          ]
        }
      }
    ]);

    const brace = createBoundsShapeElement(
      base("draw:brace"),
      "brace",
      { x: 0, y: 120, width: 300, height: 48 }
    );
    harness.inspector.update(workspace([brace]), [brace.id], false);
    const variant = select(harness.inspector, "Brace style");
    const orientation = select(harness.inspector, "Brace orientation");
    const depth = input(harness.inspector, "Brace depth");
    const center = input(harness.inspector, "Brace center");
    variant.value = "square";
    orientation.value = "horizontal";
    depth.value = "40";
    center.value = "65";
    variant.dispatchEvent(new Event("change"));
    expect(harness.commits.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: brace.id,
        geometry: {
          ...brace.geometry,
          variant: "square",
          orientation: "horizontal",
          depth: 0.4,
          center: 0.65
        }
      }
    ]);

    const arc = createBoundsShapeElement(
      base("draw:arc"),
      "arc",
      { x: 0, y: 200, width: 200, height: 100 }
    );
    harness.inspector.update(workspace([arc]), [arc.id], false);
    const arcStart = input(harness.inspector, "Arc start");
    const arcSweep = input(harness.inspector, "Arc sweep");
    const arcRings = input(harness.inspector, "Arc rings");
    const arcInner = input(harness.inspector, "Arc inner");
    arcStart.value = "30";
    arcSweep.value = "120";
    arcRings.value = "4";
    arcInner.value = "35";
    arcInner.dispatchEvent(new Event("change"));
    expect(harness.commits.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: arc.id,
        geometry: {
          ...arc.geometry,
          startAngle: 30,
          sweepAngle: 120,
          rings: 4,
          innerRadius: 0.35
        }
      }
    ]);

    const cycle = createBoundsShapeElement(
      base("draw:cycle"),
      "cycle",
      { x: 240, y: 200, width: 100, height: 100 }
    );
    harness.inspector.update(workspace([cycle]), [cycle.id], false);
    const direction = select(harness.inspector, "Cycle direction");
    direction.value = "counterclockwise";
    direction.dispatchEvent(new Event("change"));
    expect(harness.commits.at(-1)).toEqual([
      {
        type: "set_geometry",
        id: cycle.id,
        geometry: {
          ...cycle.geometry,
          direction: "counterclockwise"
        }
      }
    ]);
  });
});

function createInspector(): {
  readonly inspector: SelectionInspector;
  readonly commits: (readonly DrawingOperation[])[];
  readonly previews: (readonly DrawingOperation[] | null)[];
} {
  const commits: (readonly DrawingOperation[])[] = [];
  const previews: (readonly DrawingOperation[] | null)[] = [];
  const inspector = new SelectionInspector({
    parent: asParent(new FakeElement("div")),
    onCommit: (operations) => {
      commits.push(operations);
    },
    onPreview: (operations) => {
      previews.push(operations);
    }
  });
  previews.length = 0;
  return { inspector, commits, previews };
}

function input(
  inspector: SelectionInspector,
  ariaLabel: string
): FakeInputElement {
  const element = findControl(inspector, ariaLabel);
  if (!(element instanceof FakeInputElement)) {
    throw new Error(`${ariaLabel} is not an input`);
  }
  return element;
}

function select(
  inspector: SelectionInspector,
  ariaLabel: string
): FakeSelectElement {
  const element = findControl(inspector, ariaLabel);
  if (!(element instanceof FakeSelectElement)) {
    throw new Error(`${ariaLabel} is not a select`);
  }
  return element;
}

function button(
  inspector: SelectionInspector,
  ariaLabel: string
): FakeElement {
  const element = findControl(inspector, ariaLabel);
  if (element.tagName !== "button") {
    throw new Error(`${ariaLabel} is not a button`);
  }
  return element;
}

function findControl(
  inspector: SelectionInspector,
  ariaLabel: string
): FakeElement {
  const result = asElement(inspector.element)
    .querySelectorAll("input, select, button")
    .find((element) => element.getAttribute("aria-label") === ariaLabel);
  if (result === undefined) {
    throw new Error(`Missing control ${ariaLabel}`);
  }
  return result;
}

function caption(input: FakeInputElement): FakeElement {
  const result = fieldOf(input)?.querySelector("label");
  if (result === null || result === undefined) {
    throw new Error("Missing numeric field caption");
  }
  return result;
}

function fieldOf(control: FakeElement): FakeElement | null {
  let current: FakeElement | null = control;
  while (current !== null) {
    if (
      current.classList.contains("canvas-drawing-inspector__field")
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function pointerEvent(
  type: string,
  clientX: number,
  modifiers: { readonly altKey?: boolean; readonly shiftKey?: boolean } = {}
): Event {
  const event = new Event(type, { cancelable: true });
  Object.defineProperties(event, {
    altKey: { value: modifiers.altKey ?? false },
    button: { value: 0 },
    clientX: { value: clientX },
    isPrimary: { value: true },
    pointerId: { value: 7 },
    shiftKey: { value: modifiers.shiftKey ?? false }
  });
  return event;
}
