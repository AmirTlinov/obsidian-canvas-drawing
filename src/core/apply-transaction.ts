import {
  CURRENT_DRAWING_SCHEMA,
  type DrawingDocument,
  type DrawingWorkspace
} from "./drawing-document";
import {
  assertStableId,
  elementHasBindings,
  type ConnectorEndpoint,
  type DrawingElement,
  type ElementBinding,
  type ElementGeometry,
  type KnownDrawingElement,
  type LabelPosition,
  type NativeElementContainer,
  type ShapeElement
} from "./drawing-element";
import {
  getWorkspaceRevision,
  inheritDrawingElementSources,
  normalizeWorkspace
} from "./drawing-codec";
import type {
  AlignableTarget,
  DrawingOperation,
  DrawingTransaction,
  TransactionReceipt,
  WorkspaceRef
} from "./drawing-operation";
import {
  DrawingValidationError,
  assertFiniteNumber,
  normalizeRect,
  rectCenter,
  scalePointBetweenRects,
  unionRects,
  type Rect
} from "./geometry";
import { getElementBounds } from "./element-geometry";
import {
  geometryInContainer,
  resolveElementContainer
} from "./resolve-containers";

export type TransactionErrorCode =
  | "stale_revision"
  | "invalid_transaction"
  | "not_found"
  | "conflict"
  | "type_mismatch"
  | "invalid_operation";

export class TransactionError extends Error {
  constructor(
    readonly code: TransactionErrorCode,
    message: string,
    readonly operationIndex?: number,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "TransactionError";
  }
}

export interface TransactionResult {
  readonly workspace: DrawingWorkspace;
  readonly document: DrawingDocument;
  readonly revision: string;
  readonly receipt: TransactionReceipt;
}

/**
 * The only mutation primitive for drawing state.
 *
 * It is deliberately pure: every operation is applied to a normalized copy and
 * the caller's workspace remains untouched if any operation fails.
 */
export function applyTransaction(
  inputWorkspace: DrawingWorkspace,
  transaction: DrawingTransaction
): TransactionResult {
  const before = normalizeWorkspace(inputWorkspace);
  const previousRevision = getWorkspaceRevision(before);

  try {
    assertStableId(transaction.transactionId, "transaction.transactionId");
  } catch (error) {
    throw new TransactionError(
      "invalid_transaction",
      error instanceof Error ? error.message : String(error),
      undefined,
      { cause: error }
    );
  }

  if (transaction.baseRevision !== previousRevision) {
    throw new TransactionError(
      "stale_revision",
      `base revision "${transaction.baseRevision}" does not match current revision "${previousRevision}"`
    );
  }

  let working = before;
  for (const [index, operation] of transaction.operations.entries()) {
    try {
      const applied = applyOperation(working, operation);
      inheritDrawingElementSources(
        working.document.elements,
        applied.document.elements
      );
      // Label edits cannot affect ordering, references, geometry or
      // containment. Validating the changed scalar at its owner avoids
      // normalizing the entire document once per label in bulk transactions.
      const candidate =
        operation.type === "set_label"
          ? applied
          : normalizeWorkspace(applied);
      if (operation.type !== "set_label") {
        assertChangedNativeBindingsHaveTargets(working, candidate);
      }
      working = candidate;
    } catch (error) {
      if (error instanceof TransactionError) {
        throw new TransactionError(
          error.code,
          error.message,
          index,
          { cause: error }
        );
      }
      throw new TransactionError(
        "invalid_operation",
        error instanceof Error ? error.message : String(error),
        index,
        { cause: error }
      );
    }
  }

  const after = normalizeWorkspace(working);
  const revision = getWorkspaceRevision(after);
  const receipt = createReceipt(
    before,
    after,
    transaction.transactionId,
    previousRevision,
    revision
  );

  return {
    workspace: after,
    document: after.document,
    revision,
    receipt
  };
}

interface NamedEndpoint {
  readonly name: "start" | "end" | "vertex";
  readonly endpoint: ConnectorEndpoint;
}

