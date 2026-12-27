# Agents

```ts
import { Agent } from "@waoss/agents";
import type { ModelProvider, ToolRuntime } from "@waoss/core";

export async function review(provider: ModelProvider, tools: ToolRuntime) {
  const agent = new Agent({ provider, tools, limits: { maxIterations: 10 } });
  const stop = new AbortController();

  const first = await agent.run("Summarise the open changes.", {
    signal: stop.signal,
    onEvent: (event) => {
      if (event.type === "tool_started") console.log(event.call.name);
    },
  });

  // Pass the messages back to continue the same conversation.
  return agent.run("Which of them is riskiest?", { history: first.messages });
}
```

## Limits

| Limit                | Default | What happens at the limit     |
| -------------------- | ------- | ----------------------------- |
| `maxIterations`      | 25      | `limit_reached`, `iterations` |
| `maxToolCalls`       | 50      | `limit_reached`, `tool_calls` |
| `timeoutMs`          | 600000  | `timed_out`                   |
| `maxContextChars`    | 400000  | Old tool output is dropped    |
| `maxToolResultChars` | 30000   | The result is shortened       |
| `maxRetries`         | 2       | The run fails                 |

Only errors that may pass on their own are retried, such as rate limits and server
errors. A server that asks for more than a minute's wait ends the run.

Context is counted in characters, not tokens. Only old tool output is trimmed, so a
conversation full of large file writes can still end with `context_size`.

## Instructions

`instructions` is your system prompt. `CODING_INSTRUCTIONS` is a sensible start. Treat
it as guidance for the model, not as a security control: permissions are the control.
