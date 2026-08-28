// @vitest-environment jsdom

import { beforeAll, describe, expect, it } from "vitest";

import type { Widget as LuminoWidget } from "@lumino/widgets";
import type {
  reconcileLuminoAttachment as reconcileAttachment
} from "../../src/notebook/lumino-lifecycle";

let Widget: typeof LuminoWidget;
let reconcileLuminoAttachment: typeof reconcileAttachment;

beforeAll(async () => {
  Object.defineProperty(globalThis, "DragEvent", {
    configurable: true,
    value: class extends Event {}
  });
  ({ Widget } = await import("@lumino/widgets"));
  ({ reconcileLuminoAttachment } = await import(
    "../../src/notebook/lumino-lifecycle"
  ));
});

describe("Obsidian to Lumino lifecycle boundary", () => {
  it("reconciles a widget whose Obsidian parent was already removed", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const widget = new Widget({ node: document.createElement("div") });
    Widget.attach(widget, host);
    host.remove();

    expect(widget.isAttached).toBe(true);
    expect(widget.node.isConnected).toBe(false);
    reconcileLuminoAttachment(widget);

    expect(widget.isAttached).toBe(false);
    expect(() => widget.dispose()).not.toThrow();
  });
});
