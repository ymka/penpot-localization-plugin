"""Workspace lifecycle hooks enforcing mechanical project guardrails."""

import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
from typing import Any, Dict, List


REPO_ROOT = Path(__file__).resolve().parents[2]
GENERATED_PLUGIN = (REPO_ROOT / "plugin" / "plugin.js").resolve()
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build_plugin.py"

SHELL_SEPARATORS = {";", "&&", "||", "|", "&", "\n", "(", ")"}
ENV_ASSIGNMENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=.*$")
WRAPPER_COMMANDS = {"env", "command", "time"}
GIT_VALUE_FLAGS = {
    "-C",
    "-c",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--super-prefix",
    "--config-env",
    "--exec-path",
}
GIT_PUSH_VALUE_FLAGS = {"--repo", "-o", "--push-option", "--receive-pack", "--exec"}
GIT_PUSH_DANGEROUS_FLAGS = {
    "-f",
    "--force",
    "--force-with-lease",
    "--force-if-includes",
    "--all",
    "--mirror",
    "--tags",
    "--delete",
    "-d",
    "--prune",
}
PROTECTED_BRANCHES = {"main", "master"}
GIT_PUSH_FALLBACK_RE = re.compile(r"(?:^|[;&|\n])\s*git\b[^\n;&|]*\bpush\b")


def is_generated_plugin_path(raw_path: str, cwd: str = "") -> bool:
    """Return True when raw_path points to the generated plugin/plugin.js file."""
    if not raw_path or not isinstance(raw_path, str):
        return False
    candidate = Path(raw_path)
    if not candidate.is_absolute():
        base = Path(cwd) if cwd else REPO_ROOT
        candidate = base / candidate
    try:
        resolved = candidate.resolve(strict=False)
    except OSError:
        return False
    return resolved == GENERATED_PLUGIN


