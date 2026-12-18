import type { Machine } from '../../shared/machines';

export type MachineSource = Machine['source'];
export type MachinePower = Machine['powers'][number];
/** IDs, account IDs and socket paths never cross the preload boundary. */
export type MachineRecord = Omit<Machine, 'key'> & { id: string; scope: string };
export type MachineRun = (file: string, args: string[]) => Promise<string>;
export type MachineCommand = { file: string; args: string[] };
