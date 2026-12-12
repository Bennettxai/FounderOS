import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { ComputerPickerField } from '@/modules/compute/picker';
import { createRule, createStyle, studioKeys, trainStyle } from '../api';
import { useWorkerFor } from '../dialogs';
import { FORMATS, LIMITS, RULE_CATEGORIES, firstError, ruleForm, trainForm } from '../forms';
import { messageOf, useConfirmGate } from '../states';

/** The Library's dialogs (W09-27 keeps every 2.0 action): train a style, write a recipe, add a rule. The tabs live in ../library/. */

/** Train a style (§3.16): purpose, up to 40 sources, test footage, a machine that passed `train`; 15 min per source, 3 h per style. */
export function TrainDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const gate = useConfirmGate();
  const [name, setName] = React.useState('');
  const [purpose, setPurpose] = React.useState('');
  const [links, setLinks] = React.useState<string[]>([]);
  const [link, setLink] = React.useState('');
  const [footage, setFootage] = React.useState<'faceless' | 'talking' | 'both' | 'clips'>('talking');
  const [machine, setMachine] = React.useState<string | null>('any');
  const { workerId } = useWorkerFor(machine);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const go = async () => {
    const body = {
      name: name.trim() || undefined,
      purpose: purpose.trim(),
      sources: links.map((url) => ({ kind: 'link' as const, url })),
      test_footage: footage,
      worker_id: workerId,
    };
    const err = firstError(trainForm.safeParse(body));
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    try {
      const out = await gate.run((confirm) => trainStyle({ ...body, confirm }), 'Train the style');
      if (out) {
        toast({ title: 'Training queued', tone: 'ok' });
        void qc.invalidateQueries({ queryKey: studioKeys.all });
        onClose();
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
        <DialogContent data-testid="train-dialog">
          <DialogHeader>
            <DialogTitle>Train a style</DialogTitle>
            <DialogDescription>15 min per source, 3 h per style.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <Field>
              <FieldLabel>Name (optional)</FieldLabel>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Style name" />
            </Field>
            <Field>
              <FieldLabel>What it is for</FieldLabel>
              <Textarea value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={LIMITS.purposeMax} autosize aria-label="Purpose" />
            </Field>
            <Field>
              <FieldLabel>Sources</FieldLabel>
              <div className="flex gap-2">
                <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.instagram.com/reel/..." aria-label="Source link" />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!link.trim() || links.length >= LIMITS.sources}
                  onClick={() => {
                    setLinks((l) => [...l, link.trim()]);
                    setLink('');
                  }}
                >
                  Add
                </Button>
              </div>
              <FieldDescription>
                {links.length} of {LIMITS.sources} sources
              </FieldDescription>
              {links.map((l) => (
                <Muted key={l} className="truncate">
                  {l}
                </Muted>
              ))}
            </Field>
            <RadioGroup value={footage} onValueChange={(v) => setFootage(v as typeof footage)} aria-label="Test footage" orientation="horizontal">
              <RadioGroupItem value="faceless">Faceless</RadioGroupItem>
              <RadioGroupItem value="talking">Talking</RadioGroupItem>
              <RadioGroupItem value="both">Both</RadioGroupItem>
              <RadioGroupItem value="clips">Clips</RadioGroupItem>
            </RadioGroup>
            <ComputerPickerField label="Machine" value={machine} onValueChange={setMachine} params={{ for: 'studio', needs: 'train' }} />
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void go()} data-testid="train-go">
              Train
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {gate.dialog}
    </>
  );
}

export function RecipeDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState('');
  const [format, setFormat] = React.useState<string>('short-form');
  const [notes, setNotes] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) return setError('Name the recipe.');
    try {
      await createStyle({ name: name.trim(), format, notes, skills: [] });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New recipe</DialogTitle>
          <DialogDescription>A ready style written by hand.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Recipe name" />
          </Field>
          <ToggleGroup size="sm" value={[format]} onValueChange={(v) => v[0] && setFormat(String(v[0]))} aria-label="Format">
            {FORMATS.map((f) => (
              <ToggleGroupItem key={f} value={f}>
                {f}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Field>
            <FieldLabel>Notes</FieldLabel>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={LIMITS.beginNotes} autosize aria-label="Recipe notes" />
          </Field>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" onClick={() => void save()}>
            Save recipe
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddRuleDialog({ onClose, admin }: { onClose: () => void; admin: boolean }) {
  const qc = useQueryClient();
  const [body, setBody] = React.useState('');
  const [category, setCategory] = React.useState<(typeof RULE_CATEGORIES)[number]>('other');
  const [hard, setHard] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = async () => {
    const form = {
      scope: 'universal' as const,
      category,
      kind: 'prose' as const,
      hard,
      body: body.trim(),
    };
    const err = firstError(ruleForm.safeParse(form));
    if (err) return setError(err);
    try {
      await createRule(form);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add rule</DialogTitle>
          <DialogDescription>
            A universal rule every edit follows
            {admin ? '' : '. Universal rules need an admin.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={LIMITS.rule} autosize aria-label="Rule text" />
          <Select value={category} onValueChange={(v) => setCategory(v as typeof category)} items={RULE_CATEGORIES.map((c) => ({ value: c, label: c }))}>
            <SelectTrigger size="sm" aria-label="Category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RULE_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Switch checked={hard} onCheckedChange={setHard}>
            Hard rule
          </Switch>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" onClick={() => void save()} disabled={!admin} disabledReason={admin ? undefined : 'Admins and owners add universal rules'}>
            Save rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
