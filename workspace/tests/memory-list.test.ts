import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { graphLayout } from '../src/renderer/space/agent-map';
import { inFolder, kindName, MemoryList } from '../src/renderer/space/MemoryData';

const {nodes} = graphLayout([
  { name: 'Library', source: 'company', total: 6, edges: [], nodes: [
    { id: 'a', title: 'Records', folder: 'Records', path: 'Records', kind: 'folder' },
    { id: 'b', title: 'Costs', folder: 'Records', path: 'Records/2026/Costs.XLSX', kind: 'document' },
    { id: 'c', title: 'Notes', folder: 'Records', path: 'Records/2026/Notes.md', kind: 'markdown' },
    { id: 'd', title: 'Year end', folder: 'Records', path: 'Records/2025/Year end.pdf', kind: 'document' },
    { id: 'e', title: 'Readme', folder: 'Library', path: 'Readme.md', kind: 'markdown' },
    { id: 'f', title: 'Empty', folder: 'Empty', path: 'Empty', kind: 'folder' },
  ] },
  { name: 'Directory', source: 'organization', total: 2, edges: [], nodes: [
    { id: 'g', title: 'Robin', folder: 'People', path: 'internal/staff/robin.md', kind: 'person' },
    { id: 'h', title: 'Support', folder: 'Teams', kind: 'team' },
  ] },
  { name: 'Code', source: 'repository', total: 1, edges: [], nodes: [
    { id: 'i', title: 'main', folder: 'Local branches', path: 'refs/heads/main', kind: 'branch' },
  ] },
]);

function list(workspace = '', path: string[] = [], results = false, items = nodes) {
  const scope = items.filter(n => (!workspace || n.workspace === workspace) && inFolder(n, path));
  const library = {workspace, path, scope, results, kind: '', tableKey: '', open() {}, changeKind() {}};
  return renderToStaticMarkup(createElement(MemoryList, { nodes: scope, library, pick() {}, hover() {} }));
}

test('List starts with knowledge bases and offers a flat view and spreadsheet shortcut', () => {
  const html = list();
  expect(html.match(/data-memory-base=/g)).toHaveLength(3);
  expect(html).toContain('data-memory-base="Library"');
  expect(html).toContain('data-memory-all');
  expect(html).toContain('data-memory-kind="Spreadsheet"');
  expect(html).not.toContain('data-memory-row=');
});

test('a knowledge base shows immediate folders, including empty ones, and root files', () => {
  const html = list('Library');
  expect(html).toContain('data-memory-folder="Records"');
  expect(html).toContain('data-memory-folder="Empty"');
  expect(html).toContain('data-memory-row="e"');
  expect(html).not.toContain('data-memory-row="b"');
  expect(html).not.toContain('data-memory-folder="2026"');
});

test('folder counts describe contents and do not include the folder record itself', () => {
  const html = list('Library');
  expect(html).toContain('aria-label="Open Empty, 0 folders, 0 items"');
  expect(html).toContain('aria-label="Open Records, 2 folders, 3 items"');
  const empty = list('Library', ['Empty']);
  expect(empty).toContain('This folder is empty');
  expect(empty).not.toContain('data-memory-row="f"');
  expect(empty).toContain('data-memory-all');
});

test('the top-level directory identifies which sources supplied each knowledge base', () => {
  const html = list();
  expect(html).toContain('Organization');
  expect(html).toContain('Repository');
});

test('each folder tile presents its own source and content counts without counting folder records as files', () => {
  const home = list();
  const base = home.split('data-memory-base="Library"')[1]!.split('</button>')[0]!;
  expect(base).toContain('Open Library, 2 folders, 4 items');
  expect(base).toContain('Company');
  expect(base).toContain('2 folders · 4 items');
  const records = list('Library').split('data-memory-folder="Records"')[1]!.split('</button>')[0]!;
  expect(records).toContain('2 folders · 3 items');
  expect(records).toContain('Company');
  expect(records).toContain('Library/Records');
});

