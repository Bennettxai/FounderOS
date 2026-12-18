import type { FounderosApi } from '../shared/channels';

declare global {
  interface Window {
    /** Exposed by src/preload/preload.ts. */
    founderos: FounderosApi;
  }
}

export {};
