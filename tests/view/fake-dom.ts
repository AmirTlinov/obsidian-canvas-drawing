/**
 * Minimal DOM stand-in for view tests. It implements exactly the surface the
 * view layer touches, so a test exercises the real widget code instead of a
 * hand-assembled prototype whose fields can silently drift from the class.
 */

class FakeClassList {
  private readonly owner: FakeElement;

  constructor(owner: FakeElement) {
    this.owner = owner;
  }

  private tokens(): string[] {
    return this.owner.className.split(/\s+/u).filter((part) => part.length > 0);
  }

  contains(token: string): boolean {
    return this.tokens().includes(token);
  }

  add(token: string): void {
    if (!this.contains(token)) {
      this.owner.className = [...this.tokens(), token].join(" ");
    }
  }

  remove(token: string): void {
    this.owner.className = this.tokens()
      .filter((current) => current !== token)
      .join(" ");
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.contains(token);
    if (next) {
      this.add(token);
    } else {
      this.remove(token);
    }
    return next;
  }
}

class FakeStyle {
  readonly properties = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.properties.set(name, value);
  }

  getPropertyValue(name: string): string {
    return this.properties.get(name) ?? "";
  }
}

export class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument | null;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style = new FakeStyle();
  readonly classList = new FakeClassList(this);
  readonly listeners = new Map<
    string,
    (EventListenerOrEventListenerObject | null)[]
  >();
  parentElement: FakeElement | null = null;
  className = "";
  textContent: string | null = null;
  hidden = false;
  disabled = false;
  value = "";
  type = "";
  step = "";
  min = "";
  max = "";
  maxLength = -1;
  private readonly capturedPointers = new Set<number>();
  private bounds = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 24,
    bottom: 16,
    width: 24,
    height: 16
  };

  constructor(tagName: string, ownerDocument: FakeDocument | null = null) {
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
  }

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  remove(): void {
    const parent = this.parentElement;
    if (parent === null) {
      return;
    }
    const index = parent.children.indexOf(this);
    if (index !== -1) {
      parent.children.splice(index, 1);
    }
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null
  ): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null
  ): void {
    const listeners = this.listeners.get(type);
    if (listeners === undefined) {
      return;
    }
    const index = listeners.indexOf(listener);
    if (index !== -1) {
      listeners.splice(index, 1);
    }
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of this.listeners.get(event.type) ?? []) {
      if (typeof listener === "function") {
        listener.call(this, event);
      } else {
        listener?.handleEvent(event);
      }
    }
    return true;
  }

  click(): void {
    this.dispatchEvent(new Event("click"));
  }

  focus(): void {
    if (this.ownerDocument === null) {
      return;
    }
    const previous = this.ownerDocument.activeElement;
    if (previous !== null && previous !== this) {
      previous.blur();
    }
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument?.activeElement !== this) {
      return;
    }
    this.ownerDocument.activeElement = null;
    this.dispatchEvent(new Event("blur"));
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }

  getBoundingClientRect(): DOMRect {
    return {
      ...this.bounds,
      toJSON: () => ({ ...this.bounds })
    } as DOMRect;
  }

  setBoundingClientRect(
    bounds: Partial<Omit<DOMRect, "toJSON">>
  ): void {
    this.bounds = { ...this.bounds, ...bounds };
  }

  /** Supports comma-separated tag names and `[data-x]` / `[data-x="v"]`. */
  querySelectorAll(selector: string): FakeElement[] {
    const matchers = selector
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0)
      .map(compileMatcher);
    const result: FakeElement[] = [];
    const visit = (element: FakeElement): void => {
      for (const child of element.children) {
        if (matchers.some((matches) => matches(child))) {
          result.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return result;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class FakeInputElement extends FakeElement {
  checked = false;
  autocomplete = "";
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;

  constructor(ownerDocument: FakeDocument | null = null) {
    super("input", ownerDocument);
  }

  get valueAsNumber(): number {
    return this.value.length === 0 ? Number.NaN : Number(this.value);
  }

  select(): void {
    this.selectionStart = 0;
    this.selectionEnd = this.value.length;
  }
}

export class FakeSelectElement extends FakeElement {
  constructor(ownerDocument: FakeDocument | null = null) {
    super("select", ownerDocument);
  }
}

export class FakeDocument {
  activeElement: FakeElement | null = null;

  createDocumentFragment(): FakeElement {
    return new FakeElement("#document-fragment", this);
  }

  createElement(tagName: string): FakeElement {
    if (tagName === "input") {
      return new FakeInputElement(this);
    }
    if (tagName === "select") {
      return new FakeSelectElement(this);
    }
    return new FakeElement(tagName, this);
  }
}

export const asElement = (element: HTMLElement): FakeElement =>
  element as unknown as FakeElement;

export const asParent = (element: FakeElement): HTMLElement =>
  element as unknown as HTMLElement;

const compileMatcher = (
  selector: string
): ((element: FakeElement) => boolean) => {
  const attribute = /^\[([a-z-]+)(?:="([^"]*)")?\]$/u.exec(selector);
  if (attribute === null) {
    return (element) => element.tagName === selector;
  }
  const [, name, expected] = attribute;
  const key = datasetKey(name ?? "");
  return (element) => {
    const value =
      key === null
        ? element.getAttribute(name ?? "")
        : element.dataset[key] ?? null;
    return value !== null && (expected === undefined || value === expected);
  };
};

const datasetKey = (name: string): string | null => {
  if (!name.startsWith("data-")) {
    return null;
  }
  return name
    .slice(5)
    .replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
};
