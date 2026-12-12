import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, parseFrameSrc } from '../../csp';

// W01-SEC-05c under D9: the Go server's copy of the policy
// (desktop/backend-go/internal/founderos/webserve/csp.go) and this one must
// agree. Both test against the same golden cases (Go: TestCSPMatchesWebPolicy).
const golden = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../desktop/backend-go/internal/founderos/webserve/testdata/csp-golden.json'), 'utf8'),
) as { cases: { api: string; scriptHashes: string[]; frameSrc: string; policy: string }[] };

describe('CSP parity with the Go-served page', () => {
  it('has cases', () => expect(golden.cases.length).toBeGreaterThan(0));
  for (const [i, c] of golden.cases.entries()) {
    it(`case ${i}`, () => {
      expect(contentSecurityPolicy({ api: c.api, scriptHashes: c.scriptHashes, frameSrc: parseFrameSrc(c.frameSrc) })).toBe(c.policy);
    });
  }
});
