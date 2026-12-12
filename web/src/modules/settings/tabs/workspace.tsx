import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronsUpDown, EllipsisVertical, Upload } from 'lucide-react';
import { apiUrl } from '@/api/config';
import { SettingsCard } from '@/components/settings';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Swatch, SwatchGroup } from '@/components/ui/swatch';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted, P } from '@/components/ui/typography';
import {
  createDepartment,
  deleteDepartment,
  departmentsQuery,
  isConfirmRequired,
  keys,
  modulesQuery,
  profileQuery,
  putProfile,
  reorderDepartments,
  setModule,
  updateDepartment,
  uploadLogo,
  type BusinessProfile,
  type Department,
  type ModuleSwitch,
  type Profile,
} from '../api';
import { BrainMappingSettings } from '@/modules/brain/public';
import { defineSaver, useDraft } from '../drafts';
import { DemoSection } from './demo-section';
import {
  DEPARTMENT_COLOURS,
  MODULE_LABEL,
  atLeast,
  businessProfileSchema,
  day,
  departmentNameSchema,
  profileFormSchema,
  reasonFor,
  timezones,
  type DepartmentColour,
  type ProfileForm,
} from '../model';
import { TabError, TabLoading, useViewerRole } from '../shared';

const toForm = (p: Profile): ProfileForm => ({
  name: p.name,
  tagline: p.tagline ?? '',
  description: p.description ?? '',
  website: p.website ?? '',
  timezone: p.timezone ?? '',
});

defineSaver<ProfileForm>('profile', async (v) => {
  const parsed = profileFormSchema.safeParse(v);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the workspace profile');
  const f = parsed.data;
  await putProfile({ name: f.name, tagline: f.tagline || null, description: f.description || null, website: f.website || null, ...(f.timezone ? { timezone: f.timezone } : {}) });
});

function fieldErrors(form: ProfileForm | undefined): Partial<Record<keyof ProfileForm, string>> {
  if (!form) return {};
  const r = profileFormSchema.safeParse(form);
  const out: Partial<Record<keyof ProfileForm, string>> = {};
  if (!r.success) for (const i of r.error.issues) out[i.path[0] as keyof ProfileForm] ??= i.message;
  return out;
}

export function WorkspaceTab() {
  return (
    <>
      <ProfileCard />
      <ModulesCard />
      <DepartmentsCard />
      <BrainFoldersCard />
      <DemoSection />
    </>
  );
}

// ---- profile ----

function ProfileCard() {
  const q = useQuery(profileQuery);
  const { role } = useViewerRole();
  const canEdit = atLeast(role, 'admin');
  const server = React.useMemo(() => (q.data ? toForm(q.data) : undefined), [q.data]);
  const [form, setForm, dirty] = useDraft<ProfileForm>('profile', server);
  if (q.isPending) return <TabLoading title="Workspace profile" />;
  if (q.error || !q.data || !form) return <TabError title="Workspace profile" error={q.error} onRetry={() => void q.refetch()} />;
  const errors = dirty ? fieldErrors(form) : {};
  const reason = canEdit ? undefined : reasonFor('admin');
  const set = (k: keyof ProfileForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <SettingsCard title="Workspace profile" description="How the workspace introduces itself to agents and people.">
      <LogoRow profile={q.data} canEdit={canEdit} />
      <Field invalid={!!errors.name} disabled={!canEdit}>
        <FieldLabel required>Name</FieldLabel>
        <Input value={form.name} onChange={set('name')} disabled={!canEdit} title={reason} invalid={!!errors.name} aria-label="Workspace name" />
        <FieldError match={!!errors.name}>{errors.name}</FieldError>
      </Field>
      <Field invalid={!!errors.tagline} disabled={!canEdit}>
        <FieldLabel>Tagline</FieldLabel>
        <Input value={form.tagline} onChange={set('tagline')} disabled={!canEdit} title={reason} invalid={!!errors.tagline} aria-label="Tagline" />
        <FieldError match={!!errors.tagline}>{errors.tagline}</FieldError>
      </Field>
      <Field invalid={!!errors.description} disabled={!canEdit}>
        <FieldLabel>Description</FieldLabel>
        <Textarea value={form.description} onChange={set('description')} disabled={!canEdit} title={reason} invalid={!!errors.description} aria-label="Description" autosize />
        <FieldError match={!!errors.description}>{errors.description}</FieldError>
      </Field>
      <Field invalid={!!errors.website} disabled={!canEdit}>
        <FieldLabel>Website</FieldLabel>
        <Input value={form.website} onChange={set('website')} disabled={!canEdit} title={reason} invalid={!!errors.website} placeholder="https://" aria-label="Website" />
        <FieldDescription>https:// addresses only.</FieldDescription>
        <FieldError match={!!errors.website}>{errors.website}</FieldError>
      </Field>
      <Field disabled={!canEdit}>
        <FieldLabel>Timezone</FieldLabel>
        <TimezonePicker value={form.timezone} onChange={(timezone) => setForm({ ...form, timezone })} disabledReason={reason} />
        {!form.timezone ? <FieldDescription>Not set yet.</FieldDescription> : null}
      </Field>
      <BusinessProfileSummary profile={q.data} canEdit={canEdit} />
    </SettingsCard>
  );
}

