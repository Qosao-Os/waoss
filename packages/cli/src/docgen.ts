import path from "node:path";
import { redact } from "@waoss/core";
import { scanProject, type Overview } from "@waoss/memory";
import type { Workspace } from "@waoss/workspace";

export interface ExportedSymbol {
  name: string;
  signature: string;
  doc: string;
}

export interface ProjectFacts {
  overview: Overview;
  name: string;
  description: string;
  nodeVersion?: string;
  /** Names of environment variables the code reads. Never their values. */
  variables: string[];
  modules: { file: string; symbols: ExportedSymbol[] }[];
  testCommand?: readonly string[];
}

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py)$/;
const NOT_API =
  /(^|\/)(tests?|__tests__|examples?|fixtures)\/|\.(test|spec|d|min)\.[cm]?[jt]sx?$|(^|\/)test_\w+\.py$/;
const MAX_SOURCES = 400;

const VARIABLE_READS = [
  /process\.env\.([A-Z][A-Z0-9_]+)/g,
  /(?:process\.)?env\[["']([A-Z][A-Z0-9_]+)["']\]/g,
  /os\.environ(?:\.get\(|\[)\s*["']([A-Z][A-Z0-9_]+)["']/g,
  /os\.getenv\(\s*["']([A-Z][A-Z0-9_]+)["']/g,
];

const TS_EXPORT =
  /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
const PY_EXPORT = /^(?:async\s+def|def|class)\s+([A-Za-z]\w*)/;

export async function collectFacts(
  workspace: Workspace,
  testCommand?: readonly string[],
): Promise<ProjectFacts> {
  const overview = await scanProject(workspace);
  const variables = new Set<string>();
  const modules: ProjectFacts["modules"] = [];

  const sources = overview.files.filter((file) => SOURCE.test(file) && !NOT_API.test(file));
  for (const file of sources.sort().slice(0, MAX_SOURCES)) {
    let text: string;
    try {
      const read = await workspace.readFile(file);
      if (read.truncated) continue;
      text = read.content.replace(/\r\n/g, "\n");
    } catch {
      continue; // Unreadable or not text. Documentation can do without it.
    }
    for (const pattern of VARIABLE_READS) {
      for (const match of text.matchAll(pattern)) variables.add(match[1]!);
    }
    const symbols = file.endsWith(".py") ? pythonSymbols(text) : scriptSymbols(text);
    if (symbols.length > 0) modules.push({ file, symbols });
  }

  let nodeVersion: string | undefined;
  if (overview.manifests.includes("package.json")) {
    try {
      const manifest = JSON.parse((await workspace.readFile("package.json")).content) as {
        engines?: { node?: unknown };
      };
      if (typeof manifest.engines?.node === "string") nodeVersion = manifest.engines.node;
    } catch {
      // The overview already coped with a broken package.json.
    }
  }

  return {
    overview,
    name: overview.name ?? path.basename(workspace.root),
    description: overview.description ?? "",
    nodeVersion,
    variables: [...variables].sort(),
    modules,
    testCommand,
  };
}

/** The first paragraph of the comment directly above line `index`. */
function commentAbove(lines: string[], index: number): string {
  let from = index - 1;
  const last = lines[from]?.trim() ?? "";
  let text: string[];
  if (last.endsWith("*/")) {
    while (from > 0 && !lines[from]!.includes("/*")) from--;
    text = lines.slice(from, index).map((l) =>
      l
        .trim()
        .replace(/^\/\*+\s?|\s*\*+\/$/g, "")
        .replace(/^\*\s?/, ""),
    );
  } else {
    while (from >= 0 && lines[from]!.startsWith("//")) from--;
    text = lines.slice(from + 1, index).map((l) => l.replace(/^\/\/\/?\s?/, ""));
  }
  const paragraph: string[] = [];
  for (const line of text) {
    const trimmed = line.trim();
    if (trimmed.startsWith("@") || (!trimmed && paragraph.length)) break;
    if (trimmed) paragraph.push(trimmed);
  }
  return paragraph.join(" ");
}

function functionSignature(lines: string[], index: number): string {
  let text = "";
  let depth = 0;
  for (const line of lines.slice(index, index + 12)) {
    for (const char of line) {
      if (char === "(") depth++;
      else if (char === ")") depth--;
    }
    text += ` ${line.trim()}`;
    if (depth <= 0 && /[{;]\s*$/.test(line)) break;
  }
  return text.replace(/\s*[{;]\s*$/, "");
}

export function scriptSymbols(text: string): ExportedSymbol[] {
  const lines = text.split("\n");
  const symbols: ExportedSymbol[] = [];
  lines.forEach((line, index) => {
    const match = TS_EXPORT.exec(line);
    if (!match) return;
    const [, kind = "", name = ""] = match;
    const whole = kind.startsWith("function")
      ? functionSignature(lines, index)
      : ["class", "interface", "enum"].includes(kind)
        ? line.replace(/\s*\{.*$/, "")
        : `${kind} ${name}`;
    const signature = whole
      .replace(/^\s*export\s+(default\s+)?(declare\s+)?/, "")
      .replace(/\s+/g, " ")
      .replace(/\( /g, "(")
      .replace(/,? \)/g, ")")
      .trim()
      .slice(0, 240);
    // A function with overloads appears several times.
    if (!symbols.some((symbol) => symbol.name === name)) {
      symbols.push({ name, signature, doc: commentAbove(lines, index) });
    }
  });
  return symbols;
}

export function pythonSymbols(text: string): ExportedSymbol[] {
  const lines = text.split("\n");
  const symbols: ExportedSymbol[] = [];
  lines.forEach((line, index) => {
    const match = PY_EXPORT.exec(line);
    if (!match) return;
    let body = index;
    while (body < index + 12 && !/:\s*(#.*)?$/.test(lines[body] ?? "")) body++;
    let next = body + 1;
    while (next < lines.length && !lines[next]!.trim()) next++;
    let doc = /^\s*[rbu]?("""|''')(.*)$/.exec(lines[next] ?? "")?.[2] ?? "";
    if (!doc && /^\s*("""|''')\s*$/.test(lines[next] ?? "")) doc = lines[next + 1] ?? "";
    symbols.push({
      name: match[1]!,
      signature: line.replace(/:\s*(#.*)?$/, "").trim(),
      doc: doc.replace(/("""|''').*$/, "").trim(),
    });
  });
  return symbols;
}

/** Commands to install, build and run, as far as the manifests say. */
function commands(facts: ProjectFacts): string[] {
  const { overview } = facts;
  const manager = overview.packageManager;
  const lines: string[] = [];
  if (manager) {
    lines.push(`${manager} install`);
    if (overview.scripts["build"]) lines.push(`${manager} run build`);
    if (overview.scripts["start"]) lines.push(`${manager} start`);
  }
  if (overview.manifests.includes("requirements.txt"))
    lines.push("pip install -r requirements.txt");
  else if (overview.manifests.includes("pyproject.toml")) lines.push("pip install -e .");
  if (overview.manifests.includes("go.mod")) lines.push("go build ./...");
  if (overview.manifests.includes("Cargo.toml")) lines.push("cargo build");
  return lines;
}

const block = (lines: readonly string[]) => ["```sh", ...lines, "```"].join("\n");
const cell = (text: string) => redact(text).replace(/\|/g, "\\|").replace(/`/g, "'");

function variableList(facts: ProjectFacts): string[] {
  if (facts.variables.length === 0) return [];
  return [
    "The code reads these environment variables:",
    facts.variables.map((name) => `- \`${name}\``).join("\n"),
  ];
}

export function renderReadme(facts: ProjectFacts, links: { api: boolean; setup: boolean }): string {
  const { overview } = facts;
  const parts = [`# ${facts.name}`];
  if (facts.description) parts.push(facts.description);
  const steps = commands(facts);
  if (steps.length) parts.push("## Getting started", block(steps));
  const scripts = Object.entries(overview.scripts);
  if (scripts.length) {
    const rows = scripts.map(
      ([name, script]) =>
        `| \`${overview.packageManager ?? "npm"} run ${cell(name)}\` | \`${cell(script)}\` |`,
    );
    parts.push("## Scripts", ["| Command | Runs |", "| --- | --- |", ...rows].join("\n"));
  }
  if (overview.topLevel.length) {
    parts.push("## Layout", overview.topLevel.map((entry) => `- \`${cell(entry)}\``).join("\n"));
  }
  if (facts.variables.length) parts.push("## Configuration", ...variableList(facts));
  const more = [
    links.setup && "- [Setup](docs/SETUP.md)",
    links.api && "- [API reference](docs/API.md)",
  ].filter(Boolean);
  if (more.length) parts.push("## Documentation", more.join("\n"));
  return `${parts.join("\n\n")}\n`;
}

export function renderSetup(facts: ProjectFacts): string {
  const parts = [`# Setting up ${facts.name}`];
  const needs = [
    facts.nodeVersion && `- Node.js ${facts.nodeVersion}`,
    facts.overview.packageManager && `- ${facts.overview.packageManager}`,
    facts.overview.languages.some((l) => l.name === "Python") && "- Python 3",
    facts.overview.manifests.includes("go.mod") && "- Go",
    facts.overview.manifests.includes("Cargo.toml") && "- Rust and Cargo",
  ].filter(Boolean);
  if (needs.length) parts.push("## Requirements", needs.join("\n"));
  const steps = commands(facts);
  if (steps.length) parts.push("## Install and run", block(steps));
  if (facts.variables.length) parts.push("## Environment", ...variableList(facts));
  if (facts.testCommand) parts.push("## Tests", block([facts.testCommand.join(" ")]));
  else if (facts.overview.scripts["test"]) {
    parts.push("## Tests", block([`${facts.overview.packageManager ?? "npm"} test`]));
  }
  return `${parts.join("\n\n")}\n`;
}

export function renderApi(facts: ProjectFacts): string {
  const parts = [`# ${facts.name} API`, "Exported names, taken from the source and its comments."];
  for (const { file, symbols } of facts.modules) {
    parts.push(`## ${file}`);
    for (const symbol of symbols) {
      parts.push(
        `### ${symbol.name}`,
        block([symbol.signature]).replace("```sh", file.endsWith(".py") ? "```python" : "```ts"),
      );
      if (symbol.doc) parts.push(redact(symbol.doc));
    }
  }
  if (facts.modules.length === 0) parts.push("No exported names were found.");
  return `${parts.join("\n\n")}\n`;
}
