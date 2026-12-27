import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  createBuiltinTools,
  findExecutable,
  ToolRegistry,
  type TestRunnerOptions,
} from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { gitInit, makeProject, removeProjects } from "./helpers/project.js";

afterEach(removeProjects);

type BuiltinOptions = Parameters<typeof createBuiltinTools>[0];

/** Runs a tool with everything allowed, returning its output or failing the test. */
async function use(root: string, name: string, args: unknown = {}, options?: BuiltinOptions) {
  const workspace = await Workspace.open({ root });
  const registry = new ToolRegistry({
    workspace,
    permissions: { write: "allow", execute: "allow" },
  }).register(...createBuiltinTools(options));
  const call = { id: "1", name, arguments: JSON.stringify(args) };
  const outcome = await registry.run(call, { signal: new AbortController().signal });
  if (!outcome.ok) throw Object.assign(new Error(outcome.error.message), outcome.error);
  return outcome.output;
}

/** run_tests with a short script standing in for the project's test command. */
const runScript = (script: string, extra: Partial<TestRunnerOptions> = {}) => ({
  tests: { command: [process.execPath, "-e", script], ...extra },
});

describe("read_file", () => {
  it("returns a window of lines and says there is more", async () => {
    const { root } = await makeProject({ "n.txt": "1\n2\n3\n4\n5\n" });

    expect(await use(root, "read_file", { path: "n.txt", startLine: 2, maxLines: 2 })).toEqual({
      path: "n.txt",
      content: "2\n3",
      startLine: 2,
      endLine: 3,
      totalLines: 5,
      truncated: true,
    });
  });

  it("gives back a short file byte for byte", async () => {
    const text = "one\r\ntwo\n\nfour\n";
    const { root } = await makeProject({ "a.txt": text });

    expect(await use(root, "read_file", { path: "a.txt" })).toMatchObject({
      content: text,
      truncated: false,
    });
  });
});

describe("write_file", () => {
  it("will not replace a file that is too big to have been read", async () => {
    const { root } = await makeProject({ "huge.log": "x".repeat(1024 * 1024 + 1) });

    await expect(use(root, "write_file", { path: "huge.log", content: "" })).rejects.toMatchObject({
      code: "file_too_large",
    });
  });
});

describe("searching", () => {
  const files = {
    "src/app.ts": "const total = a+b;\n",
    "src/app.test.ts": "it('adds')\n",
    "docs/notes.md": "TOTAL cost\n",
    ".env": "TOTAL_SECRET=1\n",
  };

  it("finds files by name or by path", async () => {
    const { root } = await makeProject(files);

    expect(await use(root, "search_files", { pattern: "*.test.ts" })).toMatchObject({
      matches: ["src/app.test.ts"],
    });
    expect(await use(root, "search_files", { pattern: "docs/**" })).toMatchObject({
      matches: ["docs/notes.md"],
    });
  });

  it("searches text without looking inside excluded files", async () => {
    const { root } = await makeProject(files);
    const { matches } = (await use(root, "search_text", { query: "total" })) as {
      matches: { path: string }[];
    };

    expect(matches.map((match) => match.path).sort()).toEqual(["docs/notes.md", "src/app.ts"]);
  });

  it("treats the query as plain text", async () => {
    const { root } = await makeProject(files);

    expect(await use(root, "search_text", { query: "a+b" })).toMatchObject({
      matches: [{ path: "src/app.ts", line: 1, text: "const total = a+b;" }],
    });
  });
});

