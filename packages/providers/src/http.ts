import { ProviderError, redact } from "@waoss/core";
import { z } from "zod";
import type { Endpoint } from "./endpoint.js";
import { readEvents } from "./sse.js";

/** A timeout that restarts whenever the server says something, joined to the caller's signal. */
export interface Deadline {
  signal: AbortSignal;
  refresh(): void;
  clear(): void;
}

export function createDeadline(timeoutMs: number, outer?: AbortSignal): Deadline {
  const timeout = new AbortController();
  const expire = () => {
    const message = `The model server was silent for ${timeoutMs} ms.`;
    timeout.abort(new ProviderError("provider_timeout", message, { retryable: true }));
  };
  let timer = setTimeout(expire, timeoutMs);
  return {
    signal: outer ? AbortSignal.any([outer, timeout.signal]) : timeout.signal,
    refresh() {
      clearTimeout(timer);
      timer = setTimeout(expire, timeoutMs);
    },
    clear: () => clearTimeout(timer),
  };
}

/** GET, or POST when there is a body. Every failure comes out as a ProviderError. */
export async function send(
  endpoint: Endpoint,
  path: string,
  deadline: Deadline,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (endpoint.apiKey) headers["authorization"] = `Bearer ${endpoint.apiKey}`;

  let response: Response;
  try {
    response = await fetch(endpoint.baseUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? null : JSON.stringify(body),
      signal: deadline.signal,
      // Following a redirect would send the conversation somewhere you did not choose.
      redirect: "error",
    });
  } catch (error) {
    throw networkError(error, endpoint, deadline);
  }
  if (!response.ok) throw await httpError(response, endpoint, deadline);
  return response;
}

export function isJson(response: Response): boolean {
  return response.headers.get("content-type")?.includes("application/json") ?? false;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function readJson(
  response: Response,
  endpoint: Endpoint,
  deadline: Deadline,
): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw networkError(error, endpoint, deadline);
  }
  const json = parseJson(text);
  if (json === undefined) {
    throw new ProviderError("provider_response", "The server's reply was not JSON.");
  }
  return json;
}

export async function* serverEvents(
  response: Response,
  endpoint: Endpoint,
  deadline: Deadline,
): AsyncGenerator<string> {
  if (!response.body) throw new ProviderError("provider_response", "The reply was empty.");
  try {
    yield* readEvents(response.body, () => deadline.refresh());
  } catch (error) {
    throw error instanceof ProviderError ? error : networkError(error, endpoint, deadline);
  }
}

export function expectShape<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = z.prettifyError(parsed.error);
    throw new ProviderError("provider_response", `Unexpected reply from the server:\n${issues}`);
  }
  return parsed.data;
}

/** Errors reported inside a reply. Servers disagree on the details, so little is required. */
export const errorShape = z.union([
  z.string().transform((message) => ({ message, code: undefined })),
  z.looseObject({ code: z.unknown().optional(), message: z.string().nullish() }),
]);

/** An error the server reported inside a successful reply. */
export function serverFailure(
  error: { code?: unknown; message?: string | null | undefined } | null | undefined,
  endpoint: Endpoint,
): ProviderError {
  const message = error?.message ?? "The model server reported a failure.";
  const retryable = error?.code === "server_error" || error?.code === "rate_limit_exceeded";
  return new ProviderError("provider_failed", scrub(message, endpoint), { retryable });
}

export function incompleteStream(): ProviderError {
  return new ProviderError("provider_stream", "The stream ended before the reply was complete.", {
    retryable: true,
  });
}

function scrub(text: string, endpoint: Endpoint): string {
  return redact(text, endpoint.apiKey ? [endpoint.apiKey] : []);
}

function networkError(error: unknown, endpoint: Endpoint, deadline: Deadline): unknown {
  // Our timeout and the caller's cancellation both arrive as the abort reason.
  if (deadline.signal.aborted) return deadline.signal.reason;
  const { cause } = error as { cause?: { code?: string; message?: string } };
  const detail =
    cause?.code ?? cause?.message ?? (error instanceof Error ? error.message : String(error));
  // The original error is not attached: fetch can quote header values, including the key.
  const message = `Could not reach ${new URL(endpoint.baseUrl).origin}: ${scrub(detail, endpoint)}`;
  // These two will fail the same way every time.
  const retryable = !/redirect|bad port/i.test(detail);
  return new ProviderError("provider_network", message, { retryable });
}

async function httpError(
  response: Response,
  endpoint: Endpoint,
  deadline: Deadline,
): Promise<unknown> {
  const body = await response.text().catch(() => ""); // The status alone is still useful.
  if (deadline.signal.aborted) return deadline.signal.reason;

  const json = parseJson(body) as { error?: unknown; message?: unknown } | null | undefined;
  const reported = json?.error ?? json?.message;
  let detail = body.trim() || response.statusText;
  let code: unknown;
  if (typeof reported === "string") {
    detail = reported;
  } else if (reported && typeof reported === "object" && "message" in reported) {
    detail = String(reported.message);
    code = "code" in reported ? reported.code : undefined;
  }

  const { status } = response;
  const temporary = [408, 409, 425, 429].includes(status) || status >= 500;
  const names: Record<number, string> = {
    401: "provider_auth",
    403: "provider_auth",
    404: "provider_not_found",
    429: "provider_rate_limited",
  };
  const origin = new URL(endpoint.baseUrl).origin;
  // Scrub before shortening, so that a key cannot survive as a fragment.
  const message = `${origin} answered ${status}: ${scrub(detail, endpoint).slice(0, 500)}`;
  return new ProviderError(names[status] ?? "provider_http", message, {
    status,
    retryable: temporary && code !== "insufficient_quota",
    retryAfterMs: retryAfter(response.headers),
  });
}

function retryAfter(headers: Headers): number | undefined {
  const milliseconds = Number(headers.get("retry-after-ms") ?? NaN);
  if (milliseconds >= 0) return milliseconds;
  const value = headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
