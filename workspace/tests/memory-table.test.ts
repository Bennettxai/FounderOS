import { expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OptimalWorkspace } from '../src/shared/optimal-map';
import { graphLayout } from '../src/renderer/space/agent-map';
import { atlasCamera, atlasLabels, atlasSections, projectPoint, orbitBy, atlasZoom, atlasPan, anchorLabels,
  atlasHit, advanceOrbit, easeView } from '../src/renderer/space/memory-atlas';
import { MemoryGraph } from '../src/renderer/space/MemoryGraph';
import { MemoryViewport } from '../src/renderer/space/MemoryViewport';
import { AtlasGuide } from '../src/renderer/space/AtlasGuide';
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

test('automatic rotation makes a quarter turn in one minute and ignores suspended time', () => {
  let view=atlasCamera;
  for (let frame=0;frame<1800;frame++) view=advanceOrbit(view,1000/30);
  expect(view.yaw).toBeCloseTo(90);
  expect(view.pitch).toBe(27);
  expect(advanceOrbit(view,60_000).yaw).toBeLessThan(90.11);
  const position=projectPoint({x:660,y:320},view);
  expect(position.x).toBeCloseTo(540);
  expect(position.y).toBeGreaterThan(projectPoint(atlasCamera,view).y);
});

test('the rim stays centered above the controls from a shallow view through top down', () => {
  for (const pitch of [5,27,45,90]) {
    const top=projectPoint({x:540,y:30},{...atlasCamera,pitch}).y;
    const bottom=projectPoint({x:540,y:610},{...atlasCamera,pitch}).y;
    expect(top).toBeGreaterThanOrEqual(45);
    expect(bottom).toBeLessThan(566);
    expect((top+bottom)/2).toBeCloseTo(306);
  }
});

test('manual motion eases at the same rate on different displays, crosses north and comes to rest', () => {
  const start={...atlasCamera,yaw:179};
  const end={...atlasCamera,x:740,k:2,pitch:90,yaw:-179};
  let halfway=easeView(start,end,32);
  const twice=easeView(easeView(start,end,16),end,16);
  expect(easeView(start,end,-2)).toEqual(start);
  expect(halfway.x).toBeGreaterThan(540);
  expect(halfway.x).toBeLessThan(740);
  expect(halfway.k).toBeCloseTo(twice.k);
  expect(halfway.pitch).toBeCloseTo(twice.pitch!);
  expect(Math.abs(halfway.yaw!)).toBeGreaterThan(178);
  for(let i=0;i<90;i++) halfway=easeView(halfway,end,16);
  expect(halfway).toEqual(end);
});

test('a point turning away from the pointer stops lighting its workspace', () => {
  const graph=graphLayout(sources.slice(-2));
  const sections=atlasSections(graph.nodes);
  const node=sections[0]!.nodes[0]!;
  const hit=(yaw:number)=>atlasHit({x:540,y:135},new Map([[node,projectPoint({x:540,y:114},{...atlasCamera,yaw})]]),
    new Set([node]),sections);
  expect(hit(0).section).toBe(sections[0]);
  expect(hit(9)).toEqual({});
});

test('the overview offers a pause control only for a live map', () => {
  const render=(active:boolean)=>renderToStaticMarkup(createElement(MemoryGraph, {workspaces:[org],active}));
  expect(render(true).includes('aria-label="Pause automatic orbit"')).toBe(true);
  expect(render(false).includes('aria-label="Pause automatic orbit"')).toBe(false);
});

test('a section has a way back and a top down toggle, without unrelated motion controls', () => {
  const graph=graphLayout(sources.slice(-2));
  const html=renderToStaticMarkup(createElement(MemoryViewport,{
    graph, workspace:'Space 8', folder:'', local:false, matched:new Set(graph.nodes.filter(n=>n.workspace==='Space 8')),
    ask(){}, back(){}, hover(){}, pick(){}, choose(){},
  }));
  expect(html.includes('aria-label="Back one level"')).toBe(true);
  expect(html.includes('aria-label="View from above"')).toBe(true);
  expect(html.includes('aria-label="Pause automatic orbit"')).toBe(false);
});

test('the floating Memory dialog contains the original local guide and navigation controls', () => {
  const graph=graphLayout(directoryMap([org]));
  const render=(open:boolean)=>renderToStaticMarkup(createElement(AtlasGuide,{
    open,graph,selected:'writer',go(){},close(){},
  }));
  expect(render(false)).toBe('');
  const html=render(true);
  for (const marker of ['role="dialog"', 'aria-label="Memory conversation"', 'aria-label="Close Conductor"',
    'role="log"', 'aria-label="Message Conductor"', 'data-chat-home', 'Connections', 'aria-label="Send to Conductor"'])
    expect(html.includes(marker),marker).toBe(true);
});

