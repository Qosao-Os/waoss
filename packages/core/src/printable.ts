// Control characters (other than tab and newline) can move the cursor and repaint
// a terminal; bidirectional and zero-width characters make text read differently
// from what it says. Either one could disguise what you are being asked to approve.
const UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g;

/** Makes text from a model or a file safe to show in a terminal. */
export function printable(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(UNSAFE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
