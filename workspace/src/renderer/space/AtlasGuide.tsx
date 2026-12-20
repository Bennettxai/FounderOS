import { useEffect, useRef, useState } from 'react';
import { ArrowUp, X } from 'lucide-react';
import { CONDUCTOR_ID } from '../../shared/org';
import { GlassAgent } from './GlassAgent';
import type { MemoryLayout } from './memory-atlas';
import { askAtlas, type Destination } from './memory-query';

type Entry = {query:string; text:string; ids:string[]};
const action = 'glass-row rounded-input px-2 py-1.5 text-start text-g-ink hover:glass-row-hover focus-visible:glass-focus';

export function AtlasGuide({ open, graph, selected, go, close }: {
  open:boolean; graph:MemoryLayout; selected:string; go(target:Destination, inspect?:boolean):void; close():void;
}) {
  const [draft,setDraft]=useState('');
  const [log,setLog]=useState<Entry[]>([]);
  const list=useRef<HTMLDivElement>(null);
  const field=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if (open && list.current) list.current.scrollTop=list.current.scrollHeight;
  },[open,log]);
  if (!open) return null;
  const records=new Map(graph.nodes.map(n=>[n.id,n]));
  const submit=(query:string)=>{
    if (!query.trim()) return;
    const result=askAtlas(graph,query,selected);
    setLog(previous=>[...previous.slice(-19),{query,text:result.text,ids:result.items.map(n=>n.id)}]);
    if (result.target) go(result.target);
    setDraft('');
    field.current?.focus();
  };
  return <aside data-memory-chat aria-label="Conductor" className="glass-well flex max-h-[45%] shrink-0 flex-col gap-2 border-s border-g-line p-3 @[700px]/memory:max-h-none @[700px]/memory:w-[clamp(245px,27%,345px)]">
    <header className="flex items-center gap-2 text-body font-medium text-g-ink">
      <GlassAgent id={CONDUCTOR_ID} size={25}/>Conductor
      <button type="button" className={action+' ms-auto'} aria-label="Close Conductor" onClick={close}><X className="size-4"/></button>
    </header>
    <div role="log" ref={list} className="flex-1 space-y-3 overflow-auto [scrollbar-width:thin]">
      {!log.length && <p className="px-2">Ask about a workspace, find a file, or trace an agent’s tools. Results come from this map.</p>}
      {log.map(({query,text,ids},i)=><div key={i} className="space-y-1 break-words">
        <p className="glass-row rounded-input bg-g-card-2 px-2 py-1.5 text-g-ink">{query}</p>
        <p className="px-2 py-1">{text}</p>
        {ids.map(id=>{
          const n=records.get(id);
          return n && <button type="button" key={id} className={action+' block w-full truncate'}
            onClick={()=>go({workspace:n.workspace,folder:n.folder,id},true)}>
            {n.title}<span className="block truncate text-faint text-g-muted">{n.workspace} · {n.folder}</span>
          </button>;
        })}
      </div>)}
    </div>
    <div className="flex gap-1">
      <button type="button" data-chat-home className={action} onClick={()=>submit('Overview')}>Overview</button>
      {selected && <button type="button" className={action} onClick={()=>submit('Show connections')}>Connections</button>}
    </div>
    <form className="glass-convex flex items-center gap-2 rounded-nested px-2 py-1.5" onSubmit={e=>{e.preventDefault();submit(draft.trim());}}>
      <input autoFocus ref={field} aria-label="Message Conductor" placeholder="Ask about Memory" maxLength={500} value={draft}
        onChange={e=>setDraft(e.target.value)} className="min-w-0 flex-1 bg-transparent px-1 text-g-ink outline-none"/>
      <button className={action} type="submit" aria-label="Send to Conductor" disabled={!draft.trim()}><ArrowUp className="size-4"/></button>
    </form>
  </aside>;
}
