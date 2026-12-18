import { z } from 'zod';
import { SSH_TARGET } from '../../shared/hardware';
import type { Exec } from '../exec';
import { parseGraphics, parseMemory, parseProcesses, type Sample } from './sample';

// Fixed, read-only probe sent on stdin. No credentials, files, daemons, or renderer input on the host.
// Macs with Node expose per-core counters. Stock macOS can report only the aggregate via iostat.
const probe = `
export LC_ALL=C PATH=/usr/bin:/bin:/usr/sbin:/sbin
split() { printf '\\n::BOS::\\n'; }
platform=$(uname -s)
printf 'BOS-HW1\\n%s\\n' "$platform"
hostname
case "$platform" in
  Darwin)
    sysctl -n machdep.cpu.brand_string hw.logicalcpu hw.memsize
    sysctl -n kern.boottime | awk -v now="$(date +%s)" '{printf "%d\\n", now - $4}'
    per_core=no
    for node in /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
      if [ -x "$node" ] && "$node" -e 'for (const {times:t} of require("node:os").cpus()) console.log(t.idle, t.idle+t.sys+t.nice+t.user+t.irq)'; then
        per_core=yes
        break
      fi
    done
    if [ "$per_core" = no ]; then
      iostat -n 0 -c 2 -w 1 | awk 'END {if (NF >= 3) print "busy", 100-$3}'
    fi
    split
    vm_stat
    split
    ioreg -r -c AGXAccelerator -l -w0
    ;;
  Linux)
    awk -F ': ' '/^(model name|Hardware)[[:space:]]*:/ {print $2; found=1; exit} END {if (!found) print "Linux CPU"}' /proc/cpuinfo
    grep -c '^cpu[0-9]' /proc/stat
    awk '/^MemTotal:/ {printf "%.0f\\n", $2 * 1024}' /proc/meminfo
    cut -d. -f1 /proc/uptime
    awk '/^cpu[0-9]/ {printf "%.0f %.0f\\n", $5+$6, $2+$3+$4+$5+$6+$7+$8+$9}' /proc/stat
    split
    grep '^MemAvailable:' /proc/meminfo
    split
    if command -v nvidia-smi >/dev/null 2>&1; then
      nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits
      nvidia-smi pmon -s u -c 1
    fi
    ;;
  *) exit 2 ;;
esac
split
ps -A -o pid=,ppid=,rss=,time=,comm=
`;

function nvidia(text: string): Sample['graphics'] {
  const graphics: Sample['graphics'] = { gpus: [], times: new Map(), instantaneous: true };
  for (const line of text.split('\n')) {
    const gpu = /^([^,]{1,100}),\s*(\d+|\[N\/A\]),\s*(\d+),\s*(\d+)$/.exec(line.trim());
    if (gpu && Number(gpu[3]) <= Number(gpu[4]) && Number(gpu[4]) < 1e8) {
      graphics.gpus.push({
        name: gpu[1]!, cores: null, busy: Number(gpu[2]) <= 100 ? Number(gpu[2]) : null,
        memory: { used: Number(gpu[3]) * 1024 ** 2, total: Number(gpu[4]) * 1024 ** 2 },
      });
    }
    const proc = /^\s*\d+\s+(\d+)\s+\w+\s+(\d+)\s/.exec(line);
    if (proc && Number(proc[2]) <= 100) {
      const pid = Number(proc[1]);
      graphics.times.set(pid, (graphics.times.get(pid) ?? 0) + Number(proc[2]));
    }
  }
  return graphics;
}

const label = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f/@]+$/);
const cpuModel = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f/@]+(?: @ \d+(?:\.\d+)?[GMT]Hz)?$/i);
const header = z.tuple([z.enum(['Darwin','Linux']), label, cpuModel,
  z.coerce.number().int().min(1).max(4096), z.coerce.number().int().positive(), z.coerce.number().int().nonnegative()]);

export function sshArgs(alias: string, tty = false) {
  if (!SSH_TARGET.test(alias)) throw Error('Enter an SSH host or user@host.');
  const options = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ControlPath=none',
    'ConnectTimeout=5', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RemoteCommand=none'];
  return [tty ? '-tt' : '-T', ...options.flatMap(v => ['-o', v]), '--', alias];
}

export async function readRemote(alias: string, exec: Exec, home: string): Promise<Sample> {
  const out = await exec('/usr/bin/ssh', [...sshArgs(alias), '/bin/sh -s'], {
    cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin', ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) },
    input: probe, timeoutMs: 9500, maxBytes: 4 * 1024 * 1024,
  });
  if (out.code !== 0 || out.timedOut || out.error || out.overflow) throw Error('Connection failed.');
  const [head, vm, video, ps, ...extra] = out.stdout.toString().split('\n::BOS::\n');
  if (!head || !vm || !ps || extra.length || !head.startsWith('BOS-HW1\n')) throw Error('Missing counters.');
  const lines = head.trim().split('\n').slice(1);
  const [platform, host, model, count, total, uptime] = header.parse(lines.slice(0, 6));
  const busy = /^busy (\d{1,3})$/.exec(lines[6] ?? '');
  const cores = busy ? Array.from({ length: count }, () => ({ idle: 0, total: 0 })) : lines.slice(6).map(line => {
    const [idle, total] = z.tuple([z.coerce.number().int().nonnegative(), z.coerce.number().int().nonnegative()]).parse(line.split(' '));
    if (total < idle) throw Error('Invalid CPU counters.');
    return { idle, total };
  });
  if (count !== cores.length || (busy && Number(busy[1]) > 100)) throw Error('Incomplete CPU counters.');
  const processes = parseProcesses(ps);
  if (!processes.length) throw Error('Missing processes.');
  const memory = parseMemory(vm, total, NaN);
  if (!Number.isFinite(memory.used)) throw Error('Missing memory counters.');
  return { host, model, at: Date.now(), uptime, cores, busy: busy ? Number(busy[1]) : undefined, processes, memory,
    graphics: platform === 'Darwin' ? parseGraphics(video ?? '') : nvidia(video ?? '') };
}
