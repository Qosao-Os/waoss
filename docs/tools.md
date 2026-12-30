# Tools

| Tool                         | Permission | Notes                                         |
| ---------------------------- | ---------- | --------------------------------------------- |
| `read_file`                  | read       | Long files are read in windows of lines       |
| `list_directory`             | read       |                                               |
| `search_files`               | read       | Glob with `*`, `?`, `**`                      |
| `search_text`                | read       | Plain text, not regular expressions           |
| `git_status`, `git_diff`     | read       | Excluded files are counted, never shown       |
| `write_file`                 | write      | Replaces the whole file and shows a diff      |
| `delete_file`                | delete     | Text files up to 1 MB, so undo can restore    |
| `run_tests`                  | execute    | Only when `testCommand` is set                |
| `run_command`                | command    | One program and its arguments, no shell       |
| `git_create_branch`          | git        |                                               |
| `git_commit`                 | git        | Only files named one by one                   |
| `git_push`                   | publish    | Never `main` or `master`                      |
| `github_list_issues`         | read       | Only in a project with a GitHub `origin`      |
| `github_get_issue`           | read       | The text is other people's: see security docs |
| `github_create_pull_request` | publish    |                                               |

## Permissions

Each permission is `allow`, `ask` or `deny`. The default is allow for read, ask for the
rest. `ask` calls your `approve` function. If there is none, the tool is neither offered
to the model nor run.

```ts
import { createBuiltinTools, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";

const workspace = await Workspace.open({ root: ".", exclude: ["fixtures/private"] });

export const tools = new ToolRegistry({
  workspace,
  approve: async (request) => {
    console.log(request.summary);
    return request.permission === "write";
  },
}).register(...createBuiltinTools({ tests: { command: ["pnpm", "test"] } }));
```

## Commands

`run_command` asks every time, unless you named the program yourself with
`--allow-command` or `allowedCommands` in your own settings. A project cannot do that.

Even an allowed program asks again when an argument points outside the project or at a
secret file, or hands an interpreter code to run (`node -e`, `python -c`). Shells always
ask. `sudo`, `su` and `doas` never run.

Allowing a program means trusting everything it can do. `npm`, `node` or `make` can run
any code in the project, so allowing one of them is close to allowing everything.

## Your own tools

`defineTool` takes a name, a description, a permission, a Zod `input` schema and a
`handler`. `output`, `timeoutMs` and `describe` (the text shown when asking) are optional.

```ts
import { defineTool, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { z } from "zod";

const countLines = defineTool({
  name: "count_lines",
  description: "Count the lines in a text file.",
  permission: "read",
  input: z.strictObject({ path: z.string() }),
  async handler({ path }, { workspace }) {
    // Reading through the workspace keeps the path inside the project.
    const { content } = await workspace.readFile(path);
    return { lines: content.split("\n").length };
  },
});

const workspace = await Workspace.open({ root: "." });
export const tools = new ToolRegistry({ workspace }).register(countLines);
```

- Pick the permission by what the tool can do, not by what you expect it to do.
- Reach files through `context.workspace`. `node:fs` skips every protection.
- A tool that changes files should call `context.recorder?.record(...)` first, or undo
  will not know about the change.
- Pass `context.signal` to anything slow.

The registry cannot stop a handler that ignores the signal or blocks the event loop.
It only stops waiting for it.
