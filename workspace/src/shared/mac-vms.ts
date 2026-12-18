import { z } from 'zod';
import { MachineKeySchema } from './machines';
import { usageLabel } from './usage-label';

export const MacHostSchema = z.enum(['local', 'mini']);
export const macName = z.string().max(24).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .refine(name => usageLabel(name, '') === name && name !== 'manychat');
const size = { ramGiB: z.int().min(4).max(4096), cpus: z.int().min(2).max(1024) };
const vm = z.strictObject({
  key: MachineKeySchema, name: macName, ...size,
  state: z.enum(['running', 'stopped', 'starting', 'stopping', 'error', 'unknown']),
});
export const MacSaveSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), host: MacHostSchema, name: macName, ...size }),
  z.strictObject({ action: z.literal('resize'), host: MacHostSchema, key: MachineKeySchema, ...size }),
]);
export const MacHostResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true), host: MacHostSchema, ...size, freeDiskGiB: z.int().nonnegative(),
    usedGiB: z.int().nonnegative(), usedCpus: z.int().nonnegative(), busy: z.boolean(),
    installed: z.boolean(), version: z.string().regex(/^\d{1,2}(?:\.\d{1,2}){0,2}$/).nullable(),
    vms: z.array(vm), incomplete: z.array(macName).optional(),
  }),
  z.strictObject({ ok: z.literal(false), error: z.string().max(220) }),
]);
export type MacHost = z.infer<typeof MacHostSchema>;
export type MacHostResult = z.infer<typeof MacHostResultSchema>;
export type MacVM = z.infer<typeof vm>;
export type MacSave = z.infer<typeof MacSaveSchema>;
export const MIN_MAC_DISK = 50;
export function macDiskWarning(freeGiB: number) {
  if (freeGiB < MIN_MAC_DISK)
    return `Installing macOS needs ${MIN_MAC_DISK} GiB of free disk space. This host has ${freeGiB} GiB available. Free up ${MIN_MAC_DISK - freeGiB} GiB more.`;
}
export function macLimits(host: Pick<Extract<MacHostResult, {ok: true}>, 'ramGiB' | 'cpus' | 'usedGiB' | 'usedCpus'>) {
  return { maxGiB: Math.max(0, host.ramGiB - host.usedGiB - 8), maxCpus: Math.max(0, host.cpus - host.usedCpus - 2) };
}
