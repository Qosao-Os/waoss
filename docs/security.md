# Security model

WAOSS assumes three things may be hostile: the project folder, the model's output and
the model server.

## What is enforced

- **Files.** Paths must stay in the project after symlinks are resolved. Secret files are
  excluded by name. `.git` and `waoss.config.json` are never writable.
- **Permissions.** Writing and executing need approval or an explicit flag.
- **Project config.** It can restrict but not grant, and cannot set a server URL.
- **git.** Hooks, fsmonitor, external diff, textconv and filters that came with the
  folder are switched off. A repository that points at another repository or work tree
  is refused.
- **Keys.** Each key goes only to its own server, is not passed to test processes, and is
  scrubbed from errors and tool output.
- **Terminal.** Control characters from the model are printed as text.

## What is not

- **No sandbox.** An approved test run executes project code with your user's access,
  including files the model just wrote.
- **`testCommand` comes from the project.** Read it before you approve it.
- **Prompt injection.** A file can tell the model to do something else. Permissions limit
  what that can achieve. They cannot make the model ignore it.
- **What the model sees is sent to your provider.** Exclusions go by file name. A secret
  pasted into `notes.txt` is only caught if it looks like a known key format.
- **Local races and hard links.** Another program on your machine can swap files between
  a check and a read, and a hard link to an outside file cannot be told apart.

Add your own patterns with `exclude` in the config file.
