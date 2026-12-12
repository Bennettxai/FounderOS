// W05-01 (spec/v2/workstreams/W05-agents.md §5): web/src/avatars/catalog.json
// is the source; this writes the Go copy the avatar service embeds
// (desktop/backend-go/internal/founderos/agents/avatar_catalog.json).
// TestAvatarCatalogInSync fails on drift. Pass --check to fail on a stale copy
// instead of writing it.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const src = join(root, 'web', 'src', 'avatars', 'catalog.json');
const out = join(root, 'desktop', 'backend-go', 'internal', 'founderos', 'agents', 'avatar_catalog.json');

const catalog = JSON.parse(readFileSync(src, 'utf8'));
const body =
  JSON.stringify({ _generated: 'by scripts/fos/avatars/sync-catalog.mjs from web/src/avatars/catalog.json; do not edit', ...catalog }, null, 2) + '\n';

if (process.argv.includes('--check')) {
  const cur = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (cur !== body) {
    console.error(`sync-catalog: ${relative(root, out)} is stale. Run node scripts/fos/avatars/sync-catalog.mjs.`);
    process.exit(1);
  }
  console.log('sync-catalog: in sync');
} else {
  writeFileSync(out, body);
  console.log(`sync-catalog: wrote ${relative(root, out)} (catalog version ${catalog.version})`);
}
