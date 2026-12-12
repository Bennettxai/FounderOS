import { ChatDockBar, ChatDockPanel } from '@/modules/agents/dock';
import { AgentSheetHost } from '@/modules/agents/sheet';

/**
 * The chat dock (SPEC §7.5, M05 §3.1). The collapsed bar sits at the bottom
 * centre of every page; the expanded panel is a docked SheetPanel beside the
 * page (AppFrame places it). `Cmd J` and the top bar button toggle it through
 * useChatDock().
 */
export function ChatDock() {
  return (
    <>
      <ChatDockBar />
      {/* The agent sheet (M05 §3.5) opens over any page from ?agent=. */}
      <AgentSheetHost />
    </>
  );
}

export { ChatDockPanel };
