export const REDACTED = "[waoss:redacted]";

// A safety net for common key formats. It will not recognise every secret.
const SECRET_PATTERNS: readonly RegExp[] = [
  // Needs key material after the header, so code that only mentions the header is left alone.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\[rn]|[A-Za-z0-9+/=\s]){40,}(?:-----END [A-Z ]*PRIVATE KEY-----)?/g,
  /\bsk-(?=[\w-]{0,200}\d)[\w-]{20,}/g,
  /\bAIza[\w-]{35}/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g,
  /\bgithub_pat_\w{22,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<=\bBearer\s+)[\w.~+/-]{20,}=*/g,
];

export function redact(text: string, knownSecrets: readonly string[] = []): string {
  let result = text;
  for (const secret of knownSecrets) {
    // Very short values would shred ordinary text.
    if (secret.length >= 8) result = result.replaceAll(secret, REDACTED);
  }
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, REDACTED);
  return result;
}

/** Redacts every string inside plain JSON-like data. */
export function redactDeep(value: unknown, knownSecrets: readonly string[] = []): unknown {
  if (typeof value === "string") return redact(value, knownSecrets);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, knownSecrets));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, redactDeep(item, knownSecrets)]),
  );
}
