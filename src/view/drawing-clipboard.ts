import {
  decodeDrawingDocument,
  encodeDrawingDocumentValue,
  isKnownDrawingElement
} from "../core/index";
import { duplicateDrawingElements } from "./duplicate-elements";

import type {
  ConnectorEndpoint,
  KnownDrawingElement
} from "../core/index";

export const DRAWING_CLIPBOARD_MIME =
  "application/x-obsidian-canvas-drawing+json";
const DRAWING_CLIPBOARD_KIND = "canvas-drawing/clipboard";
const DRAWING_CLIPBOARD_VERSION = 1;
const PASTE_OFFSET = 24;

interface DrawingClipboardPayload {
  readonly type: typeof DRAWING_CLIPBOARD_KIND;
  readonly version: typeof DRAWING_CLIPBOARD_VERSION;
  readonly mode: "copy" | "cut";
  readonly document: unknown;
}

export interface DrawingClipboardOptions {
  readonly surface: HTMLElement;
  /** World-space drawing selection, never persisted card-local geometry. */
  readonly readSelection: () => readonly KnownDrawingElement[];
  readonly canClaimSelection: () => boolean;
  readonly canEdit: () => boolean;
  readonly onCut: (ids: readonly string[]) => void;
  readonly onPaste: (elements: readonly KnownDrawingElement[]) => void;
  readonly createId?: (sourceId: string) => string;
}

/**
 * Owns the browser clipboard contract for drawing selections. It claims an
 * event only for an exclusive drawing selection or a recognized drawing
 * payload, leaving ordinary text and native Canvas clipboard formats alone.
 */
export class DrawingClipboard {
  private readonly createId: (sourceId: string) => string;
  private lastPastePayload: string | null = null;
  private pasteCount = 0;

  constructor(private readonly options: DrawingClipboardOptions) {
    this.createId =
      options.createId ??
      (() => `draw:paste:${globalThis.crypto.randomUUID()}`);
    options.surface.addEventListener("copy", this.onCopy, true);
    options.surface.addEventListener("cut", this.onCut, true);
    options.surface.addEventListener("paste", this.onPaste, true);
  }

  dispose(): void {
    this.options.surface.removeEventListener("copy", this.onCopy, true);
    this.options.surface.removeEventListener("cut", this.onCut, true);
    this.options.surface.removeEventListener("paste", this.onPaste, true);
  }

  private readonly onCopy = (event: ClipboardEvent): void => {
    this.writeSelection(event, "copy");
  };

  private readonly onCut = (event: ClipboardEvent): void => {
    this.writeSelection(event, "cut");
  };

  private readonly onPaste = (event: ClipboardEvent): void => {
    if (
      event.defaultPrevented ||
      isEditableTarget(event.target) ||
      !this.options.canEdit()
    ) {
      return;
    }
    const raw = event.clipboardData?.getData(DRAWING_CLIPBOARD_MIME) ?? "";
    const payload = parsePayload(raw);
    if (payload === null || payload.elements.length === 0) {
      return;
    }

    if (raw === this.lastPastePayload) {
      this.pasteCount += 1;
    } else {
      this.lastPastePayload = raw;
      this.pasteCount = 1;
    }
    const steps = payload.mode === "cut" ? this.pasteCount - 1 : this.pasteCount;
    const ids = new Map(
      payload.elements.map((element) => [element.id, this.createId(element.id)])
    );
    const pasted = duplicateDrawingElements(payload.elements, ids, {
      x: PASTE_OFFSET * steps,
      y: PASTE_OFFSET * steps
    });
    this.options.onPaste(pasted);
    claimClipboardEvent(event);
  };

  private writeSelection(
    event: ClipboardEvent,
    mode: "copy" | "cut"
  ): void {
    if (
      event.defaultPrevented ||
      event.clipboardData === null ||
      isEditableTarget(event.target) ||
      !this.options.canClaimSelection() ||
      (mode === "cut" && !this.options.canEdit())
    ) {
      return;
    }
    const selected = this.options.readSelection();
    if (selected.length === 0) {
      return;
    }
    const raw = serializePayload(selected, mode);
    event.clipboardData.setData(DRAWING_CLIPBOARD_MIME, raw);
    this.lastPastePayload = null;
    this.pasteCount = 0;
    claimClipboardEvent(event);
    if (mode === "cut") {
      this.options.onCut(selected.map((element) => element.id));
    }
  }
}

function serializePayload(
  elements: readonly KnownDrawingElement[],
  mode: "copy" | "cut"
): string {
  const selectedIds = new Set(elements.map((element) => element.id));
  const document = encodeDrawingDocumentValue({
    schema: 1,
    elements: elements.map((element) =>
      prepareClipboardElement(element, selectedIds)
    )
  });
  const payload: DrawingClipboardPayload = {
    type: DRAWING_CLIPBOARD_KIND,
    version: DRAWING_CLIPBOARD_VERSION,
    mode,
    document
  };
  return JSON.stringify(payload);
}

function parsePayload(
  raw: string
): { readonly mode: "copy" | "cut"; readonly elements: KnownDrawingElement[] } | null {
  if (raw.length === 0) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const record = value as Record<string, unknown>;
    if (
      record.type !== DRAWING_CLIPBOARD_KIND ||
      record.version !== DRAWING_CLIPBOARD_VERSION ||
      (record.mode !== "copy" && record.mode !== "cut")
    ) {
      return null;
    }
    const document = decodeDrawingDocument(JSON.stringify(record.document));
    return {
      mode: record.mode,
      elements: document.elements.filter(isKnownDrawingElement)
    };
  } catch {
    return null;
  }
}

function prepareClipboardElement(
  element: KnownDrawingElement,
  selectedIds: ReadonlySet<string>
): KnownDrawingElement {
  const { container: omitted, ...uncontained } = element;
  void omitted;
  if (
    element.type !== "connector" &&
    element.type !== "dimension" &&
    element.type !== "angle"
  ) {
    return uncontained as KnownDrawingElement;
  }
  const keepInternalBinding = (
    endpoint: ConnectorEndpoint
  ): ConnectorEndpoint => {
    if (
      endpoint.binding?.target.kind === "drawing" &&
      selectedIds.has(endpoint.binding.target.id)
    ) {
      return endpoint;
    }
    const { binding: removed, ...fallback } = endpoint;
    void removed;
    return fallback;
  };
  const prepared = {
    ...uncontained,
    geometry: {
      ...element.geometry,
      start: keepInternalBinding(element.geometry.start),
      end: keepInternalBinding(element.geometry.end)
    }
  } as KnownDrawingElement;
  return prepared.type === "angle"
    ? {
        ...prepared,
        geometry: {
          ...prepared.geometry,
          vertex: keepInternalBinding(prepared.geometry.vertex)
        }
      }
    : prepared;
}

function claimClipboardEvent(event: ClipboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== "object") {
    return false;
  }
  const element = target as Partial<Element> & {
    readonly isContentEditable?: boolean;
  };
  return (
    element.isContentEditable === true ||
    element.matches?.("input, textarea, select, [role='textbox']") === true
  );
};
