import { Menu, setIcon, setTooltip } from "obsidian";

import { INK_PALETTE } from "../core/index";
import {
  DEFAULT_MARKER_STYLE,
  DEFAULT_PEN_STYLE,
  DEFAULT_SHAPE_STYLE,
  TOOL_IDS
} from "./tool-session";

import type { DrawingPlane, ElementStyle } from "../core/index";
import type { StyledToolId, ToolId, ToolStyle } from "./tool-session";

export type ToolGroup =
  | "select"
  | "draw"
  | "shape"
  | "connector"
  | "measure";

export interface ToolDefinition {
  readonly id: ToolId;
  readonly label: string;
  readonly icon: string;
  readonly group: ToolGroup;
  readonly shortcut?: string;
}

export type SelectionArrangeAction =
  | "center-x"
  | "center-y"
  | "distribute-horizontal"
  | "distribute-vertical";

export type ToolSettingsDisclosure = "always" | "reselect";

const SELECT_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "select", label: "Select", icon: "mouse-pointer-2", group: "select", shortcut: "V" },
];

const DRAW_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "pen", label: "Pen", icon: "pen-line", group: "draw", shortcut: "P" },
  { id: "marker", label: "Marker", icon: "highlighter", group: "draw", shortcut: "M" }
];

const ERASER_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "eraser", label: "Eraser", icon: "eraser", group: "draw", shortcut: "E" }
];

const ORDINARY_SHAPE_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "rectangle", label: "Rectangle", icon: "square", group: "shape", shortcut: "R" },
  { id: "ellipse", label: "Ellipse", icon: "circle", group: "shape", shortcut: "O" },
  { id: "diamond", label: "Diamond", icon: "diamond", group: "shape", shortcut: "D" },
  { id: "triangle", label: "Triangle", icon: "triangle", group: "shape" },
  { id: "hexagon", label: "Hexagon", icon: "hexagon", group: "shape" },
  {
    id: "parallelogram",
    label: "Parallelogram",
    icon: "panels-top-left",
    group: "shape"
  },
  { id: "cylinder", label: "Cylinder", icon: "cylinder", group: "shape" },
  { id: "cycle", label: "Cycle", icon: "refresh-cw", group: "shape" }
];

const SCIENTIFIC_SHAPE_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "axis", label: "Axis", icon: "move-up-right", group: "shape" },
  { id: "wave", label: "Wave", icon: "waves", group: "shape" },
  { id: "arc", label: "Arc", icon: "circle-dashed", group: "shape" },
  { id: "brace", label: "Brace", icon: "braces", group: "shape" }
];

/** Every bounded form lives behind the one native-style Shape picker. */
export const SHAPE_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  ...ORDINARY_SHAPE_TOOL_DEFINITIONS,
  ...SCIENTIFIC_SHAPE_TOOL_DEFINITIONS
];

export const CONNECTOR_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "line", label: "Line", icon: "minus", group: "connector", shortcut: "L" },
  { id: "arrow", label: "Arrow", icon: "arrow-right", group: "connector", shortcut: "A" },
  { id: "polyline", label: "Polyline", icon: "waypoints", group: "connector", shortcut: "Y" },
  { id: "connector", label: "Connector", icon: "git-branch", group: "connector", shortcut: "C" }
];

const MEASURE_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "dimension", label: "Dimension", icon: "ruler", group: "measure", shortcut: "I" },
  { id: "angle", label: "Angle", icon: "drafting-compass", group: "measure", shortcut: "G" }
];

/**
 * Complete public vocabulary. Drawing, shape and connector variants remain
 * real tools, but the main rail presents each family through one remembered
 * control.
 */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  ...SELECT_TOOL_DEFINITIONS,
  ...DRAW_TOOL_DEFINITIONS,
  ...ERASER_TOOL_DEFINITIONS,
  ...SHAPE_TOOL_DEFINITIONS,
  ...CONNECTOR_TOOL_DEFINITIONS,
  ...MEASURE_TOOL_DEFINITIONS
];

type ToolPickerId = "draw" | "shape" | "connector";
type StylePickerId =
  | "ink"
  | "width"
  | "dash"
  | "fill"
  | "opacity"
  | "plane";

interface ToolPickerDefinition {
  readonly id: ToolPickerId;
  readonly label: string;
  readonly defaultTool: ToolId;
  readonly tools: readonly ToolDefinition[];
}

const TOOL_PICKER_DEFINITIONS: readonly ToolPickerDefinition[] = [
  {
    id: "draw",
    label: "Drawing tool",
    defaultTool: "pen",
    tools: DRAW_TOOL_DEFINITIONS
  },
  {
    id: "shape",
    label: "Shape",
    defaultTool: "rectangle",
    tools: SHAPE_TOOL_DEFINITIONS
  },
  {
    id: "connector",
    label: "Connector",
    defaultTool: "arrow",
    tools: CONNECTOR_TOOL_DEFINITIONS
  }
];

const PLANE_DEFINITIONS: readonly {
  readonly plane: DrawingPlane;
  readonly label: string;
  readonly icon: string;
}[] = [
  { plane: "foreground", label: "Draw in front", icon: "bring-to-front" },
  { plane: "background", label: "Draw behind", icon: "send-to-back" }
];

/**
 * Discrete steps, not continuous ranges: a person picks a stroke they can see,
 * not a number they have to imagine. Marker steps live on their own scale
 * because a highlighter and a pen are not the same instrument.
 */
export const STROKE_WIDTH_STEPS = [2, 4, 8] as const;
export const MARKER_WIDTH_STEPS = [10, 18, 28] as const;
const OPACITY_STEPS = [1, 0.6, 0.3] as const;

export type DashName = "solid" | "dashed" | "dotted";

const DASH_PATTERNS: Readonly<Record<DashName, readonly number[]>> = {
  solid: [],
  dashed: [8, 6],
  dotted: [2, 5]
};

const dashNameOf = (dash: readonly number[]): DashName => {
  const first = dash[0];
  if (first === undefined) {
    return "solid";
  }
  return first <= 2 ? "dotted" : "dashed";
};

/** What the style row is currently editing. */
export interface SelectionStyleContext {
  readonly count: number;
  /** The one element whose exact properties may be edited, otherwise null. */
  readonly exactTargetId: string | null;
  readonly style: ElementStyle;
  readonly plane: DrawingPlane;
  readonly supportsStroke: boolean;
  readonly supportsFill: boolean;
  readonly supportsDash: boolean;
  readonly markerScale: boolean;
}

