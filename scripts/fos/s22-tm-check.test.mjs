// node --test scripts/fos/s22-tm-check.test.mjs (S-TM-01 to S-TM-03): the
// 2.2 sections of THREAT-MODEL.md pass the check at the current phase, and the
// check fails on each way a row can stop being honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COLUMNS, DOC, SECTIONS, checkDoc, refsIn, repoResolver, segments, splitRow } from './s22-tm-check.mjs';
import { PHASES, ROOT, currentPhase, phaseFromTags, reached } from './s22-phase.mjs';

const real = fs.readFileSync(path.join(ROOT, DOC), 'utf8');
const resolve = repoResolver();

// A minimal doc with every section, every id and every required text. Each
// row names a test that exists (this file) unless a test cell is given.
const EXISTS = '`scripts/fos/s22-tm-check.test.mjs`';
function doc({ cells = {}, drop = [], extra = {}, omitSection, omitText } = {}) {
  const out = ['# Threat model', ''];
  SECTIONS.forEach((sec, n) => {
    if (sec.key === omitSection) return;
    out.push(`## ${n + 5}. ${sec.heading} (fixture)`, '');
    for (const r of sec.required) if (r !== omitText) out.push(`${r} text.`);
    out.push('', `| ${COLUMNS.join(' | ')} |`, `|${COLUMNS.map(() => '---').join('|')}|`);
    for (const id of sec.ids) {
      if (drop.includes(id)) continue;
      const c = { threat: 'a threat', control: 'a control', items: 'S-X-01', test: EXISTS, ...(cells[id] ?? {}) };
      out.push(`| ${id} | ${c.threat} | ${c.control} | ${c.items} | ${c.test} |`);
    }
    for (const line of extra[sec.key] ?? []) out.push(line);
    out.push('');
  });
  return out.join('\n');
}
const errorsOf = (md, phase = null) => checkDoc(md, { phase, resolve }).errors;

test('the real threat model passes at the current phase', () => {
  const r = checkDoc(real, { phase: currentPhase(), resolve });
  assert.deepEqual(r.errors, []);
  for (const sec of SECTIONS) assert.equal(r.rows.filter((x) => x.section === sec.key).length, sec.ids.length, sec.key);
});

test('the real threat model passes at P0, and every planned row is due in P1 to P4', () => {
  const r = checkDoc(real, { phase: 'P0', resolve });
  assert.deepEqual(r.errors, []);
  for (const row of r.rows) for (const p of row.planned) assert.ok(['P1', 'P2', 'P3', 'P4'].includes(p.phase), `${row.id} planned ${p.phase}`);
});

test('at the P6 gate every row still planned fails, and nothing else does (S-D-01)', () => {
  const r = checkDoc(real, { phase: 'P6', resolve });
  const planned = r.rows.filter((x) => x.planned.length);
  assert.ok(planned.length > 0);
  assert.equal(r.errors.length, planned.reduce((n, x) => n + x.planned.length, 0));
  for (const e of r.errors) assert.match(e, /still planned P\d at the P6 gate/);
});

test('the real threat model names no test that is neither built nor planned', () => {
  const r = checkDoc(real, { phase: null, resolve });
  for (const row of r.rows) for (const ref of row.built) assert.ok(resolve(ref), `${row.id}: ${ref.text}`);
});

test('the fixture doc passes', () => {
  assert.deepEqual(errorsOf(doc()), []);
});

test('a missing section, row or required text fails', () => {
  assert.match(errorsOf(doc({ omitSection: 'importer' })).join('\n'), /S-TM-02 .* section missing/);
  assert.match(errorsOf(doc({ drop: ['H7'] })).join('\n'), /row H7 missing/);
  assert.match(errorsOf(doc({ omitText: '**The reach rule.**' })).join('\n'), /S-TM-03 .* missing required text/);
});

