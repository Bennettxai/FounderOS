'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

type Monaco = typeof import('monaco-editor/esm/vs/editor/editor.api.js');
type Editor = import('monaco-editor/esm/vs/editor/editor.api.js').editor.IStandaloneCodeEditor;

export type CodeEditorProps = {
  /** The text (controlled). */
  value: string;
  onChange?: (value: string) => void;
  /** The file's name: it sets the language (by extension) and the header. */
  fileName: string;
  /** Force a language id instead of the one the file name implies. */
  language?: string;
  readOnly?: boolean;
  /** The last saved text: when value differs, the editor is dirty (a dot in the header, `onDirtyChange`). */
  savedValue?: string;
  onDirtyChange?: (dirty: boolean) => void;
  /** ⌘S (Ctrl S): save. */
  onSave?: (value: string) => void;
  height?: number | string;
  /** Accessible name; default the file name. */
  label?: string;
  className?: string;
};

/** Extension to Monaco language id, for the languages loaded here. */
const EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'javascript', jsonc: 'javascript',
  py: 'python', go: 'go', rs: 'rust', rb: 'ruby', java: 'java', kt: 'kotlin', swift: 'swift', c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', cs: 'csharp', php: 'php', lua: 'lua',
  md: 'markdown', mdx: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', env: 'ini', sh: 'shell', bash: 'shell', zsh: 'shell',
  css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', xml: 'xml', svg: 'xml', sql: 'sql', graphql: 'graphql', gql: 'graphql',
};
const NAMES: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'shell' };

/** The language a file name implies: by its whole name (Dockerfile), then its extension; plaintext otherwise. */
export function languageFor(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (NAMES[base]) return NAMES[base];
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  return EXT[ext] ?? 'plaintext';
}

let monacoP: Promise<Monaco> | null = null;
/** Monaco, loaded once on first mount: the editor core and the syntax colouring of the languages above, with no
 * language services, so only the base worker is needed. Nothing loads from a CDN. */
function loadMonaco(): Promise<Monaco> {
  if (!monacoP) {
    monacoP = (async () => {
      const g = self as unknown as { MonacoEnvironment?: { getWorker: (id: string, label: string) => Worker } };
      g.MonacoEnvironment ??= {
        getWorker: () => new Worker(new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url), { type: 'module' }),
      };
      const monaco = await import('monaco-editor/esm/vs/editor/editor.api.js');
      await Promise.all([
        import('monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/python/python.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/go/go.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/rust/rust.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/css/css.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/scss/scss.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/less/less.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/html/html.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/ruby/ruby.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/java/java.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/swift/swift.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/php/php.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/lua/lua.contribution.js'),
        import('monaco-editor/esm/vs/basic-languages/graphql/graphql.contribution.js'),
      ]);
      return monaco;
    })();
  }
  return monacoP;
}

