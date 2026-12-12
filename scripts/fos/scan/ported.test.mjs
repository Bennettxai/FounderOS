// node --test scripts/fos/scan/ported.test.mjs (S-X-02, S-H-17): the ported
// code check on in-memory fixtures. A missing header, a wrong commit, a
// missing notices row and a port from Paradev's never-ported parts each fail.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPorted, noticeRows, portBlocks } from './ported.mjs';

const PIN = '0d1dedacf7b6bb03b37b7a34ee093bf7a2f2d701';
const config = {
  sources: {
    paradev: { repo: 'https://github.com/ParadevAI/Paradev', commit: PIN, licence: 'MIT' },
    orca: { repo: 'https://github.com/stablyai/orca', commit: null, licence: 'MIT' },
  },
  never_ported: ['packages/agent-setup', 'packages/host-service/src/tunnel', 'apps/relay'],
  paths: ['desktop/src/main/pty-daemon/**', 'desktop/src/main/terminals'],
};

const header = ({ commit = '0d1dedac', from = 'packages/pty-daemon/src/main.ts', mit = true, copyright = true, changes = true } = {}) =>
  [
    '// SPDX-License-Identifier: MIT',
    `// Ported from https://github.com/ParadevAI/Paradev at ${commit},`,
    `//   ${from}`,
    `// ${copyright ? 'Copyright (c) 2025-2026 Superset Inc. ' : ''}${mit ? 'MIT License' : ''} (see THIRD_PARTY_NOTICES.md).`,
    changes ? '// FounderOS changes: none.' : '// (no note)',
    '',
    'export const x = 1;',
  ].join('\n');

const NOTICES = [
  '# Third-party notices',
  '',
  '## Ported source',
  '',
  '| FounderOS path | Source | Commit | Original path | Licence | Copyright |',
  '|---|---|---|---|---|---|',
  '| `desktop/src/main/pty-daemon/**` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/pty-daemon/src` | MIT | Copyright (c) 2025-2026 Superset Inc. |',
  '| `desktop/src/main/terminals/env.ts`, and `x()` in `terminals/short.ts` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/host-service/src/terminal/env-strip.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |',
  '',
  '## npm packages',
  '',
].join('\n');

function run(files, { notices = NOTICES, cfg = config, exists = () => true } = {}) {
  return checkPorted({ config: cfg, files: Object.keys(files), read: (f) => files[f] ?? null, notices, exists }).findings;
}

const good = { 'desktop/src/main/pty-daemon/main.ts': header(), 'desktop/src/main/terminals/env.ts': header({ from: 'packages/host-service/src/terminal/env-strip.ts' }) };

test('the notices table parses; shorthand paths are not rows', () => {
  const rows = noticeRows(NOTICES);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].paths, ['desktop/src/main/terminals/env.ts']);
  assert.equal(rows[0].commit, '0d1dedac');
  assert.equal(rows[0].licence, 'MIT');
});

test('headers in every form are found: next-line commit, "After", no https, mid-file', () => {
  const src = config.sources;
  assert.equal(portBlocks('// The map is ported from https://github.com/ParadevAI/Paradev at\n// 0d1dedac, packages/a/b.ts\n', src)[0].commit, '0d1dedac');
  assert.equal(portBlocks('// After ParadevAI/Paradev at 0d1dedac,\n//   packages/x.ts\n', src)[0].commit, '0d1dedac');
  const mid = portBlocks('a\nb\n\n// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,\n// packages/q.ts\n', src);
  assert.equal(mid[0].line, 4);
  assert.deepEqual(mid[0].original, ['packages/q.ts']);
  // A plain mention is not a port; a claim without a commit is.
  assert.equal(portBlocks('// Columns follow ParadevAI/Paradev naming.\n', src).length, 0);
  assert.equal(portBlocks('// Ported from ParadevAI/Paradev, packages/x.ts\n', src)[0].commit, null);
});

test('the good fixtures pass', () => {
  assert.deepEqual(run(good), []);
});

