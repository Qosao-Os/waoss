import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createBackend, openProject } from "@waoss/cli";
import { startDashboard, type Dashboard, type RunEvent } from "@waoss/server";
import { afterEach, describe, expect, it } from "vitest";
import { fakeIO, local, testEnv } from "./helpers/cli.js";
import {
  chatText,
  chatToolCall,
  closeServers,
  fakeServer,
  stall,
  type Answer,
} from "./helpers/fake-server.js";
import { makeProject, removeProjects } from "./helpers/project.js";

const open: Dashboard[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((dashboard) => dashboard.close()));
  await closeServers();
  await removeProjects();
});

async function setup(...answers: Answer[]) {
  const project = await makeProject({ "a.txt": "before\n", ".env": "KEY=do-not-show\n" });
  const home = (await makeProject()).root;
  const model = await fakeServer(...answers);
  const { io } = fakeIO(project.root, testEnv(home, local(model.url)));
  const opened = await openProject({}, io);
  const dashboard = await startDashboard({ backend: createBackend(opened, {}, io), port: 0 });
  open.push(dashboard);
  const base = `http://127.0.0.1:${dashboard.port}`;
  const authorization = `Bearer ${dashboard.token}`;

  const get = (path: string) => fetch(`${base}/api/${path}`, { headers: { authorization } });
  const post = (path: string, body: unknown = {}, signal?: AbortSignal) =>
    fetch(`${base}/api/${path}`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });

  /** Runs a task and answers each approval question as it arrives. */
  async function run(text: string, answer: boolean, mode = "chat") {
    const response = await post("run", { mode, text });
    const events: RunEvent[] = [];
    let buffer = "";
    const decoder = new TextDecoder();
    const reader = response.body!.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line) as RunEvent;
        events.push(event);
        if (event.type === "approval") await post(`approvals/${event.id}`, { allow: answer });
      }
    }
    return events;
  }

  return { project, dashboard, base, get, post, run, model };
}

/** fetch will not send a made-up Host header, so this goes one level lower. */
function statusWith(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: "127.0.0.1", port, path: "/", headers }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    })
      .on("error", reject)
      .end();
  });
}

const write = chatToolCall("write_file", { path: "a.txt", content: "after\n" });

describe("who can use the dashboard", () => {
  it("needs the token for anything but the page itself", async () => {
    const { base } = await setup();

    const page = await fetch(base);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    const wrong = { authorization: "Bearer nope" };
    expect((await fetch(`${base}/api/files`, { headers: wrong })).status).toBe(401);
  });

  it("turns away other host names and origins", async () => {
    const { dashboard } = await setup();
    const good = `127.0.0.1:${dashboard.port}`;

    expect(await statusWith(dashboard.port, { host: good })).toBe(200);
    expect(await statusWith(dashboard.port, { host: "evil.example" })).toBe(403);
    expect(await statusWith(dashboard.port, { host: good, origin: "http://evil.example" })).toBe(
      403,
    );
  });

  it("only takes JSON, so another site's form cannot reach it", async () => {
    const { base, dashboard } = await setup();
    const response = await fetch(`${base}/api/reset`, {
      method: "POST",
      headers: { authorization: `Bearer ${dashboard.token}`, "content-type": "text/plain" },
      body: "{}",
    });

    expect(response.status).toBe(415);
  });

  it("serves no files outside its own three, and no secrets from the project", async () => {
    const { base, get } = await setup();

    expect((await fetch(`${base}/../package.json`)).status).toBe(404);
    expect((await fetch(`${base}/%2e%2e/package.json`)).status).toBe(404);
    expect(await (await get("files")).json()).toEqual(["a.txt"]);
    for (const file of [".env", "../outside", "/etc/passwd"]) {
      const response = await get(`file?path=${encodeURIComponent(file)}`);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("do-not-show");
    }
  });
});

describe("working through the dashboard", () => {
  it("writes only after you allow it, then shows and undoes the change", async () => {
    const { project, run, get, post } = await setup(write, chatText("Changed it."));
    const events = await run("change a", true);

    const approval = events.find((event) => event.type === "approval");
    expect(approval).toMatchObject({ tool: "write_file", permission: "write" });
    expect(events).toContainEqual({ type: "text", text: "Changed it." });
    expect(events.at(-1)).toEqual({ type: "done", status: "completed", changed: ["a.txt"] });
    expect(await readFile(project.path("a.txt"), "utf8")).toBe("after\n");

    const [set] = (await (await get("changes")).json()) as { id: string }[];
    const diff = await (await get(`diff?id=${set!.id}`)).json();
    expect(diff).toMatchObject([{ path: "a.txt", diff: expect.stringContaining("+after") }]);

    const undone = await (await post("undo", { id: set!.id })).json();
    expect(undone).toMatchObject({ restored: ["a.txt"] });
    expect(await readFile(project.path("a.txt"), "utf8")).toBe("before\n");
  });

  it("leaves the file alone when you say no", async () => {
    const { project, run } = await setup(write, chatText("Fine."));
    await run("change a", false);

    expect(await readFile(project.path("a.txt"), "utf8")).toBe("before\n");
  });

  it("reports a model that cannot be reached as an error", async () => {
    const { run } = await setup();
    const events = await run("hello", true);

    expect(events.some((event) => event.type === "error")).toBe(true);
  });

  it("runs one task at a time, and stops it when asked", async () => {
    const { post, model } = await setup(stall({ choices: [{ delta: { content: "thinking" } }] }));
    const first = await post("run", { mode: "chat", text: "slow one" });
    while (model.requests.length === 0) await new Promise((done) => setTimeout(done, 10));

    expect((await post("run", { mode: "chat", text: "another" })).status).toBe(409);
    expect((await post("undo", {})).status).toBe(409);
    await post("stop");

    expect(await first.text()).toContain("cancelled");
    expect((await post("reset")).status).toBe(200);
  });

  it("refuses the waiting action when the page is closed", async () => {
    const { project, post, get } = await setup(write);
    const closing = new AbortController();
    const response = await post("run", { mode: "chat", text: "change a" }, closing.signal);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes('"approval"')) {
      seen += decoder.decode((await reader.read()).value, { stream: true });
    }
    closing.abort();

    for (let attempt = 0; attempt < 100; attempt++) {
      const state = (await (await get("state")).json()) as { busy: boolean };
      if (!state.busy) break;
      await new Promise((done) => setTimeout(done, 10));
    }
    expect(await readFile(project.path("a.txt"), "utf8")).toBe("before\n");
    expect((await post("reset")).status).toBe(200);
  });

  it("switches provider and remembers notes", async () => {
    const { post, get } = await setup();

    await post("model", { provider: "groq", model: "llama" });
    expect(await (await get("state")).json()).toMatchObject({ provider: "groq", model: "llama" });
    expect((await post("model", { provider: "nope" })).status).toBe(400);

    await post("memory", { text: "short names" });
    expect(await (await get("memory")).json()).toMatchObject({ notes: [{ text: "short names" }] });
    await post("forget", { id: 1 });
    expect(await (await get("memory")).json()).toMatchObject({ notes: [] });
  });

  it("cleans hidden characters out of what it shows", async () => {
    const { run } = await setup(chatText("safe\u202Etext"));
    const events = await run("x", true);

    expect(events).toContainEqual({ type: "text", text: "safe\\u202etext" });
  });

  it("reviews without writing anything", async () => {
    const { project, run } = await setup();
    const events = await run("", true, "review");

    expect(events.at(-1)).toMatchObject({ type: "done", status: "reviewed" });
    expect(existsSync(project.path("a.txt"))).toBe(true);
  });
});
