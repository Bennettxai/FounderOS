/**
 * The chat half of the smoke run's BUILD step: type a message, send it, watch
 * the answer stream in, and check what ended up on screen; then send a second
 * one and scroll up while it streams, to check the log holds still. In a
 * smoke run the chat plays back a recorded run instead of starting claude
 * (src/main/chat/wiring.ts); everything from the textarea to the rendered
 * Markdown is the real app.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';

/** What the smoke run types. The recording answers it whatever it says. */
export const SMOKE_CHAT_MESSAGE =
  'Look for *.md files here, then answer in Markdown: a heading, a sentence, a two-item list and a js code block.';

/** What the page reported once the run was over. */
export type ChatSmokeReport = {
  /** "Claude is working…" was on screen at some point. */
  sawWorking: boolean;
  /** The caret was on screen at some point. */
  sawCaret: boolean;
  /** Every length the answer text had on its way, in order. */
  lengths: number[];
  running: boolean;
  caretLeft: boolean;
  userText: string | null;
  messages: number;
  toolLines: number;
  /** In the last answer: */
  listItems: number;
  codeBlocks: number;
  copyButtons: number;
  headings: number;
  /** Markdown marks showing as text (a fence, **, a # heading). */
  rawMarks: boolean;
  /** The first text in which a fence or ** showed while the answer was still streaming, if any did. */
  rawWhileStreaming: string | null;
  errors: string[];
  result: string | null;
  answer: string;
};

/** Everything wrong with the chat run, in words; empty when it passed. */
export function chatSmokeProblems(r: ChatSmokeReport): string[] {
  const problems: string[] = [];
  if (r.errors.length > 0) problems.push(`the chat reported: ${r.errors.join(' | ')}`);
  if (r.userText === null) problems.push('the typed message is not in the log');
  if (r.running) problems.push('the run is still running');
  if (r.result === null) problems.push('there is no result line');
  if (!r.sawWorking) problems.push('"Claude is working…" never showed before the first text');
  if (new Set(r.lengths).size < 5) {
    problems.push(`the answer did not stream: its text was only ever ${r.lengths.join(', ') || 'empty'} characters long`);
  }
  if (!r.sawCaret) problems.push('no caret showed while the answer streamed');
  if (r.caretLeft) problems.push('the caret is still there after the run');
  if (r.toolLines < 1) problems.push('the tool call has no line');
  if (r.listItems < 1) problems.push('the answer has no list item in the DOM');
  if (r.codeBlocks < 1) problems.push('the answer has no code block in the DOM');
  else if (r.copyButtons < r.codeBlocks) problems.push('a code block has no COPY button');
  if (r.rawMarks) problems.push(`raw Markdown marks are showing: ${JSON.stringify(r.answer.slice(0, 160))}`);
  if (r.rawWhileStreaming !== null) {
    problems.push(`raw Markdown marks showed while streaming: ${JSON.stringify(r.rawWhileStreaming.slice(-80))}`);
  }
  return problems;
}

/** What the log did while a second answer streamed. */
export type ChatFollowReport = {
  /** Mid-stream, before anyone scrolled, the log was at its end. */
  followedAtBottom: boolean;
  /** After scrolling to the top mid-stream: the LATEST button showed, */
  latestShown: boolean;
  /** the log grew by this many pixels as the rest arrived, */
  grewBy: number;
  /** and this is where it was when the run ended (0 is the top). */
  topAfterRun: number;
  /** After clicking LATEST: */
  atEndAfterLatest: boolean;
  latestGone: boolean;
  /** Lines of the log with text but no height, now that the log is taller than its box. */
  collapsed: string[];
};

export function chatFollowProblems(r: ChatFollowReport): string[] {
  const problems: string[] = [];
  if (!r.followedAtBottom) problems.push('the log did not follow the streaming text while at the bottom');
  if (r.grewBy <= 0) problems.push('no text arrived after scrolling up, so holding still was not tested');
  if (r.topAfterRun > 2) problems.push(`the log moved by ${Math.round(r.topAfterRun)} px under a reader who had scrolled up`);
  if (!r.latestShown) problems.push('scrolling up did not show the LATEST button');
  if (!r.atEndAfterLatest) problems.push('LATEST did not return to the end of the log');
  if (!r.latestGone) problems.push('the LATEST button stayed after returning to the end');
  if (r.collapsed.length > 0) problems.push(`lines of the log have no height: ${r.collapsed.join(' | ')}`);
  return problems;
}

