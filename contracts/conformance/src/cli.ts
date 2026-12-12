// fos-conformance: the CONTRACTS K0 runner.
//
//   fos-conformance --base <url> --member <token> --profile <file> [--out <file>]
//   fos-conformance --offline [--profile <file>] [--contracts <dir>] [--out <file>]
//
// The member token can come from FOS_CONFORMANCE_MEMBER instead of the command
// line, so it stays out of process listings. It is never written to the report.
// Exit codes: 0 when no check failed, 1 when one did, 2 on a usage error.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROFILE, UsageError, loadProfile, validateMeta } from './meta.ts';
import { formatIssues } from './registry.ts';
import { type Report, run } from './runner.ts';

export const USAGE = `Usage:
  fos-conformance --base <url> --member <token> --profile <file> [--out <file>] [--fail-on-not-built]
  fos-conformance --offline [--profile <file>] [--contracts <dir>] [--out <file>]

Options:
  --base <url>          the server to check (http or https)
  --member <token>      a member session token (or set FOS_CONFORMANCE_MEMBER)
  --profile <file>      the K sections the server claims (default: profiles/founderos.json)
  --offline             validate the contracts and their fixtures; no server needed
  --contracts <dir>     the contracts directory (default: the one this runner sits in)
  --out <file>          where to write the report (default: conformance-report.json)
  --fail-on-not-built   count a claimed check that isn't built yet as a failure
  --quiet               print only failures and the summary
`;

export type CliArgs = {
  base?: string;
  member?: string;
  profile: string;
  offline: boolean;
  contracts?: string;
  out: string;
  failOnNotBuilt: boolean;
  quiet: boolean;
  help: boolean;
};

export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): CliArgs {
  const args: CliArgs = { profile: DEFAULT_PROFILE, offline: false, out: 'conformance-report.json', failOnNotBuilt: false, quiet: false, help: false };
  const takes = new Set(['--base', '--member', '--profile', '--contracts', '--out']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (takes.has(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      if (a === '--base') args.base = v;
      else if (a === '--member') args.member = v;
      else if (a === '--profile') args.profile = v;
      else if (a === '--contracts') args.contracts = v;
      else args.out = v;
    } else if (a === '--offline') args.offline = true;
    else if (a === '--fail-on-not-built') args.failOnNotBuilt = true;
    else if (a === '--quiet') args.quiet = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new UsageError(`unknown argument ${a}`);
  }
  args.member ??= env.FOS_CONFORMANCE_MEMBER || undefined;
  if (args.help) return args;
  if (!args.offline) {
    if (!args.base) throw new UsageError('--base is required (or use --offline)');
    let u: URL;
    try {
      u = new URL(args.base);
    } catch {
      throw new UsageError(`--base ${args.base} isn't a URL`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UsageError('--base must be http or https');
    if (u.username || u.password) throw new UsageError('--base must not carry credentials; pass the token with --member');
    if (!args.member) throw new UsageError('--member is required (or set FOS_CONFORMANCE_MEMBER)');
  }
  return args;
}

function summaryLine(r: Report): string {
  const s = r.summary;
  return `fos-conformance (${r.mode}, ${r.profile.name}): ${s.pass} pass, ${s.fail} fail, ${s.not_built} not built, ${s.skipped} skipped`;
}

export async function main(argv: string[], out: { log: (s: string) => void; err: (s: string) => void } = { log: console.log, err: console.error }): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    out.err(`fos-conformance: ${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    out.log(USAGE);
    return 0;
  }
  let report: Report;
  try {
    const profile = loadProfile(args.profile);
    report = await run({
      mode: args.offline ? 'offline' : 'online',
      profile,
      contractsDir: args.contracts ? resolve(args.contracts) : undefined,
      base: args.base,
      member: args.member,
      log: args.quiet ? undefined : (line) => out.log(line),
    });
  } catch (err) {
    out.err(`fos-conformance: ${(err as Error).message}`);
    return err instanceof UsageError ? 2 : 1;
  }
  const verdict = validateMeta('report', report);
  if (!verdict.ok) {
    out.err(`fos-conformance: the report doesn't match schemas/report.json: ${formatIssues(verdict.issues)}`);
    return 1;
  }
  writeFileSync(resolve(args.out), JSON.stringify(report, null, 2) + '\n');
  for (const s of report.sections) {
    for (const c of s.checks) {
      if (c.status === 'fail') out.err(`FAIL ${c.id} ${c.title}\n  ${(c.detail ?? '').split('\n').join('\n  ')}`);
      else if (!args.quiet) out.log(`${c.status.padEnd(9)} ${c.id} ${c.title}`);
    }
  }
  out.log(summaryLine(report));
  out.log(`report: ${resolve(args.out)}`);
  const notBuiltFails = args.failOnNotBuilt && report.summary.not_built > 0;
  if (notBuiltFails) out.err(`fos-conformance: ${report.summary.not_built} claimed checks aren't built (--fail-on-not-built)`);
  return report.summary.fail > 0 || notBuiltFails ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
