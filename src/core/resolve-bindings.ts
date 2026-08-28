import {
  type DrawingDocument,
  type DrawingWorkspace
} from "./drawing-document";
import {
  type ConnectorEndpoint,
  type DrawingElement,
  type ElementBinding
} from "./drawing-element";
import {
  normalizeDrawingDocument,
  normalizeWorkspace
} from "./drawing-codec";
import { resolveWorkspaceContainers } from "./resolve-containers";
import {
  getElementAnchorPoint,
  getRectAnchorPoint
} from "./element-geometry";
import type { Point } from "./geometry";

/**
 * Produces render/inspection geometry with bound endpoint points resolved from
 * the current workspace. The returned document is derived and must not replace
 * the persisted document: bindings remain the source of truth.
 */
export function resolveWorkspaceBindings(
  workspace: DrawingWorkspace
): DrawingDocument {
  const normalized = normalizeWorkspace(workspace);
  const projected = resolveWorkspaceContainers(normalized);
  const projectedWorkspace = { ...normalized, document: projected };
  return normalizeDrawingDocument({
    schema: projected.schema,
    elements: projected.elements.map((element) =>
      resolveElementBindingsInNormalizedWorkspace(
        projectedWorkspace,
        element
      )
    ),
    ...(projected.extensions === undefined
      ? {}
      : { extensions: projected.extensions })
  });
}

function resolveElementBindingsInNormalizedWorkspace(
  workspace: DrawingWorkspace,
  element: DrawingElement
): DrawingElement {
  if (
    element.type !== "connector" &&
    element.type !== "dimension" &&
    element.type !== "angle"
  ) {
    return element;
  }
  const resolved = {
    ...element,
    geometry: {
      ...element.geometry,
      start: resolveEndpointInNormalizedWorkspace(
        workspace,
        element.geometry.start
      ),
      end: resolveEndpointInNormalizedWorkspace(
        workspace,
        element.geometry.end
      )
    }
  } as DrawingElement;
  if (resolved.type !== "angle") {
    return resolved;
  }
  return {
    ...resolved,
    geometry: {
      ...resolved.geometry,
      vertex: resolveEndpointInNormalizedWorkspace(
        workspace,
        resolved.geometry.vertex
      )
    }
  };
}

function resolveEndpointInNormalizedWorkspace(
  workspace: DrawingWorkspace,
  endpoint: ConnectorEndpoint
): ConnectorEndpoint {
  if (endpoint.binding === undefined) {
    return endpoint;
  }
  const point = resolveBindingPointInNormalizedWorkspace(
    workspace,
    endpoint.binding
  );
  return point === null ? endpoint : { ...endpoint, point };
}

function resolveBindingPointInNormalizedWorkspace(
  workspace: DrawingWorkspace,
  binding: ElementBinding
): Point | null {
  if (binding.target.kind === "native") {
    const node = workspace.nativeNodes.find(
      (candidate) => candidate.id === binding.target.id
    );
    return node === undefined
      ? null
      : getRectAnchorPoint(node.bounds, binding.anchor);
  }

  const element = workspace.document.elements.find(
    (candidate) => candidate.id === binding.target.id
  );
  return element === undefined || element.type === "opaque"
    ? null
    : getElementAnchorPoint(element, binding.anchor);
}
