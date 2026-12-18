/**
 * The code itself in a diff pane and a file pane, drawn by @pierre/diffs (the
 * library Paradev's own panes use): unified and split diffs, line numbers,
 * syntax highlighting, and the diff's file header.
 *
 * This module is the only one that imports the library, and it is loaded with
 * `import()` the first time a diff or a file pane is shown (DiffPane.tsx,
 * FilePane.tsx), so BUILD and APPS never pay for it.
 *
 * Highlighting runs on the page's own thread with Shiki's JavaScript regex
 * engine, the library's default: no worker pool is set up and the WebAssembly
 * engine is never asked for, so the renderer's Content-Security-Policy stays
 * as strict as it was (src/shared/csp.ts). The library styles its shadow root
 * with a constructed stylesheet.
 *
 * The header parts follow Paradev's (MIT, see THIRD_PARTY_NOTICES.md):
 * apps/desktop/src/renderer/screens/main/components/DiffFileCollapseButton and
 * DiffFileHeaderName.
 */
import { registerCustomTheme } from '@pierre/diffs';
import { File, MultiFileDiff, PatchDiff } from '@pierre/diffs/react';
import { cn } from '@superset/ui/utils';
import { ChevronRight } from 'lucide-react';
import { useMemo, type CSSProperties } from 'react';
import { CODE_THEME_NAME, CODE_VIEWER_STYLE, DIFF_UNSAFE_CSS, EMBER_TEXTMATE_THEME, FILE_UNSAFE_CSS } from './code-theme';
import type { DiffStyle } from './panel-prefs';
import { renameSourceLabel, splitPath } from './paths';
import type { DiffView } from './view-states';

registerCustomTheme(CODE_THEME_NAME, async () => EMBER_TEXTMATE_THEME as never);

/** Paradev's limits: past these a line, or a file, is drawn without colours instead of stalling. */
const TOKENIZE_MAX_LINE_LENGTH = 5000;
const TOKENIZE_MAX_LENGTH = 200_000;
const MAX_LINE_DIFF_LENGTH = 5000;

const VIEWER_STYLE = CODE_VIEWER_STYLE as CSSProperties;

function CollapseButton({ collapsed, onToggle }: { collapsed: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      aria-label={collapsed ? 'Expand file' : 'Collapse file'}
      className="flex size-4 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronRight className={cn('size-3 shrink-0 transition-transform', !collapsed && 'rotate-90')} strokeWidth={1.5} />
    </button>
  );
}

/** The file's name, then where it is (and, for a rename, what it was), trailing off dimmed. */
function HeaderName({ path, oldPath }: { path: string; oldPath: string | null }) {
  const { dir, name } = splitPath(path);
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs" data-diff-file-name="">
      {oldPath && oldPath !== path && (
        <>
          <span className="min-w-0 shrink truncate text-muted-foreground/70" title={oldPath}>
            {renameSourceLabel(path, oldPath)}
          </span>
          <span className="shrink-0 text-muted-foreground">→</span>
        </>
      )}
      <span className="shrink-0 text-foreground">{name}</span>
      {dir && (
        <span className="min-w-0 truncate text-muted-foreground/70" title={dir}>
          {dir}
        </span>
      )}
    </span>
  );
}

export type DiffSurfaceProps = {
  view: Extract<DiffView, { kind: 'diff' }>;
  diffStyle: DiffStyle;
  collapsed: boolean;
  onToggleCollapsed(): void;
};

export function DiffSurface({ view, diffStyle, collapsed, onToggleCollapsed }: DiffSurfaceProps) {
  const options = useMemo(
    () => ({
      diffStyle,
      collapsed,
      theme: CODE_THEME_NAME,
      themeType: 'dark' as const,
      overflow: 'wrap' as const,
      expandUnchanged: false,
      lineDiffType: 'word-alt' as const,
      maxLineDiffLength: MAX_LINE_DIFF_LENGTH,
      tokenizeMaxLineLength: TOKENIZE_MAX_LINE_LENGTH,
      tokenizeMaxLength: TOKENIZE_MAX_LENGTH,
      unsafeCSS: DIFF_UNSAFE_CSS,
    }),
    [diffStyle, collapsed],
  );
  const header = {
    renderHeaderPrefix: () => <CollapseButton collapsed={collapsed} onToggle={onToggleCollapsed} />,
    renderHeaderFilenameSuffix: () => <HeaderName path={view.path} oldPath={view.oldPath} />,
  };

  if (view.source === 'patch') {
    return <PatchDiff patch={view.patch} options={options} style={VIEWER_STYLE} disableWorkerPool {...header} />;
  }
  return (
    <MultiFileDiff
      oldFile={{ name: view.oldPath ?? view.path, contents: view.oldText }}
      newFile={{ name: view.path, contents: view.newText }}
      options={options}
      style={VIEWER_STYLE}
      disableWorkerPool
      {...header}
    />
  );
}

const FILE_OPTIONS = {
  theme: CODE_THEME_NAME,
  themeType: 'dark' as const,
  overflow: 'scroll' as const,
  disableFileHeader: true,
  tokenizeMaxLineLength: TOKENIZE_MAX_LINE_LENGTH,
  tokenizeMaxLength: TOKENIZE_MAX_LENGTH,
  unsafeCSS: FILE_UNSAFE_CSS,
};

export function FileSurface({ path, text }: { path: string; text: string }) {
  const file = useMemo(() => ({ name: path, contents: text }), [path, text]);
  return <File file={file} options={FILE_OPTIONS} style={VIEWER_STYLE} disableWorkerPool />;
}