/**
 * Persisted native bindings are soft references so a Canvas delete/undo cycle
 * can detach and restore them. A mutation may preserve such a reference, but
 * it cannot introduce or change one unless its target exists now.
 */
function assertChangedNativeBindingsHaveTargets(
  before: DrawingWorkspace,
  after: DrawingWorkspace
): void {
  const beforeById = new Map(
    before.document.elements.map((element) => [element.id, element])
  );
  const nativeIds = new Set(after.nativeNodes.map((node) => node.id));

  for (const element of after.document.elements) {
    const previous = beforeById.get(element.id);
    const previousEndpoints =
      previous === undefined ? [] : getNamedEndpoints(previous);
    for (const { name, endpoint } of getNamedEndpoints(element)) {
      const binding = endpoint.binding;
      if (
        binding?.target.kind !== "native" ||
        nativeIds.has(binding.target.id)
      ) {
        continue;
      }
      const previousBinding = previousEndpoints.find(
        (candidate) => candidate.name === name
      )?.endpoint.binding;
      if (sameBinding(previousBinding, binding)) {
        continue;
      }
      throw new DrawingValidationError(
        `changed binding references missing native node "${binding.target.id}"`,
        `operation.element.${element.id}.${name}.binding`
      );
    }
  }
}

function getNamedEndpoints(element: DrawingElement): readonly NamedEndpoint[] {
  if (element.type === "connector" || element.type === "dimension") {
    return [
      { name: "start", endpoint: element.geometry.start },
      { name: "end", endpoint: element.geometry.end }
    ];
  }
  if (element.type === "angle") {
    return [
      { name: "vertex", endpoint: element.geometry.vertex },
      { name: "start", endpoint: element.geometry.start },
      { name: "end", endpoint: element.geometry.end }
    ];
  }
  return [];
}

function sameBinding(
  left: ElementBinding | undefined,
  right: ElementBinding | undefined
): boolean {
  return (
    left?.target.kind === right?.target.kind &&
    left?.target.id === right?.target.id &&
    left?.anchor === right?.anchor
  );
}

function applyOperation(
  workspace: DrawingWorkspace,
  operation: DrawingOperation
): DrawingWorkspace {
  switch (operation.type) {
    case "create_shape":
      return createElement(workspace, operation.element);
    case "create_stroke":
      return createElement(workspace, operation.element);
    case "create_connector":
      return createElement(workspace, operation.element);
    case "create_dimension":
      return createElement(workspace, operation.element);
    case "create_angle":
      return createElement(workspace, operation.element);
    case "create_svg":
      return createElement(workspace, operation.element);
    case "set_geometry":
      return setElementGeometryInWorkspace(
        workspace,
        operation.id,
        operation.geometry
      );
    case "set_style":
      return updateKnownElement(workspace, operation.id, (element) => ({
        ...element,
        style: operation.style
      }));
    case "set_label":
      return updateKnownElement(workspace, operation.id, (element) =>
        setElementLabel(element, operation.label)
      );
    case "set_label_position":
      return updateKnownElement(workspace, operation.id, (element) =>
        setElementLabelPosition(element, operation.position)
      );
    case "set_binding":
      return updateKnownElement(workspace, operation.id, (element) =>
        setElementBinding(
          element,
          operation.endpoint,
          operation.binding
        )
      );
    case "set_measurement":
      return updateKnownElement(workspace, operation.id, (element) => {
        if (
          operation.measurement.kind === "dimension" &&
          element.type === "dimension"
        ) {
          return {
            ...element,
            unit: operation.measurement.unit,
            scale: operation.measurement.scale,
            precision: operation.measurement.precision
          };
        }
        if (
          operation.measurement.kind === "angle" &&
          element.type === "angle"
        ) {
          return {
            ...element,
            unit: operation.measurement.unit,
            precision: operation.measurement.precision
          };
        }
        throw typeMismatch(
          `measurement kind "${operation.measurement.kind}" is incompatible with element "${element.id}" of type "${element.type}"`
        );
      });
    case "set_container":
      return setElementContainer(
        workspace,
        operation.id,
        operation.container
      );
    case "set_plane":
      return setElementPlane(workspace, operation.ids, operation.plane);
    case "set_z_index":
      return updateKnownElement(workspace, operation.id, (element) => ({
        ...element,
        zIndex: operation.zIndex
      }));
    case "delete_elements":
      return deleteElements(workspace, operation.ids);
    case "align":
      return alignTargets(
        workspace,
        operation.targets,
        operation.alignment,
        operation.coordinate
      );
    case "distribute":
      return distributeTargets(
        workspace,
        operation.targets,
        operation.axis,
        operation.start,
        operation.end
      );
    case "group":
      return groupElements(
        workspace,
        operation.ids,
        operation.groupId
      );
    case "ungroup":
      return ungroupElements(workspace, operation.ids);
    default:
      return unsupportedOperation(operation);
  }
}