// ---------------------------------------------------------------- in the page

/** Records how the answer grows, so streaming is proven by the page itself, not by lucky polling. */
const WATCH = `(() => {
  const log = document.querySelector('[data-chat-log]');
  if (!log) return false;
  const seen = (window.__chatSmoke = { lengths: [], caret: false, working: false, raw: null });
  const look = () => {
    let n = 0;
    for (const el of log.querySelectorAll('.msg-assistant .md')) {
      n += el.textContent.length;
      if (seen.raw === null && /\`\`\`|\\*\\*/.test(el.textContent)) seen.raw = el.textContent;
    }
    if (seen.lengths[seen.lengths.length - 1] !== n) seen.lengths.push(n);
    if (log.querySelector('.caret')) seen.caret = true;
    if (log.textContent.includes('Claude is working')) seen.working = true;
  };
  new MutationObserver(look).observe(log, { childList: true, subtree: true, characterData: true });
  look();
  return true;
})()`;

// React reads a textarea through its value setter, so type the way the DOM does.
const TYPE = `(() => {
  const input = document.querySelector('[data-chat-input]');
  if (!input) return 'the chat input is not on the page';
  if (input.disabled) return 'the chat input is disabled: ' + (document.querySelector('.chat-blocked')?.innerText ?? '');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(SMOKE_CHAT_MESSAGE)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return null;
})()`;

const SEND = `(() => {
  const button = document.querySelector('[data-chat-send]');
  if (!button || button.disabled) return false;
  button.click();
  return true;
})()`;

type Progress = { running: boolean; caret: boolean; chars: number; result: boolean; errors: number };

const PROGRESS = `(() => {
  const chat = document.querySelector('[data-chat-running]');
  const log = document.querySelector('[data-chat-log]');
  return {
    running: !!chat && chat.getAttribute('data-chat-running') === 'true',
    caret: !!log && !!log.querySelector('.msg-assistant .caret'),
    chars: [...(log ? log.querySelectorAll('.msg-assistant .md') : [])].reduce((n, el) => n + el.textContent.length, 0),
    result: !!log && !!log.querySelector('.msg-result'),
    errors: log ? log.querySelectorAll('.tone-err').length : 0,
  };
})()`;

const REPORT = `(() => {
  const chat = document.querySelector('[data-chat-running]');
  const log = document.querySelector('[data-chat-log]');
  const answers = [...log.querySelectorAll('.msg-assistant .md')];
  const last = answers[answers.length - 1];
  const count = (sel) => (last ? last.querySelectorAll(sel).length : 0);
  const answer = last ? last.innerText : '';
  const seen = window.__chatSmoke || { lengths: [], caret: false, working: false, raw: null };
  return {
    sawWorking: seen.working,
    sawCaret: seen.caret,
    lengths: seen.lengths,
    running: !!chat && chat.getAttribute('data-chat-running') === 'true',
    caretLeft: !!log.querySelector('.caret'),
    userText: log.querySelector('.msg-user .msg-text')?.textContent ?? null,
    messages: answers.length,
    toolLines: log.querySelectorAll('.msg-tool').length,
    listItems: count('li'),
    codeBlocks: count('.md-code pre code'),
    copyButtons: count('.md-code .md-copy'),
    headings: count('h1, h2, h3'),
    rawMarks: /\`\`\`|\\*\\*|(^|\\n)#{1,6} /.test(answer),
    rawWhileStreaming: seen.raw,
    errors: [...log.querySelectorAll('.tone-err')].map((el) => el.innerText.trim()),
    result: log.querySelector('.msg-result')?.innerText.trim() ?? null,
    answer,
  };
})()`;

type Scroll = { top: number; height: number; gap: number; latest: boolean };

const SCROLL = `(() => {
  const log = document.querySelector('[data-chat-log]');
  return {
    top: log.scrollTop,
    height: log.scrollHeight,
    gap: log.scrollHeight - log.scrollTop - log.clientHeight,
    latest: !!document.querySelector('.chat-latest'),
  };
})()`;

// The log is a flex column that scrolls: a line allowed to shrink is squashed
// flat as soon as the log holds more than fits.
const COLLAPSED = `[...document.querySelector('[data-chat-log]').children]
  .filter((el) => el.textContent.trim() !== '' && el.getBoundingClientRect().height < 8)
  .map((el) => el.className + ': ' + el.textContent.trim().slice(0, 40))`;

