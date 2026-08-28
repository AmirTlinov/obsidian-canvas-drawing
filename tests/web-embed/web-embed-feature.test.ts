import type { App, EventRef } from "obsidian";
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
  TFile: class {
    path = "";
  }
}));

import { CanvasWebFeature } from "../../src/web-embed/web-embed-feature";

describe("CanvasWebFeature", () => {
  it("releases vault and workspace events through their owning emitters", () => {
    const vaultRefs = [0, 1, 2, 3].map(eventRef);
    const workspaceRef = eventRef(4);
    let vaultIndex = 0;
    const vaultOffref = vi.fn<(ref: EventRef) => void>();
    const workspaceOffref = vi.fn<(ref: EventRef) => void>();
    const app = {
      vault: {
        on: vi.fn(() => vaultRefs[vaultIndex++] as EventRef),
        offref: vaultOffref
      },
      workspace: {
        on: vi.fn(() => workspaceRef),
        offref: workspaceOffref
      }
    } as unknown as App;

    const feature = new CanvasWebFeature(app);
    feature.dispose();

    expect(vaultOffref.mock.calls.map(([ref]) => ref)).toEqual(vaultRefs);
    expect(workspaceOffref).toHaveBeenCalledExactlyOnceWith(workspaceRef);
  });
});

function eventRef(id: number): EventRef {
  return { id } as unknown as EventRef;
}
