import { Notice, TFolder } from "obsidian";

import type { Plugin } from "obsidian";
import type { DrawingPlane } from "../core/index";
import {
  SCIENTIFIC_STYLE_PRESET_NAMES,
  SCIENTIFIC_STYLE_PRESETS,
  technicalComponentTemplate,
  calibratedScaleTemplate,
  coordinateAxesTemplate,
  researchModelTemplate
} from "../scientific/index";
import type { CanvasSession } from "./canvas-session";
import { renderDrawingSelection } from "./drawing-export";
import type { ToolId } from "./tool-session";

export interface CanvasCommandContext {
  readonly getActiveSession: () => CanvasSession | null;
  readonly readClipboardText: () => Promise<string>;
}

export function registerCanvasCommands(
  plugin: Plugin,
  context: CanvasCommandContext
): void {
  for (const [tool, name] of TOOL_COMMANDS) {
    plugin.addCommand({
      id: `tool-${tool}`,
      name: `Tool: ${name}`,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => session.setTool(tool))
    });
  }

  for (const [alignment, name] of ALIGN_COMMANDS) {
    plugin.addCommand({
      id: `align-${alignment}`,
      name: `Align drawing: ${name}`,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => {
          if (!session.align(alignment)) {
            new Notice("Select at least two drawing elements.");
          }
        })
    });
  }

  for (const axis of ["horizontal", "vertical"] as const) {
    plugin.addCommand({
      id: `distribute-${axis}`,
      name: `Distribute drawing: ${axis}`,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => {
          if (!session.distribute(axis)) {
            new Notice("Select at least three drawing elements.");
          }
        })
    });
  }

  addSelectionCommand(plugin, context, "duplicate-selection", "Duplicate drawing selection", (session) =>
    session.duplicateSelection()
  );
  addSelectionCommand(plugin, context, "group-selection", "Group drawing selection", (session) =>
    session.groupSelection()
  );
  addSelectionCommand(plugin, context, "ungroup-selection", "Ungroup drawing selection", (session) =>
    session.ungroupSelection()
  );
  addPlaneCommand(plugin, context, "foreground");
  addPlaneCommand(plugin, context, "background");
  registerScientificCommands(plugin, context);

  plugin.addCommand({
    id: "insert-svg-from-clipboard",
    name: "Insert SVG from clipboard",
    checkCallback: (checking) => {
      const session = context.getActiveSession();
      if (session === null) {
        return false;
      }
      if (!checking) {
        void context.readClipboardText()
          .then((source) => {
            if (!session.insertSvg(source)) {
              new Notice("SVG could not be inserted into this Canvas.");
            }
          })
          .catch((error: unknown) => {
            new Notice(`SVG could not be inserted: ${errorMessage(error)}`);
          });
      }
      return true;
    }
  });

  for (const format of ["svg", "png"] as const) {
    plugin.addCommand({
      id: `export-selection-${format}`,
      name: `Export drawing selection as ${format.toUpperCase()}`,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => {
          void exportSelection(plugin, session, format).catch(
            (error: unknown) => {
              console.error("Canvas Drawing export failed:", error);
              new Notice(
                `Canvas Drawing export failed: ${errorMessage(error)}`
              );
            }
          );
        })
    });
  }
}

function registerScientificCommands(
  plugin: Plugin,
  context: CanvasCommandContext
): void {
  for (const name of SCIENTIFIC_STYLE_PRESET_NAMES) {
    plugin.addCommand({
      id: `style-preset-${name}`,
      name: `Apply scientific style: ${name}`,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => {
          if (!session.patchSelectionStyle(SCIENTIFIC_STYLE_PRESETS[name])) {
            new Notice("Select drawing elements first.");
          }
        })
    });
  }

  const templates = [
    {
      id: "insert-research-model",
      name: "Insert research model stencil",
      create: (session: CanvasSession) => {
        const viewport = session.getViewportBounds();
        return researchModelTemplate({
          origin: { x: viewport.x + 64, y: viewport.y + 96 },
          idFactory: templateIdFactory("research")
        });
      }
    },
    {
      id: "insert-technical-component",
      name: "Insert technical component stencil",
      create: (session: CanvasSession) => {
        const viewport = session.getViewportBounds();
        return technicalComponentTemplate({
          origin: { x: viewport.x + 96, y: viewport.y + 96 },
          idFactory: templateIdFactory("component"),
          displayUnitsPerWorldUnit: 1,
          unit: "mm"
        });
      }
    },
    {
      id: "insert-coordinate-axes",
      name: "Insert coordinate axes stencil",
      create: (session: CanvasSession) => {
        const viewport = session.getViewportBounds();
        return coordinateAxesTemplate({
          origin: {
            x: viewport.x + 80,
            y: viewport.y + Math.min(viewport.height - 64, 420)
          },
          idFactory: templateIdFactory("axes")
        });
      }
    },
    {
      id: "insert-calibrated-scale",
      name: "Insert calibrated scale stencil",
      create: (session: CanvasSession) => {
        const viewport = session.getViewportBounds();
        return calibratedScaleTemplate({
          origin: {
            x: viewport.x + 80,
            y: viewport.y + Math.min(viewport.height - 64, 360)
          },
          idFactory: templateIdFactory("scale"),
          displayUnitsPerWorldUnit: 0.01,
          unit: "m",
          precision: 2
        });
      }
    }
  ] as const;

  for (const template of templates) {
    plugin.addCommand({
      id: template.id,
      name: template.name,
      checkCallback: (checking) =>
        withSession(context, checking, (session) => {
          session.applyOperations(template.create(session));
        })
    });
  }
}

