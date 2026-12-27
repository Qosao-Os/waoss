# Tools

| Tool             | Permission | Notes                                    |
| ---------------- | ---------- | ---------------------------------------- |
| `read_file`      | read       | Long files are read in windows of lines  |
| `list_directory` | read       |                                          |
| `search_files`   | read       | Glob with `*`, `?`, `**`                 |
| `search_text`    | read       | Plain text, not regular expressions      |
| `git_status`     | read       |                                          |
| `git_diff`       | read       | Excluded files are counted, never shown  |
| `write_file`     | write      | Replaces the whole file and shows a diff |
| `run_tests`      | execute    | Only when `testCommand` is set           |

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

## Your own tools

`defineTool` takes a name, a description, a permission, a Zod `input` schema and a
`handler`. `output`, `timeoutMs` and `describe` (the text shown when asking) are optional.

- Pick the permission by what the tool can do, not by what you expect it to do.
- Reach files through `context.workspace`. `node:fs` skips every protection.
- Pass `context.signal` to anything slow.

The registry cannot stop a handler that ignores the signal or blocks the event loop.
It only stops waiting for it.
