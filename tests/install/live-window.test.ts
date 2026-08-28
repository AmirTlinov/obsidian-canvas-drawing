import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const LIVE_GATES = [
  "verify-host.mjs",
  "verify-file-edit.mjs",
  "verify-human.mjs",
  "verify-web.mjs",
  "verify-notebook.mjs"
];

describe("live-gate window ownership", () => {
  it("keeps every live gate in the background renderer", async () => {
    for (const file of LIVE_GATES) {
      const source = await readFile(path.join("scripts", file), "utf8");
      expect(source).toContain("beginQuietObsidianWindow");
      expect(source).not.toContain('open", ["-a", "Obsidian"]');
      expect(source).not.toContain("osascript");
      expect(source).not.toMatch(/electronWindow\.(?:focus|moveTop|show|restore)\?\./u);
    }
  });

  it("runs animation frames without focusing the Lab window", async () => {
    const source = await readFile("scripts/live-window.mjs", "utf8");
    expect(source).toContain("setBackgroundThrottling?.(false)");
    expect(source).toContain("showInactive?.()");
    expect(source).toContain('electronWindow.on?.("focus", session.onFocus)');
    expect(source).toContain("result?.focusEvents !== 0");
  });
});
