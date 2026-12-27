/** Base class for errors WAOSS raises on purpose. `code` is stable; messages are not. */
export class WaossError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class CancelledError extends WaossError {
  constructor(message = "Cancelled.") {
    super("cancelled", message);
  }
}

export class TimeoutError extends WaossError {
  constructor(message: string) {
    super("timeout", message);
  }
}

export interface ProviderErrorOptions extends ErrorOptions {
  status?: number;
  retryable?: boolean;
  retryAfterMs?: number;
}

export class ProviderError extends WaossError {
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(code: string, message: string, options: ProviderErrorOptions = {}) {
    super(code, message, options);
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export interface ErrorInfo {
  code: string;
  message: string;
}

export function toErrorInfo(error: unknown): ErrorInfo {
  if (error instanceof WaossError) return { code: error.code, message: error.message };
  const message = error instanceof Error ? error.message : String(error);
  return { code: "unexpected_error", message };
}
