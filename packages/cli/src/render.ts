import { printable, type AgentEvent, type ExecutionResult } from "@waoss/core";
import type { CliIO } from "./io.js";

/** Model text goes to stdout. Everything about the run goes to stderr. */
export function createRenderer(
  io: CliIO,
  options: { quiet?: boolean } = {},
): (event: AgentEvent) => void {
  let midLine = false;
  const endLine = () => {
    if (midLine) io.stdout.write("\n");
    midLine = false;
  };
  const note = (text: string) => {
    endLine();
    io.stderr.write(`${text}\n`);
  };

  return (event) => {
    switch (event.type) {
      case "text_delta": {
        const text = printable(event.delta);
        if (options.quiet || !text) return;
        io.stdout.write(text);
        midLine = !text.endsWith("\n");
        return;
      }
      case "model_response":
        // Other parts of the program print between turns, so a reply ends its own line.
        endLine();
        return;
      case "tool_started":
        note(`→ ${event.call.name} ${subject(event.call.arguments)}`.trimEnd());
        return;
      case "tool_finished":
        if (!event.record.ok) note(`  ✗ ${event.record.errorCode}`);
        return;
      case "model_retry": {
        const seconds = (event.delayMs / 1000).toFixed(1);
        note(`  model call failed, retrying in ${seconds}s: ${printable(event.error.message)}`);
        return;
      }
      case "run_finished":
        note(`\n${summary(event.result)}`);
        return;
    }
  };
}

/** The one argument worth showing next to a tool's name. */
export function subject(raw: string): string {
  try {
    const args = JSON.parse(raw || "{}") as Record<string, unknown> | null;
    const command = args?.["command"];
    if (Array.isArray(command))
      return printable(command.join(" ")).replace(/\n/g, " ").slice(0, 80);
    const value =
      args?.["query"] ?? args?.["pattern"] ?? args?.["path"] ?? args?.["name"] ?? args?.["title"];
    return typeof value === "string" ? printable(value).replace(/\n/g, " ").slice(0, 80) : "";
  } catch {
    return ""; // The registry reports bad arguments. There is just nothing to show.
  }
}

function summary(result: ExecutionResult): string {
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const parts = [
    outcome(result),
    plural(result.iterations, "model call"),
    plural(result.toolCalls.length, "tool call"),
  ];
  if (result.usage) {
    parts.push(`${result.usage.inputTokens} tokens in, ${result.usage.outputTokens} out`);
  }
  parts.push(`${(result.durationMs / 1000).toFixed(1)}s`);
  return parts.join(" · ");
}

function outcome({ status, limit, error }: ExecutionResult): string {
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  if (limit) return `stopped at the ${limit.replace("_", " ")} limit`;
  return `${status.replace("_", " ")}${error ? `: ${printable(error.message)}` : ""}`;
}
