# Architecture and design

## Core decisions

- **Key-based literal translation:** Translation keys identify text layers independently of displayed text. See [the JSON contract](../README.md#translation-json) for syntax, matching rules, and input limits.
- **Local-only storage:** Translations come solely from user-selected JSON files or their saved browser-local copies, stored per design-file ID in `penpot.localStorage`. There is no backend, translation service, upload, cross-device sync, or telemetry.
- **Explicit LTR/RTL conversion:** Direction switching updates eligible text direction/alignment and mirrors supported layouts immediately within the chosen scope. Converted pages remember their chosen direction so subsequent translation applies preserve text and layout direction; unconverted pages retain automatic RTL text styling for recognized RTL language codes.
- **No build dependencies:** Runtime code is plain JavaScript, HTML, and CSS; tooling uses Node's built-in test runner and Python's standard library.

## Files and responsibilities

| File | Responsibility |
| --- | --- |
| `plugin/manifest.json` | Manifest schema version 2, relative runtime entry, content permissions, and `allow:localstorage`. |
| `src/plugin.js` | Sole global Penpot host API entry point: handles UI messages, storage, context capture, multi-page mutation/undo execution, and apply orchestration. |
| `src/translation-validation.js` | Pure validation and shared input-limit constants (`TRANSLATION_LIMITS`, aligned with `plugin/ui.js`) for plain-data dictionaries and saved import records. |
| `src/rtl-metadata.js` | Pure validation and transition planning for shape/page RTL recovery metadata. |
| `src/direction.js` | RTL language/script detection, shape/page RTL metadata I/O, direction inference, and text direction planning. |
| `src/layout-mirror.js` | Layout mirroring candidate collection, page direction/layout planning, and managed RTL property reads/writes. |
| `src/recovery.js` | In-memory session text recovery journal and restore planning/execution. |
| `plugin/plugin.js` | Checked-in runtime script generated from `src/` by `scripts/build_plugin.py`. |
| `plugin/index.html` | Accessible UI markup and styles; loads `./ui.js` at the end of the body. |
| `plugin/ui.js` | Local file import (`File.arrayBuffer()` + fatal UTF-8 decode), dictionary validation, saved-copy preselection, scope/direction/apply/restore controls, correlated messaging, and text-only status rendering. |
| `server.py` | Local development server serving `plugin/` at the URL root on `127.0.0.1:4400` with an explicit asset allowlist, symlink refusal, CORS/PNA headers, explicit UTF-8 MIME types, and no directory listings. |

`scripts/build_plugin.py` concatenates the adapter files in `src/` in a fixed order into `plugin/plugin.js` as a single strict-mode IIFE classic script for [Penpot’s sandbox loader](API_REVIEW.md). The checked-in output allows running the plugin directly from `plugin/`, and CI verifies it stays in sync with `src/`.

## Runtime contracts

### Trust boundaries and messaging

- **File import:** The UI checks raw byte length before decoding with a fatal UTF-8 `TextDecoder`. An initial BOM is preserved in the saved text and stripped for JSON parsing. Malformed input leaves the active dictionary and saved copy unchanged.
- **Context capture:** Before `File.arrayBuffer()`, the UI requests a correlated file/page identity snapshot from the adapter. Retained-language automatic applies carry that page ID: page-scoped applies reject a changed active page, while file-scoped applies remain valid across active-page navigation.
- **Independent validation:** The adapter re-validates the full dictionary envelope, selected language/map, scope, design-file ID, optional captured page ID, and own-property membership before planning writes.
- **Correlation and locking:** Context, status, storage, apply, direction-switch, and restore messages carry positive numeric request IDs. The UI accepts replies only from its parent matching the pending request ID, validates all result fields, ignores foreign/stale/duplicate replies, serializes file reads, allows one mutating/context operation at a time, and releases busy controls in `finally` (including synchronous send failures and malformed replies). Successful apply, direction-switch, and restore results include the inspected `scopeDirection` and `pageId` snapshot (or `null` when active context drifted during an async mutation) so the UI updates `directionContext` inline without issuing a redundant follow-up scan. Host `design-context-changed` emissions are suppressed while a mutation is pending, debounced/coalesced across rapid `contentsave` and `pagechange`/`filechange` bursts, ignored while mutating in the UI, and refreshed in the background without disabling direction controls.
- **Sanitized diagnostics:** Console logs and UI payloads omit imported keys, design text, shape IDs, property values, and raw host exceptions. Adapter operation handlers forward only intentional `PluginError` messages and replace unexpected host errors with generic fallbacks, and UI dictionary validation truncates oversized invalid tokens before rendering `#status`. Layout failures report a validated fixed-key count map.

### Persistence and recovery data

- **Saved imports:** Stored in `penpot.localStorage` as versioned JSON records (`version`, `name`, raw JSON `text`, `language`) under `localization.saved-import.v1:<fileId>`. Storage operations reject mismatched file IDs; failed saves do not block apply.
- **Page direction state:** Stored in page plugin data under `localization.page-direction.v1`. A direction switch stages `pending:<source>:<target>` and verifies readback before any shape writes, confirms `ltr` or `rtl` after managed writes succeed, and Restore writes `auto` independently per recovered page. Successful operation results carry the updated scope direction state inline; follow-up recovery-status checks run on startup, scope change, operation errors or context drift, and coalesced/debounced `pagechange`, `filechange`, and `contentsave` events (suppressed during mutations).
- **Shape RTL metadata:** Affected shapes store text-free versioned records (baselines, targets, and `pending`/`confirmed` state) in shape plugin data. Position records store a parent ID and parent-relative horizontal offset (historical absolute position records remain readable and assume an LTR baseline unless marked RTL). Pending metadata is verified before setters and confirmation is verified after property readback.
- **Session text journal:** Kept strictly in adapter memory (cleared when the plugin closes), keyed by file/page/shape IDs with original and last-plugin-written text—no Penpot proxy objects or styles. Forgetting saved import data does not clear this journal. `restoreAvailable` is scope-filtered to match `planRestore` and durable RTL recovery: `"page"` scope checks only the active page, while `"file"` scope checks all pages in the file journal (including pages deleted outside the plugin so `missingTargets` remain discoverable).

## Mutation and recovery

- **Plan before writes:** Validate the request, capture file/page identities and scope, inspect mixed-capable text style properties, and build a plain-data operation plan before opening history or calling setters.
- **Active-page execution and grouped undo:** In file scope, the adapter activates each target page via `penpot.openPage(pageId)` and rechecks file and active-page identity before writing, returning to the starting page afterward if context still matches. Concurrent mutations during navigation are rejected. Each edited page wraps its writes in one `undoBlockBegin`/`undoBlockFinish` block closed in `finally` (navigation runs outside blocks). A history-start failure blocks writes for that page; a history-finish failure preserves and reports partial results. Non-mutating requests open no history block.
- **Preserve and report:** Readback gates successful write counts (exact for text/enums and within `1e-4` finite tolerance for numeric layout values). Already-matching values skip setters. Whole-text translation skips layers with any `"mixed"` style property or inspection failure. Direction switching skips layers with mixed direction/alignment or an unset direction (since Penpot cannot restore `null` via its setter). Layout mirroring keeps top-level boards fixed, reflects plain/absolute child positions relative to their parent (after the parent's own move), swaps left/right constraints and asymmetric padding/margins, reverses row flex direction, and swaps horizontal start/end alignment in column flex. Component copy instances and grid boards inside supported parents have their outer placement mirrored while their internal subtrees are skipped. Main components (`isComponentMainInstance()`) are skipped completely across layout mirroring, text translation, direction switching, and direction inference (reported via `mainComponentSkipped` and `layoutSubtreesSkipped`) so master components remain unmodified. Shapes with non-finite geometry are skipped. Individual managed property failures are isolated per property. Unreadable metadata and external edits are reported and left untouched.
- **Safe Restore:** Restore resolves targets by ID, orders parents ahead of descendants, and writes only when current managed values still match the last plugin write. Repeated uninterrupted language switches preserve the first text baseline; an explicit Apply after external divergence starts a new text baseline. Missing/deleted layers, external edits, undo/redo divergence, and mixed styles are reported without writes; Restore never deletes or recreates layers.