test('a directory named like its workspace never takes the root file or the workspace record with it', () => {
  const root = nodes.find(n => n.id === 'e')!;
  const items = [root, { ...root, id: 'base', kind: 'workspace' as const, title: 'Library', path: undefined },
    { ...root, id: 'child', path: 'Library/Subfolder/Readme.md' }];
  const home = list('Library', [], false, items);
  expect(home).toContain('data-memory-row="e"');
  expect(home).not.toContain('data-memory-row="base"');
  expect(home).toContain('data-memory-folder="Library"');
  const child = list('Library', ['Library'], false, items);
  expect(child).toContain('data-memory-folder="Subfolder"');
  expect(child).not.toContain('data-memory-row=');
  const file = list('Library', ['Library', 'Subfolder'], false, items);
  expect(file).toContain('data-memory-row="child"');
  expect(file).toContain('Library/Subfolder/Readme.md');
});

test('folder buttons precede sorted file rows and share the same page limit', () => {
  const root = nodes.find(n => n.id === 'e')!;
  const files = Array.from({ length: 79 }, (_, i) => ({ ...root, id: 'note-' + (79 - i), path: 'Note ' + (79 - i) + '.md' }));
  const html = list('Library', [], false, [...nodes.filter(n => n.kind === 'folder'), ...files]);
  expect([...html.matchAll(/data-memory-folder="([^"]+)"/g)].map(m => m[1])).toEqual(['Empty', 'Records']);
  expect(html.indexOf('data-memory-folder="Records"')).toBeLessThan(html.indexOf('data-memory-sort="Name"'));
  const rows = [...html.matchAll(/data-memory-row="([^"]+)"/g)];
  expect(rows).toHaveLength(78);
  expect(rows[0]![1]).toBe('note-1');
  expect(rows.at(-1)![1]).toBe('note-78');
  expect(html).toContain('aria-label="Next page"');
});

test('nested folders are inferred from relative paths even without indexed folder nodes', () => {
  const html = list('Library', ['Records']);
  expect(html).toContain('data-memory-home');
  expect(html).toContain('data-memory-folder="2026"');
  expect(html).toContain('data-memory-folder="2025"');
  expect(html).not.toContain('data-memory-row="b"');
});

test('a filename by itself preserves the reported folder and stays out of the workspace root', () => {
  const records = [{ ...nodes.find(n => n.id === 'c')!, path: 'Notes.md' }];
  const home = list('Library', [], false, records);
  expect(home).toContain('data-memory-folder="Records"');
  expect(home).not.toContain('data-memory-row=');
  expect(list('Library', ['Records'], false, records)).toContain('data-memory-row="c"');
});

test('opening a subfolder narrows the shared scope without leaking sibling documents or parent records', () => {
  const html = list('Library', ['Records','2026']);
  expect(html).toContain('data-memory-row="b"');
  expect(html).toContain('data-memory-row="c"');
  expect(html).not.toContain('data-memory-row="d"');
  expect(html).not.toContain('data-memory-row="a"');
  expect(html).not.toContain('data-memory-kind="Document"');
});

test('directory records and git branches use their topics instead of internal paths', () => {
  const directory = list('Directory');
  expect(directory).toContain('data-memory-folder="People"');
  expect(directory).toContain('data-memory-folder="Teams"');
  expect(directory).not.toContain('data-memory-folder="internal"');
  expect(list('Code')).toContain('data-memory-folder="Local branches"');
});

test('search results show every matching row immediately', () => {
  const html = list('', [], true);
  expect(html.match(/data-memory-row=/g)).toHaveLength(9);
  expect(html).not.toContain('data-memory-base=');
});

test('spreadsheet views include exported, cloud and native files, excluding folders and lookalikes', () => {
  const cost = nodes.find(n => n.id === 'b')!;
  for (const ext of ['tsv', 'CSV', 'xls', 'xlsx', 'ods', 'numbers', 'gsheet']) {
    expect(kindName({...cost, path: 'Tables/A.' + ext})).toBe('Spreadsheet');
  }
  expect(kindName({...cost, path: 'Costs.tsv', kind: 'file'})).toBe('Spreadsheet');
  expect(kindName({...cost, kind: 'folder'})).toBe('Folder');
  expect(kindName({...cost, path: 'Costs.xlsx.pdf'})).toBe('Document');
});
