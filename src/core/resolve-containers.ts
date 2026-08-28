import {
  normalizeDrawingDocument,
  normalizeWorkspace
} from "./drawing-codec";
import type {
  DrawingDocument,
  DrawingWorkspace,
  NativeCanvasNode
} from "./drawing-document";
import type {
  ConnectorEndpoint,
  DrawingElement,
  ElementGeometry,
  KnownDrawingElement
} from "./drawing-element";
import { translateDrawingElement, translateElementGeometry } from "./element-geometry";

/**
 * Projects one persisted element from its card-local frame into Canvas world
 * coordinates. A missing native owner suspends the element until the same card
 * returns through Canvas undo/redo.
 */
export function resolveElementContainer(
  workspace: DrawingWorkspace,
  element: KnownDrawingElement
): KnownDrawingElement | null {
  const container = element.container;
  if (container === undefined) {
    return element;
  }
  const node = workspace.nativeNodes.find(
    (candidate) => candidate.id === container.id
  );
  return node === undefined
    ? null
    : translateDrawingElement(element, {
        x: node.bounds.x,
        y: node.bounds.y
      });
}

export function geometryInContainer(
  geometry: ElementGeometry,
  node: NativeCanvasNode
): ElementGeometry {
  return translateElementGeometry(geometry, {
    x: -node.bounds.x,
    y: -node.bounds.y
  });
}

/**
 * Produces a display-only document in world coordinates. It must never replace
 * the persisted document because contained geometry would lose its local frame.
 */
export function resolveWorkspaceContainers(
  inputWorkspace: DrawingWorkspace
): DrawingDocument {
  const workspace = normalizeWorkspace(inputWorkspace);
  const hidden = new Set<string>();
  const projected: DrawingElement[] = [];

  for (const element of workspace.document.elements) {
    if (element.type === "opaque") {
      projected.push(element);
      continue;
    }
    const resolved = resolveElementContainer(workspace, element);
    if (resolved === null) {
      hidden.add(element.id);
    } else {
      projected.push(resolved);
    }
  }

  return normalizeDrawingDocument({
    schema: workspace.document.schema,
    elements: projected.map((element) =>
      clearHiddenDrawingBindings(element, hidden)
    ),
    ...(workspace.document.extensions === undefined
      ? {}
      : { extensions: workspace.document.extensions })
  });
}

function clearHiddenDrawingBindings(
  element: DrawingElement,
  hidden: ReadonlySet<string>
): DrawingElement {
  if (
    element.type !== "connector" &&
    element.type !== "dimension" &&
    element.type !== "angle"
  ) {
    return element;
  }
  const clear = (endpoint: ConnectorEndpoint): ConnectorEndpoint => {
    if (
      endpoint.binding?.target.kind !== "drawing" ||
      !hidden.has(endpoint.binding.target.id)
    ) {
      return endpoint;
    }
    const { binding: omitted, ...fallback } = endpoint;
    void omitted;
    return fallback;
  };
  const resolved = {
    ...element,
    geometry: {
      ...element.geometry,
      start: clear(element.geometry.start),
      end: clear(element.geometry.end)
    }
  } as DrawingElement;
  return resolved.type === "angle"
    ? {
        ...resolved,
        geometry: {
          ...resolved.geometry,
          vertex: clear(resolved.geometry.vertex)
        }
      }
    : resolved;
}
