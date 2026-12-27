import { matchesGlob, matchSegment, WorkspaceError } from "@waoss/workspace";
import { z } from "zod";
import { defineTool } from "../tool.js";

const MAX_FILE_MATCHES = 200;
const MAX_TEXT_MATCHES = 100;
const MAX_FILES_SEARCHED = 5000;

/** A pattern with a "/" is matched against the whole path, otherwise against the file name. */
function fileMatcher(pattern: string): (path: string) => boolean {
  const lower = pattern.toLowerCase();
  if (lower.includes("/")) return (path) => matchesGlob(lower, path.toLowerCase());
  return (path) => matchSegment(lower, path.slice(path.lastIndexOf("/") + 1).toLowerCase());
}

export const searchFilesTool = defineTool({
  name: "search_files",
  description: 'Find files by name, for example "*.test.ts" or "src/**/*.py".',
  permission: "read",
  input: z.strictObject({
    pattern: z.string().min(1).max(200),
    path: z.string().default(".").describe("Folder to search in."),
  }),
  output: z.object({ matches: z.array(z.string()), truncated: z.boolean() }),
  async handler({ pattern, path }, { workspace, signal }) {
    const matches = fileMatcher(pattern);
    const found: string[] = [];
    for await (const file of workspace.files(path)) {
      signal.throwIfAborted();
      if (!matches(file)) continue;
      if (found.length === MAX_FILE_MATCHES) return { matches: found, truncated: true };
      found.push(file);
    }
    return { matches: found, truncated: false };
  },
});

export const searchTextTool = defineTool({
  name: "search_text",
  // Plain text only: a regular expression written by a model could hang the process.
  description: "Find a piece of text (not a regular expression) in the project's files.",
  permission: "read",
  input: z.strictObject({
    query: z.string().min(1).max(500),
    path: z.string().default(".").describe("Folder to search in."),
    filePattern: z.string().max(200).optional().describe('Only search files like "*.ts".'),
    caseSensitive: z.boolean().default(false),
  }),
  output: z.object({
    matches: z.array(z.object({ path: z.string(), line: z.number(), text: z.string() })),
    truncated: z.boolean(),
    skippedFiles: z.number(),
  }),
  async handler({ query, path, filePattern, caseSensitive }, { workspace, signal }) {
    const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
    const needle = fold(query);
    const include = filePattern ? fileMatcher(filePattern) : () => true;
    const matches: { path: string; line: number; text: string }[] = [];
    let skippedFiles = 0;
    let searched = 0;

    for await (const file of workspace.files(path)) {
      signal.throwIfAborted();
      if (!include(file)) continue;
      if (searched++ === MAX_FILES_SEARCHED) return { matches, truncated: true, skippedFiles };

      let content: string;
      try {
        const read = await workspace.readFile(file);
        content = read.content;
        if (read.truncated) skippedFiles++; // Only the beginning gets searched.
      } catch (error) {
        if (!(error instanceof WorkspaceError)) throw error;
        skippedFiles++; // Binary or unreadable.
        continue;
      }

      for (const [index, line] of content.split("\n").entries()) {
        const at = fold(line).indexOf(needle);
        if (at < 0) continue;
        if (matches.length === MAX_TEXT_MATCHES) return { matches, truncated: true, skippedFiles };
        const from = Math.max(0, at - 80);
        matches.push({ path: file, line: index + 1, text: line.slice(from, from + 200).trim() });
      }
    }
    return { matches, truncated: false, skippedFiles };
  },
});
