import { readFile } from "node:fs/promises";
import { REDACTED } from "@waoss/core";
import {
  createBuiltinTools,
  defineTool,
  ToolRegistry,
  type ApprovalRequest,
  type Tool,
  type ToolRegistryOptions,
} from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { makeProject, removeProjects } from "./helpers/project.js";

afterEach(removeProjects);

async function setup(options: Omit<ToolRegistryOptions, "workspace"> = {}, ...extra: Tool[]) {
  const project = await makeProject({ "greet.txt": "hello\nold line\n" });
  const workspace = await Workspace.open({ root: project.root });
  const registry = new ToolRegistry({ workspace, ...options }).register(
    ...createBuiltinTools(),
    ...extra,
  );
  const run = (name: string, args: unknown = {}, signal = new AbortController().signal) => {
    const raw = typeof args === "string" ? args : JSON.stringify(args);
    return registry.run({ id: "1", name, arguments: raw }, { signal });
  };
  return { project, registry, run };
}

const failedWith = (code: string) => ({ ok: false, error: { code } });

/** An approver that records what it was asked and always gives the same answer. */
function approver(answer: boolean) {
  const asked: ApprovalRequest[] = [];
  const approve = async (request: ApprovalRequest) => {
    asked.push(request);
    return answer;
  };
  return { asked, approve };
}

/** A minimal "read" tool for testing the machinery around handlers. */
const probe = (handler: (signal: AbortSignal) => Promise<unknown>, extra: Partial<Tool> = {}) =>
  defineTool({
    name: "probe",
    description: "test tool",
    permission: "read",
    input: z.strictObject({}),
    handler: (_input, { signal }) => handler(signal),
    ...extra,
  });

describe("tool arguments", () => {
  it("rejects arguments that are not JSON", async () => {
    const { run } = await setup();
    expect(await run("read_file", "{path:")).toMatchObject(failedWith("invalid_arguments"));
  });

  it("rejects a misspelled argument instead of ignoring it", async () => {
    const { run } = await setup();
    const outcome = await run("list_directory", { recursve: true });

    expect(outcome).toMatchObject(failedWith("invalid_arguments"));
  });

  it("treats no arguments at all as an empty object", async () => {
    const { run } = await setup();
    expect(await run("list_directory", "")).toMatchObject({ ok: true });
  });

  it("reports a tool that does not exist", async () => {
    const { run } = await setup();
    expect(await run("launch_rocket")).toMatchObject(failedWith("unknown_tool"));
  });
});

describe("permissions", () => {
  const change = { path: "greet.txt", content: "hello\nnew line\n" };

  it("reads without asking", async () => {
    const { asked, approve } = approver(false);
    const { run } = await setup({ approve });

    expect(await run("read_file", { path: "greet.txt" })).toMatchObject({ ok: true });
    expect(asked).toHaveLength(0);
  });

  it("refuses to write when there is nobody to ask", async () => {
    const { project, run } = await setup();

    expect(await run("write_file", change)).toMatchObject(failedWith("permission_denied"));
    expect(await readFile(project.path("greet.txt"), "utf8")).toContain("old line");
  });

  it("does not offer the model tools it could never use", async () => {
    const { registry } = await setup();
    const names = registry.specs().map((spec) => spec.name);

    expect(names).toContain("read_file");
    expect(names).not.toContain("write_file");
  });

  it("shows the change before writing it", async () => {
    const { asked, approve } = approver(true);
    const { project, run } = await setup({ approve });

    expect(await run("write_file", change)).toMatchObject({ ok: true });
    expect(asked[0]?.summary).toContain("-old line\n+new line");
    expect(await readFile(project.path("greet.txt"), "utf8")).toBe(change.content);
  });

  it("writes nothing when the answer is no", async () => {
    const { approve } = approver(false);
    const { project, run } = await setup({ approve });

    expect(await run("write_file", change)).toMatchObject(failedWith("permission_denied"));
    expect(await readFile(project.path("greet.txt"), "utf8")).toContain("old line");
  });

  it("never asks about a denied tool", async () => {
    const { asked, approve } = approver(true);
    const { run } = await setup({ approve, permissions: { write: "deny" } });

    expect(await run("write_file", change)).toMatchObject(failedWith("permission_denied"));
    expect(asked).toHaveLength(0);
  });

  it("does not ask about a write that is bound to fail", async () => {
    const { asked, approve } = approver(true);
    const { run } = await setup({ approve });
    const outcome = await run("write_file", { path: "../escape.txt", content: "x" });

    expect(outcome).toMatchObject(failedWith("outside_workspace"));
    expect(asked).toHaveLength(0);
  });
});

describe("running a tool", () => {
  it("stops one that takes too long and tells it so", async () => {
    let told = false;
    const slow = probe(
      (signal) => new Promise(() => signal.addEventListener("abort", () => (told = true))),
      { timeoutMs: 20 },
    );
    const { run } = await setup({}, slow);

    expect(await run("probe")).toMatchObject(failedWith("timeout"));
    expect(told).toBe(true);
  });

  it("checks the result against the output schema", async () => {
    const wrong = probe(async () => ({ count: "three" }), {
      output: z.object({ count: z.number() }),
    });
    const { run } = await setup({}, wrong);

    expect(await run("probe")).toMatchObject(failedWith("invalid_output"));
  });

  it("turns a thrown error into a result", async () => {
    const broken = probe(async () => {
      throw new Error("disk on fire");
    });
    const { run } = await setup({}, broken);

    expect(await run("probe")).toMatchObject({ ok: false, error: { message: "disk on fire" } });
  });

  it("lets cancellation through", async () => {
    const stuck = probe(() => new Promise(() => {}));
    const { run } = await setup({}, stuck);
    const abort = new AbortController();
    const pending = run("probe", {}, abort.signal);
    abort.abort(new Error("user gave up"));

    await expect(pending).rejects.toThrow("user gave up");
  });

  it("refuses two tools with one name", async () => {
    const { registry } = await setup();
    const clash = probe(async () => 1, { name: "read_file" });

    expect(() => registry.register(clash)).toThrow("already exists");
  });
});

describe("secrets in tool results", () => {
  it("strips known values and things shaped like keys", async () => {
    const chatty = probe(async () => ({
      notes: ["token is hunter2hunter2", "also ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    }));
    const { run } = await setup({ secrets: ["hunter2hunter2"] }, chatty);

    expect(await run("probe")).toEqual({
      ok: true,
      output: { notes: [`token is ${REDACTED}`, `also ${REDACTED}`] },
    });
  });

  it("will not write the placeholder back over the real value", async () => {
    const { approve } = approver(true);
    const { project, run } = await setup({ approve });
    const original = 'const key = "sk-test1234567890abcdefghij";\n';
    await run("write_file", { path: "fixture.js", content: original });

    // What the model sees when it reads the file back.
    const seen = await run("read_file", { path: "fixture.js" });
    const { content } = (seen as { output: { content: string } }).output;
    expect(content).toContain(REDACTED);

    const outcome = await run("write_file", { path: "fixture.js", content: `${content}//x\n` });
    expect(outcome).toMatchObject(failedWith("redacted_content"));
    expect(await readFile(project.path("fixture.js"), "utf8")).toBe(original);
  });
});
