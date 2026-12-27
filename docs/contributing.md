# Working on the code

Setup and pull request rules are in [CONTRIBUTING.md](../CONTRIBUTING.md). This page says
where things go.

- A new built-in tool: `packages/tools/src/builtin`, added to `createBuiltinTools`.
- A new provider: `packages/providers/src`, registered in `registry.ts`. Test it against
  `tests/helpers/fake-server.ts`.
- Agent behaviour: `packages/agents/src`. Test it with `ScriptedProvider`, which replays
  replies you write by hand.
- Anything that touches a path, a process or a key needs a test for the refusal, not only
  for the success.

Keep packages pointing one way (see [architecture](architecture.md)). `core` depends on
nothing in the repository.
