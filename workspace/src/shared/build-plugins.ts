import { z } from 'zod';
import { usageLabel } from './usage-label';

// Both components must be single CLI arguments even when pasted into a shell.
export const BuildPluginIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}@[a-z0-9][a-z0-9_-]{0,63}$/i)
  .refine(id => id.split('@').every(part => usageLabel(part, '') === part));
export const BuildPluginDescriptionSchema = z.string().max(160)
  .refine(value => usageLabel(value, '') === value &&
    !/[\p{Cf}<>$]|(?:token|secret|password|api[-_ ]?key|auth)\s*[:=]/iu.test(value));
const agent = z.enum(['codex', 'claude']);
const item = z.strictObject({
  id: BuildPluginIdSchema, name: z.string().max(64), agent, description: BuildPluginDescriptionSchema,
  installed: z.boolean(), enabled: z.boolean().optional(),
}).refine(value => value.id.startsWith(value.name + '@'));
export const BuildPluginListSchema = z.strictObject({
  plugins: z.array(item).max(4096), unavailable: z.array(agent).max(2),
});
export type BuildPlugin = z.infer<typeof item>;
export type BuildPluginList = z.infer<typeof BuildPluginListSchema>;
