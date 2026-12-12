import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_STEPS,
  TABS,
  atLeast,
  businessProfileSchema,
  canManageMember,
  grantableRoles,
  inviteFormSchema,
  passwordFormSchema,
  profileFormSchema,
  railState,
  rate,
  reasonFor,
  slugify,
  tabForPath,
} from '@/modules/settings/model';
import { hhmm } from '@/modules/settings/tabs/notifications';

describe('Settings roles', () => {
  it('orders owner > admin > manager > member', () => {
    expect(atLeast('owner', 'admin')).toBe(true);
    expect(atLeast('manager', 'admin')).toBe(false);
    expect(atLeast('member', 'member')).toBe(true);
    expect(atLeast(null, 'member')).toBe(false);
  });
  it('never grants owner, and never above your own role', () => {
    expect(grantableRoles('owner')).toEqual(['admin', 'manager', 'member']);
    expect(grantableRoles('manager')).toEqual(['manager', 'member']);
    expect(grantableRoles('member')).toEqual(['member']);
    expect(grantableRoles(null)).toEqual([]);
  });
  it('gates member changes with a reason', () => {
    expect(canManageMember('manager', 'member', false)).toEqual({ ok: false, reason: 'Admins change this' });
    expect(canManageMember('admin', 'owner', false).ok).toBe(false);
    expect(canManageMember('admin', 'member', false).ok).toBe(true);
    expect(canManageMember('owner', 'owner', true)).toEqual({ ok: false, reason: 'Transfer ownership in the Danger zone' });
    expect(reasonFor('manager', 'invite people')).toBe('Managers and admins invite people');
  });
});

describe('Settings tabs', () => {
  it('maps each route to its tab', () => {
    for (const t of TABS) expect(tabForPath(t.href)).toBe(t.id);
    expect(tabForPath('/settings/')).toBe('workspace');
    expect(tabForPath('/settings/people/')).toBe('people');
  });
});

describe('Settings schemas match the contract', () => {
  const bp = { summary: 'We sell coffee machines.', industry: 'Coffee', offers: ['Machines'], audience: 'Cafes', tools_detected: [], suggested_departments: ['Sales'], confidence: 'low' as const };
  it('business profile: at most 8 departments, a known confidence', () => {
    expect(businessProfileSchema.safeParse(bp).success).toBe(true);
    expect(businessProfileSchema.safeParse({ ...bp, suggested_departments: Array.from({ length: 9 }, (_, i) => `D${i}`) }).success).toBe(false);
    expect(businessProfileSchema.safeParse({ ...bp, confidence: 'certain' }).success).toBe(false);
    expect(businessProfileSchema.safeParse({ ...bp, summary: ' ' }).success).toBe(false);
  });
  it('profile: https websites only, limits on length', () => {
    const ok = { name: 'Northwind', tagline: '', description: '', website: 'https://northwind.example', timezone: 'Europe/London' };
    expect(profileFormSchema.safeParse(ok).success).toBe(true);
    expect(profileFormSchema.safeParse({ ...ok, website: 'http://northwind.example' }).success).toBe(false);
    expect(profileFormSchema.safeParse({ ...ok, tagline: 'x'.repeat(121) }).success).toBe(false);
    expect(profileFormSchema.safeParse({ ...ok, name: ' ' }).success).toBe(false);
    expect(profileFormSchema.safeParse({ ...ok, timezone: '' }).success).toBe(true);
  });
  it('invite: role below owner, optional email, 1 to 30 days', () => {
    expect(inviteFormSchema.safeParse({ role: 'member', email: '', expires_in_days: 7, note: '' }).success).toBe(true);
    expect(inviteFormSchema.safeParse({ role: 'owner', email: '', expires_in_days: 7, note: '' }).success).toBe(false);
    expect(inviteFormSchema.safeParse({ role: 'member', email: 'nope', expires_in_days: 7, note: '' }).success).toBe(false);
    expect(inviteFormSchema.safeParse({ role: 'member', email: '', expires_in_days: 31, note: '' }).success).toBe(false);
  });
  it('password: 12 to 128 characters, at most 72 bytes, confirmed', () => {
    expect(passwordFormSchema.safeParse({ current: 'x', next: 'a long password', confirm: 'a long password' }).success).toBe(true);
    expect(passwordFormSchema.safeParse({ current: 'x', next: 'short', confirm: 'short' }).success).toBe(false);
    expect(passwordFormSchema.safeParse({ current: 'x', next: 'a long password', confirm: 'different one!' }).success).toBe(false);
    expect(passwordFormSchema.safeParse({ current: 'x', next: 'é'.repeat(40), confirm: 'é'.repeat(40) }).success).toBe(false);
  });
});

describe('onboarding step rail', () => {
  it('marks done, current, and Open for skipped or ahead', () => {
    expect(railState('workspace', 'departments', [])).toBe('done');
    expect(railState('profile', 'departments', ['profile'])).toBe('skipped');
    expect(railState('departments', 'departments', [])).toBe('current');
    expect(railState('team', 'departments', [])).toBe('open');
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual(['workspace', 'profile', 'departments', 'connections', 'team', 'done']);
  });
});

describe('formatting', () => {
  it('shows an unknown rate as its absence, never 0', () => {
    expect(rate(null)).toBe('Rate not given');
    expect(rate(undefined)).toBe('Rate not given');
    expect(rate(0.1)).toBe('$0.10');
  });
  it('slugs like the server', () => {
    expect(slugify('Sales & Growth')).toBe('sales-growth');
    expect(slugify('Café Ops')).toBe('cafe-ops');
  });
  it('reads upstream quiet-hours times in either shape', () => {
    expect(hhmm('22:30:00')).toBe('22:30');
    expect(hhmm({ Microseconds: (7 * 60 + 15) * 60_000_000, Valid: true })).toBe('07:15');
    expect(hhmm({ Microseconds: 0, Valid: false })).toBe('');
    expect(hhmm(null)).toBe('');
  });
});
