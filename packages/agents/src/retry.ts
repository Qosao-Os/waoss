import { ProviderError } from "@waoss/core";

/** How long to wait before trying a failed model call again, or undefined to give up. */
export type RetryPolicy = (error: unknown, attempt: number) => number | undefined;

const MAX_SERVER_DELAY_MS = 60_000;

export const retryDelay: RetryPolicy = (error, attempt) => {
  if (!(error instanceof ProviderError) || !error.retryable) return undefined;
  const { retryAfterMs } = error;
  // When the server asks for many minutes, failing now beats sitting there in silence.
  if (retryAfterMs !== undefined) {
    return retryAfterMs <= MAX_SERVER_DELAY_MS ? retryAfterMs : undefined;
  }
  // Exponential backoff with jitter, so that parallel agents do not retry in step.
  const ceiling = Math.min(500 * 2 ** attempt, 8_000);
  return Math.round(ceiling * (0.5 + Math.random() / 2));
};
