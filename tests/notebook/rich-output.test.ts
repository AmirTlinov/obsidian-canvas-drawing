import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rendererMocks = vi.hoisted(() => ({
  attachedHost: null as HTMLElement | null,
  attach: vi.fn(),
  modelDispose: vi.fn(),
  renderModel: vi.fn<() => Promise<void>>(),
  rendererDispose: vi.fn()
}));

vi.mock("@jupyterlab/rendermime", () => ({
  OutputModel: class {
    readonly data = { "text/plain": "render-owner" };
    readonly dispose = rendererMocks.modelDispose;
  },
  RenderMimeRegistry: class {
    preferredMimeType(): string {
      return "text/plain";
    }

    createRenderer() {
      return {
        dispose: rendererMocks.rendererDispose,
        renderModel: rendererMocks.renderModel
      };
    }
  },
  standardRendererFactories: []
}));
vi.mock("@lumino/widgets", () => ({
  Widget: class {
    static attach(renderer: unknown, host: HTMLElement): void {
      rendererMocks.attachedHost = host;
      rendererMocks.attach(renderer, host);
    }

    addClass(): void {}
  }
}));
vi.mock("plotly.js-dist-min", () => ({
  default: {
    addFrames: vi.fn(),
    newPlot: vi.fn(),
    purge: vi.fn()
  }
}));
vi.mock("../../src/notebook/widget-manager", () => ({
  JUPYTER_WIDGET_MIME: "application/vnd.jupyter.widget-view+json"
}));

import {
  APPLICATION_JSON_MIME,
  RichOutputRenderer,
  formatJsonMime
} from "../../src/notebook/rich-output";

import type { WidgetViewLease } from "../../src/notebook/widget-manager";

describe("RichOutputRenderer", () => {
  beforeEach(() => {
    rendererMocks.attachedHost = null;
    rendererMocks.attach.mockReset();
    rendererMocks.modelDispose.mockReset();
    rendererMocks.renderModel.mockReset();
    rendererMocks.renderModel.mockResolvedValue();
    rendererMocks.rendererDispose.mockReset();
  });

  it("keeps application/json structured and inert", () => {
    expect(APPLICATION_JSON_MIME).toBe("application/json");
    expect(
      formatJsonMime({
        proof: "json-proof",
        markup: "</pre><script>not executable</script>"
      })
    ).toBe(
      [
        "{",
        '  "proof": "json-proof",',
        '  "markup": "</pre><script>not executable</script>"',
        "}"
      ].join("\n")
    );
  });

  it("hands the cell its DOM lease before MIME rendering finishes", async () => {
    const render = deferred<undefined>();
    rendererMocks.renderModel.mockReturnValue(render.promise);
    rendererMocks.rendererDispose.mockImplementation(() => {
      if (rendererMocks.attachedHost?.isConnected !== true) {
        throw new Error("Widget is not attached.");
      }
    });
    const parent = connectedParent();
    const outputRenderer = new RichOutputRenderer();

    const lease = outputRenderer.render(textOutput(), parent, {
      trusted: true
    });

    await Promise.resolve();
    expect(rendererMocks.renderModel).toHaveBeenCalledOnce();
    expect(() => lease.dispose()).not.toThrow();
    expect(parent.children).toHaveLength(0);
    render.resolve(undefined);
    await render.promise;
    await Promise.resolve();

    expect(rendererMocks.rendererDispose).toHaveBeenCalledOnce();
    expect(rendererMocks.modelDispose).toHaveBeenCalledOnce();
  });

  it("returns a pending widget view after the cell closes", async () => {
    const ready = deferred<undefined>();
    const viewDispose = vi.fn();
    const widgetLease: WidgetViewLease = {
      ready: ready.promise,
      dispose: viewDispose
    };
    const widgetRenderer = {
      render: vi.fn<
        (modelId: string, host: HTMLElement) => WidgetViewLease
      >(() => widgetLease)
    };
    const parent = connectedParent();
    const outputRenderer = new RichOutputRenderer({ widgetRenderer });

    const lease = outputRenderer.render(widgetOutput(), parent, {
      trusted: true
    });
    lease.dispose();
    ready.resolve(undefined);
    await ready.promise;

    expect(widgetRenderer.render).toHaveBeenCalledOnce();
    expect(widgetRenderer.render.mock.calls[0]?.[0]).toBe(
      "widget-owner"
    );
    expect(widgetRenderer.render.mock.calls[0]?.[1]).toBeInstanceOf(
      parent.ownerDocument.defaultView?.HTMLElement ?? Object
    );
    expect(viewDispose).toHaveBeenCalledOnce();
    expect(parent.children).toHaveLength(0);
  });
});

function connectedParent(): HTMLElement {
  const dom = new JSDOM("<!doctype html><body></body>");
  const parent = dom.window.document.createElement("div");
  dom.window.document.body.append(parent);
  return parent;
}

function textOutput() {
  return {
    output_type: "display_data" as const,
    data: { "text/plain": "render-owner" },
    metadata: {}
  };
}

function widgetOutput() {
  return {
    output_type: "display_data" as const,
    data: {
      "application/vnd.jupyter.widget-view+json": {
        model_id: "widget-owner"
      }
    },
    metadata: {}
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolvePromise: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (resolvePromise === null) {
        throw new Error("Deferred promise was not initialized.");
      }
      resolvePromise(value);
    }
  };
}
