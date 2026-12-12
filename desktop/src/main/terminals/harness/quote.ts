// Quoting for display only (T §3.9): the launch sheet shows the exact
// command a launch runs. Launches never type a command into a shell (CR67);
// the prompt reaches the harness as argv bytes. These quoters only render
// that argv so a person can read and copy it: POSIX single quotes for zsh,
// bash and sh, fish's rules for fish. NUL is refused; other control
// characters are shown escaped.

export class PromptError extends Error {}

function refuseNul(s: string): void {
  if (s.includes("\0")) throw new PromptError("A prompt can't contain a NUL character.");
}

/** POSIX: '…' with ' written as '\''; control characters as $'\xNN' pieces. */
export function posixQuote(s: string): string {
  refuseNul(s);
  if (s !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  let out = "";
  let plain = "";
  const flush = () => {
    if (plain) out += `'${plain.replace(/'/g, `'\\''`)}'`;
    plain = "";
  };
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f) {
      flush();
      out += `$'\\x${c.toString(16).padStart(2, "0")}'`;
    } else plain += ch;
  }
  flush();
  return out || "''";
}

/** fish: '…' with \ and ' escaped; control characters outside quotes as \xNN. */
export function fishQuote(s: string): string {
  refuseNul(s);
  if (s !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  let out = "";
  let plain = "";
  const flush = () => {
    if (plain) out += `'${plain.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    plain = "";
  };
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f) {
      flush();
      out += `\\x${c.toString(16).padStart(2, "0")}`;
    } else plain += ch;
  }
  flush();
  return out || "''";
}

export function quoteFor(shell: string): (s: string) => string {
  return shell.endsWith("/fish") || shell === "fish" ? fishQuote : posixQuote;
}

/** The command line as the launch sheet shows it. */
export function displayCommand(shell: string, argv: readonly string[]): string {
  const q = quoteFor(shell);
  return argv.map((a) => q(a)).join(" ");
}
