import {
  connectorPathMidpoint,
  connectorPathBoundsPoints,
  decodeSvgDocument,
  getConnectorPath,
  getBoundsShapeSilhouette,
  isKnownDrawingElement,
  rectCenter,
  rectFromPoints,
  resolvePaint,
  resolveWorkspaceBindings,
  translateDrawingElement,
  namespaceSvgDocument,
  serializeSvgNode,
  unionRects
} from "../core/index";
import { strokeOutlineBounds, strokeToSvgPath } from "./freehand";
import { ADORNER_SCREEN_METRICS, adornerFor } from "../view/adorner";
import {
  angleDisplayLabel,
  angleDisplayGeometry,
  drawingResizeOutline,
  dimensionDisplayLabel,
  dimensionDisplayPoints,
  drawingLabelPlacement,
  labelHaloStrokeWidth,
  labelPaintBounds,
  rectResizeOutline,
  rectsIntersect,
  resizeOutlineSegments,
  selectionHandles,
  visualElementBounds,
  visualElementLabelBounds,
  visualElementGeometryBounds
} from "../view/selection";

import type { Adorner } from "../view/adorner";
import type { LabelPaintInsets, ResizeHandle } from "../view/selection";
import type {
  AngleElement,
  BoundsShapeArc,
  BoundsShapeSilhouette,
  BoundsShapeElement,
  ConnectorCurveSegment,
  ConnectorElement,
  DimensionElement,
  DrawingDocument,
  DrawingPlane,
  DrawingWorkspace,
  ElementStyle,
  KnownDrawingElement,
  Point,
  Rect,
  SvgElement,
  ParsedSvgNode
} from "../core/index";
import type { SnapGuide } from "../view/snap-engine";
import type { CanvasFileLink } from "../view/canvas-file-links";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/**
 * An open drafting chevron, not the solid triangle native Canvas edges use.
 * A drawn annotation and a semantic edge must stay distinguishable at a glance.
 */
const ARROW_HEAD_ATTRIBUTES: Readonly<Record<string, string | number>> = {
  d: "M 1.5 1 L 9 5 L 1.5 9",
  fill: "none",
  stroke: "context-stroke",
  "stroke-width": 1.6,
  "stroke-linecap": "round",
  "stroke-linejoin": "round"
};
const ARROW_HEAD_MARKUP =
  '<path d="M 1.5 1 L 9 5 L 1.5 9" fill="none" stroke="context-stroke" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
const DEFAULT_EXPORT_BOUNDS: Rect = { x: 0, y: 0, width: 1, height: 1 };
let nextSceneId = 1;

export interface SvgPlanes {
  readonly background: SVGSVGElement;
  readonly foreground: SVGSVGElement;
  readonly acquireNativeContainer?: (
    id: string
  ) => SvgNativeContainerMount | null;
}

export interface SvgNativeContainerMount {
  readonly parent: SVGSVGElement;
  release(): void;
}

export interface SvgExportOptions {
  /**
   * Restricts both output viewBox and included elements. Elements outside this
   * world-coordinate rectangle are not serialized.
   */
  readonly bounds?: Rect;
  readonly ids?: readonly string[];
  readonly padding?: number;
  readonly background?: string;
}

export interface DrawingPreview {
  readonly elements?: readonly KnownDrawingElement[];
  readonly marquee?: Rect | null;
  readonly guides?: readonly SnapGuide[];
  readonly containerHighlight?: Rect | null;
  readonly selectionIds?: readonly string[];
}

export interface LabelClientPlacement {
  readonly point: Point;
  readonly scale: number;
}

export interface SvgSelectionOptions {
  /** Multi-target and stroke selections expose one prepared outer scaler. */
  readonly resizeBounds?: Rect;
}

export type SvgResizeHover =
  | {
      readonly kind: "drawing";
      readonly id: string;
      readonly handle: ResizeHandle;
    }
  | {
      readonly kind: "selection";
      readonly bounds: Rect;
      readonly handle: ResizeHandle;
    };

type ResizeBoundaryTarget =
  | {
      readonly kind: "drawing";
      readonly id: string;
    }
  | {
      readonly kind: "selection";
      readonly bounds: Rect;
    };

interface NativeContainerLayer {
  readonly mount: SvgNativeContainerMount;
  readonly markerPrefix: string;
  readonly elements: SVGGElement;
  readonly preview: SVGGElement;
  readonly peerPreview: SVGGElement;
}

/**
 * Direct SVG scene for the two native Canvas world planes. The host owns the
 * roots and their Canvas transform; this class owns only children it creates.
 */
export class SvgScene {
  private readonly markerPrefix = `canvas-drawing-${String(nextSceneId++)}`;
  private readonly fileLinkLayer = svgElement("g");
  private readonly backgroundElements = svgElement("g");
  private readonly foregroundElements = svgElement("g");
  private readonly backgroundPreview = svgElement("g");
  private readonly foregroundPreview = svgElement("g");
  private readonly backgroundPeerPreview = svgElement("g");
  private readonly foregroundPeerPreview = svgElement("g");
  private readonly guideLayer = svgElement("g");
  private readonly selectionLayer = svgElement("g");
  private readonly resizeBoundaryLayer = svgElement("g");
  private readonly elementNodes = new Map<string, SVGGElement>();
  private readonly fileLinkNodes = new Map<string, SVGPathElement>();
  private readonly selectionContourNodes: SVGGElement[] = [];
  private readonly renderedElements = new Map<
    string,
    KnownDrawingElement
  >();
  private readonly nativeContainerLayers =
    new Map<string, NativeContainerLayer>();
  private nativeContainerBounds = new Map<string, Rect>();
  private nextNativeContainerLayer = 0;
  private selectionAdorner: SVGGElement | null = null;
  private document: DrawingDocument = { schema: 1, elements: [] };
  private selectedIds = new Set<string>();
  private selectionResizeBounds: Rect | undefined;
  private resizeHover: SvgResizeHover | null = null;
  private resizeBoundaryTarget: ResizeBoundaryTarget | null = null;
  private resizeBoundaryNode: SVGGElement | null = null;
  private marquee: Rect | null = null;
  private containerHighlight: Rect | null = null;
  private previewIds = new Set<string>();
  private peerPreviewIds = new Set<string>();
  private readonly inPlacePreviewIds = new Set<string>();
  private previewElements: readonly KnownDrawingElement[] = [];
  private peerPreview: readonly KnownDrawingElement[] = [];
  private useNativeContainers = false;
  private previewSelectionIds: readonly string[] | null = null;
  private worldUnitsPerScreenPixel = 1;
  private editingLabelId: string | null = null;
  private fileLinks: readonly CanvasFileLink[] = [];

  constructor(private readonly planes: SvgPlanes) {
    this.fileLinkLayer.dataset.drawingLayer = "file-links";
    this.fileLinkLayer.setAttribute("pointer-events", "none");
    this.fileLinkLayer.setAttribute("aria-hidden", "true");
    this.fileLinkLayer.dataset.visible = "true";
    this.fileLinkLayer.setAttribute("visibility", "visible");
    this.backgroundElements.dataset.drawingLayer = "elements";
    this.foregroundElements.dataset.drawingLayer = "elements";
    this.backgroundPreview.dataset.drawingLayer = "preview";
    this.foregroundPreview.dataset.drawingLayer = "preview";
    this.backgroundPeerPreview.dataset.drawingLayer = "peer-preview";
    this.foregroundPeerPreview.dataset.drawingLayer = "peer-preview";
    this.backgroundPeerPreview.setAttribute("pointer-events", "none");
    this.foregroundPeerPreview.setAttribute("pointer-events", "none");
    this.guideLayer.dataset.drawingLayer = "guides";
    this.selectionLayer.dataset.drawingLayer = "selection";
    this.resizeBoundaryLayer.dataset.drawingLayer = "resize-boundary";

    planes.background.append(
      createMarkerDefinitions(`${this.markerPrefix}-background`),
      this.fileLinkLayer,
      this.backgroundElements,
      this.backgroundPeerPreview,
      this.backgroundPreview
    );
    planes.foreground.append(
      createMarkerDefinitions(`${this.markerPrefix}-foreground`),
      this.foregroundElements,
      this.guideLayer,
      this.foregroundPeerPreview,
      this.foregroundPreview,
      this.selectionLayer
    );
  }

  setDocument(document: DrawingDocument): void {
    this.useNativeContainers = false;
    this.nativeContainerBounds.clear();
    this.renderFileLinks();
    this.syncNativeContainerLayers([]);
    this.renderDocuments(document, document, false);
  }

  private renderDocuments(
    document: DrawingDocument,
    persisted: DrawingDocument,
    useNativeContainers: boolean
  ): void {
    this.restoreInPlaceSvgPreviews();
    const previousNodes = new Map(this.elementNodes);
    const previousElements = new Map(this.renderedElements);
    this.document = document;
    this.elementNodes.clear();
    this.renderedElements.clear();
    const layers = [
      this.backgroundElements,
      this.foregroundElements,
      ...[...this.nativeContainerLayers.values()].map((layer) => layer.elements)
    ];
    const desiredChildren = new Map(
      layers.map((layer) => [layer, [] as SVGGElement[]])
    );

    const persistedById = new Map(
      persisted.elements.map((element) => [element.id, element])
    );

    const ordered = document.elements
      .filter(isKnownDrawingElement)
      .slice()
      .sort((left, right) => left.zIndex - right.zIndex);

    for (const element of ordered) {
      const containerId = element.container?.id;
      const nativeLayer =
        useNativeContainers && containerId !== undefined
          ? this.nativeContainerLayers.get(containerId)
          : undefined;
      const persistedElement = persistedById.get(element.id);
      const renderedElement =
        nativeLayer !== undefined &&
        persistedElement !== undefined &&
        isKnownDrawingElement(persistedElement)
          ? persistedElement
          : element;
      const markerPrefix =
        nativeLayer?.markerPrefix ??
        markerPrefixForPlane(this.markerPrefix, element.plane);
      const targetLayer =
        nativeLayer?.elements ?? this.elementLayer(element.plane);
      const previousNode = previousNodes.get(element.id);
      const previousElement = previousElements.get(element.id);
      const group =
        previousNode !== undefined &&
        previousElement !== undefined &&
        updateSvgDrawingNode(
          previousNode,
          previousElement,
          renderedElement,
          this.worldUnitsPerScreenPixel
        )
          ? previousNode
          : renderElementDom(renderedElement, markerPrefix);
      if (group !== previousNode) {
        appendDrawingResizeInteractions(
          group,
          renderedElement,
          this.worldUnitsPerScreenPixel
        );
      }
      this.elementNodes.set(element.id, group);
      this.renderedElements.set(element.id, renderedElement);
      desiredChildren.get(targetLayer)?.push(group);
    }

    for (const layer of layers) {
      reconcileLayerChildren(layer, desiredChildren.get(layer) ?? []);
    }
    this.inPlacePreviewIds.clear();
    for (const element of this.previewElements) {
      if (this.applySvgPreviewInPlace(element)) {
        this.inPlacePreviewIds.add(element.id);
      }
    }

    this.renderPeerPreview();
    this.applyPreviewVisibility();
    this.renderSelection();
    this.syncEditingLabelVisibility();
  }

  /**
   * Preferred entry point when connectors may bind to native Canvas nodes.
   * Resolution is derived for display only; persisted endpoint bindings remain
   * the source of truth.
   */
  setWorkspace(workspace: DrawingWorkspace): void {
    this.useNativeContainers = true;
    this.nativeContainerBounds = new Map(
      workspace.nativeNodes.map((node) => [node.id, { ...node.bounds }])
    );
    this.renderFileLinks();
    this.syncNativeContainerLayers(
      this.requiredNativeContainerIds(workspace.document)
    );
    this.renderDocuments(
      resolveWorkspaceBindings(workspace),
      workspace.document,
      true
    );
  }

  /** Replaces only the read-only wikilink projection beneath Canvas cards. */
  setFileLinks(links: readonly CanvasFileLink[]): void {
    if (sameFileLinks(this.fileLinks, links)) {
      return;
    }
    this.fileLinks = links.map((link) => ({ ...link }));
    this.renderFileLinks();
  }

  setFileLinksVisible(visible: boolean): void {
    if (this.fileLinkLayer.dataset.visible === String(visible)) {
      return;
    }
    this.fileLinkLayer.dataset.visible = String(visible);
    this.fileLinkLayer.setAttribute(
      "visibility",
      visible ? "visible" : "hidden"
    );
  }

  setSelection(
    ids: readonly string[],
    options: SvgSelectionOptions = {}
  ): void {
    this.selectedIds = new Set(ids);
    this.selectionResizeBounds =
      options.resizeBounds === undefined
        ? undefined
        : { ...options.resizeBounds };
    if (
      this.resizeHover?.kind === "selection" &&
      (this.selectionResizeBounds === undefined ||
        !sameRect(this.resizeHover.bounds, this.selectionResizeBounds))
    ) {
      // History, file reload and a committed transform can replace the same
      // selected IDs with new geometry without another pointermove. A hover
      // belongs to the exact contour version it entered; never let its stale
      // bounds displace the newly prepared selection perimeter.
      this.resizeHover = null;
    }
    const fallbackTarget: ResizeBoundaryTarget | null =
      this.selectionResizeBounds === undefined
        ? null
        : {
            kind: "selection",
            bounds: { ...this.selectionResizeBounds }
          };
    const hoveredTarget = resizeBoundaryTargetFromHover(this.resizeHover);
    this.resizeBoundaryTarget = hoveredTarget ?? fallbackTarget;
    this.renderSelection();
  }

