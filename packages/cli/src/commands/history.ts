import { printable } from "@waoss/core";
import { describeOverview, memoryPrompt, scanProject } from "@waoss/memory";
import { line, type CliIO } from "../io.js";
import { openProject, type GlobalFlags, type Project } from "../project.js";

const shortDate = (iso: string) => iso.slice(0, 16).replace("T", " ");

export async function showChanges(project: Project, io: CliIO): Promise<void> {
  const sets = await project.journal.list();
  if (sets.length === 0) line(io.stdout, "WAOSS has not changed any files here.");
  for (const set of sets) {
    const files = [...new Set(set.changes.map((change) => change.path))].join(", ");
    const undone = set.undoneAt ? "  (undone)" : "";
    line(io.stdout, printable(`${set.id}  ${shortDate(set.startedAt)}${undone}  ${set.label}`));
    line(io.stdout, printable(`    ${files}`));
  }
}

export async function changes(flags: GlobalFlags, io: CliIO): Promise<number> {
  await showChanges(await openProject(flags, io), io);
  return 0;
}

export async function undoIn(
  project: Project,
  io: CliIO,
  options: { id?: string; force?: boolean } = {},
): Promise<number> {
  const report = await project.journal.undo(project.workspace, options);
  line(io.stdout, printable(`Undoing: ${report.label}`));
  for (const file of report.restored) {
    const done = report.removed.includes(file) ? "removed" : "restored";
    line(io.stdout, printable(`  ${done} ${file}`));
  }
  for (const file of report.conflicts) {
    line(io.stdout, printable(`  kept ${file}: it changed since. --force overwrites it.`));
  }
  for (const { path, reason } of report.failed) {
    line(io.stdout, printable(`  failed ${path}: ${reason}`));
  }
  if (!report.restored.length && !report.conflicts.length && !report.failed.length) {
    line(io.stdout, "  Nothing to change: the files already look as before.");
  }
  return report.conflicts.length || report.failed.length ? 1 : 0;
}

export async function undo(
  id: string | undefined,
  flags: GlobalFlags & { force?: boolean },
  io: CliIO,
): Promise<number> {
  return undoIn(await openProject(flags, io), io, { id, force: flags.force });
}

export async function showMemory(project: Project, io: CliIO): Promise<void> {
  const data = await project.memory.read();
  if (data.notes.length === 0) {
    line(io.stdout, 'No notes. Add one with: waoss memory add "use tabs, not spaces"');
  }
  for (const note of data.notes) line(io.stdout, printable(`${note.id}. ${note.text}`));
  if (data.tasks.length > 0) {
    line(io.stdout, "\nRecent tasks:");
    for (const task of data.tasks.slice(-10)) {
      line(io.stdout, printable(`  ${shortDate(task.at)}  [${task.status}] ${task.task}`));
    }
  }
}

export type MemoryAction = "list" | "add" | "remove" | "clear" | "show";

export async function memory(
  action: MemoryAction,
  words: string[],
  flags: GlobalFlags,
  io: CliIO,
): Promise<number> {
  const project = await openProject(flags, io);
  switch (action) {
    case "list":
      await showMemory(project, io);
      return 0;
    case "add": {
      const id = await project.memory.remember(words.join(" "));
      line(io.stdout, `Saved as note ${id}.`);
      return 0;
    }
    case "remove": {
      const removed = await project.memory.forget(Number(words[0]));
      line(io.stdout, removed ? "Removed." : "There is no note with that number.");
      return removed ? 0 : 1;
    }
    case "clear":
      await project.memory.clear();
      line(io.stdout, "Memory for this project is empty.");
      return 0;
    case "show": {
      const overview = describeOverview(await scanProject(project.workspace));
      const prompt = memoryPrompt(await project.memory.read(), overview);
      line(io.stdout, "This is added to the agent's instructions:\n");
      line(io.stdout, printable(prompt || "(nothing yet)"));
      return 0;
    }
  }
}

export async function showSessions(project: Project, io: CliIO): Promise<void> {
  const sessions = await project.sessions.list();
  if (sessions.length === 0) line(io.stdout, "No saved sessions.");
  for (const session of sessions) {
    line(io.stdout, printable(`${shortDate(session.updatedAt)}  ${session.title}`));
  }
}

export async function sessions(flags: GlobalFlags, io: CliIO): Promise<number> {
  await showSessions(await openProject(flags, io), io);
  return 0;
}
