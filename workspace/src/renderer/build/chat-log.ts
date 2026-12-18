/**
 * The BUILD chat transcript as a reducer over what the user did and what the
 * `claude -p` run streamed back. Events from any run but the current one are
 * dropped, so a cancelled run cannot write into the next.
 *
 * Text arrives twice when the CLI streams partial messages: first as deltas
 * that grow a block, then as the block's complete text, which replaces what
 * was streamed (it is never added a second time). A CLI that sends no deltas
 * only sends complete texts, and those read as they always did.
 */
import type { Screen } from '../space/terminal-screen';
import type { ChatEvent } from '../../shared/stream-json';

export type NoticeTone = 'dim' | 'warn' | 'err';

/**
 * One text block of an assistant message. While it streams it is `open` and
 * known by `key` (message id + block index); its complete text closes it.
 */
export type TextBlock = { key: string | null; messageId: string | null; text: string; open: boolean };

export type AssistantItem = {
  kind: 'assistant';
  id: number;
  /** The blocks' text, joined by blank lines. */
  text: string;
  /** True while any block is still growing. */
  streaming: boolean;
  blocks: TextBlock[];
};

export type ChatItem =
  | { kind: 'user'; id: number; text: string; screens?: Omit<Screen, 'text'>[] }
  | AssistantItem
  | { kind: 'tool'; id: number; name: string; detail: string | null }
  | { kind: 'tool-error'; id: number; text: string }
  | { kind: 'notice'; id: number; tone: NoticeTone; text: string }
  | { kind: 'result'; id: number; ok: boolean; summary: string; denied: string[] };

export type ChatState = {
  items: ChatItem[];
  /** The conversation to resume on the next message (from the run's init/result). */
  sessionId: string | null;
  runId: string | null;
  running: boolean;
  sawResult: boolean;
  nextId: number;
};

export type ChatAction =
  | { type: 'send'; text: string; screens?: Screen[] }
  | { type: 'started'; runId: string }
  | { type: 'rejected'; error: string }
  | { type: 'event'; runId: string; event: ChatEvent }
  | { type: 'reset' };

export const initialChat: ChatState = {
  items: [],
  sessionId: null,
  runId: null,
  running: false,
  sawResult: false,
  nextId: 1,
};

type NewItem = ChatItem extends infer I ? (I extends ChatItem ? Omit<I, 'id'> : never) : never;

function push(s: ChatState, item: NewItem): ChatState {
  return { ...s, items: [...s.items, { ...item, id: s.nextId } as ChatItem], nextId: s.nextId + 1 };
}

function resultSummary(e: Extract<ChatEvent, { kind: 'result' }>): string {
  const parts: string[] = [];
  if (e.turns !== null) parts.push(`${e.turns} turn${e.turns === 1 ? '' : 's'}`);
  if (e.durationMs !== null) parts.push(`${(e.durationMs / 1000).toFixed(1)} s`);
  if (e.costUsd !== null) parts.push(`$${e.costUsd.toFixed(4)}`);
  return parts.join(' · ') || (e.ok ? 'done' : 'failed');
}

function withBlocks(item: AssistantItem, blocks: TextBlock[]): AssistantItem {
  return { ...item, blocks, text: blocks.map((b) => b.text).join('\n\n'), streaming: blocks.some((b) => b.open) };
}

function replaceItem(s: ChatState, at: number, item: ChatItem): ChatState {
  return { ...s, items: s.items.map((old, i) => (i === at ? item : old)) };
}

/** Where the current run's items start (just after the message that started it). */
function runStart(s: ChatState): number {
  for (let i = s.items.length - 1; i >= 0; i--) if (s.items[i]!.kind === 'user') return i + 1;
  return 0;
}

/** The first block of the current run that `match` accepts, in transcript order. */
function findBlock(s: ChatState, match: (b: TextBlock) => boolean): { at: number; item: AssistantItem; block: number } | null {
  for (let at = runStart(s); at < s.items.length; at++) {
    const item = s.items[at]!;
    if (item.kind !== 'assistant') continue;
    const block = item.blocks.findIndex(match);
    if (block >= 0) return { at, item, block };
  }
  return null;
}

function setBlock(s: ChatState, hit: { at: number; item: AssistantItem; block: number }, next: TextBlock): ChatState {
  return replaceItem(s, hit.at, withBlocks(hit.item, hit.item.blocks.map((b, i) => (i === hit.block ? next : b))));
}

/** Adds a block to the assistant message at the end of the transcript, or starts one. */
function addBlock(s: ChatState, block: TextBlock): ChatState {
  const last = s.items.at(-1);
  if (last?.kind === 'assistant') return replaceItem(s, s.items.length - 1, withBlocks(last, [...last.blocks, block]));
  return push(s, { kind: 'assistant', text: block.text, streaming: block.open, blocks: [block] });
}

