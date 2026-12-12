/**
 * What other modules use from M05 (spec/modules/M05-agents-chat.md):
 *
 * - `<AgentThread threadId | agentId contextKey? />` (U03): a thread view
 *   anywhere; M02 puts the Studio agent's thread inside Studio.
 * - `registerToolRenderer(toolName, Component)` (R4, U20): draw your own
 *   result card for one of your tools in chat; system messages and receipts
 *   whose parts name the tool go to it too (with `receipt` for its Undo).
 * - `registerApprovalRenderer(kindOrTool, Component)`: draw your own approval
 *   card (cost, payload preview) inside <AgentThread>; the default card is
 *   the fallback.
 * - `useScreenContext({title, summary, selectedIds, quickActions})`: what
 *   this screen tells the dock (summary capped at 4,000 characters).
 * - `setDockThread(id)`: point the dock at a thread (null: the team thread).
 * - `<AgentThread refs={{onRef, onTime}} />`: fos-ref links in messages as
 *   chips, and (with onTime) bare times in the assistant's prose as
 *   timestamp chips; absent, prose stays plain.
 * - `insertComposerRef(threadId, ref)`: a ref chip in that thread's composer
 *   (Backspace takes it whole; the send leads with its fos-ref link).
 * - `<RunDialog agent open onOpenChange />`: run an agent now through
 *   `POST /agents/:id/run` (spend gated: a 412 asks to confirm). Brain's
 *   department card runs its lead with it.
 * - `<ConductorBar spaceId />` (2.2 A-01): the conductor bar's contents,
 *   which C mounts inside its frame on Work (C-66); `focusConductorComposer()`
 *   is C's `/` key. `conductorContextKey(spaceId)` is the conductor thread's
 *   context_key ("space:<id>").
 */
export { AgentThread, type AgentThreadProps } from './agent-thread';
export { proseTokens, refMarkdown, type ProseRef, type ProseRefs } from './prose';
export { insertComposerRef, type ComposerRef } from './composer-refs';
export {
  registerToolRenderer,
  registerApprovalRenderer,
  undoOpen,
  type ToolRenderer,
  type ToolRendererProps,
  type ReceiptPart,
  type ApprovalRenderer,
  type ApprovalRendererProps,
} from './tool-renderers';
export { useScreenContext, capSummary, SCREEN_SUMMARY_CAP, type QuickAction, type ScreenContextInput } from './screen-context';
export { setDockThread } from './dock';
export type { ToolPart } from './thread-state';
export { RunDialog } from './dialogs';
export { ConductorBar, focusConductorComposer, type ConductorBarProps } from './conductor/conductor-bar';
export { conductorContextKey } from './conductor/thread';
