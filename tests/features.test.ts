import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { main } from "@waoss/cli";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeIO, local, testEnv, waoss as runCli, type Options } from "./helpers/cli.js";
import { chatText, chatToolCall, closeServers, fakeServer, json } from "./helpers/fake-server.js";
import { gitInit, makeProject, removeProjects } from "./helpers/project.js";

let home: string;
beforeEach(async () => {
  home = (await makeProject()).root;
});

afterEach(async () => {
  await closeServers();
  await removeProjects();
});

const waoss = (cwd: string, args: string[], options?: Options) => runCli(home, cwd, args, options);

const write = (file: string, content: string) =>
  chatToolCall("write_file", { path: file, content });

/** The system prompt and messages of one request to the fake model server. */
const messages = (body: unknown) =>
  (body as { messages: { role: string; content: string }[] }).messages;

describe("undo and history", () => {
  it("lists what a task changed and takes it back", async () => {
    const project = await makeProject({ "a.txt": "before\n" });
    const server = await fakeServer(write("a.txt", "after\n"), chatText("Changed."));
    await waoss(project.root, ["run", "--allow-write", "change a"], { env: local(server.url) });

    const listed = await waoss(project.root, ["changes"]);
    expect(listed.stdout).toContain("change a");
    expect(listed.stdout).toContain("a.txt");

    const undone = await waoss(project.root, ["undo"]);
    expect(undone).toMatchObject({ code: 0 });
    expect(undone.stdout).toContain("restored a.txt");
    expect(await readFile(project.path("a.txt"), "utf8")).toBe("before\n");
    expect((await waoss(project.root, ["undo"])).code).toBe(1);
  });

  it("says which files undo removed rather than restored", async () => {
    const project = await makeProject();
    const server = await fakeServer(write("new.txt", "hi\n"), chatText("Made it."));
    await waoss(project.root, ["run", "--allow-write", "make a file"], { env: local(server.url) });

    const undone = await waoss(project.root, ["undo"]);
    expect(undone.stdout).toContain("removed new.txt");
    expect(existsSync(project.path("new.txt"))).toBe(false);
  });

  it("carries on an earlier conversation with --continue", async () => {
    const project = await makeProject();
    const server = await fakeServer(chatText("Blue it is."), chatText("Blue."));
    const env = local(server.url);
    await waoss(project.root, ["run", "remember: blue"], { env });
    await waoss(project.root, ["run", "--continue", "which colour?"], { env });

    const contents = messages(server.requests[1]?.body).map((m) => m.content);
    expect(contents).toContain("remember: blue");
    expect(contents).toContain("Blue it is.");
  });
});

describe("memory", () => {
  it("sends your notes and recent tasks with the next task", async () => {
    const project = await makeProject({ "src/a.ts": "" });
    const server = await fakeServer(chatText("ok"), chatText("ok"));
    const env = local(server.url);
    await waoss(project.root, ["memory", "add", "prefer", "small", "functions"]);
    await waoss(project.root, ["run", "first task"], { env });
    await waoss(project.root, ["run", "second task"], { env });

    const system = messages(server.requests[1]?.body)[0]?.content;
    expect(system).toContain("- prefer small functions");
    expect(system).toContain("first task [completed]");
    expect(system).toContain("Languages: TypeScript (1)");
  });

  it("lists and removes notes", async () => {
    const project = await makeProject();
    await waoss(project.root, ["memory", "add", "use tabs"]);

    expect((await waoss(project.root, ["memory"])).stdout).toContain("1. use tabs");
    expect((await waoss(project.root, ["memory", "remove", "1"])).code).toBe(0);
    expect((await waoss(project.root, ["memory"])).stdout).toContain("No notes");
  });
});

