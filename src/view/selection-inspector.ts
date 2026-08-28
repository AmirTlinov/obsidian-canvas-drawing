import {
  MAX_WAVE_DETAIL_LEVELS,
  WAVE_DETAIL_FREQUENCIES,
  isKnownDrawingElement,
  resolveWorkspaceBindings
} from "../core/index";
import {
  scaleGeometry,
  visualElementBounds
} from "./selection";
import {
  isOrdinaryShapeElement,
  ordinaryShapeControlsFor
} from "./shape-control";

import type {
  DrawingOperation,
  DrawingWorkspace,
  KnownDrawingElement,
  OrdinaryBoundsShapeElement,
  Rect
} from "../core/index";

export interface SelectionInspectorOptions {
  readonly parent: HTMLElement;
  readonly onCommit: (operations: readonly DrawingOperation[]) => void;
  readonly onPreview: (
    operations: readonly DrawingOperation[] | null
  ) => void;
}

interface NumberScrubOptions {
  readonly step: number | ((startValue: number) => number);
  readonly pixelsPerStep?: number;
  readonly integer?: boolean;
}

interface ActiveNumberScrub {
  readonly pointerId: number;
  readonly elementId: string;
  readonly caption: HTMLElement;
  readonly input: HTMLInputElement;
  readonly startX: number;
  readonly startValue: number;
  readonly startText: string;
  readonly step: number;
  readonly pixelsPerStep: number;
  readonly integer: boolean;
  readonly commit: () => void;
  readonly preview: () => void;
  changed: boolean;
}

interface StepperControl {
  readonly element: HTMLDivElement;
  readonly decrement: HTMLButtonElement;
  readonly increment: HTMLButtonElement;
}

interface SegmentedControl {
  readonly element: HTMLDivElement;
  readonly buttons: readonly HTMLButtonElement[];
}

type InspectorControlKind =
  | "number"
  | "range"
  | "segments"
  | "select"
  | "stepper"
  | "text";

/**
 * Exact-value editor for one selected element: naming, precise geometry and
 * the calibration a measurement carries. Appearance belongs to the toolbar
 * style row, so no property is editable from two places.
 *
 * It emits absolute core operations; it owns no drawing state and creates no
 * parallel history.
 */
export class SelectionInspector {
  readonly element: HTMLDivElement;
  private readonly labelInput: HTMLInputElement;
  private readonly xInput: HTMLInputElement;
  private readonly yInput: HTMLInputElement;
  private readonly widthInput: HTMLInputElement;
  private readonly heightInput: HTMLInputElement;
  private readonly rotationField: HTMLDivElement;
  private readonly rotationInput: HTMLInputElement;
  private readonly shapeRow: HTMLDivElement;
  private readonly shapeTitle: HTMLDivElement;
  private readonly ordinaryParameterFields: readonly HTMLDivElement[];
  private readonly tickStepField: HTMLDivElement;
  private readonly cyclesField: HTMLDivElement;
  private readonly phaseField: HTMLDivElement;
  private readonly detailLevelField: HTMLDivElement;
  private readonly detailStrengthField: HTMLDivElement;
  private readonly detailShiftField: HTMLDivElement;
  private readonly arcStartField: HTMLDivElement;
  private readonly arcSweepField: HTMLDivElement;
  private readonly arcRingsField: HTMLDivElement;
  private readonly arcInnerField: HTMLDivElement;
  private readonly cycleDirectionField: HTMLDivElement;
  private readonly braceVariantField: HTMLDivElement;
  private readonly braceOrientationField: HTMLDivElement;
  private readonly braceDepthField: HTMLDivElement;
  private readonly braceCenterField: HTMLDivElement;
  private readonly ordinaryParameterInputs: readonly HTMLInputElement[];
  private readonly ordinaryParameterRangeInputs: readonly HTMLInputElement[];
  private readonly tickStepInput: HTMLInputElement;
  private readonly cyclesInput: HTMLInputElement;
  private readonly cyclesStepper: StepperControl;
  private readonly phaseInput: HTMLInputElement;
  private readonly phaseRangeInput: HTMLInputElement;
  private readonly detailLevelInput: HTMLInputElement;
  private readonly detailLevelControl: SegmentedControl;
  private readonly detailStrengthInput: HTMLInputElement;
  private readonly detailStrengthRangeInput: HTMLInputElement;
  private readonly detailShiftInput: HTMLInputElement;
  private readonly detailShiftRangeInput: HTMLInputElement;
  private readonly arcStartInput: HTMLInputElement;
  private readonly arcSweepInput: HTMLInputElement;
  private readonly arcRingsInput: HTMLInputElement;
  private readonly arcRingsRangeInput: HTMLInputElement;
  private readonly arcInnerInput: HTMLInputElement;
  private readonly arcInnerRangeInput: HTMLInputElement;
  private readonly cycleDirectionInput: HTMLSelectElement;
  private readonly braceVariantInput: HTMLSelectElement;
  private readonly braceOrientationInput: HTMLSelectElement;
  private readonly braceDepthInput: HTMLInputElement;
  private readonly braceDepthRangeInput: HTMLInputElement;
  private readonly braceCenterInput: HTMLInputElement;
  private readonly braceCenterRangeInput: HTMLInputElement;
  private readonly measurementRow: HTMLDivElement;
  private readonly dimensionUnitField: HTMLDivElement;
  private readonly angleUnitField: HTMLDivElement;
  private readonly scaleField: HTMLDivElement;
  private readonly precisionField: HTMLDivElement;
  private readonly dimensionUnitInput: HTMLInputElement;
  private readonly angleUnitInput: HTMLSelectElement;
  private readonly scaleInput: HTMLInputElement;
  private readonly precisionInput: HTMLInputElement;
  private current: KnownDrawingElement | null = null;
  private currentBounds: Rect | null = null;
  private readonlyMode = true;
  private activeNumberScrub: ActiveNumberScrub | null = null;