function addSelectionCommand(
  plugin: Plugin,
  context: CanvasCommandContext,
  id: string,
  name: string,
  action: (session: CanvasSession) => boolean
): void {
  plugin.addCommand({
    id,
    name,
    checkCallback: (checking) =>
      withSession(context, checking, (session) => {
        if (!action(session)) {
          new Notice("Select drawing elements first.");
        }
      })
  });
}

function addPlaneCommand(
  plugin: Plugin,
  context: CanvasCommandContext,
  plane: DrawingPlane
): void {
  plugin.addCommand({
    id: `move-selection-to-${plane}`,
    name: `Move drawing selection to ${plane}`,
    checkCallback: (checking) =>
      withSession(context, checking, (session) => {
        if (!session.setSelectionPlane(plane)) {
          new Notice("Select drawing elements first.");
        }
      })
  });
}

function withSession(
  context: CanvasCommandContext,
  checking: boolean,
  action: (session: CanvasSession) => void
): boolean {
  const session = context.getActiveSession();
  if (session === null) {
    return false;
  }
  if (!checking) {
    action(session);
  }
  return true;
}

async function exportSelection(
  plugin: Plugin,
  session: CanvasSession,
  format: "svg" | "png"
): Promise<void> {
  const ids = session.getSelection();
  if (ids.length === 0) {
    new Notice("Select drawing elements to export.");
    return;
  }
  const data = await renderDrawingSelection(
    session.readWorkspace(),
    ids,
    format
  );
  const folderPath = "Canvas Drawing Exports";
  const folder = plugin.app.vault.getAbstractFileByPath(folderPath);
  if (folder === null) {
    await plugin.app.vault.createFolder(folderPath);
  } else if (!(folder instanceof TFolder)) {
    throw new Error(`"${folderPath}" exists and is not a folder.`);
  }
  const baseName = session.filePath
    .replace(/^.*\//u, "")
    .replace(/\.canvas$/iu, "")
    .replace(/[^a-z0-9._-]+/giu, "-");
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const path = `${folderPath}/${baseName}-${stamp}.${format}`;
  if (format === "svg") {
    await plugin.app.vault.create(path, data);
  } else {
    await plugin.app.vault.createBinary(
      path,
      decodeBase64DataUrl(data)
    );
  }
  new Notice(`Exported ${path}`);
}

function decodeBase64DataUrl(value: string): ArrayBuffer {
  const comma = value.indexOf(",");
  const encoded = comma >= 0 ? value.slice(comma + 1) : value;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function templateIdFactory(
  namespace: string
): (role: string) => string {
  const transaction = globalThis.crypto.randomUUID();
  return (role) => `draw:template:${namespace}:${transaction}:${role}`;
}

const TOOL_COMMANDS: readonly (readonly [ToolId, string])[] = [
  ["select", "Select"],
  ["pen", "Pen"],
  ["marker", "Marker"],
  ["eraser", "Eraser"],
  ["rectangle", "Rectangle"],
  ["ellipse", "Ellipse"],
  ["diamond", "Diamond"],
  ["triangle", "Triangle"],
  ["hexagon", "Hexagon"],
  ["parallelogram", "Parallelogram"],
  ["cylinder", "Cylinder"],
  ["cycle", "Cycle"],
  ["axis", "Axis"],
  ["wave", "Wave"],
  ["arc", "Arc"],
  ["brace", "Brace"],
  ["line", "Line"],
  ["polyline", "Polyline"],
  ["arrow", "Arrow"],
  ["connector", "Connector"],
  ["dimension", "Dimension"],
  ["angle", "Angle"]
];

const ALIGN_COMMANDS = [
  ["left", "left"],
  ["center-x", "horizontal centers"],
  ["right", "right"],
  ["top", "top"],
  ["center-y", "vertical centers"],
  ["bottom", "bottom"]
] as const;
