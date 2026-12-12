// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { AVATAR } from '../visual/probes/exclusions';

// W03-20, CR12: the flicker harness excludes exactly one thing by marking, the
// agent avatar (`[data-agent-avatar]`, W05's marker). Every exclusion goes
// through a function named mask*, ignore*, exclude* or skip*, and the only
// selector any of them receives is the avatar marker. The self-test
// (selftest.vis.ts) proves a loop inside the marker passes and the same loop
// outside it fails.

const visual = resolve(dirname(fileURLToPath(import.meta.url)), '../visual');
const EXCLUDER = /^(mask|ignore|exclude|skip)[A-Z]/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') && !p.endsWith('.test.ts') ? [p] : [];
  });
}

type Call = { file: string; fn: string; arg: string };

function exclusionCalls(file: string, text: string): Call[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: Call[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      if (EXCLUDER.test(name)) {
        // the selector argument: the first string-ish argument (page objects come first in node-side helpers)
        const sel = n.arguments.find((a) => !(ts.isIdentifier(a) && /^(page|el|frames)$/.test(a.text)));
        out.push({ file, fn: name, arg: sel ? sel.getText(sf) : '' });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** What an argument expression stands for: AVATAR and `*.avatar` are the marker; a string literal is itself. */
function resolveArg(arg: string): string {
  if (arg === 'AVATAR' || /\.avatar$/.test(arg)) return AVATAR;
  const lit = arg.match(/^['"`](.*)['"`]$/);
  return lit ? lit[1]! : `<expression ${arg}>`;
}

describe('harness exclusions (W03-20)', () => {
  const all = files(visual);
  const calls = all.flatMap((f) => exclusionCalls(relative(visual, f), readFileSync(f, 'utf8')));

  it('the marker is W05 avatar marker, nothing else', () => {
    expect(AVATAR).toBe('[data-agent-avatar]');
  });

  it('finds exactly one selector passed to any mask or ignore function: the avatar marker', () => {
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls.map((c) => resolveArg(c.arg)))]).toEqual(['[data-agent-avatar]']);
  });

  it('the pixel probe masks it, the idle check ignores its damage, and landmarks skip it', () => {
    const fns = new Set(calls.map((c) => c.fn));
    expect(fns.has('maskSelector')).toBe(true);
    expect(fns.has('ignoreDamageIn')).toBe(true);
    expect(fns.has('ignoreLandmarksIn')).toBe(true);
  });

  it('the marker string itself appears only where it is defined', () => {
    const holders = all.filter((f) => readFileSync(f, 'utf8').includes('[data-agent-avatar]')).map((f) => relative(visual, f));
    expect(holders).toEqual(['probes/exclusions.ts']);
  });
});
