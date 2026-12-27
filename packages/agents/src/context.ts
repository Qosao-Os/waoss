import type { Message } from "@waoss/core";

export const ELIDED = "[older tool output removed to fit the context limit]";

/**
 * Returns a copy of the conversation that fits in `budget` characters, dropping
 * the oldest tool output first. Messages are never removed, so every tool call
 * keeps its result. Returns undefined if it still does not fit.
 */
export function fitToContext(messages: readonly Message[], budget: number): Message[] | undefined {
  const fitted = [...messages];
  let size = fitted.reduce((total, message) => total + JSON.stringify(message).length, 0);
  // Results after the last assistant turn have not reached the model yet, so they stay.
  const unseenFrom = messages.findLastIndex((message) => message.role === "assistant");

  for (let i = 0; i < unseenFrom && size > budget; i++) {
    const message = fitted[i]!;
    if (message.role !== "tool" || message.content.length <= ELIDED.length) continue;
    const trimmed = { ...message, content: ELIDED };
    size += JSON.stringify(trimmed).length - JSON.stringify(message).length;
    fitted[i] = trimmed;
  }
  return size <= budget ? fitted : undefined;
}