test('blue guide markers follow only records present in the displayed map', () => {
  const graph=graphLayout(directoryMap([org]));
  const html=renderToStaticMarkup(createElement(MemoryViewport, {
    graph, workspace:'', folder:'', local:false, matched:new Set(graph.nodes), resultIds:['mail','writer','missing'],
    ask(){}, back(){}, hover(){}, pick(){}, choose(){},
  }));
  expect([...html.matchAll(/data-memory-match="([^"]+)"/g)].map(m=>m[1]).sort()).toEqual(['mail','writer']);
  expect(html.includes('var(--dashboard-blue)')).toBe(true);
});

test('a search on a dense overview names the actual matches before other labels', () => {
  const graph=graphLayout(sources);
  const note=graph.nodes.find(n=>n.id==='0-5')!;
  const positions=new Map(graph.nodes.map(n=>[n,projectPoint(n,atlasCamera)]));
  const hit=atlasHit(positions.get(note)!,positions,new Set([note]),atlasSections(graph.nodes));
  expect(hit.node?.id).toBe('0-5');
  const labels=atlasLabels(graph,atlasCamera,undefined,[],new Set([note]));
  expect(labels.filter(l=>l.nodeId).map(l=>l.nodeId)).toEqual(['0-5']);
  expect(labels.every(l=>l.workspace===note.workspace)).toBe(true);
  expect(atlasLabels(graph,atlasCamera,undefined,[],new Set())).toEqual([]);
  const html=renderToStaticMarkup(createElement(MemoryViewport,{
    graph, workspace:'', folder:'', local:false, matched:new Set([note]),
    ask(){}, back(){}, hover(){}, pick(){}, choose(){},
  }));
  expect(html).toMatch(/<canvas[^>]+color:var\(--dashboard-blue\)/);
  expect(html).toContain('aria-label="Open Record 0 5"');
});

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

test('the directory occupies one labeled Agents sector and leaves the rest of the graph filled in',()=>{
  const groups=directoryMap([org,...sources]);
  const graph=graphLayout(groups);
  expect(graph.edges).toHaveLength(5);
  expect(graph.nodes.filter(n=>n.folder==='Editorial')).toHaveLength(4);
  expect(graph.nodes.find(n=>n.id==='other')?.folder).toBe('Tools');
  expect(graph.nodes.find(n=>n.id==='hub')).toMatchObject({x:540,y:320});
  expect(graph.clusters.find(c=>c.name==='Agents')?.count).toBe(5);
  const inner = graph.nodes.filter(n=>n.origin!=='organization' && Math.hypot(n.x-540,(n.y-320)*510/290)<270);
  expect(inner.length).toBeGreaterThan(100);
  expect(atlasLabels(graph,atlasCamera).filter(l=>l.workspace==='Agents').map(l=>l.text)).toEqual(['Agents']);
  const html=renderToStaticMarkup(createElement(MemoryGraph,{workspaces:[org,...sources]}));
  for (const attr of ['data-memory-conductor','data-memory-workspace="Agents"','data-memory-ask'])
    expect(html.includes(attr),attr).toBe(true);
  expect([...html.matchAll(/data-glass-agent="([^"]+)"/g)].map(m=>m[1])).toEqual(['conductor']);
  expect(html.includes('data-memory-folder="Editorial"')).toBe(false);
  expect(html.includes('data-memory-relation')).toBe(false);
  expect(html.includes('memory-sky')).toBe(false);
  expect(html.includes('data-memory-mode="scatter"')).toBe(false);
  expect(html.includes('Drag to pan')).toBe(true);
  expect(html.includes('Shift-drag to orbit')).toBe(true);
});

test('opening the Agents sector exposes ordinary selectable points and their real links',()=>{
  const graph=graphLayout(directoryMap([org]));
  const section=atlasSections(graph.nodes).find(s=>s.workspace==='Agents')!;
  const html=renderToStaticMarkup(createElement(MemoryViewport, {
    graph, workspace:'Agents', folder:'', local:false, matched:new Set(section.nodes),
    ask(){}, back(){}, hover(){}, pick(){}, choose(){},
  }));
  expect(html.includes('data-memory-node="writer"')).toBe(true);
  expect(html.includes('aria-label="Editor · Agents"')).toBe(true);
  expect(html.includes('data-glass-agent')).toBe(false);
  expect(graph.nodes.find(n=>n.id==='writer')?.degree).toBe(4);
  expect(atlasLabels(graph,atlasCamera).filter(l=>l.workspace==='Agents').map(l=>l.text)).toEqual(['Agents']);
});

test('workers without a team have the same sector, even if no departments were returned',()=>{
  const workers:OptimalWorkspace = {...org, total:3, nodes:[
    {id:'a',kind:'agent',folder:'Agents',title:'Researcher'},
    {id:'b',kind:'agent',agentId:'designer',folder:'Agents',title:'Designer'},
    {id:'c',kind:'tool',folder:'Tools',title:'Sketch'},
  ],edges:[{source:'b',target:'c',kind:'uses'}]};
  const groups=directoryMap([workers]);
  const graph=graphLayout(groups);
  expect(graph.nodes.filter(n=>n.workspace==='Agents').map(n=>n.id)).toEqual(['a','b','c']);
  expect(atlasLabels(graph,atlasCamera).map(l=>l.text)).toEqual(['Agents']);
  expect(askAtlas(graph,'Which tools does Designer use?').items.map(n=>n.id)).toEqual(['c']);
});

test('an existing Agents directory keeps its name and every worker can be reached by keyboard',()=>{
  const workers:OptimalWorkspace={...org,name:'Agents',total:161,edges:[],nodes:Array.from({length:161},(_,i)=>({
    id:String(i),agentId:'worker-'+i,folder:'Agents',title:'Writer '+i,
  }))};
  const graph=graphLayout(directoryMap([workers]));
  expect(atlasLabels(graph,atlasCamera).map(l=>l.text)).toEqual(['Agents']);
  const html=renderToStaticMarkup(createElement(MemoryViewport, {
    graph, workspace:'Agents', folder:'', local:false, matched:new Set(graph.nodes),
    ask(){}, back(){}, hover(){}, pick(){}, choose(){},
  }));
  expect(html.match(/data-memory-node="/g)).toHaveLength(workers.total);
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
