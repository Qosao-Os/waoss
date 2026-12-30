# Providers

| Name         | Address                          | Key                  |
| ------------ | -------------------------------- | -------------------- |
| `openai`     | `https://api.openai.com/v1`      | `OPENAI_API_KEY`     |
| `openrouter` | `https://openrouter.ai/api/v1`   | `OPENROUTER_API_KEY` |
| `groq`       | `https://api.groq.com/openai/v1` | `GROQ_API_KEY`       |
| `ollama`     | `http://localhost:11434/v1`      | none                 |
| `lmstudio`   | `http://localhost:1234/v1`       | none                 |

```sh
waoss use ollama a-model-you-have-pulled    # saved for next time
waoss --provider groq -m some-model run "..."   # just this once
```

For any other OpenAI-compatible server:

```sh
export WAOSS_API_KEY=key-if-it-needs-one
waoss use custom some-model --base-url https://llm.example.internal/v1
```

`WAOSS_PROVIDER`, `WAOSS_BASE_URL` and `WAOSS_MODEL` do the same from the environment.

## Which key goes where

Each service's key is sent to that service and nowhere else. An address you type gets
`WAOSS_API_KEY`, never your OpenAI or Groq key. A project file cannot set an address at
all.

## Adapters

- `responses`: OpenAI's Responses API, used for `openai`. Nothing is stored on the
  server (`store: false`), and encrypted reasoning travels with the history.
- `chat-completions`: the older, widely copied format, used for everything else.

Override the choice with `WAOSS_API` or `--api`.

Compatible servers differ. Tool calling in particular depends on both the server and the
model, so try a small read-only task first. The adapters are tested against a fake
server that imitates these formats, not against every real product.

Keys are only sent over plain `http` to your own machine. For a trusted network, set
`WAOSS_ALLOW_INSECURE_HTTP=1`. Redirects are never followed.

## Writing your own

Implement `generate`, and `stream` if you can.

```ts
import type { ModelProvider, ModelRequest, ModelResponse } from "@waoss/core";
import { createProviderRegistry } from "@waoss/providers";

class Echo implements ModelProvider {
  readonly id = "echo";
  constructor(readonly model: string) {}

  async generate({ messages }: ModelRequest): Promise<ModelResponse> {
    const content = messages.at(-1)?.content ?? "";
    return { content, toolCalls: [], finishReason: "stop", model: this.model };
  }
}

export const providers = createProviderRegistry().register("echo", ({ model }) => new Echo(model));
```

Throw `ProviderError` with `retryable: true` for failures worth trying again, and stop
work when the `signal` you are given aborts. `examples/custom-provider` is a longer one
that calls tools.