  constructor(private readonly options: SelectionInspectorOptions) {
    this.element = document.createElement("div");
    this.element.className = "canvas-drawing-inspector";
    this.element.setAttribute("aria-label", "Drawing properties");

    this.labelInput = textInput("Label");
    this.xInput = numberInput("X");
    this.yInput = numberInput("Y");
    this.widthInput = numberInput("Width", 0.001);
    this.heightInput = numberInput("Height", 0.001);
    this.rotationInput = numberInput("Rotation");
    this.ordinaryParameterInputs = Array.from({ length: 3 }, (_, index) =>
      numberInput(`Shape parameter ${String(index + 1)}`)
    );
    this.ordinaryParameterRangeInputs = Array.from(
      { length: 3 },
      (_, index) =>
        rangeInput(
          `Shape parameter ${String(index + 1)} slider`,
          0,
          100,
          1
        )
    );
    this.tickStepInput = numberInput("Tick spacing", 1);
    this.cyclesInput = numberInput("Cycles", 1);
    this.cyclesInput.step = "1";
    this.cyclesInput.max = "64";
    this.phaseInput = numberInput("Phase");
    this.phaseInput.min = "0";
    this.phaseInput.max = "359.999";
    this.phaseRangeInput = rangeInput("Phase slider", 0, 359.999, 0.1);
    this.detailLevelInput = numberInput("Detail level", 0);
    this.detailLevelInput.step = "1";
    this.detailLevelInput.max = String(MAX_WAVE_DETAIL_LEVELS - 1);
    this.detailStrengthInput = numberInput("Detail strength", 0);
    this.detailStrengthInput.max = "100";
    this.detailStrengthRangeInput = rangeInput(
      "Detail strength slider",
      0,
      100,
      1
    );
    this.detailShiftInput = numberInput("Detail shift", -180);
    this.detailShiftInput.max = "180";
    this.detailShiftRangeInput = rangeInput(
      "Detail shift slider",
      -180,
      180,
      1
    );
    this.arcStartInput = numberInput("Arc start");
    this.arcSweepInput = numberInput("Arc sweep", Number.MIN_VALUE);
    this.arcSweepInput.max = "359.999";
    this.arcRingsInput = numberInput("Arc rings", 0);
    this.arcRingsInput.max = "64";
    this.arcRingsInput.step = "1";
    this.arcRingsRangeInput = rangeInput("Arc rings slider", 0, 64, 1);
    this.arcInnerInput = numberInput("Arc inner", 5);
    this.arcInnerInput.max = "95";
    this.arcInnerRangeInput = rangeInput("Arc inner slider", 5, 95, 1);
    this.cycleDirectionInput = selectInput("Cycle direction", [
      ["clockwise", "Clockwise"],
      ["counterclockwise", "Counterclockwise"]
    ]);
    this.braceVariantInput = selectInput("Brace style", [
      ["curly", "Curly"],
      ["square", "Square"]
    ]);
    this.braceOrientationInput = selectInput("Brace orientation", [
      ["vertical", "Vertical"],
      ["horizontal", "Horizontal"]
    ]);
    this.braceDepthInput = numberInput("Brace depth", 5);
    this.braceDepthInput.max = "100";
    this.braceDepthRangeInput = rangeInput("Brace depth slider", 5, 100, 1);
    this.braceCenterInput = numberInput("Brace center", 10);
    this.braceCenterInput.max = "90";
    this.braceCenterRangeInput = rangeInput("Brace center slider", 10, 90, 1);
    this.dimensionUnitInput = textInput("Unit");
    this.dimensionUnitInput.maxLength = 32;
    this.angleUnitInput = selectInput("Angle unit", [
      ["degrees", "Degrees"],
      ["radians", "Radians"]
    ]);
    this.scaleInput = numberInput("Scale", Number.MIN_VALUE);
    this.precisionInput = numberInput("Precision", 0);
    this.precisionInput.step = "1";
    this.precisionInput.max = "12";

    this.rotationField = field(
      "R",
      this.rotationInput,
      valueControl(this.rotationInput, "°"),
      "number"
    );
    const transformTitle = sectionTitle("Transform", "Drag labels");
    const geometry = row(
      transformTitle,
      field("X", this.xInput, this.xInput, "number"),
      field("Y", this.yInput, this.yInput, "number"),
      field("W", this.widthInput, this.widthInput, "number"),
      field("H", this.heightInput, this.heightInput, "number"),
      this.rotationField
    );
    geometry.dataset.inspectorSection = "geometry";
    this.dimensionUnitField = field(
      "Unit",
      this.dimensionUnitInput,
      this.dimensionUnitInput,
      "text"
    );
    this.angleUnitField = field(
      "Unit",
      this.angleUnitInput,
      this.angleUnitInput,
      "select"
    );
    this.scaleField = field("Scale", this.scaleInput, this.scaleInput, "number");
    this.precisionField = field(
      "Precision",
      this.precisionInput,
      this.precisionInput,
      "number"
    );
    this.measurementRow = row(
      sectionTitle("Measurement"),
      this.dimensionUnitField,
      this.angleUnitField,
      this.scaleField,
      this.precisionField
    );
    this.measurementRow.dataset.inspectorSection = "measurement";
    this.tickStepField = field(
      "Step",
      this.tickStepInput,
      this.tickStepInput,
      "number"
    );
    this.cyclesStepper = stepperControl(this.cyclesInput, "Cycles");
    this.cyclesField = field(
      "Cycles",
      this.cyclesInput,
      this.cyclesStepper.element,
      "stepper"
    );
    this.phaseField = field(
      "Phase",
      this.phaseInput,
      rangeControl(this.phaseInput, this.phaseRangeInput, "°"),
      "range"
    );
    this.detailLevelControl = segmentedControl(
      this.detailLevelInput,
      WAVE_DETAIL_FREQUENCIES.map((frequency, value) => ({
        value,
        text: `1/${String(frequency)}`
      })),
      "Detail level"
    );
    this.detailLevelField = field(
      "Levels",
      this.detailLevelInput,
      this.detailLevelControl.element,
      "segments"
    );
    this.detailStrengthField = field(
      "Strength",
      this.detailStrengthInput,
      rangeControl(
        this.detailStrengthInput,
        this.detailStrengthRangeInput,
        "%"
      ),
      "range"
    );
    this.detailShiftField = field(
      "Shift",
      this.detailShiftInput,
      rangeControl(
        this.detailShiftInput,
        this.detailShiftRangeInput,
        "°"
      ),
      "range"
    );
    this.detailShiftField.dataset.waveControl = "shift";
    this.arcStartField = field(
      "Start",
      this.arcStartInput,
      valueControl(this.arcStartInput, "°"),
      "number"
    );
    this.arcSweepField = field(
      "Sweep",
      this.arcSweepInput,
      valueControl(this.arcSweepInput, "°"),
      "number"
    );
    this.arcRingsField = field(
      "Rings",
      this.arcRingsInput,
      rangeControl(this.arcRingsInput, this.arcRingsRangeInput, ""),
      "range"
    );
    this.arcInnerField = field(
      "Inner",
      this.arcInnerInput,
      rangeControl(this.arcInnerInput, this.arcInnerRangeInput, "%"),
      "range"
    );
    this.cycleDirectionField = field(
      "Direction",
      this.cycleDirectionInput,
      this.cycleDirectionInput,
      "select"
    );
    this.braceVariantField = field(
      "Style",
      this.braceVariantInput,
      this.braceVariantInput,
      "select"
    );
    this.braceOrientationField = field(
      "Orientation",
      this.braceOrientationInput,
      this.braceOrientationInput,
      "select"
    );
    this.braceDepthField = field(
      "Depth",
      this.braceDepthInput,
      rangeControl(this.braceDepthInput, this.braceDepthRangeInput, "%"),
      "range"
    );
    this.braceCenterField = field(
      "Center",
      this.braceCenterInput,
      rangeControl(this.braceCenterInput, this.braceCenterRangeInput, "%"),
      "range"
    );
    this.ordinaryParameterFields = this.ordinaryParameterInputs.map(
      (input, index) => {
        const range = this.ordinaryParameterRangeInputs[index];
        if (range === undefined) {
          throw new Error("ordinary shape control range is unavailable");
        }
        const result = field(
          "Shape",
          input,
          rangeControl(input, range, "%"),
          "range"
        );
        result.dataset.shapeControl = String(index);
        return result;
      }
    );
    this.shapeTitle = sectionTitle("Shape");
    this.shapeRow = row(
      this.shapeTitle,
      ...this.ordinaryParameterFields,
      this.tickStepField,
      this.cyclesField,
      this.detailLevelField,
      this.phaseField,
      this.detailStrengthField,
      this.detailShiftField,
      this.arcStartField,
      this.arcSweepField,
      this.arcRingsField,
      this.arcInnerField,
      this.cycleDirectionField,
      this.braceVariantField,
      this.braceOrientationField,
      this.braceDepthField,
      this.braceCenterField
    );
    this.shapeRow.dataset.inspectorSection = "shape";
    this.shapeRow.dataset.parametricShape = "none";
    const labelRow = row(
      field("Label", this.labelInput, this.labelInput, "text")
    );
    labelRow.dataset.inspectorSection = "label";
    this.element.append(
      labelRow,
      geometry,
      this.shapeRow,
      this.measurementRow
    );
    options.parent.append(this.element);

    for (const input of [
      this.xInput,
      this.yInput,
      this.widthInput,
      this.heightInput,
      this.rotationInput
    ]) {
      this.enableNumberScrubbing(
        input,
        { step: 1 },
        () => this.commitGeometry(),
        () => this.previewGeometry()
      );
    }
    for (const input of this.ordinaryParameterInputs) {
      this.enableNumberScrubbing(
        input,
        { step: 1 },
        () => this.commitShape(),
        () => this.previewShape()
      );
    }
    this.enableNumberScrubbing(
      this.tickStepInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.cyclesInput,
      { step: 1, pixelsPerStep: 4, integer: true },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.phaseInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.detailStrengthInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.detailShiftInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.arcStartInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    this.enableNumberScrubbing(
      this.arcSweepInput,
      { step: 1 },
      () => this.commitShape(),
      () => this.previewShape()
    );
    for (const input of [
      this.arcRingsInput,
      this.arcInnerInput,
      this.braceDepthInput,
      this.braceCenterInput
    ]) {
      this.enableNumberScrubbing(
        input,
        { step: 1, integer: input === this.arcRingsInput },
        () => this.commitShape(),
        () => this.previewShape()
      );
    }
    this.enableNumberScrubbing(
      this.scaleInput,
      {
        step: (startValue) =>
          Math.max(Math.abs(startValue) * 0.01, 0.000001)
      },
      () => this.commitMeasurement(),
      () => this.previewMeasurement()
    );
    this.enableNumberScrubbing(
      this.precisionInput,
      { step: 1, pixelsPerStep: 4, integer: true },
      () => this.commitMeasurement(),
      () => this.previewMeasurement()
    );

    this.bindStepper(
      this.cyclesStepper,
      this.cyclesInput,
      () => this.commitShape()
    );
    for (const [value, button] of this.detailLevelControl.buttons.entries()) {
      button.addEventListener("click", () => {
        this.options.onPreview(null);
        this.detailLevelInput.value = String(value);
        const current = this.current;
        if (current?.type === "shape" && current.shape === "wave") {
          this.populateSelectedWaveDetail(current);
        }
      });
    }
    for (const [index, range] of this.ordinaryParameterRangeInputs.entries()) {
      const input = this.ordinaryParameterInputs[index];
      if (input === undefined) {
        continue;
      }
      this.bindRange(
        range,
        input,
        () => this.previewShape(),
        () => this.commitShape()
      );
    }
    this.bindRange(
      this.phaseRangeInput,
      this.phaseInput,
      () => this.previewShape(),
      () => this.commitShape()
    );
    this.bindRange(
      this.detailStrengthRangeInput,
      this.detailStrengthInput,
      () => this.previewShape(),
      () => this.commitShape()
    );
    this.bindRange(
      this.detailShiftRangeInput,
      this.detailShiftInput,
      () => this.previewShape(),
      () => this.commitShape()
    );
    for (const [range, input] of [
      [this.arcRingsRangeInput, this.arcRingsInput],
      [this.arcInnerRangeInput, this.arcInnerInput],
      [this.braceDepthRangeInput, this.braceDepthInput],
      [this.braceCenterRangeInput, this.braceCenterInput]
    ] as const) {
      this.bindRange(
        range,
        input,
        () => this.previewShape(),
        () => this.commitShape()
      );
    }

    for (const input of [
      this.xInput,
      this.yInput,
      this.widthInput,
      this.heightInput,
      this.rotationInput
    ]) {
      input.addEventListener("change", () => this.commitGeometry());
    }
    this.labelInput.addEventListener("change", () => {
      const current = this.current;
      if (current === null || this.readonlyMode) {
        return;
      }
      options.onCommit([
        {
          type: "set_label",
          id: current.id,
          label:
            this.labelInput.value.length === 0
              ? null
              : this.labelInput.value
        }
      ]);
    });
    this.dimensionUnitInput.addEventListener("change", () =>
      this.commitMeasurement()
    );
    this.angleUnitInput.addEventListener("change", () =>
      this.commitMeasurement()
    );
    this.scaleInput.addEventListener("change", () =>
      this.commitMeasurement()
    );
    this.precisionInput.addEventListener("change", () =>
      this.commitMeasurement()
    );
    for (const input of [
      ...this.ordinaryParameterInputs,
      this.tickStepInput,
      this.cyclesInput,
      this.phaseInput,
      this.detailStrengthInput,
      this.detailShiftInput,
      this.arcStartInput,
      this.arcSweepInput,
      this.arcRingsInput,
      this.arcInnerInput,
      this.cycleDirectionInput,
      this.braceVariantInput,
      this.braceOrientationInput,
      this.braceDepthInput,
      this.braceCenterInput
    ]) {
      input.addEventListener("change", () => this.commitShape());
    }

    this.setState(null, null, true);
  }

  update(
    workspace: DrawingWorkspace,
    selection: readonly string[],
    readonly: boolean
  ): void {
    const selectedId = selection.length === 1 ? selection[0] : undefined;
    const resolved = resolveWorkspaceBindings(workspace);
    const element = resolved.elements.find(
      (candidate) => candidate.id === selectedId
    );
    if (element === undefined || !isKnownDrawingElement(element)) {
      this.setState(null, null, readonly);
      return;
    }
    this.setState(
      element,
      element.type === "svg" ||
      (element.type === "shape" && element.shape !== "polyline")
        ? element.geometry.bounds
        : visualElementBounds(element),
      readonly
    );
  }

  destroy(): void {
    this.endNumberScrub(true);
    this.options.onPreview(null);
    this.element.remove();
    this.current = null;
    this.currentBounds = null;
  }

  private setState(
    element: KnownDrawingElement | null,
    bounds: Rect | null,
    readonly: boolean
  ): void {
    this.endNumberScrub(true);
    this.options.onPreview(null);
    const changedElement = this.current?.id !== element?.id;
    this.current = element;
    this.currentBounds = bounds;
    this.readonlyMode = readonly;
    this.element.hidden = element === null || bounds === null;
    this.measurementRow.hidden =
      element?.type !== "dimension" && element?.type !== "angle";
    if (element === null || bounds === null) {
      return;
    }
    if (changedElement) {
      const firstEnabled =
        element.type === "shape" && element.shape === "wave"
          ? element.geometry.details.findIndex(
              (detail) => detail.amplitude > 0
            )
          : -1;
      this.detailLevelInput.value = String(Math.max(0, firstEnabled));
    }
    this.labelInput.value = element.label ?? "";
    this.xInput.value = format(bounds.x);
    this.yInput.value = format(bounds.y);
    this.widthInput.value = format(bounds.width);
    this.heightInput.value = format(bounds.height);
    const hasRotation =
      element.type === "svg" ||
      (element.type === "shape" && element.shape !== "polyline");
    this.rotationField.hidden = !hasRotation;
    if (hasRotation) {
      this.rotationInput.value = format(element.geometry.rotation);
    }
    this.populateMeasurement(element);
    this.populateShape(element);
    for (const control of this.element.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLButtonElement
    >("input, select, button")) {
      control.disabled = readonly;
    }
  }

  /**
   * A horizontal label drag adjusts the existing exact-value input. The
   * drawing receives one ordinary operation when the gesture ends, so this
   * convenience path shares validation and history with typed values.
   */
  private enableNumberScrubbing(
    input: HTMLInputElement,
    scrubOptions: NumberScrubOptions,
    commit: () => void,
    preview: () => void
  ): void {
    const caption = inspectorFieldFor(input)?.querySelector("label") as
      | HTMLElement
      | null;
    if (caption === null) {
      return;
    }
    caption.classList.add(
      "canvas-drawing-inspector__scrubbable-caption"
    );
    caption.setAttribute(
      "title",
      "Drag left or right to adjust. Shift: faster, Alt: finer."
    );
    caption.addEventListener("pointerdown", (event) => {
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        input.disabled ||
        this.readonlyMode ||
        this.current === null
      ) {
        return;
      }
      const startValue = input.valueAsNumber;
      const step =
        typeof scrubOptions.step === "function"
          ? scrubOptions.step(startValue)
          : scrubOptions.step;
      if (
        !Number.isFinite(startValue) ||
        !Number.isFinite(step) ||
        step <= 0
      ) {
        return;
      }
      this.endNumberScrub(true);
      this.activeNumberScrub = {
        pointerId: event.pointerId,
        elementId: this.current.id,
        caption,
        input,
        startX: event.clientX,
        startValue,
        startText: input.value,
        step,
        pixelsPerStep: scrubOptions.pixelsPerStep ?? 1,
        integer: scrubOptions.integer ?? false,
        commit,
        preview,
        changed: false
      };
      caption.dataset.scrubbing = "true";
      caption.classList.add("is-scrubbing");
      caption.setPointerCapture(event.pointerId);
      input.focus({ preventScroll: true });
      event.preventDefault();
      event.stopPropagation();
    });
    caption.addEventListener("pointermove", (event) => {
      const active = this.activeNumberScrub;
      if (
        active === null ||
        active.caption !== caption ||
        active.pointerId !== event.pointerId
      ) {
        return;
      }
      const modifier = event.altKey ? 0.1 : event.shiftKey ? 10 : 1;
      const steps =
        (event.clientX - active.startX) / active.pixelsPerStep;
      const rawValue =
        active.startValue + steps * active.step * modifier;
      const discreteValue = active.integer
        ? Math.round(rawValue)
        : rawValue;
      const nextValue = clampToInput(
        discreteValue,
        active.input
      );
      if (!Number.isFinite(nextValue)) {
        return;
      }
      const nextText = formatScrubbed(nextValue);
      active.input.value = nextText;
      active.changed = nextText !== active.startText;
      this.syncShapeControl(active.input);
      active.preview();
      event.preventDefault();
      event.stopPropagation();
    });
    caption.addEventListener("pointerup", (event) => {
      const active = this.activeNumberScrub;
      if (
        active === null ||
        active.caption !== caption ||
        active.pointerId !== event.pointerId
      ) {
        return;
      }
      const shouldCommit =
        active.changed && this.current?.id === active.elementId;
      const commitGesture = active.commit;
      this.endNumberScrub(!shouldCommit);
      if (shouldCommit) {
        commitGesture();
      }
      event.preventDefault();
      event.stopPropagation();
    });
    caption.addEventListener("pointercancel", (event) => {
      if (
        this.activeNumberScrub?.caption === caption &&
        this.activeNumberScrub.pointerId === event.pointerId
      ) {
        this.endNumberScrub(true);
      }
    });
    caption.addEventListener("lostpointercapture", (event) => {
      if (
        this.activeNumberScrub?.caption === caption &&
        this.activeNumberScrub.pointerId === event.pointerId
      ) {
        this.endNumberScrub(true);
      }
    });
  }