describe("testing after changes", () => {
  const config = JSON.stringify({
    testCommand: [process.execPath, "-e", "process.exit(require('./v.js') === 2 ? 0 : 1)"],
  });
  const files = { "v.js": "module.exports = 0;\n", "waoss.config.json": config };
  const allow = ["--allow-write", "--allow-execute"];

  it("runs the tests and lets the agent fix what failed", async () => {
    const project = await makeProject(files);
    const server = await fakeServer(
      write("v.js", "module.exports = 1;\n"),
      chatText("Done."),
      write("v.js", "module.exports = 2;\n"),
      chatText("Fixed."),
    );
    const run = await waoss(project.root, ["run", ...allow, "set v to 2"], {
      env: local(server.url),
    });

    expect(run.code).toBe(0);
    expect(run.stderr).toContain("✗ tests fail");
    expect(run.stderr).toContain("✓ tests pass");
  });

  it("starts the test result on a new line after the reply", async () => {
    const project = await makeProject(files);
    const server = await fakeServer(write("v.js", "module.exports = 2;\n"), chatText("Done."));
    // A terminal shows both streams as one, so collect them together.
    let screen = "";
    const both = new Writable({
      write(chunk, _encoding, done) {
        screen += String(chunk);
        done();
      },
    });
    const { io } = fakeIO(project.root, testEnv(home, local(server.url)));
    await main(["run", ...allow, "set v to 2"], { ...io, stdout: both, stderr: both });

    expect(screen).toContain("Done.\n✓ tests pass");
  });

  it("fails the command when the tests still fail", async () => {
    const project = await makeProject(files);
    const server = await fakeServer(
      write("v.js", "module.exports = 1;\n"),
      chatText("1"),
      chatText("2"),
      chatText("3"),
    );
    const run = await waoss(project.root, ["run", ...allow, "x"], { env: local(server.url) });

    expect(run.code).toBe(1);
    expect(run.stderr).toContain("The tests are still failing");
  });

  it("skips them with --no-test", async () => {
    const project = await makeProject(files);
    const server = await fakeServer(write("v.js", "module.exports = 1;\n"), chatText("Done."));
    const run = await waoss(project.root, ["run", ...allow, "--no-test", "x"], {
      env: local(server.url),
    });

    expect(run.code).toBe(0);
    expect(run.stderr).not.toContain("tests");
  });
});

