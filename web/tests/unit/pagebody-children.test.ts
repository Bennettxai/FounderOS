// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// W03-05 (research 05 §1.5): the library's PageBody clones every direct child
// with `glass-arrive` (a 14 px rise). A direct child that remounts later (a
// `key` that changes, or a conditional that swaps one element for another)
// rises again while its neighbours stay put: Settings' tab bar jumped 14 px on
// every tab switch. So no direct child of <PageBody> may carry a `key` or be a
// conditional expression; such content goes inside one stable wrapper, which
// arrives once. Parsed with the TypeScript compiler, every .tsx under web/src.

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const src = join(web, 'src');

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** The library's files (they carry its copyright line); never edited here (run rule 5). */
const KIT = new Set<string>((JSON.parse(readFileSync(join(web, 'fos-library.json'), 'utf8')) as { files: string[] }).files);

/**
 * Kit files may have such children: since kit v1.1.0 (L-W03-5) the kit's PageBody defaults to
 * `arrive="once"`, so only the children of its first mount rise, and a later one just appears.
 */
const KIT_PAGE = join(src, 'components/ui/page.tsx');

export type Offence = { file: string; line: number; kind: 'key' | 'conditional'; text: string };

const isConditional = (e: ts.Expression): boolean => {
  const x = ts.isParenthesizedExpression(e) ? e.expression : e;
  if (ts.isConditionalExpression(x)) return true;
  if (ts.isBinaryExpression(x)) {
    const op = x.operatorToken.kind;
    return op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken;
  }
  return false;
};

export function pageBodyOffences(file: string, text: string): Offence[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: Offence[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === 'PageBody') {
      for (const child of n.children) {
        if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
          const attrs = ts.isJsxElement(child) ? child.openingElement.attributes : child.attributes;
          if (attrs.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'key')) {
            out.push({ file, line: line(child), kind: 'key', text: child.getText(sf).split('\n')[0]!.trim() });
          }
        } else if (ts.isJsxExpression(child) && child.expression && isConditional(child.expression)) {
          out.push({ file, line: line(child), kind: 'conditional', text: child.getText(sf).split('\n')[0]!.trim() });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('PageBody direct children (W03-05)', () => {
  it('the parser finds a keyed child and a conditional child', () => {
    const planted = `const a = <PageBody><Block key={tab} /><div>{x}</div>{open ? <A /> : <B />}{ready && <C />}</PageBody>;`;
    expect(pageBodyOffences('planted.tsx', planted).map((o) => o.kind)).toEqual(['key', 'conditional', 'conditional']);
    const fine = `const a = <PageBody><div><Block key={tab} />{open ? <A /> : <B />}</div><Card /></PageBody>;`;
    expect(pageBodyOffences('fine.tsx', fine)).toEqual([]);
  });

  it('no .tsx under web/src gives PageBody a keyed or conditional direct child', () => {
    const files = tsxFiles(src);
    expect(files.length).toBeGreaterThan(100);
    const offences = files.flatMap((f) => pageBodyOffences(relative(web, f), readFileSync(f, 'utf8')));
    const own = offences.filter((o) => !KIT.has(o.file));
    expect(own.map((o) => `${o.file}:${o.line} ${o.kind}: ${o.text}`)).toEqual([]);
    // The kit's own (dashboard.tsx's conditional child) rely on its PageBody arriving once (L-W03-5).
    const page = readFileSync(KIT_PAGE, 'utf8');
    expect(page).toMatch(/arrive = 'once'/);
    expect(page).toMatch(/rises && 'glass-arrive'/);
    // No FounderOS PageBody opts back into 'always'.
    const always = files.filter((f) => !KIT.has(relative(web, f)) && /<PageBody[^>]*arrive="always"/.test(readFileSync(f, 'utf8')));
    expect(always.map((f) => relative(web, f))).toEqual([]);
  });
});
