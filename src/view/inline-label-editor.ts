import { resolvePaint } from "../core/index";
import { drawingLabelPlacement } from "./selection";

import type { KnownDrawingElement, Point } from "../core/index";

export interface InlineLabelClientPlacement {
  readonly point: Point;
  readonly scale: number;
}

export interface InlineLabelEditorOptions {
  readonly parent: HTMLElement;
  readonly getPlacement: (
    id: string
  ) => InlineLabelClientPlacement | null;
  readonly onCommit: (id: string, label: string | null) => void;
  readonly onEditingChange?: (id: string | null) => void;
}

interface ActiveLabelEdit {
  readonly id: string;
  readonly explicitLabel: string | null;
  readonly initialText: string;
  element: KnownDrawingElement;
}

/**
 * One transient, view-local text field placed over the label it edits. The
 * drawing document remains owned by set_label transactions; this class owns
 * only focus, dismissal and the in-progress text.
 */
export class InlineLabelEditor {
  readonly input: HTMLInputElement;
  private active: ActiveLabelEdit | null = null;

  constructor(private readonly options: InlineLabelEditorOptions) {
    this.input = options.parent.ownerDocument.createElement("input");
    this.input.type = "text";
    this.input.maxLength = 10_000;
    this.input.autocomplete = "off";
    this.input.placeholder = "Label";
    this.input.className = "canvas-drawing-inline-label";
    this.input.dataset.drawingLabelEditor = "true";
    this.input.setAttribute("aria-label", "Label");
    this.input.hidden = true;
    this.input.addEventListener("input", () => this.resize());
    this.input.addEventListener("blur", () => this.finish(true));
    this.input.addEventListener("keydown", (event) => {
      if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.finish(event.key === "Enter");
    });
    options.parent.append(this.input);
  }

  get activeId(): string | null {
    return this.active?.id ?? null;
  }

  open(element: KnownDrawingElement): boolean {
    const label = drawingLabelPlacement(element);
    const placement = this.options.getPlacement(element.id);
    if (label === null || placement === null) {
      return false;
    }
    if (this.active?.id === element.id) {
      this.active.element = element;
      this.applyAppearance(element, placement);
      this.input.focus({ preventScroll: true });
      this.input.select();
      return true;
    }
    this.finish(true);
    this.active = {
      id: element.id,
      explicitLabel: element.label ?? null,
      initialText: label.text,
      element
    };
    this.input.value = label.text;
    this.input.hidden = false;
    this.options.onEditingChange?.(element.id);
    this.applyAppearance(element, placement);
    this.input.focus({ preventScroll: true });
    this.input.select();
    return true;
  }

  refresh(element: KnownDrawingElement | null, readonly: boolean): void {
    const active = this.active;
    if (active === null) {
      return;
    }
    const label = element === null ? null : drawingLabelPlacement(element);
    if (
      readonly ||
      element === null ||
      label === null ||
      element.id !== active.id ||
      (element.label ?? null) !== active.explicitLabel ||
      label.text !== active.initialText
    ) {
      this.finish(false);
      return;
    }
    active.element = element;
    this.reposition();
  }

  reposition(): boolean {
    const active = this.active;
    if (active === null) {
      return false;
    }
    const placement = this.options.getPlacement(active.id);
    if (placement === null) {
      return false;
    }
    this.applyAppearance(active.element, placement);
    return true;
  }

  cancel(): void {
    this.finish(false);
  }

  destroy(): void {
    this.finish(false);
    this.input.remove();
  }

  private finish(commit: boolean): void {
    const active = this.active;
    if (active === null) {
      return;
    }
    const value = this.input.value;
    this.active = null;
    this.input.hidden = true;
    this.options.onEditingChange?.(null);
    if (this.input.ownerDocument.activeElement === this.input) {
      this.input.blur();
    }
    if (!commit || value === active.initialText) {
      return;
    }
    const label = value.length === 0 ? null : value;
    if (label !== active.explicitLabel) {
      this.options.onCommit(active.id, label);
    }
  }

  private applyAppearance(
    element: KnownDrawingElement,
    placement: InlineLabelClientPlacement
  ): void {
    const parentBounds = this.options.parent.getBoundingClientRect();
    const scale =
      Number.isFinite(placement.scale) && placement.scale > 0
        ? placement.scale
        : 1;
    this.input.style.left = `${String(placement.point.x - parentBounds.left)}px`;
    this.input.style.top = `${String(placement.point.y - parentBounds.top)}px`;
    this.input.style.fontSize = `${String(
      Math.min(48, Math.max(12, element.style.fontSize * scale))
    )}px`;
    this.input.style.fontFamily =
      element.style.fontFamily ?? "var(--font-text)";
    this.input.style.color = resolvePaint(element.style.stroke, "screen");
    this.resize();
  }

  private resize(): void {
    const characters = Array.from(this.input.value).length;
    this.input.style.width = `${String(
      Math.min(40, Math.max(8, characters + 2))
    )}ch`;
  }
}
