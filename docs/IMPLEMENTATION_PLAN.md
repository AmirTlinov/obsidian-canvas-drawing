# Canvas Drawing implementation map

The plugin extends one live Obsidian Canvas without replacing its camera,
selection, history or semantic edges. Human gestures use the revision-gated
`CanvasSession.applyTransaction` boundary. An agent changes the same `.canvas`
with `apply_patch`; Obsidian loads that file version and the host adds it to
native history once.

## Owners

| Capability | State owner | Runtime owner |
|---|---|---|
| Drawing shapes, ink, dimensions and free connectors | `DrawingDocument.elements` | `CanvasSession`, `ToolSession`, `SvgScene` |
| Static drawing composition | shared element `groupId` | `ToolSession` whole/member interaction |
| Standalone editable text and formulas | native text node `text` plus Advanced Canvas `styleAttributes.border` | Obsidian Markdown/MathJax and native Canvas node lifecycle |
| Native Canvas adaptation | JSON Canvas and Advanced Canvas | `AdvancedCanvasHost` only |
| Native navigation, cards, edges, resize and wheel/pinch | Obsidian Canvas runtime | Obsidian and Advanced Canvas |
| Jupyter research | `.ipynb` and kernel/session lifecycle | lazy `NotebookFeatureLoader`; local desktop host or authenticated Mac proxy on iPad |
| Interconnected web surfaces | `node.canvas-web`, `edge.canvas-web.routes` and optional vault source files | native content-node mounts plus one route broker per open Canvas |
| Workspace Codex conversations | ordered chat records plus fresh active note/file/graph/Canvas context | `WorkspaceAgentFeature`, `WorkspaceAgentSurface` and `CodexAppServerClient` |
| Agent writes | exact active text file or ordinary `.canvas` JSON | one `apply_patch` plus Obsidian file reload |
| Cross-device files | the ordinary vault | Obsidian Sync or iCloud Drive |
| Cross-device open Canvas | transient ink/drawing/native/presence frames plus completed semantic actions | dedicated `CanvasPeerChannel`; `CanvasSession` owns drawing commits, `AdvancedCanvasHost` owns native bounds, and Follow applies camera/selection locally |
| Cross-device durable Canvas | complete ordinary `.canvas` versions | `CanvasFileSynchronizer` fallback for closed boards, unknown fields and oversized actions, then Obsidian's ordinary file-load history lifecycle |
| Cross-device execution | Mac signing identity and approved iPad fingerprint | signed local signaling, WebRTC and explicit Codex/Jupyter RPC handlers |

`AdvancedCanvasHost` is the only module allowed to know private Advanced Canvas
objects. Features consume its stable projections and leases.

Platform adapters are selected during plugin startup. iPad and desktop register
the same Canvas, Codex, notebook and web views. Desktop adapters own Node,
Electron, Codex and Jupyter processes. The mobile adapter owns discovery and
transport while reusing the same product-facing contracts.

## Gates

```bash
pnpm check
pnpm dev:install
pnpm live:host
pnpm live:file
pnpm live:notebook
```

Development installation and live mutation are restricted to the vault named
`Canvas Drawing Lab`. Production installation remains a separate verified
release path and must not be used as a development target.
