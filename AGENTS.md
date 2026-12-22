# Working on Penpot Localization

Penpot Localization is an unreleased, dependency-free plugin prototype for `design.penpot.app` that switches tagged `i18n.<key>` text layers from user-selected local JSON files and performs reversible LTR/RTL text and layout switching. There is no backend, translation service, upload, or telemetry.

## Before editing

Consult the owning document before changing code in its domain:

- **Architecture, runtime contracts, and mutation/recovery:** [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md)
- **User workflow, translation JSON contract/limits, known limitations, and license status:** [README.md](README.md)
- **Penpot API contracts, manifest, messaging, permissions, history, or static hosting:** [docs/API_REVIEW.md](docs/API_REVIEW.md) — recheck its official sources and record new assumptions there
- **Build workflow, test suites, and boundaries:** [CONTRIBUTING.md](CONTRIBUTING.md#running-tests)

Read affected code and tests before editing, and preserve unrelated working-tree changes.

## Branch naming

Name new branches `feat/<name>` for features, `fix/<name>` for bug fixes, and `chore/<name>` for maintenance. Use a short, descriptive, lowercase name with hyphens between words, such as `feat/language-picker`.

## Build and test commands

Requires Node.js 22+ (tests only) and Python 3.9+ (build script and dev server; CI uses Node 22 and Python 3.9 / 3.14). No package installation is needed.

```sh
python3 scripts/build_plugin.py                              # Regenerate plugin/plugin.js from src/
python3 scripts/build_plugin.py --check                      # Verify plugin/plugin.js matches src/
node --test tests/*.test.cjs                                 # Run mocked plugin + UI tests
python3 -m unittest discover -s tests -p 'test_*.py' -v      # Run Python dev-server and tooling tests
```

Always edit adapter code in `src/`, regenerate `plugin/plugin.js` with `python3 scripts/build_plugin.py`, and commit both together. Never edit `plugin/plugin.js` directly.

## Implementation standards

- **Zero runtime dependencies or user build step:** Keep `plugin/` runnable directly as static JavaScript/HTML/CSS. Python is a local development server and tooling layer, not a plugin backend. Add dependencies or new infrastructure only for a demonstrated, documented need.
- **Classic-script concatenation in `src/`:** `scripts/build_plugin.py` concatenates `SOURCES` in fixed order into `plugin/plugin.js` as a single strict-mode IIFE classic script for Penpot's `compartment.evaluate` sandbox. Do not use ES `import`/`export` in `src/`; encapsulate internal helpers inside IIFEs or factories (as in `createTranslationValidation` and `createRtlMetadata`) to avoid top-level scope collisions, and register any new `src/` file in `SOURCES` in [scripts/build_plugin.py](scripts/build_plugin.py).
- **Runtime JS target vs. Node tests:** Keep `src/` and `plugin/ui.js` within standard Penpot sandbox / browser JavaScript without Node-only globals or APIs. Restrict Node APIs to `tests/`.
- **Strict layer boundaries:** Keep global Penpot host API access (`penpot.*`) inside `src/plugin.js`, DOM/file reading in `plugin/ui.js`, and cohesive helper/validation modules in `src/` (such as `src/translation-validation.js`, `src/rtl-metadata.js`, `src/direction.js`, `src/layout-mirror.js`, and `src/recovery.js`). Pass only plain data across the UI/plugin bridge and keep host proxies out of messages and restore journals.
- **Synchronize runtime asset wiring:** When adding or renaming runtime files, update `plugin/manifest.json`, `plugin/index.html`, `ASSETS` in `server.py`, `tests/test_server.py`, `tests/ui.test.cjs` subpath checks, and hosting docs together. Verify relative loading under a static subpath, and limit manifest permissions to required capabilities.
- **JavaScript style:** Follow surrounding style: two spaces, semicolons, `const` by default, descriptive `camelCase` names, and strict comparisons.
- **Validate every trust boundary:** UI checks do not replace adapter-side checks. Enforce the [README](README.md#translation-json) input limits. Use own-property lookups (`Object.prototype.hasOwnProperty.call` / `Object.hasOwn`) and treat `__proto__` and `toString` as literal data; never merge imported objects into configuration or prototypes.
- **Plan before write and guard mutations:** Capture and recheck design-file/page identities, inspect mixed-capable text style properties before whole-text writes, build plain-data plans before opening history blocks or calling setters, activate non-active pages (`penpot.openPage`) outside history blocks, wrap each page's writes in `undoBlockBegin`/`undoBlockFinish` (`finally`), and verify readback before counting mutations. Keep session text recovery in memory and RTL recovery metadata text-free in plugin data.
- **Text-only rendering and sanitized diagnostics:** Render imported content, filenames, keys, and errors through `textContent` (never HTML execution sinks or `eval`). Keep console errors generic, excluding design text, translation keys, shape IDs, and raw host exceptions.
- **Protocol validation:** Validate message source, positive numeric `requestId`, type, and payload; ignore stale or foreign replies. Update both endpoints and regression tests when changing the protocol, and follow the origin guidance in [docs/API_REVIEW.md](docs/API_REVIEW.md) rather than inferring the parent origin from the asset host.
- **UI resilience and accessibility:** Preserve native labeled controls, keyboard access, visible focus, readable light/dark colors, live status, and usable narrow-window layouts. Restore busy state in `finally`, including synchronous send errors and malformed replies.

## Python server standards

- Follow [PEP 8](https://peps.python.org/pep-0008/): four-space indentation, grouped imports, `snake_case` functions/variables, `PascalCase` classes, and uppercase constants. Use type hints and docstrings where they clarify contracts; avoid unrelated formatting churn.
- Use standard-library tooling and APIs compatible with Python 3.9+. Update README, CONTRIBUTING, and CI together when changing supported versions.
- Keep imports free of server startup, startup behind `if __name__ == "__main__":`, paths independent of the shell directory, and cleanup explicit through context managers. Catch expected errors at useful boundaries while preserving unexpected failures for diagnosis.
- Preserve loopback binding, explicit public-asset serving, symlink refusal, and denial of private paths and listings. CORS is not access control. Keep request state local because the server is threaded; this server is for development only.

## Completion

- Run relevant checks from [CONTRIBUTING.md](CONTRIBUTING.md#running-tests) after code changes (and `python3 scripts/build_plugin.py` + `--check` after any edit in `src/`). Add regression coverage for translation selection, scope, message, and restore fixes; assert observable writes and absence of writes on rejected input, failures, and navigation races.
- Exercise shipped `plugin/` files and mock external boundaries. Keep stubs faithful, including HTML defaults; mocked setters cannot prove Penpot styling, layout, fonts, or recovery.
- Update the document that owns the changed behavior: `README.md` for usage/JSON, `docs/PROJECT_CONTEXT.md` for architecture, `docs/API_REVIEW.md` for Penpot API notes, and `CONTRIBUTING.md` for build/test workflow.
- Report changes, checks actually run, and remaining limitations. Distinguish mocked tests, in-memory HTTP checks, real Penpot results, and remote CI; leave unperformed validation explicit.
- Keep private design text, dictionaries, credentials, and identifying screenshots out of commits, fixtures, logs, and reports. Use sanitized examples.
- Do not apply a license or remove prototype status without explicit owner approval; see [README.md](README.md#license).
- Publish, deploy, submit to the Plugin Hub, or push directly to `main` (or force-push) only with the user's explicit approval. Pushing non-destructively to a feature/fix/chore branch does not require extra approval.
