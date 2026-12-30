import { PassThrough, Writable } from "node:stream";
import { main, type CliIO } from "@waoss/cli";

export interface Options {
  env?: NodeJS.ProcessEnv;
  /** Lines typed at the terminal, one per prompt. Leaving it out means no terminal. */
  typed?: string[];
}

/** An environment for one test, with WAOSS's own files kept out of your real home folder. */
export const testEnv = (home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: process.env["PATH"],
  HOME: home,
  WAOSS_HOME: home,
  ...extra,
});

/** Stand-in terminal that records what was printed and types the answers it was given. */
export function fakeIO(cwd: string, env: NodeJS.ProcessEnv, typed?: string[]) {
  const stdin = new PassThrough();
  const answers = [...(typed ?? [])];
  const output = { stdout: "", stderr: "" };
  const capture = (keep: (text: string) => void) =>
    new Writable({
      write(chunk, _encoding, done) {
        keep(String(chunk));
        done();
      },
    });

  const io: CliIO = {
    cwd,
    env,
    stdin,
    stdout: capture((text) => (output.stdout += text)),
    stderr: capture((text) => {
      output.stderr += text;
      // Answer each prompt as it appears, like someone at the keyboard.
      if (!/(> |\[y\/N\] |\[Y\/n\] )$/.test(text)) return;
      const answer = answers.shift();
      setImmediate(() => (answer === undefined ? stdin.end() : stdin.write(`${answer}\n`)));
    }),
    interactive: typed !== undefined,
  };
  return { io, output };
}

/** Runs `waoss` in a project and captures what it printed. */
export async function waoss(home: string, cwd: string, args: string[], options: Options = {}) {
  const { io, output } = fakeIO(cwd, testEnv(home, options.env), options.typed);
  const code = await main(args, io);
  return { code, ...output };
}

export const local = (url: string) => ({ WAOSS_BASE_URL: url, WAOSS_MODEL: "test-model" });