/** Read a token as #rrggbb(aa), which is what Monaco's theme colours take. */
function hex(el: HTMLElement, value: string): string {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  probe.style.color = value;
  el.appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1];
  const scale = c.startsWith('color(') ? 255 : 1;
  const [r, g, b] = m.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(255, v * scale))));
  const a = m[3] ?? 1;
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${a < 1 ? h(Math.round(a * 255)) : ''}`;
}

const THEME_ATTRS = ['data-ground', 'data-mode', 'data-accent', 'class', 'style'];

function defineTheme(monaco: Monaco, el: HTMLElement): string {
  const dark = document.documentElement.getAttribute('data-mode') !== 'light';
  const t = (v: string) => hex(el, v).replace('#', '');
  monaco.editor.defineTheme('founderos-glass', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: t('var(--g-muted)'), fontStyle: 'italic' },
      { token: 'keyword', foreground: t('var(--g-series-3)') },
      { token: 'string', foreground: t('var(--g-ok)') },
      { token: 'number', foreground: t('var(--g-warn)') },
      { token: 'type', foreground: t('var(--g-series-2)') },
      { token: 'tag', foreground: t('var(--g-series-1)') },
      { token: 'attribute.name', foreground: t('var(--g-series-2)') },
      { token: 'delimiter', foreground: t('var(--g-muted)') },
    ],
    colors: {
      'editor.background': hex(el, 'var(--gl-layer-well, var(--g-well))'),
      'editor.foreground': hex(el, 'var(--g-ink)'),
      'editorLineNumber.foreground': hex(el, 'var(--g-dim)'),
      'editorLineNumber.activeForeground': hex(el, 'var(--g-muted)'),
      'editorCursor.foreground': hex(el, 'var(--g-accent)'),
      'editor.selectionBackground': hex(el, 'color-mix(in srgb, var(--g-accent) 30%, transparent)'),
      'editor.lineHighlightBackground': hex(el, 'color-mix(in srgb, var(--g-ink) 5%, transparent)'),
      'editorWidget.background': hex(el, 'var(--gl-layer)'),
      'editorWidget.border': hex(el, 'var(--g-line)'),
      'scrollbarSlider.background': hex(el, 'color-mix(in srgb, var(--g-ink) 14%, transparent)'),
    },
  });
  return 'founderos-glass';
}

/**
 * CodeEditor (L-W13-2): Monaco in the kit's well, for files. Controlled `value` and `onChange`, the language from the
 * file name, read-only, ⌘S to save, and a dirty flag against `savedValue`. Its colours are tokens, rebuilt when the
 * ground, accent or mode changes. Monaco loads only when an editor mounts, so other routes pay nothing.
 */
function CodeEditor({ value, onChange, fileName, language, readOnly = false, savedValue, onDirtyChange, onSave, height = 420, label, className }: CodeEditorProps) {
  const host = React.useRef<HTMLDivElement>(null);
  const editor = React.useRef<Editor | null>(null);
  const monacoRef = React.useRef<Monaco | null>(null);
  const cb = React.useRef({ onChange, onSave });
  cb.current = { onChange, onSave };
  const [state, setState] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const lang = language ?? languageFor(fileName);
  const dirty = savedValue !== undefined && value !== savedValue;

  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  React.useEffect(() => {
    let disposed = false;
    let mo: MutationObserver | null = null;
    loadMonaco()
      .then((monaco) => {
        const el = host.current;
        if (disposed || !el) return;
        monacoRef.current = monaco;
        const theme = defineTheme(monaco, el);
        const ed = monaco.editor.create(el, {
          value,
          language: lang,
          readOnly,
          theme,
          automaticLayout: true,
          minimap: { enabled: false },
          fontFamily: getComputedStyle(el).getPropertyValue('--g-font-mono').trim() || 'ui-monospace, monospace',
          fontSize: 13,
          lineHeight: 20,
          scrollBeyondLastLine: false,
          renderLineHighlight: 'line',
          padding: { top: 10, bottom: 10 },
          ariaLabel: label ?? fileName,
        });
        editor.current = ed;
        ed.onDidChangeModelContent(() => {
          const v = ed.getValue();
          cb.current.onChange?.(v);
        });
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => cb.current.onSave?.(ed.getValue()));
        mo = new MutationObserver(() => monaco.editor.setTheme(defineTheme(monaco, el)));
        mo.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
        setState('ready');
      })
      .catch(() => !disposed && setState('error'));
    return () => {
      disposed = true;
      mo?.disconnect();
      editor.current?.getModel()?.dispose();
      editor.current?.dispose();
      editor.current = null;
    };
    // the editor is built once; value, language and read-only follow below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a value from outside (a reload, a revert) replaces the text without moving the undo stack for typing
  React.useEffect(() => {
    const ed = editor.current;
    if (ed && ed.getValue() !== value) ed.setValue(value);
  }, [value]);
  React.useEffect(() => {
    const ed = editor.current;
    const m = monacoRef.current;
    const model = ed?.getModel();
    if (m && model) m.editor.setModelLanguage(model, lang);
  }, [lang, state]);
  React.useEffect(() => {
    editor.current?.updateOptions({ readOnly });
  }, [readOnly]);

  return (
    <div data-slot="code-editor" data-state={state} data-dirty={dirty ? '' : undefined} className={cn('flex w-full flex-col overflow-hidden rounded-nested glass-well bg-[var(--gl-layer-well)]', className)}>
      <div className="flex items-center gap-2 border-b border-g-line px-3.5 py-2 text-faint text-g-muted">
        <span className="truncate font-mono text-g-ink">{fileName}</span>
        {dirty ? (
          <span data-slot="code-editor-dirty" className="inline-flex items-center gap-1">
            <span aria-hidden className="size-1.5 rounded-full bg-g-warn" />
            Unsaved
          </span>
        ) : null}
        {readOnly ? <span>Read only</span> : null}
        <span className="ms-auto">{lang === 'plaintext' ? 'Plain text' : lang}</span>
      </div>
      <div className="relative" style={{ height }}>
        <div ref={host} className="absolute inset-0" />
        {state !== 'ready' ? (
          <div role="status" className="absolute inset-0 flex items-center justify-center text-cap text-g-muted">
            {state === 'error' ? 'The editor could not load.' : 'Loading the editor'}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export { CodeEditor };
