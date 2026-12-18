import type { FounderosApi } from '../shared/channels';
import { createPtyBus } from './terminal/pty-bus';

export const founderos: FounderosApi = window.founderos;

export const isMac = navigator.userAgent.includes('Mac');

let bus: ReturnType<typeof createPtyBus> | null = null;

/** The one subscription to terminal output, shared by every pane. */
export function ptyBus(): ReturnType<typeof createPtyBus> {
  bus ??= createPtyBus(founderos.pty);
  return bus;
}
