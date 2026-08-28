import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setIcon, setTooltip } from "obsidian";

import { DEFAULT_ELEMENT_STYLE, INK_PALETTE } from "../../src/core/index";
import {
  CONNECTOR_TOOL_DEFINITIONS,
  DrawingToolbar,
  MARKER_WIDTH_STEPS,
  SHAPE_TOOL_DEFINITIONS,
  STROKE_WIDTH_STEPS,
  TOOL_DEFINITIONS
} from "../../src/view/toolbar";
import { FakeDocument, asElement, asParent } from "./fake-dom";

import type { ElementStyle } from "../../src/core/index";
import type { ToolSettingsDisclosure } from "../../src/view/toolbar";
import type {
  StyledToolId,
  ToolId,
  ToolStyle
} from "../../src/view/tool-session";
import type { FakeElement } from "./fake-dom";

interface MockMenuItemRecord {
  title: string;
  swatch: string | null;
  preview: {
    readonly kind: string;
    readonly value: string;
  } | null;
  icon: string | null;
  section: string | null;
  checked: boolean | null;
  disabled: boolean;
  onClick: ((event: MouseEvent | KeyboardEvent) => unknown) | null;
}

interface MockMenuRecord {
  readonly items: MockMenuItemRecord[];
  readonly onHide: (() => unknown)[];
  useNativeMenu: boolean | null;
  showAtPositionCalls: {
    readonly position: {
      readonly x: number;
      readonly y: number;
      readonly width?: number;
      readonly overlap?: boolean;
    };
    readonly ownerDocument: Document | undefined;
  }[];
  hideCalls: number;
  closeCalls: number;
}

const mockMenus = vi.hoisted(() => [] as MockMenuRecord[]);

vi.mock("obsidian", () => {
  class MockMenuItem {
    constructor(private readonly record: MockMenuItemRecord) {}

    setTitle(title: string | DocumentFragment): this {
      if (typeof title === "string") {
        this.record.title = title;
        this.record.swatch = null;
        this.record.preview = null;
        return this;
      }
      const fragment = title as unknown as FakeElement;
      const label = fragment.querySelector(
        "[data-canvas-drawing-menu-label]"
      );
      const swatch = fragment.querySelector(
        "[data-canvas-drawing-menu-swatch]"
      );
      const preview = fragment.querySelector(
        "[data-canvas-drawing-menu-preview]"
      );
      this.record.title =
        label?.dataset.canvasDrawingMenuLabel ?? "";
      this.record.swatch =
        swatch?.dataset.canvasDrawingMenuSwatch ?? null;
      this.record.preview =
        preview === null
          ? null
          : {
              kind: preview.dataset.canvasDrawingMenuPreview ?? "",
              value:
                preview.dataset.canvasDrawingMenuPreviewValue ?? ""
            };
      return this;
    }

    setIcon(icon: string | null): this {
      this.record.icon = icon;
      return this;
    }

    setSection(section: string): this {
      this.record.section = section;
      return this;
    }

    setChecked(checked: boolean | null): this {
      this.record.checked = checked;
      return this;
    }

    setDisabled(disabled: boolean): this {
      this.record.disabled = disabled;
      return this;
    }

    onClick(
      callback: (event: MouseEvent | KeyboardEvent) => unknown
    ): this {
      this.record.onClick = callback;
      return this;
    }
  }

  class MockMenu {
    private readonly record: MockMenuRecord = {
      items: [],
      onHide: [],
      useNativeMenu: null,
      showAtPositionCalls: [],
      hideCalls: 0,
      closeCalls: 0
    };

    constructor() {
      mockMenus.push(this.record);
    }

    addItem(callback: (item: MockMenuItem) => unknown): this {
      const item: MockMenuItemRecord = {
        title: "",
        swatch: null,
        preview: null,
        icon: null,
        section: null,
        checked: null,
        disabled: false,
        onClick: null
      };
      this.record.items.push(item);
      callback(new MockMenuItem(item));
      return this;
    }

    setUseNativeMenu(useNativeMenu: boolean): this {
      this.record.useNativeMenu = useNativeMenu;
      return this;
    }

    onHide(callback: () => unknown): void {
      this.record.onHide.push(callback);
    }

    showAtPosition(
      position: {
        readonly x: number;
        readonly y: number;
        readonly width?: number;
        readonly overlap?: boolean;
      },
      ownerDocument?: Document
    ): this {
      this.record.showAtPositionCalls.push({ position, ownerDocument });
      return this;
    }

    hide(): this {
      this.record.hideCalls += 1;
      for (const callback of this.record.onHide) {
        callback();
      }
      return this;
    }

    close(): void {
      this.record.closeCalls += 1;
    }
  }

  return {
    Menu: MockMenu,
    setIcon: vi.fn(),
    setTooltip: vi.fn()
  };
});

