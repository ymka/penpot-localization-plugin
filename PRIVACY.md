# Privacy and Data Handling

Penpot Localization runs entirely inside your browser within Penpot. It does not operate a backend, connect to any translation API, upload files, or collect analytics or telemetry.

## Summary

- **Zero network requests, uploads, or telemetry:** Once Penpot loads the static plugin assets, the plugin makes no network requests. Its UI enforces `connect-src 'none'` and `Referrer-Policy: no-referrer`.
- **Local-only translation caching:** Imported JSON dictionaries are stored only in your browser's `penpot.localStorage` per design file. They are never uploaded, synced across devices, or written into Penpot plugin data.
- **Text-free RTL recovery metadata:** Only direction and layout recovery baselines (`localization.rtl.v1` and `localization.page-direction.v1`) are stored in the Penpot design file, without any translation strings or keys.

## What data the plugin handles

### 1. Local translation JSON files

When you select a JSON file with **Choose JSON file…** or **Replace or reload JSON…**, the plugin reads its raw bytes locally in your browser (`File.arrayBuffer()`). The file is never uploaded to the plugin asset host or any third-party service, and the plugin never modifies the original file on disk.

### 2. Browser-local saved imports (`penpot.localStorage`)

To let you reopen a design file without reselecting the same JSON file each time, the plugin saves a compact local copy of your validated dictionary, source filename, selected language, and timestamp in Penpot's plugin-isolated browser storage under `localization.saved-import.v1:<fileId>`.

- **Scope and quotas:** Entries are scoped per Penpot design file ID and capped across all saved design files at 1.5 MiB (UTF-8) and 20 files, automatically evicting the least recently used saved entries when needed.
- **No cross-device sync:** Saved copies stay in your local browser profile and are not shared with collaborators or synced across browsers/devices.
- **Shared-device recommendation:** Browser `localStorage` is inspectable via browser developer tools by anyone with access to the same local browser profile. When working with confidential or sensitive copy on a shared or public computer, use **Forget saved file** (clears the current design file) or **Forget all saved files** (clears all saved files in this browser), or clear browser site data for Penpot.

### 3. Data stored in the Penpot design file

- **Applied design text:** Selecting or applying a language writes the translated text strings into matching `i18n.<key>` text layers in your Penpot design. Standard Penpot file persistence, sharing, and synchronization apply to those design edits.
- **Text-free RTL recovery metadata:** To keep LTR/RTL text and layout switching reversible across sessions, the plugin writes small, text-free metadata records in Penpot plugin data:
  - `localization.page-direction.v1` on pages (chosen page direction state such as `ltr`, `rtl`, or `auto`).
  - `localization.rtl.v1` on affected shapes (direction, alignment, position/constraint/flex baseline and target values, and state).
- **No translation dictionaries in plugin data:** Translation files, translation keys, source filenames, and layer text are never written to Penpot plugin data.

### 4. In-memory session text recovery

Original text baselines used by **Restore current page** / **Restore all pages** are held only in plugin memory for the current open session and are cleared automatically when the plugin closes.

### 5. Diagnostics and console output

The plugin renders keys, filenames, and status messages as plain text (`textContent`) without HTML evaluation. Console error diagnostics omit design text, translation keys, shape IDs, property values, filenames, and raw host exceptions.

## Static asset hosting and permissions

When you install or open the plugin, Penpot fetches only the six static runtime files (`manifest.json`, `plugin.js`, `index.html`, `ui.css`, `ui.js`, and `icon.png`) from the configured static host. Standard web-server access logs on the static host may record normal HTTP asset requests (IP address, timestamp, asset path, user agent) according to that host's policy; the plugin sends `no-referrer` and never transmits translation contents or design data to the host.

The manifest requests only the permissions required for local editing and caching:

| Permission | Purpose |
| --- | --- |
| `content:read` | Inspect pages, text layers, and layout geometry; navigate pages in all-pages scope; read RTL recovery metadata. |
| `content:write` | Update tagged text layers, switch text direction/alignment, mirror supported layouts, and store text-free RTL recovery metadata. |
| `allow:localstorage` | Save, reload, and forget per-file translation copies in browser-local `penpot.localStorage`. |

## Deleting your data

- **Clear current file's cached translations:** Click **Forget saved file** in the plugin panel.
- **Clear all cached translations in this browser:** Click **Forget all saved files** in the plugin panel (or clear Penpot site data in your browser settings).
- **Clear session text baselines:** Close the plugin panel.
- **Revert design edits:** Use **Restore current page** / **Restore all pages** or Penpot's built-in Undo (`Cmd/Ctrl+Z`).

## Security and privacy questions

To report a security or privacy issue, see [CONTRIBUTING.md](CONTRIBUTING.md#reporting-issues).
