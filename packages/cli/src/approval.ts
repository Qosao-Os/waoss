import { createInterface } from "node:readline/promises";
import { printable } from "@waoss/core";
import type { Approver } from "@waoss/tools";
import type { CliIO } from "./io.js";

export type Ask = (question: string, signal: AbortSignal) => Promise<string>;

/** Shows what the tool wants to do. Only "y" or "yes" allows it. */
export function createApprover(io: CliIO, ask: Ask): Approver {
  return async ({ tool, summary, signal }) => {
    io.stderr.write(`\n${printable(summary).replace(/^/gm, "  ")}\n`);
    const answer = await ask(`Allow ${tool}? [y/N] `, signal);
    return /^\s*y(es)?\s*$/i.test(answer);
  };
}

/** Holds the terminal just long enough to ask one question. */
export function askOnce(io: CliIO, onInterrupt: () => void): Ask {
  return async (question, signal) => {
    const terminal = createInterface({ input: io.stdin, output: io.stderr });
    const closed = new AbortController();
    terminal.on("close", () => closed.abort());
    terminal.on("SIGINT", onInterrupt);
    try {
      const either = AbortSignal.any([signal, closed.signal]);
      return await terminal.question(question, { signal: either });
    } catch (error) {
      // Input ended before there was an answer. That counts as "no".
      if (closed.signal.aborted && !signal.aborted) return "";
      throw error;
    } finally {
      terminal.close();
    }
  };
}