function onDelta(s: ChatState, e: Extract<ChatEvent, { kind: 'text-delta' }>): ChatState {
  const key = `${e.messageId ?? '?'}:${e.index}`;
  const open = findBlock(s, (b) => b.open && b.key === key);
  if (open) {
    const block = open.item.blocks[open.block]!;
    return setBlock(s, open, { ...block, text: block.text + e.text });
  }
  // Its complete text is already here: a late delta must not add the text again.
  if (e.messageId !== null && findBlock(s, (b) => !b.open && b.key === key)) return s;
  return addBlock(s, { key, messageId: e.messageId, text: e.text, open: true });
}

function onText(s: ChatState, e: Extract<ChatEvent, { kind: 'text' }>): ChatState {
  // The complete line does not say which block it is, so it closes the oldest
  // block of its message still streaming (blocks complete in order). An
  // unknown id on either side matches, so text is never shown twice.
  const streamed = findBlock(
    s,
    (b) => b.open && (b.messageId === e.messageId || b.messageId === null || e.messageId === null),
  );
  if (streamed) return setBlock(s, streamed, { ...streamed.item.blocks[streamed.block]!, text: e.text, open: false });
  return addBlock(s, { key: null, messageId: e.messageId, text: e.text, open: false });
}

/** The run is over: whatever was still streaming stays as it is. */
function closeBlocks(s: ChatState): ChatState {
  if (!s.items.some((i) => i.kind === 'assistant' && i.streaming)) return s;
  return {
    ...s,
    items: s.items.map((i) =>
      i.kind === 'assistant' && i.streaming ? withBlocks(i, i.blocks.map((b) => (b.open ? { ...b, open: false } : b))) : i,
    ),
  };
}

function onEvent(s: ChatState, e: ChatEvent): ChatState {
  switch (e.kind) {
    case 'init':
      return { ...s, sessionId: e.sessionId };
    case 'text-delta':
      return onDelta(s, e);
    case 'text':
      return onText(s, e);
    case 'tool':
      return push(s, { kind: 'tool', name: e.name, detail: e.detail });
    case 'tool-error':
      return push(s, { kind: 'tool-error', text: e.text });
    case 'result': {
      const next = { ...s, sawResult: true, sessionId: e.sessionId ?? s.sessionId };
      if (!e.ok && e.text) return push(next, { kind: 'notice', tone: 'err', text: e.text });
      return push(next, { kind: 'result', ok: e.ok, summary: resultSummary(e), denied: e.denied });
    }
    case 'notice':
      return push(s, { kind: 'notice', tone: 'dim', text: e.text });
    case 'stderr':
      return push(s, { kind: 'notice', tone: 'err', text: e.text });
    case 'error':
      return push(s, { kind: 'notice', tone: 'err', text: e.message });
    case 'exit': {
      const done = { ...closeBlocks(s), running: false, runId: null };
      if (e.cancelled) return push(done, { kind: 'notice', tone: 'warn', text: 'Cancelled.' });
      if (!s.sawResult && e.code !== 0) {
        const how = e.code !== null ? `with code ${e.code}` : `on ${e.signal ?? 'a signal'}`;
        return push(done, { kind: 'notice', tone: 'err', text: `claude exited ${how}` });
      }
      return done;
    }
  }
}

export function chatReducer(s: ChatState, a: ChatAction): ChatState {
  switch (a.type) {
    case 'send':
      return push({ ...s, running: true, runId: null, sawResult: false }, {
        kind: 'user', text: a.text,
        ...(a.screens?.length && { screens: a.screens.map(({ paneId, label }) => ({ paneId, label })) }),
      });
    case 'started':
      // Only the send still waiting for its id; after a reset it belongs to no one.
      return s.running && s.runId === null ? { ...s, runId: a.runId } : s;
    case 'rejected':
      return push({ ...s, running: false, runId: null }, { kind: 'notice', tone: 'err', text: a.error });
    case 'event':
      return a.runId === s.runId ? onEvent(s, a.event) : s;
    case 'reset':
      return { ...initialChat, nextId: s.nextId };
  }
}

/**
 * What the panel shows for a run in progress: "working" until its first text
 * or tool line, then a caret where the next text will appear.
 */
export function runIndicator(s: ChatState): 'idle' | 'working' | 'caret' {
  if (!s.running) return 'idle';
  for (let i = s.items.length - 1; i >= runStart(s); i--) {
    const kind = s.items[i]!.kind;
    if (kind === 'assistant' || kind === 'tool') return 'caret';
  }
  return 'working';
}