describe("review", () => {
  it("checks uncommitted changes and fails on serious problems", async () => {
    const project = await makeProject({ "app.js": "const a = 1;\n" });
    gitInit(project.root);
    await writeFile(project.path("app.js"), "const a = 1;\neval(input);\n");
    await writeFile(project.path("new.js"), "debugger;\n");

    const run = await waoss(project.root, ["review", "--rules-only"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toContain("[high] app.js:2  eval runs text as code");
    expect(run.stdout).toContain("[low] new.js:1");
  });

  it("passes a clean tree", async () => {
    const project = await makeProject({ "app.js": "const a = 1;\n" });
    gitInit(project.root);

    expect(await waoss(project.root, ["review", "--rules-only"])).toMatchObject({ code: 0 });
  });

  it("offers to undo a risky change, and does when you say no", async () => {
    const project = await makeProject({ "a.js": "let x;\n" });
    const server = await fakeServer(write("a.js", "eval(input);\n"), chatText("Done."));
    const run = await waoss(project.root, ["run", "x"], {
      env: local(server.url),
      typed: ["y", "n"],
    });

    expect(run.stderr).toContain("eval runs text as code");
    expect(run.stderr).toContain("Keep these changes? [Y/n]");
    expect(await readFile(project.path("a.js"), "utf8")).toBe("let x;\n");
  });

  it("asks the model when --review is on, and exits 3 with nobody to decide", async () => {
    const project = await makeProject({ "a.js": "let x;\n" });
    const server = await fakeServer(
      write("a.js", "let y;\n"),
      chatText("Done."),
      chatToolCall("report_finding", {
        severity: "high",
        category: "bug",
        file: "a.js",
        title: "x is still used elsewhere",
      }),
      chatText("Do not accept yet."),
    );
    const args = ["run", "--allow-write", "--review", "rename"];
    const run = await waoss(project.root, args, { env: local(server.url) });

    expect(run.code).toBe(3);
    expect(run.stderr).toContain("x is still used elsewhere");
    expect(run.stderr).toContain("Do not accept yet.");
  });
});

describe("choosing a model", () => {
  it("saves a server of your own and uses it afterwards", async () => {
    const project = await makeProject();
    const server = await fakeServer(chatText("Hello."));
    const saved = await waoss(project.root, [
      "use",
      "custom",
      "my-model",
      "--base-url",
      server.url,
    ]);
    const run = await waoss(project.root, ["run", "hi"]);

    expect(saved.code).toBe(0);
    expect(run).toMatchObject({ code: 0, stdout: "Hello.\n" });
    expect(server.requests[0]?.body).toMatchObject({ model: "my-model" });
  });

  it("remembers the provider and says which key is missing", async () => {
    const project = await makeProject();
    const saved = await waoss(project.root, ["use", "groq", "llama"]);
    const shown = await waoss(project.root, ["providers"]);

    expect(saved.stdout).toContain("Set GROQ_API_KEY");
    expect(shown.stdout).toMatch(/\* groq/);
    expect(shown.stdout).toContain("model     llama");
  });

  it("does not carry a saved model over to another provider", async () => {
    const project = await makeProject();
    await waoss(project.root, ["use", "groq", "llama"]);
    const shown = await waoss(project.root, ["--provider", "ollama", "providers"]);

    expect(shown.stdout).toContain("model     (not set)");
  });

  it("will not let a project pick the provider or allow commands", async () => {
    for (const config of ['{"provider":"groq"}', '{"allowedCommands":["rm"]}']) {
      const project = await makeProject({ "waoss.config.json": config });
      const run = await waoss(project.root, ["tools"]);

      expect(run.code).toBe(1);
      expect(run.stderr).toContain("waoss.config.json");
    }
  });

  it("switches inside the interactive session", async () => {
    const project = await makeProject();
    const env = { WAOSS_BASE_URL: "http://127.0.0.1:9/v1" };
    const typed = ["/provider ollama qwen", "/model other", "/exit"];
    const run = await waoss(project.root, ["agent"], { env, typed });

    expect(run.stderr).toContain("ollama · qwen");
    expect(run.stderr).toContain("ollama · other");
  });

  it("turns lite mode on in Termux", async () => {
    const project = await makeProject();
    const env = { TERMUX_VERSION: "0.118", WAOSS_BASE_URL: "http://127.0.0.1:9/v1" };
    const run = await waoss(project.root, ["-m", "m", "doctor"], { env });

    expect(run.stdout).toContain("Lite mode on");
    expect(run.stdout).toContain("termux-exec is not active");
  });
});

describe("waoss docs", () => {
  const files = {
    "package.json": JSON.stringify({
      name: "shapes",
      description: "Area of shapes.",
      scripts: { build: "tsc", test: "vitest" },
    }),
    "src/area.ts": [
      "/** Area of a circle. */",
      "export function circle(",
      "  radius: number,",
      "): number {",
      "  return Math.PI * radius ** 2 * Number(process.env.SCALE ?? 1);",
      "}",
      "",
    ].join("\n"),
    "tool.py": 'def square(side):\n    """Area of a square."""\n    return side * side\n',
    "README.md": "# Mine\n",
    ".env": "SCALE=12345\n",
  };

  it("writes documents from the code without overwriting yours", async () => {
    const project = await makeProject(files);
    const run = await waoss(project.root, ["docs", "--offline"]);

    expect(run.code).toBe(0);
    expect(await readFile(project.path("README.md"), "utf8")).toBe("# Mine\n");
    const readme = await readFile(project.path("README.generated.md"), "utf8");
    expect(readme).toContain("# shapes");
    expect(readme).toContain("npm run build");
    expect(readme).toContain("`SCALE`");
    expect(readme).not.toContain("12345");

    const api = await readFile(project.path("docs/API.md"), "utf8");
    expect(api).toContain("function circle(radius: number): number");
    expect(api).toContain("Area of a circle.");
    expect(api).toContain("Area of a square.");
    expect(existsSync(project.path("docs/SETUP.md"))).toBe(true);

    await waoss(project.root, ["undo"]);
    expect(existsSync(project.path(path.join("docs", "API.md")))).toBe(false);
  });

  it("replaces a document only with --force, and rejects unknown kinds", async () => {
    const project = await makeProject(files);
    await waoss(project.root, ["docs", "readme", "--offline", "--force"]);

    expect(await readFile(project.path("README.md"), "utf8")).toContain("# shapes");
    expect((await waoss(project.root, ["docs", "poem"])).code).toBe(1);
  });
});

describe("the rest of the commands", () => {
  it("answers every command inside the interactive session", async () => {
    const project = await makeProject({ "a.js": "let x;\n" });
    gitInit(project.root);
    const server = await fakeServer(write("a.js", "let y;\n"), chatText("Renamed."));
    const typed = [
      "/help",
      "/remember keep it short",
      "/memory",
      "rename x",
      "y",
      "/changes",
      "/review",
      "/undo",
      "/undo",
      "/forget 1",
      "/sessions",
      "/nonsense",
      "/team",
      "/clear",
      "/exit",
    ];
    // The review inside the session asks the model, which has nothing left to say.
    const run = await waoss(project.root, ["agent"], { env: local(server.url), typed });

    expect(run.code).toBe(0);
    expect(run.stderr).toContain("/team <task>");
    expect(run.stderr).toContain("Saved as note 1.");
    expect(run.stderr).toContain("Unknown command /nonsense");
    expect(run.stderr).toContain("error:");
    expect(run.stdout).toContain("1. keep it short");
    expect(run.stdout).toContain("restored a.js");
    expect(await readFile(project.path("a.js"), "utf8")).toBe("let x;\n");
  });

  it("runs the team from the command line", async () => {
    const project = await makeProject({ "a.js": "let x;\n" });
    const server = await fakeServer(
      write("a.js", "let y;\n"),
      chatText("Written."),
      chatText("No tests here."),
      chatText("Looks fine."),
    );
    const args = ["team", "--allow-write", "rename x"];
    const run = await waoss(project.root, args, { env: local(server.url) });

    expect(run.code).toBe(0);
    expect(run.stderr).toContain("== coder:");
    expect(run.stderr).toContain("== reviewer:");
    expect(run.stderr).toContain("Looks fine.");
  });

  it("reviews with the model", async () => {
    const project = await makeProject({ "a.js": "let x;\n" });
    gitInit(project.root);
    await writeFile(project.path("a.js"), "let y;\n");
    const server = await fakeServer(chatText("A rename. Fine to accept."));
    const run = await waoss(project.root, ["review"], { env: local(server.url) });

    expect(run.code).toBe(0);
    expect(run.stdout).toContain("A rename. Fine to accept.");
  });

  it("lets the model write documents, with approval", async () => {
    const project = await makeProject({ "a.js": "export const a = 1;\n" });
    const server = await fakeServer(write("README.md", "# Written\n"), chatText("Done."));
    const run = await waoss(project.root, ["docs", "readme"], {
      env: local(server.url),
      typed: ["y"],
    });

    expect(run.code).toBe(0);
    expect(await readFile(project.path("README.md"), "utf8")).toBe("# Written\n");
    expect(messages(server.requests[0]?.body).at(-1)?.content).toContain("README.md");
  });

  it("shows and clears memory, sessions and the saved model", async () => {
    const project = await makeProject();
    await waoss(project.root, ["memory", "add", "one"]);

    expect((await waoss(project.root, ["memory", "show"])).stdout).toContain("- one");
    expect((await waoss(project.root, ["memory", "clear"])).code).toBe(0);
    expect((await waoss(project.root, ["sessions"])).stdout).toContain("No saved sessions");
    expect((await waoss(project.root, ["changes"])).stdout).toContain("has not changed");
    expect((await waoss(project.root, ["use"])).stdout).toContain("openai (default)");
  });
});

describe("GitHub commands", () => {
  const issue = {
    number: 4,
    title: "Crash on empty input",
    state: "open",
    body: "Steps: run it with nothing.",
    user: { login: "sam" },
    labels: [],
    comments: 0,
  };
  const github = (url: string) => ({ WAOSS_GITHUB_API: url, WAOSS_GITHUB_REPO: "octo/demo" });

  it("lists and shows issues", async () => {
    const project = await makeProject();
    const server = await fakeServer(json([issue]), json(issue));
    const env = github(server.url);

    expect((await waoss(project.root, ["issues"], { env })).stdout).toContain(
      "#4  Crash on empty input",
    );
    expect((await waoss(project.root, ["issue", "4"], { env })).stdout).toContain("by sam");
  });

  it("gives the agent an issue to fix, marked as someone else's text", async () => {
    const project = await makeProject();
    const api = await fakeServer(json(issue));
    const model = await fakeServer(chatText("Looked at it."));
    const env = { ...github(api.url), ...local(model.url) };
    const run = await waoss(project.root, ["fix", "4"], { env });

    expect(run.code).toBe(0);
    const task = messages(model.requests[0]?.body).at(-1)?.content;
    expect(task).toContain("Fix GitHub issue #4");
    expect(task).toContain("written by someone else");
    expect(task).toContain("Steps: run it with nothing.");
  });

  it("says what is missing outside a GitHub project", async () => {
    const project = await makeProject();
    const run = await waoss(project.root, ["issues"]);

    expect(run.stderr).toContain("WAOSS_GITHUB_REPO");
  });
});