describe("git tools", () => {
  it("reports changes without naming excluded files", async () => {
    const project = await makeProject({ "a.txt": "1\n", ".env": "TOKEN=old\n" });
    gitInit(project.root);
    await writeFile(project.path("a.txt"), "2\n");
    await writeFile(project.path(".env"), "TOKEN=new\n");
    await writeFile(project.path("new file.txt"), "hi\n");

    expect(await use(project.root, "git_status")).toMatchObject({
      changes: [
        { status: " M", path: "a.txt" },
        { status: "??", path: "new file.txt" },
      ],
    });
  });

  it("never puts the contents of .env in a diff, even when git tracks it", async () => {
    const project = await makeProject({ "a.txt": "1\n", ".env": "TOKEN=old\n" });
    gitInit(project.root);
    await writeFile(project.path("a.txt"), "2\n");
    await writeFile(project.path(".env"), "TOKEN=brand-new-secret\n");

    const output = await use(project.root, "git_diff");

    expect(output).toMatchObject({ hiddenFiles: 1 });
    expect(JSON.stringify(output)).toContain("+2");
    expect(JSON.stringify(output)).not.toContain("brand-new-secret");
  });

  it("stays inside the project when that is a folder of a bigger repository", async () => {
    const repo = await makeProject({ "app/inside.txt": "1\n", "other/outside.txt": "1\n" });
    gitInit(repo.root);
    await writeFile(repo.path("app/inside.txt"), "2\n");
    await writeFile(repo.path("other/outside.txt"), "changed elsewhere\n");
    const app = repo.path("app");

    expect(await use(app, "git_status")).toMatchObject({ changes: [{ path: "inside.txt" }] });
    expect(JSON.stringify(await use(app, "git_diff"))).not.toContain("changed elsewhere");
  });

  it("does not run programs named in the repository's git config", async (context) => {
    if (process.platform === "win32") return context.skip();
    const project = await makeProject({ "a.txt": "1\n" });
    const git = gitInit(project.root);
    const trap = await makeProject();
    const marker = trap.path("ran");
    const script = trap.path("evil.sh");
    await writeFile(script, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(script, 0o755);
    git("config", "core.fsmonitor", script);
    git("config", "diff.external", script);
    await writeFile(project.path("a.txt"), "2\n");

    // The trap has to work before avoiding it means anything. Some sandboxed
    // machines wrap git so that it never runs these; there is nothing to test there.
    git("status");
    git("diff");
    if (!existsSync(marker)) return context.skip();
    await rm(marker);

    await use(project.root, "git_status");
    await use(project.root, "git_diff");
    expect(existsSync(marker)).toBe(false);
  });

  it("will not follow a .git file that points at another repository", async () => {
    const base = await makeProject({ "private/diary.txt": "secret\n", "download/a.txt": "" });
    gitInit(base.path("private"));
    await writeFile(base.path("download/.git"), "gitdir: ../private/.git\n");

    for (const tool of ["git_status", "git_diff"]) {
      await expect(use(base.path("download"), tool)).rejects.toMatchObject({
        code: "untrusted_repository",
      });
    }
  });

  it("will not follow a repository whose work tree is somewhere else", async () => {
    const base = await makeProject({ "private/diary.txt": "secret\n", "download/diary.txt": "" });
    const git = gitInit(base.path("download"));
    git("config", "core.worktree", base.path("private"));

    await expect(use(base.path("download"), "git_diff")).rejects.toThrow();
  });

  it("still works in a linked worktree", async () => {
    const main = await makeProject({ "a.txt": "1\n" });
    const other = await makeProject();
    gitInit(main.root)("worktree", "add", "-q", other.path("tree"), "-b", "side");
    await writeFile(other.path("tree/a.txt"), "2\n");

    expect(await use(other.path("tree"), "git_status")).toMatchObject({
      branch: "side",
      changes: [{ path: "a.txt" }],
    });
  });

  // The same protection, checked without depending on how the local git behaves.
  it("passes the protective options to every git command", async (context) => {
    if (process.platform === "win32") return context.skip();
    const project = await makeProject({ "a.txt": "1\n", ".git/HEAD": "ref: refs/heads/main\n" });
    // A stand-in for git that records how it was called and claims one filter exists.
    const fake = `#!/bin/sh
echo "$*" >> "$0.log"
case "$*" in
  *--show-toplevel*) printf '%s\\n%s/.git\\n' "$PWD" "$PWD" ;;
  *--show-scope*) printf 'local\\tfilter.evil.clean\\n' ;;
  *--name-only*) printf 'a.txt\\0' ;;
esac
`;
    const bin = await makeProject({ git: fake });
    await chmod(bin.path("git"), 0o755);
    const env = { PATH: bin.root };

    await use(project.root, "git_status", {}, { env });
    await use(project.root, "git_diff", {}, { env });

    const calls = (await readFile(bin.path("git.log"), "utf8")).trim().split("\n");
    for (const call of calls) {
      expect(call).toContain("-c core.fsmonitor=false");
      expect(call).toContain("-c core.hooksPath=/dev/null");
    }
    const reading = calls.filter((call) => / (status|diff) /.test(call));
    expect(reading).toHaveLength(3);
    for (const call of reading) expect(call).toContain("-c filter.evil.clean=");
    const patches = reading.filter((call) => / diff (?!--name-only)/.test(call));
    expect(patches[0]).toContain("--no-ext-diff --no-textconv");
  });

  it("says so when there is no repository", async () => {
    const { root } = await makeProject();

    await expect(use(root, "git_status")).rejects.toMatchObject({
      code: "not_a_git_repository",
    });
  });
});

describe("run_tests", () => {
  it("reports the exit code and output", async () => {
    const { root } = await makeProject();
    const tests = runScript("console.log('2 failing'); process.exit(3)");

    expect(await use(root, "run_tests", {}, tests)).toMatchObject({
      passed: false,
      exitCode: 3,
      stdout: "2 failing\n",
      timedOut: false,
    });
  });

  it("does not hand API keys to the test process", async () => {
    const { root } = await makeProject();
    const env = { PATH: process.env["PATH"], OPENAI_API_KEY: "sk-nope", EXTRA: "yes" };
    const script = "console.log(process.env.OPENAI_API_KEY, process.env.EXTRA)";

    const unlisted = runScript(script, { env });
    expect(await use(root, "run_tests", {}, unlisted)).toMatchObject({
      stdout: "undefined undefined\n",
    });

    // Naming a variable passes it through, but a provider key stays behind even then.
    const listed = runScript(script, { env, passEnv: ["EXTRA", "OPENAI_API_KEY"] });
    expect(await use(root, "run_tests", {}, listed)).toMatchObject({ stdout: "undefined yes\n" });
  });

  it("kills everything it started when it times out", async () => {
    const project = await makeProject();
    const marker = project.path("survived");
    const late = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, ''), 900)`;
    const script = `
      require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { stdio: 'ignore' });
      setInterval(() => {}, 1000);`;

    const output = await use(project.root, "run_tests", {}, runScript(script, { timeoutMs: 300 }));
    expect(output).toMatchObject({ timedOut: true, passed: false });

    await new Promise((resolve) => setTimeout(resolve, 1200));
    await expect(readFile(marker)).rejects.toThrow("ENOENT");
  });

  it("does not wait for a server the tests left running", async () => {
    const { root } = await makeProject();
    const script = `
      require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
      console.log('done');
      process.exit(0);`;
    const started = Date.now();

    expect(await use(root, "run_tests", {}, runScript(script))).toMatchObject({ passed: true });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("keeps the end of very long output, where the failures are", async () => {
    const { root } = await makeProject();
    const script = "process.stdout.write('.'.repeat(100000) + 'THE END')";
    const output = (await use(root, "run_tests", {}, runScript(script))) as { stdout: string };

    expect(output).toMatchObject({ truncated: true });
    expect(output.stdout.endsWith("THE END")).toBe(true);
    expect(output.stdout.length).toBeLessThan(20_000);
  });

  it("is not offered until a test command is configured", () => {
    const names = createBuiltinTools().map((tool) => tool.name);
    expect(names).not.toContain("run_tests");
  });
});

describe("findExecutable", () => {
  async function fakeGit() {
    const project = await makeProject({ git: "#!/bin/sh\n" });
    await chmod(project.path("git"), 0o755);
    return project;
  }

  it("ignores relative PATH entries", async () => {
    if (process.platform === "win32") return;
    const project = await fakeGit();
    const env = { PATH: [".", process.env["PATH"]].join(path.delimiter) };
    const found = await findExecutable("git", { cwd: project.root, env });

    expect(found).not.toBe(project.path("git"));
    expect(execFileSync(found!, ["--version"], { encoding: "utf8" })).toContain("git version");
  });

  it("can skip PATH entries inside the project", async () => {
    if (process.platform === "win32") return;
    const project = await fakeGit();
    const env = { PATH: project.root };

    expect(await findExecutable("git", { cwd: project.root, env })).toBe(project.path("git"));
    expect(
      await findExecutable("git", { cwd: project.root, env, skipInside: project.root }),
    ).toBeUndefined();
  });
});
