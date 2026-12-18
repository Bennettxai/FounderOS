import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  MacHostResultSchema, MacHostSchema, MacSaveSchema, macDiskWarning, macLimits, macName,
  type MacHost, type MacHostResult, type MacSave, type MacVM,
} from '../../shared/mac-vms';
import type { MachineCreated } from '../../shared/machines';
import { DEFAULT_FOUNDEROS_URL } from '../../shared/urls';
import type { ActionResult } from '../../shared/workspace-data';
import type { Exec } from '../exec';
import { sshArgs } from '../hardware/remote';
import type { MachineRecord } from './types';

const GiB = 2 ** 30;
const macDir = '.bos-macs';
const setup = 'set -eu\numask 077\nexport PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin LIMA_HOME="$HOME/' + macDir +
  '" LIMA_TEMPLATES_PATH=/opt/homebrew/share/lima/templates\n';
const mini = new URL(DEFAULT_FOUNDEROS_URL).hostname;
const ssh = (alias: string, tty = false) => ['-o', 'HostName=' + mini, ...sshArgs(alias, tty)];
const failed = (error: string) => ({ ok: false as const, error });
const changed = failed('Mac or VM changed. Refresh the host before trying again.');
const noMac = failed('Check the Mac is online, signed in and supports Apple virtualization.');
const header = z.tuple([
  z.literal('BOS-MAC-1'), z.coerce.number().positive(), z.coerce.number().int().positive(),
  z.literal('1'), z.literal('1'), z.string().regex(/^\d+(\.\d+){1,2}$/), z.coerce.number().nonnegative(),
  z.enum(['0','1']), z.enum(['0','1']),
]);
const row = z.object({
  name: macName, status: z.string(), memory: z.number().positive(), cpus: z.int().positive(),
  vmType: z.literal('vz'), arch: z.literal('aarch64'),
  config: z.object({
    os: z.literal('Darwin'), plain: z.literal(true), video: z.object({display:z.literal('default')}),
    mounts: z.array(z.unknown()).max(0).nullish(),
    ssh: z.object({forwardAgent: z.literal(false).optional(), loadDotSSHPubKeys: z.literal(false).optional()}).optional(),
  }),
});
const status = (value: string): MacVM['state'] => {
  switch(value) {
    case 'Stopped': return 'stopped';
    case 'Running': return 'running';
    case 'Starting': return 'starting';
    case 'Stopping': return 'stopping';
    case 'Broken': return 'error';
    default: return 'unknown';
  }
};

export type MacDeps = {
  exec: Exec; home: string;
  miniHost?(): Promise<string | null>;
  miniLink?: string;
};

