/**
 * Re-auth for FreshAuth routes (W01-SEC-06e). A route that needs a recent
 * sign-in answers 401 reauth_required; the API client then asks the one
 * mounted re-auth dialog to confirm it's the person, and sends the request
 * again once they have. Here so the client and the dialog share it without
 * importing each other.
 */
type ReauthHandler = () => Promise<boolean>;
let handler: ReauthHandler | null = null;

/** The app mounts one re-auth dialog, which registers here. */
export function setReauthHandler(h: ReauthHandler | null): void {
  handler = h;
}

/** Ask the person to confirm it's them; false when they cancel or nothing is mounted. */
export async function requestReauth(): Promise<boolean> {
  if (!handler) return false;
  return handler();
}
