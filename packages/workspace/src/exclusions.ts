import { matchesGlob, matchSegment } from "./glob.js";

/** Large or generated folders that rarely help a model. */
export const DEFAULT_IGNORED = ["node_modules", ".git", "dist", "build"];

/** Places credentials usually live. */
export const DEFAULT_SECRETS = [
  ".env",
  ".env.*",
  "*.env",
  ".envrc",
  "secrets",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.toml",
  "service-account*.json",
  "*.keystore",
  "*.jks",
  ".kube",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ecdsa*",
  "id_ed25519*",
  ".ssh",
  ".aws",
  ".gnupg",
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".git-credentials",
  "credentials.json",
  // WAOSS keeps its undo history and memory here. Agents must not edit either.
  ".waoss",
];

/** Checked-in templates that hold no real values. */
const TEMPLATES = new Set([".env.example", ".env.sample", ".env.template"]);

/**
 * A pattern without a slash matches any file or folder name. A pattern with one
 * matches from the project root. Either way, everything underneath is excluded.
 */
export function createExclusionMatcher(patterns: readonly string[]) {
  // Case is ignored on purpose: on macOS and Windows ".ENV" opens ".env".
  const rules = patterns.map((p) =>
    p
      .toLowerCase()
      .replace(/^\.?\//, "")
      .replace(/\/+$/, ""),
  );
  const nameRules = rules.filter((rule) => rule !== "" && !rule.includes("/"));
  const pathRules = rules.filter((rule) => rule.includes("/"));

  return (relativePath: string): boolean => {
    const segments = relativePath.toLowerCase().split("/").filter(Boolean);
    return segments.some((segment, index) => {
      if (!TEMPLATES.has(segment) && nameRules.some((rule) => matchSegment(rule, segment))) {
        return true;
      }
      const prefix = segments.slice(0, index + 1).join("/");
      return pathRules.some((rule) => matchesGlob(rule, prefix));
    });
  };
}