function createElement(
  workspace: DrawingWorkspace,
  element: KnownDrawingElement
): DrawingWorkspace {
  assertStableId(element.id, "operation.element.id");
  const persistedElement = persistCreatedElement(workspace, element);
  const existing = workspace.document.elements.find(
    (candidate) => candidate.id === element.id
  );

  if (existing !== undefined) {
    const candidateWorkspace = normalizeWorkspace(
      withElements(
        workspace,
        workspace.document.elements.map((candidate) =>
          candidate.id === element.id ? persistedElement : candidate
        )
      )
    );
    const candidate = candidateWorkspace.document.elements.find(
      (entry) => entry.id === element.id
    );
    if (
      candidate !== undefined &&
      fingerprint(existing) === fingerprint(candidate)
    ) {
      return workspace;
    }
    throw new TransactionError(
      "conflict",
      `drawing element "${element.id}" already exists with different content`
    );
  }

  return withElements(workspace, [
    ...workspace.document.elements,
    persistedElement
  ]);
}

/** Create operations, like set_geometry, accept observable world geometry. */
function persistCreatedElement(
  workspace: DrawingWorkspace,
  element: KnownDrawingElement
): KnownDrawingElement {
  const container = element.container;
  if (container === undefined) {
    return element;
  }
  const node = workspace.nativeNodes.find(
    (candidate) => candidate.id === container.id
  );
  if (node === undefined) {
    throw notFound("native node", container.id);
  }
  return setElementGeometry(
    element,
    geometryInContainer(element.geometry, node)
  );
}

function updateKnownElement(
  workspace: DrawingWorkspace,
  id: string,
  update: (element: KnownDrawingElement) => KnownDrawingElement
): DrawingWorkspace {
  assertStableId(id, "operation.id");
  const index = workspace.document.elements.findIndex(
    (element) => element.id === id
  );
  if (index === -1) {
    throw notFound("drawing element", id);
  }
  const element = workspace.document.elements[index];
  if (element === undefined) {
    throw notFound("drawing element", id);
  }
  if (element.type === "opaque") {
    throw new TransactionError(
      "type_mismatch",
      `opaque element "${id}" cannot be edited by this schema`
    );
  }
  const elements = [...workspace.document.elements];
  elements[index] = update(element);
  return withElements(workspace, elements);
}

function setElementGeometry(
  element: KnownDrawingElement,
  geometry: ElementGeometry
): KnownDrawingElement {
  switch (element.type) {
    case "stroke":
      if (geometry.kind !== "stroke") {
        throw typeMismatch(
          `stroke "${element.id}" requires stroke geometry`
        );
      }
      return { ...element, geometry };
    case "shape":
      if (
        (element.shape === "polyline" && geometry.kind !== "polyline") ||
        (element.shape !== "polyline" && geometry.kind !== "shape")
      ) {
        throw typeMismatch(
          `shape "${element.id}" requires ${element.shape === "polyline" ? "polyline" : "shape"} geometry`
        );
      }
      return { ...element, geometry } as ShapeElement;
    case "connector":
      if (geometry.kind !== "connector") {
        throw typeMismatch(
          `connector "${element.id}" requires connector geometry`
        );
      }
      return { ...element, geometry };
    case "dimension":
      if (geometry.kind !== "dimension") {
        throw typeMismatch(
          `dimension "${element.id}" requires dimension geometry`
        );
      }
      return { ...element, geometry };
    case "angle":
      if (geometry.kind !== "angle") {
        throw typeMismatch(
          `angle "${element.id}" requires angle geometry`
        );
      }
      return { ...element, geometry };
    case "svg":
      if (geometry.kind !== "svg") {
        throw typeMismatch(
          `svg "${element.id}" requires svg geometry`
        );
      }
      return { ...element, geometry };
  }
}

