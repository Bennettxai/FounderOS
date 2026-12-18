/**
 * The APPS tab embeds FounderOS pages in a <webview>. Main checks every
 * attach (src and partition) and forces the guest's webPreferences shut, so a
 * compromised renderer still cannot point a webview at anything else or give
 * one Node or a preload.
 */
import { APPS_PARTITION } from '../shared/apps';
import { guestNavigation } from '../shared/urls';

export function checkWebviewAttach(
  params: { src?: string; partition?: string },
  base: string,
): { ok: true } | { ok: false; reason: string } {
  if (params.partition !== APPS_PARTITION) {
    return { ok: false, reason: `a webview must use the ${APPS_PARTITION} partition` };
  }
  if (!params.src || guestNavigation(params.src, base) !== 'allow') {
    return { ok: false, reason: `a webview may only load FounderOS (${base})` };
  }
  return { ok: true };
}

export function lockDownWebPreferences(prefs: Record<string, unknown>): void {
  delete prefs.preload;
  delete prefs.preloadURL;
  Object.assign(prefs, {
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
  });
}
