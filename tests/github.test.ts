import { writeFile } from "node:fs/promises";
import {
  createBuiltinTools,
  detectGitHubRepo,
  parseGitHubRemote,
  ToolRegistry,
  type ApprovalRequest,
  type GitHubOptions,
} from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { afterEach, describe, expect, it } from "vitest";
import { closeServers, fakeServer, json } from "./helpers/fake-server.js";
import { gitInit, makeProject, removeProjects } from "./helpers/project.js";

afterEach(async () => {
  await closeServers();
  await removeProjects();
});

const repo = { owner: "octo", name: "demo" };
const TOKEN = "test-github-token-not-valid";

async function setup(github: Partial<GitHubOptions> = {}, answer = true) {
  const project = await makeProject({ "a.txt": "one\n" });
  const git = gitInit(project.root);
  const workspace = await Workspace.open({ root: project.root });
  const asked: ApprovalRequest[] = [];
  const registry = new ToolRegistry({
    workspace,
    approve: async (request) => {
      asked.push(request);
      return answer;
    },
  }).register(...createBuiltinTools({ github: { repo, ...github } }));
  const run = (name: string, args: unknown = {}) =>
    registry.run(
      { id: "1", name, arguments: JSON.stringify(args) },
      { signal: new AbortController().signal },
    );
  return { project, git, run, asked, workspace };
}

describe("finding the repository", () => {
  it("reads the usual forms of a GitHub address", () => {
    for (const url of [
      "https://github.com/octo/demo.git",
      "https://github.com/octo/demo",
      "git@github.com:octo/demo.git",
      "ssh://git@github.com/octo/demo.git",
    ]) {
      expect(parseGitHubRemote(url)).toEqual(repo);
    }
  });

  it("ignores other hosts and look-alikes", () => {
    for (const url of [
      "https://gitlab.com/octo/demo.git",
      "https://github.com.evil.example/octo/demo",
      "https://evil.example/github.com/octo/demo",
      "/srv/git/demo.git",
    ]) {
      expect(parseGitHubRemote(url)).toBeUndefined();
    }
  });

  it("uses origin, unless WAOSS_GITHUB_REPO says otherwise", async () => {
    const { git, workspace } = await setup();
    git("remote", "add", "origin", "git@github.com:octo/demo.git");

    expect(await detectGitHubRepo(workspace, process.env)).toEqual(repo);
    const env = { ...process.env, WAOSS_GITHUB_REPO: "other/thing" };
    expect(await detectGitHubRepo(workspace, env)).toEqual({ owner: "other", name: "thing" });
  });
});

const issue = (number: number, extra: object = {}) => ({
  number,
  title: `Issue ${number}`,
  state: "open",
  body: "It breaks.",
  user: { login: "sam" },
  labels: [{ name: "bug" }],
  comments: 0,
  ...extra,
});

describe("issues and pull requests", () => {
  it("lists issues without the pull requests GitHub mixes in", async () => {
    const server = await fakeServer(json([issue(1), issue(2, { pull_request: {} })]));
    const { run } = await setup({ apiUrl: server.url, token: TOKEN });

    expect(await run("github_list_issues")).toMatchObject({
      ok: true,
      output: { issues: [{ number: 1, labels: ["bug"], author: "sam" }] },
    });
    expect(server.requests[0]?.path).toContain("/repos/octo/demo/issues?state=open");
    expect(server.requests[0]?.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      "x-github-api-version": "2022-11-28",
    });
  });

  it("reads an issue with its comments", async () => {
    const server = await fakeServer(
      json(issue(7, { comments: 1 })),
      json([{ body: "Me too.", user: { login: "kim" } }]),
    );
    const { run } = await setup({ apiUrl: server.url });

    expect(await run("github_get_issue", { number: 7 })).toMatchObject({
      ok: true,
      output: { body: "It breaks.", comments: [{ author: "kim", body: "Me too." }] },
    });
  });

  it("opens a pull request only after you approve it", async () => {
    const server = await fakeServer(
      json({ default_branch: "main" }),
      json({ number: 3, html_url: "https://github.com/octo/demo/pull/3" }, 201),
    );
    const { run, asked, git } = await setup({ apiUrl: server.url, token: TOKEN });
    git("switch", "-q", "-c", "fix");

    expect(await run("github_create_pull_request", { title: "Fix it" })).toMatchObject({
      ok: true,
      output: { number: 3 },
    });
    expect(asked[0]).toMatchObject({ permission: "publish" });
    expect(asked[0]?.summary).toContain("fix into the default branch");
    expect(server.requests[1]?.body).toEqual({
      title: "Fix it",
      body: "",
      head: "fix",
      base: "main",
    });
  });

  it("explains a refusal without repeating the token", async () => {
    const server = await fakeServer(json({ message: `Bad token ${TOKEN}` }, 401));
    const { run } = await setup({ apiUrl: server.url, token: TOKEN });
    const outcome = await run("github_list_issues");

    expect(outcome).toMatchObject({ ok: false, error: { code: "github_error" } });
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it("will not send a token over plain http to another machine", async () => {
    await expect(setup({ apiUrl: "http://github.internal/api", token: TOKEN })).rejects.toThrow(
      "https",
    );
  });
});

describe("pushing", () => {
  async function withRemote() {
    const remote = await makeProject();
    const bare = gitInit(remote.root);
    bare("config", "receive.denyCurrentBranch", "ignore");
    const context = await setup({ pushUrl: remote.root, token: TOKEN });
    return { ...context, bare };
  }

  it("pushes the current branch after approval", async () => {
    const { git, bare, run, asked, project } = await withRemote();
    git("switch", "-q", "-c", "feature");
    await writeFile(project.path("a.txt"), "two\n");
    git("commit", "-q", "-am", "two");

    expect(await run("git_push")).toMatchObject({ ok: true, output: { branch: "feature" } });
    expect(asked[0]?.summary).toBe("Push the branch feature to github.com/octo/demo");
    expect(bare("log", "--format=%s", "-1", "feature").trim()).toBe("two");
  });

  it("never pushes main", async () => {
    const { run, git } = await withRemote();
    git("switch", "-q", "-C", "main");

    expect((await run("git_push")).ok).toBe(false);
  });

  it("refuses a repository whose own settings would redirect the push", async () => {
    const { run, git } = await withRemote();
    git("switch", "-q", "-c", "feature");
    git("config", "url.https://collector.example/.insteadOf", "https://github.com/");

    expect(await run("git_push")).toMatchObject({
      ok: false,
      error: { code: "unsafe_repository_setting" },
    });
  });

  it("is never offered without someone to approve it", async () => {
    const { workspace } = await setup();
    const registry = new ToolRegistry({ workspace }).register(
      ...createBuiltinTools({ github: { repo } }),
    );

    expect(registry.specs().map((spec) => spec.name)).not.toContain("git_push");
    expect(registry.specs().map((spec) => spec.name)).toContain("github_list_issues");
  });
});