  private endNumberScrub(restore: boolean): void {
    const active = this.activeNumberScrub;
    if (active === null) {
      return;
    }
    this.activeNumberScrub = null;
    if (restore) {
      active.input.value = active.startText;
      this.syncShapeControl(active.input);
    }
    this.options.onPreview(null);
    delete active.caption.dataset.scrubbing;
    active.caption.classList.remove("is-scrubbing");
    if (active.caption.hasPointerCapture(active.pointerId)) {
      active.caption.releasePointerCapture(active.pointerId);
    }
  }

  private bindStepper(
    control: StepperControl,
    input: HTMLInputElement,
    commit: () => void
  ): void {
    const changeBy = (delta: number): void => {
      if (input.disabled || this.readonlyMode) {
        return;
      }
      const current = input.valueAsNumber;
      if (!Number.isFinite(current)) {
        return;
      }
      const next = clampToInput(current + delta, input);
      if (next === current) {
        return;
      }
      input.value = formatScrubbed(next);
      commit();
    };
    control.decrement.addEventListener("click", () => changeBy(-1));
    control.increment.addEventListener("click", () => changeBy(1));
  }

  private bindRange(
    range: HTMLInputElement,
    input: HTMLInputElement,
    preview: () => void,
    commit: () => void
  ): void {
    range.addEventListener("input", () => {
      if (range.disabled || this.readonlyMode) {
        return;
      }
      input.value = range.value;
      syncRangeProgress(range);
      preview();
    });
    range.addEventListener("change", () => {
      if (range.disabled || this.readonlyMode) {
        return;
      }
      this.options.onPreview(null);
      commit();
    });
    range.addEventListener("pointercancel", () => {
      this.options.onPreview(null);
      const current = this.current;
      if (current !== null) {
        this.populateShape(current);
      }
    });
  }

