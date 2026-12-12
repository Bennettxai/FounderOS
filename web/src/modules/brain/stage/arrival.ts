import { isReducedMotion } from '@/hooks/use-reduced-motion';

/** First visit per session plays the entrance; a repeat visit (and reduced motion) crossfades (§6.4, §6.5). */
export const ARRIVED_KEY = 'fos-brain-arrived';

export function arrivalNow(): 'entrance' | 'fade' {
  try {
    return !isReducedMotion() && !sessionStorage.getItem(ARRIVED_KEY) ? 'entrance' : 'fade';
  } catch {
    return isReducedMotion() ? 'fade' : 'entrance';
  }
}

export function markArrived(): void {
  try {
    sessionStorage.setItem(ARRIVED_KEY, '1');
  } catch {
    // Private mode: every visit is a first one.
  }
}
