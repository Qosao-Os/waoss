import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { fromFsError, WorkspaceError } from "./errors.js";
import { createExclusionMatcher, DEFAULT_IGNORED, DEFAULT_SECRETS } from "./exclusions.js";
import { resolveInside, type ResolvedPath } from "./paths.js";

// Not available on Windows, where they are simply left out.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCKING = constants.O_NONBLOCK ?? 0;

// Writing into .git can plant hooks, and the config file controls what agents may do.
const ALWAYS_READ_ONLY = [".git", "waoss.config.json"];

export interface WorkspaceOptions {
  root: string;
  /** Extra exclusion patterns, on top of the defaults. */
  exclude?: readonly string[];
  /** More files that can be read but never written. .git and waoss.config.json always are. */
  readOnly?: readonly string[];
  /** Turns off the built-in exclusions. Never do this for a model-driven agent. */
  defaultExclusions?: boolean;
  maxReadBytes?: number;
  maxWriteBytes?: number;
}

export interface FileContent {
  path: string;
  content: string;
  /** True when the file is larger than maxReadBytes. */
  truncated: boolean;
}

export interface WriteReport {
  path: string;
  bytes: number;
  created: boolean;
}

export interface DirectoryEntry {
  path: string;
  type: "file" | "directory" | "symlink";
}

export interface Listing {
  entries: DirectoryEntry[];
  truncated: boolean;
  /** Sub-folders that could not be opened. */
  unreadable: string[];
}

export class Workspace {
  readonly root: string;
  private readonly excluded: (relativePath: string) => boolean;
  private readonly isReadOnly: (relativePath: string) => boolean;
  private readonly maxReadBytes: number;
  private readonly maxWriteBytes: number;

  private constructor(root: string, options: WorkspaceOptions) {
    const defaults =
      options.defaultExclusions === false ? [] : [...DEFAULT_IGNORED, ...DEFAULT_SECRETS];
    this.root = root;
    this.excluded = createExclusionMatcher([...defaults, ...(options.exclude ?? [])]);
    this.isReadOnly = createExclusionMatcher([...ALWAYS_READ_ONLY, ...(options.readOnly ?? [])]);
    this.maxReadBytes = options.maxReadBytes ?? 1024 * 1024;
    this.maxWriteBytes = options.maxWriteBytes ?? 1024 * 1024;
  }

  static async open(options: WorkspaceOptions): Promise<Workspace> {
    try {
      const root = await realpath(path.resolve(options.root));
      if (!(await stat(root)).isDirectory()) {
        throw new WorkspaceError(
          "not_a_directory",
          options.root,
          `${options.root} is not a directory.`,
        );
      }
      return new Workspace(root, options);
    } catch (error) {
      throw fromFsError(error, options.root);
    }
  }

  isExcluded(relativePath: string): boolean {
    return this.excluded(relativePath);
  }

  /** The single gate every file operation goes through. */
  async resolve(input: string): Promise<ResolvedPath> {
    const target = await resolveInside(this.root, input);
    if (this.excluded(target.relative) || this.excluded(target.realRelative)) {
      throw new WorkspaceError("excluded_path", input, `${input} is excluded from the workspace.`);
    }
    return target;
  }

  /** Throws if a write to this path would be refused. */
  async checkWritable(input: string): Promise<void> {
    await this.resolveWritable(input);
  }