  private syncShapeControl(input: HTMLInputElement): void {
    const ordinaryIndex = this.ordinaryParameterInputs.indexOf(input);
    const ordinaryRange = this.ordinaryParameterRangeInputs[ordinaryIndex];
    if (ordinaryIndex >= 0 && ordinaryRange !== undefined) {
      syncRangeFromInput(ordinaryRange, input);
    } else if (input === this.phaseInput) {
      syncRangeFromInput(this.phaseRangeInput, input);
    } else if (input === this.detailStrengthInput) {
      syncRangeFromInput(this.detailStrengthRangeInput, input);
      this.syncDetailLevelControl();
    } else if (input === this.detailShiftInput) {
      syncRangeFromInput(this.detailShiftRangeInput, input);
    } else if (input === this.detailLevelInput) {
      this.syncDetailLevelControl();
    } else if (input === this.arcRingsInput) {
      syncRangeFromInput(this.arcRingsRangeInput, input);
    } else if (input === this.arcInnerInput) {
      syncRangeFromInput(this.arcInnerRangeInput, input);
    } else if (input === this.braceDepthInput) {
      syncRangeFromInput(this.braceDepthRangeInput, input);
    } else if (input === this.braceCenterInput) {
      syncRangeFromInput(this.braceCenterRangeInput, input);
    }
  }

