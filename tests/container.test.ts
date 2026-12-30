import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runInContainer } from "@waoss/tools";
import { afterEach, describe, expect, it } from "vitest";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup(script: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "waoss-container-test-"));
  temporary.push(root);
  const bin = path.join(root, "bin");
  await mkdir(bin);
  const docker = path.join(bin, "docker");
  await writeFile(docker, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await chmod(docker, 0o755);
  return { root, bin };
}

describe("container command runner", () => {
  it("uses restricted Docker settings and passes only allowed environment names", async () => {
    const { root, bin } = await setup('printf "%s\\\\n" "$@" > "$WAOSS_TRACE"\nprintf "ran"');
    const workspace = path.join(root, "project, files");
    await mkdir(workspace);
    const trace = path.join(root, "args.txt");
    const result = await runInContainer({
      image: "node:22-bookworm-slim",
      workspaceRoot: workspace,
      workingDirectory: "src",
      command: ["pnpm", "test"],
      env: {
        PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`,
        HOME: root,
        WAOSS_TRACE: trace,
        PROJECT_SETTING: "visible",
        OPENAI_API_KEY: "must-not-be-forwarded",
      },
      passEnv: ["WAOSS_TRACE", "PROJECT_SETTING"],
      signal: new AbortController().signal,
      timeoutMs: 1000,
      maxOutputBytes: 1000,
    });

    const args = (await readFile(trace, "utf8")).trimEnd().split("\n");
    expect(result).toMatchObject({ exitCode: 0, stdout: "ran", timedOut: false });
    expect(args).toContain("--network=none");
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges");
    expect(args).toContain("--memory=1g");
    expect(args).toContain("PROJECT_SETTING");
    expect(args).not.toContain("OPENAI_API_KEY");
    expect(args).not.toContain("must-not-be-forwarded");
    expect(args).toContain(`type=bind,"source=${workspace}",target=/workspace`);
    expect(args.slice(-3)).toEqual(["node:22-bookworm-slim", "pnpm", "test"]);
  });

  it("stops a container if its command times out", async () => {
    const { root, bin } = await setup(
      'if [ "$1" = run ]; then\n' +
        '  while [ "$1" != --cidfile ]; do shift; done\n' +
        "  shift\n" +
        `  printf '${"0123456789abcdef".repeat(4)}' > "$1"\n` +
        "  sleep 30\n" +
        "else\n" +
        '  printf "%s\\\\n" "$*" > "$WAOSS_TRACE"\n' +
        "fi",
    );
    const trace = path.join(root, "cleanup.txt");
    const workspace = path.join(root, "project");
    await mkdir(workspace);

    const result = await runInContainer({
      image: "alpine:3.21",
      workspaceRoot: workspace,
      workingDirectory: ".",
      command: ["echo", "slow"],
      env: {
        PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`,
        HOME: root,
        WAOSS_TRACE: trace,
      },
      passEnv: ["WAOSS_TRACE"],
      signal: new AbortController().signal,
      timeoutMs: 100,
      maxOutputBytes: 1000,
    });

    expect(result.timedOut).toBe(true);
    expect(await readFile(trace, "utf8")).toContain(`rm --force ${"0123456789abcdef".repeat(4)}`);
  });
});
