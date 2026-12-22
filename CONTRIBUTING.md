# Contributing

Read [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) before making changes and follow the [coding standards](AGENTS.md#implementation-standards) and [branch naming convention](AGENTS.md#branch-naming). Keep changes focused and dependency-light, add regression coverage for behavioral fixes, and update documentation when behavior or architecture changes.

## Building the plugin

Edit Penpot adapter code in [`src/`](src/). After changing those files, regenerate [`plugin/plugin.js`](plugin/plugin.js) and commit it with the source changes:

```sh
python3 scripts/build_plugin.py
```

Verify that `plugin/plugin.js` matches `src/` without rewriting it:

```sh
python3 scripts/build_plugin.py --check
```

## Running tests

Requires Node.js 22+ and Python 3.9+ with no dependencies to install. From the repository root:

```sh
python3 scripts/build_plugin.py --check
node --test tests/*.test.cjs
python3 -m unittest discover -s tests -p 'test_*.py' -v
```

| Suite | Coverage and boundary |
| --- | --- |
| [`tests/plugin.test.cjs`](tests/plugin.test.cjs) | Shipped `plugin/plugin.js` with mocked Penpot proxies, storage, history, and plugin data. |
| [`tests/ui.test.cjs`](tests/ui.test.cjs) | Shipped `plugin/ui.js` and `plugin/index.html` wired to the adapter, with mocked DOM/Penpot boundaries and real `Blob` byte reads. |
| [`tests/test_server.py`](tests/test_server.py) | Actual `server.py` request handler over in-memory HTTP connections. |
| [`tests/test_hooks.py`](tests/test_hooks.py) | Workspace hook config and `.agents/hooks/guardrails.py` CLI/handler unit tests. |

[GitHub Actions](.github/workflows/tests.yml) runs all three commands on pull requests and pushes to `main` (Node.js 22, Python 3.9 and 3.14). Automated tests mock Penpot and browser boundaries; verify visual layout, fonts, and undo behavior directly in Penpot on a disposable design file when relevant.

## Reporting issues

For bug reports, include the plugin revision, Penpot/browser versions, scope, expected result, and a minimal sanitized fixture. Keep private dictionaries, credentials, and design content out of commits and reports.

For a suspected vulnerability, avoid posting sensitive details in a public issue. Use GitHub private vulnerability reporting if enabled, or request a private contact without disclosing exploit details publicly.

For license status, see [README](README.md#license).
