import { describe, expect, it, vi } from "vitest";

import {
  ObsidianCanvasFileLinkSource,
  projectCanvasFileLinks
} from "../../src/view/canvas-file-links";

import type { App, EventRef } from "obsidian";

describe("Canvas file-link projection", () => {
  it("joins only resolved wikilinks whose two file cards are on the Canvas", () => {
    const links = projectCanvasFileLinks([
      {
        id: "card-a",
        type: "file",
        file: "Notes/A.md",
        bounds: { x: 0, y: 0, width: 120, height: 80 }
      },
      {
        id: "card-a-copy",
        type: "file",
        file: "Notes/A.md",
        bounds: { x: 0, y: 120, width: 120, height: 80 }
      },
      {
        id: "card-b",
        type: "file",
        file: "Notes/B.md",
        bounds: { x: 300, y: 0, width: 120, height: 80 }
      },
      {
        id: "inline-text",
        type: "text",
        text: "[[Notes/B]]",
        bounds: { x: 0, y: 240, width: 120, height: 80 }
      }
    ], {
      "Notes/A.md": {
        "Notes/A.md": 1,
        "Notes/B.md": 2,
        "Notes/Missing.md": 1
      },
      "Notes/B.md": { "Notes/A.md": 1 }
    });

    expect(links).toEqual([
      {
        fromNode: "card-a",
        toNode: "card-a-copy"
      },
      {
        fromNode: "card-a",
        toNode: "card-b"
      },
      {
        fromNode: "card-a-copy",
        toNode: "card-a"
      },
      {
        fromNode: "card-a-copy",
        toNode: "card-b"
      },
      {
        fromNode: "card-b",
        toNode: "card-a"
      },
      {
        fromNode: "card-b",
        toNode: "card-a-copy"
      }
    ]);
  });

  it("refreshes from Obsidian metadata and releases every event listener", () => {
    const resolvedListeners: (() => void)[] = [];
    const vaultListeners: (() => void)[] = [];
    const metadataRef = {} as EventRef;
    const renameRef = {} as EventRef;
    const deleteRef = {} as EventRef;
    const metadataOff = vi.fn();
    const vaultOff = vi.fn();
    const app = {
      metadataCache: {
        resolvedLinks: {},
        on: vi.fn((_name: string, listener: () => void) => {
          resolvedListeners.push(listener);
          return metadataRef;
        }),
        offref: metadataOff
      },
      vault: {
        on: vi.fn((name: string, listener: () => void) => {
          vaultListeners.push(listener);
          return name === "rename" ? renameRef : deleteRef;
        }),
        offref: vaultOff
      }
    } as unknown as App;
    const listener = vi.fn();
    const source = new ObsidianCanvasFileLinkSource(app);

    const unsubscribe = source.subscribe(listener);
    resolvedListeners[0]?.();
    vaultListeners[0]?.();
    vaultListeners[1]?.();

    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    expect(metadataOff).toHaveBeenCalledWith(metadataRef);
    expect(vaultOff.mock.calls).toEqual([[renameRef], [deleteRef]]);
  });
});
