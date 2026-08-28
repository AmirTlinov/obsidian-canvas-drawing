import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import {
  buildCanvasWebSrcdoc,
  CanvasWebSurface
} from "../../src/web-embed/web-embed-surface";
import type {
  CanvasWebNodeBridge,
  CanvasWebRuntimeAddress
} from "../../src/web-embed/web-embed-broker";

const ADDRESS: CanvasWebRuntimeAddress = {
  channel: "canvas-web",
  schema: 1,
  nodeId: "inline",
  token: "test-address"
};

describe("CanvasWebSurface", () => {
  it("builds a themed HTML document with a vault base and module script", () => {
    const dom = new JSDOM(
      "<!doctype html><body class=theme-dark><div id=mount></div></body>"
    );
    const mount = dom.window.document.querySelector<HTMLElement>("#mount");
    if (mount === null) {
      throw new Error("Expected mount.");
    }
    mount.style.setProperty("--background-primary", "rgb(18, 18, 18)");
    mount.style.setProperty("--text-normal", "rgb(238, 238, 238)");

    const srcdoc = buildCanvasWebSrcdoc(
      {
        html: "<!doctype html><html><head><title>Period</title></head><body><button id=step>Step</button></body></html>",
        css: "button::after { content: '</STYLE>'; color: tomato; }",
        script: "const literal = '</SCRIPT>';\ndocument.querySelector('#step')?.addEventListener('click', () => literal);",
        baseUrl: "app://vault/Demos/period.html"
      },
      mount,
      ADDRESS
    );
    const parsed = new JSDOM(srcdoc).window.document;

    expect(parsed.querySelector("base")?.getAttribute("href")).toBe(
      "app://vault/Demos/period.html"
    );
    expect(
      parsed.querySelector("style[data-canvas-web-style]")?.textContent
    ).toContain("<\\/style>");
    const script = parsed.querySelector<HTMLScriptElement>(
      "script[data-canvas-web-script]"
    );
    expect(script?.type).toBe("module");
    expect(script?.textContent).toContain("<\\/script>");
    const runtime = parsed.querySelector<HTMLScriptElement>(
      "script[data-canvas-web-runtime]"
    );
    expect(runtime?.textContent).toContain("canvasWeb");
    expect(runtime?.textContent).toContain("DOMContentLoaded");
    expect(runtime?.textContent).toContain('message.kind === "theme"');
    expect(runtime?.compareDocumentPosition(script as Node)).toBe(
      dom.window.Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(parsed.documentElement.style.colorScheme).toBe("dark");
    expect(
      parsed.documentElement.style.getPropertyValue("--text-normal")
    ).toBe("rgb(238, 238, 238)");
  });

  it("uses only allow-scripts and renders source diagnostics inside the card", () => {
    const dom = new JSDOM("<!doctype html><body><div id=mount></div></body>");
    const mount = dom.window.document.querySelector<HTMLElement>("#mount");
    if (mount === null) {
      throw new Error("Expected mount.");
    }
    const bridgeHarness = fakeBridge();
    const bridge = bridgeHarness.bridge;
    const surface = new CanvasWebSurface(
      mount,
      {
        id: "inline",
        type: "text",
        text: "Interactive period",
        bounds: { x: 0, y: 0, width: 400, height: 300 }
      },
      bridge
    );

    expect(surface.frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(surface.frame.getAttribute("sandbox")).not.toContain(
      "allow-same-origin"
    );
    expect(bridgeHarness.attach).toHaveBeenCalledOnce();
    surface.showError(new Error("Demos/period.ts is missing"));
    expect(bridgeHarness.suspend).toHaveBeenCalledOnce();
    expect(surface.element.dataset.state).toBe("error");
    expect(surface.element.textContent).toContain(
      "Demos/period.ts is missing"
    );
    surface.dispose();
    expect(mount.children).toHaveLength(0);
  });

  it("renders a widget as a transparent bounded surface rather than a page", () => {
    const dom = new JSDOM("<!doctype html><body><div id=mount></div></body>");
    const paintFrames: FrameRequestCallback[] = [];
    Object.defineProperty(dom.window, "requestAnimationFrame", {
      value: (callback: FrameRequestCallback) => {
        paintFrames.push(callback);
        return paintFrames.length;
      },
      configurable: true
    });
    Object.defineProperty(dom.window, "cancelAnimationFrame", {
      value: () => undefined,
      configurable: true
    });
    const mount = dom.window.document.querySelector<HTMLElement>("#mount");
    if (mount === null) {
      throw new Error("Expected mount.");
    }
    const surface = new CanvasWebSurface(
      mount,
      {
        id: "slider",
        type: "text",
        text: "Cause slider",
        bounds: { x: 0, y: 0, width: 360, height: 64 }
      },
      fakeBridge().bridge,
      "widget"
    );
    Object.defineProperty(surface.element, "getBoundingClientRect", {
      value: () => ({
        x: 0,
        y: 0,
        width: 360,
        height: 64,
        top: 0,
        right: 360,
        bottom: 64,
        left: 0,
        toJSON: () => ({})
      }),
      configurable: true
    });
    surface.render({ html: "<input type=range>", css: "" });
    expect(surface.element.dataset.state).toBe("loading");
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    surface.frame.dispatchEvent(new dom.window.Event("load"));

    expect(surface.presentation).toBe("widget");
    expect(surface.element.dataset.state).toBe("ready");
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    surface.render({ html: "<button>Reloaded</button>", css: "" });
    expect(surface.element.dataset.state).toBe("loading");
    paintFrames.shift()?.(0);
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    paintFrames.shift()?.(16);
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    surface.frame.dispatchEvent(new dom.window.Event("load"));
    expect(surface.element.dataset.state).toBe("ready");
    paintFrames.shift()?.(32);
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    paintFrames.shift()?.(48);
    expect(surface.frame.getAttribute("aria-busy")).toBeNull();
    expect(surface.element.classList.contains("canvas-web--widget")).toBe(true);
    expect(surface.element.dataset.canvasWebPresentation).toBe("widget");
    expect(surface.frame.classList.contains("canvas-web__frame--painted"))
      .toBe(true);
    const parsed = new JSDOM(surface.frame.srcdoc).window.document;
    expect(
      parsed.querySelector("style[data-canvas-web-defaults]")?.textContent
    ).toContain("background: transparent");
    expect(parsed.documentElement.style.colorScheme).toBe("normal");
    expect(parsed.documentElement.dataset.canvasWebTheme).toBe("light");

    surface.dispose();
  });

  it("settles widget paint through the background-window timeout", () => {
    const dom = new JSDOM("<!doctype html><body><div id=mount></div></body>");
    const timeoutCallbacks: Array<() => void> = [];
    Object.defineProperties(dom.window, {
      requestAnimationFrame: {
        value: () => 1,
        configurable: true
      },
      cancelAnimationFrame: {
        value: () => undefined,
        configurable: true
      },
      setTimeout: {
        value: (callback: () => void) => {
          timeoutCallbacks.push(callback);
          return timeoutCallbacks.length;
        },
        configurable: true
      },
      clearTimeout: {
        value: () => undefined,
        configurable: true
      }
    });
    const mount = dom.window.document.querySelector<HTMLElement>("#mount");
    if (mount === null) {
      throw new Error("Expected mount.");
    }
    const surface = new CanvasWebSurface(
      mount,
      {
        id: "background-widget",
        type: "text",
        text: "Background widget",
        bounds: { x: 0, y: 0, width: 360, height: 180 }
      },
      fakeBridge().bridge,
      "widget"
    );
    Object.defineProperty(surface.element, "getBoundingClientRect", {
      value: () => ({
        x: 0,
        y: 0,
        width: 360,
        height: 180,
        top: 0,
        right: 360,
        bottom: 180,
        left: 0,
        toJSON: () => ({})
      }),
      configurable: true
    });

    surface.render({ html: "<button>Ready</button>", css: "" });
    surface.frame.dispatchEvent(new dom.window.Event("load"));
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    timeoutCallbacks.shift()?.();
    expect(surface.frame.getAttribute("aria-busy")).toBe("true");
    timeoutCallbacks.shift()?.();
    expect(surface.frame.getAttribute("aria-busy")).toBeNull();

    surface.dispose();
  });

  it("pushes Obsidian theme changes into the live iframe without reloading it", () => {
    const dom = new JSDOM(
      "<!doctype html><body><div id=mount></div></body>"
    );
    const mount = dom.window.document.querySelector<HTMLElement>("#mount");
    if (mount === null) {
      throw new Error("Expected mount.");
    }
    const bridgeHarness = fakeBridge();
    const surface = new CanvasWebSurface(
      mount,
      {
        id: "inline",
        type: "text",
        text: "Interactive period",
        bounds: { x: 0, y: 0, width: 400, height: 300 }
      },
      bridgeHarness.bridge
    );
    surface.render({ html: "<main></main>", css: "" });
    const target = surface.frame.contentWindow;
    if (target === null) {
      throw new Error("Expected iframe window.");
    }
    const post = vi.fn<(message: unknown, targetOrigin: string) => void>();
    Object.defineProperty(target, "postMessage", {
      value: post,
      configurable: true
    });
    dom.window.document.body.classList.add("theme-dark");
    surface.element.style.setProperty(
      "--text-normal",
      "rgb(240, 240, 240)"
    );

    surface.refreshTheme();

    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0]?.[0]).toMatchObject({
      channel: "canvas-web",
      nodeId: "inline",
      token: ADDRESS.token,
      kind: "theme",
      theme: {
        colorScheme: "dark",
        properties: {
          "--text-normal": "rgb(240, 240, 240)"
        }
      }
    });
    expect(post.mock.calls[0]?.[1]).toBe("*");
    expect(surface.frame.srcdoc).toContain("<main></main>");
    surface.dispose();
  });
});

function fakeBridge(): {
  readonly bridge: CanvasWebNodeBridge;
  readonly attach: ReturnType<
    typeof vi.fn<(frame: HTMLIFrameElement) => void>
  >;
  readonly suspend: ReturnType<typeof vi.fn<() => void>>;
} {
  const attach = vi.fn<(frame: HTMLIFrameElement) => void>();
  const suspend = vi.fn<() => void>();
  return {
    bridge: {
      attach,
      beginDocument: () => ADDRESS,
      suspend,
      release: vi.fn<() => void>()
    },
    attach,
    suspend
  };
}
