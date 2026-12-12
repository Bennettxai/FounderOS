'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';

export type Model = {
  id: string;
  name: string;
  provider: string;
  /** "1M context", "200K" */
  context?: string;
  /** Price text; null or left out = unknown, shown as "Price not known" (R11: never a guess). */
  cost?: string | null;
  capabilities?: string[];
  /** Why it can't be picked (no key, plan). */
  disabledReason?: string;
};

export type ModelSelectorProps = {
  models: readonly Model[];
  /** null = follow the role default. */
  value: string | null;
  onValueChange: (id: string | null) => void;
  /** The role this agent uses, e.g. "Writer". */
  role?: string;
  /** The model the role resolves to today. */
  roleModel?: string | null;
  size?: 'sm' | 'md';
  'aria-label'?: string;
  className?: string;
};

const DEFAULT = '__role__';

/**
 * Model Selector (SPEC §14.5): pick a model, or follow the role default (the
 * first option, which names what the role resolves to). Grouped by provider;
 * a model without a key shows why it is disabled.
 */
function ModelSelector({ models, value, onValueChange, role, roleModel, size = 'md', 'aria-label': ariaLabel = 'Model', className }: ModelSelectorProps) {
  const byProvider = React.useMemo(() => {
    const m = new Map<string, Model[]>();
    for (const x of models) m.set(x.provider, [...(m.get(x.provider) ?? []), x]);
    return [...m.entries()];
  }, [models]);
  const defaultLabel = role ? `${role} default${roleModel ? ` (${roleModel})` : ''}` : 'Default';
  const items = [{ value: DEFAULT, label: defaultLabel }, ...models.map((m) => ({ value: m.id, label: m.name }))];
  return (
    <Select items={items} value={value ?? DEFAULT} onValueChange={(v) => onValueChange(v === DEFAULT || v == null ? null : String(v))}>
      <SelectTrigger size={size} aria-label={ariaLabel} className={cn('w-64', className)} data-slot="model-selector">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} className="w-80">
        <SelectItem value={DEFAULT}>
          <span className="flex flex-col">
            <span>{defaultLabel}</span>
            <span className="text-faint text-g-muted">Follows the role when it changes</span>
          </span>
        </SelectItem>
        {byProvider.map(([provider, list]) => (
          <React.Fragment key={provider}>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>{provider}</SelectLabel>
              {list.map((m) => (
                <SelectItem key={m.id} value={m.id} disabled={Boolean(m.disabledReason)}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{m.name}</span>
                    <span className="truncate text-faint text-g-muted">
                      {m.disabledReason ?? [m.context, m.cost == null ? 'Price not known' : m.cost, ...(m.capabilities ?? [])].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </React.Fragment>
        ))}
      </SelectContent>
    </Select>
  );
}

export { ModelSelector };
