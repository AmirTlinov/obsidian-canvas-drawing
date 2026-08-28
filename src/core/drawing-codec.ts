import {
  CURRENT_DRAWING_SCHEMA,
  type DrawingDocument,
  type DrawingWorkspace,
  type NativeCanvasEdge,
  type NativeCanvasNode
} from "./drawing-document";
import {
  BOUNDS_SHAPE_KINDS,
  DEFAULT_AXIS_TICK_STEP,
  DEFAULT_BRACE_CENTER,
  DEFAULT_BRACE_DEPTH,
  DEFAULT_CONCENTRIC_INNER_RADIUS,
  DEFAULT_CONCENTRIC_RINGS,
  DEFAULT_CYCLE_DIRECTION,
  DEFAULT_CYCLE_GAP_ANGLE,
  DEFAULT_CYLINDER_LEVELS,
  DEFAULT_DIAMOND_WAIST,
  DEFAULT_HEXAGON_INSET,
  DEFAULT_PARALLELOGRAM_VERTICAL_SKEW,
  DEFAULT_PARALLELOGRAM_SKEW,
  DEFAULT_POLYGON_CORNER_RADIUS,
  DEFAULT_POLYGON_SIDES,
  DEFAULT_RECTANGLE_CORNER_RADIUS,
  DEFAULT_ROUNDED_RECTANGLE_CORNER_RADIUS,
  DEFAULT_TRIANGLE_VERTICES,
  DEFAULT_WAVE_DETAILS,
  DEFAULT_ELEMENT_STYLE,
  DRAWING_ELEMENT_SOURCE,
  MAX_CONCENTRIC_RINGS,
  MAX_CYLINDER_LEVELS,
  MAX_POLYGON_SIDES,
  MAX_WAVE_DETAIL_LEVELS,
  assertStableId,
  defaultCylinderCapRatio,
  elementHasBindings,
  type AngleElement,
  type AngleGeometry,
  type BoundsShapeElement,
  type BoundsShapeGeometry,
  type BoundsShapeKind,
  type BraceShapeGeometry,
  type ConnectorCurve,
  type ConnectorCurveControl,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ConnectorGeometry,
  type DimensionElement,
  type DimensionGeometry,
  type DrawingElement,
  type ElementBinding,
  type ElementStyle,
  type JsonObject,
  type JsonValue,
  type KnownDrawingElement,
  type LabelPosition,
  type NativeElementContainer,
  type OpaqueElement,
  type PolylineGeometry,
  type PolylineShapeElement,
  type ShapeElement,
  type StrokeElement,
  type StrokeGeometry,
  type StrokePoint,
  type SvgElement,
  type SvgGeometry,
  type WaveDetail
} from "./drawing-element";
import { decodeSvgDocument } from "./svg-content";
import {
  MAX_CONNECTOR_CURVE_LEVEL,
  compareConnectorCurveControls,
  connectorCurveControlKey,
  connectorCurveParent,
  isConnectorCurveDescendant
} from "./connector-curve";
import {
  DrawingValidationError,
  assertFiniteNumber,
  normalizePoint,
  normalizeRect,
  normalizeRotation,
  rectCenter,
  type CardinalSide,
  type Point,
  type Rect
} from "./geometry";

type UnknownRecord = Record<string, unknown>;

