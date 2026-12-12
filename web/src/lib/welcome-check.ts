/**
 * The once-per-session record of the /welcome check (M12 §3.9: onboarding is
 * shown while unfinished, once per session). Keyed by the upstream session id,
 * so a new sign-in checks again; cleared on sign-out. No imports on purpose:
 * session.ts uses it.
 */
export const WELCOME_CHECK_KEY = 'fos-welcome-checked';

let memory: string | null = null;

export function welcomeChecked(sessionId: string): boolean {
  try {
    return localStorage.getItem(WELCOME_CHECK_KEY) === sessionId;
  } catch {
    return memory === sessionId;
  }
}

export function markWelcomeChecked(sessionId: string): void {
  memory = sessionId;
  try {
    localStorage.setItem(WELCOME_CHECK_KEY, sessionId);
  } catch {
    /* storage unavailable: memory only */
  }
}

export function clearWelcomeCheck(): void {
  memory = null;
  try {
    localStorage.removeItem(WELCOME_CHECK_KEY);
  } catch {
    /* storage unavailable */
  }
}
