import { describe, expect, it, vi } from "vitest";

import {
  reconcileCellElements
} from "../../src/notebook/notebook-surface";
import { notebookOutputTrusted } from "../../src/notebook/notebook-trust";

vi.mock("obsidian", () => ({
  setIcon: vi.fn()
}));

describe("NotebookSurface DOM and trust contracts", () => {
  it("does not detach keyed cell editors when their order is unchanged", () => {
    const parent = new OrderedParent();
    const first = parent.create("first");
    const editor = parent.create("editor");
    const last = parent.create("last");

    reconcileCellElements(
      parent as unknown as HTMLElement,
      [first, editor, last] as unknown as HTMLElement[]
    );

    expect(parent.insertions).toBe(0);
    expect(parent.names()).toEqual(["first", "editor", "last"]);
    expect(editor.removals).toBe(0);
  });

  it("moves only the cells whose keyed order changed", () => {
    const parent = new OrderedParent();
    const first = parent.create("first");
    const second = parent.create("second");
    const third = parent.create("third");

    reconcileCellElements(
      parent as unknown as HTMLElement,
      [third, first, second] as unknown as HTMLElement[]
    );

    expect(parent.insertions).toBe(1);
    expect(parent.names()).toEqual(["third", "first", "second"]);
    expect(first.removals + second.removals + third.removals).toBe(0);
  });

  it("never accepts a persisted cell trust flag before Jupyter verifies it", () => {
    expect(notebookOutputTrusted(false, false, true)).toBe(false);
    expect(notebookOutputTrusted(false, true, true)).toBe(true);
    expect(notebookOutputTrusted(true, false, false)).toBe(true);
  });
});

class OrderedParent {
  readonly values: OrderedNode[] = [];
  readonly children: {
    readonly length: number;
    item(index: number): OrderedNode | null;
  };
  insertions = 0;

  constructor() {
    this.children = new OrderedChildren(this);
  }

  get lastElementChild(): OrderedNode | null {
    return this.values.at(-1) ?? null;
  }

  create(name: string): OrderedNode {
    const node = new OrderedNode(name, this);
    this.values.push(node);
    return node;
  }

  insertBefore(node: OrderedNode, reference: OrderedNode | null): void {
    const currentIndex = this.values.indexOf(node);
    if (currentIndex !== -1) {
      this.values.splice(currentIndex, 1);
    }
    const targetIndex =
      reference === null ? this.values.length : this.values.indexOf(reference);
    this.values.splice(targetIndex, 0, node);
    this.insertions += 1;
  }

  names(): readonly string[] {
    return this.values.map((node) => node.name);
  }
}

class OrderedChildren {
  constructor(private readonly owner: OrderedParent) {}

  get length(): number {
    return this.owner.values.length;
  }

  item(index: number): OrderedNode | null {
    return this.owner.values[index] ?? null;
  }
}

class OrderedNode {
  removals = 0;

  constructor(
    readonly name: string,
    private readonly parent: OrderedParent
  ) {}

  remove(): void {
    const index = this.parent.values.indexOf(this);
    if (index !== -1) {
      this.parent.values.splice(index, 1);
      this.removals += 1;
    }
  }
}
