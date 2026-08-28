import { SaxesParser, type SaxesTagPlain } from "saxes";

import { DrawingValidationError, type Rect } from "./geometry";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const MAX_SVG_SOURCE_LENGTH = 2_000_000;
const MAX_SVG_ELEMENTS = 10_000;
const MAX_SVG_DEPTH = 128;
const XML_ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u;
const NETWORK_VALUE = /(?:^|[\s('"=])(?:https?|file|ftp|blob):|\/\//iu;
const SCRIPT_VALUE = /javascript\s*:|data\s*:\s*text\/html|@import|expression\s*\(/iu;
const LOCAL_URL = /url\(\s*(['"]?)#([A-Za-z_][A-Za-z0-9_.:-]*)\1\s*\)/giu;
const SAFE_RASTER_DATA = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/iu;

/**
 * Declarative SVG is the vector language of one Drawing element. Chromium
 * owns its native SMIL timeline; scripts and external resources remain outside
 * that language.
 */
const SVG_ELEMENTS = new Set([
  "animate",
  "animateMotion",
  "animateTransform",
  "circle",
  "clipPath",
  "defs",
  "desc",
  "ellipse",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
  "filter",
  "g",
  "image",
  "line",
  "linearGradient",
  "marker",
  "mask",
  "mpath",
  "path",
  "pattern",
  "polygon",
  "polyline",
  "radialGradient",
  "rect",
  "stop",
  "set",
  "svg",
  "symbol",
  "text",
  "textPath",
  "title",
  "tspan",
  "use"
]);

const SVG_ANIMATION_ELEMENTS = new Set([
  "animate",
  "animateMotion",
  "animateTransform",
  "set"
]);
const MAX_SVG_ANIMATIONS = 512;
const CLOCK_VALUE = /^[+-]?(?:(?:\d+(?:\.\d+)?|\.\d+)(?:h|min|s|ms)?|(?:\d+:)?\d{2}:\d{2}(?:\.\d+)?)$/iu;
const SYNCBASE_VALUE = /^([A-Za-z_][A-Za-z0-9_.:-]*)\.(begin|end)(?:\s*([+-])\s*(.+))?$/u;
const UNSAFE_ANIMATED_ATTRIBUTES = new Set([
  "class",
  "cursor",
  "focusable",
  "href",
  "id",
  "pointer-events",
  "src",
  "style",
  "tabindex",
  "target",
  "xlink:href",
  "xmlns"
]);

export interface ParsedSvgText {
  readonly kind: "text";
  readonly value: string;
}

export interface ParsedSvgElement {
  readonly kind: "element";
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly ParsedSvgNode[];
}

export type ParsedSvgNode = ParsedSvgElement | ParsedSvgText;

export interface ParsedSvgDocument {
  readonly content: string;
  readonly root: ParsedSvgElement;
  readonly viewBox: Rect;
}

interface MutableSvgElement {
  readonly kind: "element";
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: ParsedSvgNode[];
}

const successfulDocuments = new Map<string, ParsedSvgDocument>();
let successfulSourceCharacters = 0;
const MAX_CACHED_SOURCE_CHARACTERS = 8_000_000;

/** Validates and canonicalizes one complete, declarative `<svg>` document. */
export function decodeSvgDocument(
  value: string,
  path = "svg.content"
): ParsedSvgDocument {
  const cached = successfulDocuments.get(value);
  if (cached !== undefined) {
    successfulDocuments.delete(value);
    successfulDocuments.set(value, cached);
    return cached;
  }
  if (value.length === 0) {
    throw new DrawingValidationError("expected an <svg> document", path);
  }
  if (value.length > MAX_SVG_SOURCE_LENGTH) {
    throw new DrawingValidationError(
      `SVG source exceeds ${String(MAX_SVG_SOURCE_LENGTH)} characters`,
      path
    );
  }

  const roots: ParsedSvgNode[] = [];
  const stack: MutableSvgElement[] = [];
  let elementCount = 0;
  const parser = new SaxesParser({ fragment: true, xmlns: false });
  parser.on("opentag", (tag) => {
    elementCount += 1;
    if (elementCount > MAX_SVG_ELEMENTS) {
      throw new DrawingValidationError(
        `SVG contains more than ${String(MAX_SVG_ELEMENTS)} elements`,
        path
      );
    }
    if (stack.length >= MAX_SVG_DEPTH) {
      throw new DrawingValidationError(
        `SVG nesting exceeds ${String(MAX_SVG_DEPTH)} levels`,
        path
      );
    }
    const element = svgElementFromTag(tag, path);
    const parent = stack.at(-1);
    if (parent === undefined) {
      roots.push(element);
    } else {
      parent.children.push(element);
    }
    stack.push(element);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  const appendText = (text: string): void => {
    if (text.length === 0) {
      return;
    }
    const parent = stack.at(-1);
    if (parent === undefined) {
      if (text.trim().length > 0) {
        roots.push({ kind: "text", value: text });
      }
      return;
    }
    parent.children.push({ kind: "text", value: text });
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);
  parser.on("doctype", () => {
    throw new DrawingValidationError("DOCTYPE is not supported", path);
  });
  parser.on("processinginstruction", () => {
    throw new DrawingValidationError(
      "processing instructions are not supported",
      path
    );
  });
  parser.on("error", (error) => {
    throw new DrawingValidationError(error.message, path);
  });

  try {
    parser.write(value).close();
  } catch (error) {
    if (error instanceof DrawingValidationError) {
      throw error;
    }
    throw new DrawingValidationError(
      error instanceof Error ? error.message : String(error),
      path
    );
  }

  const root = roots.length === 1 ? roots[0] : undefined;
  if (root === undefined || root.kind !== "element" || root.name !== "svg") {
    throw new DrawingValidationError(
      "expected exactly one <svg> root",
      path
    );
  }
  const normalizedRoot = normalizeRoot(root, path);
  assertAnimationBudget(normalizedRoot, path);
  assertLocalReferences(normalizedRoot, path);
  const content = serializeSvgNode(normalizedRoot);
  const document = {
    content,
    root: normalizedRoot,
    viewBox: parseViewBox(normalizedRoot.attributes.viewBox ?? "", path)
  } satisfies ParsedSvgDocument;
  rememberSuccessfulDocument(value, document);
  if (content !== value) {
    rememberSuccessfulDocument(content, document);
  }
  return document;
}

/**
 * Gives every definition a per-element identity before it enters the shared
 * Canvas SVG plane. Two imported gradients called `paint` therefore remain
 * two independent gradients.
 */
export function namespaceSvgDocument(
  document: ParsedSvgDocument,
  prefix: string
): ParsedSvgElement {
  const ids = new Map<string, string>();
  walkSvg(document.root, (element) => {
    const id = element.attributes.id;
    if (id !== undefined) {
      ids.set(id, `${prefix}-${String(ids.size + 1)}`);
    }
  });
  const clone = (node: ParsedSvgNode): ParsedSvgNode => {
    if (node.kind === "text") {
      return node;
    }
    const attributes = Object.fromEntries(
      Object.entries(node.attributes).map(([name, value]) => [
        name,
        namespaceAttribute(name, value, ids)
      ])
    );
    return {
      kind: "element",
      name: node.name,
      attributes,
      children: node.children.map(clone)
    };
  };
  return clone(document.root) as ParsedSvgElement;
}

export function serializeSvgNode(node: ParsedSvgNode): string {
  if (node.kind === "text") {
    return escapeXmlText(node.value);
  }
  const attributes = Object.entries(node.attributes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => ` ${name}="${escapeXmlAttribute(value)}"`)
    .join("");
  return `<${node.name}${attributes}>${node.children
    .map(serializeSvgNode)
    .join("")}</${node.name}>`;
}

function svgElementFromTag(
  tag: SaxesTagPlain,
  path: string
): MutableSvgElement {
  if (!SVG_ELEMENTS.has(tag.name)) {
    throw new DrawingValidationError(
      `SVG element <${tag.name}> is not supported`,
      path
    );
  }
  const attributes: Record<string, string> = {};
  for (const [sourceName, sourceValue] of Object.entries(tag.attributes)) {
    const name = normalizeAttributeName(sourceName, sourceValue, tag.name, path);
    if (name === null) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(attributes, name)) {
      throw new DrawingValidationError(
        `duplicate SVG attribute "${name}"`,
        path
      );
    }
    attributes[name] = normalizeAttributeValue(
      name,
      sourceValue,
      tag.name,
      path
    );
  }
  validateAnimationAttributes(tag.name, attributes, path);
  return { kind: "element", name: tag.name, attributes, children: [] };
}

function normalizeAttributeName(
  sourceName: string,
  value: string,
  elementName: string,
  path: string
): string | null {
  const lower = sourceName.toLowerCase();
  if (lower === "xmlns") {
    if (elementName !== "svg" || value !== SVG_NAMESPACE) {
      throw new DrawingValidationError("unexpected SVG namespace", path);
    }
    return null;
  }
  if (lower === "xmlns:xlink") {
    if (value !== XLINK_NAMESPACE) {
      throw new DrawingValidationError("unexpected xlink namespace", path);
    }
    return null;
  }
  if (lower.startsWith("on")) {
    throw new DrawingValidationError(
      `event attribute "${sourceName}" is not supported`,
      path
    );
  }
  if (lower === "style") {
    throw new DrawingValidationError(
      "inline CSS is not supported; use SVG presentation attributes",
      path
    );
  }
  if (
    lower === "pointer-events" ||
    lower === "cursor" ||
    lower === "tabindex" ||
    lower === "focusable"
  ) {
    throw new DrawingValidationError(
      `interactive SVG attribute "${sourceName}" is not supported`,
      path
    );
  }
  if (lower === "xlink:href") {
    return "href";
  }
  if (sourceName.includes(":") && lower !== "xml:space" && lower !== "xml:lang") {
    throw new DrawingValidationError(
      `SVG attribute namespace "${sourceName}" is not supported`,
      path
    );
  }
  return sourceName;
}

function normalizeAttributeValue(
  name: string,
  value: string,
  elementName: string,
  path: string
): string {
  if (SCRIPT_VALUE.test(value) || NETWORK_VALUE.test(value)) {
    throw new DrawingValidationError(
      `external or executable value in SVG attribute "${name}"`,
      path
    );
  }
  const lowerName = name.toLowerCase();
  if (lowerName === "href") {
    if (value.startsWith("#")) {
      const id = value.slice(1);
      if (!XML_ID.test(id)) {
        throw new DrawingValidationError("invalid local SVG reference", path);
      }
      return `#${id}`;
    }
    if (
      (elementName === "image" || elementName === "feImage") &&
      SAFE_RASTER_DATA.test(value)
    ) {
      return value.replace(/\s+/gu, "");
    }
    throw new DrawingValidationError(
      "SVG href must reference this element or an embedded raster image",
      path
    );
  }
  const withoutLocalUrls = value.replace(LOCAL_URL, "");
  if (/url\s*\(/iu.test(withoutLocalUrls)) {
    throw new DrawingValidationError(
      `SVG attribute "${name}" contains an external URL`,
      path
    );
  }
  return value;
}

function validateAnimationAttributes(
  elementName: string,
  attributes: Record<string, string>,
  path: string
): void {
  if (!SVG_ANIMATION_ELEMENTS.has(elementName)) {
    return;
  }

  const attributeName = attributes.attributeName;
  if (elementName === "animateMotion") {
    if (attributeName !== undefined) {
      throw new DrawingValidationError(
        "animateMotion owns motion and cannot target another attribute",
        path
      );
    }
  } else if (!isSafeAnimatedAttribute(attributeName)) {
    throw new DrawingValidationError(
      `SVG animation cannot target attribute "${attributeName ?? ""}"`,
      path
    );
  }

  for (const name of ["begin", "end"] as const) {
    const value = attributes[name];
    if (value !== undefined) {
      attributes[name] = normalizeTimingList(value, name === "end", path);
    }
  }
}

function isSafeAnimatedAttribute(value: string | undefined): boolean {
  if (value === undefined || !XML_ID.test(value)) {
    return false;
  }
  const lower = value.toLowerCase();
  return !lower.startsWith("on") && !UNSAFE_ANIMATED_ATTRIBUTES.has(lower);
}

function normalizeTimingList(
  value: string,
  allowIndefinite: boolean,
  path: string
): string {
  const entries = value.split(";").map((entry) => entry.trim());
  if (entries.length === 0 || entries.some((entry) => entry.length === 0)) {
    throw new DrawingValidationError("invalid SVG animation timing list", path);
  }
  return entries
    .map((entry) => {
      if (CLOCK_VALUE.test(entry)) {
        return entry;
      }
      if (entry === "indefinite" && allowIndefinite) {
        return entry;
      }
      const match = SYNCBASE_VALUE.exec(entry);
      const id = match?.[1];
      const phase = match?.[2];
      const sign = match?.[3];
      const offset = match?.[4]?.trim();
      if (
        id === undefined ||
        phase === undefined ||
        (offset !== undefined && !CLOCK_VALUE.test(offset))
      ) {
        throw new DrawingValidationError(
          "SVG animation timing must use a clock or local animation begin/end",
          path
        );
      }
      return `${id}.${phase}${
        offset === undefined ? "" : `${sign ?? "+"}${offset}`
      }`;
    })
    .join(";");
}

function assertAnimationBudget(
  root: ParsedSvgElement,
  path: string
): void {
  let animations = 0;
  const visit = (node: ParsedSvgNode): void => {
    if (node.kind === "text") {
      return;
    }
    if (SVG_ANIMATION_ELEMENTS.has(node.name)) {
      animations += 1;
      if (animations > MAX_SVG_ANIMATIONS) {
        throw new DrawingValidationError(
          `SVG contains more than ${String(MAX_SVG_ANIMATIONS)} animations`,
          path
        );
      }
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
}

function timingReferenceIds(value: string): readonly string[] {
  return value
    .split(";")
    .map((entry) => SYNCBASE_VALUE.exec(entry.trim())?.[1])
    .filter((id): id is string => id !== undefined);
}

function namespaceTimingReferences(
  value: string,
  ids: ReadonlyMap<string, string>
): string {
  return value
    .split(";")
    .map((entry) => {
      const normalized = entry.trim();
      const match = SYNCBASE_VALUE.exec(normalized);
      const id = match?.[1];
      if (id === undefined) {
        return normalized;
      }
      const namespaced = ids.get(id) ?? id;
      return normalized.replace(id, namespaced);
    })
    .join(";");
}

function normalizeRoot(
  root: ParsedSvgElement,
  path: string
): ParsedSvgElement {
  const attributes = { ...root.attributes };
  const viewBox = attributes.viewBox === undefined
    ? viewBoxFromDimensions(attributes, path)
    : parseViewBox(attributes.viewBox, path);
  delete attributes.x;
  delete attributes.y;
  delete attributes.width;
  delete attributes.height;
  delete attributes.overflow;
  attributes.xmlns = SVG_NAMESPACE;
  attributes.viewBox = [viewBox.x, viewBox.y, viewBox.width, viewBox.height]
    .map(formatNumber)
    .join(" ");
  return { ...root, attributes };
}

function viewBoxFromDimensions(
  attributes: Readonly<Record<string, string>>,
  path: string
): Rect {
  const width = parseSvgDimension(attributes.width, `${path}.width`);
  const height = parseSvgDimension(attributes.height, `${path}.height`);
  return { x: 0, y: 0, width, height };
}

function parseSvgDimension(value: string | undefined, path: string): number {
  const match = value?.trim().match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:px)?$/iu);
  const number = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isFinite(number) || number <= 0) {
    throw new DrawingValidationError(
      "SVG needs a positive viewBox or numeric width and height",
      path
    );
  }
  return number;
}

function parseViewBox(value: string, path: string): Rect {
  const values = value.trim().split(/[\s,]+/u).map(Number);
  if (
    values.length !== 4 ||
    values.some((entry) => !Number.isFinite(entry)) ||
    (values[2] ?? 0) <= 0 ||
    (values[3] ?? 0) <= 0
  ) {
    throw new DrawingValidationError(
      "viewBox must contain four finite numbers with positive width and height",
      `${path}.viewBox`
    );
  }
  return {
    x: values[0] ?? 0,
    y: values[1] ?? 0,
    width: values[2] ?? 0,
    height: values[3] ?? 0
  };
}

function assertLocalReferences(root: ParsedSvgElement, path: string): void {
  const ids = new Set<string>();
  walkSvg(root, (element) => {
    const id = element.attributes.id;
    if (id === undefined) {
      return;
    }
    if (!XML_ID.test(id)) {
      throw new DrawingValidationError(`invalid SVG id "${id}"`, path);
    }
    if (ids.has(id)) {
      throw new DrawingValidationError(`duplicate SVG id "${id}"`, path);
    }
    ids.add(id);
  });
  walkSvg(root, (element) => {
    for (const [name, value] of Object.entries(element.attributes)) {
      if (name.toLowerCase() === "href" && value.startsWith("#")) {
        assertReferenceExists(value.slice(1), ids, path);
      }
      for (const match of value.matchAll(LOCAL_URL)) {
        const id = match[2];
        if (id !== undefined) {
          assertReferenceExists(id, ids, path);
        }
      }
      if (name === "begin" || name === "end") {
        for (const id of timingReferenceIds(value)) {
          assertReferenceExists(id, ids, path);
        }
      }
    }
  });
}

function assertReferenceExists(
  id: string,
  ids: ReadonlySet<string>,
  path: string
): void {
  if (!ids.has(id)) {
    throw new DrawingValidationError(
      `SVG reference "#${id}" has no local target`,
      path
    );
  }
}

function namespaceAttribute(
  name: string,
  value: string,
  ids: ReadonlyMap<string, string>
): string {
  if (name === "id") {
    return ids.get(value) ?? value;
  }
  if (name.toLowerCase() === "href" && value.startsWith("#")) {
    return `#${ids.get(value.slice(1)) ?? value.slice(1)}`;
  }
  if (name === "begin" || name === "end") {
    return namespaceTimingReferences(value, ids);
  }
  const rewritten = value.replace(
    LOCAL_URL,
    (_match, quote: string, id: string) =>
      `url(${quote}#${ids.get(id) ?? id}${quote})`
  );
  if (name === "aria-labelledby" || name === "aria-describedby") {
    return rewritten
      .split(/\s+/u)
      .map((id) => ids.get(id) ?? id)
      .join(" ");
  }
  return rewritten;
}

function walkSvg(
  node: ParsedSvgNode,
  visit: (element: ParsedSvgElement) => void
): void {
  if (node.kind === "text") {
    return;
  }
  visit(node);
  for (const child of node.children) {
    walkSvg(child, visit);
  }
}

function rememberSuccessfulDocument(
  source: string,
  document: ParsedSvgDocument
): void {
  if (successfulDocuments.has(source)) {
    return;
  }
  successfulDocuments.set(source, document);
  successfulSourceCharacters += source.length;
  while (
    successfulSourceCharacters > MAX_CACHED_SOURCE_CHARACTERS &&
    successfulDocuments.size > 1
  ) {
    const oldest = successfulDocuments.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    successfulDocuments.delete(oldest);
    successfulSourceCharacters -= oldest.length;
  }
}

function formatNumber(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return Number(normalized.toFixed(6)).toString();
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replaceAll('"', "&quot;");
}
