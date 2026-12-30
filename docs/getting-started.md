# Getting started

Follow the install steps in the [README](../README.md#install), then choose a model:

```sh
export OPENAI_API_KEY=your-key
pnpm waoss use openai your-model-id
pnpm waoss -C path/to/project doctor --online
```

`doctor` tells you what is missing. `--online` also contacts the model server.

## Tell it how to test

`waoss init` writes `waoss.config.json` in the project:

```json
{
  "testCommand": ["pnpm", "test"],
  "permissions": { "write": "ask", "delete": "ask", "command": "ask", "execute": "ask" }
}
```

You can also set `model`, `api`, `instructions`, `exclude`, `testEnv`, `limits`,
`autoTest` and `review`.

## Commands

| Command                  | What it does                                              |
| ------------------------ | --------------------------------------------------------- |
| `init`                   | Write `waoss.config.json` (`--force` to replace it)       |
| `run <task>`             | Do one task and exit (`--json` for the full result)       |
| `team <task>`            | The same with a coder, tester, debugger and reviewer      |
| `agent`                  | Interactive session                                       |
| `review`                 | Check uncommitted changes (`--staged`, `--rules-only`)    |
| `changes`                | List what WAOSS has changed                               |
| `undo [id]`              | Take back the last change (`--force` over your own edits) |
| `memory [action]`        | `list`, `add <text>`, `remove <n>`, `clear`, `show`       |
| `sessions`               | List saved conversations                                  |
| `use [provider] [model]` | Show or save your model                                   |
| `issues`                 | List GitHub issues (`--state open\|closed\|all`)          |
| `issue <n>`, `fix <n>`   | Show an issue, or have an agent work on it                |
| `docs [kinds...]`        | Write `readme`, `api`, `setup` (`--offline`, `--force`)   |
| `dashboard`              | Browser interface (`--port <n>`)                          |
| `providers`, `models`    | Providers, and the models yours offers                    |
| `tools`                  | List tools and who may use them                           |
| `doctor`                 | Check the setup                                           |
| `version`                | Print the version                                         |

Every command has `--help`. These options go with any of them: `-C <dir>`, `-m <model>`,
`--provider <name>`, `--base-url <url>`, `--api <responses|chat-completions>`, `--lite`,
`--no-lite` and `--sandbox-image <image>`.

The optional Docker sandbox applies to `run_tests` and `run_command` tools. Pull the image
beforehand; WAOSS never pulls an image automatically:

```sh
docker pull node:22-bookworm-slim
waoss --sandbox-image node:22-bookworm-slim run "Run the tests and explain any failures"
```

Set `WAOSS_SANDBOX_IMAGE` to use the same local image by default. Choose an image that
contains the tools your project needs. The container has no network, a read-only root
filesystem, dropped capabilities, and resource limits. Your project is mounted
read-write; see the [security model](security.md) for what this does and does not isolate.

`run`, `team`, `agent`, `fix`, `docs` and `dashboard` also take:

| Option                      | Meaning                                         |
| --------------------------- | ----------------------------------------------- |
| `--allow-write`             | Edit files without asking                       |
| `--allow-delete`            | Delete files without asking                     |
| `--allow-execute`           | Run the tests without asking                    |
| `--allow-command <program>` | Run this program without asking, repeatable     |
| `--allow-git`               | Branch and commit without asking                |
| `--read-only`               | No changes and no commands                      |
| `--review`, `--no-review`   | Turn the model review on or off                 |
| `--no-test`                 | Do not run the tests after changes              |
| `--continue`                | Carry on from the last conversation             |
| `--max-iterations <n>`      | Most model calls for one task                   |
| `--timeout <seconds>`       | Time limit for one task                         |
| `--sandbox-image <image>`   | Run test and command tools in this Docker image |

## The interactive session

`/team <task>`, `/review`, `/undo`, `/changes`, `/model <id>`, `/provider <name>`,
`/models`, `/remember <text>`, `/memory`, `/forget <n>`, `/sessions`, `/clear`, `/help`
and `/exit`. Ctrl+C stops the task that is running.

## After a change

1. If `testCommand` is set, the tests run. You are asked first. When they fail, the
   agent gets the output and up to two more goes.
2. The built-in checks read the changed lines. With `--review`, the model does too.
3. If there is something serious, or you asked for a review, WAOSS asks whether to keep
   the changes. "No" undoes them.

The files are already written at that point, because the tests need them.

## Your own settings

`~/.waoss/config.json` holds choices that are yours and not a project's. `waoss use`
writes it, and you can edit it:

```json
{
  "provider": "ollama",
  "model": "your-model-id",
  "allowedCommands": ["npm"],
  "sandboxImage": "node:22-bookworm-slim",
  "autoTest": true,
  "review": false,
  "lite": false
}
```

Command line options win over environment variables, which win over this file, which
wins over `waoss.config.json`.

## Scripts and CI

Without a terminal nothing can be approved, so changes are refused unless you pass the
`--allow-` options.

| Exit code | Meaning                                                           |
| --------- | ----------------------------------------------------------------- |
| 0         | Completed                                                         |
| 1         | Failed, or the tests still fail. `review`: serious problems found |
| 2         | Stopped at a limit                                                |
| 3         | `--review` found serious problems and there was nobody to decide  |
| 124       | Timed out                                                         |
| 130       | Cancelled                                                         |

"Completed" means the model finished talking, not that it was right. Read the diff.
