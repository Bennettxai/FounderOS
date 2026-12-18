/**
 * How code is coloured in a diff pane and a file pane: Paradev's "ember"
 * editor colours as a TextMate theme for @pierre/diffs, the CSS variables its
 * viewer reads, and the CSS injected into its shadow root so the file header
 * looks like Paradev's card header.
 *
 * Adapted from Paradev (MIT, see THIRD_PARTY_NOTICES.md):
 *   packages/shared/src/themes/built-in/ember.ts, editor-theme.ts  (colours)
 *   apps/desktop/src/renderer/screens/main/components/WorkspaceView/utils/
 *     code-theme/diff-theme.ts          (the role → TextMate scope table)
 *     code-theme/diff-viewer-style.ts   (the --diffs-* variables)
 *     code-theme/diff-render-options.ts (the header and separator CSS)
 * Paradev derives these from whichever theme is on; TERMINAL has one theme, so
 * the values are written out. No imports: plain data, read by tests.
 */

export const CODE_THEME_NAME = 'founderos-ember';

/** The editor colours of Paradev's ember theme. */
export const EMBER_EDITOR = {
  background: '#151110',
  foreground: '#eae8e6',
  gutterForeground: '#a8a5a3',
  activeLine: '#2a282780',
  selection: 'rgba(224, 120, 80, 0.25)',
  diffBuffer: '#1a1716',
  diffHover: '#2a2827',
  diffSeparator: '#2a2827',
  addition: '#98d1a8',
  deletion: '#e88888',
  modified: '#7ec0f5',
} as const;

const SYNTAX = {
  plainText: '#eae8e6',
  comment: '#a8a5a3',
  keyword: '#c678dd',
  string: '#7ec699',
  number: '#e5c07b',
  functionCall: '#61afef',
  typeName: '#56b6c2',
  className: '#e5c07b',
  constant: '#56b6c2',
  regexp: '#dc6b6b',
  tagName: '#dc6b6b',
  attributeName: '#e5c07b',
  invalid: '#e88888',
} as const;

type TokenColor = { scope: string[]; settings: { foreground?: string; fontStyle?: string } };

/** Paradev's role → TextMate scope table, with ember's colour for each role. */
export const EMBER_TOKEN_COLORS: TokenColor[] = [
  { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: SYNTAX.comment, fontStyle: 'italic' } },
  { scope: ['keyword', 'storage', 'storage.modifier'], settings: { foreground: SYNTAX.keyword } },
  { scope: ['keyword.operator'], settings: { foreground: SYNTAX.keyword } },
  { scope: ['string', 'string.template'], settings: { foreground: SYNTAX.string } },
  { scope: ['constant.numeric', 'number', 'constant.language'], settings: { foreground: SYNTAX.number } },
  { scope: ['entity.name.function', 'support.function', 'meta.function-call'], settings: { foreground: SYNTAX.functionCall } },
  { scope: ['variable', 'meta.definition.variable', 'identifier'], settings: { foreground: SYNTAX.plainText } },
  {
    scope: ['variable.other.property', 'variable.other.object.property', 'support.variable.property', 'meta.object-literal.key'],
    settings: { foreground: SYNTAX.plainText },
  },
  { scope: ['variable.parameter'], settings: { foreground: SYNTAX.plainText } },
  { scope: ['entity.name.type', 'support.type', 'storage.type'], settings: { foreground: SYNTAX.typeName } },
  { scope: ['entity.name.class', 'entity.other.inherited-class'], settings: { foreground: SYNTAX.className } },
  { scope: ['constant', 'support.constant'], settings: { foreground: SYNTAX.constant } },
  { scope: ['string.regexp', 'constant.other.character-class.regexp'], settings: { foreground: SYNTAX.regexp } },
  { scope: ['entity.name.tag', 'punctuation.definition.tag', 'support.class.component'], settings: { foreground: SYNTAX.tagName } },
  { scope: ['entity.other.attribute-name'], settings: { foreground: SYNTAX.attributeName } },
  { scope: ['punctuation.separator', 'punctuation.terminator', 'punctuation.accessor', 'meta.brace'], settings: { foreground: SYNTAX.plainText } },
  { scope: ['markup.heading', 'entity.name.section'], settings: { foreground: SYNTAX.keyword, fontStyle: 'bold' } },
  { scope: ['markup.underline.link', 'string.other.link'], settings: { foreground: SYNTAX.functionCall, fontStyle: 'underline' } },
  { scope: ['invalid', 'invalid.illegal'], settings: { foreground: SYNTAX.invalid } },
  { scope: ['markup.bold'], settings: { fontStyle: 'bold' } },
  { scope: ['markup.italic'], settings: { fontStyle: 'italic' } },
];

