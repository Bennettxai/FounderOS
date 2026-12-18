/**
 * Agent status -> dot tone. Same mapping as the root app's Dot primitive
 * (components/terminal.tsx): color means status only, and anything unknown is
 * off, never ok.
 */
export type Tone = 'ok' | 'warn' | 'err' | 'off';

const TONE: Record<string, Tone> = {
  active: 'ok',
  running: 'ok',
  ok: 'ok',
  idle: 'warn',
  training: 'warn',
  warn: 'warn',
  error: 'err',
  failed: 'err',
  fail: 'err',
  planned: 'off',
  off: 'off',
};

export function agentTone(status: string): Tone {
  return TONE[status.trim().toLowerCase()] ?? 'off';
}

export function statusLabel(status: string): string {
  const s = status.trim();
  return s ? s.toUpperCase() : 'UNKNOWN';
}
