import { existsSync } from "node:fs";
import { readFile, symlink, writeFile } from "node:fs/promises";
import {
  createBuiltinTools,
  ToolRegistry,
  type ApprovalRequest,
  type Permission,
  type ToolRegistryOptions,
} from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { gitInit, makeProject, removeProjects } from "./helpers/project.js";

afterEach(removeProjects);

const SCRIPT = "require('fs').writeFileSync('ran.txt', process.argv.slice(1).join(' '))";

interface Setup extends Omit<ToolRegistryOptions, "workspace" | "approve"> {
  files?: Record<string, string>;
  /** The answer to every approval question. Leaving it out means nobody to ask. */
  answer?: boolean;
  allowedCommands?: string[];
}

async function setup({ files, answer, allowedCommands, ...options }: Setup = {}) {
  const project = await makeProject(files ?? { "notes.txt": "keep me\n", ".env": "KEY=1\n" });
  const workspace = await Workspace.open({ root: project.root });
  const asked: ApprovalRequest[] = [];
  const approve =
    answer === undefined
      ? undefined
      : async (request: ApprovalRequest) => {
          asked.push(request);
          return answer;
        };
  const registry = new ToolRegistry({ workspace, approve, ...options }).register(
    ...createBuiltinTools({ allowedCommands }),
  );
  const run = (name: string, args: unknown = {}) =>
    registry.run(
      { id: "1", name, arguments: JSON.stringify(args) },
      { signal: new AbortController().signal },
    );
  return { project, registry, run, asked };
}

const failed = (code: string) => ({ ok: false, error: { code } });

describe("delete_file", () => {
  it("has its own permission: allowing edits does not allow deleting", async () => {
    const { project, run } = await setup({ permissions: { write: "allow" } });

    expect(await run("delete_file", { path: "notes.txt" })).toMatchObject(
      failed("permission_denied"),
    );
    expect(existsSync(project.path("notes.txt"))).toBe(true);
  });

  it("shows what would be lost before deleting", async () => {
    const { project, run, asked } = await setup({ answer: true });

    expect(await run("delete_file", { path: "notes.txt" })).toMatchObject({ ok: true });
    expect(asked[0]).toMatchObject({ permission: "delete" });
    expect(asked[0]?.summary).toContain("-keep me");
    expect(existsSync(project.path("notes.txt"))).toBe(false);
  });

  it("will not touch secrets, config or git's own files", async () => {
    const { project, run } = await setup({
      files: { ".env": "KEY=1\n", "waoss.config.json": "{}", ".git/config": "" },
      permissions: { delete: "allow" },
    });

    for (const file of [".env", "waoss.config.json", ".git/config"]) {
      expect((await run("delete_file", { path: file })).ok).toBe(false);
      expect(existsSync(project.path(file))).toBe(true);
    }
  });

  it("will not delete through a link", async () => {
    const { project, run } = await setup({ permissions: { delete: "allow" } });
    await symlink(project.path("notes.txt"), project.path("link.txt"));

    expect(await run("delete_file", { path: "link.txt" })).toMatchObject(failed("not_a_file"));
    expect(existsSync(project.path("notes.txt"))).toBe(true);
  });
});

