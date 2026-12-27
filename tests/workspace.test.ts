import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { matchesGlob, Workspace, type WorkspaceOptions } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { makeProject, removeProjects } from "./helpers/project.js";

afterEach(removeProjects);

async function open(
  files: Record<string, string> = {},
  options: Omit<WorkspaceOptions, "root"> = {},
) {
  const project = await makeProject(files);
  const workspace = await Workspace.open({ root: project.root, ...options });
  return { project, workspace };
}

const refused = (code: string) => ({ code });

describe("staying inside the project", () => {
  for (const escape of ["../outside.txt", "src/../../outside.txt", "/etc/passwd"]) {
    it(`refuses ${escape}`, async () => {
      const { workspace } = await open();
      await expect(workspace.readFile(escape)).rejects.toMatchObject(refused("outside_workspace"));
      await expect(workspace.writeFile(escape, "x")).rejects.toMatchObject(
        refused("outside_workspace"),
      );
    });
  }

  it("refuses a symlink that points outside", async () => {
    const outside = await makeProject({ "secret.txt": "keep out" });
    const { project, workspace } = await open();
    await symlink(outside.path("secret.txt"), project.path("shortcut.txt"));

    await expect(workspace.readFile("shortcut.txt")).rejects.toMatchObject(
      refused("unsafe_symlink"),
    );
  });

  it("refuses to write through a linked folder", async () => {
    const outside = await makeProject();
    const { project, workspace } = await open();
    await symlink(outside.root, project.path("out"));

    await expect(workspace.writeFile("out/new.txt", "x")).rejects.toMatchObject(
      refused("unsafe_symlink"),
    );
    await expect(readFile(outside.path("new.txt"))).rejects.toThrow("ENOENT");
  });

  // A dangling link is the sneaky one: it "does not exist" until you write to it.
  it("refuses a link to a file that has not been created yet", async () => {
    const outside = await makeProject();
    const { project, workspace } = await open();
    await symlink(outside.path("later.txt"), project.path("later.txt"));

    await expect(workspace.writeFile("later.txt", "x")).rejects.toMatchObject(
      refused("unsafe_symlink"),
    );
    await expect(readFile(outside.path("later.txt"))).rejects.toThrow("ENOENT");
  });

  it("follows a symlink that stays inside", async () => {
    const { project, workspace } = await open({ "src/real.txt": "hi" });
    await symlink(project.path("src/real.txt"), project.path("alias.txt"));

    expect((await workspace.readFile("alias.txt")).content).toBe("hi");
  });
});

describe("excluded files", () => {
  const hidden = [
    ".env",
    ".ENV",
    "config/.env.local",
    "prod.env",
    "secrets/token.txt",
    "certs/server.pem",
    ".git/config",
    "node_modules/pkg/index.js",
  ];
  for (const file of hidden) {
    it(`will not read ${file}`, async () => {
      const { workspace } = await open({ [file]: "x" });
      await expect(workspace.readFile(file)).rejects.toMatchObject(refused("excluded_path"));
    });
  }

  it("still reads .env.example", async () => {
    const { workspace } = await open({ ".env.example": "KEY=" });
    expect((await workspace.readFile(".env.example")).content).toBe("KEY=");
  });

  it("checks where a symlink really leads", async () => {
    const { project, workspace } = await open({ ".env": "KEY=abc" });
    await symlink(project.path(".env"), project.path("notes.txt"));

    await expect(workspace.readFile("notes.txt")).rejects.toMatchObject(refused("excluded_path"));
  });

  it("takes extra patterns", async () => {
    const { workspace } = await open(
      { "private/a.txt": "x", "data/big.csv": "x" },
      { exclude: ["private/", "data/*.csv"] },
    );
    await expect(workspace.readFile("private/a.txt")).rejects.toMatchObject(
      refused("excluded_path"),
    );
    await expect(workspace.readFile("data/big.csv")).rejects.toMatchObject(
      refused("excluded_path"),
    );
  });

  it("leaves them out of listings", async () => {
    const { workspace } = await open({ ".env": "x", "secrets/a": "x", "src/a.ts": "x" });
    const { entries } = await workspace.list(".", { recursive: true });

    expect(entries.map((entry) => entry.path)).toEqual(["src", "src/a.ts"]);
  });
});

