import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isInside } from "@waoss/workspace";

/**
 * git goes wherever the repository says. A folder you downloaded can point that at
 * another repository or work tree, and a diff would then print files from outside the
 * project. Ordinary clones, linked worktrees and submodules pass; nothing else does.
 */
export async function isOrdinaryRepository(
  root: string,
  reportedTop: string,
  reportedGitDir: string,
): Promise<boolean> {
  const top = await realpath(path.resolve(root, reportedTop));
  const gitDir = await realpath(path.resolve(root, reportedGitDir));
  // The work tree has to be the project or one of its parents.
  if (!isInside(top, root)) return false;

  const pointer = await readFile(path.join(gitDir, "commondir"), "utf8").catch(() => undefined);
  const commonDir =
    pointer === undefined ? gitDir : await realpath(path.resolve(gitDir, pointer.trim()));
  if ((await hasLinks(gitDir)) || (await hasLinks(commonDir))) return false;

  const dotGit = path.join(top, ".git");
  const entry = await lstat(dotGit).catch(() => undefined);
  if (entry?.isDirectory()) return gitDir === dotGit && commonDir === dotGit;
  if (!entry?.isFile()) return false;

  // A linked worktree: the main repository holds its data and points back here.
  if (gitDir === path.join(commonDir, "worktrees", path.basename(gitDir))) {
    const back = await readFile(path.join(gitDir, "gitdir"), "utf8").catch(() => "");
    return (await realpath(path.resolve(gitDir, back.trim())).catch(() => "")) === dotGit;
  }
  // A submodule: its data lives inside the .git of a parent folder.
  const [parent = "", module] = gitDir.split(`${path.sep}.git${path.sep}modules${path.sep}`);
  return module !== undefined && commonDir === gitDir && isInside(parent, top);
}

/** A symlink inside a git directory can borrow another repository's branches or index. */
async function hasLinks(gitDir: string): Promise<boolean> {
  for (const name of ["HEAD", "index", "objects", "packed-refs", "refs"]) {
    const entry = await lstat(path.join(gitDir, name)).catch(() => undefined);
    if (entry?.isSymbolicLink()) return true;
  }
  const options = { recursive: true, withFileTypes: true } as const;
  const refs = await readdir(path.join(gitDir, "refs"), options).catch(() => []);
  return refs.some((entry) => entry.isSymbolicLink());
}
