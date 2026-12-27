import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { fromFsError, WorkspaceError } from "./errors.js";

export interface ResolvedPath {
  /** Absolute path with every symlink already followed. Use this to open the file. */
  absolute: string;
  /** Relative to the root, as requested, with "/" separators. "" is the root. */
  relative: string;
  /** Relative path of what will actually be opened. Differs when symlinks are involved. */
  realRelative: string;
  exists: boolean;
}

export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  if (relative === "..") return false;
  return !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function checkInput(input: string): void {
  if (input.includes("\0")) {
    throw new WorkspaceError("invalid_path", input, "The path contains a null byte.");
  }
  if (path.isAbsolute(input)) {
    throw new WorkspaceError(
      "outside_workspace",
      input,
      "Use a path relative to the project root, not an absolute path.",
    );
  }
  // Windows opens "name.", "name " and "name::$DATA" as "name", which would dodge exclusions.
  if (process.platform === "win32" && input.split(/[\\/]/).some(isWindowsAlias)) {
    throw new WorkspaceError("invalid_path", input, "The path is not a valid Windows file name.");
  }
}

function isWindowsAlias(segment: string): boolean {
  if (segment === "." || segment === "..") return false;
  return segment.includes(":") || /[. ]$/.test(segment);
}

/**
 * Resolves `input` under `root` (which must already be a real path) one segment at
 * a time, so no symlink can lead outside, including one that points nowhere yet.
 */
export async function resolveInside(root: string, input: string): Promise<ResolvedPath> {
  checkInput(input);
  const requested = path.resolve(root, input);
  const outside = () =>
    new WorkspaceError("outside_workspace", input, `${input} is outside the project.`);
  if (!isInside(root, requested)) throw outside();

  let current = root;
  let exists = true;
  for (const segment of path.relative(root, requested).split(path.sep).filter(Boolean)) {
    const next = path.join(current, segment);
    const stats = exists
      ? await lstat(next).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw fromFsError(error, input);
        })
      : undefined;
    if (!stats) {
      exists = false;
      current = next;
      continue;
    }

    current = await realpath(next).catch((error: unknown) => {
      // A dangling link: writing "through" it would create a file wherever it points.
      throw new WorkspaceError("unsafe_symlink", input, `${input} is a broken symlink.`, {
        cause: error,
      });
    });
    if (!isInside(root, current)) {
      if (!stats.isSymbolicLink()) throw outside();
      throw new WorkspaceError("unsafe_symlink", input, `${input} links outside the project.`);
    }
  }

  return {
    absolute: current,
    relative: toPosix(path.relative(root, requested)),
    realRelative: toPosix(path.relative(root, current)),
    exists,
  };
}
