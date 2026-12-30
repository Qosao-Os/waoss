import { existsSync } from "node:fs";
import { chmod, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  describeOverview,
  Journal,
  Memory,
  memoryPrompt,
  scanProject,
  Sessions,
} from "@waoss/memory";
import { createBuiltinTools, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { makeProject, removeProjects } from "./helpers/project.js";

afterEach(removeProjects);

async function setup(files: Record<string, string>) {
  const project = await makeProject(files);
  const state = await makeProject();
  const workspace = await Workspace.open({ root: project.root });
  const journal = new Journal(state.path("changes"));
  const task = (label: string) => {
    const recorder = journal.begin(label);
    const registry = new ToolRegistry({
      workspace,
      recorder,
      permissions: { write: "allow", delete: "allow" },
    }).register(...createBuiltinTools());
    const run = async (name: string, args: unknown) => {
      const call = { id: "1", name, arguments: JSON.stringify(args) };
      const outcome = await registry.run(call, { signal: new AbortController().signal });
      if (!outcome.ok) throw new Error(outcome.error.message);
    };
    return { recorder, run };
  };
  const read = (file: string) => readFile(project.path(file), "utf8");
  return { project, state, workspace, journal, task, read };
}

describe("undo", () => {
  it("puts back edited, created and deleted files in one go", async () => {
    const { project, workspace, journal, task, read } = await setup({
      "a.txt": "original a\n",
      "b.sh": "original b\n",
    });
    await chmod(project.path("b.sh"), 0o755);
    const { run } = task("tidy up");
    await run("write_file", { path: "a.txt", content: "new a\n" });
    await run("write_file", { path: "a.txt", content: "newer a\n" });
    await run("write_file", { path: "sub/c.txt", content: "c\n" });
    await run("delete_file", { path: "b.sh" });

    const report = await journal.undo(workspace);

    expect(report.restored.sort()).toEqual(["a.txt", "b.sh", "sub/c.txt"]);
    expect(report.removed).toEqual(["sub/c.txt"]);
    expect(await read("a.txt")).toBe("original a\n");
    expect(await read("b.sh")).toBe("original b\n");
    expect(existsSync(project.path("sub/c.txt"))).toBe(false);
    expect((await stat(project.path("b.sh"))).mode & 0o777).toBe(0o755);
  });

  it("goes back one task at a time", async () => {
    const { workspace, journal, task, read } = await setup({ "a.txt": "0\n" });
    await task("first").run("write_file", { path: "a.txt", content: "1\n" });
    await task("second").run("write_file", { path: "a.txt", content: "2\n" });

    expect(await journal.undo(workspace)).toMatchObject({ label: "second" });
    expect(await read("a.txt")).toBe("1\n");
    expect(await journal.undo(workspace)).toMatchObject({ label: "first" });
    expect(await read("a.txt")).toBe("0\n");
    await expect(journal.undo(workspace)).rejects.toMatchObject({ code: "nothing_to_undo" });
  });

  it("keeps your own later edits unless forced", async () => {
    const { project, workspace, journal, task, read } = await setup({ "a.txt": "0\n" });
    await task("edit").run("write_file", { path: "a.txt", content: "1\n" });
    await writeFile(project.path("a.txt"), "mine\n");

    expect(await journal.undo(workspace)).toMatchObject({ conflicts: ["a.txt"], restored: [] });
    expect(await read("a.txt")).toBe("mine\n");
    expect(await journal.undo(workspace, { force: true })).toMatchObject({ restored: ["a.txt"] });
    expect(await read("a.txt")).toBe("0\n");
  });

  it("stores history that only you can read", async () => {
    const { state, task } = await setup({ "a.txt": "0\n" });
    await task("edit").run("write_file", { path: "a.txt", content: "1\n" });
    const [file = ""] = await readdir(state.path("changes"));

    expect((await stat(path.join(state.path("changes"), file))).mode & 0o777).toBe(0o600);
  });
});

describe("memory", () => {
  it("keeps notes and recent tasks, and forgets on request", async () => {
    const state = await makeProject();
    const memory = new Memory(state.path("memory.json"));
    const id = await memory.remember("  use tabs,\n not spaces ");
    await memory.addTask({ task: "Add a test", status: "completed", files: ["a.test.js"] });

    const prompt = memoryPrompt(await memory.read(), "Languages: JavaScript (3)");
    expect(prompt).toContain("- use tabs, not spaces");
    expect(prompt).toContain("Add a test [completed] (changed a.test.js)");
    expect(prompt).toContain("Languages: JavaScript (3)");

    expect(await memory.forget(id)).toBe(true);
    expect(await memory.forget(id)).toBe(false);
  });

  it("will not store anything that looks like a secret", async () => {
    const state = await makeProject();
    const memory = new Memory(state.path("memory.json"));

    for (const note of ["my key is sk-proj-abc123def456ghi789jkl012", "password: hunter22"]) {
      await expect(memory.remember(note)).rejects.toMatchObject({ code: "secret_refused" });
    }
    await memory.addTask({ task: "set token=abcd1234efgh", status: "completed", files: [] });
    expect((await memory.read()).tasks[0]?.task).toBe("set token=[removed]");

    const two = "password: hunter2222 and api_key=abcd1234";
    await memory.addTask({ task: two, status: "completed", files: [] });
    expect((await memory.read()).tasks[1]?.task).not.toContain("abcd1234");
  });

  it("sets a damaged file aside instead of failing forever", async () => {
    const state = await makeProject({ "memory.json": "{not json" });
    const memory = new Memory(state.path("memory.json"));

    expect(await memory.read()).toEqual({ notes: [], tasks: [] });
    expect(existsSync(state.path("memory.json.damaged"))).toBe(true);
  });

  it("saves conversations and finds the latest", async () => {
    const state = await makeProject();
    const sessions = new Sessions(state.path("sessions"));
    await sessions.save("000000001-aaaaaa", [{ role: "user", content: "first" }]);
    await sessions.save("000000002-bbbbbb", [
      { role: "user", content: "second, key sk-proj-abc123def456ghi789jkl012" },
    ]);

    const latest = await sessions.load();
    expect(latest?.messages[0]?.content).toBe("second, key [waoss:redacted]");
    expect((await sessions.load("000000001-aaaaaa"))?.title).toBe("first");
    expect(await sessions.load("../memory")).toBeUndefined();
  });

  it("keeps keys out of what a tool was asked to write", async () => {
    const state = await makeProject();
    const sessions = new Sessions(state.path("sessions"));
    const key = "sk-proj-abc123def456ghi789jkl012";
    const write = JSON.stringify({ path: "config.js", content: `const key = "${key}";` });
    await sessions.save("000000001-aaaaaa", [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "1", name: "write_file", arguments: write }],
        providerState: { provider: "openai", data: { items: [{ arguments: write }] } },
      },
    ]);

    const saved = await readFile(state.path("sessions/000000001-aaaaaa.json"), "utf8");
    expect(saved).not.toContain(key);
    const [message] = (await sessions.load())?.messages ?? [];
    expect(message?.role === "assistant" && message.toolCalls?.[0]?.arguments).toContain(
      "[waoss:redacted]",
    );
  });

  it("describes a project without reading its secrets", async () => {
    const project = await makeProject({
      "package.json": '{"name":"demo","scripts":{"test":"x"},"dependencies":{"zod":"1"}}',
      "pnpm-lock.yaml": "",
      "src/a.ts": "",
      "src/b.ts": "",
      ".env": "SECRET=1",
    });
    const overview = await scanProject(await Workspace.open({ root: project.root }));

    expect(overview.files).not.toContain(".env");
    expect(overview.languages[0]).toEqual({ name: "TypeScript", files: 2 });
    expect(describeOverview(overview)).toContain("pnpm scripts: test");
    expect(describeOverview(overview)).toContain("Dependencies: zod");
  });
});
