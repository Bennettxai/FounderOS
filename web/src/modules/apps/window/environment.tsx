import * as React from 'react';

/**
 * A module window's environment (P-apps.md §6.4). Set by the module window
 * renderer around its own router; null on a page. Under it the root renders
 * only the outlet (no frame), usePhone() is false, and module code can tell
 * which window it is in.
 */
export type WindowEnv = {
  windowId: string;
  /** The window has focus on the canvas (its content takes input). */
  focused: boolean;
  /** A guest's view, or a layout the member can't edit. */
  readOnly: boolean;
};

const WindowEnvContext = React.createContext<WindowEnv | null>(null);

export function WindowEnvProvider({ value, children }: { value: WindowEnv; children: React.ReactNode }) {
  return <WindowEnvContext.Provider value={value}>{children}</WindowEnvContext.Provider>;
}

/** The module window this component renders in, or null on a page. */
export function useWindowEnv(): WindowEnv | null {
  return React.useContext(WindowEnvContext);
}