function LogoRow({ profile, canEdit }: { profile: Profile; canEdit: boolean }) {
  const qc = useQueryClient();
  const input = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      <Avatar size="lg" shape="rounded">
        {profile.logo_url ? <AvatarImage src={apiUrl(profile.logo_url)} alt="Workspace logo" /> : null}
        <AvatarFallback>{profile.name.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="flex flex-col gap-1">
        <Button size="sm" variant="outline" busy={busy} disabled={!canEdit} disabledReason={canEdit ? undefined : reasonFor('admin')} onClick={() => input.current?.click()}>
          <Upload />
          Upload logo
        </Button>
        <Muted>PNG, JPG or WebP, at most 2 MB.</Muted>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label="Logo file"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true);
          setError(null);
          try {
            await uploadLogo(file);
            await qc.invalidateQueries({ queryKey: keys.profile });
            toast.success('Logo updated');
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

function TimezonePicker({ value, onChange, disabledReason }: { value: string; onChange: (tz: string) => void; disabledReason?: string }) {
  const [open, setOpen] = React.useState(false);
  const zones = React.useMemo(() => timezones(), []);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="outline" className="justify-between" disabled={!!disabledReason} disabledReason={disabledReason} aria-label="Timezone" data-testid="timezone-picker" />
        }
      >
        {value || 'Pick a timezone'}
        <ChevronsUpDown />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[320px] p-0">
        <Command>
          <CommandInput placeholder="Search timezones" />
          <CommandList>
            <CommandEmpty>No timezone matches.</CommandEmpty>
            {zones.map((z) => (
              <CommandItem
                key={z}
                value={z}
                onSelect={() => {
                  onChange(z);
                  setOpen(false);
                }}
              >
                {z}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function sourceLine(p: Profile): string {
  if (p.profile_source === 'gmail') return `Built from Gmail on ${day(p.profile_confirmed_at)}`;
  if (p.profile_source === 'manual') return 'Written by hand';
  return '';
}

function BusinessProfileSummary({ profile, canEdit }: { profile: Profile; canEdit: boolean }) {
  const [open, setOpen] = React.useState(false);
  const bp = profile.business_profile;
  return (
    <div data-testid="business-profile" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12.5px] font-medium text-g-muted">Business profile</span>
        <Button size="sm" variant="ghost" disabled={!canEdit} disabledReason={canEdit ? undefined : reasonFor('admin')} onClick={() => setOpen(true)}>
          {bp ? 'Edit' : 'Write it by hand'}
        </Button>
      </div>
      {bp ? (
        <>
          <P>{bp.summary}</P>
          <Muted>{sourceLine(profile)}</Muted>
        </>
      ) : (
        <Muted>No business profile yet. Build it from Gmail in onboarding, or write it by hand.</Muted>
      )}
      <BusinessProfileDialog open={open} onOpenChange={setOpen} initial={bp ?? null} onSave={(next) => putProfile({ business_profile: next })} />
    </div>
  );
}

const emptyProfile: BusinessProfile = { summary: '', industry: '', offers: [], audience: '', tools_detected: [], suggested_departments: [], confidence: 'low' };
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Edit a business profile (§5.4). Shared with onboarding's draft. */
export function BusinessProfileDialog({
  open,
  onOpenChange,
  initial,
  onSave,
  title = 'Business profile',
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initial: BusinessProfile | null;
  onSave: (bp: BusinessProfile) => Promise<unknown>;
  title?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">{open ? <BusinessProfileBody initial={initial} onSave={onSave} title={title} onClose={() => onOpenChange(false)} /> : null}</DialogContent>
    </Dialog>
  );
}

function BusinessProfileBody({ initial, onSave, title, onClose }: { initial: BusinessProfile | null; onSave: (bp: BusinessProfile) => Promise<unknown>; title: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = React.useState<BusinessProfile>(initial ?? emptyProfile);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        <BusinessProfileFields value={v} onChange={setV} />
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          busy={busy}
          onClick={async () => {
            const parsed = businessProfileSchema.safeParse(v);
            if (!parsed.success) {
              setError(parsed.error.issues[0]?.message ?? 'Check the profile');
              return;
            }
            setBusy(true);
            try {
              await onSave(parsed.data);
              await qc.invalidateQueries({ queryKey: keys.all });
              onClose();
              toast.success('Business profile saved');
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Save profile
        </Button>
      </DialogFooter>
    </>
  );
}

export function BusinessProfileFields({ value: v, onChange }: { value: BusinessProfile; onChange: (bp: BusinessProfile) => void }) {
  return (
    <>
      <Field>
        <FieldLabel required>Summary</FieldLabel>
        <Textarea value={v.summary} onChange={(e) => onChange({ ...v, summary: e.target.value })} aria-label="Summary" autosize />
      </Field>
      <Field>
        <FieldLabel>Industry</FieldLabel>
        <Input value={v.industry} onChange={(e) => onChange({ ...v, industry: e.target.value })} aria-label="Industry" />
      </Field>
      <Field>
        <FieldLabel>Offers</FieldLabel>
        <Input value={v.offers.join(', ')} onChange={(e) => onChange({ ...v, offers: list(e.target.value) })} aria-label="Offers" />
        <FieldDescription>Separate them with commas.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>Audience</FieldLabel>
        <Input value={v.audience} onChange={(e) => onChange({ ...v, audience: e.target.value })} aria-label="Audience" />
      </Field>
      <Field>
        <FieldLabel>Tools</FieldLabel>
        <Input value={v.tools_detected.join(', ')} onChange={(e) => onChange({ ...v, tools_detected: list(e.target.value) })} aria-label="Tools" />
      </Field>
      <Field>
        <FieldLabel>Confidence</FieldLabel>
        <Select value={v.confidence} onValueChange={(c) => onChange({ ...v, confidence: c as BusinessProfile['confidence'] })}>
          <SelectTrigger aria-label="Confidence">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">Low</SelectItem>
            <SelectItem value="medium">Medium</SelectItem>
            <SelectItem value="high">High</SelectItem>
          </SelectContent>
        </Select>
      </Field>
    </>
  );
}

// ---- modules ----

function ModulesCard() {
  const qc = useQueryClient();
  const q = useQuery(modulesQuery);
  const { role } = useViewerRole();
  const canEdit = atLeast(role, 'admin');
  const [error, setError] = React.useState<string | null>(null);
  if (q.isPending) return <TabLoading title="Modules" rows={6} />;
  if (q.error || !q.data) return <TabError title="Modules" error={q.error} onRetry={() => void q.refetch()} />;
  const toggle = async (m: ModuleSwitch, enabled: boolean) => {
    setError(null);
    try {
      await setModule(m.module, enabled);
      await qc.invalidateQueries({ queryKey: keys.all });
      toast.success(enabled ? `${MODULE_LABEL[m.module]} is on` : `${MODULE_LABEL[m.module]} is off. Its data is kept.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <SettingsCard title="Modules" description="Switch a module off to hide it from the sidebar. Its data is kept.">
      <ItemGroup divided data-testid="modules-list">
        {q.data.map((m) => (
          <Item key={m.module} size="sm" data-module={m.module}>
            <ItemContent>
              <ItemTitle>{MODULE_LABEL[m.module] ?? m.module}</ItemTitle>
              {m.locked ? <ItemDescription>Every Set up link points here, so it stays on.</ItemDescription> : null}
            </ItemContent>
            <ItemActions>
              {m.locked ? (
                <Badge>Always on</Badge>
              ) : (
                <Switch
                  checked={m.enabled}
                  onCheckedChange={(on) => void toggle(m, on)}
                  disabled={!canEdit}
                  disabledReason={canEdit ? undefined : reasonFor('admin')}
                  aria-label={`${MODULE_LABEL[m.module] ?? m.module} on`}
                />
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </SettingsCard>
  );
}

// ---- departments ----

const colourOptions = DEPARTMENT_COLOURS.map((c, i) => ({ value: c, color: `var(--${c})`, label: `Colour ${i + 1}` }));

/** W06-17: each department's brain folder, the Brain's mapping editor (the owner edits it). */
function BrainFoldersCard() {
  const q = useQuery(departmentsQuery);
  const departments = React.useMemo(() => q.data?.map((d) => ({ id: d.id, name: d.name })), [q.data]);
  return (
    <SettingsCard title="Brain folders" description="The OptimalEngine folder each department reads from and writes to.">
      <BrainMappingSettings departments={departments} />
    </SettingsCard>
  );
}

function DepartmentsCard() {
  const qc = useQueryClient();
  const q = useQuery(departmentsQuery);
  const { role } = useViewerRole();
  const canEdit = atLeast(role, 'admin');
  const [adding, setAdding] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [rename, setRename] = React.useState<Department | null>(null);
  const [confirm, setConfirm] = React.useState<{ dept: Department; message: string; blocked: boolean } | null>(null);
  if (q.isPending) return <TabLoading title="Departments" />;
  if (q.error || !q.data) return <TabError title="Departments" error={q.error} onRetry={() => void q.refetch()} />;
  const depts = q.data;
  const refresh = () => qc.invalidateQueries({ queryKey: keys.all });
  const move = async (i: number, by: number) => {
    const ids = depts.map((d) => d.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setError(null);
    try {
      await reorderDepartments(ids);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const askDelete = async (dept: Department) => {
    setError(null);
    try {
      await deleteDepartment(dept.id, false);
      await refresh();
    } catch (err) {
      if (isConfirmRequired(err)) setConfirm({ dept, message: err.message, blocked: false });
      else if (err instanceof Error && (err as { status?: number }).status === 409) setConfirm({ dept, message: err.message, blocked: true });
      else setError(err instanceof Error ? err.message : String(err));
    }
  };
  const reason = canEdit ? undefined : reasonFor('admin');
  return (
    <SettingsCard title="Departments" description="The parts of the business agents and people work in.">
      {depts.length === 0 && !adding ? (
        <Empty inline data-testid="departments-empty">
          <EmptyHeader>
            <EmptyTitle>No departments yet. Name the first one.</EmptyTitle>
            <EmptyDescription>Nothing is filled in for you.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" disabled={!canEdit} disabledReason={reason} onClick={() => setAdding(true)}>
              Add a department
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <ItemGroup divided data-testid="departments-list">
          {depts.map((d, i) => (
            <Item key={d.id} size="sm">
              <ItemMedia variant="plain">
                <Swatch color={`var(--${d.colour_token ?? 'chart-1'})`} label={d.colour_token ?? 'No colour'} size="sm" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{d.name}</ItemTitle>
                {d.tagline ? <ItemDescription>{d.tagline}</ItemDescription> : null}
              </ItemContent>
              <ItemActions>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`${d.name} actions`} disabled={!canEdit} disabledReason={reason} />}>
                    <EllipsisVertical />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setRename(d)}>Rename</DropdownMenuItem>
                    <DropdownMenuItem disabled={i === 0} onClick={() => void move(i, -1)}>
                      Move up
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={i === depts.length - 1} onClick={() => void move(i, 1)}>
                      Move down
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="danger" onClick={() => void askDelete(d)}>
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      {adding ? (
        <DepartmentForm
          submitLabel="Add"
          initialColour={DEPARTMENT_COLOURS[depts.length % DEPARTMENT_COLOURS.length]!}
          onCancel={() => setAdding(false)}
          onSubmit={async (name, colour) => {
            await createDepartment({ name, colour_token: colour });
            await refresh();
            setAdding(false);
          }}
        />
      ) : depts.length > 0 ? (
        <div>
          <Button size="sm" variant="outline" disabled={!canEdit} disabledReason={reason} onClick={() => setAdding(true)}>
            Add a department
          </Button>
        </div>
      ) : null}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <Dialog open={!!rename} onOpenChange={(o) => !o && setRename(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Rename department</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {rename ? (
              <DepartmentForm
                submitLabel="Save"
                initialName={rename.name}
                initialColour={(rename.colour_token ?? 'chart-1') as DepartmentColour}
                onCancel={() => setRename(null)}
                onSubmit={async (name, colour) => {
                  await updateDepartment(rename.id, { name, colour_token: colour });
                  await refresh();
                  setRename(null);
                }}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.blocked ? `${confirm.dept.name} is still in use` : `Delete ${confirm?.dept.name ?? ''}?`}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{confirm?.blocked ? 'Close' : 'Cancel'}</AlertDialogCancel>
            {confirm && !confirm.blocked ? (
              <AlertDialogAction
                onAction={async () => {
                  await deleteDepartment(confirm.dept.id, true);
                  await refresh();
                }}
              >
                Delete
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

function DepartmentForm({
  submitLabel,
  initialName = '',
  initialColour,
  onSubmit,
  onCancel,
}: {
  submitLabel: string;
  initialName?: string;
  initialColour: DepartmentColour;
  onSubmit: (name: string, colour: DepartmentColour) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = React.useState(initialName);
  const [colour, setColour] = React.useState<DepartmentColour>(initialColour);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const parsed = departmentNameSchema.safeParse(name);
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Name the department');
          return;
        }
        setBusy(true);
        setError(null);
        try {
          await onSubmit(parsed.data, colour);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field invalid={!!error}>
        <FieldLabel required>Department name</FieldLabel>
        <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Department name" autoFocus />
      </Field>
      <Field>
        <FieldLabel>Colour</FieldLabel>
        <SwatchGroup options={colourOptions} value={colour} onValueChange={(v) => setColour(v as DepartmentColour)} aria-label="Colour" size="sm" />
      </Field>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" busy={busy}>
          {submitLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
