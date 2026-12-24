---
name: penpot-manual-qa
description: >-
  Manual QA runbook for verifying Penpot Localization in design.penpot.app on a
  disposable design file. Use before releases or after UI, RTL layout, text/font,
  undo history, storage, or static subpath hosting changes that mocked tests
  cannot prove.
---

# Penpot Manual QA Runbook

Automated tests mock Penpot proxies and browser DOM boundaries. Use this runbook to verify real host behavior in `design.penpot.app` without touching production design files.

## Prerequisites

1. Run `python3 scripts/build_plugin.py --check`, `node --test tests/*.test.cjs`, and `python3 -m unittest discover -s tests -p 'test_*.py' -v`.
2. Start the local dev server with `python3 server.py` and confirm `http://localhost:4400/manifest.json` loads.
3. Open a **disposable** design file in `design.penpot.app` and install `http://localhost:4400/manifest.json` via Plugin Manager.
4. Prepare a minimal **sanitized** translation JSON fixture (e.g., `EN`, `AR`, `ZH`, plus a missing-key case). Never use private design copy, dictionaries, credentials, or identifying screenshots in reports or commits.

## Verification checklist

Run every check relevant to the change and record pass/fail alongside Penpot and browser versions:

1. **Plugin loading & subpath compatibility**
   - Verify the plugin opens cleanly from `http://localhost:4400/manifest.json` with no unexpected console/network errors.
   - If runtime assets or `plugin/manifest.json` changed, also verify loading from a static HTTPS subpath (relative `./ui.css`, `./ui.js`, and `plugin.js` resolution).
2. **Text translation & rich-text preservation**
   - Tag at least two text layers `i18n.<key>` (including repeated keys and a missing key), plus one untagged text layer and one mixed-style (rich-text) tagged layer.
   - Verify language switching updates matching tagged layers immediately, leaves untagged/missing-key/mixed-style layers unchanged, and reports skipped/missing items cleanly.
   - Check long translations, line breaks, `growType` (`fixed`, `auto-width`, `auto-height`), and CJK/RTL glyph rendering.
3. **Explicit LTR/RTL switching & layout mirroring**
   - Test **Switch to RTL** and **Switch to LTR** in both **Current page only** and **All pages in this file** scopes.
   - Verify text `direction` and `align` swap (`left` ↔ `right`, `center`/`justify` preserved), unset (`null`) text direction is skipped cleanly, and top-level boards stay fixed.
   - Verify supported layout mirroring (plain/absolute child `x`, left/right constraints, asymmetric padding/margins, flex row direction reversal, column flex horizontal start/end alignment) and verify grid/component subtrees are skipped and reported.
   - Close and reopen the plugin to confirm page direction persistence and that subsequent translation applies preserve the page's chosen direction.
4. **Grouped undo & safe Restore**
   - Trigger Penpot undo (**Cmd/Ctrl+Z**) after Apply, Switch direction, and Restore; verify each edited page groups into one undo step and all-pages scope returns to the starting page.
   - Externally edit a plugin-written layer, run **Restore**, and confirm the external edit is preserved and reported while untouched layers restore cleanly.
5. **Persistence & context guards**
   - Close and reopen the plugin to confirm saved-copy restoration without auto-applying; test **Forget saved file**.
   - Switch active page or design file while the plugin is open and confirm scope/file guards behave as documented in `docs/PROJECT_CONTEXT.md`.
6. **UI accessibility & narrow-window layout**
   - Check readable contrast in both light and dark Penpot themes.
   - Tab through all controls via keyboard, verify visible focus rings, confirm controls lock during busy operations and recover cleanly, and resize the plugin panel to confirm narrow-window usability.

## Completion criterion

- Every applicable check above is explicitly marked pass, fail, or not run.
- Report observed Penpot results separately from mocked test results.
- Record any newly discovered Penpot host behavior or constraint in `docs/API_REVIEW.md` with its upstream source or observed Penpot version.