  /** Replaces only the remote transient layer; persisted drawing is untouched. */
  setPeerPreview(elements: readonly KnownDrawingElement[]): void {
    const previousIds = this.peerPreviewIds;
    const nextIds = new Set<string>();
    for (const element of elements) {
      nextIds.add(element.id);
    }
    const visibilityChanged = !sameStringSet(this.peerPreviewIds, nextIds);
    const nativeContainersChanged = this.useNativeContainers &&
      !sameStringSet(
        nativeContainerIds(this.peerPreview),
        nativeContainerIds(elements)
      );
    const selectionAffected = this.previewSelectionIds === null
      ? setIntersectsEither(this.selectedIds, previousIds, nextIds)
      : this.previewSelectionIds.some(
          (id) => previousIds.has(id) || nextIds.has(id)
        );
    const resizeTargetAffected =
      this.resizeBoundaryTarget?.kind === "drawing" &&
      (
        previousIds.has(this.resizeBoundaryTarget.id) ||
        nextIds.has(this.resizeBoundaryTarget.id)
      );
    this.peerPreview = elements;
    this.peerPreviewIds = nextIds;
    if (nativeContainersChanged) {
      this.syncNativeContainerLayers(
        this.requiredNativeContainerIds(this.document)
      );
    }
    this.renderPeerPreview();
    if (visibilityChanged) {
      this.applyPreviewVisibility();
    }
    if (selectionAffected || resizeTargetAffected) {
      this.renderSelection();
    }
  }

  /** Fades the already-rendered outer contour in without rebuilding it. */
  setResizeHover(hover: SvgResizeHover | null): void {
    if (sameSvgResizeHover(this.resizeHover, hover)) {
      return;
    }
    this.resizeHover = hover;
    const nextTarget =
      resizeBoundaryTargetFromHover(hover) ??
      (this.selectionResizeBounds === undefined
        ? null
        : {
            kind: "selection" as const,
            bounds: { ...this.selectionResizeBounds }
          });
    const targetChanged = !sameNullableResizeBoundaryTarget(
      this.resizeBoundaryTarget,
      nextTarget
    );
    this.resizeBoundaryTarget = nextTarget;
    if (targetChanged) {
      this.renderResizeBoundary();
    }
    this.applyResizeHover();
  }

  /**
   * Screen-space bounds of the exact contours people can currently see.
   * Smart controls are intentionally excluded: a corner-radius point must not
   * become the spatial owner of the whole selection menu.
   */
  getSelectionClientRect(): DOMRectReadOnly | null {
    const contourRects = this.selectionContourNodes.map((contour) =>
      contour.getBoundingClientRect()
    );
    return (
      unionClientRects(contourRects) ??
      this.selectionAdorner?.getBoundingClientRect() ??
      null
    );
  }

  getLabelClientPlacement(id: string): LabelClientPlacement | null {
    const node = this.elementNodes.get(id);
    const element = this.renderedElements.get(id);
    const placement =
      element === undefined ? null : drawingLabelPlacement(element);
    const matrix = node?.getScreenCTM();
    if (placement === null || matrix === null || matrix === undefined) {
      return null;
    }
    const labelPoint =
      placement.rotationOrigin === undefined
        ? placement.point
        : rotatePointAround(
            placement.point,
            placement.rotationOrigin,
            placement.rotation
          );
    const { x, y } = labelPoint;
    return {
      point: {
        x: matrix.a * x + matrix.c * y + matrix.e,
        y: matrix.b * x + matrix.d * y + matrix.f
      },
      scale:
        (Math.hypot(matrix.a, matrix.b) +
          Math.hypot(matrix.c, matrix.d)) /
        2
    };
  }

  /**
   * Measures the glyphs people are actually looking at. SVG getBBox() stays in
   * the label's unrotated user space, so the same insets work for rotated and
   * card-local shapes without another coordinate model.
   */
  getLabelPaintInsets(id: string): LabelPaintInsets | null {
    const node = this.elementNodes.get(id);
    const element = this.renderedElements.get(id);
    const placement =
      element === undefined ? null : drawingLabelPlacement(element);
    const label = node?.querySelectorAll<SVGTextElement>(
      "[data-drawing-label]"
    )[0];
    if (
      label === undefined ||
      element === undefined ||
      placement === null ||
      placement.text.length === 0
    ) {
      return null;
    }
    try {
      const bounds = label.getBBox();
      if (
        !Number.isFinite(bounds.x) ||
        !Number.isFinite(bounds.y) ||
        !Number.isFinite(bounds.width) ||
        !Number.isFinite(bounds.height)
      ) {
        return null;
      }
      const halo = labelHaloStrokeWidth(element.style) / 2;
      return {
        left: Math.max(0, placement.point.x - bounds.x + halo),
        right: Math.max(
          0,
          bounds.x + bounds.width - placement.point.x + halo
        ),
        top: Math.max(0, placement.point.y - bounds.y + halo),
        bottom: Math.max(
          0,
          bounds.y + bounds.height - placement.point.y + halo
        )
      };
    } catch {
      return null;
    }
  }

  setLabelEditing(id: string | null): void {
    if (this.editingLabelId === id) {
      return;
    }
    const previous = this.editingLabelId;
    this.editingLabelId = id;
    if (previous !== null) {
      this.setRenderedLabelVisibility(previous, true);
    }
    if (id !== null) {
      this.setRenderedLabelVisibility(id, false);
    }
  }

  /**
   * Canvas zoom scales the world planes, so adorner geometry is authored in
   * world units derived from a constant screen size.
   */
  setScale(worldUnitsPerScreenPixel: number): void {
    if (
      !Number.isFinite(worldUnitsPerScreenPixel) ||
      worldUnitsPerScreenPixel <= 0 ||
      worldUnitsPerScreenPixel === this.worldUnitsPerScreenPixel
    ) {
      return;
    }
    this.worldUnitsPerScreenPixel = worldUnitsPerScreenPixel;
    this.updatePersistentResizeHitWidths();
    this.renderSelection();
  }

  private updatePersistentResizeHitWidths(): void {
    const width = resizeHitStrokeWidth(this.worldUnitsPerScreenPixel);
    for (const group of this.elementNodes.values()) {
      for (const hit of group.querySelectorAll<SVGPathElement>(
        '[data-resize-hit-svg="true"]'
      )) {
        hit.setAttribute("stroke-width", String(width));
      }
    }
  }

  setPreview(preview: DrawingPreview | null): void {
    this.restoreInPlaceSvgPreviews();
    this.previewIds.clear();
    this.backgroundPreview.replaceChildren();
    this.foregroundPreview.replaceChildren();
    for (const layer of this.nativeContainerLayers.values()) {
      layer.preview.replaceChildren();
    }
    this.marquee = preview?.marquee ?? null;
    this.containerHighlight = preview?.containerHighlight ?? null;
    this.previewElements = preview?.elements ?? [];
    this.previewSelectionIds = preview?.selectionIds ?? null;
    this.renderGuides(preview?.guides ?? []);

    for (const element of this.previewElements) {
      this.previewIds.add(element.id);
      if (this.applySvgPreviewInPlace(element)) {
        this.inPlacePreviewIds.add(element.id);
        continue;
      }
      const containerId = element.container?.id;
      const nativeLayer =
        containerId === undefined
          ? undefined
          : this.nativeContainerLayers.get(containerId);
      const bounds =
        containerId === undefined
          ? undefined
          : this.nativeContainerBounds.get(containerId);
      if (nativeLayer !== undefined && bounds !== undefined) {
        nativeLayer.preview.append(
          renderElementDom(
            translateDrawingElement(element, {
              x: -bounds.x,
              y: -bounds.y
            }),
            nativeLayer.markerPrefix
          )
        );
      } else {
        this.previewLayer(element.plane).append(
          renderElementDom(
            element,
            markerPrefixForPlane(this.markerPrefix, element.plane)
          )
        );
      }
    }
    this.renderPeerPreview();
    this.applyPreviewVisibility();
    this.renderSelection();
  }

  getElementAt(point: Point, tolerance?: number): string | null {
    const hit = hitTestScene(this.document, point, tolerance);
    return hit;
  }

  dispose(): void {
    this.fileLinkLayer.remove();
    this.backgroundElements.remove();
    this.foregroundElements.remove();
    this.backgroundPreview.remove();
    this.foregroundPreview.remove();
    this.backgroundPeerPreview.remove();
    this.foregroundPeerPreview.remove();
    this.guideLayer.remove();
    this.selectionLayer.remove();
    this.planes.background
      .querySelector(`defs[data-marker-prefix="${this.markerPrefix}-background"]`)
      ?.remove();
    this.planes.foreground
      .querySelector(`defs[data-marker-prefix="${this.markerPrefix}-foreground"]`)
      ?.remove();
    this.elementNodes.clear();
    this.fileLinkNodes.clear();
    this.selectionContourNodes.length = 0;
    this.renderedElements.clear();
    this.inPlacePreviewIds.clear();
    this.selectionAdorner = null;
    this.releaseNativeContainerLayers();
  }

  private renderFileLinks(): void {
    const pairs = new Map<string, readonly [string, string]>();
    for (const link of this.fileLinks) {
      if (
        link.fromNode === link.toNode ||
        !this.nativeContainerBounds.has(link.fromNode) ||
        !this.nativeContainerBounds.has(link.toNode)
      ) {
        continue;
      }
      const [firstNode, secondNode] =
        link.fromNode.localeCompare(link.toNode) <= 0
          ? [link.fromNode, link.toNode]
          : [link.toNode, link.fromNode];
      const key = JSON.stringify([firstNode, secondNode]);
      pairs.set(key, [firstNode, secondNode]);
    }

    const desired: SVGPathElement[] = [];
    const retained = new Set<string>();
    for (const [key, [firstNode, secondNode]] of [...pairs].sort(([left], [right]) =>
      left.localeCompare(right)
    )) {
      const firstBounds = this.nativeContainerBounds.get(firstNode);
      const secondBounds = this.nativeContainerBounds.get(secondNode);
      if (firstBounds === undefined || secondBounds === undefined) {
        continue;
      }
      const endpoints = fileLinkEndpoints(firstBounds, secondBounds);
      if (endpoints === null) {
        continue;
      }
      let path = this.fileLinkNodes.get(key);
      if (path === undefined) {
        path = svgElement("path");
        path.classList.add("canvas-drawing-file-link");
        path.dataset.canvasFileLink = "true";
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", "var(--text-faint)");
        path.setAttribute("stroke-opacity", "0.55");
        path.setAttribute("stroke-width", "1.25");
        path.setAttribute("stroke-dasharray", "4 7");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("vector-effect", "non-scaling-stroke");
        this.fileLinkNodes.set(key, path);
      }
      path.dataset.fromNode = firstNode;
      path.dataset.toNode = secondNode;
      path.setAttribute(
        "d",
        `M ${number(endpoints.start.x)} ${number(endpoints.start.y)} L ${number(endpoints.end.x)} ${number(endpoints.end.y)}`
      );
      retained.add(key);
      desired.push(path);
    }
    for (const [key, path] of this.fileLinkNodes) {
      if (!retained.has(key)) {
        path.remove();
        this.fileLinkNodes.delete(key);
      }
    }
    this.fileLinkLayer.replaceChildren(...desired);
  }

  private syncNativeContainerLayers(ids: readonly string[]): void {
    const requested = new Set(ids);
    for (const [id, layer] of this.nativeContainerLayers) {
      if (requested.has(id)) {
        continue;
      }
      layer.mount.parent.replaceChildren();
      layer.mount.release();
      this.nativeContainerLayers.delete(id);
    }
    const acquire = this.planes.acquireNativeContainer;
    if (acquire === undefined) {
      return;
    }
    for (const id of requested) {
      if (this.nativeContainerLayers.has(id)) {
        continue;
      }
      const mount = acquire(id);
      if (mount === null) {
        continue;
      }
      const markerPrefix = `${this.markerPrefix}-native-${String(
        ++this.nextNativeContainerLayer
      )}`;
      const elements = svgElement("g");
      const preview = svgElement("g");
      const peerPreview = svgElement("g");
      elements.dataset.drawingLayer = "elements";
      preview.dataset.drawingLayer = "preview";
      peerPreview.dataset.drawingLayer = "peer-preview";
      peerPreview.setAttribute("pointer-events", "none");
      mount.parent.replaceChildren(
        createMarkerDefinitions(markerPrefix),
        elements,
        peerPreview,
        preview
      );
      this.nativeContainerLayers.set(id, {
        mount,
        markerPrefix,
        elements,
        preview,
        peerPreview
      });
    }
  }

  private releaseNativeContainerLayers(): void {
    for (const layer of this.nativeContainerLayers.values()) {
      layer.mount.parent.replaceChildren();
      layer.mount.release();
    }
    this.nativeContainerLayers.clear();
  }

  private elementLayer(plane: DrawingPlane): SVGGElement {
    return plane === "background"
      ? this.backgroundElements
      : this.foregroundElements;
  }

  private previewLayer(plane: DrawingPlane): SVGGElement {
    return plane === "background"
      ? this.backgroundPreview
      : this.foregroundPreview;
  }

  private peerPreviewLayer(plane: DrawingPlane): SVGGElement {
    return plane === "background"
      ? this.backgroundPeerPreview
      : this.foregroundPeerPreview;
  }

