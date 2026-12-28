import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CodeBlock } from '@/components/ui/code-block';
import { Confirmation } from '@/components/ui/confirmation';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { calendarQuery, createPostRun, decideApproval, postRunAction, postRunQuery, publish, publishPreview, settingsQuery, studioKeys, type PostRun, type PublishPreview } from './api';
import { LIMITS, firstError, postForm } from './forms';
import { POST_STEPS, captionProblems, monthKey } from './model';
import { NotSetUp, atLeast, messageOf, useConfirmGate, useStudioRole, useStudioStatus } from './states';

const MAYBE_LIVE = 'It may already be live';
const STEP_TONE: Record<string, 'neutral' | 'accent' | 'ok' | 'warn' | 'err'> = { waiting: 'neutral', running: 'accent', done: 'ok', skipped: 'neutral', failed: 'err' };

/**
 * The Post dialog (§3.15, manager+; from Watch or a Calendar entry): the
 * caption, a keyword, Instagram (required) and Facebook with Zernio's account
 * names, when, and a dry run for admins. Submit creates the post run and its
 * approval; the review step shows the exact payload, and the person who
 * started it decides it right here (SPEC §6.10). The chat has no post tool.
 */
export function PostDialog({ open, onOpenChange, editId, editName, onRun }: { open: boolean; onOpenChange: (o: boolean) => void; editId: string; editName: string; onRun?: (run: PostRun) => void }) {
  const qc = useQueryClient();
  const { role } = useStudioRole();
  const status = useStudioStatus();
  const cal = useQuery({ ...calendarQuery(monthKey(new Date())), enabled: open });
  const accounts = cal.data?.zernio.accounts ?? {};
  const [caption, setCaption] = React.useState('');
  const [keyword, setKeyword] = React.useState('');
  const [facebook, setFacebook] = React.useState(false);
  const [when, setWhen] = React.useState<'now' | 'planned'>('now');
  const [dry, setDry] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [review, setReview] = React.useState<{ run: PostRun; approvalId: string } | null>(null);
  const [fix, setFix] = React.useState('');
  const gate = useConfirmGate();
  const zernioReady = status.ready('zernio');
  const platforms = facebook ? ['instagram', 'facebook'] : ['instagram'];

  const submit = async () => {
    const body = { caption: caption.trim(), keyword: keyword.trim() || undefined, platforms, when_mode: when, dry: atLeast(role, 'admin') ? dry : undefined, confirm: true };
    const err = firstError(postForm.safeParse(body));
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    try {
      const out = await gate.run((again) => createPostRun(editId, { ...(body as Parameters<typeof createPostRun>[1]), post_again: again || undefined }), MAYBE_LIVE);
      if (!out) return;
      setReview({ run: out.post_run, approvalId: out.approval_id });
      onRun?.(out.post_run);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const decide = async (d: 'approve' | 'reject') => {
    if (!review) return;
    if (d === 'reject' && !fix.trim()) {
      setError('Say what to fix first.');
      throw new Error('Say what to fix first.');
    }
    await decideApproval(review.approvalId, d, d === 'reject' ? fix.trim() : undefined);
    void qc.invalidateQueries({ queryKey: studioKeys.all });
    toast({ title: d === 'approve' ? 'Posting' : 'Post rejected', tone: d === 'approve' ? 'ok' : 'neutral' });
    if (d === 'approve') onOpenChange(false);
  };

  const payload = review ? { caption: review.run.caption, keyword: review.run.keyword, platforms: review.run.platforms, accounts, when: review.run.when_mode, dry: review.run.dry, video: `${editName} v${review.run.version}` } : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="post-dialog">
        <DialogHeader>
          <DialogTitle>Post {editName}</DialogTitle>
          <DialogDescription>Posting runs through Zernio: your review, then upload, post and verify.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {!zernioReady && !status.isPending ? <NotSetUp dep="zernio" /> : null}
          {review && payload ? (
            <div className="flex flex-col gap-3" data-testid="post-review">
              <Confirmation
                title="Your review"
                description="This is exactly what goes to Zernio."
                status={review.run.status === 'review' || review.run.status === 'queued' ? 'pending' : review.run.status === 'cancelled' ? 'denied' : 'approved'}
                approveLabel="Approve and post"
                denyLabel="Reject"
                onApprove={() => decide('approve')}
                onDeny={() => decide('reject')}
              />
              <CodeBlock code={JSON.stringify(payload, null, 2)} language="json" filename="Payload" />
              <Field>
                <FieldLabel>Fix note (to reject)</FieldLabel>
                <Textarea value={fix} onChange={(e) => setFix(e.target.value)} maxLength={1000} autosize aria-label="Fix note" />
              </Field>
            </div>
          ) : (
            <>
              <Field>
                <FieldLabel>Caption</FieldLabel>
                <Textarea value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={LIMITS.caption} autosize aria-label="Caption" disabled={!zernioReady} />
                <FieldDescription>
                  {caption.length} / {LIMITS.caption.toLocaleString('en-US')}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Keyword (optional)</FieldLabel>
                <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} maxLength={LIMITS.keyword} placeholder="NIGHT" aria-label="Keyword" disabled={!zernioReady} />
              </Field>
              <Field>
                <FieldLabel>Platforms</FieldLabel>
                <div className="flex flex-col gap-1.5">
                  <Checkbox checked disabled disabledReason="Instagram is required">
                    Instagram{accounts.instagram ? ` · ${accounts.instagram}` : ''}
                  </Checkbox>
                  <Checkbox checked={facebook} onCheckedChange={(c) => setFacebook(!!c)} disabled={!zernioReady}>
                    Facebook{accounts.facebook ? ` · ${accounts.facebook}` : ''}
                  </Checkbox>
                </div>
              </Field>
              <ToggleGroup size="sm" value={[when]} onValueChange={(v) => v[0] && setWhen(v[0] as 'now' | 'planned')} aria-label="When">
                <ToggleGroupItem value="now">Now</ToggleGroupItem>
                <ToggleGroupItem value="planned">On its calendar day</ToggleGroupItem>
              </ToggleGroup>
              {atLeast(role, 'admin') ? (
                <Switch checked={dry} onCheckedChange={setDry}>
                  Dry run (nothing is posted)
                </Switch>
              ) : null}
            </>
          )}
          {error ? (
            <ErrorLine live data-testid="post-error">
              {error}
            </ErrorLine>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {!review ? (
            <Button variant="primary" busy={busy} disabled={!zernioReady} disabledReason={zernioReady ? undefined : 'Zernio is not set up.'} onClick={() => void submit()} data-testid="post-submit">
              Review the post
            </Button>
          ) : null}
        </DialogFooter>
        {gate.dialog}
      </DialogContent>
    </Dialog>
  );
}

/** The post-run bar (§3.15): progress plus step badges; Done links the posts; Retry from the failed step; Cancel while queued or in review. */
export function PostRunBar({ id }: { id: string }) {
  const qc = useQueryClient();
  const gate = useConfirmGate();
  const q = useQuery({ ...postRunQuery(id), refetchInterval: (x) => (['queued', 'review', 'running'].includes(x.state.data?.status ?? '') ? 1500 : false) });
  if (!q.data) return null;
  const r = q.data;
  const done = r.steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
  const act = async (a: 'retry' | 'cancel') => {
    try {
      await gate.run((confirm) => postRunAction(r.id, a, confirm), MAYBE_LIVE);
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="post-run-bar" data-status={r.status}>
      <Progress value={Math.round((done / Math.max(1, r.steps.length)) * 100)} tone={r.status === 'failed' ? 'err' : r.status === 'posted' ? 'ok' : 'accent'} live={r.status === 'running'} size="sm" aria-label="Post progress" />
      <div className="flex flex-wrap items-center gap-1.5">
        {r.steps.map((s) => (
          <Badge key={s.step} size="xs" tone={STEP_TONE[s.state] ?? 'neutral'} live={s.state === 'running'} data-testid={`post-step-${s.step}`} data-state={s.state}>
            {POST_STEPS[s.step] ?? s.step}
          </Badge>
        ))}
        {r.dry ? <Badge size="xs" variant="outline">Dry run</Badge> : null}
      </div>
      {r.status === 'posted' ? (
        <div className="flex flex-wrap gap-2 text-cap" data-testid="post-links">
          <span className="text-g-ok">Posted</span>
          {r.ig_url ? <a href={r.ig_url}>Instagram post</a> : null}
          {r.fb_url ? <a href={r.fb_url}>Facebook post</a> : null}
        </div>
      ) : null}
      {r.status === 'running' && r.error ? <ErrorLine live>{r.error}</ErrorLine> : null}
      {r.status === 'failed' ? (
        <ErrorLine
          action={
            <Button size="sm" variant="ghost" onClick={() => void act('retry')} data-testid="post-retry">
              Retry
            </Button>
          }
        >
          {r.error ?? 'The post failed.'}
        </ErrorLine>
      ) : null}
      {r.status === 'queued' || r.status === 'review' ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => void act('cancel')}>
          Cancel
        </Button>
      ) : null}
      {gate.dialog}
    </div>
  );
}

/**
 * Member publish (§3.15): a member on their own approved edit. Preview names
 * the Zernio accounts, Publish confirms exactly those, the limits used show,
 * and caption checks show inline.
 */
export function MemberPublishDialog({ open, onOpenChange, editId }: { open: boolean; onOpenChange: (o: boolean) => void; editId: string }) {
  const qc = useQueryClient();
  const settings = useQuery({ ...settingsQuery, enabled: open });
  const [caption, setCaption] = React.useState('');
  const [facebook, setFacebook] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const gate = useConfirmGate();
  const platforms = facebook ? ['instagram', 'facebook'] : ['instagram'];
  const problems = captionProblems(caption, settings.data?.member_link_hosts ?? null);
  // A preview has no side effect: it reads the accounts and the limits used.
  const pv = useQuery({ queryKey: [...studioKeys.edit(editId), 'publish-preview', platforms.join(',')], queryFn: () => publishPreview(editId, platforms), enabled: open, retry: false });
  const preview: PublishPreview | null = pv.data ?? null;
  const go = async () => {
    if (!preview || problems.length) return;
    setBusy(true);
    setError(null);
    try {
      const confirmed_accounts = Object.fromEntries(Object.entries(preview.accounts).map(([p, a]) => [p, a.id]));
      const out = await gate.run((confirm) => publish(editId, { platforms, caption, confirmed_accounts, confirm: confirm || undefined }), MAYBE_LIVE);
      if (!out) return;
      const { publishes } = out;
      const failed = publishes.filter((p) => p.status === 'failed');
      if (failed.length) {
        setError(failed.map((p) => p.error ?? 'The post failed.').join(' '));
        return;
      }
      toast({ title: publishes.every((p) => p.status === 'posted') ? 'Published' : 'Publishing', tone: 'ok' });
      onOpenChange(false);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="publish-dialog">
        <DialogHeader>
          <DialogTitle>Publish</DialogTitle>
          <DialogDescription>Your approved edit goes up on the team's accounts.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {preview ? (
            <>
              <Muted data-testid="publish-accounts">To {Object.entries(preview.accounts).map(([p, a]) => `${a.name} (${p})`).join(' and ')}</Muted>
              <Muted data-testid="publish-limits">
                {preview.used.hour} of {preview.limits.hour} this hour · {preview.used.day} of {preview.limits.day} today
              </Muted>
            </>
          ) : null}
          <Field>
            <FieldLabel>Caption</FieldLabel>
            <Textarea value={caption} onChange={(e) => setCaption(e.target.value)} autosize aria-label="Caption" />
          </Field>
          {problems.map((p) => (
            <ErrorLine key={p}>{p}</ErrorLine>
          ))}
          <Checkbox checked={facebook} onCheckedChange={(c) => setFacebook(!!c)}>
            Also Facebook
          </Checkbox>
          {pv.error ? <ErrorLine live>{messageOf(pv.error)}</ErrorLine> : null}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!preview || !!problems.length || !caption.trim()} onClick={() => void go()} data-testid="publish-submit">
            Publish to these accounts
          </Button>
        </DialogFooter>
        {gate.dialog}
      </DialogContent>
    </Dialog>
  );
}
