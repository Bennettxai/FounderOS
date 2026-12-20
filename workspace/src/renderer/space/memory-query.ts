import type { OptimalWorkspace } from '../../shared/optimal-map';
import type { MemoryItem, MemoryLayout } from './memory-atlas';

// The directory is a view of the existing workspace. Shared tools keep all their links.
export function directoryMap(sources: OptimalWorkspace[]): OptimalWorkspace[] {
  return sources.flatMap(w=>{
    if (w.source!=='organization') return [w];
    const team = new Map(w.nodes.filter(n=>n.kind==='team').map(n=>[n.id,n.title]));
    for (const e of w.edges) {
      if (e.kind==='member' && team.has(e.target)) team.set(e.source,team.get(e.target)!);
      if (e.kind==='sop' && team.has(e.source)) team.set(e.target,team.get(e.source)!);
    }
    // Keep workers with no department in their original folder, including a roster with no teams.
    for (const n of w.nodes)
      if ((n.kind==='agent' || n.agentId) && !team.has(n.id)) team.set(n.id,n.folder);
    if (!team.size) return [w];
    for (const e of w.edges)
      if (e.kind==='uses' && team.has(e.source) && !team.has(e.target)) team.set(e.target,team.get(e.source)!);
    const roster = w.nodes.filter(n=>team.has(n.id));
    const members = new Set(roster.map(n=>n.id));
    const rest = w.nodes.filter(n=>!members.has(n.id));
    const name = sources.some(s=>s.name==='Agents' && (s!==w || rest.length>0)) ? w.name+' · Agents' : 'Agents';
    return [
      {...w,name,nodes:roster.map(n=>({...n,folder:team.get(n.id) ?? n.folder})),
        total:roster.length,edges:w.edges.filter(e=>members.has(e.source))},
      ...(rest.length ? [{...w,nodes:rest,total:w.total-roster.length,edges:w.edges.filter(e=>!members.has(e.source))}] : []),
    ];
  });
}

export type Destination = {workspace:string;folder?:string;id?:string;local?:boolean};
type Answer = {text:string; target?:Destination; items:MemoryItem[]};
const normalize = (value:string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

// Local read-only navigation. No file content, tool execution or workspace export.
export function askAtlas(graph:MemoryLayout,input:string,selected=''):Answer {
  const q = normalize(input);
  const term = q.replace(/^(?:please )?(?:take me to|go to|open|show me|show|find|focus on|where is) (?:the )?/,'');
  const {nodes,edges} = graph;
  if (/^(overview|home|all workspaces|back to overview|full map)$/.test(term)) {
    return {text:nodes.length+' items · '+edges.length+' links',target:{workspace:''},items:[]};
  }
  const group = nodes.find(n=>normalize(n.workspace)===term);
  const folder = group ? undefined : nodes.find(n=>n.kind==='team' && normalize(n.title)===term.replace(/ department$/,'')) ??
    nodes.find(n=>normalize(n.folder)===term);
  if (group || folder) {
    const workspace=(group ?? folder)!.workspace;
    const rows=nodes.filter(n=>n.workspace===workspace && (!folder || n.folder===folder.folder));
    if (!folder || !nodes.some(n=>n.workspace!==workspace && n.folder===folder.folder)) {
      const target:Destination = folder ? {workspace,folder:folder.folder} : {workspace};
      return {target,text:(target.folder||workspace)+' · '+rows.length+' items',
        items:rows.sort((a,b)=>b.degree-a.degree).slice(0,6)};
    }
  }
  const related = /\b(link|links|connections|connected|related|backlinks|reports|tools)\b/.test(term);
  const exact = nodes.filter(n=>normalize(n.title)===term);
  const mentioned = exact.length ? exact : nodes.filter(n=>{
    const title=normalize(n.title);
    return title.length>=3 && (' '+q+' ').includes(' '+title+' ');
  }).sort((a,b)=>b.title.length-a.title.length);
  const hits = mentioned.length ? mentioned : term ? nodes.filter(n=>normalize(n.title).includes(term)) : [];
  const current = selected && related && !hits.length ? nodes.find(n=>n.id===selected) : undefined;
  const node = current ?? (hits.length===1 || (!exact.length && mentioned.length>1 && mentioned[0]!.title.length>mentioned[1]!.title.length) ? hits[0] : undefined);
  if (!node) return {text:hits.length ? 'Choose a match to open it.' : 'No match in the current map. Try a workspace or record name.',items:hits.slice(0,8)};
  const links = edges.filter(e=>e.source===node || e.target===node);
  const tools = /\btools\b/.test(term);
  const items = [...new Set(links.map(e=>e.source===node ? e.target : e.source))].filter(n=>!tools || n.kind==='tool');
  return {target:{workspace:node.workspace,folder:node.folder,id:node.id,local:related},
    text:node.title+' · '+node.folder+' · '+items.length+(tools?' linked tools':' connections'),items:items.slice(0,12)};
}