/** `set_geometry` is always expressed in Canvas world coordinates. */
function setElementGeometryInWorkspace(
  workspace: DrawingWorkspace,
  id: string,
  geometry: ElementGeometry
): DrawingWorkspace {
  return updateKnownElement(workspace, id, (element) => {
    const updated = setElementGeometry(element, geometry);
    const container = element.container;
    if (container === undefined) {
      return updated;
    }
    const node = workspace.nativeNodes.find(
      (candidate) => candidate.id === container.id
    );
    if (node === undefined) {
      throw new TransactionError(
        "conflict",
        `contained element "${element.id}" cannot be edited while native card "${container.id}" is absent`
      );
    }
    return setElementGeometry(
      updated,
      geometryInContainer(updated.geometry, node)
    );
  });
}

function setElementContainer(
  workspace: DrawingWorkspace,
  id: string,
  container: NativeElementContainer | null
): DrawingWorkspace {
  return updateKnownElement(workspace, id, (element) => {
    if (element.container?.id === container?.id) {
      return element;
    }
    const worldElement = resolveElementContainer(workspace, element);
    if (worldElement === null) {
      throw new TransactionError(
        "conflict",
        `contained element "${element.id}" cannot leave missing native card "${element.container?.id ?? "unknown"}"`
      );
    }
    if (container === null) {
      const { container: omitted, ...detached } = worldElement;
      void omitted;
      return detached;
    }
    if (elementHasBindings(worldElement)) {
      throw new DrawingValidationError(
        "bound elements cannot be placed inside a native card",
        "operation.container"
      );
    }
    const node = workspace.nativeNodes.find(
      (candidate) => candidate.id === container.id
    );
    if (node === undefined) {
      throw notFound("native node", container.id);
    }
    return setElementGeometry(
      {
        ...worldElement,
        plane: "foreground",
        container: { kind: "native", id: container.id }
      },
      geometryInContainer(worldElement.geometry, node)
    );
  });
}

function setElementLabel(
  element: KnownDrawingElement,
  label: unknown
): KnownDrawingElement {
  if (label !== null) {
    if (typeof label !== "string") {
      throw new DrawingValidationError("expected a string or null", "operation.label");
    }
    if (label.length > 10_000) {
      throw new DrawingValidationError(
        "expected at most 10000 characters",
        "operation.label"
      );
    }
    return { ...element, label };
  }
  const { label: omitted, ...withoutLabel } = element;
  void omitted;
  return withoutLabel;
}

function setElementLabelPosition(
  element: KnownDrawingElement,
  position: LabelPosition | null
): KnownDrawingElement {
  if (element.type !== "shape" || element.shape === "polyline") {
    throw typeMismatch(
      `element "${element.id}" does not have a movable bounds label`
    );
  }
  if (position !== null) {
    return { ...element, labelPosition: position };
  }
  const { labelPosition: omitted, ...centered } = element;
  void omitted;
  return centered;
}