describe("DrawingToolbar discrete style controls", () => {
  beforeEach(() => {
    mockMenus.length = 0;
    vi.clearAllMocks();
    vi.stubGlobal("document", new FakeDocument());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers no native color, range, number or checkbox widgets", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    expect(
      asElement(harness.toolbar.element).querySelectorAll("input, select")
    ).toHaveLength(0);
  });

  it("aims every compact rail control to the right", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("ellipse");

    const calls = vi.mocked(setTooltip).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const [, , options] of calls) {
      expect(options?.placement).toBe("right");
    }
    expect(root(harness).getAttribute("aria-orientation")).toBe("vertical");
  });

  it("presents one menu trigger per style category", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    const pickers = styleRow(harness).querySelectorAll(
      "[data-style-picker]"
    );
    expect(pickers.map((picker) => picker.dataset.stylePicker)).toEqual([
      "ink",
      "width",
      "dash",
      "fill",
      "opacity",
      "plane"
    ]);
    expect(
      pickers.map(
        (picker) => picker.parentElement?.querySelectorAll("button").length
      )
    ).toEqual([1, 1, 1, 1, 1, 1]);
    expect(
      pickers.every(
        (picker) =>
          picker.getAttribute("aria-haspopup") === "menu" &&
          picker.getAttribute("aria-pressed") === null
      )
    ).toBe(true);
    const inkSample = stylePicker(harness, "ink").children[0];
    expect(setIcon).toHaveBeenCalledWith(inkSample, "palette");
    const sections = pickers.map(
      (picker) => picker.dataset.canvasDrawingMenuSection
    );
    expect(new Set(sections).size).toBe(6);
    expect(
      sections.every((section) =>
        /^canvas-drawing-picker-\d+-style-/u.test(section ?? "")
      )
    ).toBe(true);
  });

  it("owns one exact-properties trigger and one flyout anchored to the context row", () => {
    const harness = createToolbar();
    const mount = asElement(harness.toolbar.propertiesMount);
    const trigger = selectionPropertiesTrigger(harness);

    expect(mount.parentElement).toBe(styleRow(harness));
    expect(mount.className).toContain("canvas-drawing-toolbar__properties");
    expect(mount.getAttribute("aria-label")).toBe("Exact properties");
    expect(mount.getAttribute("role")).toBe("dialog");
    expect(mount.dataset.selectionProperties).toBe("panel");
    expect(mount.hidden).toBe(true);
    expect(trigger.dataset.selectionProperties).toBe("trigger");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBe(
      mount.getAttribute("id")
    );
    expect(
      root(harness).children.filter((child) =>
        child.className.includes("canvas-drawing-inspector")
      )
    ).toHaveLength(0);
  });

  it("groups remembered tool families without borrowing a platform skin", () => {
    const harness = createToolbar();
    const row = root(harness).children[0];
    if (row === undefined) {
      throw new Error("missing tool row");
    }
    const reading = row.children.map((group) =>
      group.children.map(
        (child) =>
          child.dataset.tool ??
          child.dataset.toolPicker ??
          (child.dataset.followPeer === "true"
            ? "follow-peer"
            : child.dataset.fileLinks === "true"
              ? "file-links"
              : "control")
      )
    );

    expect(reading).toEqual([
      ["select", "draw", "eraser"],
      ["shape", "connector", "dimension", "angle"],
      ["follow-peer", "file-links"]
    ]);
    expect(
      row.children.every(
        (group) =>
          group.classList.contains("canvas-drawing-toolbar__tool-group") &&
          !group.classList.contains("canvas-control-group") &&
          !group.classList.contains("mod-raised")
      )
    ).toBe(true);
    expect(
      toolRowButtons(harness).every(
        (button) =>
          button.classList.contains("clickable-icon") &&
          !button.classList.contains("canvas-control-item")
      )
    ).toBe(true);
    expect(
      row.querySelectorAll("[data-tool-picker-disclosure]")
    ).toHaveLength(0);
    expect(
      toolRowButtons(harness).filter(
        (button) => button.dataset.tool === "marker"
      )
    ).toHaveLength(0);
    for (const family of ["draw", "shape", "connector"]) {
      const control = one(row, `[data-tool-picker="${family}"]`);
      expect(control.querySelectorAll("button")).toHaveLength(1);
      expect(
        control.querySelector(`[data-tool-picker-primary="${family}"]`)
      ).not.toBeNull();
    }
    expect(
      TOOL_DEFINITIONS.find((definition) => definition.id === "pen")?.icon
    ).toBe("pen-line");
    expect(SHAPE_TOOL_DEFINITIONS.map((definition) => definition.id)).toEqual([
      "rectangle",
      "ellipse",
      "diamond",
      "triangle",
      "hexagon",
      "parallelogram",
      "cylinder",
      "cycle",
      "axis",
      "wave",
      "arc",
      "brace"
    ]);
    expect(
      CONNECTOR_TOOL_DEFINITIONS.map((definition) => definition.id)
    ).toEqual(["line", "arrow", "polyline", "connector"]);
    const defaultConnector = pickerPrimary(harness, "connector");
    expect(defaultConnector.dataset.tool).toBe("arrow");
    expect(defaultConnector.getAttribute("aria-label")).toBe("Arrow");
  });

  it("keeps peer following as one explicit presentation toggle", () => {
    const harness = createToolbar();
    const button = one(toolRow(harness), '[data-follow-peer="true"]');

    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(harness.followPeerChanges).toEqual([true]);

    harness.toolbar.setDisabled(true);
    expect(button.disabled).toBe(false);
    harness.toolbar.setFollowPeer(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps resolved file links as one readonly presentation toggle", () => {
    const harness = createToolbar();
    const button = one(toolRow(harness), '[data-file-links="true"]');

    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(harness.fileLinkChanges).toEqual([false]);

    harness.toolbar.setDisabled(true);
    expect(button.disabled).toBe(false);
    harness.toolbar.setFileLinksVisible(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("reveals mobile tool settings only when the active tool is tapped again", () => {
    const harness = createToolbar(
      document as unknown as FakeDocument,
      { toolSettingsDisclosure: "reselect" }
    );
    const pen = pickerPrimary(harness, "draw");

    pen.click();
    expect(harness.toolChanges).toEqual(["pen"]);
    harness.toolbar.setActiveTool("pen");
    expect(pen.getAttribute("aria-controls")).toBe(
      styleRow(harness).getAttribute("id")
    );
    expect(pen.getAttribute("aria-expanded")).toBe("false");
    expect(styleRow(harness).hidden).toBe(true);

    pen.click();
    expect(harness.toolChanges).toEqual(["pen"]);
    expect(pen.getAttribute("aria-expanded")).toBe("true");
    expect(styleRow(harness).hidden).toBe(false);

    pen.click();
    expect(harness.toolChanges).toEqual(["pen"]);
    expect(pen.getAttribute("aria-expanded")).toBe("false");
    expect(styleRow(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("marker");
    expect(pen.getAttribute("aria-expanded")).toBe("false");
    expect(styleRow(harness).hidden).toBe(true);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:a",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });
    expect(styleRow(harness).hidden).toBe(false);
  });

  it("owns toolbar pointer sequences before Canvas can interpret them", () => {
    const harness = createToolbar();

    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "click",
      "dblclick",
      "contextmenu"
    ]) {
      const event = new Event(type, { bubbles: true });
      const stopPropagation = vi.spyOn(event, "stopPropagation");
      root(harness).dispatchEvent(event);
      expect(stopPropagation, type).toHaveBeenCalledOnce();
    }
  });

  it("keeps disclosed mobile settings open across idempotent host sync", () => {
    const harness = createToolbar(
      document as unknown as FakeDocument,
      { toolSettingsDisclosure: "reselect" }
    );
    const pen = pickerPrimary(harness, "draw");

    harness.toolbar.setActiveTool("pen");
    pen.click();
    expect(styleRow(harness).hidden).toBe(false);

    harness.toolbar.setDisabled(false);
    harness.toolbar.setSelection(null);
    harness.toolbar.setActiveTool("pen");
    stylePicker(harness, "ink").click();

    expect(styleRow(harness).hidden).toBe(false);
    expect(pen.getAttribute("aria-expanded")).toBe("true");
    expect(stylePicker(harness, "ink").getAttribute("aria-expanded")).toBe(
      "true"
    );
  });

  it("opens the family menu from the first contextual parameter button", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("pen");
    const draw = toolTypePicker(harness, "draw");

    expect(firstVisibleStyleButton(harness)).toBe(draw);
    expect(draw.getAttribute("aria-haspopup")).toBe("menu");
    expect(draw.getAttribute("aria-expanded")).toBe("false");

    draw.click();

    const drawMenu = mockMenus[0];
    if (drawMenu === undefined) {
      throw new Error("draw menu was not created");
    }
    expect(draw.getAttribute("aria-expanded")).toBe("true");
    expect(drawMenu.useNativeMenu).toBe(false);
    expect(drawMenu.showAtPositionCalls).toEqual([
      {
        position: { x: 24, y: 0, width: 24, overlap: false },
        ownerDocument: draw.ownerDocument
      }
    ]);
    expect(drawMenu.items.map((item) => item.title)).toEqual([
      "Pen",
      "Marker"
    ]);
    const drawSection = draw.dataset.canvasDrawingMenuSection;
    expect(drawSection).toMatch(/^canvas-drawing-picker-\d+-draw$/u);
    expect(
      drawMenu.items.every((item) => item.section === drawSection)
    ).toBe(true);
    expect(
      drawMenu.items.filter((item) => item.checked).map((item) => item.title)
    ).toEqual(["Pen"]);

    harness.toolbar.setActiveTool("rectangle");
    const shape = toolTypePicker(harness, "shape");

    expect(drawMenu.hideCalls).toBe(1);
    expect(firstVisibleStyleButton(harness)).toBe(shape);
    expect(shape.getAttribute("aria-haspopup")).toBe("menu");
    expect(shape.getAttribute("aria-expanded")).toBe("false");

    shape.click();

    const shapeMenu = mockMenus[1];
    if (shapeMenu === undefined) {
      throw new Error("shape menu was not created");
    }
    expect(shape.getAttribute("aria-expanded")).toBe("true");
    expect(shapeMenu.useNativeMenu).toBe(false);
    expect(shapeMenu.showAtPositionCalls).toEqual([
      {
        position: { x: 24, y: 0, width: 24, overlap: false },
        ownerDocument: shape.ownerDocument
      }
    ]);
    expect(shapeMenu.items.map((item) => item.title)).toEqual(
      SHAPE_TOOL_DEFINITIONS.map((definition) => definition.label)
    );
    const shapeSection = shape.dataset.canvasDrawingMenuSection;
    expect(shapeSection).toMatch(/^canvas-drawing-picker-\d+-shape$/u);
    expect(
      shapeMenu.items.every((item) => item.section === shapeSection)
    ).toBe(true);
    expect(
      shapeMenu.items.filter((item) => item.checked).map((item) => item.title)
    ).toEqual(["Rectangle"]);

    harness.toolbar.setActiveTool("line");
    const connector = toolTypePicker(harness, "connector");
    expect(connector).toBe(shape);
    expect(shapeMenu.hideCalls).toBe(1);
    expect(connector.getAttribute("aria-expanded")).toBe("false");
    expect(firstVisibleStyleButton(harness)).toBe(connector);
    connector.click();

    const connectorMenu = mockMenus[2];
    if (connectorMenu === undefined) {
      throw new Error("connector menu was not created");
    }
    expect(connector.getAttribute("aria-expanded")).toBe("true");
    const connectorSection = connector.dataset.canvasDrawingMenuSection;
    expect(connectorSection).toMatch(
      /^canvas-drawing-picker-\d+-connector$/u
    );
    expect(connectorSection).not.toBe(shapeSection);
    expect(
      connectorMenu.items.every((item) => item.section === connectorSection)
    ).toBe(true);
    expect(connectorMenu.items.map((item) => item.title)).toEqual(
      CONNECTOR_TOOL_DEFINITIONS.map((definition) => definition.label)
    );

    for (const onHide of connectorMenu.onHide) {
      onHide();
    }
    expect(connector.getAttribute("aria-expanded")).toBe("false");
  });

  it("shares one DOM-backed menu owner across tools and style", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");
    const ink = stylePicker(harness, "ink");
    const shape = toolTypePicker(harness, "shape");

    ink.click();
    const inkMenu = mockMenus[0];
    if (inkMenu === undefined) {
      throw new Error("color menu was not created");
    }
    expect(inkMenu.useNativeMenu).toBe(false);
    expect(ink.getAttribute("aria-expanded")).toBe("true");

    shape.click();
    const shapeMenu = mockMenus[1];
    if (shapeMenu === undefined) {
      throw new Error("shape menu was not created");
    }
    expect(inkMenu.hideCalls).toBe(1);
    expect(ink.getAttribute("aria-expanded")).toBe("false");
    expect(shape.getAttribute("aria-expanded")).toBe("true");

    stylePicker(harness, "width").click();
    expect(shapeMenu.hideCalls).toBe(1);
    expect(shape.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a picker from the keyboard in the toolbar owner document", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");
    const disclosure = toolTypePicker(harness, "shape");
    const keydown = new Event("keydown", { cancelable: true });
    Object.defineProperty(keydown, "key", { value: "ArrowDown" });

    expect(disclosure.dispatchEvent(keydown)).toBe(true);

    const menu = mockMenus[0];
    if (menu === undefined) {
      throw new Error("keyboard picker menu was not created");
    }
    expect(keydown.defaultPrevented).toBe(true);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(menu.showAtPositionCalls[0]?.ownerDocument).toBe(
      disclosure.ownerDocument
    );
  });

  it("keeps the whole toolbar and its menu inside a pop-out owner document", () => {
    const mainDocument = document as unknown as FakeDocument;
    const popoutDocument = new FakeDocument();
    const harness = createToolbar(popoutDocument);
    const descendants = root(harness).querySelectorAll(
      "button, div, span"
    );

    expect(mainDocument).not.toBe(popoutDocument);
    expect(root(harness).ownerDocument).toBe(popoutDocument);
    expect(
      descendants.every(
        (candidate) => candidate.ownerDocument === popoutDocument
      )
    ).toBe(true);

    harness.toolbar.setActiveTool("line");
    const disclosure = toolTypePicker(harness, "connector");
    disclosure.click();
    expect(mockMenus[0]?.showAtPositionCalls[0]?.ownerDocument).toBe(
      popoutDocument
    );

    harness.toolbar.setActiveTool("pen");
    stylePicker(harness, "ink").click();
    expect(mockMenus[1]?.showAtPositionCalls[0]?.ownerDocument).toBe(
      popoutDocument
    );
  });

  it("requests tool changes without mutating controlled pressed state", () => {
    const harness = createToolbar();
    const select = toolButton(harness, "select");
    const pen = pickerPrimary(harness, "draw");

    expect(select.getAttribute("aria-pressed")).toBe("true");
    select.click();
    expect(harness.toolChanges).toEqual([null]);
    expect(select.getAttribute("aria-pressed")).toBe("true");

    pen.click();
    expect(harness.toolChanges).toEqual([null, "pen"]);
    expect(pen.getAttribute("aria-pressed")).toBe("false");

    harness.toolbar.setActiveTool("pen");
    expect(pen.getAttribute("aria-pressed")).toBe("true");
    pen.click();
    expect(harness.toolChanges).toEqual([null, "pen", null]);
    expect(pen.getAttribute("aria-pressed")).toBe("true");
  });

  it("remembers externally activated draw variants for shortcuts and commands", () => {
    const harness = createToolbar();
    const primary = pickerPrimary(harness, "draw");

    harness.toolbar.setActiveTool("marker");
    expect(primary.dataset.tool).toBe("marker");
    expect(primary.getAttribute("aria-label")).toBe("Marker");
    expect(primary.getAttribute("aria-pressed")).toBe("true");
    const type = toolTypePicker(harness, "draw");
    expect(type.getAttribute("aria-label")).toContain("Marker");
    type.click();
    expect(
      mockMenus[0]?.items
        .filter((item) => item.checked)
        .map((item) => item.title)
    ).toEqual(["Marker"]);

    harness.toolbar.setActiveTool("select");
    expect(primary.dataset.tool).toBe("marker");
    expect(primary.getAttribute("aria-pressed")).toBe("false");

    primary.click();
    expect(harness.toolChanges).toEqual(["marker"]);
    expect(toolButton(harness, "select").getAttribute("aria-pressed")).toBe(
      "true"
    );

    harness.toolbar.setActiveTool("marker");
    primary.click();
    expect(harness.toolChanges).toEqual(["marker", null]);
    expect(primary.getAttribute("aria-pressed")).toBe("true");
  });

  it("remembers externally activated shape variants for shortcuts and commands", () => {
    const harness = createToolbar();
    const primary = pickerPrimary(harness, "shape");

    harness.toolbar.setActiveTool("ellipse");
    expect(primary.dataset.tool).toBe("ellipse");
    expect(primary.getAttribute("aria-label")).toBe("Ellipse");
    expect(primary.getAttribute("aria-pressed")).toBe("true");
    const type = toolTypePicker(harness, "shape");
    expect(type.getAttribute("aria-label")).toContain("Ellipse");
    type.click();
    expect(
      mockMenus[0]?.items
        .filter((item) => item.checked)
        .map((item) => item.title)
    ).toEqual(["Ellipse"]);

    harness.toolbar.setActiveTool("select");
    expect(primary.dataset.tool).toBe("ellipse");
    expect(primary.getAttribute("aria-pressed")).toBe("false");

    primary.click();
    expect(harness.toolChanges).toEqual(["ellipse"]);
    expect(toolButton(harness, "select").getAttribute("aria-pressed")).toBe(
      "true"
    );

    harness.toolbar.setActiveTool("ellipse");
    primary.click();
    expect(harness.toolChanges).toEqual(["ellipse", null]);
    expect(primary.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps scientific forms inside the remembered shape control", () => {
    const harness = createToolbar();
    const primary = pickerPrimary(harness, "shape");

    harness.toolbar.setActiveTool("wave");
    expect(primary.dataset.tool).toBe("wave");
    expect(primary.getAttribute("aria-label")).toBe("Wave");
    const type = toolTypePicker(harness, "shape");
    type.click();
    const menu = mockMenus[0];
    if (menu === undefined) {
      throw new Error("shape menu was not created");
    }
    expect(menu.items.map((item) => item.title)).toEqual([
      "Rectangle",
      "Ellipse",
      "Diamond",
      "Triangle",
      "Hexagon",
      "Parallelogram",
      "Cylinder",
      "Cycle",
      "Axis",
      "Wave",
      "Arc",
      "Brace"
    ]);
    expect(checkedMenuTitles(menu)).toEqual(["Wave"]);
    expect(root(harness).querySelector('[data-tool-picker="scientific"]')).toBeNull();
  });

  it("routes a checked menu variant through the controlled owner", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");
    const disclosure = toolTypePicker(harness, "shape");
    disclosure.click();

    const menu = mockMenus[0];
    const triangle = menu?.items.find((item) => item.title === "Triangle");
    if (
      menu === undefined ||
      triangle === undefined ||
      triangle.onClick === null
    ) {
      throw new Error("triangle menu item was not created");
    }
    triangle.onClick(new Event("click") as MouseEvent);

    expect(harness.toolChanges).toEqual(["triangle"]);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(menu.hideCalls).toBe(1);
    expect(pickerPrimary(harness, "shape").dataset.tool).toBe("rectangle");

    harness.toolbar.setActiveTool("triangle");
    expect(pickerPrimary(harness, "shape").dataset.tool).toBe("triangle");
    expect(pickerPrimary(harness, "shape").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(toolTypePicker(harness, "shape").getAttribute("aria-label")).toContain(
      "Triangle"
    );
  });

  it("closes and releases an open DOM-backed menu on disable and destroy", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");
    const disclosure = toolTypePicker(harness, "shape");
    disclosure.click();
    const first = mockMenus[0];
    if (first === undefined) {
      throw new Error("shape menu was not created");
    }

    harness.toolbar.setDisabled(true);
    expect(first.hideCalls).toBe(1);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    disclosure.click();
    expect(mockMenus).toHaveLength(1);

    harness.toolbar.setDisabled(false);
    disclosure.click();
    const second = mockMenus[1];
    if (second === undefined) {
      throw new Error("second shape menu was not created");
    }
    harness.toolbar.destroy();
    expect(second.hideCalls).toBe(0);
    expect(second.closeCalls).toBe(1);
  });

  it("reveals one type picker for each active remembered tool family", () => {
    const harness = createToolbar();

    harness.toolbar.setActiveTool("rectangle");
    const shape = toolTypePicker(harness, "shape");
    expect(hiddenByTree(shape, styleRow(harness))).toBe(false);

    harness.toolbar.setActiveTool("pen");
    const draw = toolTypePicker(harness, "draw");
    expect(draw).toBe(shape);
    expect(hiddenByTree(draw, styleRow(harness))).toBe(false);

    harness.toolbar.setActiveTool("eraser");
    expect(hiddenByTree(draw, styleRow(harness))).toBe(true);

    harness.toolbar.setActiveTool("arrow");
    const connector = toolTypePicker(harness, "connector");
    expect(connector).toBe(draw);
    expect(hiddenByTree(connector, styleRow(harness))).toBe(false);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:selected",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });
    expect(hiddenByTree(connector, styleRow(harness))).toBe(true);
  });

  it("chooses the drawing plane from one checked menu", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("pen");
    const plane = stylePicker(harness, "plane");
    const menu = openStyleMenu(harness, "plane");

    expect(plane.dataset.value).toBe("foreground");
    expect(checkedMenuTitles(menu)).toEqual(["Draw in front"]);
    selectMenuItem(menu, "Draw behind");
    expect(harness.drawingPlanes).toEqual(["background"]);
    expect(plane.dataset.value).toBe("background");
    expect(plane.getAttribute("aria-expanded")).toBe("false");
  });

  it("routes the same plane menu to a selection once the row speaks for it", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("pen");
    harness.toolbar.setSelection({
      count: 2,
      exactTargetId: null,
      style: DEFAULT_ELEMENT_STYLE,
      plane: "background",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });

    expect(stylePicker(harness, "plane").dataset.value).toBe("background");
    chooseStyleOption(harness, "plane", "Draw in front");

    expect(harness.selectionPlanes).toEqual(["foreground"]);
    expect(harness.drawingPlanes).toEqual([]);
  });

  it("keeps SVG actions, opacity and plane while hiding inapplicable stroke controls", () => {
    const harness = createToolbar();
    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:svg",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: false,
      supportsFill: false,
      supportsDash: false,
      markerScale: false
    });

    expect(styleGroup(harness, "Color").hidden).toBe(true);
    expect(styleGroup(harness, "Thickness").hidden).toBe(true);
    expect(styleGroup(harness, "Line style").hidden).toBe(true);
    expect(styleGroup(harness, "Fill").hidden).toBe(true);
    expect(styleGroup(harness, "Opacity").hidden).toBe(false);
    expect(styleGroup(harness, "Plane").hidden).toBe(false);
    expect(styleGroup(harness, "Exact properties").hidden).toBe(false);
  });

  it("hides the style row when the active tool paints nothing", () => {
    const harness = createToolbar();

    harness.toolbar.setActiveTool("select");
    expect(styleRow(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("eraser");
    expect(styleRow(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("pen");
    expect(styleRow(harness).hidden).toBe(false);
    expect(styleRow(harness).dataset.scope).toBe("tool");
  });

  it("keeps selection scope accessible without a visible repeated label", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("pen");

    expect(scope(harness).hidden).toBe(true);
    expect(scopeText(harness).textContent).toBe("");

    harness.toolbar.setSelection({
      count: 3,
      exactTargetId: null,
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });

    expect(styleRow(harness).dataset.scope).toBe("selection");
    expect(scope(harness).hidden).toBe(true);
    expect(scopeText(harness).textContent).toBe(
      "Properties for 3 selected drawings"
    );
    expect(styleRow(harness).getAttribute("aria-label")).toBe(
      "Properties for 3 selected drawings"
    );
    expect(styleRow(harness).dataset.selectionCount).toBe("3");
  });

  it("floats the same controls above or below a clamped selection anchor", () => {
    const harness = createToolbar();
    const row = styleRow(harness);
    const parent = root(harness).parentElement;
    if (parent === null) {
      throw new Error("toolbar parent is unavailable");
    }
    const ink = stylePicker(harness, "ink");
    parent.setBoundingClientRect(
      domRect(100, 50, 900, 650)
    );
    root(harness).setBoundingClientRect(
      domRect(116, 200, 150, 500)
    );
    row.setBoundingClientRect(domRect(0, 0, 240, 34));

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:shape",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    harness.toolbar.setSelectionAnchor(
      domRect(300, 300, 500, 400) as DOMRectReadOnly
    );

    expect(row.dataset.positioned).toBe("true");
    expect(row.dataset.placement).toBe("above");
    expect(
      row.style.getPropertyValue("--canvas-drawing-selection-left")
    ).toBe("284px");
    expect(
      row.style.getPropertyValue("--canvas-drawing-selection-top")
    ).toBe("100px");
    expect(stylePicker(harness, "ink")).toBe(ink);
    expect(
      asElement(harness.toolbar.propertiesMount).style.getPropertyValue(
        "--canvas-drawing-properties-max-height"
      )
    ).toBe("192px");
    expect(
      asElement(harness.toolbar.propertiesMount).style.getPropertyValue(
        "--canvas-drawing-properties-max-width"
      )
    ).toBe("784px");

    harness.toolbar.setSelectionAnchor(
      domRect(100, 52, 120, 80) as DOMRectReadOnly
    );
    expect(row.dataset.positioned).toBe("true");
    expect(row.dataset.placement).toBe("below");
    expect(
      row.style.getPropertyValue("--canvas-drawing-selection-left")
    ).toBe("182px");
    expect(
      asElement(harness.toolbar.propertiesMount).style.getPropertyValue(
        "--canvas-drawing-properties-max-height"
      )
    ).toBe("512px");

    harness.toolbar.setSelectionAnchor(
      domRect(-200, 100, 50, 200) as DOMRectReadOnly
    );
    expect(row.dataset.positioned).toBe("false");
    expect(row.dataset.placement).toBeUndefined();
  });

  it("routes duplicate and delete selection actions to the session owner", () => {
    const harness = createToolbar();
    const duplicate = one(
      root(harness),
      '[data-selection-action="duplicate"]'
    );
    const deletion = one(
      root(harness),
      '[data-selection-action="delete"]'
    );

    expect(hiddenByTree(duplicate, styleRow(harness))).toBe(true);
    expect(hiddenByTree(deletion, styleRow(harness))).toBe(true);
    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:a",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    expect(hiddenByTree(duplicate, styleRow(harness))).toBe(false);
    expect(hiddenByTree(deletion, styleRow(harness))).toBe(false);

    duplicate.click();
    deletion.click();
    expect(harness.selectionDuplicates).toEqual(["duplicate"]);
    expect(harness.selectionDeletes).toEqual(["delete"]);
  });

  it("exposes native alignment and distribution only when selection can use them", () => {
    const harness = createToolbar();
    const arrange = one(
      root(harness),
      '[data-selection-action="arrange"]'
    );
    harness.toolbar.setSelection({
      count: 3,
      exactTargetId: null,
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });

    arrange.click();
    const menu = mockMenus[0];
    expect(menu?.items.map((item) => item.title)).toEqual([
      "Align horizontal centers",
      "Align vertical centers",
      "Distribute horizontally",
      "Distribute vertically"
    ]);
    if (menu === undefined) {
      throw new Error("arrange menu was not created");
    }
    selectMenuItem(menu, "Align horizontal centers");
    expect(harness.selectionArrangements).toEqual(["center-x"]);

    arrange.click();
    const reopenedMenu = mockMenus[1];
    if (reopenedMenu === undefined) {
      throw new Error("arrange menu was not reopened");
    }
    selectMenuItem(reopenedMenu, "Distribute vertically");
    expect(harness.selectionArrangements).toEqual([
      "center-x",
      "distribute-vertical"
    ]);
  });

  it("routes a style change to the tool or to the selection, never both", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    chooseStyleOption(harness, "ink", "Red");
    expect(harness.toolStyles).toEqual([
      ["rectangle", expect.objectContaining({ stroke: "red" })]
    ]);
    expect(harness.selectionPatches).toEqual([]);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:selected",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    chooseStyleOption(harness, "ink", "Green");

    expect(harness.selectionPatches).toEqual([{ stroke: "green" }]);
    expect(harness.toolStyles).toHaveLength(1);
  });

  it("keeps fill on the same ink as the outline", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    chooseStyleOption(harness, "fill", "Filled");
    chooseStyleOption(harness, "ink", "Purple");

    const [, style] = harness.toolStyles.at(-1) ?? [];
    expect(style).toMatchObject({ stroke: "purple", fill: "purple" });
  });

  it("offers fill only where the target can carry it", () => {
    const harness = createToolbar();

    harness.toolbar.setActiveTool("rectangle");
    expect(fillGroup(harness).hidden).toBe(false);

    harness.toolbar.setActiveTool("polyline");
    expect(fillGroup(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("cycle");
    expect(fillGroup(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("wave");
    expect(fillGroup(harness).hidden).toBe(true);

    harness.toolbar.setActiveTool("pen");
    expect(fillGroup(harness).hidden).toBe(true);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:selected",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: true,
      markerScale: false
    });
    expect(fillGroup(harness).hidden).toBe(true);
  });

  it("does not offer a line pattern for filled freehand outlines", () => {
    const harness = createToolbar();

    harness.toolbar.setActiveTool("pen");
    expect(styleGroup(harness, "Line style").hidden).toBe(true);

    harness.toolbar.setActiveTool("line");
    expect(styleGroup(harness, "Line style").hidden).toBe(false);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:stroke",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: false,
      supportsDash: false,
      markerScale: false
    });
    expect(styleGroup(harness, "Line style").hidden).toBe(true);
  });

  it("scales thickness steps to the instrument", () => {
    const harness = createToolbar();

    harness.toolbar.setActiveTool("pen");
    chooseStyleOption(harness, "width", "Thick");
    expect(harness.toolStyles.at(-1)?.[1].strokeWidth).toBe(
      STROKE_WIDTH_STEPS[2]
    );

    harness.toolbar.setActiveTool("marker");
    chooseStyleOption(harness, "width", "Thick");
    expect(harness.toolStyles.at(-1)?.[1].strokeWidth).toBe(
      MARKER_WIDTH_STEPS[2]
    );
  });

  it("reflects the current style on one trigger and one checked item", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("pen");
    harness.toolbar.setStyle("pen", {
      ...DEFAULT_ELEMENT_STYLE,
      stroke: "cyan",
      strokeWidth: STROKE_WIDTH_STEPS[1],
      opacity: 0.6,
      dash: [8, 6]
    });

    expect(stylePicker(harness, "ink").dataset.value).toBe("cyan");
    expect(stylePicker(harness, "width").dataset.value).toBe("1");
    expect(stylePicker(harness, "dash").dataset.value).toBe("dashed");
    expect(stylePicker(harness, "opacity").dataset.value).toBe("0.6");
    expect(
      checkedMenuTitles(openStyleMenu(harness, "ink"))
    ).toEqual(["Cyan"]);
    expect(
      checkedMenuTitles(openStyleMenu(harness, "width"))
    ).toEqual(["Medium"]);
    expect(
      checkedMenuTitles(openStyleMenu(harness, "opacity"))
    ).toEqual(["60%"]);

    harness.toolbar.setActiveTool("line");
    harness.toolbar.setStyle("line", {
      ...DEFAULT_ELEMENT_STYLE,
      dash: [8, 6]
    });
    expect(
      checkedMenuTitles(openStyleMenu(harness, "dash"))
    ).toEqual(["Dashed"]);
  });

  it("shows fill and line-pattern choices as distinct visual samples", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    const fill = openStyleMenu(harness, "fill").items;
    expect(fill.map((item) => item.preview)).toEqual([
      { kind: "fill", value: "none" },
      { kind: "fill", value: "solid" }
    ]);
    expect(fill.map((item) => item.icon)).toEqual([null, null]);

    const dash = openStyleMenu(harness, "dash").items;
    expect(dash.map((item) => item.preview)).toEqual([
      { kind: "dash", value: "solid" },
      { kind: "dash", value: "dashed" },
      { kind: "dash", value: "dotted" }
    ]);
    expect(dash.map((item) => item.icon)).toEqual([null, null, null]);
  });

  it("carries the whole Obsidian Canvas palette in the color menu", () => {
    const harness = createToolbar();
    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:shape",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });

    const items = openStyleMenu(harness, "ink").items;
    expect(items.map((item) => item.title)).toEqual(
      INK_PALETTE.map((definition) => definition.label)
    );
    expect(items.map((item) => item.swatch)).toEqual(
      INK_PALETTE.map((definition) => definition.screenStroke)
    );
    expect(items.every((item) => item.icon === null)).toBe(true);
  });

  it("stops editing while the host is readonly and resumes afterwards", () => {
    const harness = createToolbar();
    harness.toolbar.setActiveTool("rectangle");

    harness.toolbar.setDisabled(true);
    expect(styleRow(harness).hidden).toBe(true);
    stylePicker(harness, "ink").click();
    expect(mockMenus).toHaveLength(0);
    expect(harness.toolStyles).toEqual([]);

    harness.toolbar.setDisabled(false);
    expect(styleRow(harness).hidden).toBe(false);
    chooseStyleOption(harness, "ink", "Red");
    expect(harness.toolStyles).toHaveLength(1);
  });

  it("keeps exact properties open for the same target and closes on target change", () => {
    const harness = createToolbar();
    const trigger = selectionPropertiesTrigger(harness);
    const panel = asElement(harness.toolbar.propertiesMount);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:a",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    trigger.click();

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(panel.dataset.open).toBe("true");

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:a",
      style: { ...DEFAULT_ELEMENT_STYLE, strokeWidth: 4 },
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);

    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:b",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
    expect(panel.dataset.open).toBe("false");

    trigger.click();
    harness.toolbar.setSelection(null);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
  });

  it("makes menus and exact properties mutually exclusive", () => {
    const harness = createToolbar();
    harness.toolbar.setSelection({
      count: 1,
      exactTargetId: "draw:a",
      style: DEFAULT_ELEMENT_STYLE,
      plane: "foreground",
      supportsStroke: true,
      supportsFill: true,
      supportsDash: true,
      markerScale: false
    });
    const trigger = selectionPropertiesTrigger(harness);
    const panel = asElement(harness.toolbar.propertiesMount);

    trigger.click();
    stylePicker(harness, "ink").click();
    expect(panel.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(stylePicker(harness, "ink").getAttribute("aria-expanded")).toBe(
      "true"
    );

    trigger.click();
    expect(mockMenus[0]?.hideCalls).toBe(1);
    expect(stylePicker(harness, "ink").getAttribute("aria-expanded")).toBe(
      "false"
    );
    expect(panel.hidden).toBe(false);

    harness.toolbar.setDisabled(true);
    expect(panel.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });


});

