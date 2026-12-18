/**
 * What the bar at the bottom of the Space shows above itself: your newest
 * message and what came back for it. Pure, so it is tested without a DOM.
 */
import type { ChatItem } from '../build/chat-log';

export type Exchange = {
  user: string | null;
  screens?: Extract<ChatItem, { kind: 'user' }>['screens'];
  commands?: string[];
  /** The answer to that message so far: its text blocks, joined across tool calls. */
  answer: string | null;
  /** The tool that is the last thing to have happened, while no text has followed it. */
  working: string | null;
  failed: string | null;
};

export function lastExchange(items: readonly ChatItem[]): Exchange {
  let start = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.kind === 'user') {
      start = i;
      break;
    }
  }
  if (start < 0) return { user: null, answer: null, working: null, failed: null };

  const first = items[start]!;
  const texts: string[] = [];
  const commands: string[] = [];
  let working: string | null = null;
  let failed: string | null = null;
  for (const item of items.slice(start + 1)) {
    if (item.kind === 'assistant') {
      if (item.text) texts.push(item.text);
      working = null;
    } else if (item.kind === 'tool') {
      if (item.name === 'Bash' && item.detail) commands.push(item.detail);
      working = item.detail ? `${item.name} ${item.detail}` : item.name;
    } else if (item.kind === 'notice' && item.tone === 'err') {
      failed = item.text;
    } else if (item.kind === 'result') {
      working = null;
      if (!item.ok) failed = item.summary;
    }
  }
  return {
    user: first.kind === 'user' ? first.text : null,
    ...(first.kind === 'user' && first.screens && { screens: first.screens }),
    ...(commands.length && { commands }),
    answer: texts.length > 0 ? texts.join('\n\n') : null,
    working,
    failed,
  };
}
