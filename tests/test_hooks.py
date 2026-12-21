"""Unit tests for workspace hook guardrails in .agents/hooks/guardrails.py."""

import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch


REPO_ROOT = Path(__file__).resolve().parents[1]
HOOKS_JSON = REPO_ROOT / ".agents" / "hooks.json"
GUARDRAILS_PATH = REPO_ROOT / ".agents" / "hooks" / "guardrails.py"

SPEC = importlib.util.spec_from_file_location("guardrails", GUARDRAILS_PATH)
guardrails = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(guardrails)


class HooksConfigTests(unittest.TestCase):
    def test_hooks_json_is_valid_and_references_existing_script(self):
        config = json.loads(HOOKS_JSON.read_text(encoding="utf-8"))
        self.assertIn("protect-generated-plugin", config)
        self.assertIn("guard-git-push", config)
        self.assertIn("check-plugin-build", config)
        self.assertTrue(GUARDRAILS_PATH.is_file())


class ProtectGeneratedHookTests(unittest.TestCase):
    def test_denies_absolute_and_relative_generated_plugin_edits(self):
        plugin_js = str(REPO_ROOT / "plugin" / "plugin.js")
        for payload in (
            {"toolCall": {"args": {"Path": plugin_js}}},
            {"cwd": str(REPO_ROOT), "toolCall": {"args": {"Path": "plugin/plugin.js"}}},
            {"cwd": str(REPO_ROOT / "plugin"), "toolCall": {"args": {"TargetFile": "./plugin.js"}}},
        ):
            with self.subTest(payload=payload):
                result = guardrails.handle_protect_generated(payload)
                self.assertEqual(result["decision"], "deny")
                self.assertIn("build_plugin.py", result["reason"])

    def test_allows_src_and_other_plugin_files(self):
        for rel in ("src/plugin.js", "plugin/ui.js", "plugin/manifest.json", "AGENTS.md"):
            payload = {"cwd": str(REPO_ROOT), "toolCall": {"args": {"Path": rel}}}
            with self.subTest(rel=rel):
                self.assertEqual(guardrails.handle_protect_generated(payload), {"decision": "allow"})


class GuardGitPushHookTests(unittest.TestCase):
    def test_prompts_on_protected_and_destructive_pushes(self):
        for command in (
            "git push origin main",
            "git push origin master",
            "git push origin HEAD:main",
            "git push origin feat/test:refs/heads/main",
            "git -c push.default=current --no-pager push origin main",
            "git status && git push origin main",
            "FOO=1 git push --force-with-lease origin feat/test",
            "git push -f origin feat/test",
            "git push --force origin feat/test",
            "git push origin +feat/test",
            "git push origin --delete feat/test",
            "git push origin :feat/test",
            "git push --tags",
            "git push --all",
            "/usr/bin/git push origin main",
        ):
            with self.subTest(command=command):
                with patch.object(guardrails, "_current_branch", return_value="feat/test"):
                    result = guardrails.handle_guard_git_push(
                        {"toolCall": {"args": {"CommandLine": command}}}
                    )
                self.assertEqual(result["decision"], "force_ask")

    def test_prompts_on_bare_or_head_push_from_main(self):
        for command in ("git push", "git push origin", "git push -u origin HEAD"):
            with self.subTest(command=command):
                with patch.object(guardrails, "_current_branch", return_value="main"):
                    result = guardrails.handle_guard_git_push(
                        {"toolCall": {"args": {"CommandLine": command}}}
                    )
                self.assertEqual(result["decision"], "force_ask")

    def test_allows_non_destructive_feature_branch_pushes(self):
        for command in (
            "git push",
            "git push origin",
            "git push -u origin feat/test",
            "git push origin chore/agent-rules-and-guardrails",
            "git push origin HEAD",
            "git -C /tmp/repo push origin fix/bug",
        ):
            with self.subTest(command=command):
                with patch.object(guardrails, "_current_branch", return_value="feat/test"):
                    result = guardrails.handle_guard_git_push(
                        {"toolCall": {"args": {"CommandLine": command}}}
                    )
                self.assertEqual(result, {"decision": "allow"})

    def test_allows_non_push_commands_and_quoted_mentions(self):
        for command in (
            "git status",
            'git commit -m "do not run git push origin main automatically"',
            'echo "git push origin main"',
            "git log --grep=push",
            "python3 scripts/build_plugin.py --check",
        ):
            with self.subTest(command=command):
                result = guardrails.handle_guard_git_push(
                    {"toolCall": {"args": {"CommandLine": command}}}
                )
                self.assertEqual(result, {"decision": "allow"})


class CheckPluginBuildHookTests(unittest.TestCase):
    def test_allows_when_build_is_up_to_date(self):
        result = guardrails.handle_check_plugin_build(
            {"terminationReason": "NO_TOOL_CALL", "continuationActive": False}
        )
        self.assertEqual(result, {"decision": "allow"})

    def test_continues_when_build_check_fails(self):
        fake_fail = subprocess.CompletedProcess(args=[], returncode=1, stdout="", stderr="out of date")
        with patch.object(guardrails.subprocess, "run", return_value=fake_fail):
            result = guardrails.handle_check_plugin_build(
                {"terminationReason": "NO_TOOL_CALL", "continuationActive": False}
            )
        self.assertEqual(result["decision"], "continue")
        self.assertIn("build_plugin.py", result["reason"])

    def test_skips_when_continuation_active_or_not_normal_completion(self):
        with patch.object(guardrails.subprocess, "run") as mock_run:
            self.assertEqual(
                guardrails.handle_check_plugin_build(
                    {"terminationReason": "NO_TOOL_CALL", "continuationActive": True}
                ),
                {"decision": "allow"},
            )
            self.assertEqual(
                guardrails.handle_check_plugin_build(
                    {"terminationReason": "USER_CANCELED", "continuationActive": False}
                ),
                {"decision": "allow"},
            )
            mock_run.assert_not_called()

    def test_cli_entrypoint_round_trips_json(self):
        proc = subprocess.run(
            [sys.executable, str(GUARDRAILS_PATH), "protect-generated"],
            input=json.dumps({"cwd": str(REPO_ROOT), "toolCall": {"args": {"Path": "plugin/plugin.js"}}}),
            capture_output=True,
            text=True,
            check=True,
        )
        output = json.loads(proc.stdout)
        self.assertEqual(output["decision"], "deny")


if __name__ == "__main__":
    unittest.main()