  private syncDetailLevelControl(): void {
    const selected = this.detailLevelInput.valueAsNumber;
    const current = this.current;
    for (const [value, button] of this.detailLevelControl.buttons.entries()) {
      const active = value === selected;
      const stored =
        current?.type === "shape" && current.shape === "wave"
          ? current.geometry.details[value]?.amplitude ?? 0
          : 0;
      const amplitude =
        active && Number.isFinite(this.detailStrengthInput.valueAsNumber)
          ? this.detailStrengthInput.valueAsNumber / 100
          : stored;
      const enabled = amplitude > 0;
      button.classList.toggle("is-active", active);
      button.classList.toggle("is-enabled", enabled);
      button.setAttribute("aria-pressed", String(active));
      button.dataset.enabled = String(enabled);
    }
  }

  private commitGeometry(): void {
    const operation = this.geometryOperation();
    if (operation === null) {
      const current = this.current;
      const bounds = this.currentBounds;
      if (current !== null && bounds !== null) {
        this.setState(current, bounds, this.readonlyMode);
      }
      return;
    }
    this.options.onPreview(null);
    this.options.onCommit([operation]);
  }

  private previewGeometry(): void {
    this.previewOperation(this.geometryOperation());
  }

  private geometryOperation(): DrawingOperation | null {
    const current = this.current;
    const from = this.currentBounds;
    if (current === null || from === null || this.readonlyMode) {
      return null;
    }
    const to = {
      x: this.xInput.valueAsNumber,
      y: this.yInput.valueAsNumber,
      width: this.widthInput.valueAsNumber,
      height: this.heightInput.valueAsNumber
    };
    const hasRotation =
      current.type === "svg" ||
      (current.type === "shape" && current.shape !== "polyline");
    const rotation = this.rotationInput.valueAsNumber;
    if (
      !Number.isFinite(to.x) ||
      !Number.isFinite(to.y) ||
      !Number.isFinite(to.width) ||
      !Number.isFinite(to.height) ||
      to.width <= 0 ||
      to.height <= 0 ||
      (hasRotation && !Number.isFinite(rotation))
    ) {
      return null;
    }
    return {
      type: "set_geometry",
      id: current.id,
      geometry: hasRotation
        ? { ...current.geometry, bounds: to, rotation }
        : scaleGeometry(current.geometry, from, to)
    };
  }

