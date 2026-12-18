/**
 * New-tab presets for the TERMINAL tab. Agents launch as plain `claude` and
 * `codex`: no permission or sandbox flags, ever (tests/no-permission-bypass).
 *
 * Every preset runs inside the user's login shell so it sees the same PATH and
 * profile as any terminal. An agent tab runs its command, then drops back to a
 * login shell when the agent exits, like typing it at a prompt would.
 */
export const PRESET_IDS = ['shell', 'claude', 'codex'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export type TerminalPreset = { id: PresetId; label: string; command: string | null };

export const TERMINAL_PRESETS: readonly TerminalPreset[] = [
  { id: 'shell', label: 'Shell', command: null },
  { id: 'claude', label: 'Claude', command: 'claude' },
  { id: 'codex', label: 'Codex', command: 'codex' },
];

export function presetLabel(id: PresetId): string {
  return TERMINAL_PRESETS.find((p) => p.id === id)?.label ?? id;
}

/** The program and argv node-pty spawns for a preset. */
export function presetLaunch(id: PresetId, shell: string): { file: string; args: string[] } {
  const command = TERMINAL_PRESETS.find((p) => p.id === id)?.command ?? null;
  if (command === null) return { file: shell, args: ['-l'] };
  return { file: shell, args: ['-l', '-i', '-c', `${command}; exec "$SHELL" -l`] };
}
