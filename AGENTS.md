# Canvas Drawing development

Target Obsidian runtime: 1.12.7. Target Advanced Canvas host: 6.5.0.

Do not develop against the production vault. Use `Canvas Drawing Lab` until all
host, round-trip, history, and live gates pass.

Canonical commands:

```bash
pnpm check
pnpm dev:install
pnpm live:host
pnpm live:file
```

Only `src/host/advanced-canvas-host.ts` may depend on Advanced Canvas internals.
Human tools mutate drawing state through `applyTransaction`. Agents edit the
ordinary `.canvas` itself with `apply_patch`; the plugin must adopt each loaded
external file version as one native history snapshot and must not expose a
second Canvas agent API.

Free drawing elements live in `metadata.canvas-drawing`; elements owned by a
native card live in that node's `canvas-drawing` block and carry the same
explicit `container` ID. Preserve native JSON Canvas data and unknown fields.

Native Canvas edges remain semantic. Visual connectors live in the drawing
document. Creating a native edge is always an explicit operation.
Interactive web topology is the explicit `edge.canvas-web.routes` extension;
never infer ports or data direction from labels, arrows, sides or geometry.
