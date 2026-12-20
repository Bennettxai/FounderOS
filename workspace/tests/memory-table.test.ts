import { expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OptimalWorkspace } from '../src/shared/optimal-map';
import { graphLayout } from '../src/renderer/space/agent-map';
import { atlasCamera, atlasLabels, projectPoint, orbitBy, atlasZoom, atlasPan, anchorLabels } from '../src/renderer/space/memory-atlas';
import { MemoryGraph } from '../src/renderer/space/MemoryGraph';
import { directoryMap, askAtlas } from '../src/renderer/space/memory-query';

vi.mock('../src/renderer/api', () => ({ founderos:{}, isMac:true }));
const sources:OptimalWorkspace[] = [1351,377,97,20,17,13,7,6,5].map((total,i)=>({
  name:'Space '+i, total, nodes:Array.from({length:total},(_,n)=>({id:i+'-'+n, title:'Record '+i+' '+n,folder:'Topic '+n%4})),edges:[],
}));
const org:OptimalWorkspace = {source:'organization',name:'Directory',total:6,nodes:[
  {id:'team',kind:'team',folder:'Teams',title:'Editorial'},
  {id:'task',kind:'task',folder:'Tasks',title:'Review draft'},
  {id:'writer',kind:'agent',agentId:'scribe',folder:'Agents',title:'Editor'},
  {id:'hub',kind:'agent',agentId:'conductor',folder:'Agents',title:'Conductor'},
  {id:'mail',kind:'tool',folder:'Tools',title:'Mailbox'},
  {id:'other',kind:'tool',folder:'Tools',title:'Calendar'},
],edges:[
  {source:'writer',target:'team',kind:'member'}, {source:'team',target:'task',kind:'sop'},
  {source:'task',target:'writer',kind:'does'}, {source:'writer',target:'mail',kind:'uses'},
  {source:'writer',target:'hub',kind:'reports'},
]};

test('a skewed organization has populated sectors all around the table without filling in unknown data',()=>{
  const graph=graphLayout(sources);
  const bins=Array<number>(12).fill(0);
  for (const n of graph.nodes) {
    const x=n.x-540, y=(n.y-320)*510/290;
    expect(Math.hypot(x,y)).toBeGreaterThan(85);
    expect(Math.hypot(x,y)).toBeLessThan(503);
    const i=Math.floor(6*Math.atan2(y,x)/Math.PI+12)%12;
    bins[i]=bins[i]!+1;
  }
  expect(Math.min(...bins)).toBeGreaterThan(15);
  expect(graph.nodes).toHaveLength(sources.reduce((n,w)=>n+w.total,0));
  expect(graph.edges).toHaveLength(0);
});

test.each([1, 5, 24, 110])('Conductor leaves all %i notes reachable in a single-topic overview', total => {
  const nodes = Array.from({ length:total }, (_,i)=>({ id:String(i), title:'Work '+i, folder:'Notes' }));
  const graph = graphLayout([{name:'Workspace',total,nodes,edges:[]}]);
  const center = projectPoint(atlasCamera,atlasCamera);
  for (const n of graph.nodes) {
    const p = projectPoint(n,atlasCamera);
    expect(Math.hypot(p.x-center.x,p.y-center.y)).toBeGreaterThan(58);
  }
});

test('orbit stops at the rim and above ground, zoom sticks to the cursor, and captions stay anchored',()=>{
  const graph=graphLayout(sources);
  const v=orbitBy(atlasCamera,320,-1e5);
  expect(v.pitch).toBe(5);
  expect(orbitBy(v,40,1e5).pitch).toBe(90);
  const p={x:580,y:300};
  const cursor=projectPoint(p,v);
  const zoom=atlasZoom(v,2,cursor);
  expect(projectPoint(p,zoom).x).toBeCloseTo(cursor.x);
  expect(projectPoint(p,zoom).y).toBeCloseTo(cursor.y);
  const limit=atlasPan(v,cursor,{x:1e6,y:1e6});
  expect(Math.hypot(limit.x-540,(limit.y-320)*510/290)).toBeLessThan(515);
  const before=atlasLabels(graph,atlasCamera);
  expect(before.length).toBeGreaterThanOrEqual(9);
  const after=anchorLabels(before,orbitBy(atlasCamera,3,0));
  expect(after).toHaveLength(before.length);
  for (const [i,a] of after.entries()) {
    expect(a.text).toBe(before[i]!.text);
    expect(Math.hypot(a.x-before[i]!.x,a.y-before[i]!.y)).toBeLessThan(7);
  }
});

test('the hub and directory use the same identities, records and connections as Agents',()=>{
  const groups=directoryMap([org,...sources]);
  const graph=graphLayout(groups);
  expect(graph.edges).toHaveLength(5);
  expect(graph.nodes.filter(n=>n.folder==='Editorial')).toHaveLength(4);
  expect(graph.nodes.find(n=>n.id==='other')?.folder).toBe('Tools');
  expect(graph.nodes.find(n=>n.id==='hub')).toMatchObject({x:540,y:320});
  const html=renderToStaticMarkup(createElement(MemoryGraph,{workspaces:[org,...sources]}));
  for (const attr of ['data-memory-conductor','data-glass-agent="scribe"','data-memory-folder="Editorial"','data-memory-relation="uses"'])
    expect(html.includes(attr),attr).toBe(true);
  expect(html.includes('memory-sky')).toBe(false);
  expect(html.includes('data-memory-mode="scatter"')).toBe(false);
  expect(html.includes('Drag to pan')).toBe(true);
  expect(html.includes('Shift-drag to orbit')).toBe(true);
});

test('Conductor finds real records, follows actual links and does not move on ambiguous or unknown requests',()=>{
  const graph=graphLayout(directoryMap([org,...sources]));
  expect(askAtlas(graph,'Show me Space 3').target).toEqual({workspace:'Space 3'});
  expect(askAtlas(graph,'Go to Editorial').target?.folder).toBe('Editorial');
  const tools=askAtlas(graph,'Which tools does Editor use?');
  expect(tools.items.map(n=>n.title)).toEqual(['Mailbox']);
  expect(tools.target?.id).toBe('writer');
  expect(askAtlas(graph,'Show connections','writer').items).toHaveLength(4);
  expect(askAtlas(graph,'Overview').target).toEqual({workspace:''});
  expect(askAtlas(graph,'Find Record').target).toBeUndefined();
  expect(askAtlas(graph,'Find Nobody').items).toEqual([]);
});