interface Harness {
  readonly toolbar: DrawingToolbar;
  readonly toolChanges: (ToolId | null)[];
  readonly drawingPlanes: string[];
  readonly selectionPlanes: string[];
  readonly toolStyles: [StyledToolId, ToolStyle][];
  readonly selectionPatches: Partial<ElementStyle>[];
  readonly selectionDuplicates: string[];
  readonly selectionDeletes: string[];
  readonly selectionArrangements: string[];
  readonly followPeerChanges: boolean[];
  readonly fileLinkChanges: boolean[];
}

function createToolbar(
  ownerDocument = document as unknown as FakeDocument,
  toolbarOptions: {
    readonly toolSettingsDisclosure?: ToolSettingsDisclosure;
  } = {}
): Harness {
  const toolChanges: (ToolId | null)[] = [];
  const drawingPlanes: string[] = [];
  const selectionPlanes: string[] = [];
  const toolStyles: [StyledToolId, ToolStyle][] = [];
  const selectionPatches: Partial<ElementStyle>[] = [];
  const selectionDuplicates: string[] = [];
  const selectionDeletes: string[] = [];
  const selectionArrangements: string[] = [];
  const followPeerChanges: boolean[] = [];
  const fileLinkChanges: boolean[] = [];
  const toolbar = new DrawingToolbar({
    parent: asParent(ownerDocument.createElement("div")),
    ...toolbarOptions,
    onToolChange: (tool) => toolChanges.push(tool),
    onDrawingPlaneChange: (plane) => drawingPlanes.push(plane),
    onSelectionPlaneChange: (plane) => selectionPlanes.push(plane),
    onToolStyleChange: (tool, style) => toolStyles.push([tool, style]),
    onSelectionStyleChange: (patch) => selectionPatches.push(patch),
    onDuplicateSelection: () => selectionDuplicates.push("duplicate"),
    onDeleteSelection: () => selectionDeletes.push("delete"),
    onArrangeSelection: (action) => selectionArrangements.push(action),
    onFollowPeerChange: (enabled) => followPeerChanges.push(enabled),
    onFileLinksVisibleChange: (visible) => fileLinkChanges.push(visible)
  });
  return {
    toolbar,
    toolChanges,
    drawingPlanes,
    selectionPlanes,
    toolStyles,
    selectionPatches,
    selectionDuplicates,
    selectionDeletes,
    selectionArrangements,
    followPeerChanges,
    fileLinkChanges
  };
}

