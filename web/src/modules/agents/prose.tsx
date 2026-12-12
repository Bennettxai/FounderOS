import * as React from 'react';
import { Chip } from '@/components/ui/chip';

/**
 * Refs and times inside chat text (M02 §6, R4): a module's thread tells the
 * view how its prose links back to the module.
 *
 * - `[Austin reel v3 · 0:14](fos-ref:edit/<id>?v=3&t=14000)` renders as a chip
 *   (a timestamp chip when it has `t`); a malformed one is its label as plain
 *   text, and with no `onRef` every ref is its label as plain text.
 * - With `onTime`, a bare time in the assistant's prose (`0:14`, `1:02:03`)
 *   renders as a timestamp chip that calls it. Without, times stay text.
 *
 * Every other thread passes nothing, and its prose stays plain.
 */
export type ProseRef = { kind: string; id: string; version?: number; t?: number };
export type ProseRefs = {
  onRef?: (ref: ProseRef) => void;
  onTime?: (ms: number) => void;
};
export const ProseRefsContext = React.createContext<ProseRefs | null>(null);

export type ProseToken = { kind: 'text'; text: string } | { kind: 'ref'; label: string; ref: ProseRef } | { kind: 'time'; text: string; ms: number };

const LINK = /\[([^\]\n]{1,200})\]\((fos-ref:[^)\s]{1,300})\)/g;
const TARGET = /^fos-ref:([a-z]{2,20})\/([A-Za-z0-9_.-]{1,120})(?:\?([A-Za-z0-9=&]{0,60}))?$/;
/** m:ss or h:mm:ss, not part of a longer number, a ratio or a clock time with am/pm. */
const TIME = /(?<![\d:.])(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?![\d:])(?!\s?[aApP][mM]\b)/g;

function parseTarget(target: string): ProseRef | null {
  const m = TARGET.exec(target);
  if (!m) return null;
  const ref: ProseRef = { kind: m[1]!, id: m[2]! };
  for (const pair of (m[3] ?? '').split('&').filter(Boolean)) {
    const [k, v] = pair.split('=');
    const n = Number(v);
    if (!v || !Number.isInteger(n) || n < 0) return null;
    if (k === 'v') ref.version = n;
    else if (k === 't') ref.t = n;
    else return null;
  }
  return ref;
}

function timeTokens(text: string, out: ProseToken[]) {
  let at = 0;
  for (const m of text.matchAll(TIME)) {
    const [h, min, sec] = [m[1] != null ? Number(m[1]) : null, Number(m[2]), Number(m[3])];
    if (sec > 59 || (h != null && min > 59)) continue;
    if (m.index! > at) out.push({ kind: 'text', text: text.slice(at, m.index) });
    out.push({ kind: 'time', text: m[0], ms: (((h ?? 0) * 60 + min) * 60 + sec) * 1000 });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) });
}

/** Split prose into text, ref chips and (with `times`) timestamp chips; adjacent text merges. Pure. */
export function proseTokens(text: string, opts: { times?: boolean } = {}): ProseToken[] {
  const raw: ProseToken[] = [];
  const plain = (s: string) => (opts.times ? timeTokens(s, raw) : s && raw.push({ kind: 'text', text: s }));
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    plain(text.slice(at, m.index));
    const ref = parseTarget(m[2]!);
    raw.push(ref ? { kind: 'ref', label: m[1]!, ref } : { kind: 'text', text: m[1]! });
    at = m.index! + m[0].length;
  }
  plain(text.slice(at));
  const out: ProseToken[] = [];
  for (const t of raw) {
    const last = out[out.length - 1];
    if (t.kind === 'text' && last?.kind === 'text') last.text += t.text;
    else if (t.kind !== 'text' || t.text) out.push(t);
  }
  return out;
}

/** A ref as the markdown link a message carries (`[label](fos-ref:kind/id?v=3)`). */
export function refMarkdown(r: { label: string; kind: string; id: string; version?: number | null; t?: number | null }): string {
  const q = [r.version != null ? `v=${r.version}` : '', r.t != null ? `t=${r.t}` : ''].filter(Boolean).join('&');
  return `[${r.label.replace(/[[\]\n]/g, ' ').trim()}](fos-ref:${r.kind}/${r.id}${q ? `?${q}` : ''})`;
}

/**
 * Chat text with its refs and times. `times` turns bare times into chips
 * (assistant prose only, and only when the thread gave `onTime`).
 */
export function RichText({ text, times }: { text: string; times?: boolean }) {
  const refs = React.useContext(ProseRefsContext);
  const onTime = times ? refs?.onTime : undefined;
  const tokens = React.useMemo(() => proseTokens(text, { times: !!onTime }), [text, onTime]);
  return (
    <>
      {tokens.map((t, i) => {
        if (t.kind === 'text') return <React.Fragment key={i}>{t.text}</React.Fragment>;
        if (t.kind === 'time') {
          return (
            <Chip key={i} size="compact" pressed={false} onPressedChange={() => onTime?.(t.ms)} title={`Play from ${t.text}`} data-testid="ref-chip" data-kind="time" data-at={t.ms} className="mx-0.5 align-baseline">
              {t.text}
            </Chip>
          );
        }
        if (!refs?.onRef) return <React.Fragment key={i}>{t.label}</React.Fragment>;
        return (
          <Chip
            key={i}
            size="compact"
            pressed={false}
            onPressedChange={() => refs.onRef?.(t.ref)}
            data-testid="ref-chip"
            data-kind={t.ref.t != null ? 'time' : t.ref.kind}
            data-ref={`${t.ref.kind}:${t.ref.id}`}
            data-at={t.ref.t}
            className="mx-0.5 align-baseline"
          >
            {t.label}
          </Chip>
        );
      })}
    </>
  );
}