// One exchange does not fill the log, so make the log short enough to scroll.
const SQUEEZE = `(document.querySelector('[data-chat-log]').style.flex = '0 0 180px', true)`;
const RELEASE = `(document.querySelector('[data-chat-log]').style.flex = '', true)`;
const SCROLL_TO_TOP = `(document.querySelector('[data-chat-log]').scrollTop = 0, true)`;
const CLICK_LATEST = `(() => {
  const button = document.querySelector('.chat-latest');
  if (!button) return false;
  button.click();
  return true;
})()`;

// ---------------------------------------------------------------- the step

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(what: string, probe: () => Promise<boolean>, timeoutMs: number, everyMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(everyMs);
  }
}

/**
 * Sends one chat message and returns a line about how it went; throws with
 * every problem found. Saves `build-streaming.png` (the answer half written,
 * caret showing) next to the step's own `build.png`.
 */
export async function smokeChat(wc: WebContents, dir: string): Promise<string> {
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;

  if (!(await js<boolean>(WATCH))) throw new Error('the chat log is not on the page');
  const refused = await js<string | null>(TYPE);
  if (refused) throw new Error(refused);
  await until('the SEND button', () => js<boolean>(SEND), 5_000, 50);

  let midway: string | null = null;
  await until(
    'the streamed answer to finish',
    async () => {
      const p = await js<Progress>(PROGRESS);
      if (midway === null && p.running && p.caret && p.chars > 60) {
        const img = await wc.capturePage();
        midway = path.join(dir, 'build-streaming.png');
        if (!img.isEmpty()) await fs.writeFile(midway, img.toPNG());
      }
      return !p.running && (p.result || p.errors > 0);
    },
    30_000,
    20,
  );

  const report = await js<ChatSmokeReport>(REPORT);
  const problems = chatSmokeProblems(report);
  if (problems.length > 0) throw new Error(`chat: ${problems.join('; ')}`);

  const follow = await smokeChatFollow(js);
  const followProblems = chatFollowProblems(follow);
  if (followProblems.length > 0) throw new Error(`chat scrolling: ${followProblems.join('; ')}`);

  return (
    `chat answer streamed in ${new Set(report.lengths).size - 1} steps and rendered as Markdown ` +
    `(${report.headings} heading, ${report.listItems} list items, ${report.codeBlocks} code block with COPY, ` +
    `${report.toolLines} tool line; ${report.result}); a second answer grew the log by ${Math.round(follow.grewBy)} px ` +
    `while it was scrolled up and the view held still until LATEST`
  );
}

/**
 * A second message, read by someone who scrolls up while it streams: the log
 * follows until then, holds still afterwards, offers LATEST, and LATEST goes
 * back to the end.
 */
async function smokeChatFollow(js: <T>(code: string) => Promise<T>): Promise<ChatFollowReport> {
  const before = (await js<Progress>(PROGRESS)).chars;
  await js(SQUEEZE);
  await sleep(80);

  const refused = await js<string | null>(TYPE);
  if (refused) throw new Error(refused);
  await until('the SEND button', () => js<boolean>(SEND), 5_000, 50);
  await until(
    'the second answer to start streaming',
    async () => {
      const p = await js<Progress>(PROGRESS);
      return p.running && p.chars > before + 20;
    },
    15_000,
    15,
  );
  const streaming = await js<Scroll>(SCROLL);

  await js(SCROLL_TO_TOP);
  await until('the second answer to finish', async () => !(await js<Progress>(PROGRESS)).running, 30_000, 25);
  const after = await js<Scroll>(SCROLL);

  const clicked = await js<boolean>(CLICK_LATEST);
  await sleep(80);
  const end = await js<Scroll>(SCROLL);
  await js(RELEASE);
  await sleep(80);
  // Two exchanges are more than the log holds at its real size.
  const collapsed = await js<string[]>(COLLAPSED);

  return {
    followedAtBottom: streaming.gap <= 24,
    latestShown: after.latest,
    grewBy: after.height - streaming.height,
    topAfterRun: after.top,
    atEndAfterLatest: clicked && end.gap <= 24,
    latestGone: !end.latest,
    collapsed,
  };
}
