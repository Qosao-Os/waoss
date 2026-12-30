import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { Agent, checkRules, reviewChanges, runAndVerify, runTeam, testsFrom } from "@waoss/agents";
import { mergeChanges, type FileChange } from "@waoss/core";
import { Journal } from "@waoss/memory";
import { createBuiltinTools, ToolRegistry, type Permission } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { makeProject, removeProjects } from "./helpers/project.js";
import { callTool, say, ScriptedProvider } from "./helpers/scripted-provider.js";

afterEach(removeProjects);

const added = (after: string, file = "src/app.js"): FileChange => ({
  path: file,
  before: "",
  after,
});

const titles = (after: string, file?: string) =>
  checkRules([added(after, file)]).map((finding) => finding.title);

describe("the built-in checks", () => {
  const problems: [code: string, title: string][] = [
    ["eval(userInput);", "eval runs text as code"],
    ["execSync(`rm ${dir}`);", "Shell command built from a string"],
    ["const agent = { rejectUnauthorized: false };", "Certificate checking is switched off"],
    ['db.query("SELECT * FROM users WHERE id = " + id);', "SQL built by joining strings"],
    ["element.innerHTML = name;", "Raw HTML is inserted into the page"],
    ["try { go(); } catch {}", "Errors are silently ignored"],
    ["items.forEach(async (item) => save(item));", "forEach does not wait for async callbacks"],
    ['it.only("works", () => {});', "Only this test will run"],
    ['const password = "s3cretpw!";', "Hard-coded password or key"],
    ["<<<<<<< HEAD", "Unresolved merge conflict"],
  ];
  for (const [code, title] of problems) {
    it(`notices: ${title}`, () => {
      expect(titles(code)).toContain(title);
    });
  }

  it("leaves ordinary code alone", () => {
    const code = [
      "const password = process.env.PASSWORD;",
      'const apiKey = "your-example-key";',
      "element.textContent = name;",
      "element.innerHTML = '';",
      "const value = evaluate(expression);",
      "await Promise.all(items.map(async (item) => save(item)));",
    ].join("\n");

    expect(titles(code)).toEqual([]);
  });

  it("looks only at what the change adds", () => {
    const change = { path: "a.js", before: "eval(x);\n", after: "eval(x);\nconst a = 1;\n" };
    expect(checkRules([change])).toEqual([]);
  });

  it("does not print the key it found", () => {
    const [finding] = checkRules([added('const k = "sk-proj-abc123def456ghi789jkl012";')]);

    expect(finding?.severity).toBe("critical");
    expect(finding?.detail).not.toContain("abc123def456");
  });
});

describe("a model review", () => {
  it("collects what the model reports, together with the built-in checks", async () => {
    const provider = new ScriptedProvider(
      callTool("report_finding", {
        severity: "medium",
        category: "bug",
        file: "src/app.js",
        line: 1,
        title: "Divides by zero when the list is empty",
      }),
      say("Adds an average. Fix the empty case first."),
    );
    const review = await reviewChanges({ changes: [added("eval(sum / n);")], provider });

    expect(review.status).toBe("completed");
    expect(review.findings.map((f) => [f.severity, f.source])).toEqual([
      ["high", "rules"],
      ["medium", "model"],
    ]);
    expect(review.summary).toContain("Adds an average");
    expect(provider.requests[0]?.messages[0]?.content).toContain("+eval(sum / n);");
  });

  it("works without a model at all", async () => {
    const review = await reviewChanges({ changes: [] });
    expect(review).toMatchObject({ status: "rules_only", findings: [] });
  });
});

/** A project whose "tests" pass only when sum.js adds. */
async function calculator() {
  const project = await makeProject({ "sum.js": "module.exports = (a, b) => a - b;\n" });
  const state = await makeProject();
  const workspace = await Workspace.open({ root: project.root });
  const recorder = new Journal(state.path("changes")).begin("fix");
  const check = "process.exit(require('./sum.js')(2, 3) === 5 ? 0 : 1)";
  const permissions: Partial<Record<Permission, "allow">> = { write: "allow", execute: "allow" };
  const tools = new ToolRegistry({ workspace, recorder, permissions }).register(
    ...createBuiltinTools({ tests: { command: [process.execPath, "-e", check] } }),
  );
  return { project, recorder, tools };
}