function setElementBinding(
  element: KnownDrawingElement,
  endpointName: "start" | "end" | "vertex",
  binding: ElementBinding | null
): KnownDrawingElement {
  if (
    element.type !== "connector" &&
    element.type !== "dimension" &&
    element.type !== "angle"
  ) {
    throw typeMismatch(
      `element "${element.id}" does not have bindable endpoints`
    );
  }

  if (endpointName === "vertex") {
    if (element.type !== "angle") {
      throw typeMismatch(
        `element "${element.id}" does not have a vertex endpoint`
      );
    }
    return {
      ...element,
      geometry: {
        ...element.geometry,
        vertex: setEndpointBinding(element.geometry.vertex, binding)
      }
    };
  }

  const endpoint = setEndpointBinding(
    element.geometry[endpointName],
    binding
  );
  return {
    ...element,
    geometry: {
      ...element.geometry,
      [endpointName]: endpoint
    }
  } as KnownDrawingElement;
}

function setEndpointBinding(
  endpoint: ConnectorEndpoint,
  binding: ElementBinding | null
): ConnectorEndpoint {
  if (binding !== null) {
    return { ...endpoint, binding };
  }
  const { binding: omitted, ...withoutBinding } = endpoint;
  void omitted;
  return withoutBinding;
}

function setElementPlane(
  workspace: DrawingWorkspace,
  ids: readonly string[],
  plane: "background" | "foreground"
): DrawingWorkspace {
  const unique = validateIdList(ids, "operation.ids");
  let next = workspace;
  for (const id of unique) {
    next = updateKnownElement(next, id, (element) => {
      if (element.container !== undefined && plane !== "foreground") {
        throw new DrawingValidationError(
          "contained elements must stay on the foreground plane",
          "operation.plane"
        );
      }
      return { ...element, plane };
    });
  }
  return next;
}

function deleteElements(
  workspace: DrawingWorkspace,
  ids: readonly string[]
): DrawingWorkspace {
  const unique = validateIdList(ids, "operation.ids");
  const existing = new Set(workspace.document.elements.map((element) => element.id));
  for (const id of unique) {
    if (!existing.has(id)) {
      throw notFound("drawing element", id);
    }
  }
  const deleted = new Set(unique);
  const elements = workspace.document.elements
    .filter((element) => !deleted.has(element.id))
    .map((element) =>
      clearDeletedBindings(element, deleted)
    );
  return withElements(workspace, elements);
}

function clearDeletedBindings(
  element: DrawingElement,
  deleted: ReadonlySet<string>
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
      endpoint.binding?.target.kind === "drawing" &&
      deleted.has(endpoint.binding.target.id)
    ) {
      return setEndpointBinding(endpoint, null);
    }
    return endpoint;
  };
  const resolved = {
    ...element,
    geometry: {
      ...element.geometry,
      start: clear(element.geometry.start),
      end: clear(element.geometry.end)
    }
  } as DrawingElement;
  if (resolved.type !== "angle") {
    return resolved;
  }
  return {
    ...resolved,
    geometry: {
      ...resolved.geometry,
      vertex: clear(resolved.geometry.vertex)
    }
  };
}

function alignTargets(
  workspace: DrawingWorkspace,
  targets: readonly AlignableTarget[],
  alignment:
    | "left"
    | "center-x"
    | "right"
    | "top"
    | "center-y"
    | "bottom",
  coordinate: number
): DrawingWorkspace {
  assertFiniteNumber(coordinate, "operation.coordinate");
  const unique = validateTargets(targets);
  let next = workspace;

  for (const target of unique) {
    const bounds = getTargetBounds(next, target);
    let x = bounds.x;
    let y = bounds.y;
    switch (alignment) {
      case "left":
        x = coordinate;
        break;
      case "center-x":
        x = coordinate - bounds.width / 2;
        break;
      case "right":
        x = coordinate - bounds.width;
        break;
      case "top":
        y = coordinate;
        break;
      case "center-y":
        y = coordinate - bounds.height / 2;
        break;
      case "bottom":
        y = coordinate - bounds.height;
        break;
    }
    next = setTargetBounds(next, target, { ...bounds, x, y });
  }
  return next;
}

