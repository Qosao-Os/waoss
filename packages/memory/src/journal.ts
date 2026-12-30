import { chmod } from "node:fs/promises";
import path from "node:path";
import {
  mergeChanges,
  toErrorInfo,
  WaossError,
  type ChangeRecorder,
  type FileChange,
} from "@waoss/core";
import { WorkspaceError, type Workspace } from "@waoss/workspace";
import { z } from "zod";
import { newId, prune, readStored, storedIds, writeStored } from "./store.js";

const KEPT_SETS = 50;

const changeSchema = z.object({
  path: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  mode: z.number().optional(),
});

const setSchema = z.object({
  id: z.string(),
  label: z.string(),
  startedAt: z.string(),
  undoneAt: z.string().optional(),
  changes: z.array(changeSchema),
});

/** Everything one task changed, undone together. */
export type ChangeSet = z.infer<typeof setSchema>;

export interface UndoReport {
  id: string;
  label: string;
  restored: string[];
  /** Those in `restored` that the task had created, so undoing removed them. */
  removed: string[];
  /** Edited by someone else since, so left alone. */
  conflicts: string[];
  failed: { path: string; reason: string }[];
}

export class Journal {
  constructor(private readonly directory: string) {}

  /** A recorder for one task. Nothing is stored until it changes something. */
  begin(label: string): ChangeRecorder & { id: string; changes: FileChange[] } {
    const set: ChangeSet = {
      id: newId(),
      label: label.replace(/\s+/g, " ").trim().slice(0, 120),
      startedAt: new Date().toISOString(),
      changes: [],
    };
    return {
      id: set.id,
      changes: set.changes,
      record: async (change) => {
        set.changes.push(change);
        await writeStored(this.file(set.id), set);
        if (set.changes.length === 1) await prune(this.directory, KEPT_SETS);
      },
    };
  }

  async list(): Promise<ChangeSet[]> {
    const sets: ChangeSet[] = [];
    for (const id of await storedIds(this.directory)) {
      const set = await readStored(this.file(id), setSchema);
      if (set) sets.push(set);
    }
    return sets;
  }

  /** Reverts one change set: the one named, or the latest that has not been undone. */
  async undo(
    workspace: Workspace,
    options: { id?: string; force?: boolean } = {},
  ): Promise<UndoReport> {
    const sets = await this.list();
    const set = options.id
      ? sets.find((candidate) => candidate.id === options.id)
      : sets.find((candidate) => !candidate.undoneAt);
    if (!set) {
      const what = options.id
        ? `There is no change set ${options.id}.`
        : "There is nothing to undo.";
      throw new WaossError("nothing_to_undo", what);
    }

    const report: UndoReport = {
      id: set.id,
      label: set.label,
      restored: [],
      removed: [],
      conflicts: [],
      failed: [],
    };
    for (const change of mergeChanges(set.changes).reverse()) {
      try {
        const current = await readCurrent(workspace, change.path);
        if (current === change.before) continue;
        if (current !== change.after && !options.force) {
          report.conflicts.push(change.path);
          continue;
        }
        if (change.before === null) {
          await workspace.deleteFile(change.path);
          report.removed.push(change.path);
        } else {
          await workspace.writeFile(change.path, change.before);
          if (change.mode !== undefined) {
            await chmod(path.join(workspace.root, change.path), change.mode);
          }
        }
        report.restored.push(change.path);
      } catch (error) {
        report.failed.push({ path: change.path, reason: toErrorInfo(error).message });
      }
    }

    if (report.conflicts.length === 0 && report.failed.length === 0) {
      set.undoneAt = new Date().toISOString();
      await writeStored(this.file(set.id), set);
    }
    return report;
  }

  private file(id: string): string {
    return path.join(this.directory, `${id}.json`);
  }
}

/** null when the file is gone. A file that is no longer text counts as changed. */
async function readCurrent(workspace: Workspace, file: string): Promise<string | null | undefined> {
  try {
    const current = await workspace.readFile(file);
    return current.truncated ? undefined : current.content;
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "not_found") return null;
    if (error instanceof WorkspaceError && error.code === "binary_file") return undefined;
    throw error;
  }
}