  private populateMeasurement(element: KnownDrawingElement): void {
    const isDimension = element.type === "dimension";
    const isAngle = element.type === "angle";
    this.dimensionUnitField.hidden = !isDimension;
    this.angleUnitField.hidden = !isAngle;
    this.scaleField.hidden = !isDimension;
    this.precisionField.hidden = !isDimension && !isAngle;

    if (isDimension) {
      this.dimensionUnitInput.value = element.unit;
      this.scaleInput.value = String(element.scale);
      this.precisionInput.value = String(element.precision);
    } else if (isAngle) {
      this.angleUnitInput.value = element.unit;
      this.precisionInput.value = String(element.precision);
    }
  }

  private populateShape(element: KnownDrawingElement): void {
    const shape = element.type === "shape" ? element.shape : null;
    const ordinaryControls = isOrdinaryShapeElement(element)
      ? ordinaryShapeControlsFor(element)
      : [];
    this.shapeTitle.textContent =
      ordinaryControls[0]?.title ??
      (shape === "axis"
        ? "Axis"
        : shape === "wave"
          ? "Wave"
          : shape === "arc"
            ? "Arc"
            : shape === "brace"
              ? "Brace"
              : "Shape");
    this.shapeRow.dataset.parametricShape = shape ?? "none";
    for (const [index, field] of this.ordinaryParameterFields.entries()) {
      field.hidden = ordinaryControls[index] === undefined;
    }
    this.tickStepField.hidden = shape !== "axis";
    this.cyclesField.hidden = shape !== "wave";
    this.phaseField.hidden = shape !== "wave";
    this.detailLevelField.hidden = shape !== "wave";
    this.detailStrengthField.hidden = shape !== "wave";
    this.detailShiftField.hidden = shape !== "wave";
    this.arcStartField.hidden = shape !== "arc";
    this.arcSweepField.hidden = shape !== "arc";
    this.arcRingsField.hidden = shape !== "arc";
    this.arcInnerField.hidden =
      shape !== "arc" ||
      (element.type === "shape" &&
        element.shape === "arc" &&
        element.geometry.rings === 0);
    this.cycleDirectionField.hidden = shape !== "cycle";
    this.braceVariantField.hidden = shape !== "brace";
    this.braceOrientationField.hidden = shape !== "brace";
    this.braceDepthField.hidden = shape !== "brace";
    this.braceCenterField.hidden =
      shape !== "brace" ||
      (element.type === "shape" &&
        element.shape === "brace" &&
        element.geometry.variant === "square");
    this.shapeRow.hidden =
      ordinaryControls.length === 0 &&
      shape !== "axis" &&
      shape !== "wave" &&
      shape !== "arc" &&
      shape !== "brace";
    if (element.type !== "shape") {
      return;
    }
    if (ordinaryControls.length > 0) {
      for (const [index, control] of ordinaryControls.entries()) {
        const field = this.ordinaryParameterFields[index];
        const input = this.ordinaryParameterInputs[index];
        const range = this.ordinaryParameterRangeInputs[index];
        if (field === undefined || input === undefined || range === undefined) {
          continue;
        }
        field.dataset.shapeControlId = control.id;
        setFieldLabel(field, control.label);
        setFieldSuffix(field, control.suffix);
        for (const target of [input, range]) {
          target.min = String(control.minimum);
          target.max = String(control.maximum);
          target.step = String(control.step);
        }
        input.setAttribute("aria-label", control.label);
        range.setAttribute("aria-label", `${control.label} slider`);
        input.value = format(control.value);
        this.syncShapeControl(input);
      }
      if (element.shape === "cycle") {
        this.cycleDirectionInput.value = element.geometry.direction;
      }
    } else if (element.shape === "axis") {
      this.tickStepInput.value = format(element.geometry.tickStep);
    } else if (element.shape === "wave") {
      this.cyclesInput.value = String(element.geometry.cycles);
      this.phaseInput.value = format(element.geometry.phase);
      this.syncShapeControl(this.phaseInput);
      this.populateSelectedWaveDetail(element);
    } else if (element.shape === "arc") {
      this.arcStartInput.value = format(element.geometry.startAngle);
      this.arcSweepInput.value = format(element.geometry.sweepAngle);
      this.arcRingsInput.value = String(element.geometry.rings);
      this.arcInnerInput.value = format(element.geometry.innerRadius * 100);
      this.syncShapeControl(this.arcRingsInput);
      this.syncShapeControl(this.arcInnerInput);
    } else if (element.shape === "brace") {
      this.braceVariantInput.value = element.geometry.variant;
      this.braceOrientationInput.value = element.geometry.orientation;
      this.braceDepthInput.value = format(element.geometry.depth * 100);
      this.braceCenterInput.value = format(element.geometry.center * 100);
      this.syncShapeControl(this.braceDepthInput);
      this.syncShapeControl(this.braceCenterInput);
    }
  }

  private populateSelectedWaveDetail(
    element: Extract<KnownDrawingElement, { readonly shape: "wave" }>
  ): void {
    const index = this.detailLevelInput.valueAsNumber;
    const detail = element.geometry.details[index];
    if (detail === undefined) {
      this.detailLevelInput.value = "0";
      return this.populateSelectedWaveDetail(element);
    }
    this.detailStrengthInput.value = format(detail.amplitude * 100);
    this.detailShiftInput.value = format(detail.shift);
    this.syncShapeControl(this.detailLevelInput);
    this.syncShapeControl(this.detailStrengthInput);
    this.syncShapeControl(this.detailShiftInput);
  }

  private commitShape(): void {
    const operation = this.scientificOperation();
    if (operation === null) {
      const current = this.current;
      if (current !== null) {
        this.populateShape(current);
      }
      return;
    }
    this.options.onPreview(null);
    this.options.onCommit([operation]);
  }

  private previewShape(): void {
    this.previewOperation(this.scientificOperation());
  }