export interface DrawingToolbarOptions {
  readonly parent: HTMLElement;
  readonly toolSettingsDisclosure?: ToolSettingsDisclosure;
  readonly initialTool?: ToolId;
  readonly initialPlane?: DrawingPlane;
  readonly initialFollowPeer?: boolean;
  readonly initialFileLinksVisible?: boolean;
  readonly initialStyles?: Partial<Record<ToolId, ToolStyle>>;
  readonly onToolChange: (tool: ToolId | null) => void;
  readonly onDrawingPlaneChange: (plane: DrawingPlane) => void;
  readonly onSelectionPlaneChange: (plane: DrawingPlane) => void;
  readonly onToolStyleChange: (tool: StyledToolId, style: ToolStyle) => void;
  readonly onSelectionStyleChange: (patch: Partial<ElementStyle>) => void;
  readonly onDuplicateSelection: () => void;
  readonly onDeleteSelection: () => void;
  readonly onArrangeSelection: (action: SelectionArrangeAction) => void;
  readonly onFollowPeerChange?: (enabled: boolean) => void;
  readonly onFileLinksVisibleChange?: (visible: boolean) => void;
}

interface ToolPickerState {
  readonly definition: ToolPickerDefinition;
  readonly primary: HTMLButtonElement;
  readonly menuSection: string;
  rememberedTool: ToolId;
}

interface StylePickerState {
  readonly button: HTMLButtonElement;
  readonly sample: HTMLSpanElement;
  readonly menuSection: string;
}

interface OpenMenuState {
  readonly trigger: HTMLButtonElement;
  readonly menu: Menu;
}

interface MenuChoice {
  readonly title: string;
  readonly icon?: string;
  readonly swatch?: string;
  readonly preview?: {
    readonly kind: "dash" | "fill";
    readonly value: string;
    readonly ink: string;
  };
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly select: () => void;
}

interface SelectionAnchor {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

let nextToolbarInstance = 0;

const TOOLBAR_INTERACTION_EVENTS = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "click",
  "dblclick",
  "contextmenu"
] as const;

const ownToolbarInteraction = (event: Event): void => {
  event.stopPropagation();
};

/**
 * Compact view-local toolbar. Tool choice is controlled: clicks request the
 * next tool, while `setActiveTool()` is the only authority that changes what
 * appears pressed and what each family control remembers.
 */
export class DrawingToolbar {
  readonly element: HTMLDivElement;
  readonly propertiesMount: HTMLDivElement;
  private readonly ownerDocument: Document;
  private readonly menuScope = `canvas-drawing-picker-${String(
    ++nextToolbarInstance
  )}`;
  private readonly toolButtons = new Map<ToolId, HTMLButtonElement>();
  private readonly toolPickers = new Map<ToolPickerId, ToolPickerState>();
  private readonly stylePickers = new Map<StylePickerId, StylePickerState>();
  private readonly styleRow: HTMLDivElement;
  private readonly scope: HTMLSpanElement;
  private readonly scopeIcon: HTMLSpanElement;
  private readonly scopeText: HTMLSpanElement;
  private readonly toolTypeGroup: HTMLDivElement;
  private readonly toolTypeButton: HTMLButtonElement;
  private readonly selectionActions: HTMLDivElement;
  private readonly arrangeSelectionButton: HTMLButtonElement;
  private readonly inkGroup: HTMLDivElement;
  private readonly widthGroup: HTMLDivElement;
  private readonly dashGroup: HTMLDivElement;
  private readonly fillGroup: HTMLDivElement;
  private readonly propertiesGroup: HTMLDivElement;
  private readonly propertiesButton: HTMLButtonElement;
  private readonly followPeerButton: HTMLButtonElement;
  private readonly fileLinksButton: HTMLButtonElement;
  private readonly styles = new Map<ToolId, ToolStyle>();
  private activeTool: ToolId;
  private activePlane: DrawingPlane;
  private selection: SelectionStyleContext | null = null;
  private openMenu: OpenMenuState | null = null;
  private propertiesOpen = false;
  private toolSettingsOpen = false;
  private disabled = false;
  private selectionAnchor: SelectionAnchor | null = null;

