import { ProviderError } from "@waoss/core";

const MAX_LINE_CHARS = 8 * 1024 * 1024;

/** Yields the data of each server-sent event. onChunk is called for every network read. */
export async function* readEvents(
  body: AsyncIterable<Uint8Array>,
  onChunk: () => void,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  const field = (line: string) => line.slice("data:".length).replace(/^ /, "");

  for await (const chunk of body) {
    onChunk();
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    if (pending.length > MAX_LINE_CHARS) {
      throw new ProviderError("provider_response", "The server sent an oversized event.");
    }
    for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      if (line.startsWith("data:")) {
        data.push(field(line));
      } else if (line === "" && data.length > 0) {
        yield data.join("\n");
        data = [];
      }
    }
  }

  // Some servers close the connection without the final blank line.
  const last = (pending + decoder.decode()).replace(/\r$/, "");
  if (last.startsWith("data:")) data.push(field(last));
  if (data.length > 0) yield data.join("\n");
}