function root(harness: Harness): FakeElement {
  return asElement(harness.toolbar.element);
}

function toolRow(harness: Harness): FakeElement {
  const row = root(harness).children[0];
  if (row === undefined) {
    throw new Error("missing tool row");
  }
  return row;
}

function toolRowButtons(harness: Harness): FakeElement[] {
  return toolRow(harness).querySelectorAll("button");
}

function toolButton(harness: Harness, tool: string): FakeElement {
  const button = toolRowButtons(harness).find(
    (button) =>
      button.dataset.tool === tool &&
      button.dataset.toolPickerPrimary === undefined
  );
  if (button === undefined) {
    throw new Error(`missing direct tool ${tool}`);
  }
  return button;
}

function pickerPrimary(harness: Harness, picker: string): FakeElement {
  return one(
    root(harness),
    `[data-tool-picker-primary="${picker}"]`
  );
}

function toolTypePicker(harness: Harness, picker: string): FakeElement {
  return one(
    root(harness),
    `[data-tool-type-picker="${picker}"]`
  );
}

function styleRow(harness: Harness): FakeElement {
  const row = root(harness).children.find((child) =>
    child.className.includes("__style")
  );
  if (row === undefined) {
    throw new Error("missing style row");
  }
  return row;
}

function firstVisibleStyleButton(harness: Harness): FakeElement | undefined {
  const row = styleRow(harness);
  return row
    .querySelectorAll("button")
    .find((button) => !hiddenByTree(button, row));
}