  private requiredNativeContainerIds(
    document: DrawingDocument
  ): readonly string[] {
    const ids = new Set<string>();
    const elements = [
      ...document.elements.filter(isKnownDrawingElement),
      ...this.peerPreview
    ];
    for (const element of elements) {
      const id = element.container?.id;
      if (id !== undefined && this.nativeContainerBounds.has(id)) {
        ids.add(id);
      }
    }
    return [...ids];
  }

  private renderPeerPreview(): void {
    this.backgroundPeerPreview.replaceChildren();
    this.foregroundPeerPreview.replaceChildren();
    for (const layer of this.nativeContainerLayers.values()) {
      layer.peerPreview.replaceChildren();
    }
    for (const element of this.peerPreview) {
      if (this.previewIds.has(element.id)) {
        continue;
      }
      const containerId = element.container?.id;
      const nativeLayer =
        this.useNativeContainers && containerId !== undefined
          ? this.nativeContainerLayers.get(containerId)
          : undefined;
      const bounds =
        containerId === undefined
          ? undefined
          : this.nativeContainerBounds.get(containerId);
      if (nativeLayer !== undefined && bounds !== undefined) {
        nativeLayer.peerPreview.append(
          renderElementDom(
            translateDrawingElement(element, {
              x: -bounds.x,
              y: -bounds.y
            }),
            nativeLayer.markerPrefix
          )
        );
      } else {
        this.peerPreviewLayer(element.plane).append(
          renderElementDom(
            element,
            markerPrefixForPlane(this.markerPrefix, element.plane)
          )
        );
      }
    }
  }

  private applyPreviewVisibility(): void {
    for (const [id, node] of this.elementNodes) {
      const locallyPreviewed = this.previewIds.has(id);
      const hidden = locallyPreviewed
        ? !this.inPlacePreviewIds.has(id)
        : this.peerPreviewIds.has(id);
      if (hidden) {
        node.setAttribute("visibility", "hidden");
      } else {
        node.removeAttribute("visibility");
      }
    }
  }

  private applySvgPreviewInPlace(element: KnownDrawingElement): boolean {
    const persisted = this.renderedElements.get(element.id);
    const node = this.elementNodes.get(element.id);
    if (
      node === undefined ||
      persisted === undefined ||
      persisted.plane !== element.plane ||
      persisted.container?.kind !== element.container?.kind ||
      persisted.container?.id !== element.container?.id
    ) {
      return false;
    }
    const containerBounds =
      element.container?.id === undefined
        ? undefined
        : this.nativeContainerBounds.get(element.container.id);
    const renderedPreview =
      containerBounds === undefined
        ? element
        : translateDrawingElement(element, {
            x: -containerBounds.x,
            y: -containerBounds.y
          });
    return updateSvgDrawingNode(
      node,
      persisted,
      renderedPreview,
      this.worldUnitsPerScreenPixel
    );
  }

  private restoreInPlaceSvgPreviews(): void {
    for (const id of this.inPlacePreviewIds) {
      const persisted = this.renderedElements.get(id);
      const node = this.elementNodes.get(id);
      if (persisted !== undefined && node !== undefined) {
        updateSvgDrawingNode(
          node,
          persisted,
          persisted,
          this.worldUnitsPerScreenPixel
        );
      }
    }
    this.inPlacePreviewIds.clear();
  }

  private syncEditingLabelVisibility(): void {
    if (this.editingLabelId !== null) {
      this.setRenderedLabelVisibility(this.editingLabelId, false);
    }
  }

  private setRenderedLabelVisibility(id: string, visible: boolean): void {
    for (const label of this.elementNodes
      .get(id)
      ?.querySelectorAll<SVGTextElement>("[data-drawing-label]") ?? []) {
      if (visible) {
        label.removeAttribute("visibility");
      } else {
        label.setAttribute("visibility", "hidden");
      }
    }
  }

  private renderSelection(): void {
    this.selectionLayer.replaceChildren();
    this.selectionContourNodes.length = 0;
    this.selectionAdorner = null;
    this.resizeBoundaryNode = null;
    this.selectionLayer.append(this.resizeBoundaryLayer);
    const effectiveSelection =
      this.previewSelectionIds === null
        ? this.selectedIds
        : new Set(this.previewSelectionIds);
    if (
      effectiveSelection.size === 0 &&
      this.resizeBoundaryTarget === null &&
      this.marquee === null
    ) {
      this.resizeBoundaryLayer.replaceChildren();
      return;
    }
    const effectiveDocument = this.effectiveDocument();
    const markerPrefix = markerPrefixForPlane(
      this.markerPrefix,
      "foreground"
    );
    let contourIndex = 0;
    for (const element of effectiveDocument.elements) {
      if (
        effectiveSelection.has(element.id) &&
        isKnownDrawingElement(element)
      ) {
        const contour = renderSelectionContour(
          element,
          markerPrefix,
          `${markerPrefix}-selection-${String(contourIndex)}`,
          this.worldUnitsPerScreenPixel
        );
        this.selectionContourNodes.push(contour);
        this.selectionLayer.append(contour);
        contourIndex += 1;
      }
    }
    this.renderResizeBoundary(effectiveDocument);
    const adorner = adornerFor(
      effectiveDocument,
      effectiveSelection
    );
    if (adorner !== null) {
      this.selectionAdorner = renderAdorner(
        adorner,
        this.worldUnitsPerScreenPixel
      );
      this.selectionLayer.append(this.selectionAdorner);
    }
    if (this.marquee !== null) {
      this.selectionLayer.append(renderMarquee(this.marquee));
    }
  }

  private applyResizeHover(): void {
    const node = this.resizeBoundaryNode;
    const target = this.resizeBoundaryTarget;
    if (node === null || target === null) {
      return;
    }
    if (resizeHoverMatchesTarget(this.resizeHover, target)) {
      node.dataset.resizeHover = this.resizeHover.handle;
    } else {
      delete node.dataset.resizeHover;
    }
  }

  private renderResizeBoundary(
    effectiveDocument: DrawingDocument = this.effectiveDocument()
  ): void {
    this.resizeBoundaryLayer.replaceChildren();
    this.resizeBoundaryNode = null;
    const target = this.resizeBoundaryTarget;
    if (target === null) {
      return;
    }
    let outline: readonly Point[] | null = null;
    let interaction:
      | {
          readonly kind: "selection";
          readonly bounds: Rect;
          readonly rotation: number;
        }
      | undefined;
    if (target.kind === "drawing") {
      const element = effectiveDocument.elements.find(
        (candidate) => candidate.id === target.id
      );
      outline =
        element !== undefined &&
        isKnownDrawingElement(element) &&
        (element.type === "svg" ||
          (element.type === "shape" && element.shape !== "polyline"))
          ? drawingResizeOutline(element)
          : null;
    } else {
      outline = rectResizeOutline(target.bounds);
      if (
        this.selectionResizeBounds !== undefined &&
        sameRect(this.selectionResizeBounds, target.bounds)
      ) {
        interaction = {
          kind: "selection",
          bounds: target.bounds,
          rotation: 0
        };
      }
    }
    if (outline === null) {
      this.resizeBoundaryTarget = null;
      this.resizeHover = null;
      return;
    }
    this.resizeBoundaryNode = renderResizeBoundaryOutline(
      outline,
      this.worldUnitsPerScreenPixel,
      interaction
    );
    this.resizeBoundaryLayer.append(this.resizeBoundaryNode);
    this.applyResizeHover();
  }

  private effectiveDocument(): DrawingDocument {
    if (this.peerPreview.length === 0 && this.previewElements.length === 0) {
      return this.document;
    }
    const effective = new Map(
      this.document.elements.map((element) => [element.id, element])
    );
    for (const element of this.peerPreview) {
      effective.set(element.id, element);
    }
    for (const element of this.previewElements) {
      effective.set(element.id, element);
    }
    return { schema: 1, elements: [...effective.values()] };
  }

  private renderGuides(guides: readonly SnapGuide[]): void {
    this.guideLayer.replaceChildren(
      ...guides.map((guide) => renderSnapGuide(guide)),
      ...(this.containerHighlight === null
        ? []
        : [renderContainerHighlight(this.containerHighlight)])
    );
  }
}

const sameRect = (left: Rect, right: Rect): boolean =>
  left.x === right.x &&
  left.y === right.y &&
  left.width === right.width &&
  left.height === right.height;

const sameStringSet = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
): boolean => {
  if (left.size !== right.size) {
    return false;
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false;
    }
  }
  return true;
};

const setIntersectsEither = (
  values: ReadonlySet<string>,
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
): boolean => {
  for (const value of values) {
    if (left.has(value) || right.has(value)) {
      return true;
    }
  }
  return false;
};

const nativeContainerIds = (
  elements: readonly KnownDrawingElement[]
): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const element of elements) {
    if (element.container?.id !== undefined) {
      ids.add(element.container.id);
    }
  }
  return ids;
};

const unionClientRects = (
  rects: readonly DOMRectReadOnly[]
): DOMRectReadOnly | null => {
  if (rects.length === 0) {
    return null;
  }
  if (rects.length === 1) {
    return rects[0] ?? null;
  }
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  const value = {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top
  };
  return {
    ...value,
    toJSON: () => ({ ...value })
  };
};

const sameSvgResizeHover = (
  left: SvgResizeHover | null,
  right: SvgResizeHover | null
): boolean => {
  if (left === null || right === null) {
    return left === right;
  }
  if (left.kind !== right.kind || left.handle !== right.handle) {
    return false;
  }
  return left.kind === "selection" && right.kind === "selection"
    ? sameRect(left.bounds, right.bounds)
    : left.kind !== "selection" &&
        right.kind !== "selection" &&
        left.id === right.id;
};

const sameResizeBoundaryTarget = (
  left: ResizeBoundaryTarget,
  right: ResizeBoundaryTarget
): boolean => {
  if (left.kind !== right.kind) {
    return false;
  }
  return left.kind === "selection" && right.kind === "selection"
    ? sameRect(left.bounds, right.bounds)
    : left.kind !== "selection" &&
        right.kind !== "selection" &&
        left.id === right.id;
};

const sameNullableResizeBoundaryTarget = (
  left: ResizeBoundaryTarget | null,
  right: ResizeBoundaryTarget | null
): boolean =>
  left === null || right === null
    ? left === right
    : sameResizeBoundaryTarget(left, right);

const resizeBoundaryTargetFromHover = (
  hover: SvgResizeHover | null
): ResizeBoundaryTarget | null =>
  hover === null
    ? null
    : hover.kind === "selection"
      ? { kind: hover.kind, bounds: { ...hover.bounds } }
      : { kind: hover.kind, id: hover.id };

const resizeHoverMatchesTarget = (
  hover: SvgResizeHover | null,
  target: ResizeBoundaryTarget
): hover is SvgResizeHover => {
  if (hover === null || hover.kind !== target.kind) {
    return false;
  }
  return hover.kind === "selection" && target.kind === "selection"
    ? true
    : hover.kind !== "selection" &&
        target.kind !== "selection" &&
        hover.id === target.id;
};

const hitTestScene = (
  document: DrawingDocument,
  point: Point,
  tolerance?: number
): string | null => {
  // Kept behind SvgScene so consumers do not depend on SVG DOM hit ordering.
  const elements = document.elements
    .filter(isKnownDrawingElement)
    .slice()
    .sort((left, right) => {
      if (left.plane !== right.plane) {
        return left.plane === "background" ? -1 : 1;
      }
      return left.zIndex - right.zIndex;
    });
  const synthetic: DrawingDocument = { schema: 1, elements };
  // Avoid a DOM query: geometry and export use the exact same world state.
  const hit = (
    tolerance === undefined
      ? importHitTest(synthetic, point)
      : importHitTest(synthetic, point, tolerance)
  );
  return hit?.id ?? null;
};

// This indirection keeps SvgScene's public API small while preserving a direct
// dependency on the single geometry hit tester.
import { hitTestDrawing as importHitTest } from "../view/selection";

const markerPrefixForPlane = (
  scenePrefix: string,
  plane: DrawingPlane
): string => `${scenePrefix}-${plane}`;

const svgElement = <Name extends keyof SVGElementTagNameMap>(
  name: Name
): SVGElementTagNameMap[Name] =>
  document.createElementNS(SVG_NAMESPACE, name);

interface MarkerHaloMetrics {
  readonly strokeWidth: number;
  readonly strokeGrowth: number;
}

/**
 * A selection halo must widen marker paint without scaling marker geometry.
 * Normal markers inherit the referencing stroke width; halo markers instead
 * keep that original viewport in world units and expand only their paint.
 */
const createMarkerDefinitions = (
  prefix: string,
  halo?: MarkerHaloMetrics
): SVGDefsElement => {
  const definitions = svgElement("defs");
  definitions.dataset.markerPrefix = prefix;
  const markerUnits =
    halo === undefined ? "strokeWidth" : "userSpaceOnUse";

  const arrow = svgElement("marker");
  setAttributes(arrow, {
    id: `${prefix}-arrow`,
    viewBox: "0 0 10 10",
    refX: "9",
    refY: "5",
    markerWidth:
      halo === undefined ? "7" : number(7 * halo.strokeWidth),
    markerHeight:
      halo === undefined ? "7" : number(7 * halo.strokeWidth),
    orient: "auto-start-reverse",
    markerUnits,
    overflow: halo === undefined ? "" : "visible"
  });
  const arrowPath = svgElement("path");
  setAttributes(arrowPath, {
    ...ARROW_HEAD_ATTRIBUTES,
    ...(halo === undefined
      ? {}
      : {
          "stroke-width": number(
            1.6 +
              halo.strokeGrowth / (halo.strokeWidth * 0.7)
          )
        })
  });
  arrow.append(arrowPath);

  const dot = svgElement("marker");
  setAttributes(dot, {
    id: `${prefix}-dot`,
    viewBox: "0 0 10 10",
    refX: "5",
    refY: "5",
    markerWidth:
      halo === undefined ? "5" : number(5 * halo.strokeWidth),
    markerHeight:
      halo === undefined ? "5" : number(5 * halo.strokeWidth),
    orient: "auto",
    markerUnits,
    overflow: halo === undefined ? "" : "visible"
  });
  const circle = svgElement("circle");
  setAttributes(circle, {
    cx: "5",
    cy: "5",
    r:
      halo === undefined
        ? "3.25"
        : number(
            3.25 + halo.strokeGrowth / halo.strokeWidth
          ),
    fill: "context-stroke"
  });
  dot.append(circle);

  definitions.append(arrow, dot);
  return definitions;
};

