import { describe, expect, it, vi } from "vitest";

import {
  buildWorkspaceAgentTurnContext,
  describeWorkspaceAgentContext
} from "../../src/agent/workspace-agent-context";

import type { App, WorkspaceLeaf } from "obsidian";

describe("workspace agent context", () => {
  it("captures the active Markdown file, selection, cursor and full document", async () => {
    const leaf = {
      view: {
        getViewType: () => "markdown",
        getDisplayText: () => "Neuron",
        file: { path: "Notes/Neuron.md", extension: "md" },
        editor: {
          getSelection: () => "выделенная причина",
          getCursor: () => ({ line: 3, ch: 7 }),
          getLine: () => "текущая строка"
        }
      },
      getViewState: () => ({ type: "markdown", state: { mode: "source" } })
    } as unknown as WorkspaceLeaf;
    const app = {
      vault: {
        cachedRead: vi.fn(() => Promise.resolve("# Нейрон\nПолный документ"))
      }
    } as unknown as App;

    const context = await buildWorkspaceAgentTurnContext({
      app,
      vaultRoot: "/Vault",
      leaf,
      canvasSession: null,
      workspaceVisual: { pixelWidth: 800, pixelHeight: 600 }
    });

    expect(context).toMatchObject({
      kind: "markdown",
      contextLabel: "выделенная причина",
      filePath: "Notes/Neuron.md",
      absoluteFilePath: "/Vault/Notes/Neuron.md",
      editableFilePath: "/Vault/Notes/Neuron.md"
    });
    expect(context.applicationContext).toContain('"line": 3');
    expect(context.applicationContext).toContain("Полный документ");
    expect(context.applicationContext).toContain('"attached": true');
  });

  it("describes global and local graphs as visual relational subjects", async () => {
    const globalLeaf = graphLeaf("graph", null);
    const localLeaf = graphLeaf("localgraph", {
      path: "Notes/Neuron.md",
      extension: "md"
    });
    const app = {
      vault: { cachedRead: vi.fn(() => Promise.resolve("# Neuron")) }
    } as unknown as App;

    expect(describeWorkspaceAgentContext({
      leaf: globalLeaf,
      canvasSession: null,
      vaultRoot: "/Vault"
    })).toMatchObject({
      kind: "graph",
      displayName: "Граф хранилища"
    });

    const local = await buildWorkspaceAgentTurnContext({
      app,
      vaultRoot: "/Vault",
      leaf: localLeaf,
      canvasSession: null
    });
    expect(local).toMatchObject({
      kind: "graph",
      displayName: "Граф: Neuron",
      editableFilePath: null
    });
    expect(local.applicationContext).toContain('"viewType": "localgraph"');
  });
});

function graphLeaf(
  viewType: "graph" | "localgraph",
  file: { readonly path: string; readonly extension: string } | null
): WorkspaceLeaf {
  return {
    view: {
      getViewType: () => viewType,
      getDisplayText: () => "Graph",
      ...(file === null ? {} : { file })
    },
    getViewState: () => ({ type: viewType, state: { search: "neuron" } })
  } as unknown as WorkspaceLeaf;
}
