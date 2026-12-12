import { api } from '@/api/client';
import { errorBodyMessage } from '@/lib/api-error';
import type { OutboxItem, SendResult } from './outbox';

/**
 * Sending one captured idea (W14-13, W14-21): POST /api/v1/fos/studio/ideas
 * (W09-12) with the Idempotency-Key made at capture time and `captured_at`,
 * so an idea sent late keeps the time it was written (W09-61). W09's exact
 * duplicate answer, 409 idea_exists, is "you already have this one".
 */
export async function sendIdea(item: OutboxItem): Promise<SendResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'offline' };
  let res: { data?: unknown; error?: unknown; response: Response };
  try {
    res = await api.POST('/api/v1/fos/studio/ideas', {
      params: { header: { 'X-Workspace-ID': item.workspace_id, 'Idempotency-Key': item.key } },
      body: { title: item.body.title, body: item.body.body ?? null, day: item.body.day ?? null, captured_at: item.captured_at },
    });
  } catch (e) {
    if (e instanceof TypeError) return { kind: 'offline' };
    return { kind: 'retry', message: e instanceof Error ? e.message : String(e) };
  }
  const { data, error, response } = res;
  if (response.ok) {
    const id = (data as { idea?: { id?: string } } | undefined)?.idea?.id ?? '';
    return { kind: 'created', id };
  }
  const { message, code } = errorBodyMessage(error);
  if (response.status === 409 && code === 'idea_exists') {
    const detail = (error as { error?: { detail?: { idea?: { id?: string } } } } | undefined)?.error?.detail;
    return { kind: 'exists', id: detail?.idea?.id ?? null };
  }
  const msg = message ?? `Saving the idea failed (HTTP ${response.status}).`;
  if (response.status >= 500 || response.status === 429 || response.status === 0) return { kind: 'retry', message: msg };
  return { kind: 'refused', message: msg };
}