test('an unknown or repeated id fails', () => {
  const unknown = errorsOf(doc({ extra: { harness: [`| H12 | t | c | i | ${EXISTS} |`] } }));
  assert.match(unknown.join('\n'), /H12: not one of this section's ids/);
  const repeated = errorsOf(doc({ extra: { importer: [`| I3 | t | c | i | ${EXISTS} |`] } }));
  assert.match(repeated.join('\n'), /I3: repeated/);
});

test('a row with no control, no item, no threat or no test fails', () => {
  assert.match(errorsOf(doc({ cells: { H1: { control: '' } } })).join('\n'), /H1: names no control/);
  assert.match(errorsOf(doc({ cells: { I2: { items: '' } } })).join('\n'), /I2: names no item/);
  assert.match(errorsOf(doc({ cells: { SH3: { threat: '' } } })).join('\n'), /SH3: names no threat/);
  assert.match(errorsOf(doc({ cells: { E1: { test: 'a manual check' } } })).join('\n'), /E1: names no test/);
  assert.match(errorsOf(doc({ cells: { E2: { test: '`npm test`' } } })).join('\n'), /E2: names no test/);
});

test('a row with the wrong number of cells fails', () => {
  const errs = errorsOf(doc({ extra: { sharing: ['| SH15 | only | three |'] } }));
  assert.match(errs.join('\n'), /a row with 3 cells, not 5/);
});

test('a built test that does not exist fails; one that exists passes', () => {
  assert.deepEqual(errorsOf(doc({ cells: { H2: { test: '`TestNoPermissionBypassFlags`' } } })), []);
  assert.match(errorsOf(doc({ cells: { H2: { test: '`TestS22NoSuchTestAnywhere`' } } })).join('\n'), /H2: test TestS22NoSuchTestAnywhere doesn't exist/);
  assert.match(errorsOf(doc({ cells: { H2: { test: '`desktop/src/main/security/no-such.test.ts`' } } })).join('\n'), /no-such\.test\.ts doesn't exist/);
  assert.deepEqual(errorsOf(doc({ cells: { H2: { test: '`scripts/fos/security-docs-check.test.mjs › the security documents exist`' } } })), []);
  assert.match(
    errorsOf(doc({ cells: { H2: { test: '`scripts/fos/security-docs-check.test.mjs › a title that is not there`' } } })).join('\n'),
    /a title that is not there doesn't exist/,
  );
});

test('a test file named without its repo path fails', () => {
  assert.match(errorsOf(doc({ cells: { I1: { test: 'planned P2: `read-guard.test.ts`' } } })).join('\n'), /I1: name test file read-guard\.test\.ts by its repo path/);
});

test('a planned test passes before its gate and fails from it on', () => {
  const planned = doc({ cells: { H4: { test: `${EXISTS}; planned P2: \`TestS22NotBuiltYet\`` } } });
  assert.deepEqual(errorsOf(planned, null), []);
  assert.deepEqual(errorsOf(planned, 'P1'), []);
  assert.match(errorsOf(planned, 'P2').join('\n'), /H4: still planned P2 at the P2 gate \(TestS22NotBuiltYet\)/);
  assert.match(errorsOf(planned, 'P5').join('\n'), /H4: still planned P2 at the P5 gate/);
});

test('a cell can hold several planned phases, each held to its own gate', () => {
  const md = doc({ cells: { H7: { test: 'planned P2: `TestS22A`; planned P3: `TestS22B`' } } });
  assert.equal(errorsOf(md, 'P2').length, 1);
  assert.equal(errorsOf(md, 'P3').length, 2);
});

test('"planned" without a phase, an unknown phase, or a planned marker with no test fails', () => {
  assert.match(errorsOf(doc({ cells: { I5: { test: `${EXISTS}; planned later` } } })).join('\n'), /"planned" needs a phase/);
  assert.match(errorsOf(doc({ cells: { I5: { test: 'planned P9: `TestS22X`' } } })).join('\n'), /planned P9 is not one of/);
  assert.match(errorsOf(doc({ cells: { I5: { test: `${EXISTS}; planned P2: the canary suite` } } })).join('\n'), /planned P2 names no test/);
});

test('splitRow keeps a | inside backticks or escaped', () => {
  assert.deepEqual(splitRow('| a | `x | y` | b \\| c |'), ['a', '`x | y`', 'b | c']);
});

test('refsIn and segments read Go tests, test files and subtest titles', () => {
  assert.deepEqual(
    refsIn('`TestA`, `FuzzB`, `web/tests/e2e/x.spec.ts › one two`, `a/b_test.go`, `FOS_X`, `npm test`').map((r) => r.text),
    ['TestA', 'FuzzB', 'web/tests/e2e/x.spec.ts › one two', 'a/b_test.go'],
  );
  assert.deepEqual(segments('`TestA`; planned P3: `TestB`').map((s) => s.phase), [null, 'P3']);
});

test('phases come from FOS22_PHASE, else the newest fos22 tag', () => {
  assert.equal(phaseFromTags(['fos21-p9', 'fos22-p0', 'fos22-p2', 'fos22-p1', '']), 'P2');
  assert.equal(phaseFromTags(['fos21-p9']), null);
  assert.equal(currentPhase({ env: { FOS22_PHASE: 'p3' } }), 'P3');
  assert.throws(() => currentPhase({ env: { FOS22_PHASE: 'P9' } }), /not one of/);
  assert.equal(reached('P2', null), false);
  assert.equal(reached('P2', 'P1'), false);
  assert.equal(reached('P2', 'P2'), true);
  assert.equal(PHASES.length, 8);
});