const write = (body: string) =>
  callTool("write_file", { path: "sum.js", content: `module.exports = (a, b) => ${body};\n` });

describe("testing after a change", () => {
  it("hands failures back until the tests pass", async () => {
    const { recorder, tools } = await calculator();
    const provider = new ScriptedProvider(
      write("a * b"),
      say("Done."),
      write("a + b"),
      say("Fixed."),
    );
    const seen: boolean[] = [];

    const { result, tests } = await runAndVerify(new Agent({ provider, tools }), "add", {
      runTests: testsFrom(tools),
      changed: () => recorder.changes.length > 0,
      onTests: (report) => seen.push(report?.passed ?? false),
    });

    expect(seen).toEqual([false, true]);
    expect(tests?.passed).toBe(true);
    expect(result.output).toBe("Fixed.");
    expect(result.iterations).toBe(4);
  });

  it("reports a stopped test run as cancelled, not as failing", async () => {
    const { recorder, tools } = await calculator();
    const provider = new ScriptedProvider(write("a + b"), say("Done."));
    const stop = new AbortController();

    const { result, tests } = await runAndVerify(new Agent({ provider, tools }), "add", {
      signal: stop.signal,
      runTests: async (signal) => {
        stop.abort();
        signal.throwIfAborted();
        return undefined;
      },
      changed: () => recorder.changes.length > 0,
    });

    expect(result.status).toBe("cancelled");
    expect(tests).toBeUndefined();
  });

  it("gives up after two attempts and says the tests still fail", async () => {
    const { recorder, tools } = await calculator();
    const provider = new ScriptedProvider(write("a * b"), say("1"), say("2"), say("3"));
    const { tests } = await runAndVerify(new Agent({ provider, tools }), "add", {
      runTests: testsFrom(tools),
      changed: () => recorder.changes.length > 0,
    });

    expect(tests?.passed).toBe(false);
    expect(provider.requests).toHaveLength(4);
  });
});

describe("the agent team", () => {
  it("codes, tests, debugs a failure and reviews", async () => {
    const { project, recorder, tools } = await calculator();
    const provider = new ScriptedProvider(
      write("a * b"), // coder
      say("Written."),
      say("No new tests needed."), // tester
      write("a + b"), // debugger
      say("Fixed the operator."),
      say("Looks right."), // reviewer
    );
    const stages: string[] = [];

    const report = await runTeam("make sum add", {
      provider,
      tools,
      changes: () => recorder.changes,
      onStage: (role) => stages.push(role),
    });

    expect(stages).toEqual(["coder", "tester", "debugger", "reviewer"]);
    expect(report.status).toBe("completed");
    expect(report.tests?.passed).toBe(true);
    expect(report.review?.summary).toBe("Looks right.");
    expect(mergeChanges(recorder.changes)).toHaveLength(1);
    expect(await readFile(project.path("sum.js"), "utf8")).toContain("a + b");
  });

  it("stops after the coder when nothing changed", async () => {
    const { recorder, tools } = await calculator();
    const provider = new ScriptedProvider(say("It already works."));
    const stages: string[] = [];

    await runTeam("check", {
      provider,
      tools,
      changes: () => recorder.changes,
      onStage: (role) => stages.push(role),
    });

    expect(stages).toEqual(["coder"]);
  });

  it("does not let the reviewer write", async () => {
    const { project, recorder, tools } = await calculator();
    const provider = new ScriptedProvider(
      write("a + b"),
      say("Written."),
      say("Tested."),
      callTool("write_file", { path: "other.js", content: "x" }), // the reviewer tries
      say("Fine."),
    );

    await runTeam("make sum add", { provider, tools, changes: () => recorder.changes });

    expect(existsSync(project.path("other.js"))).toBe(false);
  });
});