const renderElementDom = (
  element: KnownDrawingElement,
  markerPrefix: string
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.drawingId = element.id;
  group.dataset.drawingType = element.type;
  group.dataset.drawingPlane = element.plane;

  const visible = visibleElementDom(element, markerPrefix);
  group.append(visible);
  return group;
};

/**
 * Keeps a declarative SVG's DOM identity while only its board placement
 * changes. Chromium's SMIL clock belongs to that mounted SVG node, so geometry
 * previews and unrelated Canvas refreshes must update its shell in place.
 */
const updateSvgDrawingNode = (
  group: SVGGElement,
  previous: KnownDrawingElement,
  next: KnownDrawingElement,
  worldPerPixel: number
): boolean => {
  if (
    previous.type !== "svg" ||
    next.type !== "svg" ||
    previous.content !== next.content ||
    Boolean(previous.label?.length) !== Boolean(next.label?.length)
  ) {
    return false;
  }
  const placement = group.querySelector<SVGGElement>(
    '[data-drawing-svg-placement="true"]'
  );
  const svg = group.querySelector<SVGSVGElement>(
    '[data-drawing-svg-root="true"]'
  );
  if (placement === null || svg === null) {
    return false;
  }

  group.dataset.drawingPlane = next.plane;
  const bounds = next.geometry.bounds;
  setAttributes(svg, {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    overflow: "hidden",
    "pointer-events": "none"
  });
  const transform = rotationTransform(bounds, next.geometry.rotation);
  setAttributes(placement, {
    color: resolvePaint(next.style.stroke, "screen"),
    opacity: next.style.opacity,
    "pointer-events": "none"
  });
  if (transform.length === 0) {
    placement.removeAttribute("transform");
  } else {
    placement.setAttribute("transform", transform);
  }

  const label = group.querySelector<SVGTextElement>("[data-drawing-label]");
  const labelPlacement = drawingLabelPlacement(next);
  if (label !== null && labelPlacement !== null) {
    setAttributes(label, {
      x: labelPlacement.point.x,
      y: labelPlacement.point.y,
      fill: resolvePaint(next.style.stroke, "screen"),
      "font-size": next.style.fontSize,
      "font-family": next.style.fontFamily ?? "sans-serif",
      "stroke-width": labelHaloStrokeWidth(next.style)
    });
    label.textContent = labelPlacement.text;
  }

  for (const child of Array.from(group.children)) {
    if ((child as SVGElement).dataset.resizeInteractionTarget === "drawing") {
      child.remove();
    }
  }
  appendDrawingResizeInteractions(group, next, worldPerPixel);
  return true;
};

const reconcileLayerChildren = (
  layer: SVGGElement,
  desired: readonly SVGGElement[]
): void => {
  if (
    typeof layer.insertBefore !== "function" ||
    typeof layer.removeChild !== "function"
  ) {
    layer.replaceChildren(...desired);
    return;
  }
  const keep = new Set<SVGElement>(desired);
  for (const child of Array.from(layer.children)) {
    if (!keep.has(child as SVGElement)) {
      child.remove();
    }
  }
  let cursor = layer.firstElementChild;
  for (const node of desired) {
    if (node === cursor) {
      cursor = cursor.nextElementSibling;
    } else {
      layer.insertBefore(node, cursor);
    }
  }
};

/**
 * Native Canvas owns which drawings are selected, while this renderer owns
 * what those drawings actually look like. Projecting the canonical silhouette
 * here avoids forcing every ellipse, wave and polygon through CanvasNode's
 * necessarily rectangular focus border.
 */
const renderSelectionContour = (
  element: KnownDrawingElement,
  markerPrefix: string,
  selectionMarkerPrefix: string,
  worldPerPixel: number
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.selectionContour = element.id;
  group.setAttribute("pointer-events", "none");
  const halo = svgElement("g");
  halo.dataset.selectionContourHalo = "true";
  const strokeGrowth = 4 * Math.max(worldPerPixel, 0);
  const style: ElementStyle = {
    ...element.style,
    stroke: ACCENT,
    strokeWidth: element.style.strokeWidth + strokeGrowth,
    fill: null,
    opacity: 1,
    dash: []
  };

  switch (element.type) {
    case "stroke": {
      const path = svgElement("path");
      setAttributes(path, {
        d: strokeToSvgPath(element),
        fill: ACCENT,
        stroke: ACCENT,
        "stroke-width": strokeGrowth,
        "stroke-linejoin": "round",
        "pointer-events": "none"
      });
      halo.append(path);
      break;
    }
    case "shape": {
      if (element.shape === "polyline") {
        const shape = svgElement(
          element.geometry.closed ? "polygon" : "polyline"
        );
        setAttributes(shape, {
          points: pointsAttribute(element.geometry.points),
          ...styleAttributes(style, selectionMarkerPrefix),
          "pointer-events": "none"
        });
        halo.append(shape);
      } else {
        halo.append(
          boundsShapeGeometryDom(
            element,
            style,
            selectionMarkerPrefix
          )
        );
      }
      break;
    }
    case "connector": {
      const path = svgElement("path");
      setAttributes(path, {
        d: connectorPathData(element),
        ...styleAttributes(style, selectionMarkerPrefix),
        fill: "none",
        "pointer-events": "none"
      });
      halo.append(path);
      break;
    }
    case "dimension":
      halo.append(
        dimensionDom(
          { ...element, style },
          selectionMarkerPrefix,
          false
        )
      );
      break;
    case "angle":
      halo.append(angleDom({ ...element, style }, false));
      break;
    case "svg": {
      const bounds = element.geometry.bounds;
      const rect = svgElement("rect");
      setAttributes(rect, {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        fill: "none",
        stroke: ACCENT,
        "stroke-width": strokeGrowth,
        transform: rotationTransform(bounds, element.geometry.rotation),
        "pointer-events": "none"
      });
      halo.append(rect);
      break;
    }
  }
  group.append(
    createMarkerDefinitions(selectionMarkerPrefix, {
      strokeWidth: element.style.strokeWidth,
      strokeGrowth
    }),
    halo,
    renderNativeSelectionOriginalStroke(element, markerPrefix)
  );
  return group;
};

const appendDrawingResizeInteractions = (
  group: SVGGElement,
  element: KnownDrawingElement,
  worldPerPixel: number
): void => {
  if (
    element.type !== "svg" &&
    (element.type !== "shape" || element.shape === "polyline")
  ) {
    return;
  }
  const outline = drawingResizeOutline(element);
  if (outline === null) {
    return;
  }
  group.append(
    renderResizeInteractionPaths(
      outline,
      element.geometry.bounds,
      element.geometry.rotation,
      { kind: "drawing", id: element.id },
      worldPerPixel
    )
  );
};

type ResizeInteractionDescriptor =
  | { readonly kind: "drawing"; readonly id: string }
  | { readonly kind: "selection" };

const renderResizeInteractionPaths = (
  outline: readonly Point[],
  bounds: Rect,
  rotation: number,
  target: ResizeInteractionDescriptor,
  worldPerPixel: number
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.resizeInteractionTarget = target.kind;
  if (target.kind === "drawing") {
    group.dataset.resizeId = target.id;
  }
  group.setAttribute("aria-hidden", "true");

  const paths = new Map<ResizeHandle, string[]>();
  for (const segment of resizeOutlineSegments(outline, bounds, rotation)) {
    const commands = paths.get(segment.handle) ?? [];
    commands.push(
      `M ${number(segment.start.x)} ${number(segment.start.y)} ` +
        `L ${number(segment.end.x)} ${number(segment.end.y)}`
    );
    paths.set(segment.handle, commands);
  }
  const cursors = new Map(
    selectionHandles(bounds, rotation).map((handle) => [
      handle.id,
      handle.cursor
    ])
  );
  for (const [handle, commands] of paths) {
    const cursor = cursors.get(handle);
    if (cursor === undefined || commands.length === 0) {
      continue;
    }
    const hit = svgElement("path");
    hit.dataset.selectionResizeHit = "true";
    hit.dataset.resizeHitSvg = "true";
    hit.dataset.resizeKind = target.kind;
    hit.dataset.resizeHandle = handle;
    if (target.kind === "drawing") {
      hit.dataset.resizeId = target.id;
    }
    setAttributes(hit, {
      d: commands.join(" "),
      fill: "none",
      stroke: "transparent",
      "stroke-width": resizeHitStrokeWidth(worldPerPixel),
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      cursor,
      "pointer-events": "stroke"
    });
    group.append(hit);
  }
  return group;
};

const resizeHitStrokeWidth = (worldPerPixel: number): number =>
  ADORNER_SCREEN_METRICS.resizeBoundaryTolerance *
  2 *
  Math.max(worldPerPixel, 0);

const renderResizeBoundaryOutline = (
  outline: readonly Point[],
  worldPerPixel: number,
  interaction?: {
    readonly kind: "selection";
    readonly bounds: Rect;
    readonly rotation: number;
  }
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.selectionResizeBoundary = "true";
  group.setAttribute("opacity", "0");
  const glow = svgElement("polyline");
  setAttributes(glow, {
    points: pointsAttribute(outline),
    fill: "none",
    stroke: ACCENT,
    "stroke-width": 14 * Math.max(worldPerPixel, 0),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "pointer-events": "none",
    opacity: 0.24
  });
  group.append(glow);
  if (interaction !== undefined) {
    group.append(
      renderResizeInteractionPaths(
        outline,
        interaction.bounds,
        interaction.rotation,
        { kind: interaction.kind },
        worldPerPixel
      )
    );
  }
  return group;
};

const renderNativeSelectionOriginalStroke = (
  element: KnownDrawingElement,
  markerPrefix: string
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.selectionContourOriginal = "true";
  const strokeOnlyStyle: ElementStyle = {
    ...element.style,
    fill: null
  };
  switch (element.type) {
    case "stroke": {
      const path = svgElement("path");
      setAttributes(path, {
        d: strokeToSvgPath(element),
        fill: resolvePaint(element.style.stroke, "screen"),
        stroke: "none",
        opacity: element.style.opacity,
        "pointer-events": "none"
      });
      group.append(path);
      break;
    }
    case "shape": {
      if (element.shape === "polyline") {
        const shape = svgElement(
          element.geometry.closed ? "polygon" : "polyline"
        );
        setAttributes(shape, {
          points: pointsAttribute(element.geometry.points),
          ...styleAttributes(strokeOnlyStyle, markerPrefix),
          "pointer-events": "none"
        });
        group.append(shape);
      } else {
        group.append(
          boundsShapeGeometryDom(
            element,
            strokeOnlyStyle,
            markerPrefix
          )
        );
      }
      break;
    }
    case "connector": {
      const path = svgElement("path");
      setAttributes(path, {
        d: connectorPathData(element),
        ...styleAttributes(strokeOnlyStyle, markerPrefix),
        fill: "none",
        "pointer-events": "none"
      });
      group.append(path);
      break;
    }
    case "dimension":
      group.append(dimensionDom(element, markerPrefix, false));
      break;
    case "angle":
      group.append(angleDom(element, false));
      break;
    case "svg":
      break;
  }
  return group;
};

const visibleElementDom = (
  element: KnownDrawingElement,
  markerPrefix: string
): SVGElement => {
  switch (element.type) {
    case "stroke": {
      const path = svgElement("path");
      setAttributes(path, {
        d: strokeToSvgPath(element),
        fill: resolvePaint(element.style.stroke, "screen"),
        stroke: "none",
        opacity: element.style.opacity,
        "pointer-events": "none"
      });
      return labelledGroup(path, element);
    }
    case "shape": {
      if (element.shape !== "polyline") {
        return boundsShapeDom(element, markerPrefix);
      }
      const polyline = svgElement(
        element.geometry.closed ? "polygon" : "polyline"
      );
      setAttributes(polyline, {
        points: pointsAttribute(element.geometry.points),
        ...styleAttributes(element.style, markerPrefix),
        "pointer-events": "none"
      });
      return labelledGroup(polyline, element);
    }
    case "connector": {
      const path = svgElement("path");
      setAttributes(path, {
        d: connectorPathData(element),
        ...styleAttributes(element.style, markerPrefix),
        fill: "none",
        "pointer-events": "none"
      });
      return labelledGroup(path, element);
    }
    case "dimension":
      return dimensionDom(element, markerPrefix);
    case "angle":
      return angleDom(element);
    case "svg":
      return labelledGroup(svgDrawingDom(element), element);
  }
};

