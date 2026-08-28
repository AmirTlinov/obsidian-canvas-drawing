import { translateElementGeometry } from "../core/index";

import type {
  ConnectorEndpoint,
  DrawingOperation,
  KnownDrawingElement,
  Point
} from "../core/index";

/**
 * Clones display-space elements as one semantic set. Internal drawing
 * bindings follow their clones; native and external drawing bindings retain
 * their original targets.
 */
export function duplicateDrawingElements(
  elements: readonly KnownDrawingElement[],
  ids: ReadonlyMap<string, string>,
  delta: Point
): readonly KnownDrawingElement[] {
  const groupIds = duplicateGroupIds(elements, ids);
  return elements.map((element) => {
    const id = ids.get(element.id);
    if (id === undefined) {
      throw new TypeError(`Missing duplicate id for "${element.id}".`);
    }
    const geometry = duplicateGeometry(element, ids, delta);
    return {
      ...element,
      id,
      zIndex: element.zIndex + 1,
      ...(element.groupId === undefined
        ? {}
        : { groupId: groupIds.get(element.groupId) }),
      geometry
    } as KnownDrawingElement;
  });
}

function duplicateGroupIds(
  elements: readonly KnownDrawingElement[],
  ids: ReadonlyMap<string, string>
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const element of elements) {
    if (element.groupId === undefined || result.has(element.groupId)) {
      continue;
    }
    const firstDuplicateId = ids.get(element.id);
    if (firstDuplicateId === undefined) {
      throw new TypeError(`Missing duplicate id for "${element.id}".`);
    }
    result.set(
      element.groupId,
      `${element.groupId}:copy:${firstDuplicateId}`
    );
  }
  return result;
}

/** Creates a world-space clone first, then atomically restores its card owner. */
export function createPlacedElementOperations(
  element: KnownDrawingElement
): readonly DrawingOperation[] {
  const container = element.container;
  const { container: omitted, ...uncontained } = element;
  void omitted;
  const create = createOperation(uncontained as KnownDrawingElement);
  return container === undefined
    ? [create]
    : [
        create,
        {
          type: "set_container",
          id: element.id,
          container: { ...container }
        }
      ];
}

function duplicateGeometry(
  element: KnownDrawingElement,
  ids: ReadonlyMap<string, string>,
  delta: Point
): KnownDrawingElement["geometry"] {
  const translated = translateElementGeometry(element.geometry, delta);
  const remapEndpoint = (endpoint: ConnectorEndpoint): ConnectorEndpoint => {
    const binding = endpoint.binding;
    const target = binding?.target;
    const remapped =
      target?.kind === "drawing" ? ids.get(target.id) : undefined;
    return binding === undefined || remapped === undefined
      ? endpoint
      : {
          ...endpoint,
          binding: {
            ...binding,
            target: { kind: "drawing", id: remapped }
          }
        };
  };

  switch (translated.kind) {
    case "connector":
      return {
        ...translated,
        start: remapEndpoint(translated.start),
        end: remapEndpoint(translated.end)
      };
    case "dimension":
      return {
        ...translated,
        start: remapEndpoint(translated.start),
        end: remapEndpoint(translated.end)
      };
    case "angle":
      return {
        ...translated,
        vertex: remapEndpoint(translated.vertex),
        start: remapEndpoint(translated.start),
        end: remapEndpoint(translated.end)
      };
    case "stroke":
    case "shape":
    case "polyline":
    case "svg":
      return translated;
  }
}

function createOperation(element: KnownDrawingElement): DrawingOperation {
  switch (element.type) {
    case "shape":
      return { type: "create_shape", element };
    case "stroke":
      return { type: "create_stroke", element };
    case "connector":
      return { type: "create_connector", element };
    case "dimension":
      return { type: "create_dimension", element };
    case "angle":
      return { type: "create_angle", element };
    case "svg":
      return { type: "create_svg", element };
  }
}
