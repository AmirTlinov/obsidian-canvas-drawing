import { readFileSync } from "node:fs";

import postcss from "postcss";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");

describe("mobile toolbar layout", () => {
  it("keeps tool settings vertical while selection actions stay horizontal", () => {
    const tool = declarationsFor(
      '.is-mobile .canvas-drawing-toolbar__style:not([data-scope="selection"])'
    );
    const selection = declarationsFor(
      '.canvas-drawing-toolbar__style[data-scope="selection"]'
    );

    expect(tool.get("flex-direction")).toBe("column");
    expect(tool.get("overflow-x")).toBe("hidden");
    expect(tool.get("overflow-y")).toBe("auto");
    expect(selection.get("flex-direction")).toBe("row");
  });
});

describe("native widget presentation", () => {
  it("removes the file label together with card chrome", () => {
    const label = declarationsFor(
      ".canvas-drawing-native-widget-node > .canvas-node-label"
    );

    expect(label.get("display")).toBe("none");
  });
});

function declarationsFor(selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  postcss.parse(styles).walkRules((rule) => {
    const selectors = rule.selectors.map((candidate) =>
      candidate.replace(/\s+/gu, " ").trim()
    );
    if (!selectors.includes(selector)) {
      return;
    }
    rule.walkDecls((declaration) => {
      declarations.set(declaration.prop, declaration.value);
    });
  });
  return declarations;
}
