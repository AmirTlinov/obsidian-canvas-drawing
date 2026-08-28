import { beforeEach, describe, expect, it, vi } from "vitest";

const math = vi.hoisted(() => ({
  finish: vi.fn(() => Promise.resolve()),
  load: vi.fn(() => Promise.resolve()),
  render: vi.fn(
    (source: string, display: boolean) =>
      ({ source, display }) as unknown as HTMLElement
  )
}));

vi.mock("obsidian", () => ({
  finishRenderMath: math.finish,
  loadMathJax: math.load,
  renderMath: math.render
}));

import { createObsidianLatexTypesetter } from "../../src/notebook/obsidian-latex";

describe("Obsidian LaTeX typesetter", () => {
  beforeEach(() => {
    math.finish.mockClear();
    math.load.mockClear();
    math.render.mockClear();
  });

  it("renders a Jupyter text/latex payload without requiring Markdown delimiters", async () => {
    const replaceChildren = vi.fn();
    const element = {
      classList: {
        contains: (name: string) => name === "jp-RenderedLatex"
      },
      textContent: String.raw`\int_0^1 x^2 \, dx = \frac{1}{3}`,
      replaceChildren
    } as unknown as HTMLElement;

    await createObsidianLatexTypesetter().typeset(element);

    expect(math.load).toHaveBeenCalledOnce();
    expect(math.render).toHaveBeenCalledWith(
      String.raw`\int_0^1 x^2 \, dx = \frac{1}{3}`,
      true
    );
    expect(replaceChildren).toHaveBeenCalledWith(
      math.render.mock.results[0]?.value
    );
    expect(math.finish).toHaveBeenCalledOnce();
  });
});
