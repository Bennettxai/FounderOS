#!/usr/bin/env node
// The fos-conformance command. The runner is TypeScript that Node 22.18+ runs
// directly (type stripping), so there is no build step.
import { main } from './src/cli.ts';

process.exitCode = await main(process.argv.slice(2));