  async readFile(input: string): Promise<FileContent> {
    const target = await this.resolve(input);
    // Non-blocking, so opening a named pipe returns at once instead of hanging.
    const handle = await open(target.absolute, constants.O_RDONLY | NO_FOLLOW | NON_BLOCKING).catch(
      (error: unknown) => {
        throw fromFsError(error, input);
      },
    );
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) {
        throw new WorkspaceError("not_a_file", input, `${input} is not a regular file.`);
      }
      const buffer = Buffer.alloc(Math.min(stats.size, this.maxReadBytes));
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      const truncated = stats.size > this.maxReadBytes;
      const content = decodeUtf8(buffer.subarray(0, length), truncated, input);
      return { path: target.relative, content, truncated };
    } finally {
      await handle.close();
    }
  }

  async writeFile(input: string, content: string): Promise<WriteReport> {
    const bytes = Buffer.byteLength(content);
    if (bytes > this.maxWriteBytes) {
      throw new WorkspaceError(
        "file_too_large",
        input,
        `Writes are limited to ${this.maxWriteBytes} bytes.`,
      );
    }
    const target = await this.resolveWritable(input);
    try {
      await mkdir(path.dirname(target.absolute), { recursive: true });
      const flags = constants.O_WRONLY | constants.O_CREAT | NO_FOLLOW | NON_BLOCKING;
      const handle = await open(target.absolute, flags, 0o644);
      try {
        if (!(await handle.stat()).isFile()) {
          throw new WorkspaceError("not_a_file", input, `${input} is not a regular file.`);
        }
        await handle.truncate(0);
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      throw fromFsError(error, input);
    }
    return { path: target.relative, bytes, created: !target.exists };
  }

  /** Removes one regular file. Folders and symlinks are left alone. */
  async deleteFile(input: string): Promise<{ path: string; mode: number }> {
    const target = await this.resolveWritable(input);
    try {
      // lstat the path as asked: deleting through a link would remove its target.
      const entry = await lstat(path.resolve(this.root, input));
      if (!entry.isFile()) {
        throw new WorkspaceError("not_a_file", input, `${input} is not a regular file.`);
      }
      await unlink(target.absolute);
      return { path: target.relative, mode: entry.mode & 0o777 };
    } catch (error) {
      throw fromFsError(error, input);
    }
  }

  async createDirectory(input: string): Promise<void> {
    const target = await this.resolveWritable(input);
    await mkdir(target.absolute, { recursive: true }).catch((error: unknown) => {
      throw fromFsError(error, input);
    });
  }

  async list(
    input = ".",
    options: { recursive?: boolean; maxDepth?: number; maxEntries?: number } = {},
  ): Promise<Listing> {
    const { recursive = false, maxDepth = 8, maxEntries = 500 } = options;
    const listing: Listing = { entries: [], truncated: false, unreadable: [] };
    for await (const entry of this.walk(input, recursive ? maxDepth : 0, listing.unreadable)) {
      if (listing.entries.length >= maxEntries) {
        listing.truncated = true;
        break;
      }
      listing.entries.push(entry);
    }
    return listing;
  }

  /** Every readable file below `input`. Symlinks are not followed. */
  async *files(input = "."): AsyncGenerator<string> {
    for await (const entry of this.walk(input, 32, [])) {
      if (entry.type === "file") yield entry.path;
    }
  }

  private async resolveWritable(input: string): Promise<ResolvedPath> {
    const target = await this.resolve(input);
    if (this.isReadOnly(target.relative) || this.isReadOnly(target.realRelative)) {
      throw new WorkspaceError("read_only_path", input, `${input} is read-only for agents.`);
    }
    return target;
  }

  private async *walk(
    input: string,
    maxDepth: number,
    unreadable: string[],
  ): AsyncGenerator<DirectoryEntry> {
    const start = await this.resolve(input);
    const queue = [{ absolute: start.absolute, relative: start.relative, depth: 0 }];
    // Breadth first: the array grows while we iterate, and one deep folder cannot hide its siblings.
    for (const directory of queue) {
      let children;
      try {
        children = await readdir(directory.absolute, { withFileTypes: true });
      } catch (error) {
        if (directory.depth === 0) throw fromFsError(error, input);
        unreadable.push(directory.relative);
        continue;
      }
      children.sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) {
        const relative = directory.relative ? `${directory.relative}/${child.name}` : child.name;
        if (this.excluded(relative)) continue;
        if (child.isSymbolicLink()) {
          yield { path: relative, type: "symlink" };
        } else if (child.isFile()) {
          yield { path: relative, type: "file" };
        } else if (child.isDirectory()) {
          yield { path: relative, type: "directory" };
          if (directory.depth < maxDepth) {
            const absolute = path.join(directory.absolute, child.name);
            queue.push({ absolute, relative, depth: directory.depth + 1 });
          }
        }
      }
    }
  }
}

// Strict decoding: silently replacing bytes would corrupt the file on the next write.
function decodeUtf8(data: Buffer, truncated: boolean, input: string): string {
  const binary = new WorkspaceError("binary_file", input, `${input} is not a UTF-8 text file.`);
  if (data.includes(0)) throw binary;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    // `stream` holds back a character that the size limit cut in half.
    return decoder.decode(data, { stream: truncated });
  } catch {
    throw binary;
  }
}
