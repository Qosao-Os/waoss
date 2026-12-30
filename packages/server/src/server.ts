import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { printable, redact, toErrorInfo, WaossError } from "@waoss/core";
import { z } from "zod";
import type { ApprovalDetails, Backend, RunEvent } from "./backend.js";

const ASSETS: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};

const MAX_BODY_BYTES = 64 * 1024;

export interface DashboardOptions {
  backend: Backend;
  /** 0 picks a free port. */
  port?: number;
  token?: string;
}

export interface Dashboard {
  /** Includes the access token, after the "#" so that it is never sent in a request line. */
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

interface ActiveRun {
  abort: AbortController;
  approvals: Map<string, (allowed: boolean) => void>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const schemas = {
  run: z.strictObject({
    mode: z.enum(["chat", "team", "review"]),
    text: z.string().max(20_000).default(""),
  }),
  approval: z.strictObject({ allow: z.boolean() }),
  model: z.strictObject({ provider: z.string().max(50), model: z.string().max(200).optional() }),
  undo: z.strictObject({ id: z.string().max(100).optional(), force: z.boolean().default(false) }),
  note: z.strictObject({ text: z.string().max(2000) }),
  forget: z.strictObject({ id: z.number().int() }),
  empty: z.strictObject({}),
};

/**
 * The dashboard server. It listens on this machine only, and every request for
 * data needs the token, because whoever holds it can approve commands.
 */
export async function startDashboard(options: DashboardOptions): Promise<Dashboard> {
  const { backend, port = 4317 } = options;
  const token = options.token ?? randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  let hosts = new Set<string>();
  let active: ActiveRun | undefined;

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Stops other websites from reaching the dashboard through a look-alike host name.
    const host = request.headers.host ?? "";
    const origin = request.headers.origin;
    if (
      !hosts.has(host) ||
      (origin !== undefined && !hosts.has(origin.replace(/^http:\/\//, "")))
    ) {
      throw new HttpError(403, "Open the dashboard with the address that WAOSS printed.");
    }
    const url = new URL(request.url ?? "/", `http://${host}`);
    const asset = Object.hasOwn(ASSETS, url.pathname) ? ASSETS[url.pathname] : undefined;
    if (request.method === "GET" && asset) {
      const [file, type] = asset;
      const content = await readFile(new URL(`../public/${file}`, import.meta.url));
      response.writeHead(200, { ...SECURITY_HEADERS, "content-type": type });
      response.end(content);
      return;
    }
    if (!url.pathname.startsWith("/api/")) throw new HttpError(404, "Not found.");

    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new HttpError(401, "Missing or wrong access token.");
    }

    const route = `${request.method} ${url.pathname.slice("/api/".length)}`;
    switch (route) {
      case "GET state":
        return send(response, 200, { ...(await backend.state()), busy: active !== undefined });
      case "GET changes":
        return send(response, 200, await backend.changes());
      case "GET memory":
        return send(response, 200, await backend.memory());
      case "GET files":
        return send(response, 200, await backend.files());
      case "GET file":
        return send(response, 200, await backend.file(url.searchParams.get("path") ?? ""));
      case "GET diff":
        return send(response, 200, await backend.diff(url.searchParams.get("id") ?? ""));
      case "POST run":
        return startRun(response, await body(request, schemas.run));
      case "POST stop":
        await body(request, schemas.empty);
        active?.abort.abort();
        return send(response, 200, {});
      case "POST reset":
        await body(request, schemas.empty);
        requireIdle();
        await backend.reset();
        return send(response, 200, {});
      case "POST model": {
        const { provider, model } = await body(request, schemas.model);
        requireIdle();
        await backend.setModel(provider, model);
        return send(response, 200, {});
      }
      case "POST undo": {
        const { id, force } = await body(request, schemas.undo);
        requireIdle();
        return send(response, 200, await backend.undo(id, force));
      }
      case "POST memory":
        await backend.remember((await body(request, schemas.note)).text);
        return send(response, 200, {});
      case "POST forget":
        await backend.forget((await body(request, schemas.forget)).id);
        return send(response, 200, {});
    }

    const approval = /^POST approvals\/([\w-]{1,64})$/.exec(route);
    if (approval) {
      const { allow } = await body(request, schemas.approval);
      const settle = active?.approvals.get(approval[1]!);
      if (!settle) throw new HttpError(404, "That question is no longer open.");
      settle(allow);
      return send(response, 200, {});
    }
    throw new HttpError(404, "Not found.");
  }

  function requireIdle(): void {
    if (active) throw new HttpError(409, "A task is running. Stop it or wait for it to finish.");
  }

  /** Streams one task as a line of JSON per event. Closing the page stops the task. */
  async function startRun(
    response: ServerResponse,
    input: z.infer<typeof schemas.run>,
  ): Promise<void> {
    requireIdle();
    if (input.mode !== "review" && !input.text.trim()) {
      throw new HttpError(400, "Write what you want done.");
    }
    const run: ActiveRun = { abort: new AbortController(), approvals: new Map() };
    active = run;
    const { signal } = run.abort;

    const emit = (event: RunEvent) => {
      if (response.writableEnded || response.destroyed) return;
      // Model and file text could hide characters that change how it reads.
      const clean = (_key: string, value: unknown) =>
        typeof value === "string" ? printable(value) : value;
      response.write(`${JSON.stringify(event, clean)}\n`);
    };

    const approve = (details: ApprovalDetails, cancel: AbortSignal) =>
      new Promise<boolean>((resolve) => {
        if (signal.aborted || cancel.aborted) return resolve(false);
        const id = randomUUID();
        const deny = () => settle(false);
        const settle = (allowed: boolean) => {
          if (!run.approvals.delete(id)) return;
          cancel.removeEventListener("abort", deny);
          signal.removeEventListener("abort", deny);
          emit({ type: "approval_closed", id, allowed });
          resolve(allowed);
        };
        run.approvals.set(id, settle);
        cancel.addEventListener("abort", deny);
        signal.addEventListener("abort", deny);
        emit({ type: "approval", id, ...details });
      });

    response.writeHead(200, { ...SECURITY_HEADERS, "content-type": "application/x-ndjson" });
    response.flushHeaders();
    response.on("close", () => run.abort.abort());
    try {
      await backend.run(input, { signal, emit, approve });
    } catch (error) {
      emit({ type: "error", message: redact(toErrorInfo(error).message) });
    } finally {
      for (const settle of [...run.approvals.values()]) settle(false);
      active = undefined;
      response.end();
    }
  }

  async function body<T>(request: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
    // A plain HTML form cannot send this type, which closes off one cross-site trick.
    if (!request.headers["content-type"]?.startsWith("application/json")) {
      throw new HttpError(415, "Send JSON.");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, "That is too much text.");
      chunks.push(chunk);
    }
    let json: unknown;
    try {
      json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new HttpError(400, "Not valid JSON.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    return parsed.data;
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status =
        error instanceof HttpError ? error.status : error instanceof WaossError ? 400 : 500;
      const message = error instanceof Error ? error.message : String(error);
      send(response, status, { error: redact(message) });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      const message =
        error.code === "EADDRINUSE"
          ? `Port ${port} is busy. Choose another with --port.`
          : error.message;
      reject(new WaossError("dashboard_failed", message, { cause: error }));
    });
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = (server.address() as AddressInfo).port;
  hosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);

  return {
    url: `http://127.0.0.1:${actual}/#token=${token}`,
    port: actual,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        active?.abort.abort();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
