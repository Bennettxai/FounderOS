import { useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { ConductorBubble } from './ConductorBubble';
import type { MemoryLayout } from './memory-atlas';
import { askAtlas, type Destination } from './memory-query';

type Entry = {query:string; text:string; ids:string[]};
const action = 'glass-row rounded-input px-2 py-1.5 text-start text-g-ink hover:glass-row-hover focus-visible:glass-focus';

export function AtlasGuide({ open, graph, selected, go, close, onResults }: {
  open:boolean; graph:MemoryLayout; selected:string; go(target:Destination, inspect?:boolean):void; close():void;
  onResults?(ids:string[]):void;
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
    const ids=result.items.map(n=>n.id);
    setLog(previous=>[...previous.slice(-19),{query,text:result.text,ids}]);
    if (result.target) go(result.target);
    onResults?.(result.target?.id ? [result.target.id,...ids] : ids);
    setDraft('');
    field.current?.focus();
  };
  return <ConductorBubble context="Memory" close={close}>
    <div role="log" aria-live="polite" ref={list} className="min-h-0 space-y-3 overflow-auto leading-relaxed [scrollbar-width:thin]">
      {!log.length && <p className="px-2">Ask about a workspace, find a file, or trace an agent’s tools. Results come from this map.</p>}
      {log.map(({query,text,ids},i)=><div key={i} className="space-y-1 break-words">
        <p className="glass-well rounded-nested px-3 py-2 text-g-ink">{query}</p>
        <p className="px-2 py-1 text-[color:var(--dashboard-reply)]">{text}</p>
        {ids.map(id=>{
          const n=records.get(id);
          return n && <button type="button" key={id} className={action+' block w-full truncate'}
            onClick={()=>go({workspace:n.workspace,folder:n.folder,id},true)}>
            {n.title}<span className="block truncate text-faint text-g-muted">{n.workspace} · {n.folder}</span>
          </button>;
        })}
      </div>)}
    </div>
    <div className="flex shrink-0 flex-wrap gap-1">
      <button type="button" data-chat-home className={action} onClick={()=>submit('Overview')}>Overview</button>
      {selected && <button type="button" className={action} onClick={()=>submit('Show connections')}>Connections</button>}
    </div>
    <form className="glass-convex flex shrink-0 items-center gap-2 rounded-nested px-2 py-1.5 focus-within:glass-focus" onSubmit={e=>{e.preventDefault();submit(draft.trim());}}>
      <input autoFocus ref={field} aria-label="Message Conductor" placeholder="Ask about Memory" maxLength={500} value={draft}
        onChange={e=>setDraft(e.target.value)} className="min-w-0 flex-1 bg-transparent px-1 text-g-ink outline-none"/>
      <button className="rounded-pill bg-[var(--dashboard-blue)] p-1.5 text-g-bg focus-visible:glass-focus disabled:opacity-50" type="submit"
        aria-label="Send to Conductor" disabled={!draft.trim()}><ArrowUp className="size-4"/></button>
    </form>
  </ConductorBubble>;
}
