# Providers

Two adapters are included.

- `responses`: OpenAI's Responses API. Used by default for `api.openai.com`. Nothing is
  stored on the server (`store: false`), and encrypted reasoning travels with the history.
- `chat-completions`: the older, widely copied format. Used by default for any other
  base URL.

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
