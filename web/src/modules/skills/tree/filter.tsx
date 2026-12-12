import * as React from 'react';
import { SlidersHorizontal, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { Small } from '@/components/ui/typography';
import type { GroupBy } from '@/graph/layout/skills-group';
import type { LayoutPref } from '@/graph/layout/skills-radial';
import type { StatusFilter } from '../model';

export type FilterState = { layout: LayoutPref; groupBy: GroupBy; status: StatusFilter; unused: boolean };

/**
 * The search (W07 §4): 520 px, it dims non-matches in the tree and filters
 * the grid live. Its trailing Filter button opens Layout (Auto, Radial,
 * Columns), Group by (Domain, Department, Agent), Status and Unused only.
 */
export function SkillsSearch({ value, onValue, filter, onFilter, inputRef }: { value: string; onValue: (v: string) => void; filter: FilterState; onFilter: (f: Partial<FilterState>) => void; inputRef?: React.Ref<HTMLInputElement> }) {
  const active = filter.status !== 'all' || filter.unused || filter.layout !== 'auto' || filter.groupBy !== 'domain';
  return (
    <InputGroup className="sk-search-field">
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        value={value}
        placeholder="Search skills"
        aria-label="Search skills"
        onChange={(e) => onValue(e.target.value)}
        className="[&::-webkit-search-cancel-button]:hidden"
        data-testid="skills-search"
      />
      <InputGroupAddon align="inline-end">
        {value ? (
          <Button size="icon-sm" variant="ghost" aria-label="Clear search" onClick={() => onValue('')} data-testid="skills-search-clear">
            <X />
          </Button>
        ) : null}
        <Popover>
          <PopoverTrigger render={<Button size="compact" variant={active ? 'outline' : 'ghost'} aria-label="Filter and layout" data-testid="skills-filter" />}>
            <SlidersHorizontal />
            Filter
          </PopoverTrigger>
          <PopoverContent align="end" className="flex w-72 flex-col gap-4" data-testid="skills-filter-popover">
            <PopoverTitle className="sr-only">Filter and layout</PopoverTitle>
            <fieldset className="flex flex-col gap-2">
              <legend><Small>Layout</Small></legend>
              <RadioGroup value={filter.layout} onValueChange={(v) => onFilter({ layout: v as LayoutPref })} orientation="horizontal" aria-label="Layout">
                <RadioGroupItem value="auto" data-testid="skills-layout-auto">
                  Auto
                </RadioGroupItem>
                <RadioGroupItem value="radial" data-testid="skills-layout-radial">
                  Radial
                </RadioGroupItem>
                <RadioGroupItem value="columns" data-testid="skills-layout-columns">
                  Columns
                </RadioGroupItem>
              </RadioGroup>
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend><Small>Group by</Small></legend>
              <RadioGroup value={filter.groupBy} onValueChange={(v) => onFilter({ groupBy: v as GroupBy })} orientation="horizontal" aria-label="Group by">
                <RadioGroupItem value="domain" data-testid="skills-group-domain">
                  Domain
                </RadioGroupItem>
                <RadioGroupItem value="department" data-testid="skills-group-department">
                  Department
                </RadioGroupItem>
                <RadioGroupItem value="agent" data-testid="skills-group-agent">
                  Agent
                </RadioGroupItem>
              </RadioGroup>
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend><Small>Status</Small></legend>
              <RadioGroup value={filter.status} onValueChange={(v) => onFilter({ status: v as StatusFilter })} orientation="horizontal" aria-label="Status">
                <RadioGroupItem value="all">All</RadioGroupItem>
                <RadioGroupItem value="live">Live</RadioGroupItem>
                <RadioGroupItem value="draft">Draft</RadioGroupItem>
              </RadioGroup>
            </fieldset>
            <Switch checked={filter.unused} onCheckedChange={(on) => onFilter({ unused: on })} data-testid="skills-filter-unused">
              Unused only
            </Switch>
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );
}
