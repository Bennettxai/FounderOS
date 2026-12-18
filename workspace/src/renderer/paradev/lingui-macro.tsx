/**
 * Stand-in for `@lingui/react/macro`. Paradev's pane engine (src/vendor/
 * paradev/panes) marks its text for translation with lingui's compile-time
 * macro. We do not run that macro and the app is English only, so the build
 * points the specifier here (scripts/paradev-aliases.ts) and the vendored
 * files stay exactly as they were written.
 *
 * Only what those files use is covered: `<Trans>` around literal text, and
 * `useLingui().t` called with a `{ message }` descriptor. `t` also takes a
 * tagged template or a plain string, the macro's other two call shapes.
 */
import type { ReactNode } from 'react';

type MessageDescriptor = { id?: string; message?: string; comment?: string };

/** The text between the tags is already the English message. */
export function Trans({ children }: { children?: ReactNode }): ReactNode {
  return <>{children}</>;
}

export function t(strings: TemplateStringsArray, ...values: unknown[]): string;
export function t(message: MessageDescriptor | string): string;
export function t(input: TemplateStringsArray | MessageDescriptor | string, ...values: unknown[]): string {
  if (typeof input === 'string') return input;
  if (Array.isArray(input)) {
    const strings = input as readonly string[];
    return strings.reduce<string>((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), '');
  }
  const descriptor = input as MessageDescriptor;
  return descriptor.message ?? descriptor.id ?? '';
}

const LINGUI = { t } as const;

/** Not a real hook: nothing changes between renders, so one object serves every caller. */
export function useLingui(): { t: typeof t } {
  return LINGUI;
}
