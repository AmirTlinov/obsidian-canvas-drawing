import type {
  AngleElement,
  ConnectorElement,
  DimensionElement,
  DrawingPlane,
  ElementBinding,
  ElementGeometry,
  ElementStyle,
  LabelPosition,
  NativeElementContainer,
  ShapeElement,
  SvgElement,
  StrokeElement
} from "./drawing-element";
import type { Rect } from "./geometry";

export interface CreateShapeOperation {
  readonly type: "create_shape";
  readonly element: ShapeElement;
}

export interface CreateStrokeOperation {
  readonly type: "create_stroke";
  readonly element: StrokeElement;
}

export interface CreateConnectorOperation {
  readonly type: "create_connector";
  readonly element: ConnectorElement;
}

export interface CreateDimensionOperation {
  readonly type: "create_dimension";
  readonly element: DimensionElement;
}

export interface CreateAngleOperation {
  readonly type: "create_angle";
  readonly element: AngleElement;
}

export interface CreateSvgOperation {
  readonly type: "create_svg";
  readonly element: SvgElement;
}

export interface SetGeometryOperation {
  readonly type: "set_geometry";
  readonly id: string;
  readonly geometry: ElementGeometry;
}

export interface SetStyleOperation {
  readonly type: "set_style";
  readonly id: string;
  readonly style: ElementStyle;
}

export interface SetLabelOperation {
  readonly type: "set_label";
  readonly id: string;
  readonly label: string | null;
}

export interface SetLabelPositionOperation {
  readonly type: "set_label_position";
  readonly id: string;
  readonly position: LabelPosition | null;
}

export interface SetBindingOperation {
  readonly type: "set_binding";
  readonly id: string;
  readonly endpoint: "start" | "end" | "vertex";
  readonly binding: ElementBinding | null;
}

export interface DimensionMeasurement {
  readonly kind: "dimension";
  readonly unit: string;
  readonly scale: number;
  readonly precision: number;
}

export interface AngleMeasurement {
  readonly kind: "angle";
  readonly unit: "degrees" | "radians";
  readonly precision: number;
}

export type ElementMeasurement =
  | DimensionMeasurement
  | AngleMeasurement;

export interface SetMeasurementOperation {
  readonly type: "set_measurement";
  readonly id: string;
  readonly measurement: ElementMeasurement;
}

export interface SetPlaneOperation {
  readonly type: "set_plane";
  readonly ids: readonly string[];
  readonly plane: DrawingPlane;
}

/**
 * Attaches an element to, reparents it between, or removes it from a native
 * card while preserving its current world geometry.
 */
export interface SetContainerOperation {
  readonly type: "set_container";
  readonly id: string;
  readonly container: NativeElementContainer | null;
}

export interface SetZIndexOperation {
  readonly type: "set_z_index";
  readonly id: string;
  readonly zIndex: number;
}

export interface DeleteElementsOperation {
  readonly type: "delete_elements";
  readonly ids: readonly string[];
}

export interface AlignOperation {
  readonly type: "align";
  readonly targets: readonly AlignableTarget[];
  readonly alignment:
    | "left"
    | "center-x"
    | "right"
    | "top"
    | "center-y"
    | "bottom";
  /** Absolute world coordinate for the selected edge or center. */
  readonly coordinate: number;
}

export interface DistributeOperation {
  readonly type: "distribute";
  readonly targets: readonly AlignableTarget[];
  readonly axis: "horizontal" | "vertical";
  /** Absolute world coordinate of the first center. */
  readonly start: number;
  /** Absolute world coordinate of the last center. */
  readonly end: number;
}

export interface AlignableTarget {
  readonly kind: "drawing";
  readonly id: string;
}

export interface GroupOperation {
  readonly type: "group";
  readonly ids: readonly string[];
  readonly groupId: string;
}

export interface UngroupOperation {
  readonly type: "ungroup";
  readonly ids: readonly string[];
}

export type DrawingOperation =
  | CreateShapeOperation
  | CreateStrokeOperation
  | CreateConnectorOperation
  | CreateDimensionOperation
  | CreateAngleOperation
  | CreateSvgOperation
  | SetGeometryOperation
  | SetStyleOperation
  | SetLabelOperation
  | SetLabelPositionOperation
  | SetBindingOperation
  | SetMeasurementOperation
  | SetContainerOperation
  | SetPlaneOperation
  | SetZIndexOperation
  | DeleteElementsOperation
  | AlignOperation
  | DistributeOperation
  | GroupOperation
  | UngroupOperation;

export interface DrawingTransaction {
  readonly baseRevision: string;
  readonly transactionId: string;
  readonly operations: readonly DrawingOperation[];
}

export interface WorkspaceRef {
  readonly kind: "drawing" | "native-node" | "native-edge";
  readonly id: string;
}

export interface TransactionReceipt {
  readonly transactionId: string;
  readonly previousRevision: string;
  readonly revision: string;
  readonly created: readonly WorkspaceRef[];
  readonly updated: readonly WorkspaceRef[];
  readonly deleted: readonly WorkspaceRef[];
  readonly affectedBounds: Rect | null;
}
