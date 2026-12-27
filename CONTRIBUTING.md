# Contributing

Thanks for having a look. Small, focused pull requests are the easiest to merge. For
anything large, open an issue first so we can agree on the shape.

```sh
corepack enable
pnpm install
pnpm check     # format, lint, types, tests
```

- Tests never call a real model. Script the replies.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org):
  `fix: keep symlinks inside the workspace`.
- Releases use [semantic versioning](https://semver.org). Before 1.0, a minor version may
  break things, and the changelog says so.
- Add a line to `CHANGELOG.md` when users would notice the change.

Security problems go to [SECURITY.md](SECURITY.md), not the issue tracker.

More on the layout in [docs/contributing.md](docs/contributing.md).
