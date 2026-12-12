import { z } from 'zod';

/**
 * Studio's Zod forms (M02-A04), matching the contract limits in
 * docs/founderos/openapi/studio.yaml: 12 shoots, 40 shots, notes 4,000, ask
 * 2,000, a note 1,000, a rule 500, a caption 2,200, 40 style sources.
 * forms.test.ts pins every limit.
 */
export const LIMITS = {
  shoots: 12,
  shots: 40,
  beginNotes: 4000,
  ask: 2000,
  note: 1000,
  revisionNotes: 50,
  rule: 500,
  why: 300,
  caption: 2200,
  keyword: 40,
  sources: 40,
  purposeMin: 10,
  purposeMax: 300,
  footageBytes: 20 * 1024 ** 3,
  assetBytes: 2 * 1024 ** 3,
  chunkBytes: 52_428_800,
} as const;

const id = z.string().min(1);
const shotAsk = z.object({ shot_id: id, at_ms: z.number().int().min(0).max(86_400_000).nullable().optional() });

export const FORMATS = ['short-form', 'long-form', 'ad-16x9'] as const;

export const beginEditForm = z.object({
  shoot_ids: z.array(id).min(1, 'Pick at least one shoot.').max(LIMITS.shoots, 'An edit takes at most 12 shoots.'),
  idea_id: id.nullable().optional(),
  style_id: id.nullable().optional(),
  format: z.enum(FORMATS),
  graded: z.boolean().nullable().optional(),
  skip_grade: z.boolean().optional(),
  shots: z.array(shotAsk).max(LIMITS.shots, 'At most 40 shots.').optional(),
  notes: z.string().max(LIMITS.beginNotes, 'Notes are at most 4,000 characters.').optional(),
  worker_id: id.nullable().optional(),
  owner_user_id: id.optional(),
  confirm: z.boolean().optional(),
});
export type BeginEditForm = z.infer<typeof beginEditForm>;

export const noteForm = z.object({
  version: z.number().int().min(1).nullable().optional(),
  at_ms: z.number().int().min(0).max(86_400_000).nullable(),
  body: z.string().trim().min(1, 'Type the note first.').max(LIMITS.note, 'A note is at most 1,000 characters.'),
  lesson: z.string().max(300).nullable().optional(),
  scope: z.enum(['edit', 'style', 'universal']).nullable().optional(),
});
export type NoteForm = z.infer<typeof noteForm>;

export const revisionForm = z.object({
  version: z.number().int().min(1).nullable().optional(),
  ask: z.string().max(LIMITS.ask, 'The ask is at most 2,000 characters.').optional(),
  note_ids: z.array(id).max(LIMITS.revisionNotes, 'At most 50 notes in one revision.').optional(),
  shots: z.array(shotAsk).max(LIMITS.shots, 'At most 40 shots.').optional(),
  worker_id: id.nullable().optional(),
  style_id: id.nullable().optional(),
  confirm: z.boolean().optional(),
});
export type RevisionForm = z.infer<typeof revisionForm>;

export const RULE_CATEGORIES = ['cutting', 'captions', 'sfx', 'music', 'overlays', 'motion', 'framing', 'colour', 'pacing', 'screen', 'other'] as const;
export const ruleForm = z
  .object({
    scope: z.enum(['edit', 'style', 'skill', 'universal']),
    edit_id: id.nullable().optional(),
    style_id: id.nullable().optional(),
    skill_slug: z.string().nullable().optional(),
    category: z.enum(RULE_CATEGORIES),
    kind: z.enum(['prose', 'check']).default('prose'),
    hard: z.boolean().optional(),
    why: z.string().max(LIMITS.why, 'Why is at most 300 characters.').nullable().optional(),
    body: z.string().trim().min(1, 'A rule needs its text.').max(LIMITS.rule, 'A rule is at most 500 characters.'),
  })
  .refine((r) => r.scope !== 'edit' || !!r.edit_id, { message: 'Pick the video this rule is for.', path: ['edit_id'] })
  .refine((r) => r.scope !== 'style' || !!r.style_id, { message: 'Pick the style this rule is for.', path: ['style_id'] })
  .refine((r) => r.scope !== 'skill' || !!r.skill_slug, { message: 'Pick the skill this rule is for.', path: ['skill_slug'] });
export type RuleForm = z.infer<typeof ruleForm>;

export const postForm = z.object({
  caption: z.string().trim().min(1, 'Write the caption.').max(LIMITS.caption, 'A caption is at most 2,200 characters.'),
  keyword: z
    .string()
    .max(LIMITS.keyword, 'The keyword is one word, at most 40 letters and digits.')
    .regex(/^[A-Za-z0-9]*$/, 'The keyword is one word of letters and digits.')
    .optional(),
  platforms: z
    .array(z.enum(['instagram', 'facebook']))
    .refine((p) => p.includes('instagram'), 'Instagram is required.'),
  when_mode: z.enum(['now', 'planned']),
  dry: z.boolean().optional(),
  confirm: z.boolean().optional(),
});
export type PostForm = z.infer<typeof postForm>;

const SOURCE_HOSTS = ['instagram.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'vimeo.com'];
export const styleSource = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('link'),
    url: z
      .string()
      .url('That is not a link.')
      .refine((u) => {
        try {
          const h = new URL(u).hostname.replace(/^www\./, '');
          return SOURCE_HOSTS.some((x) => h === x || h.endsWith(`.${x}`));
        } catch {
          return false;
        }
      }, 'Links come from Instagram, TikTok, YouTube or Vimeo.'),
  }),
  z.object({ kind: z.literal('edit'), edit_id: id }),
  z.object({ kind: z.literal('upload'), upload_id: id }),
]);
export const trainForm = z.object({
  name: z.string().max(60).optional(),
  purpose: z.string().trim().min(LIMITS.purposeMin, 'Say what the style is for in at least 10 characters.').max(LIMITS.purposeMax, 'The purpose is at most 300 characters.'),
  sources: z.array(styleSource).min(1, 'Add at least one source.').max(LIMITS.sources, 'At most 40 sources.'),
  test_footage: z.enum(['faceless', 'talking', 'both', 'clips']),
  worker_id: id.nullable(),
  confirm: z.boolean().optional(),
});
export type TrainForm = z.infer<typeof trainForm>;

export const markPostedForm = z.object({
  platform: z.enum(['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x']),
  url: z
    .string()
    .url('Paste the post link.')
    .refine((u) => u.startsWith('https://'), 'The link starts with https://.'),
  account: z.enum(['main', 'trial']),
  post_type: z.enum(['main', 'trial', 'story']),
  posted_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the day.'),
});
export type MarkPostedForm = z.infer<typeof markPostedForm>;

export const uploadForm = z
  .object({ purpose: z.enum(['footage', 'asset', 'style_source']), name: z.string().min(1).max(255), size_bytes: z.number().int().min(1) })
  .refine((u) => u.size_bytes <= (u.purpose === 'footage' ? LIMITS.footageBytes : LIMITS.assetBytes), { message: 'That file is too large.', path: ['size_bytes'] });

/** The first message of a failed parse, for an inline error-line. */
export function firstError(r: { success: boolean; error?: { issues: { message: string }[] } }): string | null {
  return r.success ? null : (r.error?.issues[0]?.message ?? 'Check the form.');
}