  constructor(private readonly options: DrawingToolbarOptions) {
    this.ownerDocument = options.parent.ownerDocument;
    this.activeTool =
      options.initialTool === undefined ? "select" : options.initialTool;
    this.activePlane = options.initialPlane ?? "foreground";
    for (const tool of TOOL_IDS) {
      this.styles.set(tool, options.initialStyles?.[tool] ?? defaultStyle(tool));
    }

    this.element = this.createElement("div", "canvas-drawing-toolbar");
    this.element.setAttribute("role", "toolbar");
    this.element.setAttribute("aria-label", "Canvas drawing tools");
    this.element.setAttribute("aria-orientation", "vertical");
    for (const type of TOOLBAR_INTERACTION_EVENTS) {
      this.element.addEventListener(type, ownToolbarInteraction);
    }

    const toolRow = this.createElement("div", "canvas-drawing-toolbar__tools");
    const drawingTools = this.createMainToolGroup("Selection and drawing");
    const formTools = this.createMainToolGroup("Forms and measurement");
    const canvasTools = this.createMainToolGroup("Canvas drawing controls");
    this.appendDirectTools(drawingTools, SELECT_TOOL_DEFINITIONS);
    for (const definition of TOOL_PICKER_DEFINITIONS) {
      const group = definition.id === "draw" ? drawingTools : formTools;
      group.append(this.createToolPicker(definition));
      if (definition.id === "draw") {
        this.appendDirectTools(group, ERASER_TOOL_DEFINITIONS);
      }
    }
    this.appendDirectTools(formTools, MEASURE_TOOL_DEFINITIONS);
    this.followPeerButton = this.createIconButton(
      "Follow peer view",
      "link-2"
    );
    this.followPeerButton.dataset.followPeer = "true";
    press(this.followPeerButton, options.initialFollowPeer ?? false);
    this.followPeerButton.addEventListener("click", () => {
      const enabled =
        this.followPeerButton.getAttribute("aria-pressed") !== "true";
      this.setFollowPeer(enabled);
      this.options.onFollowPeerChange?.(enabled);
    });
    canvasTools.append(this.followPeerButton);
    this.fileLinksButton = this.createIconButton("File links", "network");
    this.fileLinksButton.dataset.fileLinks = "true";
    press(this.fileLinksButton, options.initialFileLinksVisible ?? true);
    this.fileLinksButton.addEventListener("click", () => {
      const visible =
        this.fileLinksButton.getAttribute("aria-pressed") !== "true";
      this.setFileLinksVisible(visible);
      this.options.onFileLinksVisibleChange?.(visible);
    });
    canvasTools.append(this.fileLinksButton);

    toolRow.append(drawingTools, formTools, canvasTools);

    const contextId = `${this.menuScope}-tool-settings`;
    this.styleRow = this.createElement(
      "div",
      "canvas-drawing-toolbar__style"
    );
    this.styleRow.setAttribute("id", contextId);
    this.styleRow.setAttribute("role", "group");
    this.styleRow.setAttribute("aria-label", "Drawing context");
    this.scope = this.createElement("span", "canvas-drawing-toolbar__scope");
    this.scopeIcon = this.createElement(
      "span",
      "canvas-drawing-toolbar__scope-icon"
    );
    this.scopeText = this.createElement(
      "span",
      "canvas-drawing-toolbar__scope-text"
    );
    this.scope.append(this.scopeIcon, this.scopeText);
    this.styleRow.append(this.scope);

    this.selectionActions = this.createStyleGroup("Selection actions");
    this.selectionActions.classList.add(
      "canvas-drawing-toolbar__selection-actions"
    );
    this.arrangeSelectionButton = this.createSelectionAction(
      "Align and distribute",
      "align-center"
    );
    this.arrangeSelectionButton.dataset.selectionAction = "arrange";
    this.arrangeSelectionButton.addEventListener("click", () => {
      if (
        this.disabled ||
        this.selection === null ||
        this.selection.count < 2
      ) {
        return;
      }
      if (this.openMenu?.trigger === this.arrangeSelectionButton) {
        this.closeMenu();
        return;
      }
      const count = this.selection.count;
      this.showMenu(this.arrangeSelectionButton, (menu) => {
        const choices: readonly (readonly [
          SelectionArrangeAction,
          string,
          string,
          boolean
        ])[] = [
          ["center-x", "Align horizontal centers", "align-center-horizontal", false],
          ["center-y", "Align vertical centers", "align-center-vertical", false],
          ["distribute-horizontal", "Distribute horizontally", "columns-3", count < 3],
          ["distribute-vertical", "Distribute vertically", "rows-3", count < 3]
        ];
        for (const [action, title, icon, disabled] of choices) {
          this.addMenuChoice(menu, `${this.menuScope}-arrange`, {
            title,
            icon,
            checked: false,
            disabled,
            select: () => this.options.onArrangeSelection(action)
          });
        }
      });
    });
    const duplicateSelection = this.createSelectionAction(
      "Duplicate selection",
      "copy-plus"
    );
    duplicateSelection.dataset.selectionAction = "duplicate";
    duplicateSelection.addEventListener("click", () => {
      if (this.disabled || this.selection === null) {
        return;
      }
      this.closeProperties();
      this.closeMenu();
      this.options.onDuplicateSelection();
    });
    const deleteSelection = this.createSelectionAction(
      "Delete selection",
      "trash-2"
    );
    deleteSelection.dataset.selectionAction = "delete";
    deleteSelection.addEventListener("click", () => {
      if (this.disabled || this.selection === null) {
        return;
      }
      this.closeProperties();
      this.closeMenu();
      this.options.onDeleteSelection();
    });
    this.selectionActions.append(
      this.arrangeSelectionButton,
      duplicateSelection,
      deleteSelection
    );

    this.toolTypeGroup = this.createStyleGroup("Tool type");
    this.toolTypeButton = this.createToolTypePicker();
    this.toolTypeGroup.append(this.toolTypeButton);

    this.inkGroup = this.createStyleGroup("Color");
    this.inkGroup.append(this.createStylePicker("ink", "Choose color"));

    this.widthGroup = this.createStyleGroup("Thickness");
    this.widthGroup.append(this.createStylePicker("width", "Choose thickness"));

    this.dashGroup = this.createStyleGroup("Line style");
    this.dashGroup.append(
      this.createStylePicker("dash", "Choose line style")
    );

    this.fillGroup = this.createStyleGroup("Fill");
    this.fillGroup.append(this.createStylePicker("fill", "Choose fill"));

    const opacityGroup = this.createStyleGroup("Opacity");
    opacityGroup.append(this.createStylePicker("opacity", "Choose opacity"));

    const planeGroup = this.createStyleGroup("Plane");
    planeGroup.append(this.createStylePicker("plane", "Choose drawing plane"));

    this.propertiesGroup = this.createStyleGroup("Exact properties");
    this.propertiesGroup.classList.add(
      "canvas-drawing-toolbar__properties-group"
    );
    this.propertiesButton = this.createPropertiesButton();
    this.propertiesGroup.append(this.propertiesButton);

    this.propertiesMount = this.createElement(
      "div",
      "canvas-drawing-toolbar__properties"
    );
    const propertiesId = `${this.menuScope}-exact-properties`;
    this.propertiesMount.setAttribute("id", propertiesId);
    this.propertiesMount.dataset.selectionProperties = "panel";
    this.propertiesMount.dataset.open = "false";
    this.propertiesMount.hidden = true;
    this.propertiesMount.setAttribute("role", "dialog");
    this.propertiesMount.setAttribute("aria-label", "Exact properties");
    this.propertiesMount.setAttribute("aria-modal", "false");
    this.propertiesButton.setAttribute("aria-controls", propertiesId);
    this.propertiesMount.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.propertiesOpen) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.closeProperties();
    });

    this.styleRow.append(
      this.selectionActions,
      this.toolTypeGroup,
      this.inkGroup,
      this.widthGroup,
      this.dashGroup,
      this.fillGroup,
      opacityGroup,
      planeGroup,
      this.propertiesGroup,
      this.propertiesMount
    );
    this.element.append(toolRow, this.styleRow);
    options.parent.append(this.element);
    this.setActiveTool(this.activeTool);
    this.setPlane(this.activePlane);
  }

  private appendDirectTools(
    parent: HTMLDivElement,
    definitions: readonly ToolDefinition[]
  ): void {
    for (const definition of definitions) {
      const button = this.createIconButton(definition.label, definition.icon);
      button.dataset.tool = definition.id;
      if (definition.shortcut !== undefined) {
        button.setAttribute("aria-keyshortcuts", definition.shortcut);
        setTooltip(button, `${definition.label} (${definition.shortcut})`, {
          placement: "right"
        });
      }
      button.addEventListener("click", () => {
        this.requestTool(definition.id);
      });
      this.toolButtons.set(definition.id, button);
      parent.append(button);
    }
  }

  private createToolPicker(
    definition: ToolPickerDefinition
  ): HTMLDivElement {
    const picker = this.createElement(
      "div",
      "canvas-drawing-toolbar__picker"
    );
    picker.dataset.toolPicker = definition.id;
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", definition.label);

    const remembered =
      definition.tools.find(
        (candidate) => candidate.id === definition.defaultTool
      ) ?? definition.tools[0];
    if (remembered === undefined) {
      throw new Error(`Tool picker ${definition.id} has no variants.`);
    }

    const primary = this.createIconButton(remembered.label, remembered.icon);
    primary.classList.add("canvas-drawing-toolbar__picker-primary");
    primary.dataset.toolPickerPrimary = definition.id;
    primary.dataset.tool = remembered.id;

    const menuSection = `${this.menuScope}-${definition.id}`;
    const state: ToolPickerState = {
      definition,
      primary,
      menuSection,
      rememberedTool: remembered.id
    };
    primary.addEventListener("click", () => {
      this.requestTool(state.rememberedTool);
    });
    this.toolPickers.set(definition.id, state);
    picker.append(primary);
    return picker;
  }

  private requestTool(tool: ToolId): void {
    if (this.disabled) {
      return;
    }
    if (
      this.options.toolSettingsDisclosure === "reselect" &&
      this.selection === null &&
      this.activeTool === tool &&
      this.styledTool() !== null
    ) {
      this.closeProperties();
      this.closeMenu();
      this.toolSettingsOpen = !this.toolSettingsOpen;
      this.syncStyleRow();
      return;
    }
    this.closeMenu();
    this.options.onToolChange(this.activeTool === tool ? null : tool);
  }

  private toggleToolMenu(): void {
    if (this.disabled || this.styleRow.hidden) {
      return;
    }
    const picker = this.activeToolPicker();
    if (picker === undefined) {
      return;
    }
    if (this.openMenu?.trigger === this.toolTypeButton) {
      this.closeMenu();
      return;
    }
    this.openToolMenu(picker);
  }

  private openToolMenu(picker: ToolPickerState): void {
    this.showMenu(this.toolTypeButton, (menu) => {
      for (const definition of picker.definition.tools) {
        this.addMenuChoice(menu, picker.menuSection, {
          title: definition.label,
          icon: definition.icon,
          checked: definition.id === picker.rememberedTool,
          select: () => {
            this.options.onToolChange(definition.id);
          }
        });
      }
    });
  }

  private toggleStyleMenu(id: StylePickerId): void {
    if (
      this.disabled ||
      this.styleRow.hidden ||
      ((id === "ink" || id === "width") && !this.supportsStroke()) ||
      (id === "fill" && !this.supportsFill()) ||
      (id === "dash" && !this.supportsDash())
    ) {
      return;
    }
    const picker = this.stylePickers.get(id);
    if (picker === undefined) {
      return;
    }
    if (this.openMenu?.trigger === picker.button) {
      this.closeMenu();
      return;
    }
    this.showMenu(picker.button, (menu) => {
      for (const choice of this.styleChoices(id)) {
        this.addMenuChoice(menu, picker.menuSection, choice);
      }
    });
  }

  private showMenu(
    trigger: HTMLButtonElement,
    populate: (menu: Menu) => void
  ): void {
    this.closeProperties();
    this.closeMenu();
    // A DOM-backed Obsidian Menu stays keyboard-accessible and inspectable by
    // the same agent/browser surface as Canvas. Electron's native menu does not.
    const menu = new Menu().setUseNativeMenu(false);
    populate(menu);
    menu.onHide(() => {
      if (this.openMenu?.menu !== menu) {
        return;
      }
      this.openMenu = null;
      trigger.setAttribute("aria-expanded", "false");
    });
    this.openMenu = { trigger, menu };
    trigger.setAttribute("aria-expanded", "true");
    const bounds = trigger.getBoundingClientRect();
    menu.showAtPosition(
      {
        x: bounds.right,
        y: bounds.top,
        width: bounds.width,
        overlap: false
      },
      this.ownerDocument
    );
  }

  private addMenuChoice(
    menu: Menu,
    section: string,
    choice: MenuChoice
  ): void {
    menu.addItem((item) => {
      item
        .setTitle(this.menuChoiceTitle(choice))
        .setSection(section)
        .setChecked(choice.checked)
        .setDisabled(this.disabled || choice.disabled === true)
        .onClick(() => {
          this.closeMenu();
          if (!this.disabled) {
            choice.select();
          }
        });
      if (choice.icon !== undefined) {
        item.setIcon(choice.icon);
      }
    });
  }

  private closeMenu(close = false): void {
    const open = this.openMenu;
    if (open === null) {
      return;
    }
    this.openMenu = null;
    open.trigger.setAttribute("aria-expanded", "false");
    if (close) {
      open.menu.close();
    } else {
      open.menu.hide();
    }
  }

  private pickerForTool(tool: ToolId): ToolPickerState | undefined {
    return [...this.toolPickers.values()].find((picker) =>
      picker.definition.tools.some((definition) => definition.id === tool)
    );
  }

  private activeToolPicker(): ToolPickerState | undefined {
    return this.selection !== null
      ? undefined
      : this.pickerForTool(this.activeTool);
  }

  private syncToolPicker(picker: ToolPickerState): void {
    const remembered = picker.definition.tools.find(
      (definition) => definition.id === picker.rememberedTool
    );
    if (remembered === undefined) {
      return;
    }
    picker.primary.dataset.tool = remembered.id;
    picker.primary.setAttribute("aria-label", remembered.label);
    setIcon(picker.primary, remembered.icon);
    setTooltip(
      picker.primary,
      remembered.shortcut === undefined
        ? remembered.label
        : `${remembered.label} (${remembered.shortcut})`,
      { placement: "right" }
    );
    press(
      picker.primary,
      picker.definition.tools.some(
        (definition) => definition.id === this.activeTool
      )
    );
  }

  private syncToolTypePicker(): void {
    const picker = this.activeToolPicker();
    this.toolTypeGroup.hidden = picker === undefined;
    if (picker === undefined) {
      delete this.toolTypeButton.dataset.toolTypePicker;
      delete this.toolTypeButton.dataset.value;
      delete this.toolTypeButton.dataset.canvasDrawingMenuSection;
      return;
    }
    const definition = picker.definition.tools.find(
      (candidate) => candidate.id === picker.rememberedTool
    );
    if (definition === undefined) {
      return;
    }
    const label = `Tool type: ${definition.label}`;
    this.toolTypeButton.dataset.toolTypePicker = picker.definition.id;
    this.toolTypeButton.dataset.value = definition.id;
    this.toolTypeButton.dataset.canvasDrawingMenuSection = picker.menuSection;
    this.toolTypeButton.setAttribute("aria-label", label);
    setIcon(this.toolTypeButton, definition.icon);
    setTooltip(this.toolTypeButton, label, { placement: "right" });
  }

  setActiveTool(tool: ToolId): void {
    const toolChanged = this.activeTool !== tool;
    this.closeProperties();
    this.closeMenu();
    if (toolChanged) {
      this.toolSettingsOpen = false;
    }
    this.activeTool = tool;
    for (const [id, button] of this.toolButtons) {
      press(button, id === tool);
    }
    const picker = this.pickerForTool(tool);
    if (picker !== undefined) {
      picker.rememberedTool = tool;
    }
    for (const picker of this.toolPickers.values()) {
      this.syncToolPicker(picker);
    }
    this.syncStyleRow();
  }

  setFollowPeer(enabled: boolean): void {
    press(this.followPeerButton, enabled);
  }

  setFileLinksVisible(visible: boolean): void {
    press(this.fileLinksButton, visible);
  }

  setPlane(plane: DrawingPlane): void {
    this.closeMenu();
    this.activePlane = plane;
    this.element.dataset.plane = plane;
    this.syncPlane();
  }

  /**
   * The whole style row speaks about one subject, so the plane picker moves a
   * selection when there is one and aims new strokes otherwise.
   */
  private choosePlane(plane: DrawingPlane): void {
    if (this.disabled) {
      return;
    }
    if (this.selection !== null) {
      if (this.selection.plane === plane) {
        return;
      }
      this.selection = { ...this.selection, plane };
      this.syncPlane();
      this.options.onSelectionPlaneChange(plane);
      return;
    }
    if (this.activePlane !== plane) {
      this.setPlane(plane);
      this.options.onDrawingPlaneChange(plane);
    }
  }

  private syncPlane(): void {
    const current = this.selection?.plane ?? this.activePlane;
    const picker = this.stylePickers.get("plane");
    const definition = PLANE_DEFINITIONS.find(
      (candidate) => candidate.plane === current
    );
    if (picker !== undefined && definition !== undefined) {
      picker.button.dataset.plane = current;
      setIcon(picker.sample, definition.icon);
      this.syncStylePicker(
        picker,
        `${definition.label}. Choose drawing plane`,
        current
      );
    }
  }

  setStyle(tool: ToolId, style: ToolStyle): void {
    this.closeMenu();
    this.styles.set(tool, { ...style, dash: [...style.dash] });
    if (tool === this.activeTool) {
      this.syncStyleRow();
    }
  }

  /**
   * A non-empty selection takes over the style row, so the controls always
   * state whose appearance they change.
   */
  setSelection(selection: SelectionStyleContext | null): void {
    this.closeMenu();
    const next =
      selection !== null && selection.count > 0 ? selection : null;
    if (this.selection !== null || next !== null) {
      this.toolSettingsOpen = false;
    }
    const previousTarget = this.selection?.exactTargetId ?? null;
    const nextTarget = next?.exactTargetId ?? null;
    if (nextTarget === null || nextTarget !== previousTarget) {
      this.closeProperties();
    }
    if (next === null || nextTarget !== previousTarget) {
      this.selectionAnchor = null;
    }
    this.selection = next;
    this.syncStyleRow();
  }

  /**
   * Places the existing contextual controls against the rendered selection.
   * The rect comes from the selection adorner, so every element kind and every
   * Canvas transform share the same screen-space source of truth.
   */
  setSelectionAnchor(bounds: DOMRectReadOnly | null): void {
    this.selectionAnchor =
      bounds === null
        ? null
        : {
            top: bounds.top,
            right: bounds.right,
            bottom: bounds.bottom,
            left: bounds.left
          };
    this.syncSelectionPosition();
  }

  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    if (disabled) {
      this.toolSettingsOpen = false;
      this.closeProperties();
      this.closeMenu();
    }
    for (const button of new Set([
      ...this.element.querySelectorAll("button"),
      ...this.styleRow.querySelectorAll("button")
    ])) {
      button.disabled = disabled &&
        button !== this.followPeerButton &&
        button !== this.fileLinksButton;
    }
    this.element.setAttribute("aria-disabled", String(disabled));
    this.syncStyleRow();
  }

  destroy(): void {
    this.closeProperties();
    this.closeMenu(true);
    for (const type of TOOLBAR_INTERACTION_EVENTS) {
      this.element.removeEventListener(type, ownToolbarInteraction);
    }
    this.styleRow.remove();
    this.element.remove();
    this.toolButtons.clear();
    this.toolPickers.clear();
    this.stylePickers.clear();
    this.styles.clear();
  }

  private styledTool(): StyledToolId | null {
    return this.activeTool === "select" ||
      this.activeTool === "eraser"
      ? null
      : this.activeTool;
  }

  private currentStyle(): ToolStyle {
    if (this.selection !== null) {
      return this.selection.style;
    }
    return this.styles.get(this.activeTool) ?? DEFAULT_SHAPE_STYLE;
  }

  private widthSteps(): readonly number[] {
    const marker =
      this.selection === null
        ? this.activeTool === "marker"
        : this.selection.markerScale;
    return marker ? MARKER_WIDTH_STEPS : STROKE_WIDTH_STEPS;
  }

  private supportsFill(): boolean {
    if (this.selection !== null) {
      return this.selection.supportsFill;
    }
    return (
      this.activeTool !== "cycle" &&
      ORDINARY_SHAPE_TOOL_DEFINITIONS.some(
        (definition) => definition.id === this.activeTool
      )
    );
  }

  private supportsStroke(): boolean {
    return this.selection?.supportsStroke ?? true;
  }

  private supportsDash(): boolean {
    if (this.selection !== null) {
      return this.selection.supportsDash;
    }
    return this.activeTool !== "pen" && this.activeTool !== "marker";
  }

  private styleChoices(id: StylePickerId): readonly MenuChoice[] {
    const style = this.currentStyle();
    if (id === "ink") {
      return INK_PALETTE.map((definition) => ({
        title: definition.label,
        swatch: definition.screenStroke,
        checked: definition.token === style.stroke,
        select: () => {
          this.applyPatch(this.inkPatch(definition.token));
        }
      }));
    }
    if (id === "width") {
      const labels = ["Thin", "Medium", "Thick"] as const;
      const steps = this.widthSteps();
      const current = nearestIndex(steps, style.strokeWidth);
      return steps.map((strokeWidth, index) => ({
        title: labels[index] ?? `Thickness ${String(index + 1)}`,
        icon: "minus",
        checked: index === current,
        select: () => {
          this.applyPatch({ strokeWidth });
        }
      }));
    }
    if (id === "dash") {
      const current = dashNameOf(style.dash);
      return (["solid", "dashed", "dotted"] as const).map((name) => ({
        title: capitalize(name),
        preview: {
          kind: "dash" as const,
          value: name,
          ink: screenPaint(style.stroke)
        },
        checked: name === current,
        select: () => {
          this.applyPatch({ dash: [...DASH_PATTERNS[name]] });
        }
      }));
    }
    if (id === "fill") {
      return (["none", "solid"] as const).map((kind) => ({
        title: kind === "none" ? "No fill" : "Filled",
        preview: {
          kind: "fill" as const,
          value: kind,
          ink: screenPaint(style.stroke)
        },
        checked: (kind === "none") === (style.fill === null),
        select: () => {
          this.applyPatch({
            fill: kind === "none" ? null : this.currentStyle().stroke
          });
        }
      }));
    }
    if (id === "opacity") {
      const current = nearestIndex(OPACITY_STEPS, style.opacity);
      return OPACITY_STEPS.map((opacity, index) => ({
        title: `${String(Math.round(opacity * 100))}%`,
        icon: "circle",
        checked: index === current,
        select: () => {
          this.applyPatch({ opacity });
        }
      }));
    }
    const current = this.selection?.plane ?? this.activePlane;
    return PLANE_DEFINITIONS.map((definition) => ({
      title: definition.label,
      icon: definition.icon,
      checked: definition.plane === current,
      select: () => {
        this.choosePlane(definition.plane);
      }
    }));
  }

  /** Fill is the same ink as the outline, softened; it never picks its own. */
  private inkPatch(token: string): Partial<ElementStyle> {
    const current = this.currentStyle();
    return current.fill === null
      ? { stroke: token }
      : { stroke: token, fill: token };
  }

  private applyPatch(patch: Partial<ElementStyle>): void {
    if (this.disabled) {
      return;
    }
    if (this.selection !== null) {
      this.selection = {
        ...this.selection,
        style: { ...this.selection.style, ...patch }
      };
      this.syncStyleRow();
      this.options.onSelectionStyleChange(patch);
      return;
    }
    const tool = this.styledTool();
    if (tool === null) {
      return;
    }
    const style = { ...this.currentStyle(), ...patch };
    this.styles.set(tool, style);
    this.syncStyleRow();
    this.options.onToolStyleChange(tool, style);
  }

  private syncStyleRow(): void {
    const editable =
      !this.disabled && (this.selection !== null || this.styledTool() !== null);
    const settingsOnReselect =
      this.options.toolSettingsDisclosure === "reselect";
    const toolSettingsAvailable =
      settingsOnReselect && editable && this.selection === null;
    for (const button of [
      ...this.toolButtons.values(),
      ...[...this.toolPickers.values()].map(({ primary }) => primary)
    ]) {
      button.removeAttribute("aria-controls");
      button.removeAttribute("aria-expanded");
    }
    if (toolSettingsAvailable) {
      const trigger =
        this.toolButtons.get(this.activeTool) ??
        this.pickerForTool(this.activeTool)?.primary;
      const contextId = this.styleRow.getAttribute("id");
      if (trigger !== undefined && contextId !== null) {
        trigger.setAttribute("aria-controls", contextId);
        trigger.setAttribute("aria-expanded", String(this.toolSettingsOpen));
      }
    }
    const contextVisible =
      editable &&
      (this.selection !== null ||
        !settingsOnReselect ||
        this.toolSettingsOpen);
    this.styleRow.hidden = !contextVisible;
    if (!contextVisible) {
      this.syncSelectionPosition();
      return;
    }

    const style = this.currentStyle();
    this.scope.hidden = true;
    this.selectionActions.hidden = this.selection === null;
    this.arrangeSelectionButton.disabled =
      this.disabled || this.selection === null || this.selection.count < 2;
    if (this.selection !== null) {
      setIcon(this.scopeIcon, "mouse-pointer-2");
      const scopeLabel =
        this.selection.count === 1
          ? "Selected drawing properties"
          : `Properties for ${String(this.selection.count)} selected drawings`;
      this.scopeText.textContent = scopeLabel;
      this.scope.setAttribute("aria-label", scopeLabel);
      this.styleRow.setAttribute("aria-label", scopeLabel);
      this.styleRow.dataset.selectionCount = String(this.selection.count);
    } else {
      this.scopeText.textContent = "";
      this.styleRow.setAttribute("aria-label", "Drawing parameters");
      delete this.styleRow.dataset.selectionCount;
    }
    this.styleRow.dataset.scope =
      this.selection === null ? "tool" : "selection";
    this.syncToolTypePicker();
    this.syncPlane();
    this.styleRow.style.setProperty(
      "--canvas-drawing-ink",
      screenPaint(style.stroke)
    );

    const ink = this.stylePickers.get("ink");
    const inkDefinition = INK_PALETTE.find(
      (candidate) => candidate.token === style.stroke
    );
    if (ink !== undefined) {
      ink.button.dataset.ink = style.stroke;
      this.syncStylePicker(
        ink,
        `Color: ${inkDefinition?.label ?? style.stroke}`,
        style.stroke
      );
    }

    const steps = this.widthSteps();
    const nearestWidth = nearestIndex(steps, style.strokeWidth);
    const width = this.stylePickers.get("width");
    if (width !== undefined) {
      width.button.dataset.step = String(nearestWidth);
      width.button.style.setProperty(
        "--canvas-drawing-sample-width",
        `${String(sampleWidth(steps[nearestWidth] ?? 2))}px`
      );
      this.syncStylePicker(
        width,
        `Thickness: ${String(nearestWidth + 1)}`,
        String(nearestWidth)
      );
    }

    const dash = dashNameOf(style.dash);
    const dashPicker = this.stylePickers.get("dash");
    if (dashPicker !== undefined) {
      dashPicker.button.dataset.dash = dash;
      this.syncStylePicker(
        dashPicker,
        `Line style: ${capitalize(dash)}`,
        dash
      );
    }

    this.inkGroup.hidden = !this.supportsStroke();
    this.widthGroup.hidden = !this.supportsStroke();
    this.fillGroup.hidden = !this.supportsFill();
    this.dashGroup.hidden = !this.supportsDash();
    const fill = this.stylePickers.get("fill");
    if (fill !== undefined) {
      const kind = style.fill === null ? "none" : "solid";
      fill.button.dataset.fill = kind;
      this.syncStylePicker(
        fill,
        kind === "none" ? "Fill: none" : "Fill: solid",
        kind
      );
    }

    const nearestOpacity = nearestIndex(OPACITY_STEPS, style.opacity);
    const opacity = this.stylePickers.get("opacity");
    if (opacity !== undefined) {
      opacity.button.dataset.step = String(nearestOpacity);
      opacity.button.style.setProperty(
        "--canvas-drawing-sample-opacity",
        String(OPACITY_STEPS[nearestOpacity] ?? 1)
      );
      const value = OPACITY_STEPS[nearestOpacity] ?? 1;
      this.syncStylePicker(
        opacity,
        `Opacity: ${String(Math.round(value * 100))}%`,
        String(value)
      );
    }
    this.syncSelectionPosition();
  }

  private syncSelectionPosition(): void {
    const anchor = this.selectionAnchor;
    if (
      this.selection === null ||
      anchor === null ||
      this.styleRow.hidden
    ) {
      this.styleRow.dataset.positioned = "false";
      delete this.styleRow.dataset.placement;
      return;
    }

    const toolbarBounds = this.element.getBoundingClientRect();
    const viewportBounds =
      this.element.parentElement?.getBoundingClientRect() ?? toolbarBounds;
    if (
      anchor.right <= viewportBounds.left ||
      anchor.left >= viewportBounds.right ||
      anchor.bottom <= viewportBounds.top ||
      anchor.top >= viewportBounds.bottom
    ) {
      this.styleRow.dataset.positioned = "false";
      delete this.styleRow.dataset.placement;
      return;
    }

    const menuBounds = this.styleRow.getBoundingClientRect();
    const inset = 8;
    const gap = 8;
    const availableWidth = Math.max(0, viewportBounds.width - inset * 2);
    const menuWidth = Math.min(menuBounds.width, availableWidth);
    const propertiesWidth = Math.min(380, availableWidth);
    const ownedWidth = Math.max(menuWidth, propertiesWidth);
    const halfWidth = ownedWidth / 2;
    const minimumCenter = viewportBounds.left + inset + halfWidth;
    const maximumCenter = viewportBounds.right - inset - halfWidth;
    const desiredCenter = (anchor.left + anchor.right) / 2;
    const center =
      minimumCenter <= maximumCenter
        ? clamp(desiredCenter, minimumCenter, maximumCenter)
        : (viewportBounds.left + viewportBounds.right) / 2;
    const menuHeight = menuBounds.height;
    const roomAbove = anchor.top - viewportBounds.top;
    const roomBelow = viewportBounds.bottom - anchor.bottom;
    const placement =
      roomAbove >= menuHeight + gap + inset || roomAbove >= roomBelow
        ? "above"
        : "below";
    const top = placement === "above" ? anchor.top : anchor.bottom;
    const propertiesRoom =
      placement === "above"
        ? anchor.top - viewportBounds.top - menuHeight - gap * 2 - inset
        : viewportBounds.bottom - anchor.bottom - menuHeight - gap * 2 - inset;
    this.propertiesMount.style.setProperty(
      "--canvas-drawing-properties-max-height",
      `${String(Math.max(0, propertiesRoom))}px`
    );
    this.propertiesMount.style.setProperty(
      "--canvas-drawing-properties-max-width",
      `${String(availableWidth)}px`
    );

    this.styleRow.style.setProperty(
      "--canvas-drawing-selection-left",
      `${String(center - toolbarBounds.left)}px`
    );
    this.styleRow.style.setProperty(
      "--canvas-drawing-selection-top",
      `${String(top - toolbarBounds.top)}px`
    );
    this.styleRow.dataset.positioned = "true";
    this.styleRow.dataset.placement = placement;
  }

  private syncStylePicker(
    picker: StylePickerState,
    label: string,
    value: string
  ): void {
    picker.button.dataset.value = value;
    picker.button.setAttribute("aria-label", label);
    setTooltip(picker.button, label, { placement: "right" });
  }

  private createElement<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    className: string
  ): HTMLElementTagNameMap[Tag] {
    const node = this.ownerDocument.createElement(tag);
    node.className = className;
    return node;
  }

  private menuChoiceTitle(
    choice: MenuChoice
  ): string | DocumentFragment {
    let visual: HTMLSpanElement;
    if (choice.swatch !== undefined) {
      visual = this.menuColorSwatch(choice.swatch);
    } else if (choice.preview !== undefined) {
      visual = this.styleChoicePreview(choice.preview);
    } else {
      return choice.title;
    }
    const fragment = this.ownerDocument.createDocumentFragment();
    const content = this.createElement(
      "span",
      "canvas-drawing-menu-choice"
    );
    const label = this.createElement(
      "span",
      "canvas-drawing-menu-choice__label"
    );
    label.dataset.canvasDrawingMenuLabel = choice.title;
    label.textContent = choice.title;
    content.append(visual, label);
    fragment.append(content);
    return fragment;
  }

  private menuColorSwatch(color: string): HTMLSpanElement {
    const swatch = this.createElement(
      "span",
      "canvas-drawing-menu-choice__swatch"
    );
    swatch.dataset.canvasDrawingMenuSwatch = color;
    swatch.setAttribute("aria-hidden", "true");
    swatch.style.setProperty("--canvas-drawing-menu-swatch", color);
    return swatch;
  }

  private styleChoicePreview(
    preview: NonNullable<MenuChoice["preview"]>
  ): HTMLSpanElement {
    const sample = this.createElement(
      "span",
      "canvas-drawing-menu-choice__preview"
    );
    sample.dataset.canvasDrawingMenuPreview = preview.kind;
    sample.dataset.canvasDrawingMenuPreviewValue = preview.value;
    sample.setAttribute("aria-hidden", "true");
    sample.style.setProperty(
      "--canvas-drawing-menu-preview-ink",
      preview.ink
    );
    return sample;
  }

  private createMainToolGroup(label: string): HTMLDivElement {
    const group = this.createElement(
      "div",
      "canvas-drawing-toolbar__tool-group"
    );
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    return group;
  }

  private createStyleGroup(label: string): HTMLDivElement {
    const group = this.createElement(
      "div",
      "canvas-drawing-toolbar__group"
    );
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    return group;
  }

  private createIconButton(
    label: string,
    icon: string
  ): HTMLButtonElement {
    const button = this.createElement(
      "button",
      "clickable-icon canvas-drawing-toolbar__button"
    );
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", "false");
    setIcon(button, icon);
    setTooltip(button, label, { placement: "right" });
    return button;
  }

  private createSelectionAction(
    label: string,
    icon: string
  ): HTMLButtonElement {
    const button = this.createElement(
      "button",
      "clickable-icon canvas-drawing-toolbar__swatch canvas-drawing-toolbar__selection-action"
    );
    button.type = "button";
    button.setAttribute("aria-label", label);
    setIcon(button, icon);
    setTooltip(button, label, { placement: "right" });
    return button;
  }

  private createToolTypePicker(): HTMLButtonElement {
    const button = this.createElement(
      "button",
      "clickable-icon canvas-drawing-toolbar__swatch canvas-drawing-toolbar__style-picker"
    );
    button.type = "button";
    button.setAttribute("aria-label", "Choose tool type");
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    setIcon(button, "shapes");
    setTooltip(button, "Choose tool type", { placement: "right" });
    button.addEventListener("click", () => {
      this.toggleToolMenu();
    });
    button.addEventListener("keydown", (event) => {
      if (
        (event.key !== "ArrowDown" && event.key !== "ArrowRight") ||
        this.disabled
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (this.openMenu?.trigger !== button) {
        this.toggleToolMenu();
      }
    });
    return button;
  }

  private createPropertiesButton(): HTMLButtonElement {
    const button = this.createElement(
      "button",
      "clickable-icon canvas-drawing-toolbar__swatch canvas-drawing-toolbar__style-picker"
    );
    button.type = "button";
    button.dataset.selectionProperties = "trigger";
    button.setAttribute("aria-label", "Exact properties");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    setIcon(button, "sliders-horizontal");
    setTooltip(button, "Exact properties", { placement: "right" });
    button.addEventListener("click", () => {
      this.toggleProperties();
    });
    return button;
  }

  private toggleProperties(): void {
    if (
      this.disabled ||
      this.styleRow.hidden ||
      (this.selection?.exactTargetId ?? null) === null
    ) {
      return;
    }
    if (this.propertiesOpen) {
      this.closeProperties();
      return;
    }
    this.closeMenu();
    this.propertiesOpen = true;
    this.propertiesMount.hidden = false;
    this.propertiesMount.dataset.open = "true";
    this.propertiesButton.setAttribute("aria-expanded", "true");
    this.syncSelectionPosition();
  }

  private closeProperties(): void {
    if (!this.propertiesOpen && this.propertiesMount.hidden) {
      return;
    }
    this.propertiesOpen = false;
    this.propertiesMount.hidden = true;
    this.propertiesMount.dataset.open = "false";
    this.propertiesButton.setAttribute("aria-expanded", "false");
  }

  private createStylePicker(
    id: StylePickerId,
    label: string
  ): HTMLButtonElement {
    const button = this.createElement(
      "button",
      "clickable-icon canvas-drawing-toolbar__swatch canvas-drawing-toolbar__style-picker"
    );
    button.type = "button";
    button.dataset.stylePicker = id;
    button.dataset.swatch = id;
    button.dataset.canvasDrawingMenuSection = `${this.menuScope}-style-${id}`;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    setTooltip(button, label, { placement: "right" });
    const sample = this.createElement(
      "span",
      "canvas-drawing-toolbar__sample"
    );
    if (id === "ink") {
      setIcon(sample, "palette");
    }
    button.append(sample);
    button.addEventListener("click", () => {
      this.toggleStyleMenu(id);
    });
    button.addEventListener("keydown", (event) => {
      if (
        (event.key !== "ArrowDown" && event.key !== "ArrowRight") ||
        this.disabled
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (this.openMenu?.trigger !== button) {
        this.toggleStyleMenu(id);
      }
    });
    this.stylePickers.set(id, {
      button,
      sample,
      menuSection: button.dataset.canvasDrawingMenuSection
    });
    return button;
  }
}

const press = (button: HTMLButtonElement, active: boolean): void => {
  button.setAttribute("aria-pressed", String(active));
  button.classList.toggle("is-active", active);
};

const screenPaint = (paint: string): string => {
  const definition = INK_PALETTE.find(
    (candidate) => candidate.token === paint
  );
  return definition?.screenStroke ?? paint;
};

/** Sample lines read best when the thickest step stays inside the swatch. */
const sampleWidth = (strokeWidth: number): number =>
  Math.max(1, Math.min(9, Math.round(strokeWidth / 2) + 1));

const nearestIndex = (
  steps: readonly number[],
  value: number
): number => {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  steps.forEach((step, index) => {
    const distance = Math.abs(step - value);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
};

const capitalize = (value: string): string =>
  `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.max(minimum, Math.min(maximum, value));

const defaultStyle = (tool: ToolId): ToolStyle => {
  if (tool === "pen") {
    return { ...DEFAULT_PEN_STYLE, dash: [...DEFAULT_PEN_STYLE.dash] };
  }
  if (tool === "marker") {
    return { ...DEFAULT_MARKER_STYLE, dash: [...DEFAULT_MARKER_STYLE.dash] };
  }
  return { ...DEFAULT_SHAPE_STYLE, dash: [...DEFAULT_SHAPE_STYLE.dash] };
};
