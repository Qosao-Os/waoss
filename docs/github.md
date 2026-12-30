# GitHub

WAOSS finds the repository from the `origin` remote. For another one, set
`WAOSS_GITHUB_REPO=owner/name`.

```sh
export GITHUB_TOKEN=...      # or GH_TOKEN
waoss issues
waoss issue 12
waoss fix 12
```

A token is needed for private repositories and for anything that writes. A fine-grained
token limited to the one repository, with read and write on contents, issues and pull
requests, is enough.

## From a fix to a pull request

```sh
waoss fix 12
waoss agent --continue
> make a branch, commit the change and open a pull request
```

Each step asks on its own: creating the branch, the commit, the push and the pull
request. The push and the pull request cannot be pre-approved.

- Commits include only the files named, and git hooks are not run.
- WAOSS never pushes `main` or `master`, and never forces a push.
- With a token, the push goes over https. Without one, it uses your SSH setup.

For GitHub Enterprise, set `WAOSS_GITHUB_API` to its API address and
`WAOSS_GITHUB_REPO` to the repository. Issues and pull requests work there. `git_push`
only knows `github.com`, so push by hand.

Issue text is written by other people. See [security](security.md).
