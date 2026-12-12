'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ChevronRight, File, FileCode, FileText, Folder, FolderOpen, Image as ImageIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

export type TreeNode = {
  id: string;
  name: string;
  kind: 'folder' | 'file';
  children?: TreeNode[];
  /** Children are being fetched (lazy folders). */
  loading?: boolean;
  /** A count or label on the right (signal count, size). */
  badge?: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
};

export type FileTreeProps = Omit<React.ComponentProps<'div'>, 'onSelect'> & {
  nodes: readonly TreeNode[];
  label: string;
  selectedId?: string | null;
  onSelect?: (node: TreeNode) => void;
  expanded?: string[];
  defaultExpanded?: string[];
  onExpandedChange?: (ids: string[]) => void;
  /** Called when a folder opens, for lazy children. */
  onExpand?: (node: TreeNode) => void;
};

function fileIcon(name: string) {
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(name)) return ImageIcon;
  if (/\.(tsx?|jsx?|go|py|rs|json|ya?ml|toml|sh|css|html)$/i.test(name)) return FileCode;
  if (/\.(md|txt|pdf|docx?)$/i.test(name)) return FileText;
  return File;
}

type Flat = { node: TreeNode; depth: number; parent: string | null; index: number; setSize: number };

/**
 * File Tree (SPEC §14.5): an ARIA tree with one tab stop. Arrows move and
 * open or close folders, Home and End jump, typing a letter finds the next
 * match. Selected rows light like table rows; folders fold with Collapse.
 */
function FileTree({ nodes, label, selectedId, onSelect, expanded: expandedProp, defaultExpanded = [], onExpandedChange, onExpand, className, ...props }: FileTreeProps) {
  const [inner, setInner] = React.useState(defaultExpanded);
  const expanded = expandedProp ?? inner;
  const [focusId, setFocusId] = React.useState<string | null>(null);
  const refs = React.useRef(new Map<string, HTMLDivElement>());

  const setExpanded = (ids: string[]) => {
    if (!expandedProp) setInner(ids);
    onExpandedChange?.(ids);
  };
  const toggle = (n: TreeNode, open = !expanded.includes(n.id)) => {
    if (n.kind !== 'folder') return;
    if (open && !expanded.includes(n.id)) {
      setExpanded([...expanded, n.id]);
      onExpand?.(n);
    } else if (!open) setExpanded(expanded.filter((x) => x !== n.id));
  };

  // visible rows in order
  const flat: Flat[] = [];
  const walk = (list: readonly TreeNode[], depth: number, parent: string | null) => {
    list.forEach((node, index) => {
      flat.push({ node, depth, parent, index, setSize: list.length });
      if (node.kind === 'folder' && expanded.includes(node.id) && node.children) walk(node.children, depth + 1, node.id);
    });
  };
  walk(nodes, 0, null);
  const current = focusId && flat.some((f) => f.node.id === focusId) ? focusId : (selectedId && flat.some((f) => f.node.id === selectedId) ? selectedId : flat[0]?.node.id);

  const focus = (id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    refs.current.get(id)?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent, f: Flat) => {
    const i = flat.findIndex((x) => x.node.id === f.node.id);
    const open = expanded.includes(f.node.id);
    switch (e.key) {
      case 'ArrowDown':
        focus(flat[i + 1]?.node.id);
        break;
      case 'ArrowUp':
        focus(flat[i - 1]?.node.id);
        break;
      case 'ArrowRight':
        if (f.node.kind === 'folder' && !open) toggle(f.node, true);
        else if (f.node.kind === 'folder' && open) focus(f.node.children?.[0]?.id);
        break;
      case 'ArrowLeft':
        if (f.node.kind === 'folder' && open) toggle(f.node, false);
        else focus(f.parent ?? undefined);
        break;
      case 'Home':
        focus(flat[0]?.node.id);
        break;
      case 'End':
        focus(flat[flat.length - 1]?.node.id);
        break;
      case 'Enter':
      case ' ':
        if (f.node.disabled) break;
        if (f.node.kind === 'folder') toggle(f.node);
        onSelect?.(f.node);
        break;
      default:
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const k = e.key.toLowerCase();
          const order = [...flat.slice(i + 1), ...flat.slice(0, i + 1)];
          focus(order.find((x) => x.node.name.toLowerCase().startsWith(k))?.node.id);
          break;
        }
        return;
    }
    e.preventDefault();
  };

  const renderRows = (list: readonly TreeNode[], depth: number): React.ReactNode =>
    list.map((node, index) => {
      const f: Flat = { node, depth, parent: null, index, setSize: list.length };
      const flatEntry = flat.find((x) => x.node.id === node.id) ?? f;
      const open = node.kind === 'folder' && expanded.includes(node.id);
      const selected = node.id === selectedId;
      const Icon = node.kind === 'folder' ? (open ? FolderOpen : Folder) : fileIcon(node.name);
      return (
        <div key={node.id} role="none">
          <div
            ref={(el) => {
              if (el) refs.current.set(node.id, el);
              else refs.current.delete(node.id);
            }}
            role="treeitem"
            aria-level={depth + 1}
            aria-setsize={list.length}
            aria-posinset={index + 1}
            aria-expanded={node.kind === 'folder' ? open : undefined}
            aria-selected={selected}
            aria-disabled={node.disabled || undefined}
            tabIndex={node.id === current ? 0 : -1}
            onFocus={() => setFocusId(node.id)}
            onClick={() => {
              if (node.disabled) return;
              setFocusId(node.id);
              if (node.kind === 'folder') toggle(node);
              onSelect?.(node);
            }}
            onKeyDown={(e) => onKeyDown(e, flatEntry)}
            className={cn(
              'flex h-8 cursor-default select-none items-center gap-1.5 rounded-input pe-2 text-[13px] text-g-ink outline-none glass-row hover:glass-row-hover focus-visible:glass-focus',
              selected && 'glass-row-selected',
              node.disabled && 'opacity-45',
            )}
            style={{ paddingInlineStart: 6 + depth * 16 }}
          >
            {node.kind === 'folder' ? (
              <ChevronRight aria-hidden className={cn('size-3.5 flex-none text-g-muted transition-[rotate] duration-[var(--dur-overlay)]', open && 'rotate-90')} />
            ) : (
              <span aria-hidden className="w-3.5 flex-none" />
            )}
            <span aria-hidden className={cn('flex flex-none text-g-muted [&_svg]:size-4', node.kind === 'folder' && open && 'text-g-accent-ink')}>
              {node.icon ?? <Icon />}
            </span>
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            {node.badge != null ? <span className="flex-none text-faint tabular-nums text-g-muted">{node.badge}</span> : null}
          </div>
          {node.kind === 'folder' && open ? (
            <div role="group" className="[animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]">
              {node.loading ? (
                <div role="none" className="flex h-8 items-center gap-2 text-faint text-g-muted" style={{ paddingInlineStart: 6 + (depth + 1) * 16 + 20 }}>
                  <span aria-hidden className="inline-flex"><Spinner size="xs" label="Loading" /></span> Loading
                </div>
              ) : node.children?.length ? (
                renderRows(node.children, depth + 1)
              ) : (
                <div role="none" className="flex h-8 items-center text-faint text-g-muted" style={{ paddingInlineStart: 6 + (depth + 1) * 16 + 20 }}>
                  Empty
                </div>
              )}
            </div>
          ) : null}
        </div>
      );
    });

  return (
    <div data-slot="file-tree" role="tree" aria-label={label} className={cn('flex flex-col', className)} {...props}>
      {renderRows(nodes, 0)}
    </div>
  );
}

export { FileTree };
