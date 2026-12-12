import { useLayoutEffect, useSyncExternalStore } from 'react';
import { useWindowEnv } from '@/modules/apps/window/environment';

/**
 * When the phone shell applies (W14-01; W14 §4.2): the viewport is under 600
 * CSS px and the page isn't in Electron (window.fos absent). Electron's
 * minimum window size never reaches it, and tablets keep the desktop layout.
 */
export const PHONE_QUERY = '(max-width: 599.98px)';

function inElectron(): boolean {
  return typeof window !== 'undefined' && typeof (window as { fos?: unknown }).fos !== 'undefined';
}

/**
 * isPhoneNow() follows the viewport, and the canvas isn't drawn below 600 px
 * (C §3.11), so it is already false wherever a module window exists.
 */
export function isPhoneNow(): boolean {
  if (typeof window === 'undefined' || inElectron() || !window.matchMedia) return false;
  return window.matchMedia(PHONE_QUERY).matches;
}

function subscribe(fn: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', fn);
  return () => mq.removeEventListener('change', fn);
}

/** True while the phone shell applies; follows the viewport. Never inside a module window (P-apps.md §6.4). */
export function usePhone(): boolean {
  const inWindow = useWindowEnv() !== null;
  const phone = useSyncExternalStore(subscribe, isPhoneNow, () => false);
  return phone && !inWindow;
}

/**
 * Marks <html data-fos-phone> while the phone rules apply, for every screen
 * (sign-in and the invite page too, which render without the shell), so
 * phone.css's targets, input sizes and view-only rule follow the viewport.
 */
export function usePhoneRoot(): boolean {
  const phone = usePhone();
  useLayoutEffect(() => {
    const h = document.documentElement;
    if (phone) h.setAttribute('data-fos-phone', '');
    else h.removeAttribute('data-fos-phone');
  }, [phone]);
  return phone;
}
