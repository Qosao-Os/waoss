# Changelog

## 0.2.0 - 2026-12-30

Added

- Interactive assistant that keeps project context, with `--continue` and in-session
  commands for switching model, undo, review and memory
- Code review: built-in checks on every change, optional model review, `waoss review`,
  and a keep-or-undo question
- Agent team: coder, tester, debugger and reviewer (`waoss team`)
- Web dashboard (`waoss dashboard`)
- GitHub: issues, `waoss fix`, branches, commits, push and pull requests
- Undo for files WAOSS changed (`waoss undo`, `waoss changes`)
- Tests run after changes, with up to two attempts to fix failures
- Memory for preferences, project overview and recent tasks
- Provider presets for OpenAI, OpenRouter, Groq, Ollama and LM Studio (`waoss use`)
- Lite mode and a setup script for Termux
- `delete_file` and `run_command` tools, with separate permissions for deleting,
  commands, git and publishing
- Documentation generator (`waoss docs`)
- Optional Docker sandbox for test and command execution

Changed

- `waoss init` writes `delete` and `command` permissions as well
- `run` and `agent` now save the conversation and the previous file contents in
  `~/.waoss`

## 0.1.0

First version.

- Agent loop with limits, retries, cancellation and events
- Adapters for the Responses API and Chat Completions
- Tool registry with permissions, and built-in file, search, git and test tools
- Workspace that keeps file access inside one project
- `waoss` command: init, run, agent, providers, models, tools, doctor, version