const svgDrawingDom = (element: SvgElement): SVGGElement => {
  const document = decodeSvgDocument(element.content);
  const root = namespaceSvgDocument(
    document,
    svgElementNamespace(element.id)
  );
  const svg = parsedSvgNodeDom(root) as SVGSVGElement;
  svg.dataset.drawingSvgRoot = "true";
  const bounds = element.geometry.bounds;
  setAttributes(svg, {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    overflow: "hidden",
    "pointer-events": "none"
  });
  const group = svgElement("g");
  group.dataset.drawingSvgPlacement = "true";
  setAttributes(group, {
    color: resolvePaint(element.style.stroke, "screen"),
    opacity: element.style.opacity,
    transform: rotationTransform(bounds, element.geometry.rotation),
    "pointer-events": "none"
  });
  group.append(svg);
  return group;
};

const parsedSvgNodeDom = (node: ParsedSvgNode): Node => {
  if (node.kind === "text") {
    return document.createTextNode(node.value);
  }
  const element = document.createElementNS(
    SVG_NAMESPACE,
    node.name
  );
  setAttributes(element, node.attributes);
  element.append(...node.children.map(parsedSvgNodeDom));
  return element;
};

const svgElementNamespace = (id: string): string => {
  const bytes = new TextEncoder().encode(id);
  return `canvas-drawing-svg-${[...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
};

const rotationTransform = (bounds: Rect, rotation: number): string => {
  if (rotation === 0) {
    return "";
  }
  const center = rectCenter(bounds);
  return `rotate(${number(rotation)} ${number(center.x)} ${number(center.y)})`;
};

const boundsShapeDom = (
  element: BoundsShapeElement,
  markerPrefix: string
): SVGElement => {
  const group = boundsShapeGeometryDom(
    element,
    element.style,
    markerPrefix
  );
  const placement = drawingLabelPlacement(element);
  if (placement !== null && placement.text.length > 0) {
    group.append(
      labelDom(placement.text, placement.point, element.style)
    );
  }
  return group;
};

const boundsShapeGeometryDom = (
  element: BoundsShapeElement,
  style: ElementStyle,
  markerPrefix: string
): SVGGElement => {
  const bounds = element.geometry.bounds;
  const group = svgElement("g");
  if (element.geometry.rotation !== 0) {
    const center = rectCenter(bounds);
    group.setAttribute(
      "transform",
      `rotate(${number(element.geometry.rotation)} ${number(center.x)} ${number(center.y)})`
    );
  }

  group.append(
    boundsShapeSilhouetteDom(
      getBoundsShapeSilhouette(element),
      style,
      markerPrefix
    )
  );
  return group;
};

const boundsShapeSilhouetteDom = (
  silhouette: BoundsShapeSilhouette,
  style: ElementStyle,
  markerPrefix: string
): SVGElement => {
  if (silhouette.kind === "axis") {
    return axisDom(silhouette, style, markerPrefix);
  }
  if (silhouette.kind === "cylinder") {
    return cylinderDom(silhouette, style, markerPrefix);
  }
  if (silhouette.kind === "cycle") {
    return cycleDom(silhouette, style, markerPrefix);
  }
  if (silhouette.kind === "arc") {
    const group = svgElement("g");
    const attributes = {
      ...styleAttributes({ ...style, fill: null }, markerPrefix),
      fill: "none",
      "pointer-events": "none"
    };
    for (const arc of silhouette.arcs) {
      const path = svgElement("path");
      setAttributes(path, { d: boundsShapeArcPath(arc), ...attributes });
      group.append(path);
    }
    return group;
  }
  if (silhouette.kind === "wave" || silhouette.kind === "brace") {
    const path = svgElement("path");
    setAttributes(path, {
      d: cubicSegmentsPathData(silhouette.segments),
      ...styleAttributes({ ...style, fill: null }, markerPrefix),
      fill: "none",
      "pointer-events": "none"
    });
    return path;
  }
  if (silhouette.kind === "ellipse" && silhouette.ringRadii.length > 0) {
    const group = svgElement("g");
    const path = svgElement("path");
    setAttributes(path, {
      d: ellipseRingPath(silhouette.bounds, silhouette.innerRadius),
      ...styleAttributes(style, markerPrefix),
      "fill-rule": "evenodd",
      "pointer-events": "none"
    });
    group.append(path);
    for (const radius of silhouette.ringRadii.slice(0, -1)) {
      const ellipse = svgElement("ellipse");
      setAttributes(ellipse, {
        cx: silhouette.bounds.x + silhouette.bounds.width / 2,
        cy: silhouette.bounds.y + silhouette.bounds.height / 2,
        rx: silhouette.bounds.width * radius / 2,
        ry: silhouette.bounds.height * radius / 2,
        ...styleAttributes({ ...style, fill: null }, markerPrefix),
        fill: "none",
        "pointer-events": "none"
      });
      group.append(ellipse);
    }
    return group;
  }

  const shape =
    silhouette.kind === "rectangle"
      ? svgElement("rect")
      : silhouette.kind === "ellipse"
        ? svgElement("ellipse")
        : silhouette.cornerRadius > 0
          ? svgElement("path")
          : svgElement("polygon");
  if (silhouette.kind === "rectangle") {
    setAttributes(shape, {
      x: silhouette.bounds.x,
      y: silhouette.bounds.y,
      width: silhouette.bounds.width,
      height: silhouette.bounds.height,
      rx: silhouette.radius
    });
  } else if (silhouette.kind === "ellipse") {
    setAttributes(shape, {
      cx: silhouette.bounds.x + silhouette.bounds.width / 2,
      cy: silhouette.bounds.y + silhouette.bounds.height / 2,
      rx: silhouette.bounds.width / 2,
      ry: silhouette.bounds.height / 2
    });
  } else if (silhouette.cornerRadius > 0) {
    setAttributes(shape, { d: roundedPolygonPath(silhouette.corners) });
  } else {
    setAttributes(shape, { points: pointsAttribute(silhouette.points) });
  }
  setAttributes(shape, {
    ...styleAttributes(style, markerPrefix),
    "pointer-events": "none"
  });
  return shape;
};

const cycleDom = (
  silhouette: Extract<BoundsShapeSilhouette, { readonly kind: "cycle" }>,
  style: ElementStyle,
  markerPrefix: string
): SVGGElement => {
  const group = svgElement("g");
  const attributes = {
    ...styleAttributes(
      {
        ...style,
        fill: null,
        markerStart: "none",
        markerEnd: "arrow"
      },
      markerPrefix
    ),
    fill: "none",
    "pointer-events": "none"
  };
  for (const arc of silhouette.arcs) {
    const path = svgElement("path");
    setAttributes(path, {
      d: boundsShapeArcPath(arc),
      ...attributes
    });
    group.append(path);
  }
  return group;
};

const axisDom = (
  silhouette: Extract<BoundsShapeSilhouette, { readonly kind: "axis" }>,
  style: ElementStyle,
  markerPrefix: string
): SVGGElement => {
  const group = svgElement("g");
  const horizontal = svgElement("line");
  const vertical = svgElement("line");
  const attributes = {
    ...styleAttributes(
      { ...style, markerEnd: "arrow", fill: null },
      markerPrefix
    ),
    fill: "none",
    "pointer-events": "none"
  };
  setAttributes(horizontal, {
    x1: silhouette.origin.x,
    y1: silhouette.origin.y,
    x2: silhouette.horizontalEnd.x,
    y2: silhouette.horizontalEnd.y,
    ...attributes
  });
  setAttributes(vertical, {
    x1: silhouette.origin.x,
    y1: silhouette.origin.y,
    x2: silhouette.verticalEnd.x,
    y2: silhouette.verticalEnd.y,
    ...attributes
  });
  group.append(horizontal, vertical);
  const tickAttributes = {
    ...styleAttributes(
      {
        ...style,
        markerStart: "none" as const,
        markerEnd: "none" as const,
        fill: null
      },
      markerPrefix
    ),
    fill: "none",
    "pointer-events": "none"
  };
  for (const tick of silhouette.ticks) {
    const line = svgElement("line");
    setAttributes(line, {
      x1: tick.start.x,
      y1: tick.start.y,
      x2: tick.end.x,
      y2: tick.end.y,
      ...tickAttributes
    });
    group.append(line);
  }
  return group;
};

const cylinderDom = (
  silhouette: Extract<BoundsShapeSilhouette, { readonly kind: "cylinder" }>,
  style: ElementStyle,
  markerPrefix: string
): SVGGElement => {
  const group = svgElement("g");
  const body = svgElement("path");
  const cap = svgElement("path");
  const attributes = {
    ...styleAttributes(style, markerPrefix),
    "pointer-events": "none"
  };
  setAttributes(body, {
    d: cylinderBodyPath(silhouette.bounds, silhouette.capHeight),
    ...attributes
  });
  setAttributes(cap, {
    d: cylinderCapPath(silhouette.bounds, silhouette.capHeight),
    ...attributes,
    fill: "none"
  });
  group.append(body, cap);
  const seamAttributes = {
    ...styleAttributes({ ...style, fill: null }, markerPrefix),
    fill: "none",
    "pointer-events": "none"
  };
  for (const seam of silhouette.seams) {
    const path = svgElement("path");
    setAttributes(path, {
      d: boundsShapeArcPath(seam),
      ...seamAttributes
    });
    group.append(path);
  }
  return group;
};

const dimensionDom = (
  element: DimensionElement,
  markerPrefix: string,
  includeLabel = true
): SVGGElement => {
  const group = svgElement("g");
  const points = dimensionDisplayPoints(element);
  const extensionStart = svgElement("line");
  const extensionEnd = svgElement("line");
  const measure = svgElement("line");
  const base = {
    stroke: resolvePaint(element.style.stroke, "screen"),
    "stroke-width": element.style.strokeWidth,
    opacity: element.style.opacity,
    "stroke-dasharray": dashAttribute(element.style.dash),
    "stroke-linecap": element.style.lineCap,
    "pointer-events": "none"
  };
  setAttributes(extensionStart, {
    x1: points.sourceStart.x,
    y1: points.sourceStart.y,
    x2: points.start.x,
    y2: points.start.y,
    ...base
  });
  setAttributes(extensionEnd, {
    x1: points.sourceEnd.x,
    y1: points.sourceEnd.y,
    x2: points.end.x,
    y2: points.end.y,
    ...base
  });
  setAttributes(measure, {
    x1: points.start.x,
    y1: points.start.y,
    x2: points.end.x,
    y2: points.end.y,
    ...base,
    "marker-start": `url(#${markerPrefix}-arrow)`,
    "marker-end": `url(#${markerPrefix}-arrow)`
  });
  group.append(extensionStart, extensionEnd, measure);
  if (includeLabel) {
    group.append(
      labelDom(
        dimensionDisplayLabel(element, points),
        midpoint(points.start, points.end),
        element.style
      )
    );
  }
  return group;
};

const angleDom = (
  element: AngleElement,
  includeLabel = true
): SVGGElement => {
  const group = svgElement("g");
  const display = angleDisplayGeometry(element);
  const firstRay = svgElement("line");
  const secondRay = svgElement("line");
  const arc = svgElement("path");
  const style = {
    stroke: resolvePaint(element.style.stroke, "screen"),
    "stroke-width": element.style.strokeWidth,
    opacity: element.style.opacity,
    "stroke-dasharray": dashAttribute(element.style.dash),
    "stroke-linecap": element.style.lineCap,
    "stroke-linejoin": element.style.lineJoin,
    fill: "none",
    "pointer-events": "none"
  };
  setAttributes(firstRay, {
    x1: display.vertex.x,
    y1: display.vertex.y,
    x2: display.start.x,
    y2: display.start.y,
    ...style
  });
  setAttributes(secondRay, {
    x1: display.vertex.x,
    y1: display.vertex.y,
    x2: display.end.x,
    y2: display.end.y,
    ...style
  });
  setAttributes(arc, {
    d: angleArcPath(display),
    ...style
  });
  group.append(firstRay, secondRay, arc);
  if (includeLabel) {
    group.append(
      labelDom(
        angleDisplayLabel(element, display),
        display.labelPoint,
        element.style
      )
    );
  }
  return group;
};

const labelledGroup = (
  shape: SVGElement,
  element: KnownDrawingElement
): SVGElement => {
  const placement = drawingLabelPlacement(element);
  if (placement === null || placement.text.length === 0) {
    return shape;
  }
  const group = svgElement("g");
  group.append(
    shape,
    labelDom(
      placement.text,
      placement.point,
      element.style
    )
  );
  return group;
};

const labelDom = (
  label: string,
  at: Point,
  style: ElementStyle
): SVGTextElement => {
  const text = svgElement("text");
  setAttributes(text, {
    x: at.x,
    y: at.y,
    fill: resolvePaint(style.stroke, "screen"),
    "font-size": style.fontSize,
    "font-family": style.fontFamily ?? "sans-serif",
    "text-anchor": "middle",
    "dominant-baseline": "central",
    "paint-order": "stroke",
    stroke: "var(--background-primary)",
    "stroke-width": labelHaloStrokeWidth(style),
    "stroke-linejoin": "round",
    "pointer-events": "none"
  });
  text.dataset.drawingLabel = "true";
  text.textContent = label;
  return text;
};

const ACCENT = "var(--interactive-accent)";
const HANDLE_FILL = "var(--background-primary)";
const CONTROL_RING = "var(--text-on-accent, #ffffff)";
const CONTROL_SHADOW = "drop-shadow(0 0 1px rgba(0, 0, 0, 0.35))";
const GUIDE_MUTED = "var(--text-faint)";

