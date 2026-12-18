/**
 * Content-Security-Policy for the built renderer (vite.renderer.config.ts
 * injects it as a <meta> tag). The renderer loads only its own bundle; FounderOS
 * data comes through the main process over IPC, and the APPS pages run in a
 * separate <webview> guest with its own policy.
 */
export const RENDERER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // xterm.js writes its own <style> elements at runtime.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