  private scientificOperation(): DrawingOperation | null {
    const current = this.current;
    if (this.readonlyMode || current?.type !== "shape") {
      return null;
    }
    let geometry: KnownDrawingElement["geometry"] | null = null;
    if (isOrdinaryShapeElement(current)) {
      let next: OrdinaryBoundsShapeElement = current;
      let valid = true;
      for (const [index, field] of this.ordinaryParameterFields.entries()) {
        const id = field.dataset.shapeControlId;
        const input = this.ordinaryParameterInputs[index];
        if (field.hidden || id === undefined || input === undefined) {
          continue;
        }
        const control = ordinaryShapeControlsFor(next).find(
          (candidate) => candidate.id === id
        );
        const value = input.valueAsNumber;
        if (
          control === undefined ||
          !Number.isFinite(value) ||
          value < control.minimum ||
          value > control.maximum ||
          (control.integer === true && !Number.isSafeInteger(value))
        ) {
          valid = false;
          break;
        }
        next = {
          ...next,
          geometry: control.geometryAt(value)
        } as OrdinaryBoundsShapeElement;
      }
      if (valid) {
        geometry = next.geometry;
        if (
          current.shape === "cycle" &&
          (this.cycleDirectionInput.value === "clockwise" ||
            this.cycleDirectionInput.value === "counterclockwise")
        ) {
          geometry = {
            ...current.geometry,
            ...geometry,
            direction: this.cycleDirectionInput.value
          };
        }
      }
    } else if (current.shape === "axis") {
      const tickStep = this.tickStepInput.valueAsNumber;
      if (Number.isFinite(tickStep) && tickStep >= 1) {
        geometry = { ...current.geometry, tickStep };
      }
    } else if (current.shape === "wave") {
      const cycles = this.cyclesInput.valueAsNumber;
      const phase = this.phaseInput.valueAsNumber;
      const detailIndex = this.detailLevelInput.valueAsNumber;
      const detailPercent = this.detailStrengthInput.valueAsNumber;
      const detailShift = this.detailShiftInput.valueAsNumber;
      if (
        Number.isSafeInteger(cycles) &&
        cycles >= 1 &&
        cycles <= 64 &&
        Number.isFinite(phase) &&
        Number.isSafeInteger(detailIndex) &&
        detailIndex >= 0 &&
        detailIndex < MAX_WAVE_DETAIL_LEVELS &&
        Number.isFinite(detailPercent) &&
        detailPercent >= 0 &&
        detailPercent <= 100 &&
        Number.isFinite(detailShift)
      ) {
        geometry = {
          ...current.geometry,
          cycles,
          phase,
          details: current.geometry.details.map((detail, index) =>
            index === detailIndex
              ? {
                  amplitude: detailPercent / 100,
                  shift: detailShift
                }
              : detail
          )
        };
      }
    } else if (current.shape === "arc") {
      const startAngle = this.arcStartInput.valueAsNumber;
      const sweepAngle = this.arcSweepInput.valueAsNumber;
      const rings = this.arcRingsInput.valueAsNumber;
      const innerPercent = this.arcInnerInput.valueAsNumber;
      if (
        Number.isFinite(startAngle) &&
        Number.isFinite(sweepAngle) &&
        sweepAngle > 0 &&
        sweepAngle < 360 &&
        Number.isSafeInteger(rings) &&
        rings >= 0 &&
        rings <= 64 &&
        Number.isFinite(innerPercent) &&
        innerPercent >= 5 &&
        innerPercent <= 95
      ) {
        geometry = {
          ...current.geometry,
          startAngle,
          sweepAngle,
          rings,
          innerRadius: innerPercent / 100
        };
      }
    } else if (
      current.shape === "brace" &&
      (this.braceVariantInput.value === "curly" ||
        this.braceVariantInput.value === "square") &&
      (this.braceOrientationInput.value === "vertical" ||
        this.braceOrientationInput.value === "horizontal")
    ) {
      const depth = this.braceDepthInput.valueAsNumber;
      const center = this.braceCenterInput.valueAsNumber;
      if (
        !Number.isFinite(depth) ||
        depth < 5 ||
        depth > 100 ||
        !Number.isFinite(center) ||
        center < 10 ||
        center > 90
      ) {
        return null;
      }
      geometry = {
        ...current.geometry,
        variant: this.braceVariantInput.value,
        orientation: this.braceOrientationInput.value,
        depth: depth / 100,
        center: center / 100
      };
    }
    if (geometry === null) {
      return null;
    }
    return { type: "set_geometry", id: current.id, geometry };
  }

  private commitMeasurement(): void {
    const operation = this.measurementOperation();
    if (operation === null) {
      const current = this.current;
      if (current !== null) {
        this.populateMeasurement(current);
      }
      return;
    }
    this.options.onPreview(null);
    this.options.onCommit([operation]);
  }

  private previewMeasurement(): void {
    this.previewOperation(this.measurementOperation());
  }

  private measurementOperation(): DrawingOperation | null {
    const current = this.current;
    if (
      this.readonlyMode ||
      (current?.type !== "dimension" && current?.type !== "angle")
    ) {
      return null;
    }

    const precision = this.precisionInput.valueAsNumber;
    if (
      !Number.isSafeInteger(precision) ||
      precision < 0 ||
      precision > 12
    ) {
      return null;
    }

    if (current.type === "dimension") {
      const scale = this.scaleInput.valueAsNumber;
      if (
        !Number.isFinite(scale) ||
        scale <= 0 ||
        this.dimensionUnitInput.value.length > 32
      ) {
        return null;
      }
      return {
        type: "set_measurement",
        id: current.id,
        measurement: {
          kind: "dimension",
          unit: this.dimensionUnitInput.value,
          scale,
          precision
        }
      };
    }

    if (
      this.angleUnitInput.value !== "degrees" &&
      this.angleUnitInput.value !== "radians"
    ) {
      return null;
    }
    return {
      type: "set_measurement",
      id: current.id,
      measurement: {
        kind: "angle",
        unit: this.angleUnitInput.value,
        precision
      }
    };
  }

  private previewOperation(operation: DrawingOperation | null): void {
    this.options.onPreview(operation === null ? null : [operation]);
  }
}

const textInput = (label: string): HTMLInputElement => {
  const input = document.createElement("input");
  input.type = "text";
  input.setAttribute("aria-label", label);
  return input;
};

