import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FolderOpen } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Attachment, formatBytes } from '@/components/ui/attachment';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { ErrorLine } from '@/components/ui/error-line';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Progress } from '@/components/ui/progress';
import { Stat } from '@/components/ui/stat';
import { Switch } from '@/components/ui/switch';
import { Muted, Small } from '@/components/ui/typography';
import { commitImport, importFolder, skillsKeys, type SkillImportCreated, type SkillImportResult, type SkillImportRow } from './api';
import { useCanManage } from './frame';
import { roleReason } from './states';

/** §6.7 limits, stated on the screen and checked before upload where the browser can measure. */
export const IMPORT_LIMITS = { totalBytes: 25 << 20, fileBytes: 1 << 20, skills: 500, filesPerSkill: 100 } as const;

const IGNORED = /(^|\/)(\.git|node_modules)(\/|$)|(^|\/)\.DS_Store$/;

type Picked = { file: File; path: string };

const RESULT_TONE: Record<string, 'ok' | 'accent' | 'neutral' | 'err' | 'warn'> = { new: 'ok', update: 'accent', unchanged: 'neutral', invalid: 'err', skipped: 'warn' };
const RESULT_LABEL: Record<string, string> = { new: 'New', update: 'Update', unchanged: 'Unchanged', invalid: 'Invalid', skipped: 'Skipped' };

/** Pick the folder's files with their relative paths; ignored folders drop out here too. */
export function pickedFrom(files: FileList | File[]): Picked[] {
  return [...files]
    .map((f) => ({ file: f, path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name }))
    .filter((p) => !IGNORED.test(p.path));
}

