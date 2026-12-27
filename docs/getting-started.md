# Getting started

Follow the install steps in the [README](../README.md#install), then:

```sh
export WAOSS_MODEL=your-model-id
export OPENAI_API_KEY=your-key        # or WAOSS_BASE_URL for your own server
pnpm waoss -C path/to/project doctor --online
```

`doctor` tells you what is missing. `--online` also contacts the model server.

## Commands

| Command      | What it does                                        |
| ------------ | --------------------------------------------------- |
| `init`       | Write `waoss.config.json` (`--force` to replace it) |
| `run <task>` | Do one task and exit                                |
| `agent`      | Interactive session. `/clear`, `/help`, `/exit`     |
| `tools`      | List tools and who may use them                     |
| `providers`  | Show adapters and your current settings             |
| `models`     | Ask the server which models it has                  |
| `doctor`     | Check the setup                                     |
| `version`    | Print the version                                   |

Every command has `--help`. These options go with any of them: `-C <dir>`, `-m <model>`,
`--base-url <url>`, `--api <responses|chat-completions>`.

`run` and `agent` also take:

- `--allow-write` and `--allow-execute` to skip the questions
- `--read-only` to rule out changes entirely
- `--max-iterations <n>` and `--timeout <seconds>`

## Scripts and CI

Without a terminal nothing can be approved, so writes and test runs are refused unless
you pass the `--allow-` flags. `run --json` prints the whole result.

| Exit code | Meaning            |
| --------- | ------------------ |
| 0         | Completed          |
| 1         | Failed             |
| 2         | Stopped at a limit |
| 124       | Timed out          |
| 130       | Cancelled          |

"Completed" means the model finished talking, not that it was right. Read the diff.
