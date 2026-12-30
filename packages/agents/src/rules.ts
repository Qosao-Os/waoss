import { redact, type FileChange } from "@waoss/core";

export type Severity = "critical" | "high" | "medium" | "low";
export type Category = "bug" | "security" | "performance" | "practice";

export interface Finding {
  severity: Severity;
  category: Category;
  file: string;
  line?: number;
  title: string;
  detail: string;
  /** Pattern checks are certain about the text, not about the intent. */
  source: "rules" | "model";
}

interface Rule {
  pattern: RegExp;
  severity: Severity;
  category: Category;
  title: string;
  /** Applies to prose too, not only to code. */
  anywhere?: boolean;
}

const RULES: Rule[] = [
  rule(
    "critical",
    "security",
    "Private key in the file",
    /-----BEGIN [A-Z ]*PRIVATE KEY-----$/,
    true,
  ),
  rule(
    "high",
    "security",
    "Hard-coded password or key",
    /\b(password|passwd|secret|api[_-]?key|auth[_-]?token)\b["']?\s*[:=]\s*["'](?!.*(example|change[_-]?me|placeholder|xxx|\$\{|<))[^"'\s]{6,}["']/i,
  ),
  rule("high", "security", "eval runs text as code", /(^|[^.\w])eval\s*\(|new Function\s*\(/),
  rule(
    "high",
    "security",
    "Shell command built from a string",
    /\bexec(Sync)?\s*\(\s*`[^`]*\$\{|os\.system\(\s*f["']|shell\s*=\s*True/,
  ),
  rule(
    "high",
    "security",
    "Certificate checking is switched off",
    /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|\bverify\s*=\s*False/,
  ),
  rule(
    "high",
    "security",
    "SQL built by joining strings",
    /["'`]\s*(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b[^"'`]*(["'`]\s*\+|\$\{)|\bf["'](SELECT|INSERT INTO|UPDATE|DELETE FROM)\b.*\{/i,
  ),
  rule(
    "medium",
    "security",
    "Raw HTML is inserted into the page",
    /\.innerHTML\s*\+?=(?!\s*["'`]\s*["'`])|dangerouslySetInnerHTML|document\.write\(/,
  ),
  rule("high", "bug", "Unresolved merge conflict", /^(<{7}|>{7}) /, true),
  rule("medium", "bug", "Only this test will run", /\b(it|test|describe)\.only\s*\(/),
  rule(
    "medium",
    "bug",
    "Errors are silently ignored",
    /catch\s*(\([^)]*\))?\s*\{\s*\}|^\s*except\b[^:]*:\s*pass\b/,
  ),
  rule("medium", "bug", "forEach does not wait for async callbacks", /\.forEach\(\s*async\b/),
  rule(
    "low",
    "performance",
    "Slow way to copy an object; use structuredClone",
    /JSON\.parse\(\s*JSON\.stringify\(/,
  ),
  rule(
    "low",
    "performance",
    "Blocking call that stalls a server while it runs",
    /\b(readFileSync|writeFileSync|execSync)\b.*\b(req|res|request|response)\b/,
  ),
  rule(
    "low",
    "practice",
    "Leftover debugger statement",
    /^\s*(debugger;|breakpoint\(\)|import pdb)/,
  ),
];

function rule(
  severity: Severity,
  category: Category,
  title: string,
  pattern: RegExp,
  anywhere = false,
): Rule {
  return { severity, category, title, pattern, anywhere };
}

const PROSE = /\.(md|mdx|txt|rst)$/i;

/** Lines of the new text that were not in the old one, with their line numbers. */
export function addedLines(change: FileChange): { line: number; text: string }[] {
  const remaining = new Map<string, number>();
  for (const text of (change.before ?? "").split("\n")) {
    remaining.set(text, (remaining.get(text) ?? 0) + 1);
  }
  return (change.after ?? "").split("\n").flatMap((text, index) => {
    const known = remaining.get(text);
    if (!known) return [{ line: index + 1, text }];
    remaining.set(text, known - 1);
    return [];
  });
}

/** Quick checks that need no model. They look only at what a change adds. */
export function checkRules(changes: readonly FileChange[]): Finding[] {
  const findings: Finding[] = [];
  for (const change of changes) {
    const prose = PROSE.test(change.path);
    for (const { line, text } of addedLines(change)) {
      // Very long lines are generated files, and some patterns get slow on them.
      if (text.length > 2000) continue;
      const found = (severity: Severity, category: Category, title: string) =>
        findings.push({
          severity,
          category,
          title,
          file: change.path,
          line,
          detail: redact(text.trim()).slice(0, 200),
          source: "rules",
        });
      if (redact(text) !== text) found("critical", "security", "A key or token is in the file");
      for (const { pattern, severity, category, title, anywhere } of RULES) {
        if ((!prose || anywhere) && pattern.test(text)) found(severity, category, title);
      }
    }
  }
  return findings;
}

const ORDER: Severity[] = ["critical", "high", "medium", "low"];

export function bySeverity(a: Finding, b: Finding): number {
  return ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity);
}

export function isSerious(finding: Finding): boolean {
  return finding.severity === "critical" || finding.severity === "high";
}
