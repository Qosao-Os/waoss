import { WaossError } from "@waoss/core";

export const OPENAI_BASE_URL = "https://api.openai.com/v1";

export interface ProviderOptions {
  model: string;
  /** Includes the version segment, for example "http://localhost:11434/v1". */
  baseUrl?: string;
  apiKey?: string;
  /** Longest silence tolerated: before the reply starts, and between streamed chunks. */
  timeoutMs?: number;
  /** Allows sending a key over plain http to a machine other than this one. */
  allowInsecureHttp?: boolean;
}

export interface Endpoint {
  baseUrl: string;
  apiKey: string | undefined;
  timeoutMs: number;
}

// URL.parse() would do this, but Node 20 does not have it.
function parseUrl(value: string): URL | undefined {
  return URL.canParse(value) ? new URL(value) : undefined;
}

export function isOpenAiUrl(baseUrl: string): boolean {
  const url = parseUrl(baseUrl);
  return url?.protocol === "https:" && url.hostname === "api.openai.com";
}

function isThisMachine(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);
}

export function resolveEndpoint(options: Omit<ProviderOptions, "model">): Endpoint {
  const url = parseUrl(options.baseUrl ?? OPENAI_BASE_URL);
  const invalid = (reason: string) => new WaossError("invalid_base_url", reason);
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw invalid("The base URL must start with http:// or https://.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw invalid("The base URL cannot contain credentials, a query or a fragment.");
  }

  // A trailing newline from a file or a CRLF .env would corrupt the header.
  const apiKey = options.apiKey?.trim() || undefined;
  const exposed = url.protocol === "http:" && !isThisMachine(url.hostname);
  if (apiKey && exposed && !options.allowInsecureHttp) {
    throw invalid(
      `Refusing to send an API key to ${url.host} without TLS. Use https, or set WAOSS_ALLOW_INSECURE_HTTP=1.`,
    );
  }

  return {
    baseUrl: url.href.replace(/\/+$/, ""),
    apiKey,
    timeoutMs: options.timeoutMs ?? 180_000,
  };
}
