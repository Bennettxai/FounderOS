import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { graphLayout } from '../src/renderer/space/agent-map';
import { inFolder, kindName, MemoryList } from '../src/renderer/space/MemoryData';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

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

function list(workspace = '', path: string[] = [], results = false) {
  const scope = nodes.filter(n => (!workspace || n.workspace === workspace) && inFolder(n, path));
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

test('nested folders are inferred from relative paths even without indexed folder nodes', () => {
  const html = list('Library', ['Records']);
  expect(html).toContain('data-memory-home');
  expect(html).toContain('data-memory-folder="2026"');
  expect(html).toContain('data-memory-folder="2025"');
  expect(html).not.toContain('data-memory-row="b"');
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

test('search results and scatter selections show every matching row immediately', () => {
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
