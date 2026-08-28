# iPad and Mac compute contract

The synced Obsidian vault owns notes, `.canvas`, `.ipynb`, web sources and
plugin settings on both devices. Canvas Drawing opens those same files and uses
the same `CanvasSession`, drawing document, native Canvas history and notebook
domain on iPad and Mac.

```text
iPad Obsidian                                      Mac Obsidian
---------------                                    ----------------
Pencil points       -- Canvas peer channel ------> transient SVG projection
Drawing previews    <----------------------------> transient SVG projection
Native card bounds  <----------------------------> native runtime projection
Camera + selection  <----------------------------> explicit Follow peer view
Finished action     <----------------------------> CanvasSession / CanvasHost
Complete .canvas    <--- durable file fallback --> vault.process + Canvas load
Codex UI            -- signed WebRTC RPC --------> authorized codex app-server
Jupyter UI          -- protocol tunnel ----------> loopback Jupyter + uv project
                     public descriptor <--------- synced plugin settings
                     private keys --------------> SecretStorage only
```

## Owners

| Concern | Owner | Observable contract |
|---|---|---|
| Plugin installation | Obsidian Community Plugin installer on each device | The executable `main.js` is materialized locally and becomes active at that device's plugin load or reload; a verified release update preserves `data.json`; vault sync carries workspace data and settings. |
| Vault convergence | Obsidian Sync or iCloud Drive | Both devices open one ordinary vault and eventually read the same file bytes. |
| Pencil stroke | `ToolSession` and `CanvasSession.applyTransaction` | Touch navigates native Canvas; Pencil commits one drawing transaction using real coalesced samples. |
| iPad history gesture | `TouchHistoryGesture` and `AdvancedCanvasHost.stepHistory` | A stationary two-finger tap/hold steps native Undo; three fingers step Redo. Moving chords remain Canvas pan/zoom and Pencil stays on its own pointer route. |
| Peer interaction transport | `CanvasPeerChannel` | One ordered WebRTC data channel decodes each bounded frame once, before it reaches ink, drawing, native or presence state. Replaceable previews yield under backpressure; completed actions are self-contained. |
| Peer interaction lifecycle | `CanvasPeerPublisher` and `CanvasPeerReceiver` | Sequence numbers reject stale preview frames. An active gesture refreshes its last projection before expiry; completion stops that heartbeat and removes the projection; a disconnected peer's projections still expire. Current presence is retried after reconnection. |
| Active Pencil projection | `CanvasInkPublisher`, `CanvasInkReceiver` and `SvgScene.setPeerPreview` | Each accepted pointer batch becomes a bounded snapshot or point delta. The other device paints it during contact without changing a file, selection or history. |
| Active drawing projection | `CanvasSession` preview and `SvgScene.setPeerPreview` | Shapes, connectors, measurements, move and resize use the same known elements that the local tool renders; the peer layer temporarily covers the persisted element and remains pointer-transparent. |
| Finished drawing action | `CanvasSession.acceptPeerTransaction` | The received semantic transaction enters the ordinary transaction, native history and immediate-save boundary exactly once. Freehand keeps its smaller self-contained finish frame instead of duplicating the transaction. |
| Active native-card projection | `AdvancedCanvasHost.setPeerNativePreview` | Only the private host adapter calls runtime `moveAndResize`; it remembers original bounds and suppresses preview-only native save/history events. |
| Finished native-card action | `AdvancedCanvasHost.commitPeerNativeBounds` | Original preview bounds are restored first, then final bounds merge into the current workspace as one native history snapshot and one immediate save. Unknown node fields remain host-owned. |
| Camera and selection | `CanvasHost` presentation methods plus local `Follow peer view` state | Presence is always published. Camera and selection are applied only while Follow is enabled on this device; applying peer presentation does not echo another presence frame or change `.canvas`. |
| Native persistence boundary | `AdvancedCanvasHost` and the existing Canvas view | A settled Pencil, drawing or native gesture and Undo/Redo call Canvas `requestSave(false)` and the view's `saveImmediately()`; one native history snapshot remains one file version. |
| Durable Canvas propagation | One `CanvasFileSynchronizer` per authenticated peer | Complete versions carry closed boards, unknown JSON fields and actions larger than the interaction bound. A peer accepts a version atomically only while its previous canonical-JSON revision is current. |
| Runtime discovery | `MacComputeHost` descriptor in plugin settings plus the iPad's local `SecretStorage` cache | The vault supplies the first valid Mac identity and endpoints. The iPad retains that public descriptor locally, so a later `data.json` race cannot erase a working bridge. |
| Device identity | P-256 key in Obsidian `SecretStorage` | Every offer and answer is signed; private keys remain in secure device storage. |
| Trust decision | Mac approval modal | A new iPad fingerprint receives executable access only after one explicit Mac approval. |
| Compute transport | ordered WebRTC data channel and `ComputeRpcPeer` | Requests, responses and events preserve order; large JSON payloads are chunked and reassembled. |
| Codex execution | Mac `CodexAppServerClient` | The iPad uses the same thread/turn contract while auth and the app-server process remain on Mac. |
| Jupyter execution | Mac server, environment manager and `MacJupyterProxy` | Managed Jupyter API paths and kernel sockets cross the channel; the token and Python process remain on Mac. |

## Connection lifecycle

```text
Mac starts plugin
  -> loads or creates its signing identity
  -> listens on a vault-derived stable local port
  -> publishes .local and active private IPv4 signaling endpoints
  -> writes its public identity and current endpoints to normal plugin settings

iPad starts plugin
  -> reads the descriptor already synced with the vault
  -> creates its own signing identity
  -> sends a signed WebRTC offer
  -> Mac shows the iPad name and key fingerprint once
  -> Mac returns a signed answer
  -> both sides reuse one authenticated peer connection
     |-- Canvas peer data channel
     `-- compute and durable file data channel
```

Canvas drawing and sandboxed web surfaces stay local on each device while the
Mac sleeps or the compute connection is recovering. The stable signaling port
survives a Mac plugin restart, and the iPad retains the last validated public
descriptor beside its private identity.

During contact, previews are only projections. A completed drawing action is
admitted by `CanvasSession`; completed native bounds are admitted by
`AdvancedCanvasHost`; each owner creates the ordinary history and save result.
The complete `.canvas` then provides durable convergence and preserves fields
the bounded interaction protocol does not interpret. Matching versions are
absorbed, while a real divergent version remains untouched and reports a
conflict. Only an active or newly opened Canvas is seeded from Obsidian's file
cache, so cloud-backed files elsewhere in the vault do not delay startup.

The Community release uses the standard three Obsidian files: `main.js`,
`manifest.json` and `styles.css`. Platform loading chooses adapters; Canvas,
agent, notebook and web domains remain one implementation.
