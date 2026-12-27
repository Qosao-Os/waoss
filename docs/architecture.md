# Architecture

```
cli ──> agents ──> core <── providers
  │                  ↑
  └────> tools ──> workspace
```

`core` holds the types that the other packages agree on: messages, `ModelProvider`,
`ToolRuntime`, limits and results. The agent knows only those interfaces. It does not
know which company runs the model or what a tool touches, which is why both are easy to
replace and easy to fake in tests.

One run goes like this:

1. The task is added to the conversation.
2. The provider is called with the instructions, history and tool schemas.
3. If the reply has no tool calls, the run is complete.
4. Otherwise each call goes to the registry, which validates the arguments, checks
   permission, runs the handler with a timeout and redacts the result.
5. The results are appended and we return to step 2, until a limit is reached.

Every file operation goes through `Workspace`. It is the only place that turns a path
from the model into a path on disk.
