import { describe, expect, it } from 'vitest';
import { LIMITS, beginEditForm, firstError, markPostedForm, noteForm, postForm, revisionForm, ruleForm, trainForm, uploadForm } from './forms';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
const shots = (n: number) => ids(n).map((shot_id) => ({ shot_id }));

describe('Studio forms match the contract limits (M02-A04)', () => {
  it('pins every number', () => {
    expect(LIMITS).toMatchObject({ shoots: 12, shots: 40, beginNotes: 4000, ask: 2000, note: 1000, rule: 500, caption: 2200, sources: 40, chunkBytes: 52_428_800 });
  });

  it('Begin edit: 1 to 12 shoots, 40 shots, notes 4,000', () => {
    const ok = { shoot_ids: ids(12), format: 'short-form' as const, shots: shots(40), notes: 'x'.repeat(4000) };
    expect(beginEditForm.safeParse(ok).success).toBe(true);
    expect(firstError(beginEditForm.safeParse({ ...ok, shoot_ids: ids(13) }))).toBe('An edit takes at most 12 shoots.');
    expect(firstError(beginEditForm.safeParse({ ...ok, shoot_ids: [] }))).toBe('Pick at least one shoot.');
    expect(firstError(beginEditForm.safeParse({ ...ok, shots: shots(41) }))).toBe('At most 40 shots.');
    expect(firstError(beginEditForm.safeParse({ ...ok, notes: 'x'.repeat(4001) }))).toBe('Notes are at most 4,000 characters.');
    expect(beginEditForm.safeParse({ ...ok, format: 'square' }).success).toBe(false);
  });

  it('a note is 1 to 1,000 characters, at a time or general', () => {
    expect(noteForm.safeParse({ at_ms: 14000, body: 'cut the pause' }).success).toBe(true);
    expect(noteForm.safeParse({ at_ms: null, body: 'x'.repeat(1000) }).success).toBe(true);
    expect(firstError(noteForm.safeParse({ at_ms: null, body: 'x'.repeat(1001) }))).toBe('A note is at most 1,000 characters.');
    expect(firstError(noteForm.safeParse({ at_ms: 0, body: '  ' }))).toBe('Type the note first.');
  });

  it('a revision: ask 2,000, 50 notes, 40 shots', () => {
    expect(revisionForm.safeParse({ ask: 'x'.repeat(2000), note_ids: ids(50), shots: shots(40) }).success).toBe(true);
    expect(firstError(revisionForm.safeParse({ ask: 'x'.repeat(2001) }))).toBe('The ask is at most 2,000 characters.');
    expect(firstError(revisionForm.safeParse({ note_ids: ids(51) }))).toBe('At most 50 notes in one revision.');
    expect(firstError(revisionForm.safeParse({ shots: shots(41) }))).toBe('At most 40 shots.');
  });

  it('a rule: 500 characters, and its scope names its target', () => {
    const base = { scope: 'universal' as const, category: 'captions' as const, body: 'Never put captions over my face' };
    expect(ruleForm.safeParse(base).success).toBe(true);
    expect(firstError(ruleForm.safeParse({ ...base, body: 'x'.repeat(501) }))).toBe('A rule is at most 500 characters.');
    expect(firstError(ruleForm.safeParse({ ...base, scope: 'style' }))).toBe('Pick the style this rule is for.');
    expect(ruleForm.safeParse({ ...base, scope: 'skill', skill_slug: 'captions' }).success).toBe(true);
  });

  it('a post: caption 2,200, one keyword word, Instagram required', () => {
    const ok = { caption: 'x'.repeat(2200), keyword: 'NIGHT', platforms: ['instagram' as const], when_mode: 'now' as const };
    expect(postForm.safeParse(ok).success).toBe(true);
    expect(firstError(postForm.safeParse({ ...ok, caption: 'x'.repeat(2201) }))).toBe('A caption is at most 2,200 characters.');
    expect(firstError(postForm.safeParse({ ...ok, keyword: 'two words' }))).toBe('The keyword is one word of letters and digits.');
    expect(firstError(postForm.safeParse({ ...ok, platforms: ['facebook'] }))).toBe('Instagram is required.');
  });

  it('training: purpose 10 to 300, 1 to 40 sources from allowed hosts', () => {
    const src = (n: number) => Array.from({ length: n }, () => ({ kind: 'link' as const, url: 'https://www.instagram.com/reel/abc' }));
    const ok = { purpose: 'Fast talking-head reels', sources: src(40), test_footage: 'talking' as const, worker_id: null };
    expect(trainForm.safeParse(ok).success).toBe(true);
    expect(firstError(trainForm.safeParse({ ...ok, sources: src(41) }))).toBe('At most 40 sources.');
    expect(firstError(trainForm.safeParse({ ...ok, purpose: 'short' }))).toBe('Say what the style is for in at least 10 characters.');
    expect(firstError(trainForm.safeParse({ ...ok, sources: [{ kind: 'link', url: 'https://example.com/x' }] }))).toBe('Links come from Instagram, TikTok, YouTube or Vimeo.');
  });

  it('mark posted needs an https link and a day; uploads cap at 20 GB footage, 2 GB assets', () => {
    expect(markPostedForm.safeParse({ platform: 'instagram', url: 'https://instagram.com/p/1', account: 'main', post_type: 'main', posted_on: '2026-11-23' }).success).toBe(true);
    expect(firstError(markPostedForm.safeParse({ platform: 'instagram', url: 'http://instagram.com/p/1', account: 'main', post_type: 'main', posted_on: '2026-11-23' }))).toBe('The link starts with https://.');
    expect(uploadForm.safeParse({ purpose: 'footage', name: 'a.mp4', size_bytes: LIMITS.footageBytes }).success).toBe(true);
    expect(uploadForm.safeParse({ purpose: 'asset', name: 'a.wav', size_bytes: LIMITS.assetBytes + 1 }).success).toBe(false);
  });
});