function distributeTargets(
  workspace: DrawingWorkspace,
  targets: readonly AlignableTarget[],
  axis: "horizontal" | "vertical",
  start: number,
  end: number
): DrawingWorkspace {
  assertFiniteNumber(start, "operation.start");
  assertFiniteNumber(end, "operation.end");
  const unique = validateTargets(targets);
  if (unique.length < 2) {
    throw new DrawingValidationError(
      "distribution requires at least two targets",
      "operation.targets"
    );
  }

  let next = workspace;
  const denominator = unique.length - 1;
  for (const [index, target] of unique.entries()) {
    const coordinate = start + ((end - start) * index) / denominator;
    const bounds = getTargetBounds(next, target);
    const center = rectCenter(bounds);
    next = setTargetBounds(next, target, {
      ...bounds,
      x:
        axis === "horizontal"
          ? bounds.x + coordinate - center.x
          : bounds.x,
      y:
        axis === "vertical"
          ? bounds.y + coordinate - center.y
          : bounds.y
    });
  }
  return next;
}

function groupElements(
  workspace: DrawingWorkspace,
  ids: readonly string[],
  groupId: string
): DrawingWorkspace {
  assertStableId(groupId, "operation.groupId");
  const unique = validateIdList(ids, "operation.ids");
  let next = workspace;
  for (const id of unique) {
    next = updateKnownElement(next, id, (element) => ({
      ...element,
      groupId
    }));
  }
  return next;
}

function ungroupElements(
  workspace: DrawingWorkspace,
  ids: readonly string[]
): DrawingWorkspace {
  const unique = validateIdList(ids, "operation.ids");
  let next = workspace;
  for (const id of unique) {
    next = updateKnownElement(next, id, (element) => {
      const { groupId: omitted, ...withoutGroup } = element;
      void omitted;
      return withoutGroup;
    });
  }
  return next;
}

function getTargetBounds(
  workspace: DrawingWorkspace,
  target: AlignableTarget
): Rect {
  const element = workspace.document.elements.find(
    (candidate) => candidate.id === target.id
  );
  if (element === undefined) {
    throw notFound("drawing element", target.id);
  }
  if (element.type === "opaque") {
    throw typeMismatch(
      `drawing element "${target.id}" does not expose editable bounds`
    );
  }
  const worldElement = resolveElementContainer(workspace, element);
  if (worldElement === null) {
    throw new TransactionError(
      "conflict",
      `drawing element "${target.id}" belongs to a missing native card`
    );
  }
  const bounds = getElementBounds(worldElement);
  if (bounds === null) {
    throw typeMismatch(
      `drawing element "${target.id}" does not expose editable bounds`
    );
  }
  return bounds;
}

function setTargetBounds(
  workspace: DrawingWorkspace,
  target: AlignableTarget,
  bounds: Rect
): DrawingWorkspace {
  const normalized = normalizeRect(bounds, "operation.targetBounds", {
    allowEmpty: true
  });
  const element = workspace.document.elements.find(
    (candidate) => candidate.id === target.id
  );
  if (element === undefined) {
    throw notFound("drawing element", target.id);
  }
  if (element.type === "opaque") {
    throw typeMismatch(
      `drawing element "${target.id}" does not expose editable bounds`
    );
  }
  const worldElement = resolveElementContainer(workspace, element);
  if (worldElement === null) {
    throw new TransactionError(
      "conflict",
      `drawing element "${target.id}" belongs to a missing native card`
    );
  }
  const transformed = transformElementToBounds(worldElement, normalized);
  return setElementGeometryInWorkspace(
    workspace,
    target.id,
    transformed.geometry
  );
}

