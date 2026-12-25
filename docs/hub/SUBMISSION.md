# Penpot Localization · Hub submission draft

Prepared for owner review ahead of Plugin Hub submission (pending live Penpot manual QA in issue #42). Use the [Penpot Hub submission form](https://penpot.app/penpothub/plugins/submit/plugin) after QA passes, publishing is approved, and the hosted plugin passes the install check below.

## Plugin title

Penpot Localization

## Description

Review your designs in multiple languages using local JSON translation files you already have. Name text layers with reusable `i18n.` keys, import a JSON dictionary from your device, and switch languages on the current page or across every page in the design file. Toggle reversible LTR/RTL text direction and supported layout mirroring, with automatic Penpot light and dark theme support.

## Key features and use cases

- **Key-based literal translation:** Reuse `i18n.<key>` layer names across screens so repeated labels stay consistent. Missing keys leave existing copy unchanged.
- **Current page or full-file scope:** Preview copy on a single screen or update every page in a design file, grouped into one Penpot undo step per page.
- **Reversible LTR/RTL switching:** Update eligible text direction/alignment and mirror supported layouts independently of language choice. Outer placement mirrors for component copy instances and grid boards inside supported parents, while main components and internal component/grid subtrees remain untouched.
- **Safe session and durable recovery:** Restore eligible original text during the open plugin session and recover tracked direction and layout changes even after reopening the design file.
- **Local-only privacy and theme sync:** Runs entirely in the browser with zero uploads or telemetry, saves compact per-file copies locally (with **Forget saved file** and **Forget all saved files** controls), and adapts automatically to Penpot's light and dark themes.

## Images and author details

| Form field | Draft value |
| --- | --- |
| Manifest URL | Add the approved public HTTPS URL ending in `/manifest.json` after deployment. |
| Plugin icon | [icon.png](../../plugin/icon.png), 400 × 400 PNG. |
| Cover image | [cover.png](cover.png), 1390 × 724 PNG. |
| Plugin images (up to 3) | [Apply French](switch-language.png), [Switch to RTL](switch-rtl.png), and [Dark mode & all-pages scope](dark-theme.png). |
| Privacy policy URL | Link to [PRIVACY.md](../../PRIVACY.md) in the public repository. |
| License | [MIT License](../../LICENSE). |
| Author and private contact email | Owner to supply directly in the Hub form. |
| Public contact and author website | Owner to choose. |
| Repository URL | `https://github.com/ymka/penpot-localization-plugin` (confirm before submitting). |

The screenshots show the shipped plugin UI (`plugin/index.html`, `plugin/ui.css`, `plugin/ui.js`) rendered alongside a synthetic sign-in board in a local browser with a mocked Penpot host. The [sample translations](sample-translations.json) use synthetic copy suitable for a disposable design. Suggested screenshot captions:

1. **Apply French translations to the current page from a local JSON file**
2. **Switch Arabic text and supported layout direction to RTL**
3. **Adapt automatically to Penpot dark mode and update every page in a file**

## Privacy summary

See [PRIVACY.md](../../PRIVACY.md) for the full data-handling disclosure.

Penpot Localization runs entirely in the browser with zero network requests, zero uploads, and zero telemetry. Imported JSON dictionaries are read locally from your device and cached compactly per design file in Penpot's plugin-isolated browser `localStorage` (capped at 1.5 MiB and 20 files with LRU eviction). Use **Forget saved file** or **Forget all saved files** to clear cached copies—recommended on shared or public computers because browser storage is inspectable via developer tools. Applying a language updates matching design text layers under Penpot's normal file storage and sharing. Only text-free RTL recovery metadata (`localization.page-direction.v1` and `localization.rtl.v1`) is stored in Penpot plugin data; translation dictionaries are never written to plugin data.

## Static hosting and pre-submission verification

1. Run the automated checks from [CONTRIBUTING.md](../../CONTRIBUTING.md#running-tests) (`build_plugin.py --check`, Node tests, Python unit tests).
2. Stage all six runtime files from [`plugin/`](../../plugin/) together in one directory (`manifest.json`, `plugin.js`, `index.html`, `ui.css`, `ui.js`, and `icon.png`) on a static HTTPS host with the security, CORS, and cache headers documented in [README.md](../../README.md#hosting).
3. Complete live Penpot manual QA on a disposable design file in `design.penpot.app` (issue #42), installing from the public HTTPS `manifest.json` URL and verifying that the icon, light/dark themes, French/Arabic switching, RTL mirroring, component copy/main-component handling, and Restore all work as expected.
4. Submit the verified public HTTPS `manifest.json` URL, Hub assets, and privacy link via the Penpot Hub submission form.
