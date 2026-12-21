# GEMINI.md

Penpot Localization is an unreleased, dependency-free plugin prototype for `design.penpot.app` that switches tagged `i18n.<key>` text layers from user-selected local JSON files and performs reversible LTR/RTL text and layout switching. There is no backend, translation service, upload, or telemetry.

## Document map (read before editing)

Each document is the single source of truth for its domain. Consult the relevant file before changing code:

- **Coding standards, branch naming (`feat|fix|chore/<name>`), Python server rules, and completion rules:** [AGENTS.md](AGENTS.md)
- **Architecture, product decisions, and mutation/recovery contracts:** [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md)
- **User workflow, translation JSON contract/limits, known limitations, and license status:** [README.md](README.md)
- **Penpot API contracts, manifest, messaging, permissions, history, or static hosting:** [docs/API_REVIEW.md](docs/API_REVIEW.md) — recheck its official sources and record new assumptions there
- **Test suites, boundaries, optional Penpot compatibility checks, and validation log:** [docs/TESTING.md](docs/TESTING.md)
- **Open v0.1.0 release work and publication checklist:** [docs/V0_1_0_PLAN.md](docs/V0_1_0_PLAN.md)
- **Contribution workflow:** [CONTRIBUTING.md](CONTRIBUTING.md)

## Repository layout and build contract

- `src/` (`translation-validation.js`, `rtl-metadata.js`, `plugin.js`) — authoritative Penpot adapter sources (pure validation/planning helpers plus the sole `penpot` API adapter).
- `plugin/` — the four runtime assets served directly to Penpot:
  - `plugin/plugin.js` — **generated** classic script assembled from `src/` in fixed order by `scripts/build_plugin.py` for Penpot's `compartment.evaluate` sandbox. Always edit `src/`, regenerate `plugin/plugin.js`, and commit both together.
  - `plugin/manifest.json` — schema `version: 2`, relative `code: "plugin.js"`, permissions `content:read`, `content:write`, `allow:localstorage`.
  - `plugin/index.html` and `plugin/ui.js` — iframe UI using plain HTML/CSS/JS, `File.arrayBuffer()` with fatal UTF-8 decoding, and relative asset URLs that work at `/` and under a static HTTPS subpath.
- `server.py` — development-only loopback server (`127.0.0.1:4400`, Python 3.9+ stdlib) serving only the explicit `ASSETS` allowlist from `plugin/` at the URL root, refusing symlinks, private paths, and directory listings.
- `tests/` — mocked Node.js (`node:test`) suites exercising shipped `plugin/` files (`tests/plugin.test.cjs`, `tests/ui.test.cjs`) and in-memory HTTP checks for the dev server (`tests/test_server.py`).

## Commands

Requires Node.js 22+ (tests only) and Python 3.9+ (build script and dev server; CI uses Node 22 and Python 3.14 on `ubuntu-latest`). No package installation is needed.

```sh
# Regenerate plugin/plugin.js after editing src/
python3 scripts/build_plugin.py

# Verify plugin/plugin.js matches src/ (enforced by CI)
python3 scripts/build_plugin.py --check

# Run plugin + UI tests against shipped plugin/ files
node --test tests/*.test.cjs

# Run dev-server HTTP tests
python3 -m unittest discover -s tests -p 'test_*.py' -v

# Run local dev server (serves http://localhost:4400/manifest.json)
python3 server.py
```

## Critical invariants

- **Strict layer boundaries:** Keep all `penpot` API calls inside `src/plugin.js`, DOM and file reading inside `plugin/ui.js`, and pure validation/planning logic in `src/translation-validation.js` and `src/rtl-metadata.js`. Pass only plain data across the UI/plugin bridge (no host proxies in messages or recovery journals) with positive numeric `requestId` correlation.
- **No user build step or dependencies:** Keep `plugin/` runnable directly as static files. Add dependencies only for a demonstrated, documented need. Keep Node APIs restricted to `tests/`.
- **Keep runtime asset wiring synchronized:** When adding or renaming a runtime asset, update `plugin/manifest.json` / `plugin/index.html`, `ASSETS` in `server.py`, `tests/test_server.py`, `tests/ui.test.cjs` subpath checks, and hosting docs together.
- **Validate every trust boundary:** UI validation is additive; the adapter must independently validate dictionaries, language codes, scopes, file/page IDs, and message shapes. Use own-property lookups (`Object.prototype.hasOwnProperty.call` / `Object.hasOwn`) so `__proto__` and `toString` remain literal keys.
- **Text-only rendering and sanitized logs:** Render imported strings, filenames, keys, and error text via `textContent` (never HTML sinks or `eval`). Keep console errors generic, excluding design text, translation keys, and raw host exceptions.
- **Plan before write and guard mutations:** Capture and recheck design-file/page identities, inspect mixed-capable text style properties before whole-text writes, build plain-data plans before opening history blocks or calling setters, activate non-active pages (`penpot.openPage`) outside history blocks, wrap each page's writes in `undoBlockBegin`/`undoBlockFinish` (`finally`), and verify readback before counting mutations. Keep session text recovery in memory and RTL style/layout recovery metadata text-free in plugin data.
- **UI resilience and accessibility:** Restore busy/loading state in `finally` (including transport errors and malformed replies), ignore stale/foreign replies, and preserve native labeled controls, keyboard focus restoration, light/dark readability, and narrow-window usability.

## Verification and completion

- After editing `src/`, run `python3 scripts/build_plugin.py`, then run `python3 scripts/build_plugin.py --check` and the relevant test suites (`node --test tests/*.test.cjs` for plugin/UI/protocol changes; `unittest` for `server.py`; both for runtime asset changes).
- Add regression tests for behavioral fixes asserting observable writes and absence of writes on rejected input, failures, and navigation races.
- Update the owning document when behavior, contracts, or evidence changes; keep private design text, dictionaries, credentials, and identifying screenshots out of commits, fixtures, logs, and reports.
- Report checks actually run and explicitly distinguish mocked tests, in-memory HTTP checks, real Penpot observations, and remote CI.
- Keep unreleased prototype status until the owner approves publication. Apply a license, push, publish, deploy, or submit to the Penpot Plugin Hub only with explicit user approval.
