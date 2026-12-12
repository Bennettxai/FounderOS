/**
 * Where / goes (P-apps.md §7, CR42). Pure, so the rules are unit-tested:
 *   - ?sample=1 always goes to /home?sample=1 (a Home-only parameter);
 *   - a phone (below 600 px) goes to /home, W14's glance (Q-P-2);
 *   - else the server's landing: work (the default, also for no answer) or home.
 * The search string is kept.
 */
export function landingTarget({ search, phone, landing }: { search: string; phone: boolean; landing: 'work' | 'home' | null }): string {
  const q = search && search !== '?' ? (search.startsWith('?') ? search : `?${search}`) : '';
  const sample = /[?&]sample=1(&|$)/.test(q);
  if (sample || phone) return `/home${q}`;
  return `${landing === 'home' ? '/home' : '/work'}${q}`;
}