function styleGroup(harness: Harness, label: string): FakeElement {
  const group = styleRow(harness)
    .querySelectorAll("div")
    .find((child) => child.getAttribute("aria-label") === label);
  if (group === undefined) {
    throw new Error(`missing style group ${label}`);
  }
  return group;
}

function selectionPropertiesTrigger(harness: Harness): FakeElement {
  return one(
    root(harness),
    '[data-selection-properties="trigger"]'
  );
}

function scopeText(harness: Harness): FakeElement {
  const node = scope(harness)
    .querySelectorAll("span")
    .find((child) => child.className.includes("__scope-text"));
  if (node === undefined) {
    throw new Error("missing scope label");
  }
  return node;
}

function scope(harness: Harness): FakeElement {
  const node = styleRow(harness)
    .querySelectorAll("span")
    .find((child) => child.className.includes("__scope"));
  if (node === undefined) {
    throw new Error("missing scope");
  }
  return node;
}

function fillGroup(harness: Harness): FakeElement {
  const group = styleRow(harness)
    .querySelectorAll("div")
    .find((child) => child.getAttribute("aria-label") === "Fill");
  if (group === undefined) {
    throw new Error("missing fill group");
  }
  return group;
}

function stylePicker(
  harness: Harness,
  id: string
): FakeElement {
  return one(root(harness), `[data-style-picker="${id}"]`);
}

