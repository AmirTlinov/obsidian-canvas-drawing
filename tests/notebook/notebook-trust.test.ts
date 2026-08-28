import { describe, expect, it } from "vitest";

import { trustedWidgetModelId } from "../../src/notebook/notebook-trust";

describe("RichOutputRenderer trust boundary", () => {
  it("never invokes a comm-backed renderer from untrusted output", () => {
    const renderedModels: string[] = [];
    const modelId = trustedWidgetModelId("widget-model", false);
    if (modelId !== null) {
      renderedModels.push(modelId);
    }

    expect(modelId).toBeNull();
    expect(renderedModels).toEqual([]);
  });

  it("allows the verified Jupyter trust path to select the widget model", () => {
    expect(trustedWidgetModelId("widget-model", true)).toBe("widget-model");
    expect(trustedWidgetModelId(null, true)).toBeNull();
  });
});