function transformElementToBounds(
  element: KnownDrawingElement,
  target: Rect
): KnownDrawingElement {
  const source = getElementBounds(element);
  if (source === null) {
    throw typeMismatch(
      `drawing element "${element.id}" does not expose editable bounds`
    );
  }

  switch (element.type) {
    case "stroke":
      return {
        ...element,
        geometry: {
          kind: "stroke",
          points: element.geometry.points.map((point) => ({
            ...scalePointBetweenRects(point, source, target),
            ...(point.pressure === undefined
              ? {}
              : { pressure: point.pressure })
          }))
        }
      };
    case "shape":
      if (element.shape !== "polyline") {
        return {
          ...element,
          geometry: { ...element.geometry, bounds: target }
        } as KnownDrawingElement;
      }
      return {
        ...element,
        geometry: {
          ...element.geometry,
          points: element.geometry.points.map((point) =>
            scalePointBetweenRects(point, source, target)
          )
        }
      };
    case "svg":
      return {
        ...element,
        geometry: { ...element.geometry, bounds: target }
      };
    case "connector": {
      const scaleX = source.width === 0 ? 1 : target.width / source.width;
      const scaleY = source.height === 0 ? 1 : target.height / source.height;
      const curveScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
      return {
        ...element,
        geometry: {
          ...element.geometry,
          start: transformEndpoint(element.geometry.start, source, target),
          end: transformEndpoint(element.geometry.end, source, target),
          waypoints: element.geometry.waypoints.map((point) =>
            scalePointBetweenRects(point, source, target)
          ),
          ...(element.geometry.curve === undefined
            ? {}
            : {
                curve: {
                  ...element.geometry.curve,
                  controls: element.geometry.curve.controls.map(
                    (control) => ({
                      ...control,
                      amplitude: control.amplitude * curveScale
                    })
                  )
                }
              })
        }
      };
    }
    case "dimension":
      return {
        ...element,
        geometry: {
          ...element.geometry,
          start: transformEndpoint(element.geometry.start, source, target),
          end: transformEndpoint(element.geometry.end, source, target)
        }
      };
    case "angle": {
      const scaleX = source.width === 0 ? 1 : target.width / source.width;
      const scaleY = source.height === 0 ? 1 : target.height / source.height;
      const radiusScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
      return {
        ...element,
        geometry: {
          ...element.geometry,
          vertex: transformEndpoint(
            element.geometry.vertex,
            source,
            target
          ),
          start: transformEndpoint(element.geometry.start, source, target),
          end: transformEndpoint(element.geometry.end, source, target),
          radius: element.geometry.radius * radiusScale
        }
      };
    }
  }
}

function transformEndpoint(
  endpoint: ConnectorEndpoint,
  source: Rect,
  target: Rect
): ConnectorEndpoint {
  return {
    ...endpoint,
    point: scalePointBetweenRects(endpoint.point, source, target)
  };
}

function withElements(
  workspace: DrawingWorkspace,
  elements: readonly DrawingElement[]
): DrawingWorkspace {
  return {
    ...workspace,
    document: {
      ...workspace.document,
      schema: CURRENT_DRAWING_SCHEMA,
      elements
    }
  };
}

function validateIdList(
  ids: readonly string[],
  path: string
): readonly string[] {
  if (ids.length === 0) {
    throw new DrawingValidationError("expected at least one id", path);
  }
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    assertStableId(id, `${path}[${String(index)}]`);
    if (seen.has(id)) {
      throw new DrawingValidationError(`duplicate id "${id}"`, path);
    }
    seen.add(id);
  }
  return [...ids];
}

function validateTargets(
  targets: readonly AlignableTarget[]
): readonly AlignableTarget[] {
  if (targets.length === 0) {
    throw new DrawingValidationError(
      "expected at least one target",
      "operation.targets"
    );
  }
  const seen = new Set<string>();
  return targets.map((target, index) => {
    assertStableId(target.id, `operation.targets[${String(index)}].id`);
    const key = `${target.kind}:${target.id}`;
    if (seen.has(key)) {
      throw new DrawingValidationError(
        `duplicate target "${key}"`,
        "operation.targets"
      );
    }
    seen.add(key);
    return { kind: target.kind, id: target.id };
  });
}

function createReceipt(
  before: DrawingWorkspace,
  after: DrawingWorkspace,
  transactionId: string,
  previousRevision: string,
  revision: string
): TransactionReceipt {
  const changes = diffWorkspace(before, after);
  return {
    transactionId,
    previousRevision,
    revision,
    created: changes.created,
    updated: changes.updated,
    deleted: changes.deleted,
    affectedBounds: changes.affectedBounds
  };
}

