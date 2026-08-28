import { execFileSync } from "node:child_process";

export function assertObsidianRunning() {
  if (process.platform !== "darwin") {
    return;
  }
  try {
    execFileSync("pgrep", ["-x", "Obsidian"], { stdio: "ignore" });
  } catch (error) {
    throw new Error(
      "Open the Canvas Drawing Lab vault in Obsidian before running a live gate. The verifier will not launch or focus Obsidian for you.",
      { cause: error }
    );
  }
}

export function beginQuietObsidianWindow(evaluateJson, owner) {
  const key = `obsidian-canvas-drawing.live-window.${owner}`;
  const state = evaluateJson(`
    const key = Symbol.for(${JSON.stringify(key)});
    const stale = globalThis[key];
    if (stale !== undefined) {
      stale.window?.off?.("focus", stale.onFocus);
      stale.window?.webContents?.setBackgroundThrottling?.(
        stale.backgroundThrottling
      );
      delete globalThis[key];
    }

    const session = {
      window: electronWindow,
      onFocus: null,
      focusEvents: 0,
      backgroundThrottling:
        electronWindow.webContents?.getBackgroundThrottling?.() ?? true,
      visible: electronWindow.isVisible?.() ?? true,
      minimized: electronWindow.isMinimized?.() ?? false,
      focused: electronWindow.isFocused?.() ?? false
    };
    session.onFocus = () => {
      session.focusEvents += 1;
    };
    electronWindow.on?.("focus", session.onFocus);
    electronWindow.webContents?.setBackgroundThrottling?.(false);
    if (!session.visible || session.minimized) {
      electronWindow.showInactive?.();
    }
    globalThis[key] = session;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    return {
      owner: ${JSON.stringify(owner)},
      visibleBefore: session.visible,
      minimizedBefore: session.minimized,
      focusedBefore: session.focused,
      visible: electronWindow.isVisible?.() ?? null,
      minimized: electronWindow.isMinimized?.() ?? null,
      focused: electronWindow.isFocused?.() ?? null,
      visibility: document.visibilityState,
      backgroundThrottling:
        electronWindow.webContents?.getBackgroundThrottling?.() ?? null
    };
  `);

  let finished = false;
  const restore = () => {
    if (finished) {
      return null;
    }
    finished = true;
    return evaluateJson(`
      const key = Symbol.for(${JSON.stringify(key)});
      const session = globalThis[key];
      if (session === undefined) {
        return { restored: false, focusEvents: 0 };
      }
      session.window?.off?.("focus", session.onFocus);
      session.window?.webContents?.setBackgroundThrottling?.(
        session.backgroundThrottling
      );
      if (!session.visible && session.window?.isVisible?.()) {
        session.window.hide?.();
      } else if (
        session.minimized &&
        session.window?.isMinimized?.() === false
      ) {
        session.window.minimize?.();
      }
      const result = {
        restored: true,
        focusEvents: session.focusEvents,
        focusedAfter: session.window?.isFocused?.() ?? null,
        visibilityAfter: document.visibilityState,
        backgroundThrottlingRestored:
          session.window?.webContents?.getBackgroundThrottling?.() ===
          session.backgroundThrottling
      };
      delete globalThis[key];
      return result;
    `);
  };
  const restoreOnExit = () => {
    try {
      restore();
    } catch {
      // The renderer may already be gone. The operating system owns cleanup.
    }
  };
  process.once("exit", restoreOnExit);

  if (
    state.focusedBefore === true &&
    process.env.CANVAS_DRAWING_LIVE_ALLOW_FOREGROUND !== "1"
  ) {
    process.off("exit", restoreOnExit);
    restore();
    throw new Error(
      "Canvas Drawing Lab is the active window. Switch to your work first, or set CANVAS_DRAWING_LIVE_ALLOW_FOREGROUND=1 when foreground interaction is intentional."
    );
  }

  return {
    state,
    finish() {
      process.off("exit", restoreOnExit);
      const result = restore();
      if (result?.focusEvents !== 0) {
        throw new Error(
          `The ${owner} live gate focused the Canvas Drawing Lab window ${String(result?.focusEvents)} time(s).`
        );
      }
      return result;
    }
  };
}
