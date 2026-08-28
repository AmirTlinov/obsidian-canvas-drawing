import {
  OutputModel,
  RenderMimeRegistry,
  standardRendererFactories
} from "@jupyterlab/rendermime";
import { Widget } from "@lumino/widgets";
import { marked } from "marked";

import {
  JUPYTER_WIDGET_MIME,
  type NotebookWidgetRenderer,
  type WidgetViewLease
} from "./widget-manager";
import { trustedWidgetModelId } from "./notebook-trust";
import { plotlyRendererFactory } from "./plotly-output";
import { reconcileLuminoAttachment } from "./lumino-lifecycle";

import type * as nbformat from "@jupyterlab/nbformat";
import type { IRenderMime } from "@jupyterlab/rendermime-interfaces";

export const APPLICATION_JSON_MIME = "application/json" as const;

export interface RichOutputRendererOptions {
  readonly widgetRenderer?: NotebookWidgetRenderer;
  readonly latexTypesetter?: IRenderMime.ILatexTypesetter;
  readonly resolver?: IRenderMime.IResolver;
}

export interface RichOutputRenderOptions {
  readonly trusted: boolean;
}

export interface RichOutputLease {
  dispose(): void;
}

/**
 * Owns the complete output-to-DOM path. Standard Jupyter MIME ranking and
 * sanitization stay authoritative; the only custom renderer is the live
 * ipywidgets comm-backed view.
 */
export class RichOutputRenderer {
  private readonly registry: RenderMimeRegistry;

  constructor(private readonly options: RichOutputRendererOptions = {}) {
    this.registry = new RenderMimeRegistry({
      initialFactories: [
        ...standardRendererFactories,
        plotlyRendererFactory,
        jsonRendererFactory
      ],
      markdownParser: {
        render: async (source) => await marked.parse(source)
      },
      ...(options.latexTypesetter === undefined
        ? {}
        : { latexTypesetter: options.latexTypesetter }),
      ...(options.resolver === undefined
        ? {}
        : { resolver: options.resolver })
    });
  }

  render(
    output: nbformat.IOutput,
    parent: HTMLElement,
    options: RichOutputRenderOptions
  ): RichOutputLease {
    const host = parent.ownerDocument.createElement("div");
    host.className = "canvas-notebook-output";
    parent.append(host);

    const widgetModelId = trustedWidgetModelId(
      getWidgetModelId(output),
      options.trusted
    );
    if (
      widgetModelId !== null &&
      this.options.widgetRenderer !== undefined
    ) {
      return this.renderWidget(widgetModelId, host);
    }

    const model = new OutputModel({
      value: output,
      trusted: options.trusted
    });
    const mimeType = this.registry.preferredMimeType(
      model.data,
      options.trusted ? "any" : "ensure"
    );
    if (mimeType === undefined) {
      renderUnknownOutput(output, host);
      return modelLease(model, host);
    }

    const renderer = this.registry.createRenderer(mimeType);
    host.dataset.mime = mimeType;
    Widget.attach(renderer, host);
    let disposed = false;
    let renderResourcesDisposed = false;
    const disposeRenderResources = (): void => {
      if (renderResourcesDisposed) {
        return;
      }
      renderResourcesDisposed = true;
      reconcileLuminoAttachment(renderer);
      renderer.dispose();
      model.dispose();
    };
    void Promise.resolve()
      .then(() => disposed ? undefined : renderer.renderModel(model))
      .catch((error: unknown) => {
        if (disposed) {
          return;
        }
        disposeRenderResources();
        renderOutputFailure(error, host);
      });
    return {
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        disposeRenderResources();
        host.remove();
      }
    };
  }

  private renderWidget(
    modelId: string,
    host: HTMLElement
  ): RichOutputLease {
    host.dataset.mime = JUPYTER_WIDGET_MIME;
    const renderer = this.options.widgetRenderer;
    if (renderer === undefined) {
      renderUnknownMimeBundle(
        {
          [JUPYTER_WIDGET_MIME]: { model_id: modelId }
        },
        host
      );
      return elementLease(host);
    }
    let widget: WidgetViewLease;
    try {
      widget = renderer.render(modelId, host);
    } catch (error) {
      renderOutputFailure(error, host);
      return elementLease(host);
    }
    let disposed = false;
    void widget.ready.catch((error: unknown) => {
      if (!disposed) {
        renderOutputFailure(error, host);
      }
    });
    return {
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        widget.dispose();
        host.remove();
      }
    };
  }
}

