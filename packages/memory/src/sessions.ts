import path from "node:path";
import { redact, redactDeep, type Message } from "@waoss/core";
import { z } from "zod";
import { prune, readStored, storedIds, writeStored } from "./store.js";

const KEPT_SESSIONS = 20;

const sessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  messages: z.array(z.looseObject({ role: z.enum(["user", "assistant", "tool"]) })),
});

export interface Session {
  id: string;
  title: string;
  updatedAt: string;
  messages: Message[];
}

/** A copy of the message that is safe to leave on disk. */
function scrub(message: Message): Message {
  const content = redact(message.content);
  if (message.role !== "assistant") return { ...message, content };
  const { toolCalls, providerState, ...rest } = message;
  // A key can sit in what a tool was asked to write, not only in the reply text.
  const calls = toolCalls?.map((call) => ({ ...call, arguments: redact(call.arguments) }));
  // Replay data is only useful unchanged, so if it holds a key it is left out.
  const replayable =
    providerState && JSON.stringify(redactDeep(providerState)) === JSON.stringify(providerState);
  return {
    ...rest,
    content,
    ...(calls && { toolCalls: calls }),
    ...(replayable && { providerState }),
  };
}

/** Conversations kept so they can be picked up later. */
export class Sessions {
  constructor(private readonly directory: string) {}

  async save(id: string, messages: readonly Message[]): Promise<void> {
    // Keys typed into a task are removed before they reach the disk.
    const clean = messages.map(scrub);
    const first = clean.find((message) => message.role === "user")?.content ?? "";
    await writeStored(path.join(this.directory, `${id}.json`), {
      id,
      title: first.replace(/\s+/g, " ").slice(0, 80),
      updatedAt: new Date().toISOString(),
      messages: clean,
    });
    await prune(this.directory, KEPT_SESSIONS);
  }

  /** The named session, or the most recent one. */
  async load(id?: string): Promise<Session | undefined> {
    const known = await storedIds(this.directory);
    const wanted = id === undefined ? known[0] : known.find((candidate) => candidate === id);
    if (wanted === undefined) return undefined;
    const file = path.join(this.directory, `${wanted}.json`);
    return (await readStored(file, sessionSchema)) as Session | undefined;
  }

  async list(): Promise<Omit<Session, "messages">[]> {
    const sessions: Omit<Session, "messages">[] = [];
    for (const id of await storedIds(this.directory)) {
      const session = await this.load(id);
      if (session) {
        sessions.push({ id, title: session.title, updatedAt: session.updatedAt });
      }
    }
    return sessions;
  }
}
