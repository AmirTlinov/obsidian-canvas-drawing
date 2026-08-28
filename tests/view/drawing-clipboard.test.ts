import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ELEMENT_STYLE } from "../../src/core";
import {
  DRAWING_CLIPBOARD_MIME,
  DrawingClipboard
} from "../../src/view/drawing-clipboard";

import type {
  ConnectorElement,
  KnownDrawingElement,
  ShapeElement
} from "../../src/core";

describe("DrawingClipboard", () => {
  it("copies world geometry, remaps internal bindings and pastes without a card owner", () => {
    const surface = new ClipboardSurface();
    const data = new FakeClipboardData();
    const source = {
      ...rectangle("draw:source", 120, 230),
      groupId: "group:pair",
      container: { kind: "native" as const, id: "native:card" }
    };
    const connector: ConnectorElement = {
      id: "draw:connector",
      type: "connector",
      routing: "straight",
      plane: "foreground",
      zIndex: 1,
      groupId: "group:pair",
      style: DEFAULT_ELEMENT_STYLE,
      geometry: {
        kind: "connector",
        start: {
          point: { x: 220, y: 270 },
          binding: {
            target: { kind: "drawing", id: source.id },
            anchor: "right"
          }
        },
        end: {
          point: { x: 400, y: 270 },
          binding: {
            target: { kind: "native", id: "native:external" },
            anchor: "left"
          }
        },
        waypoints: []
      }
    };
    const pasted: (readonly KnownDrawingElement[])[] = [];
    let nextId = 0;
    const clipboard = new DrawingClipboard({
      surface: surface as unknown as HTMLElement,
      readSelection: () => [source, connector],
      canClaimSelection: () => true,
      canEdit: () => true,
      onCut: vi.fn(),
      onPaste: (elements) => pasted.push(elements),
      createId: (id) => `paste:${id}:${String(++nextId)}`
    });
    const copyPreventDefault = vi.fn();
    const copy = clipboardEvent(data, {}, copyPreventDefault);
    surface.dispatch("copy", copy);

    expect(copyPreventDefault).toHaveBeenCalledOnce();
    expect(data.getData(DRAWING_CLIPBOARD_MIME)).toContain(
      '"type":"canvas-drawing/clipboard"'
    );

    const pastePreventDefault = vi.fn();
    const paste = clipboardEvent(data, {}, pastePreventDefault);
    surface.dispatch("paste", paste);
    expect(pastePreventDefault).toHaveBeenCalledOnce();
    expect(pasted).toHaveLength(1);
    const [pastedSource, pastedConnector] = pasted[0] ?? [];
    expect(pastedSource).toMatchObject({
      id: "paste:draw:source:1",
      groupId: "group:pair:copy:paste:draw:source:1",
      geometry: {
        bounds: { x: 144, y: 254, width: 100, height: 80 }
      }
    });
    expect(pastedSource).not.toHaveProperty("container");
    expect(pastedConnector).toMatchObject({
      id: "paste:draw:connector:2",
      groupId: "group:pair:copy:paste:draw:source:1",
      geometry: {
        start: {
          point: { x: 244, y: 294 },
          binding: {
            target: { kind: "drawing", id: "paste:draw:source:1" }
          }
        },
        end: { point: { x: 424, y: 294 } }
      }
    });
    expect(
      pastedConnector?.type === "connector"
        ? pastedConnector.geometry.end.binding
        : undefined
    ).toBeUndefined();

    clipboard.dispose();
    expect(surface.listenerCount()).toBe(0);
  });

  it("pastes a cut selection in place and leaves unknown or text clipboard events alone", () => {
    const surface = new ClipboardSurface();
    const data = new FakeClipboardData();
    const source = rectangle("draw:cut", 10, 20);
    const cuts: string[][] = [];
    const pasted: (readonly KnownDrawingElement[])[] = [];
    const clipboard = new DrawingClipboard({
      surface: surface as unknown as HTMLElement,
      readSelection: () => [source],
      canClaimSelection: () => true,
      canEdit: () => true,
      onCut: (ids) => cuts.push([...ids]),
      onPaste: (elements) => pasted.push(elements),
      createId: () => `paste:${String(pasted.length + 1)}`
    });

    surface.dispatch("cut", clipboardEvent(data));
    surface.dispatch("paste", clipboardEvent(data));
    expect(cuts).toEqual([[source.id]]);
    expect(pasted[0]?.[0]).toMatchObject({
      geometry: { bounds: { x: 10, y: 20 } }
    });

    const unknownPreventDefault = vi.fn();
    const unknown = clipboardEvent(
      new FakeClipboardData(),
      {},
      unknownPreventDefault
    );
    surface.dispatch("paste", unknown);
    expect(unknownPreventDefault).not.toHaveBeenCalled();
    const editorCopyPreventDefault = vi.fn();
    const editorCopy = clipboardEvent(data, {
      isContentEditable: true,
      matches: () => false
    }, editorCopyPreventDefault);
    surface.dispatch("copy", editorCopy);
    expect(editorCopyPreventDefault).not.toHaveBeenCalled();
    clipboard.dispose();
  });
});

const rectangle = (id: string, x: number, y: number): ShapeElement => ({
  id,
  type: "shape",
  shape: "rectangle",
  plane: "foreground",
  zIndex: 0,
  style: DEFAULT_ELEMENT_STYLE,
  geometry: {
    kind: "shape",
    bounds: { x, y, width: 100, height: 80 },
    rotation: 0,
    cornerRadius: 0
  }
});

class FakeClipboardData {
  private readonly values = new Map<string, string>();

  setData(type: string, value: string): void {
    this.values.set(type, value);
  }

  getData(type: string): string {
    return this.values.get(type) ?? "";
  }
}

class ClipboardSurface {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: ClipboardEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce(
      (count, listeners) => count + listeners.size,
      0
    );
  }
}

const clipboardEvent = (
  clipboardData: FakeClipboardData,
  target: object = {},
  preventDefault = vi.fn()
): ClipboardEvent =>
  ({
    defaultPrevented: false,
    clipboardData,
    target,
    preventDefault,
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn()
  }) as unknown as ClipboardEvent;
