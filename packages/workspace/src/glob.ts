// A deliberately small glob: *, ? and **. It avoids regular expressions so that a
// pattern written by a model cannot send us into catastrophic backtracking.

/** Matches one path segment against a pattern using * and ?. */
export function matchSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    if (pattern[p] === "*") {
      star = p++;
      resume = t;
    } else if (pattern[p] === "?" || pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++resume;
    } else {
      return false;
    }
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/** Matches a "/"-separated path. `**` stands for any number of directories. */
export function matchesGlob(pattern: string, path: string): boolean {
  const parts = path.split("/");
  // reachable[n] is true when the pattern so far can consume the first n parts.
  let reachable = [true, ...parts.map(() => false)];
  for (const segment of pattern.split("/")) {
    if (segment === "**") {
      let seen = false;
      reachable = reachable.map((here) => (seen ||= here));
    } else {
      reachable = [
        false,
        ...parts.map((part, i) => reachable[i] === true && matchSegment(segment, part)),
      ];
    }
  }
  return reachable[parts.length] === true;
}