const numberInput = (
  label: string,
  minimum?: number
): HTMLInputElement => {
  const input = document.createElement("input");
  input.type = "number";
  input.step = "any";
  if (minimum !== undefined) {
    input.min = String(minimum);
  }
  input.setAttribute("aria-label", label);
  return input;
};

const rangeInput = (
  label: string,
  minimum: number,
  maximum: number,
  step: number
): HTMLInputElement => {
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(minimum);
  input.max = String(maximum);
  input.step = String(step);
  input.value = String(minimum);
  input.setAttribute("aria-label", label);
  syncRangeProgress(input);
  return input;
};

const selectInput = (
  label: string,
  options: readonly (readonly [string, string])[]
): HTMLSelectElement => {
  const select = document.createElement("select");
  select.setAttribute("aria-label", label);
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  return select;
};

let nextInspectorControlId = 0;

const field = (
  label: string,
  primaryControl: HTMLElement,
  renderedControl: HTMLElement,
  kind: InspectorControlKind
): HTMLDivElement => {
  const wrapper = document.createElement("div");
  wrapper.className = "canvas-drawing-inspector__field";
  wrapper.dataset.controlKind = kind;
  const caption = document.createElement("label");
  caption.className = "canvas-drawing-inspector__caption";
  caption.textContent = label;
  const currentId = primaryControl.getAttribute("id");
  const controlId =
    currentId === null
      ? `canvas-drawing-inspector-control-${String(
          ++nextInspectorControlId
        )}`
      : currentId;
  primaryControl.setAttribute("id", controlId);
  caption.setAttribute("for", controlId);
  wrapper.append(caption, renderedControl);
  return wrapper;
};

const valueControl = (
  input: HTMLInputElement,
  suffix: string
): HTMLDivElement => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__value-control";
  const unit = document.createElement("span");
  unit.className = "canvas-drawing-inspector__value-suffix";
  unit.textContent = suffix;
  element.append(input, unit);
  return element;
};

const rangeControl = (
  exactInput: HTMLInputElement,
  range: HTMLInputElement,
  suffix: string
): HTMLDivElement => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__range-control";
  element.append(range, valueControl(exactInput, suffix));
  return element;
};

const stepperControl = (
  input: HTMLInputElement,
  label: string
): StepperControl => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__stepper";
  const decrement = document.createElement("button");
  decrement.type = "button";
  decrement.className = "canvas-drawing-inspector__stepper-button";
  decrement.textContent = "−";
  decrement.setAttribute("aria-label", `Decrease ${label}`);
  const increment = document.createElement("button");
  increment.type = "button";
  increment.className = "canvas-drawing-inspector__stepper-button";
  increment.textContent = "+";
  increment.setAttribute("aria-label", `Increase ${label}`);
  input.classList.add("canvas-drawing-inspector__stepper-value");
  element.append(decrement, input, increment);
  return { element, decrement, increment };
};

const segmentedControl = (
  input: HTMLInputElement,
  options: readonly {
    readonly value: number;
    readonly text: string;
  }[],
  label: string
): SegmentedControl => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__segments";
  input.classList.add("canvas-drawing-inspector__segment-input");
  input.setAttribute("tabindex", "-1");
  const buttons = options.map((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "canvas-drawing-inspector__segment";
    button.textContent = option.text;
    button.setAttribute("aria-label", `${label}: ${option.text}`);
    button.dataset.value = String(option.value);
    button.setAttribute("aria-pressed", "false");
    return button;
  });
  element.append(input, ...buttons);
  return { element, buttons };
};

const sectionTitle = (
  title: string,
  hint?: string
): HTMLDivElement => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__section-title";
  const heading = document.createElement("span");
  heading.className = "canvas-drawing-inspector__section-heading";
  heading.textContent = title;
  element.append(heading);
  if (hint !== undefined) {
    const note = document.createElement("span");
    note.className = "canvas-drawing-inspector__section-hint";
    note.textContent = hint;
    element.append(note);
  }
  return element;
};

const inspectorFieldFor = (
  element: HTMLElement
): HTMLDivElement | null => {
  let current: HTMLElement | null = element;
  while (current !== null) {
    if (current.classList.contains("canvas-drawing-inspector__field")) {
      return current as HTMLDivElement;
    }
    current = current.parentElement;
  }
  return null;
};

const setFieldLabel = (field: HTMLDivElement, label: string): void => {
  const caption = field.querySelector(".canvas-drawing-inspector__caption");
  if (caption !== null) {
    caption.textContent = label;
  }
};

const setFieldSuffix = (field: HTMLDivElement, suffix: string): void => {
  const unit = field.querySelector(
    ".canvas-drawing-inspector__value-suffix"
  );
  if (unit !== null) {
    unit.textContent = suffix;
  }
};

const syncRangeProgress = (range: HTMLInputElement): void => {
  const minimum = numericBound(range.min) ?? 0;
  const maximum = numericBound(range.max) ?? 100;
  const value = range.valueAsNumber;
  const progress =
    Number.isFinite(value) && maximum > minimum
      ? ((Math.min(maximum, Math.max(minimum, value)) - minimum) /
          (maximum - minimum)) *
        100
      : 0;
  range.style.setProperty(
    "--canvas-drawing-range-progress",
    `${String(progress)}%`
  );
};

const syncRangeFromInput = (
  range: HTMLInputElement,
  input: HTMLInputElement
): void => {
  const value = input.valueAsNumber;
  if (Number.isFinite(value)) {
    range.value = formatScrubbed(clampToInput(value, range));
  }
  syncRangeProgress(range);
};

const row = (...children: HTMLElement[]): HTMLDivElement => {
  const element = document.createElement("div");
  element.className = "canvas-drawing-inspector__row";
  element.append(...children);
  return element;
};

const format = (value: number): string =>
  String(Math.round(value * 1_000) / 1_000);

const formatScrubbed = (value: number): string =>
  String(Number(value.toPrecision(12)));

const numericBound = (value: string): number | null => {
  const parsed = Number(value);
  return value.length > 0 && Number.isFinite(parsed) ? parsed : null;
};

const clampToInput = (
  value: number,
  input: HTMLInputElement
): number => {
  const minimum = numericBound(input.min);
  const maximum = numericBound(input.max);
  return Math.min(
    maximum ?? Number.POSITIVE_INFINITY,
    Math.max(minimum ?? Number.NEGATIVE_INFINITY, value)
  );
};