/** `/skills/import` (§3.5): choose a folder, read the dry run report, commit. */
export function SkillImportScreen() {
  const qc = useQueryClient();
  const { can, known } = useCanManage();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [picked, setPicked] = React.useState<Picked[]>([]);
  const [checking, setChecking] = React.useState(false);
  const [report, setReport] = React.useState<SkillImportCreated | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [expired, setExpired] = React.useState(false);
  const [updateChanged, setUpdateChanged] = React.useState(false);
  const [skip, setSkip] = React.useState<Set<string>>(new Set());
  const [committing, setCommitting] = React.useState(false);
  const [result, setResult] = React.useState<SkillImportResult | null>(null);

  React.useEffect(() => {
    // The directory picker works in Chromium (and Electron); React has no prop for it.
    inputRef.current?.setAttribute('webkitdirectory', '');
    inputRef.current?.setAttribute('directory', '');
  }, []);

  const size = picked.reduce((a, p) => a + p.file.size, 0);
  const skillCount = picked.filter((p) => p.path.split('/').pop() === 'SKILL.md').length;
  const overTotal = size > IMPORT_LIMITS.totalBytes;
  const tooMany = skillCount > IMPORT_LIMITS.skills;
  const reason = !can ? (known ? roleReason(false, 'manager') : 'Checking your role') : !picked.length ? 'Choose a folder first' : overTotal ? 'Over 25 MB in all' : tooMany ? 'Over 500 skills' : undefined;

  const reset = () => {
    setReport(null);
    setResult(null);
    setExpired(false);
    setError(null);
    setSkip(new Set());
  };
  const check = async () => {
    reset();
    setChecking(true);
    try {
      setReport(await importFolder(picked));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };
  const commit = async () => {
    if (!report) return;
    setCommitting(true);
    setError(null);
    try {
      setResult(await commitImport(report.import_id, updateChanged, [...skip]));
      await qc.invalidateQueries({ queryKey: skillsKeys.all });
    } catch (e) {
      if ((e as { code?: string }).code === 'import_expired') setExpired(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCommitting(false);
    }
  };

  const rows = report?.report.skills ?? [];
  const columns: ColumnDef<SkillImportRow, unknown>[] = [
    {
      id: 'skip',
      header: 'Import',
      cell: ({ row }) => {
        const r = row.original;
        const importable = r.result === 'new' || (r.result === 'update' && updateChanged);
        return (
          <Checkbox
            aria-label={`Import ${r.slug}`}
            checked={importable && !skip.has(r.slug)}
            disabled={!importable || !!result}
            onCheckedChange={(v) =>
              setSkip((s) => {
                const n = new Set(s);
                if (v) n.delete(r.slug);
                else n.add(r.slug);
                return n;
              })
            }
            data-testid="import-row-check"
          />
        );
      },
    },
    { accessorKey: 'slug', header: 'Slug', cell: ({ row }) => <code className="font-mono text-faint">{row.original.slug || row.original.dir || 'top'}</code> },
    { accessorKey: 'name', header: 'Name' },
    { accessorKey: 'group', header: 'Group', cell: ({ row }) => row.original.group.replace('/', ' / ') },
    {
      accessorKey: 'result',
      header: 'Result',
      cell: ({ row }) => (
        <span className="flex flex-col gap-1">
          <Badge tone={RESULT_TONE[row.original.result] ?? 'neutral'} variant="outline" data-testid="import-result" data-result={row.original.result}>
            {RESULT_LABEL[row.original.result] ?? row.original.result}
          </Badge>
          {row.original.reason ? <span className="text-faint text-g-muted">{row.original.reason}</span> : null}
        </span>
      ),
    },
    { accessorKey: 'files', header: 'Files' },
    { accessorKey: 'size', header: 'Size', cell: ({ row }) => formatBytes(row.original.size) },
    {
      accessorKey: 'warnings',
      header: 'Warnings',
      cell: ({ row }) =>
        row.original.warnings.length ? (
          <span className="block max-w-72 whitespace-normal text-faint text-g-warn">{row.original.warnings.join(' · ')}</span>
        ) : (
          <span className="text-faint text-g-muted">None</span>
        ),
    },
  ];

  return (
    <Page data-module="skills" data-skills-view="import">
      <PageHeader title="Import skills" caption="Choose a folder of SKILL.md files. FounderOS shows a report first and writes nothing until you commit." />
      <PageBody>
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 p-4" data-testid="import-choose">
            <Small>1 Choose a folder</Small>
            <Muted>
              A skill is a folder holding SKILL.md (plus an optional GROUP file and other files). At most 500 skills, 100 files per skill, 1 MB per file and 25 MB in all. .git, node_modules and .DS_Store are skipped.
            </Muted>
            <input
              ref={inputRef}
              type="file"
              multiple
              hidden
              data-testid="import-input"
              onChange={(e) => {
                reset();
                setPicked(e.target.files ? pickedFrom(e.target.files) : []);
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={!can} disabledReason={can ? undefined : roleReason(false, 'manager')} data-testid="import-pick">
                <FolderOpen /> Choose a folder
              </Button>
              <Button size="sm" variant="primary" onClick={() => void check()} busy={checking} disabled={!!reason} disabledReason={reason} data-testid="import-check">
                Check the folder
              </Button>
            </div>
            {picked.length ? (
              <Attachment name={`${picked[0].path.split('/')[0] || 'Folder'}: ${picked.length} files, ${skillCount} SKILL.md`} size={size} kind="file" data-testid="import-picked" />
            ) : null}
            {overTotal ? <ErrorLine live>That folder is {formatBytes(size)}; an import is capped at 25 MB in all.</ErrorLine> : null}
            {tooMany ? <ErrorLine live>That folder has {skillCount} skills; an import holds at most 500.</ErrorLine> : null}
          </Card>

          {expired ? (
            <Alert tone="warn" data-testid="import-expired">
              <AlertTitle>This report expired after 1 h</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                Run the import again.
                <Button size="sm" variant="outline" onClick={() => void check()} disabled={!!reason}>
                  Check the folder again
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <ErrorLine live data-testid="import-error">
              {error}
            </ErrorLine>
          ) : null}

          {report && !expired ? (
            <Card className="flex flex-col gap-3 p-4" data-testid="import-report">
              <Small>2 Dry run report</Small>
              <div className="flex flex-wrap gap-2" data-testid="import-counts">
                {(['new', 'update', 'unchanged', 'invalid', 'skipped'] as const).map((k) => (
                  <Badge key={k} tone={RESULT_TONE[k]} variant="outline" data-count={k}>
                    {RESULT_LABEL[k]} {report.report.counts[k] ?? 0}
                  </Badge>
                ))}
              </div>
              <DataTable
                columns={columns}
                data={rows}
                caption="What the import would do"
                getRowId={(r) => r.dir || r.slug}
                pageSize={50}
                emptyText="Nothing in the folder."
                toolbarEnd={
                  <Switch checked={updateChanged} onCheckedChange={setUpdateChanged} disabled={!!result} data-testid="import-update-changed">
                    Update skills that changed
                  </Switch>
                }
              />
              {!result ? (
                <Button size="sm" variant="primary" className="self-start" busy={committing} onClick={() => void commit()} data-testid="import-commit">
                  Commit
                </Button>
              ) : null}
            </Card>
          ) : null}

          {committing || result ? (
            <Card className="flex flex-col gap-3 p-4" data-testid="import-result-card">
              <Small>3 Commit</Small>
              {committing ? <Progress value={null} label="Importing" /> : null}
              {result ? (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="import-commit-counts">
                    <Stat label="Created" value={result.created} source="This import" data-testid="import-created" />
                    <Stat label="Updated" value={result.updated} source="This import" data-testid="import-updated" />
                    <Stat label="Unchanged" value={result.unchanged} source="This import" data-testid="import-unchanged" />
                    <Stat label="Skipped" value={result.skipped} source="This import" data-testid="import-skipped" />
                    <Stat label="Failed" value={result.failed.length} source="This import" data-testid="import-failed" />
                  </div>
                  {result.failed.map((f) => (
                    <ErrorLine key={f.slug}>
                      {f.slug}: {f.reason}
                    </ErrorLine>
                  ))}
                  <Button size="sm" variant="outline" className="self-start" render={<Link to="/skills" search={{ view: 'list' }} />}>
                    See the skills
                  </Button>
                </>
              ) : null}
            </Card>
          ) : null}
        </div>
      </PageBody>
    </Page>
  );
}
