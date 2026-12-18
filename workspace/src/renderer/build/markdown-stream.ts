/**
 * Markdown that is still being written. An answer streams in a few characters
 * at a time, so its last line is often half a construct: `**bo`, a lone `-`
 * that is about to be a list item (and under a paragraph would read as a
 * heading underline), two of the three backticks of a fence, a table header
 * with no delimiter row yet. Rendered as they are, those flash as raw marks
 * and then snap into shape.
 *
 * settleStreamingMarkdown returns the text to render in the meantime: marks
 * that are only openers so far are held back, unfinished bold, code,
 * emphasis and strikethrough are closed, a half-written link shows its text,
 * and a table waits for its delimiter row. Only the end of the text is ever
 * touched, and the complete text replaces all of this when the block ends.
 * Pure.
 */

type Fence = { char: string; length: number; line: number };

const FENCE = /^[ \t>]*(`{3,}|~{3,})(.*)$/;

/** The fence still open at the end of `lines`, if any. */
function openFence(lines: string[]): Fence | null {
  let open: Fence | null = null;
  lines.forEach((line, i) => {
    const m = FENCE.exec(line);
    if (!m) return;
    const marks = m[1]!;
    const rest = m[2]!;
    if (!open) {
      // A backtick fence cannot have backticks in its info string.
      if (marks[0] === '`' && rest.includes('`')) return;
      open = { char: marks[0]!, length: marks.length, line: i };
    } else if (marks[0] === open.char && marks.length >= open.length && rest.trim() === '') {
      open = null;
    }
  });
  return open;
}

// A line that is nothing but the start of a block so far: "#", "-", "1.", ">",
// one or two backticks of a fence, the dashes of a rule or a heading underline.
const MARKER_ONLY = /^(?=.*\S)[ \t>]*(?:#{1,6}|[-*+_=]+|`{1,2}|~{1,2}|\d{1,9}[.)]?)?[ \t]*$/;

const isRow = (line: string | undefined): line is string => line !== undefined && /^\s*\|/.test(line);
const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').length;
const DELIMITER = /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;

/** How many lines at the end are a table header still waiting for its delimiter row. */
function unsettledTableLines(lines: string[]): number {
  // "…|\n" ends with an empty line: the row before it is complete, the next not begun.
  const ended = lines.at(-1) === '';
  const end = ended ? lines.length - 1 : lines.length;
  const last = lines[end - 1];
  const before = lines[end - 2];
  if (!isRow(last)) return 0;
  if (!isRow(before)) return lines.length - (end - 1); // a header row, alone so far
  if (isRow(lines[end - 3]) || ended) return 0; // already a table, or the second row is finished
  if (!/^[\s|:-]*$/.test(last)) return 0; // the second row is not a delimiter row: not a table
  return DELIMITER.test(last) && cells(last) >= cells(before) ? 0 : lines.length - (end - 2);
}

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
const isWordChar = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** Closes what the line being written has opened and not closed yet. */
function closeInline(line: string): string {
  // "[text](https://exa": show the text until the address is complete.
  const linked = line.replace(/!?\[([^[\]\n]*)\]\([^()\n]*$/, '$1');
  // A run of marks at the very end is an opener with nothing after it yet, or
  // half of one, or a closer; a closer is put back below.
  const tail = /[*_~`]+$/.exec(linked)?.[0] ?? '';
  const core = linked.slice(0, linked.length - tail.length);

  let code = 0; // length of the backtick run that opened the code span we are in
  const open = { '*': false, '**': false, _: false, __: false, '~~': false };
  for (let i = 0; i < core.length; ) {
    const ch = core[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch !== '`' && ch !== '*' && ch !== '_' && ch !== '~') {
      i += 1;
      continue;
    }
    let j = i;
    while (core[j] === ch) j += 1;
    const run = j - i;
    const before = core[i - 1];
    const after = core[j];
    i = j;
    if (ch === '`') {
      if (code === 0) code = run;
      else if (run === code) code = 0;
      continue;
    }
    if (code !== 0) continue;
    // An opener touches the word after it and not a word before it; a closer
    // touches the text before it. "2*3", "4 * 5" and snake_case are neither.
    const canOpen = !isSpace(after) && !isWordChar(before);
    const canClose = !isSpace(before);
    const toggle = (mark: keyof typeof open) => {
      if (open[mark] && canClose) open[mark] = false;
      else if (!open[mark] && canOpen) open[mark] = true;
    };
    if (ch === '~') {
      if (run >= 2) toggle('~~');
      continue;
    }
    if (run >= 2) toggle(ch === '*' ? '**' : '__');
    if (run % 2 === 1) toggle(ch);
  }

  let closers = code !== 0 ? '`'.repeat(code) : '';
  for (const mark of ['*', '_', '**', '__', '~~'] as const) if (open[mark]) closers += mark;
  if (!closers) return core;
  // A closer only closes when it touches the text, so it goes before trailing spaces.
  const text = core.trimEnd();
  return text + closers + core.slice(text.length);
}

export function settleStreamingMarkdown(text: string): string {
  let lines = text.split('\n');
  const fence = openFence(lines);
  if (fence) {
    // Inside a code block everything is literal; only its closing fence can be half written.
    const last = lines.length - 1;
    return last > fence.line && /^[ \t>]*[`~]+[ \t]*$/.test(lines[last]!) ? lines.slice(0, last).join('\n') : text;
  }

  const held = unsettledTableLines(lines);
  if (held > 0) return lines.slice(0, lines.length - held).join('\n');

  const last = lines.at(-1) ?? '';
  // The line that just closed a fence is all marks too, and complete.
  if (last === '' || FENCE.test(last)) return text;
  if (MARKER_ONLY.test(last)) lines = lines.slice(0, -1);
  else lines = [...lines.slice(0, -1), closeInline(last)];
  return lines.join('\n');
}