class RenderedJson extends Widget implements IRenderMime.IRenderer {
  constructor() {
    super();
    this.addClass("jp-RenderedJSON");
  }

  renderModel(model: IRenderMime.IMimeModel): Promise<void> {
    const pre = this.node.ownerDocument.createElement("pre");
    pre.textContent = formatJsonMime(
      model.data[APPLICATION_JSON_MIME]
    );
    this.node.replaceChildren(pre);
    return Promise.resolve();
  }
}

const jsonRendererFactory: IRenderMime.IRendererFactory = {
  safe: true,
  mimeTypes: [APPLICATION_JSON_MIME],
  // Preserve the standard RenderMime order: HTML and Markdown stay ahead,
  // while structured JSON wins over the plain-text representation.
  defaultRank: 65,
  createRenderer: () => new RenderedJson()
};

export const formatJsonMime = (value: unknown): string => {
  return JSON.stringify(value, null, 2);
};

const getWidgetModelId = (output: nbformat.IOutput): string | null => {
  if (
    output.output_type !== "display_data" &&
    output.output_type !== "execute_result" &&
    output.output_type !== "update_display_data"
  ) {
    return null;
  }
  const data = mimeBundleFromOutput(output);
  return data === null ? null : modelIdFromMimeBundle(data);
};

const modelIdFromMimeBundle = (
  bundle: nbformat.IMimeBundle
): string | null => {
  const value: unknown = bundle[JUPYTER_WIDGET_MIME];
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("model_id" in value)
  ) {
    return null;
  }
  const modelId = value.model_id;
  return typeof modelId === "string" && modelId.length > 0
    ? modelId
    : null;
};

const renderUnknownOutput = (
  output: nbformat.IOutput,
  host: HTMLElement
): void => {
  if (
    output.output_type === "display_data" ||
    output.output_type === "execute_result" ||
    output.output_type === "update_display_data"
  ) {
    const data = mimeBundleFromOutput(output);
    if (data !== null) {
      renderUnknownMimeBundle(data, host);
      return;
    }
  }
  const pre = host.ownerDocument.createElement("pre");
  pre.textContent = JSON.stringify(output, null, 2);
  host.append(pre);
};

const renderUnknownMimeBundle = (
  bundle: nbformat.IMimeBundle,
  host: HTMLElement
): void => {
  host.classList.add("canvas-notebook-output--unknown");
  const label = host.ownerDocument.createElement("div");
  label.className = "canvas-notebook-output__fallback-label";
  label.textContent = `Unsupported output: ${Object.keys(bundle).join(", ") || "empty MIME bundle"}`;
  const pre = host.ownerDocument.createElement("pre");
  pre.textContent = JSON.stringify(bundle, null, 2);
  host.replaceChildren(label, pre);
};

const renderOutputFailure = (
  error: unknown,
  host: HTMLElement
): void => {
  host.classList.add("canvas-notebook-output--error");
  const label = host.ownerDocument.createElement("div");
  label.className = "canvas-notebook-output__fallback-label";
  label.textContent = "Output could not be rendered.";
  const pre = host.ownerDocument.createElement("pre");
  pre.textContent = error instanceof Error ? error.message : String(error);
  host.replaceChildren(label, pre);
};

const modelLease = (
  model: OutputModel,
  host: HTMLElement
): RichOutputLease => {
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      model.dispose();
      host.remove();
    }
  };
};

const elementLease = (element: HTMLElement): RichOutputLease => {
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      element.remove();
    }
  };
};

const mimeBundleFromOutput = (
  output: nbformat.IOutput
): nbformat.IMimeBundle | null => {
  if (!("data" in output)) {
    return null;
  }
  const data = output.data;
  return typeof data === "object" &&
    data !== null &&
    !Array.isArray(data)
    ? (data as nbformat.IMimeBundle)
    : null;
};
