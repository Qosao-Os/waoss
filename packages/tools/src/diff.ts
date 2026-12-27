const CONTEXT_LINES = 3;
/** Above this many cells the exact diff gets slow, so changed regions are shown whole. */
const MAX_TABLE_CELLS = 4_000_000;

type Op = { kind: " " | "-" | "+"; line: string };

/**
 * A line diff for showing a person what a write would change. Every changed line
 * is included: a shortened preview would give something a place to hide.
 */
export function diffLines(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (endA === start && endB === start) return "(no changes)";

  const same = (line: string): Op => ({ kind: " ", line });
  const ops: Op[] = [
    ...a.slice(0, start).map(same),
    ...diffRegion(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same),
  ];
  return render(ops);
}

/** Longest common subsequence, then walk it forwards. */
function diffRegion(a: string[], b: string[]): Op[] {
  const removed = (line: string): Op => ({ kind: "-", line });
  const added = (line: string): Op => ({ kind: "+", line });
  if (a.length * b.length > MAX_TABLE_CELLS) return [...a.map(removed), ...b.map(added)];

  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      ops.push(removed(a[i++]!));
    } else {
      ops.push(added(b[j++]!));
    }
  }
  return [...ops, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}

/** Keeps changed lines and a little context, with a marker where lines are skipped. */
function render(ops: Op[]): string {
  const visible = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, index) => {
    if (op.kind === " ") return;
    const from = Math.max(0, index - CONTEXT_LINES);
    const to = Math.min(ops.length - 1, index + CONTEXT_LINES);
    visible.fill(true, from, to + 1);
  });

  const output: string[] = [];
  let oldLine = 1;
  let skipping = true;
  ops.forEach((op, index) => {
    if (visible[index]) {
      if (skipping) output.push(`@@ line ${oldLine} @@`);
      output.push(op.kind + op.line);
    }
    skipping = !visible[index];
    if (op.kind !== "+") oldLine++;
  });
  return output.join("\n");
}
