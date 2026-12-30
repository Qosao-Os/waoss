# Security model

WAOSS assumes three things may be hostile: the project folder, the model's output and
the model server. Text from GitHub issues counts as hostile too.

## What is enforced

- **Files.** Paths must stay in the project after symlinks are resolved. Secret files are
  excluded by name. `.git` and `waoss.config.json` are never writable.
- **Permissions.** Writing, deleting, running and committing need approval or an explicit
  flag. Pushing and opening pull requests always need approval.
- **Project config.** It can restrict but not grant. It cannot set a server URL or a
  provider, and cannot allow commands.
- **git.** Hooks, fsmonitor, external diff, textconv and filters that came with the
  folder are switched off, and so is a signing program named there. A repository that
  points at another repository or work tree is refused. A push is refused when the
  folder's own git settings would redirect it or start a program.
- **Keys.** Each key goes only to its own server, is not passed to test or command
  processes, and is scrubbed from errors and tool output. The GitHub token is not put on
  a command line.
- **Dashboard.** Listens on `127.0.0.1` only. Data needs a random token made at start.
  Requests with another host name or origin are refused.
- **Optional Docker execution.** `--sandbox-image` runs tests and commands with no
  network, a read-only container filesystem, dropped capabilities, and memory, CPU and
  process limits. The image must already exist locally.
- **Terminal and browser.** Control and direction-changing characters from the model are
  shown as text. The dashboard never inserts them as HTML.

## What is not

- **No sandbox by default.** Without `--sandbox-image`, an approved test run or command
  has your user's host access.
- **Container limits.** Docker is not a perfect security boundary. A container command
  can read and modify every file in the mounted project, including files excluded from
  the model's direct file tools. It cannot reach other host paths through the mount, but
  Docker or the kernel may have vulnerabilities. Use a disposable VM for hostile code.
- **No default image.** Container mode is opt-in. The image must include the tools your
  project needs and is run without network access; WAOSS does not fetch it for you.
- **Undo covers files WAOSS wrote or deleted.** It does not reverse what a command or a
  test did, and it does not undo commits or pushes.
- **`testCommand` comes from the project.** Read it before you approve it.
- **Prompt injection.** A file or an issue can tell the model to do something else.
  Permissions limit what that can achieve. They cannot make the model ignore it. Avoid
  the `--allow-` options when working on an issue a stranger wrote.
- **What the model sees is sent to your provider.** Exclusions go by file name. A secret
  pasted into `notes.txt` is only caught if it looks like a known key format.
- **History is stored on your disk.** `~/.waoss` holds earlier versions of changed
  files, conversations and notes, readable only by your user. Delete the folder to clear
  it, or set `WAOSS_HOME` to keep it elsewhere.
- **The dashboard address is a password.** Anyone on the same machine who has it can
  approve commands. Other apps on a phone can reach `127.0.0.1`, so keep the address to
  yourself.
- **Local races and hard links.** Another program on your machine can swap files between
  a check and a read, and a hard link to an outside file cannot be told apart.

Add your own patterns with `exclude` in the config file.