export function createMacVMs(deps: MacDeps, keyOf: (machine: MachineRecord) => string) {
  const busy = new Set<MacHost>();
  const enabled = new Set<MacHost>();
  if (existsSync(join(deps.home, macDir))) enabled.add('local');
  if (deps.miniLink && existsSync(deps.miniLink)) enabled.add('mini');
  const env = { HOME: deps.home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin', LANG: 'en_US.UTF-8' };
  const sshEnv = process.env.SSH_AUTH_SOCK ? { ...env, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : env;

  async function target(host: MacHost) {
    if (host === 'local') return null;
    const alias = await deps.miniHost?.();
    if (!alias || alias !== mini.split('.')[0]) throw Error('Configure the Mini first.');
    return alias;
  }

  async function run(alias: string | null, script: string, timeoutMs = 11000) {
    const out = await deps.exec(alias ? '/usr/bin/ssh' : '/bin/sh',
      alias ? [...ssh(alias), '/bin/sh -s'] : ['-s'], {
        env:alias ? sshEnv : env, cwd: deps.home, input: setup + script + '\n', timeoutMs, maxBytes: 4 * 1024 * 1024,
      });
    if (out.code !== 0 || out.overflow || out.error || out.timedOut) throw Error('Mac unavailable.');
    return out.stdout.toString();
  }

  async function inspect(host: MacHost, alias: string | null) {
    const lines = (await run(alias, probe)).trim().split('\n');
    const [, bytes, cpus, , , os, free, gui, installed] = header.parse(lines.splice(0, 9));
    const stamps = new Map<string,string>();
    const incomplete = new Set<string>();
    const records: MachineRecord[] = [];
    const vms: MacVM[] = [];
    let usedGiB = 0, usedCpus = 0;
    let version = '';
    for (const line of lines) {
      const image = /^image ((?:26|15)\.\d{1,2}(?:\.\d{1,2})?)$/.exec(line)?.[1];
      if (image) {
        if (os.localeCompare(image, 'en', { numeric:true }) >= 0 && image.localeCompare(version, 'en', {numeric:true}) > 0) version = image;
        continue;
      }
      const ready = /^ready ([a-z0-9-]+) ([a-fA-F0-9-]{36})$/.exec(line);
      if (ready) { stamps.set(ready[1]!, z.uuid().parse(ready[2])); continue; }
      if (line.startsWith('incomplete ')) {
        const name = macName.safeParse(line.slice(11)).data;
        if (name) incomplete.add(name);
        continue;
      }
      const raw = JSON.parse(line);
      // Lima can list a guest as Stopped before the IPSW installer finishes.
      const id = stamps.get(raw.name);
      if (!id) {
        const name = macName.safeParse(raw.name).data;
        if (name) incomplete.add(name);
        continue;
      }
      const entry = row.parse(raw);
      const ramGiB = entry.memory / GiB;
      const state = status(entry.status);
      if (state !== 'stopped') { usedGiB += ramGiB; usedCpus += entry.cpus; }
      const machine: MachineRecord = {
        source: host === 'mini' ? 'mini' : 'mac', scope: alias ?? 'local', id, kind: 'vm',
        name: entry.name, state, detail: 'macOS · ' + entry.cpus + ' vCPU · ' + ramGiB + ' GiB',
        preview: false, console: state === 'running',
        powers: state === 'running' ? ['stop'] : state === 'stopped' ? ['start'] : [],
      };
      records.push(machine);
      vms.push({ key: keyOf(machine), name: entry.name, state, ramGiB, cpus:entry.cpus });
    }
    const info = MacHostResultSchema.parse({
      ok:true, host, ramGiB: Math.floor(bytes / GiB), cpus, freeDiskGiB: Math.floor(free / 1024 ** 2),
      usedGiB, usedCpus, installed: installed === '1', version: version || null, busy: busy.has(host), vms,
      incomplete: [...incomplete],
    });
    if (!info.ok) throw Error('Invalid host.');
    return { records, info, gui: gui === '1' };
  }

  async function remember(host: MacHost) {
    enabled.add(host);
    if (host === 'mini' && deps.miniLink && !existsSync(deps.miniLink))
      await fs.writeFile(deps.miniLink, 'enabled\n', { mode:0o600, flag:'wx' }).catch(() => {});
  }
  async function macHost(host: MacHost): Promise<MacHostResult> {
    try {
      const alias = await target(MacHostSchema.parse(host));
      const { info } = await inspect(host, alias);
      if (info.vms.length) await remember(host);
      return info;
    } catch {
      return host === 'local' ? noMac : failed('Check the configured Mac mini SSH connection and its macOS sign-in.');
    }
  }
  async function scan(host: MacHost) {
    return (await inspect(host, await target(host))).records;
  }
  async function exclusive<T>(host: MacHost, fn: (alias: string | null) => Promise<T>) {
    if (busy.has(host)) return failed('Another VM request is running on this Mac.');
    busy.add(host);
    try { return await fn(await target(MacHostSchema.parse(host))); }
    catch { return failed('Could not confirm the operation. Refresh this Mac before retrying.'); }
    finally { busy.delete(host); }
  }
  async function macInstall(host: MacHost): Promise<ActionResult> {
    return exclusive(host, async alias => {
      if (!(await inspect(host, alias)).info.installed) {
        await run(alias, 'HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 NONINTERACTIVE=1 /opt/homebrew/bin/brew install lima', 900000);
        if (!(await inspect(host, alias)).info.installed) return failed('Lima unavailable. Check Homebrew on this Mac.');
      }
      return { ok:true as const };
    });
  }
  async function macSave(payload: MacSave): Promise<MachineCreated> {
    const req = MacSaveSchema.safeParse(payload).data;
    if (!req) return changed;
    const { host, cpus, ramGiB } = req;
    return exclusive(host, async alias => {
      const {info, gui, records} = await inspect(host, alias);
      if (!info.installed) return failed('Install Lima on the selected Mac first.');
      const {maxGiB, maxCpus} = macLimits(info);
      if (cpus > maxCpus || ramGiB > maxGiB) return failed('Reduce the allocation or stop another guest on this Mac.');
      let name: string;
      const size = ' --tty=false --cpus=' + cpus + ' --memory=' + ramGiB;
      if (req.action === 'create') {
        if (!info.version) return failed('No compatible macOS image. Check Lima on this Mac.');
        if (!gui) return failed('Sign in to the desktop on this Mac before creating a VM.');
        const storage = macDiskWarning(info.freeDiskGiB);
        if (storage) return failed(storage);
        name = req.name;
        if (info.incomplete?.includes(name)) return failed('Incomplete installation. Check its files or choose another name.');
        if (info.vms.some(vm => vm.name === name)) return failed('A VM already uses this name.');
        const major = info.version.split('.')[0]!;
        await run(alias, 'test ! -e "$LIMA_HOME/_config/default.yaml" && test ! -e "$LIMA_HOME/_config/override.yaml" || exit 1\n' +
          'test ! -e "$LIMA_HOME/' + name + '"\n' +
          'limactl create' + size + ' --name=' + name + ' --disk=64 --vm-type=vz --mount-none --plain --video template:macos-' + major +
          ' </dev/null\n/usr/bin/uuidgen > "$LIMA_HOME/' + name + '/.bos-ready"', 90 * 60000);
      } else {
        const m = records.find(r => keyOf(r) === req.key);
        if (!m || m.state !== 'stopped') return changed;
        name = m.name;
        await run(alias, guard(m) + 'limactl edit' + size + ' ' + name, 30000);
      }
      const vm = (await inspect(host, alias)).info.vms.find(vm => vm.name === name);
      if (!vm || vm.ramGiB !== ramGiB || vm.cpus !== cpus || (req.action === 'resize' && vm.key !== req.key)) return changed;
      await remember(host);
      return {ok:true as const, key:vm.key};
    });
  }

  async function power(host: MacHost, key: string, action: 'start'|'stop'): Promise<ActionResult> {
    return exclusive(host, async alias => {
      const { info, records, gui } = await inspect(host, alias);
      const m = records.find(record => keyOf(record) === key);
      const vm = info.vms.find(candidate => candidate.key === key);
      if (!m?.powers.includes(action) || !vm) return changed;
      if (action === 'start') {
        const { maxGiB, maxCpus } = macLimits(info);
        if (!gui) return failed('Sign in to the desktop on this Mac before starting the VM.');
        if (vm.ramGiB > maxGiB || vm.cpus > maxCpus) return failed('Resize this VM or stop another guest to free capacity.');
        if (info.freeDiskGiB < 4) return failed('Free up disk space on this Mac before starting.');
      }
      await run(alias, guard(m) + 'limactl ' + (action === 'start' ? 'start --tty=false --timeout=15m ' : 'stop ') + m.name, 16 * 60000);
      const after = (await inspect(host, alias)).info.vms.find(v => v.key === key);
      return after?.state === (action === 'start' ? 'running' : 'stopped') ? {ok:true as const} : changed;
    });
  }
  function consoleCommand(m: MachineRecord) {
    const cmd = guard(m) + 'exec limactl shell --workdir=/ ' + m.name;
    return m.source === 'mini'
      ? {file:'/usr/bin/ssh', args:[...ssh(m.scope,true), setup + cmd], env:sshEnv}
      : {file:'/bin/sh', args:['-c', setup + cmd], env};
  }
  return { enabled, scan, macHost, macSave, macInstall, power, consoleCommand };
}

function guard(m: MachineRecord) {
  const dir = '"$LIMA_HOME/' + macName.parse(m.name) + '"';
  return 'test -f ' + dir + '/lima.yaml && test "$(cat ' + dir + '/.bos-ready)" = ' + z.uuid().parse(m.id) + ' || exit 1\n';
}

// Read a single snapshot on the selected host. Only FounderOS-created guests have a completion stamp.
const probe = String.raw`echo BOS-MAC-1
sysctl -n hw.memsize hw.logicalcpu kern.hv_support hw.optional.arm64 kern.osproductversion
df -k "$HOME" | awk 'END { print $4 }'
if [ "$(stat -f %u /dev/console)" = "$(id -u)" ]; then echo 1; else echo 0; fi
if [ ! -x /opt/homebrew/bin/limactl ]; then echo 0; exit; fi
echo 1
for major in 15 26; do
  image="/opt/homebrew/share/lima/templates/_images/macos-$major.yaml"
  if [ -r "/opt/homebrew/share/lima/templates/macos-$major.yaml" ] &&
     [ -r /opt/homebrew/share/lima/lima-guestagent.Darwin-aarch64.gz ] &&
     [ -r "$image" ] && grep -Fq 'https://updates.cdn-apple.com/' "$image" &&
     grep -Eq 'sha256:[0-9a-f]{64}' "$image"; then
    sed -nE 's|^.*UniversalMac_([0-9.]+)_[^/]*\.ipsw.*$|image \1|p' "$image"
  fi
done
if [ -d "$LIMA_HOME" ]; then
  for dir in "$LIMA_HOME"/[a-z]*; do
    [ -d "$dir" ] || continue
    if [ -s "$dir/.bos-ready" ]; then printf 'ready %s %s\n' "$(basename "$dir")" "$(cat "$dir/.bos-ready")"
    else printf 'incomplete %s\n' "$(basename "$dir")"; fi
  done
  limactl list --tty=false --json
fi`;
