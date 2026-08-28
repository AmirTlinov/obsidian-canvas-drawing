import type { App, EventRef } from "obsidian";

import type { NativeCanvasNode } from "../core/index";

/**
 * One resolved wikilink whose source and destination both have file cards on
 * the open Canvas. It is a read-only view projection, not a Canvas edge.
 */
export interface CanvasFileLink {
  readonly fromNode: string;
  readonly toNode: string;
}

export type ResolvedFileLinks = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

export interface CanvasFileLinkSource {
  read(nodes: readonly NativeCanvasNode[]): readonly CanvasFileLink[];
  subscribe(listener: () => void): () => void;
}

/**
 * Obsidian's resolved-link index owns link meaning. This adapter only joins
 * that index to the file cards currently present on a Canvas.
 */
export class ObsidianCanvasFileLinkSource
  implements CanvasFileLinkSource {
  constructor(private readonly app: App) {}

  read(nodes: readonly NativeCanvasNode[]): readonly CanvasFileLink[] {
    return projectCanvasFileLinks(
      nodes,
      this.app.metadataCache.resolvedLinks
    );
  }

  subscribe(listener: () => void): () => void {
    const metadataRef = this.app.metadataCache.on("resolved", listener);
    const vaultRefs: readonly EventRef[] = [
      this.app.vault.on("rename", listener),
      this.app.vault.on("delete", listener)
    ];
    return () => {
      this.app.metadataCache.offref(metadataRef);
      for (const ref of vaultRefs) {
        this.app.vault.offref(ref);
      }
    };
  }
}

export function projectCanvasFileLinks(
  nodes: readonly NativeCanvasNode[],
  resolvedLinks: ResolvedFileLinks
): readonly CanvasFileLink[] {
  const nodesByFile = new Map<string, NativeCanvasNode[]>();
  for (const node of nodes) {
    if (node.type !== "file" || node.file === undefined) {
      continue;
    }
    const fileNodes = nodesByFile.get(node.file) ?? [];
    fileNodes.push(node);
    nodesByFile.set(node.file, fileNodes);
  }

  const links: CanvasFileLink[] = [];
  for (const [fromFile, fromNodes] of nodesByFile) {
    const destinations = resolvedLinks[fromFile];
    if (destinations === undefined) {
      continue;
    }
    for (const [toFile, count] of Object.entries(destinations)) {
      if (!Number.isFinite(count) || count <= 0) {
        continue;
      }
      const toNodes = nodesByFile.get(toFile);
      if (toNodes === undefined) {
        continue;
      }
      for (const fromNode of fromNodes) {
        for (const toNode of toNodes) {
          if (fromNode.id === toNode.id) {
            continue;
          }
          links.push({
            fromNode: fromNode.id,
            toNode: toNode.id
          });
        }
      }
    }
  }
  return links.sort((left, right) =>
    left.fromNode.localeCompare(right.fromNode) ||
    left.toNode.localeCompare(right.toNode)
  );
}
