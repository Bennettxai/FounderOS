import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import type { HardwareReading, Workload } from '../src/shared/hardware';
import { HardwareDetails, HardwarePanel, readTargets, workloadRows } from '../src/renderer/shell/HardwarePanel';

vi.mock('../src/renderer/api', () => ({ founderos: {} }));

const work = (name: string, cpu: number | null, gpu: number | null, memory: number, pid: number): Workload => ({
  name, cpu, gpu, memory, kind: 'process', processes: [{ name: 'render', cpu, gpu, memory, pid }],
});
const jobs: Workload[] = [
  work('RenderFarm', 10, 99, 1024 ** 3, 5),
  { ...work('Art', 2, null, 2 * 1024 ** 3, 8), kind: 'workspace', project: 'Game' },
  work('Backup', null, 1, 1024, 41),
];
const reading: HardwareReading = {
  model: 'Apple M4 Pro', host: 'mini', at: 1800000000000, uptime: 5000, cpu: 22, cores: [70, 10, 5, 3],
  gpus: [{ name: 'Apple GPU', busy: 82, cores: 16, tiler: 5, renderer: 82 }],
  memory: { total: 24 * 1024 ** 3, used: 12 * 1024 ** 3, compressed: 0, wired: 1024 ** 3 }, workloads: jobs,
};

test('Machine resources is live and usable without waiting for the token request', () => {
  const html = renderToStaticMarkup(createElement(HardwarePanel));
  expect(html).toContain('data-usage-machine');
  expect(html).toContain('This Mac');
  expect(html).toContain('Add hardware');
  expect(html).toContain('Pause');
});

test('hardware displays real per-core values, GPU counter scope and resident-memory workload breakdowns', () => {
  const html = renderToStaticMarkup(createElement(HardwareDetails, { reading }));
  expect(html.match(/data-cpu-core=/g)).toHaveLength(4);
  expect(html).toContain('width:82%;background-color:var(--dashboard-blue)');
  for (const value of ['Apple M4 Pro', '70%', '16 cores', '82%', '24 GB', 'Resident', 'GPU share', 'RenderFarm', 'Game', 'Art']) {
    expect(html).toContain(value);
  }
  expect(html).not.toMatch(/Infinity|NaN|undefined/);
  const missing = renderToStaticMarkup(createElement(HardwareDetails, { reading: { ...reading, gpus: [], cpu: null } }));
  expect(missing).toContain('GPU counters unavailable');
  expect(missing).not.toMatch(/Infinity|NaN|undefined/);
});

test('sort, workspace filter, and case-insensitive process and PID search never reorder the raw sample', () => {
  const rows = (metric: 'cpu' | 'gpu' | 'memory', query = '', session = false, descending = true) =>
    workloadRows(jobs, { metric, query, session, descending }).map(w => w.name);
  expect(rows('cpu')).toEqual(['RenderFarm','Art','Backup']);
  expect(rows('gpu')).toEqual(['RenderFarm','Backup','Art']);
  expect(rows('memory')).toEqual(['Art','RenderFarm','Backup']);
  expect(rows('cpu','',false,false)).toEqual(['Art','RenderFarm','Backup']);
  expect(rows('cpu','',true)).toEqual(['Art']);
  expect(rows('cpu','gAmE')).toEqual(['Art']);
  expect(rows('cpu','41')).toEqual(['Backup']);
  expect(rows('cpu','render')).toHaveLength(3);
  expect(jobs[0]?.name).toBe('RenderFarm');
});

test('hardware remembers the explicit list, respects removal of the board, and rejects invalid persisted entries', () => {
  expect(readTargets(null,'mini')).toEqual(['mini']);
  expect(readTargets('[]','mini')).toEqual([]);
  expect(readTargets('bad',null)).toEqual([]);
  expect(readTargets('["mini","mini","me@studio.local","-oBAD","x;id",null,"foo/bar"]',null)).toEqual(['mini','me@studio.local']);
});
