// Terminal status from PTY signals only (T-36, T §3.9). Never from a timer
// alone, never from hooks in a harness's config (Q-T-3: not built).
//
// | Status          | Rule |
// |-----------------|------|
// | working         | a harness process (the preset command's basename) is in the foreground process group, and output arrived in the last 8 s |
// | needs_attention | BEL, OSC 9 or OSC 777 notify arrived after the user last focused the pane; or the harness exited non-zero |
// | finished        | was working, then 8 s with no output and the harness still in the foreground, or it exited with 0; and no focus since |
// | idle            | anything else; focusing a finished or needs_attention pane makes it idle |
// | exited          | the session itself ended |
//
// The rules are data (RULES) so they can be tuned per harness without code
// changes elsewhere (T §10.2). The classifier is pure: the engine feeds it
// output, focus, the foreground commands it read with ps, and exits.

export type TermStatus = "idle" | "working" | "needs_attention" | "finished" | "exited";

export const RULES = {
  /** Output newer than this, with the harness in the foreground, is working. */
  workingWindowMs: 8000,
  /** OSC numbers that are desktop notifications. */
  notifyOsc: [9, 777] as number[],
  /** A plain BEL outside any escape sequence is a notification. */
  bell: true,
};

export type Notify = "bell" | "osc9" | "osc777";

/**
 * Finds notifications in a chunk: a BEL outside an OSC (a BEL that ends an
 * OSC is its terminator, not a bell), and OSC 9 or OSC 777. Keeps parser
 * state across chunks.
 */
export class NotifyScanner {
  private inOsc = false;
  private escPending = false;
  private oscNum = "";
  private oscNumDone = false;

  scan(chunk: string | Uint8Array): Notify[] {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    const out: Notify[] = [];
    for (const b of bytes) {
      if (this.inOsc) {
        // OSC ends at BEL or ST (ESC \).
        if (b === 0x07 || (this.escPending && b === 0x5c)) {
          this.endOsc(out);
          continue;
        }
        if (b === 0x1b) {
          this.escPending = true;
          continue;
        }
        this.escPending = false;
        if (!this.oscNumDone) {
          if (b >= 0x30 && b <= 0x39 && this.oscNum.length < 4) this.oscNum += String.fromCharCode(b);
          else this.oscNumDone = true;
        }
        continue;
      }
      if (this.escPending) {
        this.escPending = false;
        if (b === 0x5d) {
          // ESC ] starts an OSC.
          this.inOsc = true;
          this.oscNum = "";
          this.oscNumDone = false;
          continue;
        }
      }
      if (b === 0x1b) {
        this.escPending = true;
        continue;
      }
      if (b === 0x9d) {
        // C1 OSC.
        this.inOsc = true;
        this.oscNum = "";
        this.oscNumDone = false;
        continue;
      }
      if (b === 0x07 && RULES.bell) out.push("bell");
    }
    return out;
  }

  private endOsc(out: Notify[]): void {
    const n = Number(this.oscNum);
    if (this.oscNum && RULES.notifyOsc.includes(n)) out.push(n === 9 ? "osc9" : "osc777");
    this.inOsc = false;
    this.escPending = false;
    this.oscNum = "";
    this.oscNumDone = false;
  }
}

export interface ClassifierInput {
  /** The preset command's basename, when the session runs a harness. */
  harness?: string | null;
}

/**
 * One session's status. Call output(), focus(), foreground(), exit() as
 * things happen, and evaluate(now) to get the current status (the engine
 * evaluates on every signal and once a second while a harness runs).
 */
export class StatusClassifier {
  private readonly scanner = new NotifyScanner();
  private lastOutputAt = -Infinity;
  private attention = false;
  private finishedLatch = false;
  private wasWorking = false;
  private harnessInFg = false;
  private harnessSeen = false;
  private ended = false;
  private status: TermStatus = "idle";

  constructor(private readonly input: ClassifierInput = {}) {}

  get current(): TermStatus {
    return this.status;
  }

  output(chunk: string | Uint8Array, now: number): TermStatus {
    if (this.scanner.scan(chunk).length > 0) this.attention = true;
    this.lastOutputAt = now;
    return this.evaluate(now);
  }

  /** The user focused the pane: finished and needs attention clear to idle. */
  focus(now: number): TermStatus {
    this.attention = false;
    this.finishedLatch = false;
    this.wasWorking = false;
    return this.evaluate(now);
  }

  /** The commands in the session's foreground process group (null: the shell's prompt). */
  foreground(commands: string[] | null, now: number): TermStatus {
    const h = this.input.harness;
    const inFg = !!h && !!commands && commands.some((c) => c === h || c.endsWith(`/${h}`));
    if (this.harnessInFg && !inFg && this.harnessSeen) {
      // The harness left the foreground: it exited (H4 drops the pane into a
      // login shell, so its status code isn't observable; see exit()).
      if (this.wasWorking) this.finishedLatch = true;
      this.wasWorking = false;
    }
    if (inFg) this.harnessSeen = true;
    this.harnessInFg = inFg;
    return this.evaluate(now);
  }

  /**
   * An exit: the session's own (the daemon's exit message), or a harness's
   * when its code is known. Zero after work is finished; non-zero needs
   * attention.
   */
  exit(code: number | null, opts: { session: boolean }, now: number): TermStatus {
    if (code !== null && code !== 0) this.attention = true;
    else if (this.wasWorking || this.harnessSeen) this.finishedLatch = true;
    this.wasWorking = false;
    this.harnessInFg = false;
    if (opts.session) this.ended = true;
    return this.evaluate(now);
  }

  evaluate(now: number): TermStatus {
    let next: TermStatus;
    const recent = now - this.lastOutputAt < RULES.workingWindowMs;
    if (this.ended) next = "exited";
    else if (this.attention) next = "needs_attention";
    else if (this.harnessInFg && recent) {
      next = "working";
      this.wasWorking = true;
      this.finishedLatch = false;
    } else if (this.wasWorking && this.harnessInFg && !recent) {
      this.finishedLatch = true;
      this.wasWorking = false;
      next = "finished";
    } else if (this.finishedLatch) next = "finished";
    else next = "idle";
    this.status = next;
    return next;
  }
}

/** One ps for every session: pid -> the commands in its tty's foreground group. */
export function parseForegroundTable(stdout: string, shellPids: number[]): Map<number, string[] | null> {
  type Row = { pid: number; tpgid: number; pgid: number; comm: string };
  const rows: Row[] = [];
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(-?\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), tpgid: Number(m[2]), pgid: Number(m[3]), comm: m[4]! });
  }
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const out = new Map<number, string[] | null>();
  for (const pid of shellPids) {
    const r = byPid.get(pid);
    if (!r || r.tpgid <= 0 || r.tpgid === r.pgid) {
      out.set(pid, null);
      continue;
    }
    out.set(
      pid,
      rows.filter((x) => x.pgid === r.tpgid).map((x) => x.comm.slice(x.comm.lastIndexOf("/") + 1)),
    );
  }
  return out;
}
