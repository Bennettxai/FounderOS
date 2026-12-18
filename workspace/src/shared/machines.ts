import { z } from 'zod';
import { MACHINE_KEY_RE } from './ids';
import { usageLabel } from './usage-label';

export const MACHINE_SOURCES = ['miosa', 'docker', 'lima', 'colima'] as const;
export const MACHINE_LABELS = { miosa: 'MIOSA', docker: 'Docker', lima: 'Lima', colima: 'Colima', mac: 'This Mac', mini: 'Mac mini' };
const source = z.enum([...MACHINE_SOURCES, 'mac', 'mini']);
const kind = z.enum(['vm', 'sandbox']);
const power = z.enum(['start', 'stop', 'pause', 'resume']);
export const MachineKeySchema = z.string().regex(MACHINE_KEY_RE);
export const MachineRequestSchema = z.strictObject({
  key: MachineKeySchema, action: power.or(z.enum(['open', 'auto-stop-on', 'auto-stop-off'])),
});
export const MachineCreateSchema = z.strictObject({
  account: MachineKeySchema, kind,
  name: z.string().max(48).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).refine(name => usageLabel(name, '') === name),
  size: z.enum(['small', 'medium', 'large']),
});
const machine = z.strictObject({
  key: MachineKeySchema, source, kind, name: z.string().min(1).max(160), detail: z.string().max(160).optional(),
  state: z.enum(['running', 'paused', 'stopped', 'starting', 'stopping', 'error', 'unknown']),
  powers: z.array(power), console: z.boolean(), preview: z.boolean(),
  idle: z.union([z.int().min(0).max(30), z.enum(['checking','unknown','protected','busy','stopping','failed'])]).optional(),
});
const failure = z.strictObject({ ok: z.literal(false), error: z.string() });
export const MachineInventorySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), machines: z.array(machine), offline: z.array(source),
    account: MachineKeySchema.nullable(), autoStop: z.boolean().optional(), savedIdleAccount: MachineKeySchema.optional() }),
  failure,
]);
export const MachineCreatedSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), key: MachineKeySchema }), failure,
]);
export const MachinePreviewSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), image: z.string().startsWith('data:image/jpeg;base64,') }), failure,
]);
const count = z.int().nonnegative().nullable();
const credits = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
export const MiosaUsageResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true), account: MachineKeySchema,
    plan: z.string().min(1).max(64).refine(name => usageLabel(name, '') === name),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), fetchedAt: z.iso.datetime(),
    balanceCredits: z.number().gte(-Number.MAX_SAFE_INTEGER).lte(Number.MAX_SAFE_INTEGER).nullable(),
    monthCredits: credits, tokensIn: count, tokensOut: count, aiCredits: credits,
    tokenLimit: count, activeVMs: count, activeSandboxes: count,
  }), failure,
]);

export type MiosaUsageResult = z.infer<typeof MiosaUsageResultSchema>;
export type Machine = z.infer<typeof machine>;
export type MachineRequest = z.infer<typeof MachineRequestSchema>;
export type MachineCreate = z.infer<typeof MachineCreateSchema>;
export type MachineInventory = z.infer<typeof MachineInventorySchema>;
export type MachineCreated = z.infer<typeof MachineCreatedSchema>;
export type MachinePreview = z.infer<typeof MachinePreviewSchema>;