function diffWorkspace(
  before: DrawingWorkspace,
  after: DrawingWorkspace
): {
  readonly created: readonly WorkspaceRef[];
  readonly updated: readonly WorkspaceRef[];
  readonly deleted: readonly WorkspaceRef[];
  readonly affectedBounds: Rect | null;
} {
  const created: WorkspaceRef[] = [];
  const updated: WorkspaceRef[] = [];
  const deleted: WorkspaceRef[] = [];
  const affected: (Rect | null)[] = [];

  diffEntries(
    before.document.elements,
    after.document.elements,
    "drawing",
    created,
    updated,
    deleted,
    affected,
    (element) => getElementBoundsInWorkspace(before, element),
    (element) => getElementBoundsInWorkspace(after, element)
  );
  diffEntries(
    before.nativeNodes,
    after.nativeNodes,
    "native-node",
    created,
    updated,
    deleted,
    affected,
    (node) => node.bounds,
    (node) => node.bounds
  );
  diffEntries(
    before.nativeEdges,
    after.nativeEdges,
    "native-edge",
    created,
    updated,
    deleted,
    affected,
    () => null,
    () => null
  );

  const compareRef = (left: WorkspaceRef, right: WorkspaceRef) =>
    left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id);
  created.sort(compareRef);
  updated.sort(compareRef);
  deleted.sort(compareRef);

  return {
    created,
    updated,
    deleted,
    affectedBounds: unionRects(affected)
  };
}

function diffEntries<T extends { readonly id: string }>(
  before: readonly T[],
  after: readonly T[],
  kind: WorkspaceRef["kind"],
  created: WorkspaceRef[],
  updated: WorkspaceRef[],
  deleted: WorkspaceRef[],
  affected: (Rect | null)[],
  beforeBoundsOf: (entry: T) => Rect | null,
  afterBoundsOf: (entry: T) => Rect | null
): void {
  const beforeById = new Map(before.map((entry) => [entry.id, entry]));
  const afterById = new Map(after.map((entry) => [entry.id, entry]));
  const ids = new Set([...beforeById.keys(), ...afterById.keys()]);

  for (const id of ids) {
    const oldEntry = beforeById.get(id);
    const newEntry = afterById.get(id);
    const reference = { kind, id };
    if (oldEntry === undefined && newEntry !== undefined) {
      created.push(reference);
      affected.push(afterBoundsOf(newEntry));
    } else if (oldEntry !== undefined && newEntry === undefined) {
      deleted.push(reference);
      affected.push(beforeBoundsOf(oldEntry));
    } else if (
      oldEntry !== undefined &&
      newEntry !== undefined &&
      fingerprint(oldEntry) !== fingerprint(newEntry)
    ) {
      updated.push(reference);
      affected.push(beforeBoundsOf(oldEntry), afterBoundsOf(newEntry));
    }
  }
}

function getElementBoundsInWorkspace(
  workspace: DrawingWorkspace,
  element: DrawingElement
): Rect | null {
  if (element.type === "opaque") {
    return null;
  }
  const resolved = resolveElementContainer(workspace, element);
  return resolved === null ? null : getElementBounds(resolved);
}

function fingerprint(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new DrawingValidationError(
        "expected a finite number",
        "fingerprint"
      );
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        result[key] = canonicalize(entry);
      }
    }
    return result;
  }
  throw new DrawingValidationError(
    "unsupported value in fingerprint",
    "fingerprint"
  );
}

function notFound(kind: string, id: string): TransactionError {
  return new TransactionError("not_found", `${kind} "${id}" does not exist`);
}

function typeMismatch(message: string): TransactionError {
  return new TransactionError("type_mismatch", message);
}

function unsupportedOperation(operation: never): never {
  const value = operation as { readonly type?: unknown };
  throw new TransactionError(
    "invalid_operation",
    `unsupported operation "${String(value.type)}"`
  );
}
