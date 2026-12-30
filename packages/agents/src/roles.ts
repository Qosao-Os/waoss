import type { ToolRuntime } from "@waoss/core";

export const READ_TOOLS = [
  "read_file",
  "list_directory",
  "search_files",
  "search_text",
  "git_status",
  "git_diff",
];

/** A view of a tool set that offers and runs only the named tools. */
export function restrictTools(tools: ToolRuntime, allowed: readonly string[]): ToolRuntime {
  return {
    specs: () => tools.specs().filter((spec) => allowed.includes(spec.name)),
    run: (call, options) =>
      allowed.includes(call.name)
        ? tools.run(call, options)
        : Promise.resolve({
            ok: false,
            error: { code: "unknown_tool", message: `There is no tool called "${call.name}".` },
          }),
  };
}