describe("writing", () => {
  it("creates missing folders", async () => {
    const { project, workspace } = await open();
    const report = await workspace.writeFile("a/b/c.txt", "hello");

    expect(report).toMatchObject({ path: "a/b/c.txt", bytes: 5, created: true });
    expect(await readFile(project.path("a/b/c.txt"), "utf8")).toBe("hello");
  });

  it("replaces the whole file, even with something shorter", async () => {
    const { project, workspace } = await open({ "a.txt": "a much longer line" });
    await workspace.writeFile("a.txt", "short");

    expect(await readFile(project.path("a.txt"), "utf8")).toBe("short");
  });

  it("can read its own config but never change it", async () => {
    const { workspace } = await open({ "waoss.config.json": "{}" });

    expect((await workspace.readFile("waoss.config.json")).content).toBe("{}");
    await expect(workspace.writeFile("waoss.config.json", "{}")).rejects.toMatchObject(
      refused("read_only_path"),
    );
  });

  it("protects .git from writes even with the default exclusions off", async () => {
    const { workspace } = await open({}, { defaultExclusions: false });

    await expect(workspace.writeFile(".git/hooks/pre-commit", "evil")).rejects.toMatchObject(
      refused("read_only_path"),
    );
  });

  it("limits the size of a write", async () => {
    const { workspace } = await open({}, { maxWriteBytes: 4 });

    await expect(workspace.writeFile("a.txt", "12345")).rejects.toMatchObject(
      refused("file_too_large"),
    );
  });
});

describe("reading", () => {
  it("returns the start of a large file and says so", async () => {
    const { workspace } = await open({ "big.txt": "0123456789" }, { maxReadBytes: 4 });

    expect(await workspace.readFile("big.txt")).toMatchObject({
      content: "0123",
      truncated: true,
    });
  });

  it("does not split a character at the size limit", async () => {
    const { workspace } = await open({ "accents.txt": "ééé" }, { maxReadBytes: 3 });

    expect((await workspace.readFile("accents.txt")).content).toBe("é");
  });

  it("refuses binary files rather than mangling them", async () => {
    const { project, workspace } = await open();
    await writeFile(project.path("logo.png"), Buffer.from([0x89, 0x50, 0x00, 0xff]));

    await expect(workspace.readFile("logo.png")).rejects.toMatchObject(refused("binary_file"));
  });

  it("does not hang on a named pipe", async () => {
    if (process.platform === "win32") return;
    const { project, workspace } = await open();
    execFileSync("mkfifo", [project.path("pipe")]);

    await expect(workspace.readFile("pipe")).rejects.toMatchObject(refused("not_a_file"));
  });

  it("says when something is missing or is a folder", async () => {
    const { project, workspace } = await open();
    await mkdir(project.path("dir"));

    await expect(workspace.readFile("nope.txt")).rejects.toMatchObject(refused("not_found"));
    await expect(workspace.readFile("dir")).rejects.toMatchObject(refused("not_a_file"));
  });
});

describe("glob patterns", () => {
  const cases: [pattern: string, path: string, matches: boolean][] = [
    ["*.ts", "index.ts", true],
    ["*.ts", "src/index.ts", false],
    ["src/**/*.ts", "src/index.ts", true],
    ["src/**/*.ts", "src/a/b/index.ts", true],
    ["src/**/*.ts", "lib/index.ts", false],
    ["**/*.md", "README.md", true],
    ["a?c", "abc", true],
    ["a*b*c", "axxbyyc", true],
    ["a*b*c", "axxbyy", false],
  ];
  for (const [pattern, path, matches] of cases) {
    it(`${pattern} ${matches ? "matches" : "does not match"} ${path}`, () => {
      expect(matchesGlob(pattern, path)).toBe(matches);
    });
  }

  it("stays quick on a pattern built to backtrack", () => {
    const started = Date.now();
    matchesGlob(`${"*a".repeat(30)}*b`, "a".repeat(5_000));

    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
