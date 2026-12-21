---
name: runtime-asset-protocol-change
description: >-
  Synchronization checklist for changes to plugin runtime assets, manifest
  permissions/entrypoints, or UI-to-adapter message protocols. Use whenever
  adding/renaming files in plugin/ or src/, editing plugin/manifest.json,
  updating server.py ASSETS, or changing UI/plugin postMessage payloads.
---

# Runtime Asset and Protocol Change Checklist

Changes to runtime assets, manifest permissions, or UI/adapter messages fan out across multiple files that must stay synchronized. Apply every branch that matches the change.

## Branch 1: Adding or renaming runtime assets or `src/` files

1. **Adapter build (`src/` → `plugin/plugin.js`)**
   - Register any new `src/*.js` file in `SOURCES` in `scripts/build_plugin.py` in dependency order.
   - Keep `src/` classic-script compatible (no ES `import`/`export`; encapsulate helpers inside IIFEs or factories to avoid top-level collisions).
   - Regenerate `plugin/plugin.js` with `python3 scripts/build_plugin.py`.
2. **Manifest & HTML wiring**
   - Update `plugin/manifest.json` (`version: 2`, relative `code` path, minimal required `permissions` only).
   - Update relative `./...` references in `plugin/index.html` so assets resolve both at `/` and under a static HTTPS subpath.
3. **Dev server allowlist**
   - Update `ASSETS` in `server.py` (exact public filenames only; preserve symlink refusal and private-path denial).
4. **Tests & documentation**
   - Update `tests/test_server.py` asset assertions.
   - Update `tests/ui.test.cjs` wiring and static-subpath checks.
   - Update hosting/file tables in `README.md` and `docs/PROJECT_CONTEXT.md`.
   - Recheck official Penpot manifest/hosting docs and record any new assumptions in `docs/API_REVIEW.md`.

## Branch 2: Changing UI ↔ adapter messaging protocol

1. **Both endpoints in lockstep**
   - Update payload creation and validation in both `plugin/ui.js` and `src/plugin.js` (then regenerate `plugin/plugin.js`).
   - Keep payloads plain data only (no Penpot proxies, DOM nodes, or raw host exceptions).
   - Preserve positive numeric `requestId` correlation, `event.source === window.parent` validation, and ignoring stale/foreign/duplicate replies.
   - Do not infer the embedding parent origin from the static asset origin (see `docs/API_REVIEW.md`).
2. **Trust boundary & UI resilience**
   - Re-validate every untrusted field on the adapter side independently of UI checks, using own-property lookups (`Object.prototype.hasOwnProperty.call` / `Object.hasOwn`).
   - Ensure `plugin/ui.js` restores busy/disabled state in `finally` on malformed replies and synchronous send errors, and renders all diagnostics via `textContent`.
3. **Regression tests & docs**
   - Add or update tests in `tests/plugin.test.cjs` and `tests/ui.test.cjs` covering valid replies, rejected/malformed payloads, stale/foreign `requestId`, and absence of writes on rejected requests.
   - Update `docs/PROJECT_CONTEXT.md` (Trust boundaries and messaging) and `docs/API_REVIEW.md` if host messaging assumptions changed.

## Verification

Run all three checks from the repository root and confirm all pass:

```sh
python3 scripts/build_plugin.py --check
node --test tests/*.test.cjs
python3 -m unittest discover -s tests -p 'test_*.py' -v
```

## Completion criterion

- Every applicable item in the active branch(es) is updated and verified.
- `plugin/plugin.js` matches `src/` (`build_plugin.py --check` exits 0) and all Node and Python tests pass.