const renderAdorner = (
  adorner: Adorner,
  worldPerPixel: number
): SVGGElement => {
  const group = svgElement("g");
  group.dataset.selectionAdorner = adorner.kind;
  group.dataset.selectionChrome = "controls";
  if (adorner.kind === "bounds") {
    const anchor = svgElement("polygon");
    anchor.dataset.selectionAnchor = "true";
    setAttributes(anchor, {
      points: pointsAttribute(adorner.outline),
      fill: "transparent",
      stroke: "none",
      "pointer-events": "none"
    });
    group.append(anchor);
    appendAdornerVertices(group, adorner.vertices, worldPerPixel);
    return group;
  }

  for (const segment of adorner.outline) {
    if (segment.length < 2) {
      continue;
    }
    const anchor = svgElement("polyline");
    anchor.dataset.selectionAnchor = "true";
    setAttributes(anchor, {
      points: pointsAttribute(segment),
      fill: "none",
      stroke: "transparent",
      "stroke-width": 1,
      "pointer-events": "none"
    });
    group.append(anchor);
  }

  appendAdornerVertices(group, adorner.vertices, worldPerPixel);
  return group;
};

const appendAdornerVertices = (
  group: SVGGElement,
  vertices: Adorner["vertices"],
  worldPerPixel: number
): void => {
  for (const vertex of vertices) {
    const isControl = vertex.role === "control";
    const radius =
      (isControl
        ? ADORNER_SCREEN_METRICS.controlRadius
        : vertex.role === "subdivision"
          ? ADORNER_SCREEN_METRICS.subdivisionRadius
          : ADORNER_SCREEN_METRICS.vertexRadius) * worldPerPixel;
    const node = svgElement("circle");
    node.dataset.selectionVertex = vertex.id;
    node.dataset.selectionVertexRole = vertex.role;
    setAttributes(node, {
      cx: vertex.point.x,
      cy: vertex.point.y,
      r: radius,
      fill: isControl ? ACCENT : HANDLE_FILL,
      stroke: isControl ? CONTROL_RING : ACCENT,
      "stroke-width": 2,
      filter: isControl ? CONTROL_SHADOW : "",
      "vector-effect": "non-scaling-stroke",
      cursor: "grab",
      "pointer-events": "all"
    });
    group.append(node);
  }
};

const renderMarquee = (bounds: Rect): SVGRectElement => {
  const rectangle = svgElement("rect");
  setAttributes(rectangle, {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    fill: ACCENT,
    "fill-opacity": 0.08,
    stroke: ACCENT,
    "stroke-width": 1,
    "stroke-dasharray": "4 3",
    "vector-effect": "non-scaling-stroke",
    "pointer-events": "none"
  });
  return rectangle;
};

const renderContainerHighlight = (bounds: Rect): SVGRectElement => {
  const rectangle = svgElement("rect");
  setAttributes(rectangle, {
    x: bounds.x + 2,
    y: bounds.y + 2,
    width: Math.max(0, bounds.width - 4),
    height: Math.max(0, bounds.height - 4),
    rx: 7,
    fill: ACCENT,
    "fill-opacity": 0.06,
    stroke: ACCENT,
    "stroke-width": 2,
    "stroke-dasharray": "6 4",
    "vector-effect": "non-scaling-stroke",
    "pointer-events": "none"
  });
  rectangle.dataset.drawingContainerHighlight = "true";
  return rectangle;
};

const renderSnapGuide = (guide: SnapGuide): SVGLineElement => {
  const line = svgElement("line");
  line.dataset.snapGuide = guide.source;
  setAttributes(line, {
    x1: guide.from.x,
    y1: guide.from.y,
    x2: guide.to.x,
    y2: guide.to.y,
    stroke: guide.source === "alignment" ? ACCENT : GUIDE_MUTED,
    "stroke-width": guide.source === "alignment" ? 1.5 : 1,
    "stroke-dasharray": guide.source === "alignment" ? "4 3" : "2 4",
    opacity: guide.source === "alignment" ? 0.9 : 0.65,
    "vector-effect": "non-scaling-stroke",
    "pointer-events": "none"
  });
  return line;
};

const setAttributes = (
  element: Element,
  attributes: Readonly<Record<string, string | number>>
): void => {
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== "") {
      element.setAttribute(name, String(value));
    }
  }
};

const styleAttributes = (
  style: ElementStyle,
  markerPrefix: string
): Readonly<Record<string, string | number>> => ({
  stroke: resolvePaint(style.stroke, "screen"),
  "stroke-width": style.strokeWidth,
  fill:
    style.fill === null ? "none" : resolvePaint(style.fill, "screen", "fill"),
  opacity: style.opacity,
  "stroke-dasharray": dashAttribute(style.dash),
  "stroke-linecap": style.lineCap,
  "stroke-linejoin": style.lineJoin,
  "marker-start": markerAttribute(style.markerStart, markerPrefix),
  "marker-end": markerAttribute(style.markerEnd, markerPrefix)
});

const markerAttribute = (
  marker: ElementStyle["markerStart"],
  prefix: string
): string => (marker === "none" ? "" : `url(#${prefix}-${marker})`);

const dashAttribute = (dash: readonly number[]): string => dash.join(" ");

const pointsAttribute = (points: readonly Point[]): string =>
  points.map((point) => `${number(point.x)},${number(point.y)}`).join(" ");

const connectorPathData = (element: ConnectorElement): string => {
  const path = getConnectorPath(element);
  if (path.kind === "curve") {
    return cubicSegmentsPathData(path.segments);
  }
  const [start, ...remaining] = path.points;
  if (start === undefined) {
    return "";
  }
  return [
    `M ${number(start.x)} ${number(start.y)}`,
    ...remaining.map((point) => `L ${number(point.x)} ${number(point.y)}`)
  ].join(" ");
};

const cubicSegmentsPathData = (
  segments: readonly ConnectorCurveSegment[]
): string => {
  const first = segments[0];
  if (first === undefined) {
    return "";
  }
  return [
    `M ${number(first.start.x)} ${number(first.start.y)}`,
    ...segments.map(
      (segment) =>
        `C ${number(segment.control1.x)} ${number(segment.control1.y)} ${number(segment.control2.x)} ${number(segment.control2.y)} ${number(segment.end.x)} ${number(segment.end.y)}`
    )
  ].join(" ");
};

const roundedPolygonPath = (
  corners: Extract<
    BoundsShapeSilhouette,
    { readonly kind: "polygon" }
  >["corners"]
): string => {
  const first = corners[0];
  if (first === undefined) {
    return "";
  }
  return [
    `M ${number(first.exit.x)} ${number(first.exit.y)}`,
    ...corners.slice(1).flatMap((corner) => [
      `L ${number(corner.entry.x)} ${number(corner.entry.y)}`,
      `Q ${number(corner.vertex.x)} ${number(corner.vertex.y)} ${number(corner.exit.x)} ${number(corner.exit.y)}`
    ]),
    `L ${number(first.entry.x)} ${number(first.entry.y)}`,
    `Q ${number(first.vertex.x)} ${number(first.vertex.y)} ${number(first.exit.x)} ${number(first.exit.y)}`,
    "Z"
  ].join(" ");
};

const cylinderBodyPath = (bounds: Rect, capHeight: number): string => {
  const left = bounds.x;
  const right = bounds.x + bounds.width;
  const topCenter = bounds.y + capHeight / 2;
  const bottomCenter = bounds.y + bounds.height - capHeight / 2;
  const radiusX = bounds.width / 2;
  const radiusY = capHeight / 2;
  return [
    `M ${number(left)} ${number(topCenter)}`,
    `A ${number(radiusX)} ${number(radiusY)} 0 0 1 ${number(right)} ${number(topCenter)}`,
    `L ${number(right)} ${number(bottomCenter)}`,
    `A ${number(radiusX)} ${number(radiusY)} 0 0 1 ${number(left)} ${number(bottomCenter)}`,
    "Z"
  ].join(" ");
};

const ellipseRingPath = (bounds: Rect, innerRadius: number): string => {
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const radiusX = bounds.width / 2;
  const radiusY = bounds.height / 2;
  const innerX = radiusX * innerRadius;
  const innerY = radiusY * innerRadius;
  return [
    `M ${number(centerX + radiusX)} ${number(centerY)}`,
    `A ${number(radiusX)} ${number(radiusY)} 0 1 0 ${number(centerX - radiusX)} ${number(centerY)}`,
    `A ${number(radiusX)} ${number(radiusY)} 0 1 0 ${number(centerX + radiusX)} ${number(centerY)}`,
    `M ${number(centerX + innerX)} ${number(centerY)}`,
    `A ${number(innerX)} ${number(innerY)} 0 1 1 ${number(centerX - innerX)} ${number(centerY)}`,
    `A ${number(innerX)} ${number(innerY)} 0 1 1 ${number(centerX + innerX)} ${number(centerY)}`,
    "Z"
  ].join(" ");
};

const cylinderCapPath = (
  bounds: Rect,
  capHeight: number
): string => {
  const left = bounds.x;
  const right = bounds.x + bounds.width;
  const centerY = bounds.y + capHeight / 2;
  return [
    `M ${number(left)} ${number(centerY)}`,
    `A ${number(bounds.width / 2)} ${number(capHeight / 2)} 0 0 0 ${number(right)} ${number(centerY)}`
  ].join(" ");
};

const boundsShapeArcPath = (arc: BoundsShapeArc): string =>
  [
    `M ${number(arc.start.x)} ${number(arc.start.y)}`,
    `A ${number(arc.radiusX)} ${number(arc.radiusY)} 0 ${String(arc.largeArc)} ${String(arc.sweep)} ${number(arc.end.x)} ${number(arc.end.y)}`
  ].join(" ");

const midpoint = (start: Point, end: Point): Point => ({
  x: (start.x + end.x) / 2,
  y: (start.y + end.y) / 2
});

const fileLinkEndpoints = (
  first: Rect,
  second: Rect
): { readonly start: Point; readonly end: Point } | null => {
  const firstCenter = rectCenter(first);
  const secondCenter = rectCenter(second);
  if (
    firstCenter.x === secondCenter.x &&
    firstCenter.y === secondCenter.y
  ) {
    return null;
  }
  return {
    start: rectBoundaryToward(first, secondCenter),
    end: rectBoundaryToward(second, firstCenter)
  };
};

const sameFileLinks = (
  left: readonly CanvasFileLink[],
  right: readonly CanvasFileLink[]
): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  for (const [index, link] of left.entries()) {
    const peer = right[index];
    if (
      peer === undefined ||
      link.fromNode !== peer.fromNode ||
      link.toNode !== peer.toNode
    ) {
      return false;
    }
  }
  return true;
};

const rectBoundaryToward = (bounds: Rect, target: Point): Point => {
  const center = rectCenter(bounds);
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  const xScale = dx === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(0, bounds.width / 2) / Math.abs(dx);
  const yScale = dy === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(0, bounds.height / 2) / Math.abs(dy);
  const scale = Math.min(xScale, yScale);
  if (!Number.isFinite(scale)) {
    return center;
  }
  return {
    x: center.x + dx * scale,
    y: center.y + dy * scale
  };
};

const number = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

const expandRect = (bounds: Rect, outset: number): Rect => ({
  x: bounds.x - outset,
  y: bounds.y - outset,
  width: bounds.width + outset * 2,
  height: bounds.height + outset * 2
});

