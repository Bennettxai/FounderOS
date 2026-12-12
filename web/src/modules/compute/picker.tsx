import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted } from '@/components/ui/typography';
import { ComputerPicker } from '@/components/computer-picker';
import { SetupLink } from '@/modules/connections/public';
import type { PickerParams } from './api';
import { toPickerComputer } from './format';
import { useComputerPicker } from './hooks';

/**
 * The computer picker (M06 §3.6) on the library `computer-picker` block, fed
 * by GET /compute/picker: "Any free machine" first, then each machine with
 * its rate text (or "Your Mac, no FounderOS charge") and why it can't take
 * work. Used by Studio (Begin edit, Move to), the agent form and Make a
 * computer.
 */
export function ComputerPickerField({
  value,
  onValueChange,
  params = {},
  label = 'Computer',
}: {
  value: string | null;
  onValueChange: (id: string) => void;
  params?: PickerParams;
  label?: string;
}) {
  const q = useComputerPicker(params);
  if (q.isLoading) return <Skeleton shape="input" data-testid="picker-loading" />;
  if (q.isError) return <ErrorLine align="start">{q.error.message}</ErrorLine>;
  const data = q.data!;
  const machines = data.options.filter((o) => o.id !== 'any');
  const notSetUp = data.source.state === 'not_set_up';
  if (machines.length === 0) {
    return (
      <Empty data-testid="picker-empty">
        <EmptyHeader>
          <EmptyTitle>No machines yet</EmptyTitle>
          <EmptyDescription>Add a Mac{notSetUp ? '' : ' or make a cloud computer'} to put work on it.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link to="/compute" search={{ add: 'mac' }} />}>
            Add a Mac
          </Button>
          {notSetUp ? <SetupLink slug="miosa" label="Set up cloud machines" /> : null}
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="computer-picker-field">
      <ComputerPicker label={label} computers={data.options.map(toPickerComputer)} value={value} onValueChange={onValueChange} statusLabels={{ stopped: 'Asleep or off' }} />
      {notSetUp ? (
        <div className="flex flex-wrap items-center gap-2" data-depends="miosa">
          <Badge variant="outline">Not set up</Badge>
          <Muted>Only Macs show until FounderOS Compute is set up.</Muted>
          <SetupLink slug="miosa" />
        </div>
      ) : null}
    </div>
  );
}
