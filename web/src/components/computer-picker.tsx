'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Cloud, Laptop, Plus, Server } from 'lucide-react';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/**
 * Computer picker block (SPEC §14.4): choose where a job runs. Status is light
 * (running breathes, starting orbits); a null cost renders absent, never a
 * made-up price.
 */
export type ComputerStatus = 'running' | 'starting' | 'stopped' | 'error';
export type Computer = {
  id: string;
  name: string;
  kind: 'cloud' | 'mac' | 'server';
  status: ComputerStatus;
  /** "$0.42 / h"; null when unknown (renders absent). */
  cost: string | null;
  detail?: string;
};

const DEFAULT_LABELS: Record<ComputerStatus, string> = { running: 'Running', starting: 'Starting', stopped: 'Stopped', error: 'Error' };
const TONE = { running: 'ok', starting: 'accent', stopped: 'neutral', error: 'err' } as const;
const KIND = { cloud: Cloud, mac: Laptop, server: Server } as const;

export type ComputerPickerProps = {
  computers: Computer[];
  value: string | null;
  onValueChange: (id: string) => void;
  onCreate?: () => void;
  createLabel?: string;
  statusLabels?: Partial<Record<ComputerStatus, string>>;
  label?: string;
  /** Shown when there are no computers (instead of an empty radio group). */
  emptyText?: string;
  className?: string;
};

export function ComputerPicker({ computers, value, onValueChange, onCreate, createLabel = 'Make a computer', statusLabels, label = 'Computer', emptyText = 'No computers yet.', className }: ComputerPickerProps) {
  return (
    <div data-slot="computer-picker" className={cn('flex flex-col gap-3', className)}>
      {computers.length ? null : <p className="m-0 rounded-nested px-4 py-6 text-center text-cap text-g-muted shadow-[inset_0_0_0_1px_var(--g-line)]">{emptyText}</p>}
      <BaseRadioGroup value={value} onValueChange={(v) => onValueChange(v as string)} aria-label={label} className={cn('grid gap-3 sm:grid-cols-2', !computers.length && 'hidden')}>
        {computers.map((c) => {
          const Icon = KIND[c.kind];
          const status = statusLabels?.[c.status] ?? DEFAULT_LABELS[c.status];
          return (
            <BaseRadio.Root
              key={c.id}
              value={c.id}
              disabled={c.status === 'error'}
              className={cn(
                'glass-face glass-raised glass-transition flex min-w-0 cursor-pointer flex-col gap-3 rounded-nested p-4 text-start outline-none',
                'hover:[--gl-rim-a:22%] focus-visible:glass-focus data-[checked]:glass-face-on data-[disabled]:cursor-not-allowed data-[disabled]:[&>*]:opacity-60',
              )}
            >
              <div className="flex items-center gap-3">
                <span className="glass-well flex size-9 flex-none items-center justify-center rounded-[10px] text-g-muted">
                  <Icon className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13.5px] text-g-ink">{c.name}</span>
                  {c.detail ? <span className="truncate text-faint text-g-muted">{c.detail}</span> : null}
                </div>
                <BaseRadio.Indicator className="size-2 flex-none rounded-full bg-g-accent shadow-[0_0_6px_var(--gl-glow)]" />
              </div>
              <div className="flex items-center justify-between gap-2">
                <Badge size="xs" tone={TONE[c.status]} live={c.status === 'running'} variant={c.status === 'stopped' ? 'outline' : 'default'}>
                  {c.status === 'starting' ? <Spinner size="xs" label={status} className="-ms-0.5" /> : null}
                  {status}
                </Badge>
                {c.cost != null ? <span className="text-faint tabular-nums text-g-muted">{c.cost}</span> : null}
              </div>
            </BaseRadio.Root>
          );
        })}
      </BaseRadioGroup>
      {onCreate ? (
        <Button variant="outline" size="sm" onClick={onCreate} className="self-start">
          <Plus /> {createLabel}
        </Button>
      ) : null}
    </div>
  );
}
