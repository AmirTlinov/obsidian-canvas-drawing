import { describe, expect, it } from "vitest";

import {
  createCanvasAgentReceipt
} from "../../src/agent/canvas-agent-receipt";
import { nativeEdge, nativeNode, stroke, workspace } from "../core/fixtures";

describe("Canvas agent receipt", () => {
  it("names a newly inserted bridge as a relation rather than inventory", () => {
    const hypothesis = {
      ...nativeNode("hypothesis", 0, 0),
      type: "text",
      text: "# Гипотеза"
    };
    const result = {
      ...nativeNode("result", 900, 0),
      type: "text",
      text: "# Результат"
    };
    const mechanism = {
      ...nativeNode("mechanism", 450, 0),
      type: "text",
      text: "# Механизм C"
    };
    const before = workspace([], [hypothesis, result]);
    const after = workspace(
      [],
      [hypothesis, result, mechanism],
      [
        nativeEdge("edge-a", hypothesis.id, mechanism.id),
        nativeEdge("edge-b", mechanism.id, result.id)
      ]
    );

    const receipt = createCanvasAgentReceipt({
      before,
      after,
      revision: "revision-after"
    });

    expect(receipt).toEqual({
      text: "«Механизм C» теперь связывает «Гипотеза» и «Результат».",
      revision: "revision-after"
    });
  });

  it("names a marker without carrying presentation actions", () => {
    const marker = { ...stroke("marker-a"), brush: "marker" as const };
    const receipt = createCanvasAgentReceipt({
      before: workspace(),
      after: workspace([marker]),
      revision: "drawing-after"
    });

    expect(receipt).toEqual({
      text: "Добавлено на чертёж: маркер.",
      revision: "drawing-after"
    });
  });

  it("detects an inline web surface even when native geometry is unchanged", () => {
    const node = {
      ...nativeNode("simulator", 0, 0),
      type: "text",
      text: "# Симулятор"
    };
    const value = workspace([], [node]);
    const receipt = createCanvasAgentReceipt({
      before: value,
      after: value,
      beforeNativeData: {
        nodes: [{ id: "simulator", type: "text", text: "# Симулятор" }],
        edges: []
      },
      afterNativeData: {
        nodes: [{
          id: "simulator",
          type: "text",
          text: "# Симулятор",
          "canvas-web": {
            schema: 1,
            source: {
              kind: "inline",
              html: "<button>Run</button>",
              css: "button { color: red; }",
              script: "document.querySelector('button')?.focus();",
              language: "typescript"
            }
          }
        }],
        edges: []
      },
      revision: "web-after"
    });

    expect(receipt).toEqual({
      text: "Интерактивный пример «Симулятор» готов.",
      revision: "web-after"
    });
  });

  it("returns no receipt when the logical workspace did not change", () => {
    const value = workspace([], [nativeNode("same", 0, 0)]);
    expect(createCanvasAgentReceipt({
      before: value,
      after: value,
      revision: "same"
    })).toBeNull();
  });
});
