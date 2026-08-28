import canvasWebSchema from "../../schemas/canvas-web.schema.json";
import drawingDocumentSchema from "../../schemas/drawing-document.schema.json";

export const CANVAS_AGENT_CAPABILITY_VERSION = 4 as const;

/**
 * The agent-facing projection of capabilities already owned by Canvas,
 * DrawingDocument and canvas-web. Exact element validation stays in the two
 * imported canonical schemas; this envelope supplies construction semantics.
 */
export const CANVAS_AGENT_CAPABILITIES = Object.freeze({
  version: CANVAS_AGENT_CAPABILITY_VERSION,
  persistence: {
    document: "the active ordinary .canvas file",
    mutation: "one apply_patch call",
    history: "one externally loaded Canvas version and native Undo",
    preserveUnknownFields: true
  },
  nativeCanvas: {
    commonNodeFields: [
      "id",
      "type",
      "x",
      "y",
      "width",
      "height",
      "color",
      "styleAttributes"
    ],
    nodeKinds: {
      text: { contentField: "text", canHostCanvasWeb: true },
      file: { contentField: "file", canHostCanvasWeb: true },
      link: { contentField: "url", canHostCanvasWeb: false },
      group: {
        contentFields: ["label", "background", "backgroundStyle"],
        canHostCanvasWeb: false
      }
    },
    edge: {
      required: ["id", "fromNode", "toNode"],
      optional: [
        "fromSide",
        "fromEnd",
        "toSide",
        "toEnd",
        "label",
        "color",
        "canvas-web"
      ],
      sides: ["top", "right", "bottom", "left"],
      ends: ["none", "arrow"]
    },
    visualText: {
      owner: "ordinary native text node",
      content: "Obsidian Markdown and MathJax in node.text",
      presentation: { styleAttributes: { border: "invisible" } },
      behavior:
        "native edit, move, resize, selection, duplication, stacking and Undo",
      useFor:
        "standalone headings, captions, prose and formulas that remain directly editable"
    }
  },
  drawing: {
    logicalDocumentSchema: drawingDocumentSchema,
    storage: {
      free: "metadata.canvas-drawing",
      cardOwned: "node.canvas-drawing",
      cardOwnedRequiresMatchingOwnerAndContainerId: true
    },
    semanticDistinction: {
      connector: "visual drawing geometry",
      nativeEdge: "semantic relation between native cards"
    },
    groupInteraction: {
      storage: "the existing shared groupId on drawing elements",
      whole: "one click selects, moves and resizes every member as one composition",
      enter: "double-click or Enter focuses one member without changing groupId",
      exit: "Escape restores the complete group selection",
      directHit:
        "group members stay visibly hittable drawing geometry; geometry fully inside a native card belongs in that node.canvas-drawing block and moves with its native owner"
    },
    svg: {
      owner: "one drawing element with type svg",
      source:
        "content is one complete declarative <svg> document with a positive viewBox; use presentation attributes and native animate, animateTransform, animateMotion or set elements",
      geometry:
        "geometry.kind svg owns board bounds and rotation; the SVG viewBox owns internal coordinates",
      behavior:
        "one selectable, movable, resizable, rotatable, groupable, containable and exportable drawing with native Undo; its mounted animation timeline survives move and resize",
      useFor:
        "complex vector illustration, animated mechanism, custom icon, dense scientific geometry and typography that form one visual object",
      isolation:
        "local ids and url(#id) references are namespaced per drawing; raster images may be embedded as data URLs",
      timeline:
        "clock-based declarative visual animation runs directly in the SVG Drawing element; use local animation begin/end references",
      interactionOwner:
        "user input, mutable state, computation and JavaScript belong to canvas-web"
    }
  },
  canvasWeb: {
    extensionSchema: canvasWebSchema,
    creation: {
      selfContainedExample: {
        nodeKinds: ["text", "file"],
        sourceKind: "inline",
        fields: ["html", "css", "script", "language"],
        languages: ["javascript", "typescript"],
        presentations: {
          widget:
            "standalone control or visualization; unselected drag belongs to native Canvas and selection activates its controls",
          card: "document-like panel whose page surface is intentional"
        }
      },
      fileBackedSource: "use only source files that already exist in the vault",
      preferredForNewExamples:
        "inline HTML, CSS and JavaScript or TypeScript inside node.canvas-web.source"
    },
    runtime: {
      global: "canvasWeb",
      nodeId: "canvasWeb.nodeId: string",
      emit: "canvasWeb.emit(port: string, value: JsonValue): void",
      on:
        "canvasWeb.on(port: string, handler: (value: JsonValue, context: {edgeId: string, delivery: 'event' | 'state', source: {nodeId: string, port: string}}) => void): () => void",
      themeProperties: [
        "--background-primary",
        "--background-secondary",
        "--background-modifier-border",
        "--text-normal",
        "--text-muted",
        "--interactive-accent",
        "--interactive-accent-hover",
        "--font-interface",
        "--radius-s",
        "--radius-m"
      ],
      sandbox: {
        scripts: true,
        sameOrigin: false,
        node: false,
        obsidianApp: false,
        vaultApi: false
      }
    },
    routing: {
      owner: "native edge canvas-web.routes",
      deliveries: ["event", "state"],
      stateMeaning: "replay the latest value after mount or hot reload",
      eventMeaning: "deliver only the new occurrence"
    }
  },
  constructionChoice: {
    visual:
      "native visual text for prose or math; first-class svg for one complex vector object and its declarative timeline; one shared groupId for compositions of directly hittable Drawing elements",
    interactive:
      "one widget for each independently placed control, stateful computation or user-driven chart",
    semantic:
      "ordinary native nodes and explicit native edges"
  }
} as const);

export const CANVAS_AGENT_CAPABILITY_INSTRUCTIONS = [
  `<canvas-capability-contract version="${String(CANVAS_AGENT_CAPABILITY_VERSION)}">`,
  JSON.stringify(CANVAS_AGENT_CAPABILITIES),
  "</canvas-capability-contract>"
].join("\n");