def _split_shell_commands(command_line: str) -> List[List[str]]:
    lexer = shlex.shlex(command_line, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.whitespace = " \t\r"
    commands: List[List[str]] = []
    current: List[str] = []
    for token in lexer:
        if token in SHELL_SEPARATORS or "\n" in token:
            if current:
                commands.append(current)
                current = []
        else:
            current.append(token)
    if current:
        commands.append(current)
    return commands


def _current_branch(git_dir: Path) -> str:
    try:
        result = subprocess.run(
            ["git", "-C", str(git_dir), "symbolic-ref", "--short", "HEAD"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
    except OSError:
        return ""
    return result.stdout.strip() if result.returncode == 0 else ""


def _normalize_branch_name(ref: str) -> str:
    if ref.startswith("refs/heads/"):
        return ref[len("refs/heads/"):]
    return ref


def _push_segment_requires_approval(tokens: List[str], cwd: str = "") -> bool:
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if ENV_ASSIGNMENT_RE.match(token) or token in WRAPPER_COMMANDS:
            index += 1
            continue
        break
    if index >= len(tokens):
        return False

    executable = os.path.basename(tokens[index])
    if executable != "git":
        return False
    index += 1

    git_dir = Path(cwd) if cwd else REPO_ROOT
    while index < len(tokens):
        token = tokens[index]
        if token == "--":
            index += 1
            break
        if token == "-C" and index + 1 < len(tokens):
            candidate = Path(tokens[index + 1])
            git_dir = candidate if candidate.is_absolute() else git_dir / candidate
            index += 2
            continue
        if token in GIT_VALUE_FLAGS:
            index += 2
            continue
        if token.startswith("-"):
            index += 1
            continue
        if token != "push":
            return False
        index += 1
        break
    else:
        return False

    positionals: List[str] = []
    has_repo_flag = False
    after_double_dash = False
    while index < len(tokens):
        token = tokens[index]
        if not after_double_dash and token == "--":
            after_double_dash = True
            index += 1
            continue
        if not after_double_dash and token.startswith("-"):
            flag_name = token.split("=", 1)[0]
            if flag_name in GIT_PUSH_DANGEROUS_FLAGS:
                return True
            if flag_name == "--repo":
                has_repo_flag = True
            if token in GIT_PUSH_VALUE_FLAGS:
                index += 2
                continue
            index += 1
            continue
        positionals.append(token)
        index += 1

    refspecs = positionals if has_repo_flag else positionals[1:]
    if not refspecs:
        branch = _current_branch(git_dir)
        return not branch or branch in PROTECTED_BRANCHES

    for refspec in refspecs:
        if refspec.startswith("+") or refspec.startswith(":"):
            return True
        dest = refspec.split(":", 1)[1] if ":" in refspec else refspec
        if not dest:
            return True
        dest = _normalize_branch_name(dest)
        if dest == "HEAD":
            branch = _current_branch(git_dir)
            if not branch or branch in PROTECTED_BRANCHES:
                return True
        elif dest in PROTECTED_BRANCHES:
            return True
    return False


def requires_git_push_approval(command_line: str, cwd: str = "") -> bool:
    """Return True when a shell command pushes to a protected branch or uses destructive flags."""
    if not command_line or not isinstance(command_line, str):
        return False
    try:
        segments = _split_shell_commands(command_line)
    except ValueError:
        return bool(GIT_PUSH_FALLBACK_RE.search(command_line))
    return any(_push_segment_requires_approval(segment, cwd) for segment in segments)


def handle_protect_generated(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Block direct edits to generated plugin/plugin.js."""
    args = payload.get("toolCall", {}).get("args", {})
    if not isinstance(args, dict):
        return {"decision": "allow"}
    raw_path = args.get("Path") or args.get("TargetFile") or ""
    cwd = payload.get("cwd") or ""
    if is_generated_plugin_path(raw_path, cwd):
        return {
            "decision": "deny",
            "reason": (
                "plugin/plugin.js is generated from src/. "
                "Edit files in src/ and run `python3 scripts/build_plugin.py` instead."
            ),
        }
    return {"decision": "allow"}


def handle_guard_git_push(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Require explicit approval for pushing to main/master or destructive pushes."""
    args = payload.get("toolCall", {}).get("args", {})
    if not isinstance(args, dict):
        return {"decision": "allow"}
    command_line = args.get("CommandLine") or ""
    cwd = payload.get("cwd") or ""
    if requires_git_push_approval(command_line, cwd):
        return {
            "decision": "force_ask",
            "reason": (
                "Pushing directly to main/master or running a force/destructive push "
                "requires explicit user approval (see AGENTS.md)."
            ),
        }
    return {"decision": "allow"}


def handle_check_plugin_build(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Verify plugin/plugin.js is synchronized with src/ before stopping."""
    if payload.get("terminationReason") != "NO_TOOL_CALL":
        return {"decision": "allow"}
    if payload.get("continuationActive"):
        return {"decision": "allow"}

    result = subprocess.run(
        [sys.executable, str(BUILD_SCRIPT), "--check"],
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    if result.returncode != 0:
        return {
            "decision": "continue",
            "reason": (
                "plugin/plugin.js is out of date with src/. "
                "Run `python3 scripts/build_plugin.py`, verify with "
                "`python3 scripts/build_plugin.py --check`, and run the relevant tests."
            ),
        }
    return {"decision": "allow"}


HANDLERS = {
    "protect-generated": handle_protect_generated,
    "guard-git-push": handle_guard_git_push,
    "check-plugin-build": handle_check_plugin_build,
}


def main(argv: List[str]) -> int:
    if len(argv) != 2 or argv[1] not in HANDLERS:
        sys.stderr.write(f"Usage: {argv[0]} <{'|'.join(HANDLERS)}>\n")
        return 2
    raw = sys.stdin.read().strip()
    payload = json.loads(raw) if raw else {}
    if not isinstance(payload, dict):
        payload = {}
    response = HANDLERS[argv[1]](payload)
    json.dump(response, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