/** The TextMate theme handed to the highlighter. */
export const EMBER_TEXTMATE_THEME = {
  name: CODE_THEME_NAME,
  type: 'dark' as const,
  fg: EMBER_EDITOR.foreground,
  bg: EMBER_EDITOR.background,
  colors: {
    'editor.background': EMBER_EDITOR.background,
    'editor.foreground': EMBER_EDITOR.foreground,
    'editorLineNumber.foreground': EMBER_EDITOR.gutterForeground,
    'editorLineNumber.activeForeground': EMBER_EDITOR.foreground,
    'editor.selectionBackground': EMBER_EDITOR.selection,
    'editor.lineHighlightBackground': EMBER_EDITOR.activeLine,
  },
  settings: [{ settings: { foreground: EMBER_EDITOR.foreground, background: EMBER_EDITOR.background } }, ...EMBER_TOKEN_COLORS],
  tokenColors: EMBER_TOKEN_COLORS,
};

export const CODE_FONT_SIZE = 13;
/** Paradev's: the font size times 1.5, rounded. */
export const CODE_LINE_HEIGHT = Math.round(CODE_FONT_SIZE * 1.5);

/** The variables the viewer's stylesheet reads, set on its host element. */
export const CODE_VIEWER_STYLE: Record<string, string> = {
  '--diffs-font-family': 'ui-monospace, Menlo, Consolas, "Liberation Mono", monospace',
  '--diffs-font-size': `${CODE_FONT_SIZE}px`,
  '--diffs-line-height': `${CODE_LINE_HEIGHT}px`,
  '--diffs-bg-buffer-override': EMBER_EDITOR.diffBuffer,
  '--diffs-bg-hover-override': EMBER_EDITOR.diffHover,
  '--diffs-bg-context-override': EMBER_EDITOR.background,
  '--diffs-bg-separator-override': EMBER_EDITOR.diffSeparator,
  '--diffs-fg-number-override': EMBER_EDITOR.gutterForeground,
  '--diffs-addition-color-override': EMBER_EDITOR.addition,
  '--diffs-deletion-color-override': EMBER_EDITOR.deletion,
  '--diffs-modified-color-override': EMBER_EDITOR.modified,
  '--diffs-selection-color-override': EMBER_EDITOR.selection,
  backgroundColor: 'var(--background)',
  color: EMBER_EDITOR.foreground,
};

/** Shared by both panes: text can be selected, the surface sits on the pane's background. */
const BASE_CSS = `
* { user-select: text; -webkit-user-select: text; }
[data-diff], [data-file] {
  --diffs-light-bg: var(--background) !important;
  --diffs-dark-bg: var(--background) !important;
}
`;

/** A file pane has no header of its own inside the viewer. */
export const FILE_UNSAFE_CSS = BASE_CSS;

/**
 * A diff pane: Paradev's card header (32px, the file name then its folder,
 * the counts at the right in its green and red) and its flat separators.
 */
export const DIFF_UNSAFE_CSS = `${BASE_CSS}
[data-diffs-header='default'] {
  container-type: inline-size;
  container-name: diff-header;
  position: sticky;
  top: 0;
  z-index: 2;
  min-height: 32px;
  height: 32px;
  justify-content: space-between;
  padding-left: 8px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--muted) 40%, var(--background)) !important;
}
[data-diffs-header='default'] [data-header-content] { flex: 0 1 auto; min-width: 0; }
[data-diffs-header='default'] [data-metadata] { flex-shrink: 0; }
[data-diffs-header='default'] [data-change-icon] { display: none; }
[data-diffs-header='default'] [data-title] { display: none; }
slot[name='header-filename-suffix']::slotted(*) { min-width: 0; overflow: hidden; }
[data-metadata] slot[name='header-metadata']::slotted(*) { order: -1; }
[data-additions-count], [data-deletions-count] {
  font-family: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
[data-additions-count] { color: #34d399; }
[data-deletions-count] { color: #f87171; }
[data-separator^='line-info'] [data-separator-wrapper],
[data-separator^='line-info'] [data-separator-content],
[data-expand-up], [data-expand-down], [data-expand-both] {
  border-radius: 0 !important;
  margin-inline: 0 !important;
}
[data-separator^='line-info'] [data-separator-content] { padding-inline: 8px !important; }
`;
