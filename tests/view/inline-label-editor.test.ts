import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InlineLabelEditor } from "../../src/view/inline-label-editor";
import { dimension, shape } from "../core/fixtures";
import {
  FakeDocument,
  asElement,
  asParent
} from "./fake-dom";

describe("InlineLabelEditor", () => {
  let ownerDocument: FakeDocument;

  beforeEach(() => {
    ownerDocument = new FakeDocument();
    vi.stubGlobal("document", ownerDocument);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens directly over the label and commits Enter as one value", () => {
    const harness = createEditor(ownerDocument);
    const element = {
      ...shape("draw:label", 0, 0),
      label: "Period"
    };

    expect(harness.editor.open(element)).toBe(true);
    expect(harness.editor.input.hidden).toBe(false);
    expect(ownerDocument.activeElement).toBe(
      asElement(harness.editor.input)
    );
    expect(harness.editor.input.selectionStart).toBe(0);
    expect(harness.editor.input.selectionEnd).toBe("Period".length);
    expect(harness.editor.input.style.left).toBe("200px");
    expect(harness.editor.input.style.top).toBe("150px");

    harness.editor.input.value = "Frame";
    harness.editor.input.dispatchEvent(new Event("input"));
    harness.editor.input.dispatchEvent(keyEvent("Enter"));

    expect(harness.commits).toEqual([
      { id: element.id, label: "Frame" }
    ]);
    expect(harness.editing).toEqual([element.id, null]);
    expect(harness.editor.input.hidden).toBe(true);
  });

  it("commits on blur and cancels on Escape", () => {
    const harness = createEditor(ownerDocument);
    const element = shape("draw:blurred", 0, 0);

    harness.editor.open(element);
    harness.editor.input.value = "Committed";
    harness.editor.input.blur();
    expect(harness.commits).toEqual([
      { id: element.id, label: "Committed" }
    ]);

    harness.editor.open({ ...element, label: "Existing" });
    harness.editor.input.value = "Discarded";
    harness.editor.input.dispatchEvent(keyEvent("Escape"));
    expect(harness.commits).toHaveLength(1);
  });

  it("does not freeze an unchanged computed measurement label", () => {
    const harness = createEditor(ownerDocument);
    const element = dimension("draw:measurement");

    harness.editor.open(element);
    expect(harness.editor.input.value).toMatch(/mm$/u);
    harness.editor.input.dispatchEvent(keyEvent("Enter"));

    expect(harness.commits).toEqual([]);
  });

  it("follows the viewport and cancels a conflicting external label", () => {
    let placement = {
      point: { x: 300, y: 200 },
      scale: 1
    };
    const harness = createEditor(ownerDocument, () => placement);
    const element = shape("draw:moving-label", 0, 0);
    harness.editor.open(element);

    placement = { point: { x: 420, y: 260 }, scale: 2 };
    expect(harness.editor.reposition()).toBe(true);
    expect(harness.editor.input.style.left).toBe("320px");
    expect(harness.editor.input.style.top).toBe("210px");
    expect(harness.editor.input.style.fontSize).toBe("32px");

    harness.editor.input.value = "Local draft";
    harness.editor.refresh(
      { ...element, label: "External value" },
      false
    );
    expect(harness.editor.activeId).toBeNull();
    expect(harness.commits).toEqual([]);
  });
});

function createEditor(
  ownerDocument: FakeDocument,
  getPlacement = () => ({
    point: { x: 300, y: 200 },
    scale: 1
  })
): {
  readonly editor: InlineLabelEditor;
  readonly commits: { readonly id: string; readonly label: string | null }[];
  readonly editing: (string | null)[];
} {
  const parent = ownerDocument.createElement("div");
  parent.setBoundingClientRect({ left: 100, top: 50 });
  const commits: { id: string; label: string | null }[] = [];
  const editing: (string | null)[] = [];
  const editor = new InlineLabelEditor({
    parent: asParent(parent),
    getPlacement,
    onCommit: (id, label) => commits.push({ id, label }),
    onEditingChange: (id) => editing.push(id)
  });
  return { editor, commits, editing };
}

function keyEvent(key: string): KeyboardEvent {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperties(event, {
    isComposing: { value: false },
    key: { value: key }
  });
  return event as KeyboardEvent;
}
