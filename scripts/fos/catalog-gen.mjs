// npm run api:gen (M10-B01): desktop/backend-go connections catalogue ->
// web/src/api/catalog.gen.ts, through the Go generator so the catalogue has
// one source. Pass --check to fail on a stale file instead of writing it.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = ['run', './cmd/fos-catalog-gen', '-out', join(root, 'web', 'src', 'api', 'catalog.gen.ts')];
if (process.argv.includes('--check')) args.push('-check');
const r = spawnSync('go', args, { cwd: join(root, 'desktop', 'backend-go'), stdio: 'inherit' });
if (r.error) {
  console.error(`catalog-gen: could not run go (${r.error.message}). The catalogue is generated from desktop/backend-go.`);
  process.exit(1);
}
process.exit(r.status ?? 1);
