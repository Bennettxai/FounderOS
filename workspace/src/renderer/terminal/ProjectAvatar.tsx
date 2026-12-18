import { useEffect, useState } from 'react';
import { projectInitial } from './sidebar-model';
import type { Workspace } from './workspaces';

export function useProjectAvatars(workspaces: readonly Workspace[] | null, hostId?: string) {
  const [result, setResult] = useState<{ hostId?: string; images: Map<string, string> }>();
  useEffect(() => {
    if (!workspaces?.some(w => w.listedBy && !w.unlisted)) return;
    let active = true;
    window.founderos.workspaces.avatars(hostId).then(reply => {
      if (active && reply.ok) setResult({ hostId, images: new Map(reply.avatars) });
    }, () => {});
    return () => { active = false; };
  }, [workspaces, hostId]);
  return result?.hostId === hostId ? result?.images : undefined;
}

export function ProjectAvatar({ name, src }: { name: string; src?: string }) {
  const [failed, setFailed] = useState<string>();
  if (src && src !== failed) {
    return <img src={src} alt="" draggable={false} className="size-4 shrink-0 rounded-sm object-cover" onError={() => setFailed(src)} />;
  }
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-foreground/10 bg-muted text-[10px] leading-none font-medium text-muted-foreground">
      {projectInitial(name)}
    </span>
  );
}
