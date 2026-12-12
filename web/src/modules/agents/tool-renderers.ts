import type * as React from 'react';
import type { ApprovalCard, Message } from './api';
import type { ToolPart } from './thread-state';

/**
 * Tool renderers (SPEC §8.1 R4, M05-U20): a module draws its own card for
 * one of its tools in chat, in place of the generic row:
 *
 *   registerToolRenderer('studio_find_edits', StudioEditsCard)
 *
 * The component gets the tool part (status, summary, args, links, and the
 * module's `card` when the tool returned one) and the message. It draws:
 * - a tool row whose call finished ok (pending, rejected and failed calls keep
 *   the generic row);
 * - a system message or a receipt whose parts carry `{type: "tool", tool,
 *   card}` or `{type: "receipt", tool, action_id, ok, summary, undo_until?}`
 *   (a module's notice or the receipt of a change it made, with its Undo while
 *   undo_until is ahead). The receipt part comes as `receipt`.
 *
 * Approval renderers do the same for an approval card:
 *
 *   registerApprovalRenderer('studio.start_edit', StartEditApproval)
 *
 * keyed by the approval kind or the tool name (the kind wins); the default
 * card draws every approval nobody registered.
 */
export type ReceiptPart = {
  type: 'receipt';
  action_id?: string;
  tool?: string;
  ok?: boolean;
  summary?: string;
  error?: string;
  undo_until?: string | null;
  undone_at?: string | null;
  [k: string]: unknown;
};

export type ToolRendererProps = { part: ToolPart; message: Message; receipt?: ReceiptPart | null };
export type ToolRenderer = React.ComponentType<ToolRendererProps>;

const renderers = new Map<string, ToolRenderer>();
const TOOL_NAME = /^[a-z][a-z0-9_]{2,63}$/;

export function registerToolRenderer(toolName: string, component: ToolRenderer): () => void {
  if (!TOOL_NAME.test(toolName)) throw new Error(`registerToolRenderer: bad tool name "${toolName}"`);
  renderers.set(toolName, component);
  return () => {
    if (renderers.get(toolName) === component) renderers.delete(toolName);
  };
}

export function toolRenderer(toolName: string): ToolRenderer | undefined {
  return renderers.get(toolName);
}

type Obj = Record<string, unknown>;

/**
 * The renderer a system message or a receipt goes to, with the tool part it
 * gets: the message's tool part when one names a registered tool, else a part
 * made from its receipt. Null: the message renders as plain text.
 */
export function messageRenderer(m: Message): { Component: ToolRenderer; part: ToolPart; receipt: ReceiptPart | null } | null {
  if (m.role !== 'system' && m.role !== 'receipt') return null;
  const parts = (Array.isArray(m.parts) ? m.parts : []) as Obj[];
  const receipt = (parts.find((p) => p.type === 'receipt') as ReceiptPart | undefined) ?? null;
  for (const p of parts) {
    if (p.type !== 'tool' || typeof p.tool !== 'string') continue;
    const Component = renderers.get(p.tool);
    if (Component) {
      const part = { run_id: m.run_id ?? '', step: 0, class: 'read', status: 'ok', summary: m.content, ...p } as ToolPart;
      return { Component, part, receipt };
    }
  }
  if (receipt && typeof receipt.tool === 'string') {
    const Component = renderers.get(receipt.tool);
    if (Component) {
      const part: ToolPart = {
        type: 'tool',
        run_id: m.run_id ?? '',
        step: 0,
        tool: receipt.tool,
        class: 'write',
        status: receipt.ok === false ? 'error' : 'ok',
        summary: receipt.summary ?? m.content,
      };
      return { Component, part, receipt };
    }
  }
  return null;
}

/** Whether a receipt's Undo is still open (undo_until ahead, not undone). */
export function undoOpen(r: Pick<ReceiptPart, 'undo_until' | 'undone_at'> | null | undefined, now = Date.now()): boolean {
  if (!r?.undo_until || r.undone_at) return false;
  const t = Date.parse(r.undo_until);
  return !Number.isNaN(t) && t > now;
}

// ---- approval renderers ----

export type ApprovalRendererProps = {
  card: ApprovalCard;
  /** The tool call it gates (null when the approval stands alone). */
  part: ToolPart | null;
  message: Message;
  /** Approve (runs the call once); rejects with the server's error. */
  onApprove: () => Promise<void>;
  /** Open M05's reject dialog (a reason when the kind requires one). */
  onReject: () => void;
};
export type ApprovalRenderer = React.ComponentType<ApprovalRendererProps>;

const approvalRenderers = new Map<string, ApprovalRenderer>();
const APPROVAL_KEY = /^[a-z][a-z0-9_.]{1,63}$/;

export function registerApprovalRenderer(kindOrTool: string, component: ApprovalRenderer): () => void {
  if (!APPROVAL_KEY.test(kindOrTool)) throw new Error(`registerApprovalRenderer: bad approval kind or tool "${kindOrTool}"`);
  approvalRenderers.set(kindOrTool, component);
  return () => {
    if (approvalRenderers.get(kindOrTool) === component) approvalRenderers.delete(kindOrTool);
  };
}

/** The renderer for an approval card: by its kind, else by the tool it gates. */
export function approvalRenderer(card: Pick<ApprovalCard, 'kind' | 'payload'>, toolName?: string): ApprovalRenderer | undefined {
  const byKind = approvalRenderers.get(card.kind);
  if (byKind) return byKind;
  const tool = toolName ?? (card.payload && typeof (card.payload as Obj).tool === 'string' ? ((card.payload as Obj).tool as string) : undefined);
  return tool ? approvalRenderers.get(tool) : undefined;
}

// The e2e suite (Vite dev server) registers renderers from the page.
if (import.meta.env.DEV) {
  const g = globalThis as { __fosRegisterToolRenderer?: typeof registerToolRenderer; __fosRegisterApprovalRenderer?: typeof registerApprovalRenderer };
  g.__fosRegisterToolRenderer = registerToolRenderer;
  g.__fosRegisterApprovalRenderer = registerApprovalRenderer;
}
