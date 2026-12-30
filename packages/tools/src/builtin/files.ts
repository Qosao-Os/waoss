import { stat } from "node:fs/promises";
import { diffLines, REDACTED, WaossError } from "@waoss/core";
import { WorkspaceError, type Workspace } from "@waoss/workspace";
import { z } from "zod";
import { defineTool } from "../tool.js";

/** How much of a file one read returns. Keeps results inside the agent's limit. */
const MAX_READ_CHARS = 24_000;

export const readFileTool = defineTool({
  name: "read_file",
  description:
    "Read a text file in the project. Long files come back in pieces: ask for the next one with startLine.",
  permission: "read",
  input: z.strictObject({
    path: z.string().describe("Path relative to the project root."),
    startLine: z.number().int().min(1).default(1),
    maxLines: z.number().int().min(1).max(2000).default(1000),
  }),
  output: z.object({
    path: z.string(),
    content: z.string(),
    startLine: z.number(),
    endLine: z.number(),
    totalLines: z.number(),
    truncated: z.boolean(),
  }),
  async handler({ path, startLine, maxLines }, { workspace }) {
    const file = await workspace.readFile(path);
    const endsWithNewline = file.content.endsWith("\n");
    const lines = file.content.split("\n");
    if (endsWithNewline) lines.pop();

    const selected: string[] = [];
    let size = 0;
    let cutLine = false;
    for (const line of lines.slice(startLine - 1, startLine - 1 + maxLines)) {
      if (size + line.length + 1 > MAX_READ_CHARS) {
        if (selected.length === 0) {
          selected.push(line.slice(0, MAX_READ_CHARS));
          cutLine = true;
        }
        break;
      }
      selected.push(line);
      size += line.length + 1;
    }

    const endLine = startLine + selected.length - 1;
    const reachedEnd = endLine >= lines.length;
    return {
      path: file.path,
      content: selected.join("\n") + (reachedEnd && endsWithNewline ? "\n" : ""),
      startLine,
      endLine,
      totalLines: lines.length,
      truncated: file.truncated || cutLine || !reachedEnd,
    };
  },
});

export const writeFileTool = defineTool({
  name: "write_file",
  description:
    "Create a file, or replace the whole of an existing one. Always send the complete new content.",
  permission: "write",
  input: z.strictObject({
    path: z.string().describe("Path relative to the project root."),
    content: z.string(),
  }),
  output: z.object({ path: z.string(), bytes: z.number(), created: z.boolean() }),
  async describe({ path, content }, { workspace }) {
    const before = await readExisting(workspace, path);
    if (before === undefined) {
      // The final newline does not start another line.
      const added = content
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => `+${line}`);
      return [`New file ${path}`, ...added].join("\n");
    }
    return `Change ${path}\n${diffLines(before, content)}`;
  },
  async handler({ path, content }, { workspace, recorder }) {
    const before = await readExisting(workspace, path);
    // The model only ever saw the placeholder, so writing it back would destroy the real value.
    if (occurrences(content, REDACTED) > occurrences(before ?? "", REDACTED)) {
      throw new WaossError(
        "redacted_content",
        `The new content contains "${REDACTED}", which would replace a real value. Edit around it by hand.`,
      );
    }
    const { relative } = await workspace.resolve(path);
    await recorder?.record({ path: relative, before: before ?? null, after: content });
    return workspace.writeFile(path, content);
  },
});

export const deleteFileTool = defineTool({
  name: "delete_file",
  description: "Delete one text file.",
  permission: "delete",
  input: z.strictObject({
    path: z.string().describe("Path relative to the project root."),
  }),
  output: z.object({ path: z.string(), deleted: z.boolean() }),
  async describe({ path }, { workspace }) {
    const before = await readExisting(workspace, path);
    if (before === undefined) return `Delete ${path} (it does not exist)`;
    const removed = before
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => `-${line}`);
    return [`Delete ${path}`, ...removed].join("\n");
  },
  async handler({ path }, { workspace, recorder }) {
    // Reading first limits deletion to files that can be put back.
    const before = await readExisting(workspace, path);
    if (before === undefined) throw new WaossError("not_found", `${path} does not exist.`);
    const { relative, absolute } = await workspace.resolve(path);
    const mode = (await stat(absolute)).mode & 0o777;
    await recorder?.record({ path: relative, before, after: null, mode });
    await workspace.deleteFile(path);
    return { path: relative, deleted: true };
  },
});

/** The current text of a file we are about to replace, or undefined if it is new. */
async function readExisting(workspace: Workspace, path: string): Promise<string | undefined> {
  await workspace.checkWritable(path);
  try {
    const file = await workspace.readFile(path);
    if (file.truncated) {
      throw new WaossError("file_too_large", `${path} is too large to replace safely.`);
    }
    return file.content;
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "not_found") return undefined;
    throw error;
  }
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

export const listDirectoryTool = defineTool({
  name: "list_directory",
  description: 'List files and folders. Folders end with "/", symlinks with "@".',
  permission: "read",
  input: z.strictObject({
    path: z.string().default(".").describe("Folder relative to the project root."),
    recursive: z.boolean().default(false),
  }),
  output: z.object({
    entries: z.array(z.string()),
    truncated: z.boolean(),
    unreadable: z.array(z.string()),
  }),
  async handler({ path, recursive }, { workspace }) {
    const listing = await workspace.list(path, { recursive });
    const suffix = { directory: "/", symlink: "@", file: "" };
    return {
      entries: listing.entries.map((entry) => entry.path + suffix[entry.type]),
      truncated: listing.truncated,
      unreadable: listing.unreadable,
    };
  },
});
