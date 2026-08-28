# Canvas Drawing

Canvas Drawing gives ordinary Obsidian Canvas native drawing, sandboxed web
surfaces and reproducible Jupyter research. Its Codex chat follows the active
Obsidian note, file, graph, image or Canvas. Canvas keeps its own cards, edges,
camera, selection, history and file as the single board runtime.

Target runtime: Obsidian `1.12.7`, Advanced Canvas `6.5.0`, iPadOS and desktop.

## Install

Canvas Drawing requires [Advanced Canvas 6.5.0](https://obsidian.md/plugins?id=advanced-canvas).
Obsidian does not install plugin dependencies automatically, so install and
enable Advanced Canvas first.

Until Canvas Drawing reaches the Community directory:

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](https://github.com/AmirTlinov/obsidian-canvas-drawing/releases/latest).
2. Put the three files in `<vault>/.obsidian/plugins/canvas-drawing/`.
3. Enable **Canvas Drawing** in **Settings → Community plugins**.

Once the directory listing is live, search for **Canvas Drawing** in Community
plugins. If Advanced Canvas is absent or has another version, Canvas Drawing
leaves the board untouched and tells you which dependency to install.

## Access and privacy

Canvas Drawing has no analytics or telemetry. Its optional advanced features
cross these explicit local boundaries:

- **Codex:** on desktop the plugin starts your installed `codex app-server`
  process in the vault root. Codex uses your existing OpenAI sign-in and its own
  network connection. The plugin declines shell commands and file changes
  outside the active Obsidian file; the local Codex process still runs with the
  operating-system permissions of your account.
- **Jupyter:** the plugin discovers or starts an authenticated Jupyter Server
  bound to loopback only. You own `pyproject.toml`, `uv.lock` and `.venv`; the
  plugin never installs, removes or synchronizes Python packages. Connecting a
  notebook registers that ready `.venv` as a user-level Jupyter kernelspec.
- **Files outside the vault:** pasted and dropped chat images are copied to an
  operating-system temporary folder and removed when the plugin unloads. The
  plugin also reads the installed Codex/Jupyter executables and the user-level
  kernelspec location described above.
- **Local network:** the optional iPad bridge uses an approved, authenticated
  WebRTC connection to the Mac. Its public connection descriptor may sync with
  the vault; Codex credentials, Jupyter tokens and processes remain on the Mac.
- **Web surfaces:** interactive cards run in sandboxed iframes without
  same-origin, Node or Obsidian privileges. Their own HTML may still request a
  remote resource if its author puts that URL in the document.

## System shape

```text
One synced Obsidian vault
|
+-- iPad Obsidian
|   +-- ordinary Canvas + the same Canvas Drawing tools
|   +-- Pencil ink committed to the ordinary .canvas
|   +-- Codex chat
|   `-- Jupyter and web surfaces
+-- Mac Obsidian
|   +-- the same Canvas, drawing, Codex, Jupyter and web surfaces
|   `-- local Codex and Jupyter process owner
`-- trusted local peer connection
    |-- immediate Canvas interaction
    `-- authenticated compute; secrets and processes stay on Mac
```

Human drawing mutations use one `DrawingWorkspace` transaction and one native
Canvas history snapshot. Agents edit the same ordinary `.canvas` with
`apply_patch`; each externally loaded file version becomes one native history
snapshot and therefore yields to the usual Undo. `src/host/advanced-canvas-host.ts`
is the only adapter for private Advanced Canvas APIs.

Dragging one vault folder onto Canvas keeps Obsidian's native drop and file
cards, then places those cards in one ordinary Canvas group named after the
folder. The whole drop is one native history step, including an empty folder.

File cards can also show Obsidian's resolved internal links as faint dashed
lines behind the board. The `File links` button in the left rail remembers one
global visibility preference. Metadata Cache remains the source of link truth,
so edits and renames update the projection live while explicit Canvas edges
keep their semantic role and the `.canvas` document and Undo stay unchanged.

## Codex chat

Codex lives in one native right-sidebar leaf and follows the subject in the main
Obsidian workspace. A Markdown selection, current line and document; another
text file; the global or local graph; an image; or a Canvas selection becomes
the fresh context of the next message. Focusing the chat keeps the last content
leaf as the subject, so writing a prompt never makes the chat inspect itself.
`Open Codex chat` opens the same leaf from the command palette.

The header switches between independent conversations and `+` starts another
one. `/compact` compresses the active Codex thread while keeping the
conversation; `/clear` gives that chat a fresh thread and empty transcript.
Images can be chosen, pasted or dropped into the composer. User images and a
settled capture of the active view enter the turn as real `localImage` inputs,
so Codex can inspect the pixels the person is pointing at rather than guessing
from a filename.

Every turn also receives a versioned application context. Markdown contributes
the saved file, selection, cursor and current document. Graph contributes its
view state and visible topology. Canvas contributes its persisted JSON,
revision, viewport, exact native/drawing selection and a direct capture of the
live surface. This makes JSON the truth about Canvas geometry and pixels the
truth about clipping, overlap, spacing, labels and interactive controls.

Codex starts read-only and answers from the conclusion before unfolding the
mechanism. A clear request to edit the active text file or Canvas may propose
one `apply_patch`; the plugin approves only that exact subject while it still
owns the turn. A Canvas patch passes through the ordinary external-file reload,
becomes one native history snapshot and receives a second settled image in the
same turn. Selection, camera, resize and Cmd/Ctrl+Z remain native Obsidian
behavior.

The Canvas branch of the same contract exposes every supported stroke, marker,
shape, first-class SVG, connector, dimension and angle, including card-owned drawings. It also
exposes inline HTML/CSS and JavaScript or TypeScript web surfaces with explicit
native-edge routes. Standalone headings, captions and formulas remain ordinary
Obsidian text nodes; static compositions share one `groupId`; independently
interactive controls use `presentation: "widget"` while the native node keeps
movement, resize, stacking, semantic edges and Undo.

On desktop the feature discovers the locally installed `codex` executable from
`PATH`, the user's standard local bin, Homebrew or the desktop app bundle, then
uses `codex app-server` over stdio. On iPad the same chat contract calls that
already-authorized Mac process through the vault's trusted compute channel.
Codex auth remains on Mac, while plugin data stores only ordered chat titles,
thread IDs and the active chat ID.
See [`docs/contracts/agent.md`](docs/contracts/agent.md).

## Drawing

The iPad opens the ordinary Canvas with the same Canvas Drawing toolbar. Touch
remains with native Canvas navigation,
while Pencil and mouse enter the drawing tools. Real coalesced Pencil samples
form the saved stroke; predicted samples shorten the visible tip delay and are
discarded before the transaction is committed. Pen and Marker keep ownership
of the Pencil contact when it crosses an existing drawing, so repeated strokes
build hatching instead of selecting or moving the previous line.

On iPad the left rail uses the same raised control groups as Canvas. Choosing a
tool keeps its parameters folded; tapping that selected tool again toggles one
horizontal touch-sized strip. A stationary two-finger tap steps native Undo and
a three-finger tap steps Redo; holding the same chord repeats the action. Moving
fingers remain the ordinary Canvas pan and zoom gesture.

The left rail provides select, pen/marker, shapes, lines/connectors, dimensions
and scientific helpers. Drawing and native selection are exclusive: a drawing
click clears native selection, while a native card or edge clears drawings. A
blank-space marquee selects drawings only when it encloses no native card;
otherwise its result belongs to Obsidian. Native cards keep their own resize
behavior. Visual connectors
may bind to drawing elements or native cards; native Canvas edges remain the
semantic relationship owner.

Every form in the single `Shape` picker is parametric. The ordinary selection
frame still owns size and rotation, while accent handles edit the construction
of the selected form itself. Rectangles, diamonds, triangles and polygons have
real corner rounding; all three triangle points move independently; Polygon
changes side count as well as inset; Parallelogram slants on both axes; Ellipse
and Arc can carry many concentric rings; Cylinder gains internal cylindrical
levels; Cycle reverses direction; Axis has independent X/Y ends; and Brace is
vertical by default with adjustable depth, center, orientation and curly or
square silhouette. Exact properties exposes the same values through live
sliders; every numeric caption can also be dragged left or right (`Shift` is
faster, `Alt` is finer), while clicking the input still allows an exact typed
value. A continuous gesture previews immediately but adds only one Canvas
history entry when it ends.

Rectangle is the only rectangular creation tool: its corner point spans the
whole range from sharp to fully rounded, so a second rounded preset would only
duplicate the same form.

Transform keeps X/Y/W/H/rotation in one compact row. Wave uses a repeat stepper and a live base Phase slider, then
offers the nested `1/2`, `1/4` and `1/8` levels through one compact selector.
The shared Strength and Shift sliders edit the selected level, so
each smaller wave can have its own amplitude and move independently along the
larger period without turning the panel into a mixer. Three direct points stay
on the visible waveform: drag one vertically for strength or horizontally for
shift. Brace switches between a recognisable curly brace and a square bracket
without introducing a separate tool.

Dropping an unbound drawing element into a native card makes it a real child of
that card rather than an overlapping object. The child moves, clips, saves,
undoes, copies and duplicates with its card, remains directly selectable over
the card content, and detaches again by an ordinary drag outside. Drawing
selections also participate in the expected Canvas vocabulary: Ctrl/Option-drag,
copy/cut/paste, Cmd/Ctrl+D, arrows, Delete, Escape and Select All.

A selected straight line begins with one curve handle at `1/2`. Moving it
reveals `1/4` and `3/4`; refining either interval reveals its `1/8` handles and
continues recursively. Each refinement is smooth and local, so lines and
arrows can be shaped into waves without converting them to freehand paths.

Drawing groups use their existing shared `groupId` as one direct-manipulation
unit. A click selects the complete composition for movement, resize, duplicate
and Undo. Double-click or Enter focuses one member in place; Escape restores the
whole group selection.

A complex illustration or visual animation can be one ordinary `type: "svg"` drawing.
Its complete declarative `<svg>` source owns the internal vector picture while
the usual drawing bounds and rotation own its place on the board. The result
moves, resizes, groups, enters cards, exports and undoes like every other
drawing. Local definitions and animation timelines are isolated per element.
Native declarative SVG animation runs directly on the board; user input,
mutable state, computation and JavaScript belong to sandboxed `canvas-web`. A person can copy SVG markup and
run `Insert SVG from clipboard`; Codex writes exactly the same schema into the
ordinary `.canvas`.

Contracts:

- [`docs/contracts/drawing-format.md`](docs/contracts/drawing-format.md)
- [`docs/contracts/host.md`](docs/contracts/host.md)
- [`docs/contracts/web-embed.md`](docs/contracts/web-embed.md)

## Interactive web cards

A native text card can carry a compact inline `canvas-web` declaration. A
native file card can point to an `.html` owner and declare separate CSS plus a
JavaScript or TypeScript entry. Native edges can explicitly route JSON between
the surfaces' named ports, including reverse routes, fan-out, transient events
and state that survives a surface hot reload. File-backed CSS keeps its own
relative URL base, and live surfaces follow Obsidian theme changes without
losing their DOM state. The plugin reads the sources into
`sandbox="allow-scripts"` iframes without `allow-same-origin`, Node or Obsidian
APIs. Selecting a card enters its controls; deselecting returns pointer input
to Canvas. Move, resize, visible semantic topology, duplication and history
remain native Canvas behavior. See the web contract for the node, edge and
runtime forms.

## Jupyter research

Notebook cards are backed by real `.ipynb` files and one Jupyter session.
The notebook surface exposes narrative, code, outputs, provenance and trust.
The Python environment belongs to the user: from the research folder, prepare
`pyproject.toml`, `uv.lock` and `.venv` with `ipykernel` and `ipywidgets`, then
choose **Notebook: Connect Python environment**. Canvas Drawing only validates
the files, registers the ready kernel and records the lock hash; package
changes stay in the user's terminal or chosen environment manager. Jupyter,
Yjs, Lumino, ipywidgets and Plotly load only when an `.ipynb` view, notebook
card or notebook command actually needs them; one process-stable
development sidecar supplies that runtime across desktop plugin reloads; the
Community build carries the same lazy module inside `main.js`. On iPad Jupyter's
HTTP and kernel WebSocket protocols travel through the trusted Mac channel, so
the server token and Python environment stay on the Mac. See
[`docs/contracts/notebook.md`](docs/contracts/notebook.md).

One possible user-run setup is:

```bash
uv init                       # only when the folder has no pyproject.toml
uv add ipykernel ipywidgets
uv sync --locked
uv tool install jupyter       # only when `jupyter` is not already on PATH
```

These commands are documentation, not plugin behavior.

## iPad and Mac

The vault itself is unified by Obsidian Sync or an iCloud Drive vault. Canvas
Drawing keeps the ordinary `.canvas` as the one board owner. One dedicated,
ordered WebRTC peer channel projects coalesced Pencil points, active drawing
gestures, native card bounds, camera and selection. These projections are
pointer-transparent and create neither history nor autosave work on the other
device. A finished drawing action returns to `CanvasSession`; finished native
card bounds return to `AdvancedCanvasHost`; those existing owners create one
ordinary Canvas history snapshot and immediate save. Freehand keeps its compact
point-delta form, so Apple Pencil latency and traffic stay as small as before.

`Follow peer view` is an explicit local toggle in the drawing rail. Content is
always synchronized, while camera and selection follow only on a device where
that toggle is active. Applied peer presentation is suppressed at the host
boundary, so two devices cannot bounce the same camera or selection event back
and forth. The complete `.canvas` channel remains the durable fallback for
closed boards, unknown JSON fields and actions larger than the bounded peer
channel. Its revision is derived from canonical JSON, so whitespace and object
key order cannot create a false conflict; cloud sync remains the durable vault
convergence path.
Obsidian's Community Plugin installer materializes `main.js` on each device,
and that device activates it at plugin load or reload; the shared vault then
carries documents, settings and the public runtime descriptor. The plugin
publishes the Mac's public local runtime descriptor in its normal synced settings. An iPad
discovers it automatically, asks the Mac owner for approval once, then reuses an
encrypted WebRTC peer connection for Canvas interaction, durable versions,
Codex and Jupyter.
After first discovery, the iPad retains that validated public descriptor
locally, so a racing settings copy cannot erase an otherwise healthy bridge.
The iPad keeps this channel connected while the vault is open and retries after
a temporary Mac or network interruption. Local Canvas, Pencil and web work
continue directly on iPad throughout that connection lifecycle. See
[`docs/contracts/compute.md`](docs/contracts/compute.md).

## Development

```bash
pnpm install
pnpm check
pnpm dev:install
```

`pnpm dev:install` is restricted to the vault named `Canvas Drawing Lab`. Set
`CANVAS_DRAWING_DEV_VAULT` when that vault is outside the default Obsidian
folder. It links this checkout, verifies Advanced Canvas `6.5.0`, enables the
required plugins and creates non-overwriting research fixtures. When Advanced
Canvas is not already installed in the lab, point
`ADVANCED_CANVAS_PLUGIN_DIR` to an existing `6.5.0` plugin directory.

Live gates:

```bash
pnpm live:host
pnpm live:file
pnpm live:human
pnpm live:notebook
pnpm live:web
```

Keep the Lab vault open in Obsidian and continue working in another window.
Live gates drive the Lab renderer through CDP without launching, activating or
focusing Obsidian. They temporarily keep that background renderer unthrottled,
restore its prior state afterward and fail if the Lab window receives focus.

## Build and release

```bash
pnpm build
pnpm package
```

The Community plugin archive contains exactly `main.js`, `manifest.json` and
`styles.css`. Production output is minified, `main.js` is capped at 8.5 MB and includes the lazy mobile notebook
runtime. Development builds also produce `notebook-vendor.cjs` so repeated
desktop reloads reuse one Jupyter/Yjs constructor universe. The Community
archive remains the standard three files above.
Production installation uses a verified archive and is intentionally separate
from the Lab workflow.

GitHub Actions runs type checks, both project and official Obsidian lint,
tests, the production build, the mobile entry check and release-contract
verification. A version tag must exactly equal `manifest.json`; after the gates
pass, the workflow attests and publishes the three Community assets.
