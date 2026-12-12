// npm run api:gen (SPEC §6.4): ../docs/founderos/openapi.yaml -> src/api/schema.d.ts
// with openapi-typescript. Fails loudly while the contract (X09) does not exist,
// leaving the hand-written placeholder in place.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = join(web, '..', 'docs', 'founderos', 'openapi.yaml');
const out = join(web, 'src', 'api', 'schema.d.ts');

if (!existsSync(spec)) {
  console.error(
    [
      `api:gen: ${relative(process.cwd(), spec)} does not exist.`,
      '  The FounderOS API contract (SPEC §6.4, item X09) has not landed yet, so nothing was generated.',
      `  ${relative(process.cwd(), out)} is still the hand-written placeholder.`,
      '  Run npm run api:gen again once the yaml exists; it replaces the placeholder.',
    ].join('\n'),
  );
  process.exit(1);
}

const bin = join(web, 'node_modules', '.bin', 'openapi-typescript');
const r = spawnSync(bin, [spec, '--output', out], { cwd: web, stdio: 'inherit' });
if (r.error) {
  console.error(`api:gen: could not run openapi-typescript (${r.error.message}). Run npm install in web/.`);
  process.exit(1);
}
process.exit(r.status ?? 1);
