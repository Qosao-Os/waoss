import { WaossError } from "@waoss/core";

export type WorkspaceErrorCode =
  | "invalid_path"
  | "outside_workspace"
  | "excluded_path"
  | "read_only_path"
  | "unsafe_symlink"
  | "not_found"
  | "not_a_file"
  | "not_a_directory"
  | "binary_file"
  | "file_too_large"
  | "io_error";

export class WorkspaceError extends WaossError {
  declare readonly code: WorkspaceErrorCode;
  readonly path: string;

  constructor(code: WorkspaceErrorCode, path: string, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.path = path;
  }
}

/** Turns a Node file system error into a WorkspaceError without leaking absolute paths. */
export function fromFsError(error: unknown, path: string): WorkspaceError {
  if (error instanceof WorkspaceError) return error;
  const code = (error as NodeJS.ErrnoException).code;
  const options = { cause: error };
  switch (code) {
    case "ENOENT":
      return new WorkspaceError("not_found", path, `${path} does not exist.`, options);
    case "ENOTDIR":
      return new WorkspaceError("not_a_directory", path, `${path} is not a directory.`, options);
    case "EISDIR":
      return new WorkspaceError("not_a_file", path, `${path} is a directory.`, options);
    case "ELOOP":
      return new WorkspaceError("unsafe_symlink", path, `${path} is a symlink loop.`, options);
    case "ENAMETOOLONG":
      return new WorkspaceError("invalid_path", path, "The path is too long.", options);
    default:
      return new WorkspaceError("io_error", path, `Could not access ${path} (${code}).`, options);
  }
}