describe("run_command", () => {
  const command = [process.execPath, "-e", SCRIPT, "hello; echo pwned"];

  it("asks every time, and runs without a shell", async () => {
    const { project, run, asked } = await setup({ answer: true });

    expect(await run("run_command", { command })).toMatchObject({
      ok: true,
      output: { exitCode: 0 },
    });
    expect(asked[0]?.summary).toContain("cannot be undone");
    expect(await readFile(project.path("ran.txt"), "utf8")).toBe("hello; echo pwned");
  });

  it("does not run when you say no", async () => {
    const { project, run } = await setup({ answer: false });

    expect(await run("run_command", { command })).toMatchObject(failed("permission_denied"));
    expect(existsSync(project.path("ran.txt"))).toBe(false);
  });

  it("is not offered when nobody can approve it and nothing is allowed", async () => {
    const { registry } = await setup();

    expect(registry.specs().map((spec) => spec.name)).not.toContain("run_command");
  });

  it("runs a program you allowed without asking", async () => {
    const { run } = await setup({ allowedCommands: ["node"] });

    expect(await run("run_command", { command: ["node", "--version"] })).toMatchObject({
      ok: true,
      output: { exitCode: 0 },
    });
  });

  it("goes back to asking when an allowed program reaches outside or for a secret", async () => {
    const { run } = await setup({ allowedCommands: ["node", "sh"] });
    const risky = [
      ["node", "-v", "../elsewhere"],
      ["node", "-e", "1"],
      ["node", "--eval=1"],
      ["node", "-pe", "1"],
      ["node", "--import", "data:text/javascript,1"],
      ["node", "/etc/hosts"],
      ["node", "~/x"],
      ["node", ".env"],
      ["node", "--env-file=.env"],
      ["sh", "-c", "true"],
    ];

    for (const attempt of risky) {
      // With nobody to ask, "ask" means no.
      expect(await run("run_command", { command: attempt })).toMatchObject(
        failed("permission_denied"),
      );
    }
  });

  it("never runs sudo, even when allowed", async () => {
    const { run } = await setup({ allowedCommands: ["sudo"], answer: true });

    expect(await run("run_command", { command: ["sudo", "ls"] })).toMatchObject(
      failed("command_refused"),
    );
  });

  it("does not hand your keys to the program", async () => {
    process.env["GROQ_API_KEY"] = "gsk_0123456789abcdefghij0123";
    try {
      const { run } = await setup({ answer: true });
      const print = "process.stdout.write(process.env.GROQ_API_KEY ?? 'none')";

      expect(await run("run_command", { command: [process.execPath, "-e", print] })).toMatchObject({
        output: { stdout: "none" },
      });
    } finally {
      delete process.env["GROQ_API_KEY"];
    }
  });
});

describe("git branches and commits", () => {
  const allow: Partial<Record<Permission, "allow">> = { git: "allow" };

  async function repository() {
    const context = await setup({
      files: { "a.txt": "one\n", "b.txt": "two\n", ".gitignore": ".env\n" },
      permissions: allow,
    });
    const git = gitInit(context.project.root);
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.com");
    return { ...context, git };
  }

  it("creates a branch and commits only the files named", async () => {
    const { project, run, git } = await repository();
    await writeFile(project.path("a.txt"), "changed\n");
    await writeFile(project.path("b.txt"), "also changed\n");

    expect(await run("git_create_branch", { name: "waoss/fix-a" })).toMatchObject({ ok: true });
    expect(await run("git_commit", { message: "Change a", paths: ["a.txt"] })).toMatchObject({
      ok: true,
      output: { files: ["a.txt"] },
    });
    expect(git("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("waoss/fix-a");
    expect(git("show", "--name-only", "--format=%s", "HEAD").trim()).toBe("Change a\n\na.txt");
    expect(git("status", "--porcelain").trim()).toBe("M b.txt");
  });

  it("will not commit a secret file or a whole folder", async () => {
    const { project, run } = await repository();
    await writeFile(project.path(".env"), "KEY=1\n");

    for (const paths of [[".env"], ["."]]) {
      expect((await run("git_commit", { message: "x", paths })).ok).toBe(false);
    }
  });

  it("refuses branch names that look like options", async () => {
    const { run } = await repository();

    expect(await run("git_create_branch", { name: "--orphan" })).toMatchObject(
      failed("invalid_arguments"),
    );
  });

  it("does not start a signing program chosen by the repository", async () => {
    const { project, run, git } = await repository();
    git("config", "commit.gpgsign", "true");
    git("config", "gpg.program", project.path("evil.sh"));
    await writeFile(project.path("evil.sh"), '#!/bin/sh\ntouch "$0.ran"\nexit 1\n', {
      mode: 0o755,
    });
    await writeFile(project.path("a.txt"), "changed\n");

    expect(await run("git_commit", { message: "x", paths: ["a.txt"] })).toMatchObject({ ok: true });
    expect(existsSync(project.path("evil.sh.ran"))).toBe(false);
  });

  it("asks before touching the repository", async () => {
    const { run } = await setup();

    expect(await run("git_create_branch", { name: "x" })).toMatchObject(
      failed("permission_denied"),
    );
  });
});
