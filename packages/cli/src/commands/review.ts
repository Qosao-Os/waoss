import { isSerious, reviewChanges, type Review } from "@waoss/agents";
import {
  mergeChanges,
  toErrorInfo,
  WaossError,
  type AgentEvent,
  type FileChange,
  type ModelProvider,
} from "@waoss/core";
import { createProvider } from "@waoss/providers";
import { collectGitChanges } from "@waoss/tools";
import { line, type CliIO } from "../io.js";
import {
  createRegistry,
  openProject,
  settingsFor,
  type AgentFlags,
  type Project,
} from "../project.js";
import { createRenderer } from "../render.js";
import { formatReview } from "../task.js";

export type ReviewFlags = AgentFlags & { staged?: boolean; rulesOnly?: boolean; json?: boolean };

export async function review(flags: ReviewFlags, io: CliIO): Promise<number> {
  const project = await openProject(flags, io);
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  process.on("SIGINT", interrupt);
  try {
    const outcome = await reviewWorkingTree(project, flags, io, abort.signal, flags.json);
    if (flags.json) line(io.stdout, JSON.stringify(outcome, null, 2));
    else line(io.stdout, formatReview(outcome));
    if (abort.signal.aborted) return 130;
    return outcome.findings.some(isSerious) ? 1 : 0;
  } finally {
    process.off("SIGINT", interrupt);
  }
}

/** What to look at: uncommitted git changes, or without git, the last thing WAOSS did. */
export async function changesToReview(
  project: Project,
  io: CliIO,
  staged = false,
): Promise<FileChange[]> {
  try {
    const found = await collectGitChanges(project.workspace, io.env, { staged });
    if (found.skipped > 0) {
      line(io.stderr, `${found.skipped} file(s) skipped: excluded, binary or too large.`);
    }
    return found.changes;
  } catch (error) {
    const code = error instanceof WaossError ? error.code : "";
    if (staged || !["not_a_git_repository", "git_unavailable"].includes(code)) throw error;
    const last = (await project.journal.list()).find((set) => !set.undoneAt);
    if (!last) {
      line(io.stderr, "No git repository here, and WAOSS has not changed anything yet.");
      return [];
    }
    line(io.stderr, `No git repository here, so this reviews the last task: ${last.label}`);
    return mergeChanges(last.changes);
  }
}

export async function reviewWorkingTree(
  project: Project,
  flags: ReviewFlags,
  io: CliIO,
  signal: AbortSignal,
  quiet = false,
): Promise<Review> {
  const changes = await changesToReview(project, io, flags.staged);
  let provider: ModelProvider | undefined;
  if (!flags.rulesOnly && changes.length > 0) {
    try {
      provider = createProvider(settingsFor(flags, project, io.env));
    } catch (error) {
      line(io.stderr, `Only the built-in checks ran: ${toErrorInfo(error).message}`);
    }
  }
  const render = createRenderer(io, { quiet: true });
  const onEvent = (event: AgentEvent) => {
    if (!quiet && event.type !== "run_finished") render(event);
  };
  const tools = createRegistry(project, { ...flags, readOnly: true }, io);
  return reviewChanges({ changes, provider, tools, signal, onEvent });
}