test('a missing header part fails, each by name', () => {
  const f = (h) => run({ ...good, 'desktop/src/main/pty-daemon/main.ts': h });
  assert.match(f(header({ mit: false })).join('\n'), /doesn't name the MIT licence/);
  assert.match(f(header({ copyright: false })).join('\n'), /no copyright line/);
  assert.match(f(header({ changes: false })).join('\n'), /no line names FounderOS's changes/);
  assert.match(f(header({ from: 'the daemon' })).join('\n'), /names no original path/);
  assert.match(f('// Ported from ParadevAI/Paradev, packages/pty-daemon/src/main.ts (MIT, Copyright (c) x). FounderOS changes: none.\n').join('\n'), /names no commit/);
});

test('a wrong commit fails, in the header or the notices row', () => {
  assert.match(run({ ...good, 'desktop/src/main/pty-daemon/main.ts': header({ commit: 'deadbeef' }) }).join('\n'), /at deadbeef, not the pinned 0d1dedac/);
  assert.match(run(good, { notices: NOTICES.replace('`0d1dedac` | `packages/pty-daemon', '`1234567` | `packages/pty-daemon') }).join('\n'), /notices row names commit 1234567/);
  assert.match(run(good, { notices: NOTICES.replace('| MIT | Copyright (c) 2025-2026 Superset Inc. |\n| `desktop/src/main/terminals', '| GPL-2.0 | x |\n| `desktop/src/main/terminals') }).join('\n'), /names licence GPL-2\.0/);
});

test('a missing notices row fails; a shorthand row path covers nothing', () => {
  const f = run({ ...good, 'desktop/src/main/terminals/short.ts': header({ from: 'packages/x.ts' }) });
  assert.deepEqual(f, ['desktop/src/main/terminals/short.ts:2: no THIRD_PARTY_NOTICES.md "Ported source" row covers this file']);
  assert.match(run(good, { notices: '# none\n' }).join('\n'), /no "## Ported source" rows/);
});

test('S-H-17: a port from agent-setup, the tunnel or the relay fails', () => {
  for (const from of ['packages/agent-setup/src/wrappers/claude.ts', 'packages/host-service/src/tunnel/index.ts', 'apps/relay/src/server.ts', 'packages/agent-setup']) {
    const f = run({ ...good, 'desktop/src/main/pty-daemon/main.ts': header({ from }) });
    assert.equal(f.length, 1, from);
    assert.match(f[0], /never ported \(S-H-17/);
  }
  // A neighbour with a similar name is fine.
  assert.deepEqual(run({ ...good, 'desktop/src/main/pty-daemon/main.ts': header({ from: 'packages/agent-setup-docs/x.ts' }) }), []);
});

test('a port outside the listed folders, or from an unpinned source, fails', () => {
  const outside = run({ ...good, 'desktop/src/main/terminals/harness/x.ts': header() }, { notices: NOTICES.replace('`desktop/src/main/terminals/env.ts`', '`desktop/src/main/terminals/env.ts`, `desktop/src/main/terminals/harness/x.ts`') });
  assert.deepEqual(outside, ['desktop/src/main/terminals/harness/x.ts:2: a port outside the folders scripts/fos/ported-paths.json lists']);
  const orca = run({ ...good, 'desktop/src/main/terminals/o.ts': '// Ported from https://github.com/stablyai/orca at abcdef1,\n// apps/x.ts MIT Copyright (c) 2026 Lovecast Inc. FounderOS changes: none.\n' });
  assert.ok(orca.some((x) => /orca, which has no pinned commit/.test(x)));
});

test('stale lists fail: an empty listed folder, a notices row naming a missing file', () => {
  assert.match(run({ 'desktop/src/main/terminals/env.ts': good['desktop/src/main/terminals/env.ts'] }).join('\n'), /lists desktop\/src\/main\/pty-daemon\/\*\*, which holds no ported file/);
  assert.match(run(good, { exists: (p) => p !== 'desktop/src/main/terminals/env.ts' }).join('\n'), /names desktop\/src\/main\/terminals\/env\.ts, which doesn't exist/);
});

test('data files and the scanner itself are not read', () => {
  assert.deepEqual(run({ ...good, 'desktop/src/main/terminals/seed.json': '{"$comment": "from ParadevAI/Paradev 0d1dedac"}', 'scripts/fos/scan/ported.mjs': header() }), []);
});
