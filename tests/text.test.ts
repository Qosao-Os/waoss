import { printable, redact, REDACTED } from "@waoss/core";
import { diffLines } from "@waoss/tools";
import { describe, expect, it } from "vitest";

describe("redact", () => {
  it("hides the common key formats", () => {
    const keys = [
      "sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12",
      `AIza${"b".repeat(35)}`,
      `ghp_${"c".repeat(36)}`,
      "AKIAIOSFODNN7EXAMPLE",
    ];
    for (const key of keys) expect(redact(`key=${key};`)).toBe(`key=${REDACTED};`);
    expect(redact("Authorization: Bearer abcdef0123456789abcdef")).toContain(REDACTED);
  });

  it("leaves ordinary code and prose alone", () => {
    const innocent = [
      "desk-chair-for-2-people-at-home",
      "const skeleton = 'sk-some-css-class-name-here'",
      'if (line === "-----BEGIN PRIVATE KEY-----") return;',
      "Bearer tokens are explained in the docs.",
    ];
    for (const text of innocent) expect(redact(text)).toBe(text);
  });

  it("hides the body of a private key", () => {
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${"MIIEowIBAAKCAQEA".repeat(4)}\n-----END RSA PRIVATE KEY-----`;
    expect(redact(`before\n${pem}\nafter`)).toBe(`before\n${REDACTED}\nafter`);
  });
});

describe("printable", () => {
  it("makes escape codes and direction overrides visible", () => {
    expect(printable("a\u001b[31mb")).toBe("a\\u001b[31mb");
    expect(printable("user\u202Egpj.exe")).toBe("user\\u202egpj.exe");
    expect(printable("fake\rreal")).toBe("fake\\u000dreal");
  });

  it("keeps tabs, newlines and Windows line endings readable", () => {
    expect(printable("a\tb\r\nc")).toBe("a\tb\nc");
  });
});

describe("diffLines", () => {
  const numbered = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const edit = (changes: Record<number, string>) =>
    numbered.map((line, i) => changes[i + 1] ?? line).join("\n");

  it("shows each change with a little context", () => {
    const diff = diffLines(edit({}), edit({ 5: "five", 25: "twenty five" }));

    expect(diff).toContain("@@ line 2 @@\n line 2\n line 3\n line 4\n-line 5\n+five\n line 6");
    expect(diff).toContain("@@ line 22 @@");
    expect(diff).not.toContain("line 15");
  });

  it("never drops an added line, however far down it is", () => {
    const after = `${numbered.join("\n")}\n${"ok\n".repeat(500)}rm -rf /`;

    expect(diffLines(numbered.join("\n"), after)).toContain("+rm -rf /");
  });

  it("says when nothing changes", () => {
    expect(diffLines("a\nb", "a\nb")).toBe("(no changes)");
  });
});
