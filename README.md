# Penpot Localization

A no-build Penpot plugin prototype that switches tagged design text using reusable JSON translation keys. Translations come exclusively from a local file you select; there is no translation service, API key, backend, or telemetry.

## Run locally

You need a local copy of this repository, Python 3.14+, and a browser with access to [design.penpot.app](https://design.penpot.app). No build step or dependency installation is required. Node.js is only needed for development tests.

1. Run `python3 server.py` from this repository.
2. Open [the local manifest](http://localhost:4400/manifest.json) to check that it is served.
3. Open a disposable Penpot design, then open Plugin Manager from its toolbar or menu.
4. Install using `http://localhost:4400/manifest.json` and launch **Penpot Localization**.

Keep the terminal running while using the plugin. Stop the server with **Ctrl+C** when finished. The server binds to loopback and serves only the six runtime files in [`plugin/`](plugin/) at the URL root. The browser reads translations through the file picker.

## Prepare and switch text

1. Rename a **text layer** to `i18n.login.title`; leave its displayed text as it is.
2. Reuse that name on any text layers that share the same translation.
3. Review the scope. It defaults to **Current page only** on each launch; choose **All pages in this file** to update the entire design file. Use **Switch to RTL** or **Switch to LTR** to update text direction and supported layout in that scope immediately, even before importing translations.
4. Import your translation JSON file, or use the saved copy restored for this design file. Changing the language applies immediately; reimporting JSON automatically reapplies the selected language when the new dictionary includes it.
5. Use the apply button (**Apply to current page** / **Apply to all pages**, or **Try again** after a failure) to reapply the selected language at any time, including after adding tagged text or reopening.
6. After this plugin session changes text, **Restore current page** / **Restore all pages** returns eligible layers to the text first observed before the session's uninterrupted plugin-written sequence.

Layer names are case sensitive. The key after the exact `i18n.` prefix is trimmed and matched literally: `i18n.login.title` matches the flat key `"login.title"`, not a nested object. Repeated keys update every matching text layer in scope; untagged text stays unchanged.

A first import with no selected language waits for a choice; if a reimport lacks the selected language, the selection is cleared without applying. If the active page changes during a page-scoped file read, the new dictionary loads and saves without automatically applying so you can review scope and press Apply. All-pages scope remains valid across page navigation. Reopening the plugin, changing scope, forgetting saved data, and rejected or canceled imports do not change design text.

Apply, direction switching, and Restore group writes into one Penpot undo step per page. In all-pages scope, the plugin opens each page it edits and returns to the starting page if context still matches. Conflicting controls stay disabled while an operation runs. Successful writes can remain after a partial failure, which the status reports.

Text recovery lasts for the current plugin session and clears when the plugin closes; direction choices and style/layout baselines persist on pages and affected shapes so RTL changes stay reversible after reopening. Restore availability follows the selected scope (current page vs. all pages). Restore only overwrites values that still match the last plugin write, never deletes or recreates layers, and leaves externally edited, deleted/missing, or mixed-style layers unchanged with a report. Repeated language switches keep the first uninterrupted text baseline; an explicit Apply after external edits starts a new text baseline.

### RTL text and layout

On pages without a chosen direction, RTL language detection is case-insensitive and does not affect case-sensitive translation selection. When a BCP-47 script subtag is present, `Arab`, `Hebr`, `Thaa`, `Nkoo`, `Adlm`, `Rohg`, `Syrc`, and `Mand` select RTL behavior while other scripts (such as `ar-Latn` or `ug-Cyrl`) select LTR; otherwise, built-in RTL base codes `ar`, `ckb`, `dv`, `fa`, `he`, `ps`, `sd`, `ug`, `ur`, and `yi` select RTL. Matching text uses `rtl` direction, swaps left/right alignment, and preserves centered or justified alignment. Applying an LTR language restores the recorded direction/alignment instead of forcing a generic style.

**Switch to RTL** and **Switch to LTR** set direction and adjust alignment for eligible text layers (including untagged layers) and mirror supported layout without changing text content or the selected language. Each page remembers its chosen direction, and subsequent translation applies preserve text direction and layout on those pages.

When a page's direction can be inferred from explicit text directions or recorded layout mirroring, the switch button offers the reverse direction. For mixed, unknown, or incomplete scopes, a target dropdown chooses the direction to apply. If layout direction cannot be inferred, choosing either direction mirrors supported layout from its current geometry. In all-pages scope, each page uses its own starting direction.

Mirroring keeps top-level boards fixed and transforms supported descendants: plain or absolute horizontal positions, left/right constraints, asymmetric padding and margins, flex row direction and horizontal start/end justification, and horizontal start/end alignment in column flex layouts. Artwork, glyphs, rotations, and interactions keep their orientation. Component copy instances and grid boards inside supported parents have their outer placement (position, horizontal constraints, margins, and column-flex alignment) mirrored while their internal subtrees stay unchanged. Main components are left unmodified across both layout mirroring and text updates (translation apply and direction switching) so changes stay scoped to copies. Direction styling skips text layers with mixed direction/alignment or an unset direction (since Penpot cannot restore an unset direction via its setter); tagged text with an unset direction can still be translated. Unsupported layout targets, skipped component/grid internals or main components, unreadable recovery metadata, external conflicts, and host-rejected properties are reported.

## Translation JSON

Save a UTF-8 JSON file with language-first maps, for example:

```json
{
  "EN": { "login.title": "Welcome back" },
  "ES": { "login.title": "Bienvenido de nuevo" },
  "FR": { "login.title": "Bon retour" },
  "ZH": { "login.title": "欢迎回来" }
}
```

The plugin loads any saved import and language for the current Penpot design file. If none is saved, the language dropdown starts disabled with **Choose a language** as a disabled placeholder. Use **Choose JSON file…** to load a file (**Replace or reload JSON…** to refresh or replace it); **Source** shows the active filename. Common language codes display English names (such as **Arabic (AR)**, **Portuguese (pt-BR)**, **Chinese (zh-Hans)**) while preserving the exact case-sensitive code for lookup; unknown codes display as entered.

| Item | Accepted input |
| --- | --- |
| File | UTF-8 JSON, at most 1 MiB; an initial UTF-8 BOM is tolerated. Malformed UTF-8 is rejected. Use double quotes, without comments or trailing commas. |
| Languages | 1–64 language maps. Codes are case sensitive: 2–8 ASCII letters, optionally followed by hyphen-separated segments of 1–8 ASCII letters/digits, at most 35 characters in total. Syntax check only, not a language registry. |
| Keys | Flat, nonblank strings of 1–200 characters with no surrounding whitespace. Dots are literal. |
| Values | Strings of up to 20,000 characters. Because Penpot does not allow empty text layers, empty strings (`""`) set matching text to a single space (`" "`) and report a warning listing the affected keys; nested objects are rejected. |
| Total entries | At most 10,000 across all language maps. Empty language maps are valid; an empty top-level dictionary is rejected. |

String length limits use JavaScript's UTF-16 length (some characters, including many emoji, count as two). The file limit counts UTF-8 bytes.

Missing keys leave the layer's **current text** unchanged; there is no fallback language. Include every tagged key in each language to avoid mixed languages.

A valid import replaces the active dictionary and saves a compact copy of the validated translations, filename, and selected language in browser-local storage separately for each Penpot **design file** (not project folder). To avoid exhausting Penpot's shared browser storage quota across many files, the plugin caps its total saved imports across all design files at 1.5 MiB (UTF-8) and 20 design files, automatically evicting the least recently used saved design files when needed. Invalid, unreadable, oversized, or canceled imports keep the previous dictionary and saved copy without applying. Translations are never uploaded, written back to the original file, or shared across browsers/devices or collaborators.

Reopening restores the saved copy and language without applying them and marks **Source** as a saved copy (the original local file is not reopened). Reselect an edited JSON file with **Replace or reload JSON…** to refresh the copy. **Forget saved file** removes the current design file's saved copy and clears its active import/selection without deleting the original file, reverting design edits, or affecting other design files. **Forget all saved files** clears saved copies across all design files in this browser without deleting original files or reverting design edits. Because browser `localStorage` is inspectable via browser developer tools by anyone with access to the browser profile, use **Forget all saved files** (or clear browser site data) when working with sensitive translations on a shared or public computer.

Storage failures (cleared, denied, or full browser storage) are reported separately; imports remain usable for the current session, failed saves do not block apply, and failed forget requests keep the active import so you can retry. If you switch design files while the plugin is open, reopen the plugin before continuing; requests for a different file are rejected.

## Known limitations

- Text layers with mixed per-character styles are skipped without changing their text; rich-text translation is not supported. Long translations, line breaks, grow settings, missing fonts, and CJK glyph coverage can affect wrapping and layout.
- Restore does not recover layers deleted outside the plugin or values that diverged from the last plugin write, and does not recreate layers. There is no automatic rollback on partial failures; successful writes can remain.
- UI controls lock during updates, but Penpot navigation and external edits remain outside UI locks and can cause reported apply/restore conflicts.
- Interpolation, pluralization, machine translation, mirroring inside component or grid subtrees, modifying main components, directional-artwork flipping, font substitution, and arbitrary layout repair are not supported.

## Troubleshooting

- **Plugin will not load:** check that the server is running and the manifest URL opens. Inspect blocked or missing requests in the browser console/network panel. Local-network or mixed-content policies can affect loading; keep browser security enabled. See [Penpot's loading instructions](https://help.penpot.app/plugins/create-a-plugin/).
- **Language dropdown disabled or import rejected:** check the status message and the [JSON requirements](#translation-json), then select a valid file and wait for reading to finish.
- **Missing keys or no layers updated:** compare reported keys with the selected language map, check text-layer names and scope, and reselect the JSON file after saving changes. Status distinguishes already-matching text, missing keys, and failed updates.
- **404 at `/` or `/translations.json`:** expected. Install through `/manifest.json` and import translations through the plugin's file picker.
- **Standalone browser error on `index.html`:** expected. Opening `index.html` directly outside Penpot is rejected; install via `manifest.json` and launch the plugin inside Penpot.
- **Timeout or version-mismatch error:** if Penpot does not respond before a request times out, controls unlock with an error message; check the design before retrying an apply, direction switch, or restore. If you see a version-mismatch error after updating a hosted plugin, reopen the plugin or refresh Penpot so the browser loads matching `ui.js` and `plugin.js` files.

## Hosting

Serve the six runtime files in [`plugin/`](plugin/) (`manifest.json`, `plugin.js`, `index.html`, `ui.css`, `ui.js`, and `icon.png`) together in one directory on a static HTTPS host with explicit UTF-8 `Content-Type` headers (and `image/png` for `icon.png`), then install the plugin using that directory's `manifest.json` URL. Relative asset URLs work under a static subpath. See [docs/hub/SUBMISSION.md](docs/hub/SUBMISSION.md) for the Plugin Hub submission checklist and promotional assets.

Configure your static host (for example CloudFront/S3, Cloudflare Pages, or nginx) to send these HTTP response headers on the plugin assets:

| Header | Recommended value (Penpot Cloud) | Purpose |
| --- | --- | --- |
| `Access-Control-Allow-Origin` | `https://design.penpot.app` (or `*` for public multi-instance hosting) | Required for Penpot to fetch `manifest.json` and `plugin.js` cross-origin during install and launch. |
| `Cross-Origin-Resource-Policy` | `cross-origin` | Allows Penpot to load the plugin iframe and assets across origins under CORP/isolation checks. |
| `X-Content-Type-Options` | `nosniff` | Prevents browsers from MIME-sniffing script, stylesheet, HTML, or JSON responses. |
| `Referrer-Policy` | `no-referrer` | Prevents sending referrer URLs on plugin requests (reinforcing `<meta name="referrer">` in `index.html`). |
| `Content-Security-Policy` | `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://design.penpot.app;` | Enforces zero-network, no-inline-script/style execution and restricts which Penpot origin may frame `index.html`. |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Keeps plugin assets on HTTPS once visited (enable `includeSubDomains` only if all subdomains serve HTTPS). |
| `Cache-Control` | `no-cache` (with `ETag` or `Last-Modified`) | Revalidates unhashed asset filenames (`manifest.json`, `plugin.js`, `index.html`, `ui.css`, `ui.js`, `icon.png`) so updates do not serve mismatched UI and adapter versions (alternatively, deploy each release under a new versioned directory path). |

If a CDN or browser cache ever pairs an outdated `ui.js` with a newer `plugin.js` (or vice versa) across an incompatible protocol update, the startup `protocolVersion` handshake blocks storage reads and design writes with a version-mismatch error instead of mutating the design.

`plugin/index.html` also includes a matching document `<meta http-equiv="Content-Security-Policy">` (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`) as a defense-in-depth fallback. Because browsers ignore `frame-ancestors` inside `<meta>` tags, framing restrictions must be configured via the HTTP `Content-Security-Policy` header (at minimum on `index.html`, or on all plugin responses).

If you need to support self-hosted Penpot deployments, list those exact HTTPS Penpot origins explicitly in `frame-ancestors` (for example, `frame-ancestors https://design.penpot.app https://penpot.example.com;`) and reflect an allowlisted origin in `Access-Control-Allow-Origin` (with `Vary: Origin`) or use `*` for public cross-instance CORS. Omitting `frame-ancestors` or using a wildcard (`*` or `https:`) is an explicit security tradeoff: while the plugin UI rejects standalone top-level execution, validates and pins the first accepted parent origin, and scopes subsequent `postMessage` calls to that pinned origin, any HTTPS page allowed to frame `index.html` could still forge the initial handshake and receive a translation file that a user selects inside that framed page.

## Privacy

Penpot Localization makes zero network requests after asset loading, never uploads translations, and collects no telemetry. Saved translation copies stay in browser-local `penpot.localStorage` per design file (use **Forget saved file** or **Forget all saved files** on shared devices), and Penpot plugin data stores only text-free RTL recovery metadata (`localization.rtl.v1`, `localization.page-direction.v1`). See [PRIVACY.md](PRIVACY.md) for the full privacy and data-handling disclosure.

## Development

Start with [CONTRIBUTING.md](CONTRIBUTING.md) for build and test commands. See [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) for architecture, [docs/API_REVIEW.md](docs/API_REVIEW.md) for Penpot API notes, and [AGENTS.md](AGENTS.md) for coding standards.

## License

Licensed under the [MIT License](LICENSE). This repository remains an unreleased prototype pending pre-release live Penpot manual QA.