function openStyleMenu(
  harness: Harness,
  id: string
): MockMenuRecord {
  stylePicker(harness, id).click();
  const menu = mockMenus.at(-1);
  if (menu === undefined) {
    throw new Error(`style menu "${id}" did not open`);
  }
  return menu;
}

function chooseStyleOption(
  harness: Harness,
  id: string,
  title: string
): void {
  selectMenuItem(openStyleMenu(harness, id), title);
}

function checkedMenuTitles(menu: MockMenuRecord): string[] {
  return menu.items
    .filter((item) => item.checked)
    .map((item) => item.title);
}

function selectMenuItem(menu: MockMenuRecord, title: string): void {
  const item = menu.items.find((candidate) => candidate.title === title);
  if (item?.onClick === null || item?.onClick === undefined) {
    throw new Error(`menu item "${title}" is unavailable`);
  }
  item.onClick(new Event("click") as MouseEvent);
}

function one(element: FakeElement, selector: string): FakeElement {
  const found = element.querySelector(selector);
  if (found === null) {
    throw new Error(`missing ${selector}`);
  }
  return found;
}

function hiddenByTree(element: FakeElement, boundary: FakeElement): boolean {
  let current: FakeElement | null = element;
  while (current !== null) {
    if (current.hidden) {
      return true;
    }
    if (current === boundary) {
      return false;
    }
    current = current.parentElement;
  }
  return true;
}

function domRect(
  left: number,
  top: number,
  right: number,
  bottom: number
): Omit<DOMRect, "toJSON"> {
  return {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top
  };
}
