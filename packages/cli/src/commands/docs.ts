import { printable, toErrorInfo, WaossError } from "@waoss/core";
import { createProvider } from "@waoss/providers";
import { collectFacts, renderApi, renderReadme, renderSetup } from "../docgen.js";
import { line, type CliIO } from "../io.js";
import { openProject, settingsFor, type AgentFlags, type Project } from "../project.js";
import { runIn } from "./run.js";

const TARGETS = { readme: "README.md", api: "docs/API.md", setup: "docs/SETUP.md" } as const;
type Kind = keyof typeof TARGETS;

export type DocsFlags = AgentFlags & { offline?: boolean; force?: boolean };

export async function docs(kinds: string[], flags: DocsFlags, io: CliIO): Promise<number> {
  const unknown = kinds.find((kind) => !Object.hasOwn(TARGETS, kind));
  if (unknown) {
    throw new WaossError(
      "unknown_document",
      `Unknown document "${unknown}". Use readme, api or setup.`,
    );
  }
  const wanted = (kinds.length ? [...new Set(kinds)] : Object.keys(TARGETS)) as Kind[];
  const project = await openProject(flags, io);
  const facts = await collectFacts(project.workspace, project.config.testCommand);
  const links = { api: wanted.includes("api"), setup: wanted.includes("setup") };
  const drafts: Record<Kind, string> = {
    readme: renderReadme(facts, links),
    api: renderApi(facts),
    setup: renderSetup(facts),
  };

  let offline = flags.offline;
  if (!offline) {
    try {
      createProvider(settingsFor(flags, project, io.env));
    } catch (error) {
      line(io.stderr, `No model to write with (${toErrorInfo(error).message})`);
      line(io.stderr, "Writing from the code alone instead.");
      offline = true;
    }
  }
  if (offline) return writeDrafts(project, wanted, drafts, flags, io);

  if (!io.interactive && !flags.allowWrite) {
    throw new WaossError("no_terminal", "Add --allow-write, or use --offline.");
  }
  const sections = wanted.map((kind) => `--- ${TARGETS[kind]}\n${drafts[kind].slice(0, 8000)}`);
  const task = [
    `Write these documents for this project: ${wanted.map((kind) => TARGETS[kind]).join(", ")}.`,
    "Read the source before you describe what it does. Do not invent commands, options or features.",
    "If a document exists, keep what is still correct. Write for a person who is new to the project.",
    "Below are drafts generated from the code, to use as facts.",
    "",
    ...sections,
  ].join("\n");
  return runIn(project, task, { ...flags, test: false }, io);
}

/** Never overwrites a document you wrote, unless told to. */
async function writeDrafts(
  project: Project,
  wanted: Kind[],
  drafts: Record<Kind, string>,
  flags: DocsFlags,
  io: CliIO,
): Promise<number> {
  const { workspace, journal } = project;
  const recorder = journal.begin(`docs: ${wanted.join(", ")}`);
  for (const kind of wanted) {
    let target: string = TARGETS[kind];
    if (!flags.force && (await workspace.resolve(target)).exists) {
      target = target.replace(/\.md$/, ".generated.md");
      line(io.stderr, `${TARGETS[kind]} exists, so writing ${target}. --force replaces it.`);
    }
    await workspace.checkWritable(target);
    let before: string | null = null;
    if ((await workspace.resolve(target)).exists) {
      const current = await workspace.readFile(target);
      if (current.truncated) {
        throw new WaossError("file_too_large", `${target} is too large to replace safely.`);
      }
      before = current.content;
    }
    if (before === drafts[kind]) {
      line(io.stdout, printable(`${target} is already up to date`));
      continue;
    }
    await recorder.record({ path: target, before, after: drafts[kind] });
    await workspace.writeFile(target, drafts[kind]);
    line(io.stdout, printable(`Wrote ${target}`));
  }
  return 0;
}
