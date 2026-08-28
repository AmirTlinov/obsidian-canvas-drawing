import {
  PluginSettingTab,
  Setting
} from "obsidian";

import type {
  App,
  Plugin
} from "obsidian";
import { decodeMacRuntimeDescriptor } from "./compute/contract";
import type { MacRuntimeDescriptor } from "./compute/contract";

export interface WorkspaceAgentChatRecord {
  readonly id: string;
  readonly threadId: string | null;
  readonly title: string;
}

export interface WorkspaceAgentChatState {
  readonly chats: readonly WorkspaceAgentChatRecord[];
  readonly activeChatId: string | null;
}

export interface CanvasDrawingSettings {
  readonly keepNotebookKernelsAlive: boolean;
  readonly showFileLinks: boolean;
  readonly workspaceAgent: WorkspaceAgentChatState;
  readonly runtimeHost: MacRuntimeDescriptor | null;
}

export const DEFAULT_CANVAS_DRAWING_SETTINGS: CanvasDrawingSettings = {
  keepNotebookKernelsAlive: true,
  showFileLinks: true,
  workspaceAgent: { chats: [], activeChatId: null },
  runtimeHost: null
};

export async function loadCanvasDrawingSettings(
  plugin: Plugin
): Promise<CanvasDrawingSettings> {
  const value: unknown = await plugin.loadData();
  if (typeof value !== "object" || value === null) {
    return DEFAULT_CANVAS_DRAWING_SETTINGS;
  }
  const keepNotebookKernelsAlive = (
    value as Record<string, unknown>
  ).keepNotebookKernelsAlive;
  const showFileLinks = (value as Record<string, unknown>).showFileLinks;
  const workspaceAgent = readWorkspaceAgentChatState(
    (value as Record<string, unknown>).workspaceAgent
  );
  const runtimeHost = readRuntimeHost(
    (value as Record<string, unknown>).runtimeHost
  );
  return {
    keepNotebookKernelsAlive:
      typeof keepNotebookKernelsAlive === "boolean"
        ? keepNotebookKernelsAlive
        : DEFAULT_CANVAS_DRAWING_SETTINGS.keepNotebookKernelsAlive,
    showFileLinks:
      typeof showFileLinks === "boolean"
        ? showFileLinks
        : DEFAULT_CANVAS_DRAWING_SETTINGS.showFileLinks,
    workspaceAgent,
    runtimeHost
  };
}

function readRuntimeHost(value: unknown): MacRuntimeDescriptor | null {
  return decodeMacRuntimeDescriptor(value);
}

function readWorkspaceAgentChatState(
  value: unknown
): WorkspaceAgentChatState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return DEFAULT_CANVAS_DRAWING_SETTINGS.workspaceAgent;
  }
  const record = value as Record<string, unknown>;
  const chats = Array.isArray(record.chats)
    ? record.chats.flatMap((candidate) => {
        if (
          typeof candidate !== "object" ||
          candidate === null ||
          Array.isArray(candidate)
        ) {
          return [];
        }
        const chat = candidate as Record<string, unknown>;
        return typeof chat.id === "string" &&
          chat.id.length > 0 &&
          (chat.threadId === null || typeof chat.threadId === "string") &&
          typeof chat.title === "string" &&
          chat.title.length > 0
          ? [{
              id: chat.id,
              threadId: chat.threadId,
              title: chat.title
            } satisfies WorkspaceAgentChatRecord]
          : [];
      })
    : [];
  const unique = [...new Map(chats.map((chat) => [chat.id, chat])).values()];
  const requestedActive =
    typeof record.activeChatId === "string" ? record.activeChatId : null;
  return {
    chats: unique,
    activeChatId: unique.some((chat) => chat.id === requestedActive)
      ? requestedActive
      : (unique[0]?.id ?? null)
  };
}

export class CanvasDrawingSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly getSettings: () => CanvasDrawingSettings,
    private readonly updateSettings: (
      settings: CanvasDrawingSettings
    ) => Promise<void>
  ) {
    super(app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName("Research notebook runtime")
      .setDesc(
        "Canvas Drawing connects to a Python environment that you prepare, then uses one authenticated loopback Jupyter Server. Tokens stay in Obsidian Secret Storage."
      )
      .setHeading();

    new Setting(this.containerEl)
      .setName("Keep Python kernels alive")
      .setDesc(
        "Keep each research kernel available after its last notebook card closes, so variables and widgets remain ready. Disable to stop it when the final view closes."
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.getSettings().keepNotebookKernelsAlive)
          .onChange(async (value) => {
            await this.updateSettings({
              ...this.getSettings(),
              keepNotebookKernelsAlive: value
            });
          });
      });

    new Setting(this.containerEl)
      .setName("Your Python environment")
      .setDesc(
        "Prepare pyproject.toml, uv.lock and .venv outside Obsidian, including ipykernel and ipywidgets. Canvas Drawing reads and connects that environment; it never installs or synchronizes packages."
      );
  }
}
