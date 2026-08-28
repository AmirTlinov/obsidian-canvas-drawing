import { ItemView, MarkdownRenderer } from "obsidian";

import {
  WORKSPACE_AGENT_VIEW_TYPE,
  type WorkspaceAgentFeature
} from "./workspace-agent-feature";
import { WorkspaceAgentSurface } from "./workspace-agent-surface";

import type { WorkspaceLeaf } from "obsidian";

/** Native Obsidian leaf whose subject follows the active workspace content. */
export class WorkspaceAgentView extends ItemView {
  private surface: WorkspaceAgentSurface | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private feature: WorkspaceAgentFeature | null
  ) {
    super(leaf);
  }

  getViewType(): string {
    return WORKSPACE_AGENT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Codex";
  }

  getIcon(): string {
    return "message-square-text";
  }

  override onOpen(): Promise<void> {
    const feature = this.feature;
    if (feature === null) {
      return Promise.resolve();
    }
    this.contentEl.replaceChildren();
    this.surface = new WorkspaceAgentSurface({
      parent: this.contentEl,
      submit: (prompt, attachments) => feature.send(prompt, attachments),
      stop: () => feature.stop(),
      signIn: () => feature.signIn(),
      newChat: () => feature.newChat(),
      selectChat: (id) => feature.selectChat(id),
      renderMarkdown: (source, target, contextPath) =>
        MarkdownRenderer.render(
          this.app,
          source,
          target,
          contextPath ?? "",
          this
        )
    });
    this.unsubscribe = feature.subscribe((state) =>
      this.surface?.update(state)
    );
    return Promise.resolve();
  }

  override onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.surface?.dispose();
    this.surface = null;
    this.feature = null;
    this.contentEl.replaceChildren();
    return Promise.resolve();
  }

  focusComposer(): void {
    this.surface?.focus();
  }
}