const rotatePointAround = (
  point: Point,
  center: Point,
  rotation: number
): Point => {
  if (rotation % 360 === 0) {
    return point;
  }
  const radians = (rotation * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const deltaX = point.x - center.x;
  const deltaY = point.y - center.y;
  return {
    x: center.x + deltaX * cosine - deltaY * sine,
    y: center.y + deltaX * sine + deltaY * cosine
  };
};

const rotateRectAround = (
  bounds: Rect,
  center: Point,
  rotation: number
): Rect => {
  if (rotation % 360 === 0) {
    return bounds;
  }
  return (
    rectFromPoints(
      [
        { x: bounds.x, y: bounds.y },
        { x: bounds.x + bounds.width, y: bounds.y },
        {
          x: bounds.x + bounds.width,
          y: bounds.y + bounds.height
        },
        { x: bounds.x, y: bounds.y + bounds.height }
      ].map((point) => rotatePointAround(point, center, rotation))
    ) ?? bounds
  );
};

const markerRadialOutset = (
  marker: ElementStyle["markerStart"],
  strokeWidth: number
): number => {
  if (marker === "arrow") {
    // marker viewport: 7x7 stroke widths; reference point: (9, 5) of 10x10.
    return Math.hypot(9 * 0.7, 5 * 0.7) * strokeWidth;
  }
  if (marker === "dot") {
    // The dot radius is 3.25 units in a 10-unit viewBox rendered at 5 sw.
    return 1.625 * strokeWidth;
  }
  return 0;
};

const pathStrokeOutset = (
  style: ElementStyle,
  joined: boolean
): number =>
  joined && style.lineJoin === "miter"
    ? style.strokeWidth * 4
    : style.strokeWidth / 2;

const normalizedDirection = (
  from: Point,
  to: Point
): Point | null => {
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;
  const length = Math.hypot(deltaX, deltaY);
  return length === 0
    ? null
    : { x: deltaX / length, y: deltaY / length };
};

const markerDirection = (
  points: readonly Point[],
  placement: "start" | "end"
): Point | null => {
  const endpoint =
    placement === "start" ? points[0] : points.at(-1);
  if (endpoint === undefined) {
    return null;
  }

  if (placement === "start") {
    for (let index = 1; index < points.length; index += 1) {
      const adjacent = points[index];
      if (adjacent !== undefined) {
        const direction = normalizedDirection(adjacent, endpoint);
        if (direction !== null) {
          return direction;
        }
      }
    }
    return null;
  }

  for (let index = points.length - 2; index >= 0; index -= 1) {
    const adjacent = points[index];
    if (adjacent !== undefined) {
      const direction = normalizedDirection(adjacent, endpoint);
      if (direction !== null) {
        return direction;
      }
    }
  }
  return null;
};

const markerPaintBounds = (
  point: Point,
  direction: Point | null,
  marker: ElementStyle["markerStart"],
  strokeWidth: number
): Rect | null => {
  if (marker === "none") {
    return null;
  }
  if (direction === null || marker === "dot") {
    const outset = markerRadialOutset(marker, strokeWidth);
    return expandRect({ x: point.x, y: point.y, width: 0, height: 0 }, outset);
  }

  const scale = strokeWidth * 0.7;
  const alongStart = -9 * scale;
  const alongEnd = scale;
  const across = 5 * scale;
  const normal = { x: -direction.y, y: direction.x };
  return rectFromPoints(
    [
      { along: alongStart, across: -across },
      { along: alongStart, across },
      { along: alongEnd, across: -across },
      { along: alongEnd, across }
    ].map(({ along, across: normalDistance }) => ({
      x:
        point.x +
        direction.x * along +
        normal.x * normalDistance,
      y:
        point.y +
        direction.y * along +
        normal.y * normalDistance
    }))
  );
};

interface PathPaintOptions {
  readonly joined?: boolean;
  readonly markerStart?: ElementStyle["markerStart"];
  readonly markerEnd?: ElementStyle["markerEnd"];
}

const pathPaintBounds = (
  points: readonly Point[],
  style: ElementStyle,
  options: PathPaintOptions = {}
): Rect | null => {
  const centerline = rectFromPoints(points);
  if (centerline === null) {
    return null;
  }
  const start = points[0];
  const end = points.at(-1);
  return unionRects([
    expandRect(
      centerline,
      pathStrokeOutset(style, options.joined ?? true)
    ),
    start === undefined
      ? null
      : markerPaintBounds(
          start,
          markerDirection(points, "start"),
          options.markerStart ?? style.markerStart,
          style.strokeWidth
        ),
    end === undefined
      ? null
      : markerPaintBounds(
          end,
          markerDirection(points, "end"),
          options.markerEnd ?? style.markerEnd,
          style.strokeWidth
        )
  ]);
};

const shapeExportBounds = (
  element: BoundsShapeElement
): Rect | null => {
  const geometry = element.geometry.bounds;
  const center = rectCenter(geometry);
  const silhouette = getBoundsShapeSilhouette(element);
  let paint: Rect | null;

  if (silhouette.kind === "axis") {
    paint = unionRects([
      pathPaintBounds(
        [silhouette.origin, silhouette.horizontalEnd],
        element.style,
        {
          joined: false,
          markerEnd: "arrow"
        }
      ),
      pathPaintBounds(
        [silhouette.origin, silhouette.verticalEnd],
        element.style,
        {
          joined: false,
          markerEnd: "arrow"
        }
      ),
      ...silhouette.ticks.map((tick) =>
        pathPaintBounds([tick.start, tick.end], element.style, {
          joined: false,
          markerStart: "none",
          markerEnd: "none"
        })
      )
    ]);
    if (paint !== null) {
      paint = rotateRectAround(
        paint,
        center,
        element.geometry.rotation
      );
    }
  } else if (silhouette.kind === "cycle") {
    paint = unionRects(
      silhouette.arcs.map((arc) =>
        pathPaintBounds(arc.points, element.style, {
          joined: false,
          markerStart: "none",
          markerEnd: "arrow"
        })
      )
    );
    if (paint !== null) {
      paint = rotateRectAround(
        paint,
        center,
        element.geometry.rotation
      );
    }
  } else if (silhouette.kind === "arc") {
    paint = unionRects(
      silhouette.arcs.map((arc) =>
        pathPaintBounds(arc.points, element.style, { joined: false })
      )
    );
    if (paint !== null) {
      paint = rotateRectAround(paint, center, element.geometry.rotation);
    }
  } else if (silhouette.kind === "wave" || silhouette.kind === "brace") {
    paint = pathPaintBounds(silhouette.points, element.style, {
      joined: false
    });
    if (paint !== null) {
      paint = rotateRectAround(paint, center, element.geometry.rotation);
    }
  } else {
    const rotatedGeometry =
      visualElementGeometryBounds(element) ?? geometry;
    const strokeOutset = pathStrokeOutset(
      element.style,
      silhouette.kind === "polygon" || silhouette.kind === "cylinder"
    );
    const markerOutset = Math.max(
      markerRadialOutset(
        element.style.markerStart,
        element.style.strokeWidth
      ),
      markerRadialOutset(
        element.style.markerEnd,
        element.style.strokeWidth
      )
    );
    paint = expandRect(
      rotatedGeometry,
      Math.max(strokeOutset, markerOutset)
    );
  }

  return unionRects([paint, visualElementLabelBounds(element)]);
};

const angleArcBounds = (
  display: ReturnType<typeof angleDisplayGeometry>
): Rect | null => {
  const startAngle = Math.atan2(
    display.arcStart.y - display.vertex.y,
    display.arcStart.x - display.vertex.x
  );
  const cardinalAngles = [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2];
  const onArc = (angle: number): boolean => {
    const distance =
      display.sweep === 1
        ? normalizePositiveRadians(angle - startAngle)
        : normalizePositiveRadians(startAngle - angle);
    return distance <= display.angleRadians + Number.EPSILON * 16;
  };
  const radius = Math.hypot(
    display.arcStart.x - display.vertex.x,
    display.arcStart.y - display.vertex.y
  );
  return rectFromPoints([
    display.arcStart,
    display.arcEnd,
    ...cardinalAngles.filter(onArc).map((angle) => ({
      x: display.vertex.x + Math.cos(angle) * radius,
      y: display.vertex.y + Math.sin(angle) * radius
    }))
  ]);
};

const normalizePositiveRadians = (value: number): number => {
  const fullTurn = Math.PI * 2;
  return ((value % fullTurn) + fullTurn) % fullTurn;
};

const exportElementBounds = (
  element: KnownDrawingElement
): Rect | null => {
  switch (element.type) {
    case "stroke":
      return unionRects([
        strokeOutlineBounds(element),
        visualElementLabelBounds(element)
      ]);
    case "shape": {
      if (element.shape !== "polyline") {
        return shapeExportBounds(element);
      }
      const first = element.geometry.points[0];
      const points =
        element.geometry.closed && first !== undefined
          ? [...element.geometry.points, first]
          : element.geometry.points;
      const paint = pathPaintBounds(points, element.style);
      if (element.label === undefined || element.label.length === 0) {
        return paint;
      }
      const interactionBounds = visualElementGeometryBounds(element);
      return unionRects([
        paint,
        labelPaintBounds(
          element.label,
          interactionBounds === null
            ? { x: 0, y: 0 }
            : rectCenter(interactionBounds),
          element.style
        )
      ]);
    }
    case "connector": {
      const points = connectorPathBoundsPoints(element);
      const paint = pathPaintBounds(points, element.style);
      if (element.label === undefined || element.label.length === 0) {
        return paint;
      }
      return unionRects([
        paint,
        labelPaintBounds(
          element.label,
          connectorPathMidpoint(element),
          element.style
        )
      ]);
    }
    case "dimension": {
      const points = dimensionDisplayPoints(element);
      return unionRects([
        pathPaintBounds(
          [points.sourceStart, points.start],
          element.style,
          {
            joined: false,
            markerStart: "none",
            markerEnd: "none"
          }
        ),
        pathPaintBounds(
          [points.sourceEnd, points.end],
          element.style,
          {
            joined: false,
            markerStart: "none",
            markerEnd: "none"
          }
        ),
        pathPaintBounds(
          [points.start, points.end],
          element.style,
          {
            joined: false,
            markerStart: "arrow",
            markerEnd: "arrow"
          }
        ),
        labelPaintBounds(
          dimensionDisplayLabel(element, points),
          midpoint(points.start, points.end),
          element.style
        )
      ]);
    }
    case "angle": {
      const display = angleDisplayGeometry(element);
      const centerline = unionRects([
        rectFromPoints([
          display.vertex,
          display.start,
          display.end
        ]),
        angleArcBounds(display)
      ]);
      return unionRects([
        centerline === null
          ? null
          : expandRect(centerline, element.style.strokeWidth / 2),
        labelPaintBounds(
          angleDisplayLabel(element, display),
          display.labelPoint,
          element.style
        )
      ]);
    }
    case "svg":
      return unionRects([
        visualElementGeometryBounds(element),
        visualElementLabelBounds(element)
      ]);
  }
};

/**
 * Deterministic, bounded SVG export. It serializes only the requested IDs and
 * world rectangle; callers cannot accidentally return an unbounded vault-wide
 * scene when a region was requested.
 */
export const renderDrawingToSvg = (
  document: DrawingDocument,
  options: SvgExportOptions = {}
): string => renderResolvedDrawingToSvg(document, options, null);

const renderResolvedDrawingToSvg = (
  document: DrawingDocument,
  options: SvgExportOptions,
  nativeBounds: ReadonlyMap<string, Rect> | null
): string => {
  const requestedIds =
    options.ids === undefined ? null : new Set(options.ids);
  const elements = document.elements
    .filter(isKnownDrawingElement)
    .filter((element) => requestedIds?.has(element.id) ?? true)
    .filter((element) => visibleExportBounds(element, nativeBounds) !== null)
    .filter((element) => {
      if (options.bounds === undefined) {
        return true;
      }
      const bounds = visibleExportBounds(element, nativeBounds);
      return bounds !== null && rectsIntersect(bounds, options.bounds);
    })
    .slice()
    .sort((left, right) => {
      if (left.plane !== right.plane) {
        return left.plane === "background" ? -1 : 1;
      }
      return left.zIndex - right.zIndex;
    });

  const contentBounds =
    options.bounds ??
    unionRects(
      elements.map((element) =>
        clippedElementBounds(exportElementBounds(element), element, nativeBounds)
      )
    ) ??
    DEFAULT_EXPORT_BOUNDS;
  const padding = options.padding ?? 16;
  const viewBox = {
    x: contentBounds.x - padding,
    y: contentBounds.y - padding,
    width: Math.max(1, contentBounds.width + padding * 2),
    height: Math.max(1, contentBounds.height + padding * 2)
  };
  const context: ExportContext = {
    markerPrefix: "canvas-drawing-export",
    // A label halo only reads as a halo against the surface it sits on.
    halo: options.background ?? "#ffffff"
  };
  const containerIds = [
    ...new Set(
      elements.flatMap((element) =>
        element.container === undefined ? [] : [element.container.id]
      )
    )
  ].sort();
  const clipIds = new Map(
    containerIds.map((id, index) => [
      id,
      `canvas-drawing-export-container-${String(index + 1)}`
    ])
  );
  const background = elements
    .filter((element) => element.plane === "background")
    .map((element) =>
      elementToSvgString(element, context, clipIds.get(element.container?.id ?? ""))
    )
    .join("");
  const foreground = elements
    .filter((element) => element.plane === "foreground")
    .map((element) =>
      elementToSvgString(element, context, clipIds.get(element.container?.id ?? ""))
    )
    .join("");
  const backgroundRect =
    options.background === undefined
      ? ""
      : `<rect x="${number(viewBox.x)}" y="${number(viewBox.y)}" width="${number(viewBox.width)}" height="${number(viewBox.height)}" fill="${escapeXml(options.background)}"/>`;

  return [
    `<svg xmlns="${SVG_NAMESPACE}" viewBox="${number(viewBox.x)} ${number(viewBox.y)} ${number(viewBox.width)} ${number(viewBox.height)}" width="${number(viewBox.width)}" height="${number(viewBox.height)}">`,
    markerDefinitionsString(context.markerPrefix),
    clipDefinitionsString(containerIds, clipIds, nativeBounds),
    backgroundRect,
    `<g data-plane="background">${background}</g>`,
    `<g data-plane="foreground">${foreground}</g>`,
    "</svg>"
  ].join("");
};

export const renderWorkspaceToSvg = (
  workspace: DrawingWorkspace,
  options: SvgExportOptions = {}
): string =>
  renderResolvedDrawingToSvg(
    resolveWorkspaceBindings(workspace),
    options,
    new Map(workspace.nativeNodes.map((node) => [node.id, node.bounds]))
  );

const visibleExportBounds = (
  element: KnownDrawingElement,
  nativeBounds: ReadonlyMap<string, Rect> | null
): Rect | null =>
  clippedElementBounds(visualElementBounds(element), element, nativeBounds);

const clippedElementBounds = (
  bounds: Rect | null,
  element: KnownDrawingElement,
  nativeBounds: ReadonlyMap<string, Rect> | null
): Rect | null => {
  if (bounds === null || element.container === undefined || nativeBounds === null) {
    return bounds;
  }
  const container = nativeBounds.get(element.container.id);
  return container === undefined ? null : intersectRects(bounds, container);
};

const intersectRects = (left: Rect, right: Rect): Rect | null => {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const maxX = Math.min(left.x + left.width, right.x + right.width);
  const maxY = Math.min(left.y + left.height, right.y + right.height);
  return maxX < x || maxY < y
    ? null
    : { x, y, width: maxX - x, height: maxY - y };
};

const clipDefinitionsString = (
  containerIds: readonly string[],
  clipIds: ReadonlyMap<string, string>,
  nativeBounds: ReadonlyMap<string, Rect> | null
): string => {
  if (nativeBounds === null || containerIds.length === 0) {
    return "";
  }
  const clips = containerIds.flatMap((id) => {
    const bounds = nativeBounds.get(id);
    const clipId = clipIds.get(id);
    return bounds === undefined || clipId === undefined
      ? []
      : [
          `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><rect x="${number(bounds.x)}" y="${number(bounds.y)}" width="${number(bounds.width)}" height="${number(bounds.height)}"/></clipPath>`
        ];
  });
  return clips.length === 0 ? "" : `<defs>${clips.join("")}</defs>`;
};

const markerDefinitionsString = (prefix: string): string =>
  `<defs><marker id="${prefix}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="strokeWidth">${ARROW_HEAD_MARKUP}</marker><marker id="${prefix}-dot" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto" markerUnits="strokeWidth"><circle cx="5" cy="5" r="3.25" fill="context-stroke"/></marker></defs>`;

interface ExportContext {
  readonly markerPrefix: string;
  readonly halo: string;
}

const elementToSvgString = (
  element: KnownDrawingElement,
  context: ExportContext,
  clipId?: string
): string => {
  const content = visibleElementString(element, context);
  const container =
    element.container === undefined || clipId === undefined
      ? ""
      : ` data-drawing-container="${escapeXml(element.container.id)}" clip-path="url(#${clipId})"`;
  return `<g data-drawing-id="${escapeXml(element.id)}" data-drawing-type="${element.type}"${container}>${content}</g>`;
};

const visibleElementString = (
  element: KnownDrawingElement,
  context: ExportContext
): string => {
  switch (element.type) {
    case "stroke":
      return labelledString(
        `<path d="${escapeXml(strokeToSvgPath(element))}" fill="${escapeXml(resolvePaint(element.style.stroke, "export"))}" stroke="none" opacity="${number(element.style.opacity)}"/>`,
        element,
        context
      );
    case "shape": {
      if (element.shape !== "polyline") {
        return boundsShapeString(element, context);
      }
      const tag = element.geometry.closed ? "polygon" : "polyline";
      return labelledString(
        `<${tag} points="${pointsAttribute(element.geometry.points)}"${styleString(element.style, context.markerPrefix)}/>`,
        element,
        context
      );
    }
    case "connector": {
      return labelledString(
        `<path d="${connectorPathData(element)}"${styleString(element.style, context.markerPrefix, "none")}/>`,
        element,
        context
      );
    }
    case "dimension":
      return dimensionString(element, context);
    case "angle":
      return angleString(element, context);
    case "svg":
      return labelledString(svgDrawingString(element), element, context);
  }
};

const svgDrawingString = (element: SvgElement): string => {
  const document = decodeSvgDocument(element.content);
  const source = namespaceSvgDocument(
    document,
    svgElementNamespace(element.id)
  );
  const bounds = element.geometry.bounds;
  const root = {
    ...source,
    attributes: {
      ...source.attributes,
      x: number(bounds.x),
      y: number(bounds.y),
      width: number(bounds.width),
      height: number(bounds.height),
      overflow: "hidden",
      "pointer-events": "none"
    }
  };
  const transform = rotationTransform(bounds, element.geometry.rotation);
  return `<g color="${escapeXml(resolvePaint(element.style.stroke, "export"))}" opacity="${number(element.style.opacity)}"${transform.length === 0 ? "" : ` transform="${transform}"`}>${serializeSvgNode(root)}</g>`;
};

const boundsShapeString = (
  element: BoundsShapeElement,
  context: ExportContext
): string => {
  const markerPrefix = context.markerPrefix;
  const bounds = element.geometry.bounds;
  const silhouette = getBoundsShapeSilhouette(element);
  let shape: string;
  if (silhouette.kind === "rectangle") {
    shape = `<rect x="${number(silhouette.bounds.x)}" y="${number(silhouette.bounds.y)}" width="${number(silhouette.bounds.width)}" height="${number(silhouette.bounds.height)}" rx="${number(silhouette.radius)}"${styleString(element.style, markerPrefix)}/>`;
  } else if (silhouette.kind === "ellipse") {
    shape =
      silhouette.ringRadii.length > 0
        ? `<g><path d="${ellipseRingPath(silhouette.bounds, silhouette.innerRadius)}" fill-rule="evenodd"${styleString(element.style, markerPrefix)}/>${silhouette.ringRadii.slice(0, -1).map((radius) => `<ellipse cx="${number(silhouette.bounds.x + silhouette.bounds.width / 2)}" cy="${number(silhouette.bounds.y + silhouette.bounds.height / 2)}" rx="${number(silhouette.bounds.width * radius / 2)}" ry="${number(silhouette.bounds.height * radius / 2)}"${styleString({ ...element.style, fill: null }, markerPrefix, "none")}/>`).join("")}</g>`
        : `<ellipse cx="${number(silhouette.bounds.x + silhouette.bounds.width / 2)}" cy="${number(silhouette.bounds.y + silhouette.bounds.height / 2)}" rx="${number(silhouette.bounds.width / 2)}" ry="${number(silhouette.bounds.height / 2)}"${styleString(element.style, markerPrefix)}/>`;
  } else if (silhouette.kind === "polygon") {
    shape =
      silhouette.cornerRadius > 0
        ? `<path d="${roundedPolygonPath(silhouette.corners)}"${styleString(element.style, markerPrefix)}/>`
        : `<polygon points="${pointsAttribute(silhouette.points)}"${styleString(element.style, markerPrefix)}/>`;
  } else if (silhouette.kind === "cylinder") {
    shape = `<g><path d="${cylinderBodyPath(silhouette.bounds, silhouette.capHeight)}"${styleString(element.style, markerPrefix)}/><path d="${cylinderCapPath(silhouette.bounds, silhouette.capHeight)}"${styleString({ ...element.style, fill: null }, markerPrefix)}/>${silhouette.seams.map((seam) => `<path d="${boundsShapeArcPath(seam)}"${styleString({ ...element.style, fill: null }, markerPrefix, "none")}/>`).join("")}</g>`;
  } else if (silhouette.kind === "cycle") {
    const cycleStyle: ElementStyle = {
      ...element.style,
      fill: null,
      markerStart: "none",
      markerEnd: "arrow"
    };
    shape = `<g>${silhouette.arcs.map((arc) => `<path d="${boundsShapeArcPath(arc)}"${styleString(cycleStyle, markerPrefix, "none")}/>`).join("")}</g>`;
  } else if (silhouette.kind === "axis") {
    const axisStyle: ElementStyle = {
      ...element.style,
      markerEnd: "arrow",
      fill: null
    };
    const tickStyle: ElementStyle = {
      ...axisStyle,
      markerStart: "none",
      markerEnd: "none"
    };
    shape = `<g><line x1="${number(silhouette.origin.x)}" y1="${number(silhouette.origin.y)}" x2="${number(silhouette.horizontalEnd.x)}" y2="${number(silhouette.horizontalEnd.y)}"${styleString(axisStyle, markerPrefix, "none")}/><line x1="${number(silhouette.origin.x)}" y1="${number(silhouette.origin.y)}" x2="${number(silhouette.verticalEnd.x)}" y2="${number(silhouette.verticalEnd.y)}"${styleString(axisStyle, markerPrefix, "none")}/>${silhouette.ticks.map((tick) => `<line x1="${number(tick.start.x)}" y1="${number(tick.start.y)}" x2="${number(tick.end.x)}" y2="${number(tick.end.y)}"${styleString(tickStyle, markerPrefix, "none")}/>`).join("")}</g>`;
  } else if (silhouette.kind === "arc") {
    shape = `<g>${silhouette.arcs.map((arc) => `<path d="${boundsShapeArcPath(arc)}"${styleString({ ...element.style, fill: null }, markerPrefix, "none")}/>`).join("")}</g>`;
  } else {
    shape = `<path d="${cubicSegmentsPathData(silhouette.segments)}"${styleString({ ...element.style, fill: null }, markerPrefix, "none")}/>`;
  }
  const placement = drawingLabelPlacement(element);
  const label =
    placement === null || placement.text.length === 0
      ? ""
      : labelString(
          placement.text,
          placement.point,
          element.style,
          context.halo
        );
  const transform =
    element.geometry.rotation === 0
      ? ""
      : ` transform="rotate(${number(element.geometry.rotation)} ${number(rectCenter(bounds).x)} ${number(rectCenter(bounds).y)})"`;
  return `<g${transform}>${shape}${label}</g>`;
};

const dimensionString = (
  element: DimensionElement,
  context: ExportContext
): string => {
  const markerPrefix = context.markerPrefix;
  const points = dimensionDisplayPoints(element);
  const base = ` stroke="${escapeXml(resolvePaint(element.style.stroke, "export"))}" stroke-width="${number(element.style.strokeWidth)}" opacity="${number(element.style.opacity)}"${element.style.dash.length === 0 ? "" : ` stroke-dasharray="${element.style.dash.map(number).join(" ")}"`} stroke-linecap="${element.style.lineCap}" fill="none"`;
  return `<g><line x1="${number(points.sourceStart.x)}" y1="${number(points.sourceStart.y)}" x2="${number(points.start.x)}" y2="${number(points.start.y)}"${base}/><line x1="${number(points.sourceEnd.x)}" y1="${number(points.sourceEnd.y)}" x2="${number(points.end.x)}" y2="${number(points.end.y)}"${base}/><line x1="${number(points.start.x)}" y1="${number(points.start.y)}" x2="${number(points.end.x)}" y2="${number(points.end.y)}"${base} marker-start="url(#${markerPrefix}-arrow)" marker-end="url(#${markerPrefix}-arrow)"/>${labelString(dimensionDisplayLabel(element, points), midpoint(points.start, points.end), element.style, context.halo)}</g>`;
};

const angleString = (
  element: AngleElement,
  context: ExportContext
): string => {
  const display = angleDisplayGeometry(element);
  const base = ` stroke="${escapeXml(resolvePaint(element.style.stroke, "export"))}" stroke-width="${number(element.style.strokeWidth)}" opacity="${number(element.style.opacity)}"${element.style.dash.length === 0 ? "" : ` stroke-dasharray="${element.style.dash.map(number).join(" ")}"`} stroke-linecap="${element.style.lineCap}" stroke-linejoin="${element.style.lineJoin}" fill="none"`;
  return `<g><line x1="${number(display.vertex.x)}" y1="${number(display.vertex.y)}" x2="${number(display.start.x)}" y2="${number(display.start.y)}"${base}/><line x1="${number(display.vertex.x)}" y1="${number(display.vertex.y)}" x2="${number(display.end.x)}" y2="${number(display.end.y)}"${base}/><path d="${angleArcPath(display)}"${base}/>${labelString(angleDisplayLabel(element, display), display.labelPoint, element.style, context.halo)}</g>`;
};

const labelledString = (
  shape: string,
  element: KnownDrawingElement,
  context: ExportContext
): string => {
  const placement = drawingLabelPlacement(element);
  if (placement === null || placement.text.length === 0) {
    return shape;
  }
  return `<g>${shape}${labelString(placement.text, placement.point, element.style, context.halo)}</g>`;
};

const labelString = (
  label: string,
  at: Point,
  style: ElementStyle,
  halo: string
): string =>
  `<text x="${number(at.x)}" y="${number(at.y)}" fill="${escapeXml(resolvePaint(style.stroke, "export"))}" font-size="${number(style.fontSize)}" font-family="${escapeXml(style.fontFamily ?? "sans-serif")}" text-anchor="middle" dominant-baseline="central" paint-order="stroke" stroke="${escapeXml(halo)}" stroke-width="${number(labelHaloStrokeWidth(style))}" stroke-linejoin="round">${escapeXml(label)}</text>`;

const styleString = (
  style: ElementStyle,
  markerPrefix: string,
  fill = style.fill ?? "none"
): string => {
  const dash =
    style.dash.length === 0
      ? ""
      : ` stroke-dasharray="${style.dash.map(number).join(" ")}"`;
  const markerStart =
    style.markerStart === "none"
      ? ""
      : ` marker-start="url(#${markerPrefix}-${style.markerStart})"`;
  const markerEnd =
    style.markerEnd === "none"
      ? ""
      : ` marker-end="url(#${markerPrefix}-${style.markerEnd})"`;
  const resolvedFill =
    fill === "none" ? "none" : resolvePaint(fill, "export", "fill");
  return ` stroke="${escapeXml(resolvePaint(style.stroke, "export"))}" stroke-width="${number(style.strokeWidth)}" fill="${escapeXml(resolvedFill)}" opacity="${number(style.opacity)}"${dash} stroke-linecap="${style.lineCap}" stroke-linejoin="${style.lineJoin}"${markerStart}${markerEnd}`;
};

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const angleArcPath = (
  display: ReturnType<typeof angleDisplayGeometry>
): string =>
  `M ${number(display.arcStart.x)} ${number(display.arcStart.y)} A ${number(
    Math.hypot(
      display.arcStart.x - display.vertex.x,
      display.arcStart.y - display.vertex.y
    )
  )} ${number(
    Math.hypot(
      display.arcStart.x - display.vertex.x,
      display.arcStart.y - display.vertex.y
    )
  )} 0 0 ${String(display.sweep)} ${number(display.arcEnd.x)} ${number(display.arcEnd.y)}`;
