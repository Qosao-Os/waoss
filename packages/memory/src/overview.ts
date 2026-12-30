import path from "node:path";
import { printable } from "@waoss/core";
import type { Workspace } from "@waoss/workspace";

const LANGUAGES: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".jsx": "JavaScript",
  ".py": "Python",
  ".go": "Go",
  ".rs": "Rust",
  ".java": "Java",
  ".kt": "Kotlin",
  ".c": "C",
  ".h": "C",
  ".cpp": "C++",
  ".cs": "C#",
  ".rb": "Ruby",
  ".php": "PHP",
  ".swift": "Swift",
  ".sh": "Shell",
  ".html": "HTML",
  ".css": "CSS",
  ".md": "Markdown",
};

export interface Overview {
  name?: string;
  description?: string;
  /** All readable files, up to the scan limit. */
  files: string[];
  truncated: boolean;
  languages: { name: string; files: number }[];
  topLevel: string[];
  scripts: Record<string, string>;
  dependencies: string[];
  packageManager?: "npm" | "pnpm" | "yarn" | "bun";
  manifests: string[];
}

export async function scanProject(workspace: Workspace, maxFiles = 3000): Promise<Overview> {
  const files: string[] = [];
  let truncated = false;
  for await (const file of workspace.files()) {
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    files.push(file);
  }

  const counts = new Map<string, number>();
  for (const file of files) {
    const language = LANGUAGES[path.extname(file).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const listing = await workspace.list(".");
  const has = (name: string) => listing.entries.some((entry) => entry.path === name);
  const manifestNames = [
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "go.mod",
    "Cargo.toml",
  ];

  const overview: Overview = {
    files,
    truncated,
    languages: [...counts]
      .map(([name, total]) => ({ name, files: total }))
      .sort((a, b) => b.files - a.files),
    topLevel: listing.entries.map((entry) => entry.path + (entry.type === "directory" ? "/" : "")),
    scripts: {},
    dependencies: [],
    manifests: manifestNames.filter(has),
  };

  if (has("package.json")) {
    try {
      const manifest = JSON.parse((await workspace.readFile("package.json")).content) as Record<
        string,
        unknown
      >;
      if (typeof manifest["name"] === "string") overview.name = manifest["name"];
      if (typeof manifest["description"] === "string")
        overview.description = manifest["description"];
      for (const [name, script] of Object.entries(manifest["scripts"] ?? {})) {
        if (typeof script === "string") overview.scripts[name] = script;
      }
      overview.dependencies = Object.keys(manifest["dependencies"] ?? {});
    } catch {
      // A broken package.json should not stop the scan. The rest is still true.
    }
    overview.packageManager = has("pnpm-lock.yaml")
      ? "pnpm"
      : has("yarn.lock")
        ? "yarn"
        : has("bun.lockb") || has("bun.lock")
          ? "bun"
          : "npm";
  }
  return overview;
}

/** A few lines saying what the project is, small enough to send with every task. */
export function describeOverview(overview: Overview, maxChars = 2000): string {
  const lines: string[] = [];
  if (overview.name) {
    lines.push(`Name: ${overview.name}${overview.description ? ` - ${overview.description}` : ""}`);
  }
  const languages = overview.languages.slice(0, 4).map((l) => `${l.name} (${l.files})`);
  if (languages.length) lines.push(`Languages: ${languages.join(", ")}`);
  if (overview.topLevel.length)
    lines.push(`Top level: ${overview.topLevel.slice(0, 30).join(" ")}`);
  const scripts = Object.keys(overview.scripts);
  if (scripts.length) {
    lines.push(`${overview.packageManager ?? "npm"} scripts: ${scripts.slice(0, 15).join(", ")}`);
  }
  if (overview.dependencies.length) {
    lines.push(`Dependencies: ${overview.dependencies.slice(0, 25).join(", ")}`);
  }
  return printable(lines.join("\n")).slice(0, maxChars);
}
