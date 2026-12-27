import { WaossError, type AgentLimits } from "@waoss/core";

export const DEFAULT_LIMITS: Readonly<AgentLimits> = {
  maxIterations: 25,
  maxToolCalls: 50,
  timeoutMs: 10 * 60_000,
  maxContextChars: 400_000,
  maxToolResultChars: 30_000,
  maxRetries: 2,
};

export function resolveLimits(overrides: Partial<AgentLimits> = {}): Readonly<AgentLimits> {
  const limits: AgentLimits = { ...DEFAULT_LIMITS };
  for (const name of Object.keys(overrides) as (keyof AgentLimits)[]) {
    const value = overrides[name];
    if (value === undefined) continue;
    if (!(name in DEFAULT_LIMITS)) {
      throw new WaossError("invalid_limits", `There is no limit called "${name}".`);
    }
    const minimum = name === "maxRetries" || name === "maxToolCalls" ? 0 : 1;
    if (!Number.isSafeInteger(value) || value < minimum) {
      const message = `${name} must be a whole number of at least ${minimum}.`;
      throw new WaossError("invalid_limits", message);
    }
    limits[name] = value;
  }
  // setTimeout fires immediately for anything longer than this.
  limits.timeoutMs = Math.min(limits.timeoutMs, 2 ** 31 - 1);
  return limits;
}
