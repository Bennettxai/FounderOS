import { rmSync } from 'node:fs';
import { PARTS_DIR } from './report';

/** A run starts with an empty parts folder, so report.json holds this run only. */
export default function globalSetup() {
  if (process.env.FOS_VISUAL_KEEP_PARTS === '1') return;
  rmSync(PARTS_DIR, { recursive: true, force: true });
}
