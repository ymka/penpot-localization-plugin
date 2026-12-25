# Penpot Plugin API notes

Documented Penpot Plugin API contracts, observed host constraints, and upstream sources used by this plugin. Recheck the relevant official sources when changing host integrations.

## Contracts and constraints

| Surface | Contract and integration constraint |
| --- | --- |
| Adapter loading | Penpot's sandbox evaluates the manifest entry as a classic script (`compartment.evaluate(plugin.code)`). `scripts/build_plugin.py` concatenates `src/` into one classic script at `plugin/plugin.js`. In live Penpot 2.20.1, `TextEncoder`, `TextDecoder`, `setTimeout`, `clearTimeout`, and `Intl` were present in the SES `Compartment`, while `URL` was `undefined`. Keep `src/` free of `URL`/`URLSearchParams`, and retain the pure-JS UTF-8 byte-length fallback in `src/translation-validation.js` when `typeof TextEncoder !== "function"` (or construction fails). |
| Manifest | Relative runtime assets require numeric schema `version: 2`. Penpot resolves `code` and `icon` relative to the served `manifest.json`, supporting both root serving and static subpaths. Plugin Manager recommends a square icon (`56×56`+ px, scaled automatically) while the Plugin Hub submission requires a `400×400` px PNG/JPG; shipping a `400×400` `plugin/icon.png` next to `manifest.json` satisfies both. |
| `penpot.ui.open(name, url, options)` | Opens `index.html` (or `index.html?theme=<light|dark>` when `penpot.theme` is valid) inside an iframe; `index.html` loads sibling `./ui.css` and `./ui.js` via relative URLs so all UI assets resolve cleanly under static subpaths even with query parameters. |
| `penpot.theme` & `themechange` | In Penpot 2.19.3, `penpot.theme` and the `themechange` event resolve the user's profile theme (`"system"`, `"default"`, `"light"`, `"dark"`) to `"light"` or `"dark"` with no extra manifest permission required. The adapter validates values to `"light"`/`"dark"`, passes the initial theme via `?theme=` and startup `saved-import-result`, and forwards live `themechange` events as `{ type: "theme-changed", theme }`. `plugin/ui.css` uses standard CSS custom properties with `@media (prefers-color-scheme: dark)` fallback and explicit `:root[data-theme="light"|"dark"]` overrides so older browsers without CSS `light-dark()` retain contrast. |
| `ui.onMessage`, `ui.sendMessage` | Delivers plain payloads directly. Context, storage, status, apply, direction-switch, and restore exchanges use plugin-defined positive numeric request IDs echoed on replies. The startup `saved-import-request` (`load`) and its reply carry `protocolVersion` so mismatched cached UI and adapter bundles fail cleanly before mutating any design. |
| UI `parent.postMessage` | Official examples send plain payloads with target origin `"*"` because the UI does not know the embedding Penpot origin statically (never infer it from the static asset origin). This plugin rejects standalone top-level execution (`window.parent === window`), uses `"*"` only for the initial non-sensitive bootstrap `saved-import-request` (`load`), validates and pins `parentOrigin` from the first accepted `window.parent` reply (`https:` origins, plus loopback `http://localhost`, `http://127.0.0.1`, and `http://[::1]` for local Penpot development; rejecting `"null"` and non-canonical/untrusted origins), rejects subsequent messages whose `event.origin !== parentOrigin`, and sends all post-bootstrap `parent.postMessage` calls (including `save` and `apply-language`) strictly to the pinned `parentOrigin`. |
| Framing and CSP | `plugin/index.html` sets `<meta name="referrer" content="no-referrer">` and a strict document `<meta>` CSP (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`), with styles extracted into `./ui.css` so `'unsafe-inline'` is not needed. Because browsers ignore `frame-ancestors` in `<meta>` elements, Penpot Cloud deployments should send the HTTP `Content-Security-Policy` header with `frame-ancestors https://design.penpot.app;` (or explicitly enumerate trusted self-hosted HTTPS Penpot origins) alongside `Access-Control-Allow-Origin`, `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, HSTS, and cache revalidation headers. |
| Page direction and events | `Page` has no direction attribute; page direction state is stored in page plugin data (`localization.page-direction.v1`). `pagechange`, `filechange`, and `contentsave` require `content:read`. |
| Browser file import | `File` inherits `Blob.arrayBuffer()` for raw bytes. Check byte length before decoding with `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` so malformed UTF-8 throws instead of substituting characters. |
| `currentPage`, `currentFile` | Nullable proxies; always guard against no open file/page and capture plain IDs before async reads or mutations. |
| `File.id` | Read-only unique design-file identifier (there is no project-folder ID). Used to scope saved imports in `penpot.localStorage`. |
| `penpot.localStorage` | Plugin-owned browser storage (`getItem`, `setItem`, `removeItem`, `getKeys`), requiring `allow:localstorage`. Isolated from other plugins but inspectable via browser developer tools. Store compact single-encoded JSON strings (`version: 2`), validate on load/save, treat null/undefined/empty as missing, enforce a cross-file LRU budget across `localization.saved-import.v1:*` via `getKeys()`, and catch quota/permission errors. |
| `File.pages` & `penpot.openPage` | Penpot 2.19.3 rejects text direction, alignment, geometry, and shape plugin-data writes on inactive pages. File-wide mutations await `penpot.openPage(pageId)` (`content:read`) and recheck captured file and active page before writes (including page plugin-data writes). |
| `Page.id`, `findShapes`, `getShapeById` | `findShapes({type: 'text'})` returns matching Shape proxies; criteria are optional, so `findShapes()` scans all shapes for durable recovery metadata. `getShapeById(id)` returns a shape or `null`. |
| `Text.characters` & mixed styles | `characters` is a writable whole-text string. In live Penpot 2.20.1, assigning an empty string (`""`) throws `[PENPOT PLUGIN] Value not valid: . Code: :characters`, while a single space (`" "`) is accepted; empty translation values therefore write `" "` and report a warning listing the affected keys so matching layers stay clearable and recoverable. Aggregate font, spacing, transform, decoration, direction, alignment, and fill properties report `"mixed"` when multiple values apply. `TextRange.characters` is read-only, so rich-text layers are skipped before whole-text writes. |
| `Text.direction` & `Text.align` | `direction` is `"ltr"`, `"rtl"`, `"mixed"`, or `null`; `align` is physical `"left"`, `"right"`, `"center"`, `"justify"`, `"mixed"`, or `null` (no logical `start`/`end`). In Penpot 2.19.3, setters require strings, so layers with an unset (`null`) direction skip direction styling to remain recoverable. |
| `getPluginData`, `setPluginData` | Store plugin-owned strings on Page and Shape proxies. No delete method is documented, so baseline-state records remain on shapes. Require readback verification on both pending and confirmed writes; skip unreadable records rather than overwriting them. |
| Shape geometry & constraints | `x` and `constraintsHorizontal` are writable; `width`, `parent`, and `parentX` are read-only. Mirroring stores parent-relative offsets and writes absolute `Shape.x` using the parent's updated position. |
| `Board.flex` & `Board.grid` | Read-only references to writable layout objects. Flex `alignItems` and `justifyContent` are optional in practice; plan only present validated values, require nonnegative padding, and isolate per-property failures. In live Penpot 2.20.1, `flex.dir = "row-reverse"` reverses child order while keeping `justifyContent: "start"` anchored to the physical left edge, so row flex mirroring also swaps `justifyContent` (`"start"` ↔ `"end"`, preserving `"center"`, `"stretch"`, and `"space-*"`). `GridLayout` has no horizontal reverse direction, so internal grid subtrees are skipped while outer placement inside a supported parent mirrors. |
| Component predicates | `ShapeBase.isComponentInstance()` returns `true` for both main and copy instances; `isComponentMainInstance()` identifies main components (and their descendants), while `isComponentCopyInstance()` identifies copies. The plugin skips `isComponentMainInstance()` completely across text apply, direction switching, direction inference, and layout mirroring so masters stay unmodified; component copy instances inside supported parents mirror outer placement while skipping internal subtrees. Verified live in Penpot 2.20.1 that `x`, `constraintsHorizontal`, `layoutChild` (`alignSelf`, `leftMargin`, `rightMargin`), and `setPluginData` (`localization.rtl.v1`) all succeed with exact readback on component copy roots during RTL mirroring, LTR reversal, and Restore while main components remain unmodified. |
| `layoutChild` | Read-only reference exposing `absolute`, `alignSelf` (`start`/`end`/`center`/`auto`/`stretch`), and side margins (numbers). Reflect `x` only for plain-layout children or flex children with `absolute: true`. |
| `Text.growType` | `fixed`, `auto-width`, or `auto-height`; leaving it untouched does not prevent layout reflow. |
| History | `undoBlockBegin(): Symbol` and `undoBlockFinish(blockId)` group operations into one undo step; no rollback method is documented. Penpot 2.19.3 uses a workspace-wide transaction with a timeout, so page navigation runs outside history blocks. |
| Permissions | `content:write` includes read. Manifest requests `content:read`, `content:write`, and `allow:localstorage` only. |

## Live manual QA record

- **Date:** 2026-12-25 (issue #42, sanitized disposable design files only)
- **Environment:** `design.penpot.app` (Penpot `2.20.1`), Chrome `159.0.8154.110 (Official Build) (arm64)` on macOS `27.3`, installed from local dev server (`http://localhost:4400/manifest.json`)
- **Passed live checks:**
  - Local manifest/icon install, standalone `index.html` rejection, and clean SES `Compartment` execution & teardown (zero plugin/sandbox Console errors).
  - Text translation (`EN`/`FR`/`AR`/`ZH`, repeated/case-sensitive/missing/untagged/mixed-style/long/`\n` across `fixed`/`auto-width`/`auto-height`, invalid JSON rejection, cancel, and `v2` reimport), including the live-verified single-space (`" "`) fallback + warning for empty (`""`) values and auto-RTL styling + auto-revert on unconverted pages.
  - Explicit LTR/RTL switching, layout mirroring, and reopen persistence across Current page and All pages scopes (mixed-direction dropdown, return to starting page, plain/absolute children, flex row `dir` + `justifyContent` + padding/margins, flex column `alignItems`/`alignSelf`/padding/margins, grid outer placement with skipped internal subtree, component copy roots with untouched main components).
  - Grouped per-page undo on Penpot's workspace-wide `Cmd+Z` stack, safe Restore (session baseline across repeated switches, preserved external text/layout edits, non-recreated deleted layer, and durable post-reopen RTL restore), per-file `penpot.localStorage` isolation, **Forget saved file**, and **Forget all saved files**.
  - Live Light/Dark `themechange` sync and contrast, keyboard Tab/Shift+Tab navigation with visible focus rings, busy-state unlock, and narrow-window layout.
- **Not yet run:** Production HTTPS static subpath hosting and production HTTP security/CORS headers verification (pending deployment).

## Primary sources

- [Create a plugin: manifest, messaging, and local loading](https://help.penpot.app/plugins/create-a-plugin/)
- [Penpot sandbox implementation](https://github.com/penpot/penpot/blob/develop/plugins/libs/plugins-runtime/src/lib/create-sandbox.ts)
- [Penpot interface: UI, current file/page, history](https://doc.plugins.penpot.app/interfaces/Penpot)
- [File interface](https://doc.plugins.penpot.app/interfaces/File)
- [LocalStorage interface and required permission](https://doc.plugins.penpot.app/interfaces/LocalStorage)
- [Page interface](https://doc.plugins.penpot.app/interfaces/Page)
- [Penpot 2.19.3 theme resolution implementation](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/util/theme.cljs)
- [Penpot 2.19.3 plugin API theme and events](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/plugins/events.cljs)
- [Penpot 2.19.3 page metadata and activation implementation](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/plugins/page.cljs)
- [Penpot 2.19.3 text setters](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/plugins/text.cljs#L705-L739)
- [Penpot 2.19.3 shape implementation](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/plugins/shape.cljs)
- [Penpot 2.19.3 workspace undo transactions](https://github.com/penpot/penpot/blob/2.19.3/frontend/src/app/main/data/workspace/undo.cljs)
- [Text interface](https://doc.plugins.penpot.app/interfaces/Text)
- [TextRange interface](https://doc.plugins.penpot.app/interfaces/TextRange)
- [PluginData interface](https://doc.plugins.penpot.app/interfaces/PluginData)
- [ShapeBase interface](https://doc.plugins.penpot.app/interfaces/ShapeBase)
- [Board interface](https://doc.plugins.penpot.app/interfaces/Board)
- [FlexLayout interface](https://doc.plugins.penpot.app/interfaces/FlexLayout)
- [GridLayout interface](https://doc.plugins.penpot.app/interfaces/GridLayout)
- [LayoutChildProperties interface](https://doc.plugins.penpot.app/interfaces/LayoutChildProperties)
- [HistoryContext interface](https://doc.plugins.penpot.app/interfaces/HistoryContext)
- [Official starter entry point](https://github.com/penpot/penpot-plugin-starter-template/blob/main/src/plugin.ts)
- [Plugin FAQ: hosting and Hub submission](https://help.penpot.app/plugins/faq/)
- [Plugin deployment: static hosting, CORS, and cache behavior](https://help.penpot.app/plugins/deployment/)
- [File API: raw Blob bytes](https://w3c.github.io/FileAPI/#dom-blob-arraybuffer)
- [Encoding Standard: fatal UTF-8 decoding and BOM handling](https://encoding.spec.whatwg.org/#interface-textdecoder)
- [CSP Level 3: `<meta>` element restrictions (`frame-ancestors` requires an HTTP header)](https://www.w3.org/TR/CSP3/#meta-element)

See [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md#mutation-and-recovery) for the plugin's mutation and recovery architecture.