export function decodeDrawingDocument(input: unknown): DrawingDocument {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input) as unknown;
    } catch (error) {
      throw new DrawingValidationError(
        `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        "document"
      );
    }
  }

  const record = expectRecord(value, "document");
  const schema = expectInteger(record.schema, "document.schema");
  if (schema !== CURRENT_DRAWING_SCHEMA) {
    throw new DrawingValidationError(
      `unsupported schema ${String(schema)}; expected ${String(CURRENT_DRAWING_SCHEMA)}`,
      "document.schema"
    );
  }

  const rawElements = expectArray(record.elements, "document.elements");
  const elements = rawElements.map((element, index) =>
    parseElement(element, `document.elements[${String(index)}]`)
  );

  return normalizeDrawingDocument({
    schema: CURRENT_DRAWING_SCHEMA,
    elements,
    ...(record.extensions === undefined
      ? {}
      : {
          extensions: cloneJsonObject(
            expectRecord(record.extensions, "document.extensions"),
            "document.extensions"
          )
        })
  });
}

export function normalizeDrawingDocument(
  document: DrawingDocument
): DrawingDocument {
  const elements = document.elements.map((element, index) =>
    normalizeElement(element, `document.elements[${String(index)}]`)
  );
  elements.sort(compareElements);

  const seen = new Set<string>();
  for (const element of elements) {
    if (seen.has(element.id)) {
      throw new DrawingValidationError(
        `duplicate element id "${element.id}"`,
        "document.elements"
      );
    }
    seen.add(element.id);
  }

  for (const element of elements) {
    if (
      element.type === "connector" ||
      element.type === "dimension" ||
      element.type === "angle"
    ) {
      if (element.type === "angle") {
        validateDrawingBinding(
          element.geometry.vertex,
          seen,
          element.id,
          "vertex"
        );
      }
      validateDrawingBinding(element.geometry.start, seen, element.id, "start");
      validateDrawingBinding(element.geometry.end, seen, element.id, "end");
    }
  }

  return {
    schema: CURRENT_DRAWING_SCHEMA,
    elements,
    ...(document.extensions === undefined ||
    Object.keys(document.extensions).length === 0
      ? {}
      : {
          extensions: cloneJsonObject(
            document.extensions,
            "document.extensions"
          )
        })
  };
}

export function encodeDrawingDocumentValue(
  document: DrawingDocument
): JsonObject {
  const normalized = normalizeDrawingDocument(document);
  return {
    schema: CURRENT_DRAWING_SCHEMA,
    elements: normalized.elements.map(serializeElement),
    ...(normalized.extensions === undefined
      ? {}
      : { extensions: normalized.extensions })
  };
}

export function encodeDrawingDocument(document: DrawingDocument): string {
  return stableStringify(encodeDrawingDocumentValue(document));
}

export function normalizeWorkspace(
  workspace: DrawingWorkspace
): DrawingWorkspace {
  const document = normalizeDrawingDocument(workspace.document);
  const nativeNodes = workspace.nativeNodes.map((node, index) =>
    normalizeNativeNode(node, `workspace.nativeNodes[${String(index)}]`)
  );
  let nativeEdges = workspace.nativeEdges.map((edge, index) =>
    normalizeNativeEdge(edge, `workspace.nativeEdges[${String(index)}]`)
  );
  nativeNodes.sort((left, right) => left.id.localeCompare(right.id));
  nativeEdges.sort((left, right) => left.id.localeCompare(right.id));

  assertUniqueIds(nativeNodes, "workspace.nativeNodes");
  assertUniqueIds(nativeEdges, "workspace.nativeEdges");

  const nodeIds = new Set(nativeNodes.map((node) => node.id));
  const nodesById = new Map(nativeNodes.map((node) => [node.id, node]));
  for (const edge of nativeEdges) {
    if (!nodeIds.has(edge.fromNode)) {
      throw new DrawingValidationError(
        `native edge "${edge.id}" references missing node "${edge.fromNode}"`,
        "workspace.nativeEdges"
      );
    }
    if (!nodeIds.has(edge.toNode)) {
      throw new DrawingValidationError(
        `native edge "${edge.id}" references missing node "${edge.toNode}"`,
        "workspace.nativeEdges"
      );
    }
  }
  nativeEdges = nativeEdges.map((edge) => {
    const from = nodesById.get(edge.fromNode);
    const to = nodesById.get(edge.toNode);
    if (from === undefined || to === undefined) {
      return edge;
    }
    const inferred = inferNativeEdgeSides(from.bounds, to.bounds);
    return {
      ...edge,
      fromSide: edge.fromSide ?? inferred.fromSide,
      toSide: edge.toSide ?? inferred.toSide
    };
  });

  // Drawing targets are strict document references, but native cards have an
  // external undo/delete lifecycle. A missing native target therefore keeps
  // its binding and persisted fallback point until the same node ID returns.
  return { document, nativeNodes, nativeEdges };
}

export function getWorkspaceRevision(workspace: DrawingWorkspace): string {
  const normalized = normalizeWorkspace(workspace);
  const value: JsonObject = {
    document: encodeDrawingDocumentValue(normalized.document),
    nativeNodes: normalized.nativeNodes.map(serializeNativeNode),
    nativeEdges: normalized.nativeEdges.map(serializeNativeEdge)
  };
  const bytes = new TextEncoder().encode(stableStringify(value));
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

export function stableStringify(value: JsonValue): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    assertFiniteNumber(value, "json");
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    const array = value as readonly JsonValue[];
    return `[${array.map((entry) => stableStringify(entry)).join(",")}]`;
  }

  const object = value as { readonly [key: string]: JsonValue };
  const keys = Object.keys(object).sort();
  return `{${keys
    .map((key) => {
      const entry = object[key];
      if (entry === undefined) {
        throw new DrawingValidationError(
          "undefined is not a JSON value",
          `json.${key}`
        );
      }
      return `${JSON.stringify(key)}:${stableStringify(entry)}`;
    })
    .join(",")}}`;
}

function parseElement(value: unknown, path: string): DrawingElement {
  const record = expectRecord(value, path);
  const id = expectString(record.id, `${path}.id`);
  const type = expectString(record.type, `${path}.type`);
  assertStableId(id, `${path}.id`);

  const element = (() => {
    switch (type) {
    case "stroke":
      return parseStrokeElement(record, path);
    case "shape":
      return parseShapeElement(record, path);
    case "connector":
      return parseConnectorElement(record, path);
    case "dimension":
      return parseDimensionElement(record, path);
    case "angle":
      return parseAngleElement(record, path);
    case "svg":
      return parseSvgElement(record, path);
    default:
      return parseOpaqueElement(record, type, id, path);
    }
  })();
  if (element.type === "opaque") {
    return element;
  }
  const raw = stripRecognizedLegacyFields(
    cloneJsonObject(record, path),
    element
  );
  return attachDrawingElementSource(element, {
    raw,
    canonical: serializeKnownElementCanonical(element)
  });
}

function parseStrokeElement(record: UnknownRecord, path: string): StrokeElement {
  return normalizeStrokeElement(
    {
      ...parseElementBase(record, path),
      type: "stroke",
      brush: expectEnum(record.brush, ["pen", "marker"], `${path}.brush`),
      geometry: parseStrokeGeometry(record.geometry, `${path}.geometry`)
    },
    path
  );
}

function parseShapeElement(record: UnknownRecord, path: string): ShapeElement {
  const shape = expectEnum(
    record.shape,
    [...BOUNDS_SHAPE_KINDS, "polyline"],
    `${path}.shape`
  );
  const base = parseElementBase(record, path);

  if (shape === "polyline") {
    return normalizePolylineShapeElement(
      {
        ...base,
        type: "shape",
        shape,
        geometry: parsePolylineGeometry(record.geometry, `${path}.geometry`)
      },
      path
    );
  }

  return normalizeBoundsShapeElement(
    {
      ...base,
      ...(record.labelPosition === undefined
        ? {}
        : {
            labelPosition: parseLabelPosition(
              record.labelPosition,
              `${path}.labelPosition`
            )
          }),
      type: "shape",
      shape,
      geometry: parseBoundsShapeGeometry(
        record.geometry,
        shape,
        `${path}.geometry`
      )
    } as BoundsShapeElement,
    path
  );
}

function parseConnectorElement(
  record: UnknownRecord,
  path: string
): ConnectorElement {
  return normalizeConnectorElement(
    {
      ...parseElementBase(record, path),
      type: "connector",
      routing: expectEnum(
        record.routing,
        ["straight", "orthogonal"],
        `${path}.routing`
      ),
      geometry: parseConnectorGeometry(record.geometry, `${path}.geometry`)
    },
    path
  );
}

function parseDimensionElement(
  record: UnknownRecord,
  path: string
): DimensionElement {
  return normalizeDimensionElement(
    {
      ...parseElementBase(record, path),
      type: "dimension",
      geometry: parseDimensionGeometry(record.geometry, `${path}.geometry`),
      unit: expectString(record.unit, `${path}.unit`),
      scale: expectNumber(record.scale, `${path}.scale`),
      precision: expectInteger(record.precision, `${path}.precision`)
    },
    path
  );
}

function parseAngleElement(
  record: UnknownRecord,
  path: string
): AngleElement {
  return normalizeAngleElement(
    {
      ...parseElementBase(record, path),
      type: "angle",
      geometry: parseAngleGeometry(record.geometry, `${path}.geometry`),
      unit: expectEnum(
        record.unit,
        ["degrees", "radians"],
        `${path}.unit`
      ),
      precision: expectInteger(record.precision, `${path}.precision`)
    },
    path
  );
}

function parseSvgElement(record: UnknownRecord, path: string): SvgElement {
  return normalizeSvgElement(
    {
      ...parseElementBase(record, path),
      type: "svg",
      content: expectString(record.content, `${path}.content`),
      geometry: parseSvgGeometry(record.geometry, `${path}.geometry`)
    },
    path
  );
}

function parseOpaqueElement(
  record: UnknownRecord,
  sourceType: string,
  id: string,
  path: string
): OpaqueElement {
  const raw = cloneJsonObject(record, path);
  return normalizeOpaqueElement(
    {
      type: "opaque",
      id,
      sourceType,
      plane:
        record.plane === undefined
          ? "foreground"
          : expectEnum(
              record.plane,
              ["background", "foreground"],
              `${path}.plane`
            ),
      zIndex:
        record.zIndex === undefined
          ? 0
          : expectInteger(record.zIndex, `${path}.zIndex`),
      raw
    },
    path
  );
}

function parseElementBase(
  record: UnknownRecord,
  path: string
): Omit<KnownDrawingElement, "type" | "geometry"> {
  const label =
    record.label === undefined
      ? {}
      : { label: expectString(record.label, `${path}.label`) };
  const groupId =
    record.groupId === undefined
      ? {}
      : { groupId: expectString(record.groupId, `${path}.groupId`) };
  const container =
    record.container === undefined
      ? {}
      : {
          container: parseNativeElementContainer(
            record.container,
            `${path}.container`
          )
        };
  return {
    id: expectString(record.id, `${path}.id`),
    plane: expectEnum(
      record.plane,
      ["background", "foreground"],
      `${path}.plane`
    ),
    zIndex: expectInteger(record.zIndex, `${path}.zIndex`),
    style: parseStyle(record.style, `${path}.style`),
    ...label,
    ...groupId,
    ...container
  };
}

function normalizeElement(element: DrawingElement, path: string): DrawingElement {
  const normalized = (() => {
    switch (element.type) {
    case "stroke":
      return normalizeStrokeElement(element, path);
    case "shape":
      return element.shape === "polyline"
        ? normalizePolylineShapeElement(element, path)
        : normalizeBoundsShapeElement(element, path);
    case "connector":
      return normalizeConnectorElement(element, path);
    case "dimension":
      return normalizeDimensionElement(element, path);
    case "angle":
      return normalizeAngleElement(element, path);
    case "svg":
      return normalizeSvgElement(element, path);
    case "opaque":
      return normalizeOpaqueElement(element, path);
    }
  })();
  if (normalized.type !== "opaque" && normalized.container !== undefined) {
    if (normalized.plane !== "foreground") {
      throw new DrawingValidationError(
        "contained elements must use the foreground plane",
        `${path}.plane`
      );
    }
    if (elementHasBindings(normalized)) {
      throw new DrawingValidationError(
        "contained elements cannot bind outside their native card",
        `${path}.container`
      );
    }
  }
  return inheritDrawingElementSource(element, normalized);
}

function normalizeStrokeElement(
  element: StrokeElement,
  path: string
): StrokeElement {
  const base = normalizeElementBase(element, path);
  return {
    ...base,
    type: "stroke",
    brush: expectEnum(element.brush, ["pen", "marker"], `${path}.brush`),
    geometry: normalizeStrokeGeometry(element.geometry, `${path}.geometry`)
  };
}

function normalizeBoundsShapeElement(
  element: BoundsShapeElement,
  path: string
): BoundsShapeElement {
  const base = normalizeElementBase(element, path);
  const labelPosition =
    element.labelPosition === undefined
      ? {}
      : {
          labelPosition: normalizeLabelPosition(
            element.labelPosition,
            `${path}.labelPosition`
          )
        };
  const shape = expectEnum(
    element.shape,
    BOUNDS_SHAPE_KINDS,
    `${path}.shape`
  );
  return {
    ...base,
    ...labelPosition,
    type: "shape",
    shape,
    geometry: normalizeBoundsShapeGeometry(
      shape,
      element.geometry,
      `${path}.geometry`
    )
  } as BoundsShapeElement;
}

function normalizePolylineShapeElement(
  element: PolylineShapeElement,
  path: string
): PolylineShapeElement {
  const base = normalizeElementBase(element, path);
  return {
    ...base,
    type: "shape",
    shape: "polyline",
    geometry: normalizePolylineGeometry(element.geometry, `${path}.geometry`)
  };
}

function normalizeConnectorElement(
  element: ConnectorElement,
  path: string
): ConnectorElement {
  const base = normalizeElementBase(element, path);
  const routing = expectEnum(
    element.routing,
    ["straight", "orthogonal"],
    `${path}.routing`
  );
  const geometry = normalizeConnectorGeometry(
    element.geometry,
    `${path}.geometry`
  );
  if (
    geometry.curve !== undefined &&
    (routing !== "straight" || geometry.waypoints.length > 0)
  ) {
    throw new DrawingValidationError(
      "curve requires straight routing without waypoints",
      `${path}.geometry.curve`
    );
  }
  return {
    ...base,
    type: "connector",
    routing,
    geometry
  };
}

function normalizeDimensionElement(
  element: DimensionElement,
  path: string
): DimensionElement {
  const base = normalizeElementBase(element, path);
  const precision = expectInteger(element.precision, `${path}.precision`);
  if (precision < 0 || precision > 12) {
    throw new DrawingValidationError(
      "precision must be between 0 and 12",
      `${path}.precision`
    );
  }
  if (element.unit.length > 32) {
    throw new DrawingValidationError(
      "unit must be at most 32 characters",
      `${path}.unit`
    );
  }
  assertFiniteNumber(element.scale, `${path}.scale`);
  if (element.scale <= 0) {
    throw new DrawingValidationError(
      "scale must be positive",
      `${path}.scale`
    );
  }
  return {
    ...base,
    type: "dimension",
    geometry: normalizeDimensionGeometry(
      element.geometry,
      `${path}.geometry`
    ),
    unit: element.unit,
    scale: element.scale,
    precision
  };
}

function normalizeAngleElement(
  element: AngleElement,
  path: string
): AngleElement {
  const base = normalizeElementBase(element, path);
  const precision = expectInteger(element.precision, `${path}.precision`);
  if (precision < 0 || precision > 12) {
    throw new DrawingValidationError(
      "precision must be between 0 and 12",
      `${path}.precision`
    );
  }
  return {
    ...base,
    type: "angle",
    geometry: normalizeAngleGeometry(element.geometry, `${path}.geometry`),
    unit: expectEnum(
      element.unit,
      ["degrees", "radians"],
      `${path}.unit`
    ),
    precision
  };
}

function normalizeSvgElement(element: SvgElement, path: string): SvgElement {
  const base = normalizeElementBase(element, path);
  return {
    ...base,
    type: "svg",
    content: decodeSvgDocument(
      element.content,
      `${path}.content`
    ).content,
    geometry: normalizeSvgGeometry(element.geometry, `${path}.geometry`)
  };
}

function normalizeOpaqueElement(
  element: OpaqueElement,
  path: string
): OpaqueElement {
  assertStableId(element.id, `${path}.id`);
  if (element.sourceType.length === 0 || element.sourceType === "opaque") {
    throw new DrawingValidationError(
      "sourceType must identify an unknown serialized element kind",
      `${path}.sourceType`
    );
  }
  const raw = cloneJsonObject(element.raw, `${path}.raw`);
  if (raw.id !== element.id || raw.type !== element.sourceType) {
    throw new DrawingValidationError(
      "raw id/type must match the opaque wrapper",
      `${path}.raw`
    );
  }
  return {
    type: "opaque",
    id: element.id,
    sourceType: element.sourceType,
    plane: expectEnum(
      element.plane,
      ["background", "foreground"],
      `${path}.plane`
    ),
    zIndex: expectInteger(element.zIndex, `${path}.zIndex`),
    raw
  };
}

function normalizeElementBase(
  element: KnownDrawingElement,
  path: string
): Omit<KnownDrawingElement, "type" | "geometry"> {
  assertStableId(element.id, `${path}.id`);
  const label =
    element.label === undefined
      ? {}
      : { label: normalizeLabel(element.label, `${path}.label`) };
  const groupId =
    element.groupId === undefined
      ? {}
      : {
          groupId: normalizeId(element.groupId, `${path}.groupId`)
        };
  const container =
    element.container === undefined
      ? {}
      : {
          container: normalizeNativeElementContainer(
            element.container,
            `${path}.container`
          )
        };
  return {
    id: element.id,
    plane: expectEnum(
      element.plane,
      ["background", "foreground"],
      `${path}.plane`
    ),
    zIndex: expectInteger(element.zIndex, `${path}.zIndex`),
    style: normalizeStyle(element.style, `${path}.style`),
    ...label,
    ...groupId,
    ...container
  };
}

export function inheritDrawingElementSource(
  source: DrawingElement,
  target: DrawingElement
): DrawingElement {
  if (source.type === "opaque" || target.type === "opaque") {
    return target;
  }
  const envelope = source[DRAWING_ELEMENT_SOURCE];
  return envelope === undefined
    ? target
    : attachDrawingElementSource(target, envelope);
}

export function inheritDrawingElementSources(
  source: readonly DrawingElement[],
  target: readonly DrawingElement[]
): void {
  const byId = new Map(source.map((element) => [element.id, element]));
  for (const element of target) {
    const previous = byId.get(element.id);
    if (previous !== undefined) {
      inheritDrawingElementSource(previous, element);
    }
  }
}

function attachDrawingElementSource<T extends KnownDrawingElement>(
  element: T,
  source: NonNullable<KnownDrawingElement[typeof DRAWING_ELEMENT_SOURCE]>
): T {
  Object.defineProperty(element, DRAWING_ELEMENT_SOURCE, {
    configurable: true,
    enumerable: false,
    value: source
  });
  return element;
}

function parseNativeElementContainer(
  value: unknown,
  path: string
): NativeElementContainer {
  const record = expectRecord(value, path);
  return normalizeNativeElementContainer(
    {
      kind: expectEnum(record.kind, ["native"], `${path}.kind`),
      id: expectString(record.id, `${path}.id`)
    },
    path
  );
}

function normalizeNativeElementContainer(
  container: NativeElementContainer,
  path: string
): NativeElementContainer {
  assertStableId(container.id, `${path}.id`);
  return {
    kind: expectEnum(container.kind, ["native"], `${path}.kind`),
    id: container.id
  };
}

function parseStyle(value: unknown, path: string): ElementStyle {
  const record = expectRecord(value, path);
  return normalizeStyle(
    {
      stroke: expectString(record.stroke, `${path}.stroke`),
      strokeWidth: expectNumber(record.strokeWidth, `${path}.strokeWidth`),
      fill:
        record.fill === null
          ? null
          : expectString(record.fill, `${path}.fill`),
      opacity: expectNumber(record.opacity, `${path}.opacity`),
      dash: expectArray(record.dash, `${path}.dash`).map((entry, index) =>
        expectNumber(entry, `${path}.dash[${String(index)}]`)
      ),
      lineCap: expectEnum(
        record.lineCap,
        ["round", "square", "butt"],
        `${path}.lineCap`
      ),
      lineJoin: expectEnum(
        record.lineJoin,
        ["round", "bevel", "miter"],
        `${path}.lineJoin`
      ),
      markerStart: expectEnum(
        record.markerStart,
        ["none", "arrow", "dot"],
        `${path}.markerStart`
      ),
      markerEnd: expectEnum(
        record.markerEnd,
        ["none", "arrow", "dot"],
        `${path}.markerEnd`
      ),
      fontSize: expectNumber(record.fontSize, `${path}.fontSize`),
      ...(record.fontFamily === undefined
        ? {}
        : {
            fontFamily: expectString(
              record.fontFamily,
              `${path}.fontFamily`
            )
          })
    },
    path
  );
}

function normalizeStyle(style: ElementStyle, path: string): ElementStyle {
  const stroke = normalizePaint(style.stroke, `${path}.stroke`);
  const fill =
    style.fill === null ? null : normalizePaint(style.fill, `${path}.fill`);
  assertFiniteNumber(style.strokeWidth, `${path}.strokeWidth`);
  assertFiniteNumber(style.opacity, `${path}.opacity`);
  assertFiniteNumber(style.fontSize, `${path}.fontSize`);
  if (style.strokeWidth <= 0) {
    throw new DrawingValidationError(
      "strokeWidth must be positive",
      `${path}.strokeWidth`
    );
  }
  if (style.opacity < 0 || style.opacity > 1) {
    throw new DrawingValidationError(
      "opacity must be between 0 and 1",
      `${path}.opacity`
    );
  }
  if (style.fontSize <= 0) {
    throw new DrawingValidationError(
      "fontSize must be positive",
      `${path}.fontSize`
    );
  }
  const dash = style.dash.map((entry, index) => {
    assertFiniteNumber(entry, `${path}.dash[${String(index)}]`);
    if (entry < 0) {
      throw new DrawingValidationError(
        "dash entries must be non-negative",
        `${path}.dash[${String(index)}]`
      );
    }
    return Object.is(entry, -0) ? 0 : entry;
  });
  const fontFamily =
    style.fontFamily === undefined
      ? {}
      : {
          fontFamily: normalizeLabel(
            style.fontFamily,
            `${path}.fontFamily`,
            256
          )
        };
  return {
    stroke,
    strokeWidth: style.strokeWidth,
    fill,
    opacity: style.opacity,
    dash,
    lineCap: expectEnum(
      style.lineCap,
      ["round", "square", "butt"],
      `${path}.lineCap`
    ),
    lineJoin: expectEnum(
      style.lineJoin,
      ["round", "bevel", "miter"],
      `${path}.lineJoin`
    ),
    markerStart: expectEnum(
      style.markerStart,
      ["none", "arrow", "dot"],
      `${path}.markerStart`
    ),
    markerEnd: expectEnum(
      style.markerEnd,
      ["none", "arrow", "dot"],
      `${path}.markerEnd`
    ),
    fontSize: style.fontSize,
    ...fontFamily
  };
}

function parseStrokeGeometry(value: unknown, path: string): StrokeGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "stroke") {
    throw new DrawingValidationError('expected kind "stroke"', `${path}.kind`);
  }
  return normalizeStrokeGeometry(
    {
      kind: "stroke",
      points: expectArray(record.points, `${path}.points`).map((entry, index) =>
        parseStrokePoint(entry, `${path}.points[${String(index)}]`)
      )
    },
    path
  );
}

function normalizeStrokeGeometry(
  geometry: StrokeGeometry,
  path: string
): StrokeGeometry {
  if (geometry.points.length === 0) {
    throw new DrawingValidationError(
      "a stroke requires at least one point",
      `${path}.points`
    );
  }
  return {
    kind: "stroke",
    points: geometry.points.map((point, index) =>
      normalizeStrokePoint(point, `${path}.points[${String(index)}]`)
    )
  };
}

function parseStrokePoint(value: unknown, path: string): StrokePoint {
  const record = expectRecord(value, path);
  return normalizeStrokePoint(
    {
      x: expectNumber(record.x, `${path}.x`),
      y: expectNumber(record.y, `${path}.y`),
      ...(record.pressure === undefined
        ? {}
        : { pressure: expectNumber(record.pressure, `${path}.pressure`) })
    },
    path
  );
}

function normalizeStrokePoint(point: StrokePoint, path: string): StrokePoint {
  const normalized = normalizePoint(point, path);
  if (point.pressure === undefined) {
    return normalized;
  }
  assertFiniteNumber(point.pressure, `${path}.pressure`);
  if (point.pressure < 0 || point.pressure > 1) {
    throw new DrawingValidationError(
      "pressure must be between 0 and 1",
      `${path}.pressure`
    );
  }
  return { ...normalized, pressure: point.pressure };
}

function parseBoundsShapeGeometry(
  value: unknown,
  shape: BoundsShapeKind,
  path: string
): BoundsShapeElement["geometry"] {
  const record = expectRecord(value, path);
  if (record.kind !== "shape") {
    throw new DrawingValidationError('expected kind "shape"', `${path}.kind`);
  }
  const base: BoundsShapeGeometry = {
    kind: "shape",
    bounds: parseRect(record.bounds, `${path}.bounds`),
    rotation: expectNumber(record.rotation, `${path}.rotation`)
  };
  const geometry = (() => {
    switch (shape) {
      case "rectangle":
      case "rounded-rectangle":
        return {
          ...base,
          cornerRadius:
            record.cornerRadius === undefined
              ? shape === "rectangle"
                ? DEFAULT_RECTANGLE_CORNER_RADIUS
                : DEFAULT_ROUNDED_RECTANGLE_CORNER_RADIUS
              : expectNumber(record.cornerRadius, `${path}.cornerRadius`)
        };
      case "ellipse": {
        const legacyInner =
          record.innerRadius === undefined
            ? DEFAULT_CONCENTRIC_INNER_RADIUS
            : expectNumber(record.innerRadius, `${path}.innerRadius`);
        const rings =
          record.rings === undefined
            ? record.innerRadius !== undefined && legacyInner > 0
              ? 1
              : DEFAULT_CONCENTRIC_RINGS
            : expectInteger(record.rings, `${path}.rings`);
        return {
          ...base,
          innerRadius:
            rings === 0 && legacyInner === 0
              ? DEFAULT_CONCENTRIC_INNER_RADIUS
              : legacyInner,
          rings
        };
      }
      case "diamond":
        return {
          ...base,
          waist:
            record.waist === undefined
              ? DEFAULT_DIAMOND_WAIST
              : expectNumber(record.waist, `${path}.waist`),
          cornerRadius:
            record.cornerRadius === undefined
              ? DEFAULT_POLYGON_CORNER_RADIUS
              : expectNumber(record.cornerRadius, `${path}.cornerRadius`)
        };
      case "triangle":
        return {
          ...base,
          vertices:
            record.vertices === undefined
              ? legacyTriangleVertices(record.apex, path)
              : parseTriangleVertices(record.vertices, `${path}.vertices`),
          cornerRadius:
            record.cornerRadius === undefined
              ? DEFAULT_POLYGON_CORNER_RADIUS
              : expectNumber(record.cornerRadius, `${path}.cornerRadius`)
        };
      case "hexagon":
        return {
          ...base,
          inset:
            record.inset === undefined
              ? DEFAULT_HEXAGON_INSET
              : expectNumber(record.inset, `${path}.inset`),
          sides:
            record.sides === undefined
              ? DEFAULT_POLYGON_SIDES
              : expectInteger(record.sides, `${path}.sides`),
          cornerRadius:
            record.cornerRadius === undefined
              ? DEFAULT_POLYGON_CORNER_RADIUS
              : expectNumber(record.cornerRadius, `${path}.cornerRadius`)
        };
      case "parallelogram":
        return {
          ...base,
          skew:
            record.skew === undefined
              ? DEFAULT_PARALLELOGRAM_SKEW
              : expectNumber(record.skew, `${path}.skew`),
          verticalSkew:
            record.verticalSkew === undefined
              ? DEFAULT_PARALLELOGRAM_VERTICAL_SKEW
              : expectNumber(record.verticalSkew, `${path}.verticalSkew`),
          cornerRadius:
            record.cornerRadius === undefined
              ? DEFAULT_POLYGON_CORNER_RADIUS
              : expectNumber(record.cornerRadius, `${path}.cornerRadius`)
        };
      case "cylinder":
        return {
          ...base,
          capRatio:
            record.capRatio === undefined
              ? defaultCylinderCapRatio(base.bounds)
              : expectNumber(record.capRatio, `${path}.capRatio`),
          levels:
            record.levels === undefined
              ? DEFAULT_CYLINDER_LEVELS
              : expectInteger(record.levels, `${path}.levels`)
        };
      case "cycle":
        return {
          ...base,
          gapAngle:
            record.gapAngle === undefined
              ? DEFAULT_CYCLE_GAP_ANGLE
              : expectNumber(record.gapAngle, `${path}.gapAngle`),
          direction:
            record.direction === undefined
              ? DEFAULT_CYCLE_DIRECTION
              : expectEnum(
                  record.direction,
                  ["clockwise", "counterclockwise"],
                  `${path}.direction`
                )
        };
      case "axis":
        return {
          ...base,
          tickStep:
            record.tickStep === undefined
              ? DEFAULT_AXIS_TICK_STEP
              : expectNumber(record.tickStep, `${path}.tickStep`)
        };
      case "wave":
        return {
          ...base,
          cycles: expectInteger(record.cycles, `${path}.cycles`),
          phase: expectNumber(record.phase, `${path}.phase`),
          details:
            record.details === undefined
              ? migrateLegacyWaveDetails(record, path)
              : parseWaveDetails(record.details, `${path}.details`)
        };
      case "arc":
        return {
          ...base,
          startAngle: expectNumber(
            record.startAngle,
            `${path}.startAngle`
          ),
          sweepAngle: expectNumber(
            record.sweepAngle,
            `${path}.sweepAngle`
          ),
          innerRadius:
            record.innerRadius === undefined
              ? DEFAULT_CONCENTRIC_INNER_RADIUS
              : expectNumber(record.innerRadius, `${path}.innerRadius`),
          rings:
            record.rings === undefined
              ? DEFAULT_CONCENTRIC_RINGS
              : expectInteger(record.rings, `${path}.rings`)
        };
      case "brace":
        return {
          ...base,
          variant: expectEnum(
            record.variant,
            ["curly", "square"],
            `${path}.variant`
          ),
          orientation:
            record.orientation === undefined
              ? "horizontal"
              : expectEnum(
                  record.orientation,
                  ["vertical", "horizontal"],
                  `${path}.orientation`
                ),
          depth:
            record.depth === undefined
              ? record.variant === "square"
                ? 1
                : DEFAULT_BRACE_DEPTH
              : expectNumber(record.depth, `${path}.depth`),
          center:
            record.center === undefined
              ? DEFAULT_BRACE_CENTER
              : expectNumber(record.center, `${path}.center`)
        };
    }
  })();
  return normalizeBoundsShapeGeometry(
    shape,
    geometry,
    path
  );
}

const LEGACY_WAVE_DETAIL_AMPLITUDE = 0.35;

/**
 * Waves saved before per-level control used one count and one recursive ratio.
 * Convert that representation once at the codec boundary, then keep only the
 * independent canonical components in memory and on the next save.
 */
function migrateLegacyWaveDetails(
  record: UnknownRecord,
  path: string
): readonly WaveDetail[] {
  const count =
    record.detailLevels === undefined
      ? 0
      : expectInteger(record.detailLevels, `${path}.detailLevels`);
  const ratio =
    record.detailAmplitude === undefined
      ? LEGACY_WAVE_DETAIL_AMPLITUDE
      : expectNumber(record.detailAmplitude, `${path}.detailAmplitude`);
  if (count < 0 || count > MAX_WAVE_DETAIL_LEVELS) {
    throw new DrawingValidationError(
      `detailLevels must be between 0 and ${String(MAX_WAVE_DETAIL_LEVELS)}`,
      `${path}.detailLevels`
    );
  }
  if (ratio < 0 || ratio > 1) {
    throw new DrawingValidationError(
      "detailAmplitude must be between 0 and 1",
      `${path}.detailAmplitude`
    );
  }
  return DEFAULT_WAVE_DETAILS.map((detail, index) => ({
    ...detail,
    amplitude: index < count ? ratio ** (index + 1) : 0
  }));
}

function parseWaveDetails(
  value: unknown,
  path: string
): readonly WaveDetail[] {
  return expectArray(value, path).map((entry, index) => {
    const detailPath = `${path}[${String(index)}]`;
    const record = expectRecord(entry, detailPath);
    return {
      amplitude: expectNumber(record.amplitude, `${detailPath}.amplitude`),
      shift: expectNumber(record.shift, `${detailPath}.shift`)
    };
  });
}

function normalizeWaveDetails(
  value: readonly WaveDetail[],
  path: string
): readonly WaveDetail[] {
  const details = expectArray(value, path);
  if (details.length !== MAX_WAVE_DETAIL_LEVELS) {
    throw new DrawingValidationError(
      `expected exactly ${String(MAX_WAVE_DETAIL_LEVELS)} detail waves`,
      path
    );
  }
  return details.map((entry, index) => {
    const detailPath = `${path}[${String(index)}]`;
    const detail = expectRecord(entry, detailPath);
    const amplitude = expectNumber(
      detail.amplitude,
      `${detailPath}.amplitude`
    );
    if (amplitude < 0 || amplitude > 1) {
      throw new DrawingValidationError(
        "amplitude must be between 0 and 1",
        `${detailPath}.amplitude`
      );
    }
    const shift = expectNumber(detail.shift, `${detailPath}.shift`);
    const normalizedShift =
      normalizeRotation(shift + 180, `${detailPath}.shift`) - 180;
    return {
      amplitude,
      shift: Object.is(normalizedShift, -0) ? 0 : normalizedShift
    };
  });
}

const legacyTriangleVertices = (
  apexValue: unknown,
  path: string
): readonly [Point, Point, Point] => {
  if (apexValue === undefined) {
    return DEFAULT_TRIANGLE_VERTICES;
  }
  const apex = expectNumber(apexValue, `${path}.apex`);
  return [
    { x: apex, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 }
  ];
};

const parseTriangleVertices = (
  value: unknown,
  path: string
): readonly [Point, Point, Point] => {
  const vertices = expectArray(value, path);
  if (vertices.length !== 3) {
    throw new DrawingValidationError("expected exactly three points", path);
  }
  return vertices.map((vertex, index) =>
    parsePoint(vertex, `${path}[${String(index)}]`)
  ) as unknown as readonly [Point, Point, Point];
};

const normalizeTriangleVertices = (
  value: unknown,
  path: string
): readonly [Point, Point, Point] => {
  const vertices = expectArray(value, path);
  if (vertices.length !== 3) {
    throw new DrawingValidationError("expected exactly three points", path);
  }
  return vertices.map((vertex, index) => {
    const pointPath = `${path}[${String(index)}]`;
    const record = expectRecord(vertex, pointPath);
    const point = normalizePoint(
      {
        x: expectNumber(record.x, `${pointPath}.x`),
        y: expectNumber(record.y, `${pointPath}.y`)
      },
      pointPath
    );
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
      throw new DrawingValidationError(
        "triangle point must stay inside normalized bounds",
        pointPath
      );
    }
    return point;
  }) as unknown as readonly [Point, Point, Point];
};

function normalizeBoundsShapeGeometry(
  shape: BoundsShapeKind,
  geometry: BoundsShapeElement["geometry"],
  path: string
): BoundsShapeElement["geometry"] {
  const base: BoundsShapeGeometry = {
    kind: "shape",
    bounds: normalizeRect(geometry.bounds, `${path}.bounds`),
    rotation: normalizeRotation(geometry.rotation, `${path}.rotation`)
  };
  switch (shape) {
    case "rectangle":
    case "rounded-rectangle": {
      if (!("cornerRadius" in geometry)) {
        throw new DrawingValidationError(
          `${shape} geometry requires cornerRadius`,
          `${path}.cornerRadius`
        );
      }
      return {
        ...base,
        cornerRadius: boundedShapeParameter(
          geometry.cornerRadius,
          0,
          0.5,
          `${path}.cornerRadius`
        )
      };
    }
    case "ellipse": {
      if (!("innerRadius" in geometry) || !("rings" in geometry)) {
        throw new DrawingValidationError(
          "ellipse geometry requires innerRadius and rings",
          path
        );
      }
      return {
        ...base,
        innerRadius: boundedShapeParameter(
          geometry.innerRadius,
          0.05,
          0.95,
          `${path}.innerRadius`
        ),
        rings: boundedShapeInteger(
          geometry.rings,
          0,
          MAX_CONCENTRIC_RINGS,
          `${path}.rings`
        )
      };
    }
    case "diamond": {
      if (!("waist" in geometry) || !("cornerRadius" in geometry)) {
        throw new DrawingValidationError(
          "diamond geometry requires waist and cornerRadius",
          path
        );
      }
      return {
        ...base,
        waist: boundedShapeParameter(
          geometry.waist,
          0,
          1,
          `${path}.waist`
        ),
        cornerRadius: boundedShapeParameter(
          geometry.cornerRadius,
          0,
          0.5,
          `${path}.cornerRadius`
        )
      };
    }
    case "triangle": {
      if (!("vertices" in geometry) || !("cornerRadius" in geometry)) {
        throw new DrawingValidationError(
          "triangle geometry requires vertices and cornerRadius",
          path
        );
      }
      return {
        ...base,
        vertices: normalizeTriangleVertices(
          geometry.vertices,
          `${path}.vertices`
        ),
        cornerRadius: boundedShapeParameter(
          geometry.cornerRadius,
          0,
          0.5,
          `${path}.cornerRadius`
        )
      };
    }
    case "hexagon": {
      if (
        !("inset" in geometry) ||
        !("sides" in geometry) ||
        !("cornerRadius" in geometry)
      ) {
        throw new DrawingValidationError(
          "polygon geometry requires inset, sides and cornerRadius",
          path
        );
      }
      return {
        ...base,
        inset: boundedShapeParameter(
          geometry.inset,
          0,
          0.5,
          `${path}.inset`
        ),
        sides: boundedShapeInteger(
          geometry.sides,
          3,
          MAX_POLYGON_SIDES,
          `${path}.sides`
        ),
        cornerRadius: boundedShapeParameter(
          geometry.cornerRadius,
          0,
          0.5,
          `${path}.cornerRadius`
        )
      };
    }
    case "parallelogram": {
      if (
        !("skew" in geometry) ||
        !("verticalSkew" in geometry) ||
        !("cornerRadius" in geometry)
      ) {
        throw new DrawingValidationError(
          "parallelogram geometry requires both slants and cornerRadius",
          path
        );
      }
      return {
        ...base,
        skew: boundedShapeParameter(
          geometry.skew,
          -0.45,
          0.45,
          `${path}.skew`
        ),
        verticalSkew: boundedShapeParameter(
          geometry.verticalSkew,
          -0.45,
          0.45,
          `${path}.verticalSkew`
        ),
        cornerRadius: boundedShapeParameter(
          geometry.cornerRadius,
          0,
          0.5,
          `${path}.cornerRadius`
        )
      };
    }
    case "cylinder": {
      if (!("capRatio" in geometry) || !("levels" in geometry)) {
        throw new DrawingValidationError(
          "cylinder geometry requires capRatio and levels",
          path
        );
      }
      return {
        ...base,
        capRatio: boundedShapeParameter(
          geometry.capRatio,
          0,
          0.5,
          `${path}.capRatio`
        ),
        levels: boundedShapeInteger(
          geometry.levels,
          0,
          MAX_CYLINDER_LEVELS,
          `${path}.levels`
        )
      };
    }
    case "cycle": {
      if (!("gapAngle" in geometry) || !("direction" in geometry)) {
        throw new DrawingValidationError(
          "cycle geometry requires gapAngle and direction",
          path
        );
      }
      return {
        ...base,
        gapAngle: boundedShapeParameter(
          geometry.gapAngle,
          1,
          90,
          `${path}.gapAngle`
        ),
        direction: expectEnum(
          geometry.direction,
          ["clockwise", "counterclockwise"],
          `${path}.direction`
        )
      };
    }
    case "axis": {
      if (!("tickStep" in geometry)) {
        throw new DrawingValidationError(
          "axis geometry requires tickStep",
          `${path}.tickStep`
        );
      }
      const tickStep = expectNumber(geometry.tickStep, `${path}.tickStep`);
      if (tickStep < 1) {
        throw new DrawingValidationError(
          "tickStep must be at least one world unit",
          `${path}.tickStep`
        );
      }
      return { ...base, tickStep };
    }
    case "wave": {
      if (
        !("cycles" in geometry) ||
        !("phase" in geometry) ||
        !("details" in geometry)
      ) {
        throw new DrawingValidationError(
          "wave geometry requires cycles, phase and detail waves",
          path
        );
      }
      const cycles = expectInteger(geometry.cycles, `${path}.cycles`);
      if (cycles < 1 || cycles > 64) {
        throw new DrawingValidationError(
          "cycles must be between 1 and 64",
          `${path}.cycles`
        );
      }
      return {
        ...base,
        cycles,
        phase: normalizeRotation(geometry.phase, `${path}.phase`),
        details: normalizeWaveDetails(geometry.details, `${path}.details`)
      };
    }
    case "arc": {
      if (
        !("startAngle" in geometry) ||
        !("sweepAngle" in geometry) ||
        !("innerRadius" in geometry) ||
        !("rings" in geometry)
      ) {
        throw new DrawingValidationError(
          "arc geometry requires angles, innerRadius and rings",
          path
        );
      }
      const sweepAngle = expectNumber(
        geometry.sweepAngle,
        `${path}.sweepAngle`
      );
      if (sweepAngle <= 0 || sweepAngle >= 360) {
        throw new DrawingValidationError(
          "sweepAngle must be greater than zero and less than 360",
          `${path}.sweepAngle`
        );
      }
      return {
        ...base,
        startAngle: normalizeRotation(
          geometry.startAngle,
          `${path}.startAngle`
        ),
        sweepAngle,
        innerRadius: boundedShapeParameter(
          geometry.innerRadius,
          0.05,
          0.95,
          `${path}.innerRadius`
        ),
        rings: boundedShapeInteger(
          geometry.rings,
          0,
          MAX_CONCENTRIC_RINGS,
          `${path}.rings`
        )
      };
    }
    case "brace": {
      if (
        !("variant" in geometry) ||
        !("orientation" in geometry) ||
        !("depth" in geometry) ||
        !("center" in geometry)
      ) {
        throw new DrawingValidationError(
          "brace geometry requires variant, orientation, depth and center",
          path
        );
      }
      return {
        ...base,
        variant: expectEnum(
          geometry.variant,
          ["curly", "square"],
          `${path}.variant`
        ),
        orientation: expectEnum(
          geometry.orientation,
          ["vertical", "horizontal"],
          `${path}.orientation`
        ),
        depth: boundedShapeParameter(
          geometry.depth,
          0.05,
          1,
          `${path}.depth`
        ),
        center: boundedShapeParameter(
          geometry.center,
          0.1,
          0.9,
          `${path}.center`
        )
      } satisfies BraceShapeGeometry;
    }
  }
}

function boundedShapeParameter(
  value: unknown,
  minimum: number,
  maximum: number,
  path: string
): number {
  const parameter = expectNumber(value, path);
  if (parameter < minimum || parameter > maximum) {
    throw new DrawingValidationError(
      `must be between ${String(minimum)} and ${String(maximum)}`,
      path
    );
  }
  return parameter;
}

function boundedShapeInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  path: string
): number {
  const parameter = expectInteger(value, path);
  if (parameter < minimum || parameter > maximum) {
    throw new DrawingValidationError(
      `must be between ${String(minimum)} and ${String(maximum)}`,
      path
    );
  }
  return parameter;
}

function parsePolylineGeometry(
  value: unknown,
  path: string
): PolylineGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "polyline") {
    throw new DrawingValidationError(
      'expected kind "polyline"',
      `${path}.kind`
    );
  }
  return normalizePolylineGeometry(
    {
      kind: "polyline",
      points: expectArray(record.points, `${path}.points`).map((entry, index) =>
        parsePoint(entry, `${path}.points[${String(index)}]`)
      ),
      closed: expectBoolean(record.closed, `${path}.closed`)
    },
    path
  );
}

function normalizePolylineGeometry(
  geometry: PolylineGeometry,
  path: string
): PolylineGeometry {
  if (geometry.points.length < 2) {
    throw new DrawingValidationError(
      "a polyline requires at least two points",
      `${path}.points`
    );
  }
  return {
    kind: "polyline",
    points: geometry.points.map((point, index) =>
      normalizePoint(point, `${path}.points[${String(index)}]`)
    ),
    closed: geometry.closed
  };
}

function parseConnectorGeometry(
  value: unknown,
  path: string
): ConnectorGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "connector") {
    throw new DrawingValidationError(
      'expected kind "connector"',
      `${path}.kind`
    );
  }
  if (record.curve !== undefined && record.bend !== undefined) {
    throw new DrawingValidationError(
      "curve and legacy bend cannot coexist",
      `${path}.curve`
    );
  }
  const legacyBend =
    record.bend === undefined
      ? undefined
      : expectNumber(record.bend, `${path}.bend`);
  const curve =
    record.curve === undefined
      ? legacyBend === undefined || legacyBend === 0
        ? undefined
        : {
            kind: "multiscale" as const,
            controls: [{ level: 1, index: 1, amplitude: legacyBend }]
          }
      : parseConnectorCurve(record.curve, `${path}.curve`);
  return normalizeConnectorGeometry(
    {
      kind: "connector",
      start: parseEndpoint(record.start, `${path}.start`),
      end: parseEndpoint(record.end, `${path}.end`),
      waypoints: expectArray(record.waypoints, `${path}.waypoints`).map(
        (entry, index) =>
          parsePoint(entry, `${path}.waypoints[${String(index)}]`)
      ),
      ...(curve === undefined ? {} : { curve })
    },
    path
  );
}

function normalizeConnectorGeometry(
  geometry: ConnectorGeometry,
  path: string
): ConnectorGeometry {
  const curve =
    geometry.curve === undefined
      ? undefined
      : normalizeConnectorCurve(geometry.curve, `${path}.curve`);
  return {
    kind: "connector",
    start: normalizeEndpoint(geometry.start, `${path}.start`),
    end: normalizeEndpoint(geometry.end, `${path}.end`),
    waypoints: geometry.waypoints.map((point, index) =>
      normalizePoint(point, `${path}.waypoints[${String(index)}]`)
    ),
    ...(curve === undefined ? {} : { curve })
  };
}

function parseConnectorCurve(value: unknown, path: string): ConnectorCurve {
  const record = expectRecord(value, path);
  if (record.kind !== "multiscale") {
    throw new DrawingValidationError(
      'expected kind "multiscale"',
      `${path}.kind`
    );
  }
  return {
    kind: "multiscale",
    controls: expectArray(record.controls, `${path}.controls`).map(
      (entry, index) => {
        const control = expectRecord(
          entry,
          `${path}.controls[${String(index)}]`
        );
        return {
          level: expectInteger(
            control.level,
            `${path}.controls[${String(index)}].level`
          ),
          index: expectInteger(
            control.index,
            `${path}.controls[${String(index)}].index`
          ),
          amplitude: expectNumber(
            control.amplitude,
            `${path}.controls[${String(index)}].amplitude`
          )
        };
      }
    )
  };
}

function normalizeConnectorCurve(
  curve: ConnectorCurve,
  path: string
): ConnectorCurve | undefined {
  const controls: ConnectorCurveControl[] = curve.controls.map(
    (control, position) => {
      const controlPath = `${path}.controls[${String(position)}]`;
      const level = expectInteger(control.level, `${controlPath}.level`);
      const index = expectInteger(control.index, `${controlPath}.index`);
      const amplitude = expectNumber(
        control.amplitude,
        `${controlPath}.amplitude`
      );
      if (level < 1 || level > MAX_CONNECTOR_CURVE_LEVEL) {
        throw new DrawingValidationError(
          `level must be between 1 and ${String(MAX_CONNECTOR_CURVE_LEVEL)}`,
          `${controlPath}.level`
        );
      }
      if (index < 1 || index >= 2 ** level || index % 2 === 0) {
        throw new DrawingValidationError(
          "index must be an odd midpoint inside its level",
          `${controlPath}.index`
        );
      }
      return {
        level,
        index,
        amplitude: Object.is(amplitude, -0) ? 0 : amplitude
      };
    }
  );
  controls.sort(compareConnectorCurveControls);
  const present = new Set<string>();
  for (const control of controls) {
    const key = connectorCurveControlKey(control);
    if (present.has(key)) {
      throw new DrawingValidationError(
        `duplicate curve control ${key}`,
        `${path}.controls`
      );
    }
    const parent = connectorCurveParent(control);
    if (
      parent !== null &&
      !present.has(connectorCurveControlKey(parent))
    ) {
      throw new DrawingValidationError(
        `curve control ${key} requires its parent`,
        `${path}.controls`
      );
    }
    present.add(key);
  }
  const retained: ConnectorCurveControl[] = [];
  for (const control of [...controls].reverse()) {
    if (
      control.amplitude !== 0 ||
      retained.some((candidate) =>
        isConnectorCurveDescendant(candidate, control)
      )
    ) {
      retained.push(control);
    }
  }
  retained.sort(compareConnectorCurveControls);
  return retained.length === 0
    ? undefined
    : { kind: "multiscale", controls: retained };
}

function parseDimensionGeometry(
  value: unknown,
  path: string
): DimensionGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "dimension") {
    throw new DrawingValidationError(
      'expected kind "dimension"',
      `${path}.kind`
    );
  }
  return normalizeDimensionGeometry(
    {
      kind: "dimension",
      start: parseEndpoint(record.start, `${path}.start`),
      end: parseEndpoint(record.end, `${path}.end`),
      offset: expectNumber(record.offset, `${path}.offset`)
    },
    path
  );
}

function normalizeDimensionGeometry(
  geometry: DimensionGeometry,
  path: string
): DimensionGeometry {
  assertFiniteNumber(geometry.offset, `${path}.offset`);
  return {
    kind: "dimension",
    start: normalizeEndpoint(geometry.start, `${path}.start`),
    end: normalizeEndpoint(geometry.end, `${path}.end`),
    offset: Object.is(geometry.offset, -0) ? 0 : geometry.offset
  };
}

function parseAngleGeometry(value: unknown, path: string): AngleGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "angle") {
    throw new DrawingValidationError('expected kind "angle"', `${path}.kind`);
  }
  return normalizeAngleGeometry(
    {
      kind: "angle",
      vertex: parseEndpoint(record.vertex, `${path}.vertex`),
      start: parseEndpoint(record.start, `${path}.start`),
      end: parseEndpoint(record.end, `${path}.end`),
      radius: expectNumber(record.radius, `${path}.radius`)
    },
    path
  );
}

function normalizeAngleGeometry(
  geometry: AngleGeometry,
  path: string
): AngleGeometry {
  assertFiniteNumber(geometry.radius, `${path}.radius`);
  if (geometry.radius <= 0) {
    throw new DrawingValidationError(
      "radius must be positive",
      `${path}.radius`
    );
  }
  const vertex = normalizeEndpoint(geometry.vertex, `${path}.vertex`);
  const start = normalizeEndpoint(geometry.start, `${path}.start`);
  const end = normalizeEndpoint(geometry.end, `${path}.end`);
  if (
    (start.point.x === vertex.point.x && start.point.y === vertex.point.y) ||
    (end.point.x === vertex.point.x && end.point.y === vertex.point.y)
  ) {
    throw new DrawingValidationError(
      "angle rays must extend away from the vertex",
      path
    );
  }
  return {
    kind: "angle",
    vertex,
    start,
    end,
    radius: geometry.radius
  };
}

function parseSvgGeometry(value: unknown, path: string): SvgGeometry {
  const record = expectRecord(value, path);
  if (record.kind !== "svg") {
    throw new DrawingValidationError('expected kind "svg"', `${path}.kind`);
  }
  return normalizeSvgGeometry(
    {
      kind: "svg",
      bounds: parseRect(record.bounds, `${path}.bounds`),
      rotation: expectNumber(record.rotation, `${path}.rotation`)
    },
    path
  );
}

function normalizeSvgGeometry(
  geometry: SvgGeometry,
  path: string
): SvgGeometry {
  return {
    kind: "svg",
    bounds: normalizeRect(geometry.bounds, `${path}.bounds`),
    rotation: normalizeRotation(geometry.rotation, `${path}.rotation`)
  };
}

function parseEndpoint(value: unknown, path: string): ConnectorEndpoint {
  const record = expectRecord(value, path);
  return normalizeEndpoint(
    {
      point: parsePoint(record.point, `${path}.point`),
      ...(record.binding === undefined
        ? {}
        : { binding: parseBinding(record.binding, `${path}.binding`) })
    },
    path
  );
}

function normalizeEndpoint(
  endpoint: ConnectorEndpoint,
  path: string
): ConnectorEndpoint {
  return {
    point: normalizePoint(endpoint.point, `${path}.point`),
    ...(endpoint.binding === undefined
      ? {}
      : { binding: normalizeBinding(endpoint.binding, `${path}.binding`) })
  };
}

function parseBinding(value: unknown, path: string): ElementBinding {
  const record = expectRecord(value, path);
  const target = expectRecord(record.target, `${path}.target`);
  return normalizeBinding(
    {
      target: {
        kind: expectEnum(
          target.kind,
          ["drawing", "native"],
          `${path}.target.kind`
        ),
        id: expectString(target.id, `${path}.target.id`)
      },
      anchor: expectEnum(
        record.anchor,
        ["center", "top", "right", "bottom", "left"],
        `${path}.anchor`
      )
    },
    path
  );
}

function normalizeBinding(
  binding: ElementBinding,
  path: string
): ElementBinding {
  assertStableId(binding.target.id, `${path}.target.id`);
  return {
    target: {
      kind: expectEnum(
        binding.target.kind,
        ["drawing", "native"],
        `${path}.target.kind`
      ),
      id: binding.target.id
    },
    anchor: expectEnum(
      binding.anchor,
      ["center", "top", "right", "bottom", "left"],
      `${path}.anchor`
    )
  };
}

function serializeElement(element: DrawingElement): JsonObject {
  if (element.type === "opaque") {
    return element.raw;
  }

  const canonical = serializeKnownElementCanonical(element);
  const source = element[DRAWING_ELEMENT_SOURCE];
  if (source === undefined) {
    return canonical;
  }
  const merged = mergeKnownJson(source.raw, source.canonical, canonical);
  if (!isJsonRecord(merged)) {
    throw new DrawingValidationError(
      "element serialization must produce an object",
      `document.elements.${element.id}`
    );
  }
  return merged;
}

function serializeKnownElementCanonical(
  element: KnownDrawingElement
): JsonObject {
  const base: JsonObject = {
    id: element.id,
    type: element.type,
    plane: element.plane,
    zIndex: element.zIndex,
    style: serializeStyle(element.style),
    ...(element.label === undefined ? {} : { label: element.label }),
    ...(element.groupId === undefined ? {} : { groupId: element.groupId }),
    ...(element.container === undefined
      ? {}
      : {
          container: {
            kind: element.container.kind,
            id: element.container.id
          }
        })
  };

  switch (element.type) {
    case "stroke":
      return {
        ...base,
        brush: element.brush,
        geometry: serializeStrokeGeometry(element.geometry)
      };
    case "shape":
      return {
        ...base,
        ...(element.shape !== "polyline" &&
        element.labelPosition !== undefined
          ? {
              labelPosition: serializePoint(element.labelPosition)
            }
          : {}),
        shape: element.shape,
        geometry:
          element.geometry.kind === "polyline"
            ? serializePolylineGeometry(element.geometry)
            : serializeBoundsShapeGeometry(element as BoundsShapeElement)
      };
    case "connector":
      return {
        ...base,
        routing: element.routing,
        geometry: serializeConnectorGeometry(element.geometry)
      };
    case "dimension":
      return {
        ...base,
        geometry: serializeDimensionGeometry(element.geometry),
        unit: element.unit,
        scale: element.scale,
        precision: element.precision
      };
    case "angle":
      return {
        ...base,
        geometry: serializeAngleGeometry(element.geometry),
        unit: element.unit,
        precision: element.precision
      };
    case "svg":
      return {
        ...base,
        content: element.content,
        geometry: serializeSvgGeometry(element.geometry)
      };
  }
}

/**
 * Overlays current known schema fields on the source object. Keys recognized
 * by the original canonical projection may be changed or removed; every other
 * key survives. Arrays are reconciled positionally while their shape remains
 * stable, which preserves future fields on points, controls and detail levels
 * during focused edits.
 */
function mergeKnownJson(
  raw: JsonValue | undefined,
  original: JsonValue | undefined,
  current: JsonValue
): JsonValue {
  if (Array.isArray(current)) {
    const currentArray = current as readonly JsonValue[];
    if (
      !Array.isArray(raw) ||
      !Array.isArray(original) ||
      raw.length !== original.length ||
      currentArray.length !== original.length
    ) {
      return currentArray;
    }
    const rawArray = raw as readonly JsonValue[];
    const originalArray = original as readonly JsonValue[];
    return currentArray.map((entry, index) =>
      mergeKnownJson(rawArray[index], originalArray[index], entry)
    );
  }
  if (!isJsonRecord(current)) {
    return current;
  }

  const rawRecord = isJsonRecord(raw) ? raw : {};
  const originalRecord = isJsonRecord(original) ? original : {};
  const result: Record<string, JsonValue> = {};
  const keys = new Set([
    ...Object.keys(rawRecord),
    ...Object.keys(current)
  ]);
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      const currentValue = current[key];
      if (currentValue === undefined) {
        continue;
      }
      result[key] = mergeKnownJson(
        rawRecord[key],
        originalRecord[key],
        currentValue
      );
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(originalRecord, key)) {
      continue;
    }
    const rawValue = rawRecord[key];
    if (rawValue !== undefined) {
      result[key] = rawValue;
    }
  }
  return result;
}

function isJsonRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripRecognizedLegacyFields(
  raw: JsonObject,
  element: KnownDrawingElement
): JsonObject {
  const geometry = raw.geometry;
  if (!isJsonRecord(geometry)) {
    return raw;
  }
  const nextGeometry = { ...geometry } as Record<string, JsonValue>;
  if (element.type === "connector") {
    Reflect.deleteProperty(nextGeometry, "bend");
  }
  if (element.type === "shape" && element.shape === "triangle") {
    Reflect.deleteProperty(nextGeometry, "apex");
  }
  if (element.type === "shape" && element.shape === "wave") {
    Reflect.deleteProperty(nextGeometry, "detailLevels");
    Reflect.deleteProperty(nextGeometry, "detailAmplitude");
  }
  return { ...raw, geometry: nextGeometry };
}

function serializeStyle(style: ElementStyle): JsonObject {
  return {
    stroke: style.stroke,
    strokeWidth: style.strokeWidth,
    fill: style.fill,
    opacity: style.opacity,
    dash: style.dash,
    lineCap: style.lineCap,
    lineJoin: style.lineJoin,
    markerStart: style.markerStart,
    markerEnd: style.markerEnd,
    fontSize: style.fontSize,
    ...(style.fontFamily === undefined
      ? {}
      : { fontFamily: style.fontFamily })
  };
}

function serializeStrokeGeometry(geometry: StrokeGeometry): JsonObject {
  return {
    kind: "stroke",
    points: geometry.points.map((point) => ({
      x: point.x,
      y: point.y,
      ...(point.pressure === undefined ? {} : { pressure: point.pressure })
    }))
  };
}

function serializeBoundsShapeGeometry(
  element: BoundsShapeElement
): JsonObject {
  const geometry = element.geometry;
  const parameters: JsonObject = (() => {
    switch (element.shape) {
      case "rectangle":
      case "rounded-rectangle":
        return { cornerRadius: element.geometry.cornerRadius };
      case "ellipse":
        return {
          innerRadius: element.geometry.innerRadius,
          rings: element.geometry.rings
        };
      case "diamond":
        return {
          waist: element.geometry.waist,
          cornerRadius: element.geometry.cornerRadius
        };
      case "triangle":
        return {
          vertices: element.geometry.vertices.map(serializePoint),
          cornerRadius: element.geometry.cornerRadius
        };
      case "hexagon":
        return {
          inset: element.geometry.inset,
          sides: element.geometry.sides,
          cornerRadius: element.geometry.cornerRadius
        };
      case "parallelogram":
        return {
          skew: element.geometry.skew,
          verticalSkew: element.geometry.verticalSkew,
          cornerRadius: element.geometry.cornerRadius
        };
      case "cylinder":
        return {
          capRatio: element.geometry.capRatio,
          levels: element.geometry.levels
        };
      case "cycle":
        return {
          gapAngle: element.geometry.gapAngle,
          direction: element.geometry.direction
        };
      case "axis":
        return { tickStep: element.geometry.tickStep };
      case "wave":
        return {
          cycles: element.geometry.cycles,
          phase: element.geometry.phase,
          details: element.geometry.details.map((detail) => ({
            amplitude: detail.amplitude,
            shift: detail.shift
          }))
        };
      case "arc":
        return {
          startAngle: element.geometry.startAngle,
          sweepAngle: element.geometry.sweepAngle,
          innerRadius: element.geometry.innerRadius,
          rings: element.geometry.rings
        };
      case "brace":
        return {
          variant: element.geometry.variant,
          orientation: element.geometry.orientation,
          depth: element.geometry.depth,
          center: element.geometry.center
        };
    }
  })();
  return {
    kind: "shape",
    bounds: serializeRect(geometry.bounds),
    rotation: geometry.rotation,
    ...parameters
  };
}

function serializePolylineGeometry(geometry: PolylineGeometry): JsonObject {
  return {
    kind: "polyline",
    points: geometry.points.map(serializePoint),
    closed: geometry.closed
  };
}

function serializeConnectorGeometry(
  geometry: ConnectorGeometry
): JsonObject {
  return {
    kind: "connector",
    start: serializeEndpoint(geometry.start),
    end: serializeEndpoint(geometry.end),
    waypoints: geometry.waypoints.map(serializePoint),
    ...(geometry.curve === undefined
      ? {}
      : {
          curve: {
            kind: "multiscale",
            controls: geometry.curve.controls.map((control) => ({
              level: control.level,
              index: control.index,
              amplitude: control.amplitude
            }))
          }
        })
  };
}

function serializeDimensionGeometry(
  geometry: DimensionGeometry
): JsonObject {
  return {
    kind: "dimension",
    start: serializeEndpoint(geometry.start),
    end: serializeEndpoint(geometry.end),
    offset: geometry.offset
  };
}

function serializeAngleGeometry(geometry: AngleGeometry): JsonObject {
  return {
    kind: "angle",
    vertex: serializeEndpoint(geometry.vertex),
    start: serializeEndpoint(geometry.start),
    end: serializeEndpoint(geometry.end),
    radius: geometry.radius
  };
}

function serializeSvgGeometry(geometry: SvgGeometry): JsonObject {
  return {
    kind: "svg",
    bounds: serializeRect(geometry.bounds),
    rotation: geometry.rotation
  };
}

function serializeEndpoint(endpoint: ConnectorEndpoint): JsonObject {
  return {
    point: serializePoint(endpoint.point),
    ...(endpoint.binding === undefined
      ? {}
      : {
          binding: {
            target: {
              kind: endpoint.binding.target.kind,
              id: endpoint.binding.target.id
            },
            anchor: endpoint.binding.anchor
          }
        })
  };
}

function normalizeNativeNode(
  node: NativeCanvasNode,
  path: string
): NativeCanvasNode {
  assertStableId(node.id, `${path}.id`);
  return {
    id: node.id,
    bounds: normalizeRect(node.bounds, `${path}.bounds`),
    ...normalizeOptionalNativeNodeField(node, "type", path),
    ...normalizeOptionalNativeNodeField(node, "text", path),
    ...normalizeOptionalNativeNodeField(node, "file", path),
    ...normalizeOptionalNativeNodeField(node, "url", path),
    ...normalizeOptionalNativeNodeField(node, "label", path),
    ...normalizeOptionalNativeNodeField(node, "color", path)
  };
}

function normalizeOptionalNativeNodeField(
  node: NativeCanvasNode,
  key: "type" | "text" | "file" | "url" | "label" | "color",
  path: string
): Partial<NativeCanvasNode> {
  const value = node[key];
  return value === undefined
    ? {}
    : { [key]: expectString(value, `${path}.${key}`) };
}

function normalizeNativeEdge(
  edge: NativeCanvasEdge,
  path: string
): NativeCanvasEdge {
  assertStableId(edge.id, `${path}.id`);
  assertStableId(edge.fromNode, `${path}.fromNode`);
  assertStableId(edge.toNode, `${path}.toNode`);
  return {
    id: edge.id,
    fromNode: edge.fromNode,
    toNode: edge.toNode,
    ...(edge.fromSide === undefined
      ? {}
      : {
          fromSide: expectEnum(
            edge.fromSide,
            ["top", "right", "bottom", "left"],
            `${path}.fromSide`
          )
        }),
    ...(edge.toSide === undefined
      ? {}
      : {
          toSide: expectEnum(
            edge.toSide,
            ["top", "right", "bottom", "left"],
            `${path}.toSide`
          )
        }),
    ...(edge.label === undefined
      ? {}
      : { label: normalizeLabel(edge.label, `${path}.label`) })
  };
}

export function inferNativeEdgeSides(
  fromBounds: Rect,
  toBounds: Rect
): {
  readonly fromSide: CardinalSide;
  readonly toSide: CardinalSide;
} {
  const from = rectCenter(normalizeRect(fromBounds, "fromBounds"));
  const to = rectCenter(normalizeRect(toBounds, "toBounds"));
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;

  if (Math.abs(deltaX) >= Math.abs(deltaY)) {
    return deltaX >= 0
      ? { fromSide: "right", toSide: "left" }
      : { fromSide: "left", toSide: "right" };
  }
  return deltaY >= 0
    ? { fromSide: "bottom", toSide: "top" }
    : { fromSide: "top", toSide: "bottom" };
}

function serializeNativeNode(node: NativeCanvasNode): JsonObject {
  return {
    id: node.id,
    bounds: serializeRect(node.bounds),
    ...(node.type === undefined ? {} : { type: node.type }),
    ...(node.text === undefined ? {} : { text: node.text }),
    ...(node.file === undefined ? {} : { file: node.file }),
    ...(node.url === undefined ? {} : { url: node.url }),
    ...(node.label === undefined ? {} : { label: node.label }),
    ...(node.color === undefined ? {} : { color: node.color })
  };
}

function serializeNativeEdge(edge: NativeCanvasEdge): JsonObject {
  return {
    id: edge.id,
    fromNode: edge.fromNode,
    toNode: edge.toNode,
    ...(edge.fromSide === undefined ? {} : { fromSide: edge.fromSide }),
    ...(edge.toSide === undefined ? {} : { toSide: edge.toSide }),
    ...(edge.label === undefined ? {} : { label: edge.label })
  };
}

function validateDrawingBinding(
  endpoint: ConnectorEndpoint,
  drawingIds: ReadonlySet<string>,
  ownerId: string,
  endpointName: string
): void {
  if (
    endpoint.binding?.target.kind === "drawing" &&
    !drawingIds.has(endpoint.binding.target.id)
  ) {
    throw new DrawingValidationError(
      `element "${ownerId}" references missing drawing element "${endpoint.binding.target.id}"`,
      `document.elements.${ownerId}.${endpointName}.binding`
    );
  }
}

function compareElements(left: DrawingElement, right: DrawingElement): number {
  const planeOrder =
    (left.plane === "background" ? 0 : 1) -
    (right.plane === "background" ? 0 : 1);
  return (
    planeOrder ||
    left.zIndex - right.zIndex ||
    left.id.localeCompare(right.id) ||
    left.type.localeCompare(right.type)
  );
}

function assertUniqueIds(
  entries: readonly { readonly id: string }[],
  path: string
): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      throw new DrawingValidationError(
        `duplicate id "${entry.id}"`,
        path
      );
    }
    seen.add(entry.id);
  }
}

function parseRect(value: unknown, path: string) {
  const record = expectRecord(value, path);
  return normalizeRect(
    {
      x: expectNumber(record.x, `${path}.x`),
      y: expectNumber(record.y, `${path}.y`),
      width: expectNumber(record.width, `${path}.width`),
      height: expectNumber(record.height, `${path}.height`)
    },
    path
  );
}

function parsePoint(value: unknown, path: string): Point {
  const record = expectRecord(value, path);
  return normalizePoint(
    {
      x: expectNumber(record.x, `${path}.x`),
      y: expectNumber(record.y, `${path}.y`)
    },
    path
  );
}

function parseLabelPosition(
  value: unknown,
  path: string
): LabelPosition {
  return normalizeLabelPosition(parsePoint(value, path), path);
}

function normalizeLabelPosition(
  value: LabelPosition,
  path: string
): LabelPosition {
  const x = expectNumber(value.x, `${path}.x`);
  const y = expectNumber(value.y, `${path}.y`);
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    throw new DrawingValidationError(
      "expected normalized coordinates between 0 and 1",
      path
    );
  }
  return { x, y };
}

function serializePoint(point: Point): JsonObject {
  return { x: point.x, y: point.y };
}

function serializeRect(rect: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): JsonObject {
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  };
}

function normalizePaint(value: string, path: string): string {
  return normalizeLabel(value, path, 128, false);
}

function normalizeId(value: string, path: string): string {
  assertStableId(value, path);
  return value;
}

function normalizeLabel(
  value: string,
  path: string,
  maximumLength = 10_000,
  allowEmpty = true
): string {
  if ((!allowEmpty && value.length === 0) || value.length > maximumLength) {
    throw new DrawingValidationError(
      `expected ${allowEmpty ? "at most" : "1-"}${String(maximumLength)} characters`,
      path
    );
  }
  return value;
}

function expectRecord(value: unknown, path: string): UnknownRecord {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new DrawingValidationError("expected an object", path);
  }
  return value as UnknownRecord;
}

function expectArray(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new DrawingValidationError("expected an array", path);
  }
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new DrawingValidationError("expected a string", path);
  }
  return value;
}

function expectNumber(value: unknown, path: string): number {
  if (typeof value !== "number") {
    throw new DrawingValidationError("expected a number", path);
  }
  assertFiniteNumber(value, path);
  return Object.is(value, -0) ? 0 : value;
}

function expectInteger(value: unknown, path: string): number {
  const number = expectNumber(value, path);
  if (!Number.isSafeInteger(number)) {
    throw new DrawingValidationError("expected a safe integer", path);
  }
  return number;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new DrawingValidationError("expected a boolean", path);
  }
  return value;
}

function expectEnum<const T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new DrawingValidationError(
      `expected one of ${allowed.join(", ")}`,
      path
    );
  }
  return value as T;
}

function cloneJsonObject(value: unknown, path: string): JsonObject {
  const cloned = cloneJsonValue(value, path);
  if (Array.isArray(cloned) || cloned === null || typeof cloned !== "object") {
    throw new DrawingValidationError("expected a JSON object", path);
  }
  return cloned as JsonObject;
}

function cloneJsonValue(value: unknown, path: string): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    assertFiniteNumber(value, path);
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      cloneJsonValue(entry, `${path}[${String(index)}]`)
    );
  }
  if (typeof value === "object") {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw new DrawingValidationError(
          "undefined is not a JSON value",
          `${path}.${key}`
        );
      }
      result[key] = cloneJsonValue(entry, `${path}.${key}`);
    }
    return result;
  }
  throw new DrawingValidationError("expected a JSON value", path);
}

// Kept here for consumers constructing a style without sharing mutable arrays.
export function createDefaultElementStyle(
  overrides: Partial<ElementStyle> = {}
): ElementStyle {
  return normalizeStyle(
    {
      ...DEFAULT_ELEMENT_STYLE,
      ...overrides,
      dash: overrides.dash ?? DEFAULT_ELEMENT_STYLE.dash
    },
    "style"
  );
}
