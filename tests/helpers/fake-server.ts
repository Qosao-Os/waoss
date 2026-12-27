import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export type Answer = (response: ServerResponse) => void;

const open: (() => Promise<void>)[] = [];

/** A model server on localhost that gives the listed answers in order. */
export async function fakeServer(...answers: Answer[]) {
  const requests: Received[] = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      requests.push({ path: request.url ?? "", headers: request.headers, body });
      const answer = answers.shift();
      if (answer) answer(response);
      else response.writeHead(500).end("the test has no more answers");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, requests };
}

export async function closeServers(): Promise<void> {
  await Promise.all(open.splice(0).map((close) => close()));
}

export const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}): Answer =>
  (response) => {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
  };

const writeEvents = (response: ServerResponse, events: unknown[]) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    const data = typeof event === "string" ? event : JSON.stringify(event);
    response.write(`data: ${data}\n\n`);
  }
};

export const stream =
  (...events: unknown[]): Answer =>
  (response) => {
    writeEvents(response, events);
    response.end();
  };

/** Sends some events and then nothing, without ever closing. */
export const stall =
  (...events: unknown[]): Answer =>
  (response) =>
    writeEvents(response, events);

export const chatText = (content: string): Answer =>
  stream({ choices: [{ delta: { content }, finish_reason: "stop" }] }, "[DONE]");

export const chatToolCall = (name: string, args: unknown): Answer => {
  const call = { index: 0, id: `id-${name}`, function: { name, arguments: JSON.stringify(args) } };
  return stream(
    { choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] },
    "[DONE]",
  );
};
