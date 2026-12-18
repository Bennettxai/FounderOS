import { SquareTerminal } from 'lucide-react';
import type { PresetId } from '../../shared/presets';

export function PresetIcon({ id, className }: { id: PresetId; className?: string }) {
  if (id === 'shell') return <SquareTerminal aria-hidden="true" className={className} />;
  return (
    <svg className={className} aria-hidden="true" data-provider={id} viewBox="-12 -12 24 24" fill="none" strokeLinejoin="round">
      {id === 'claude' ? (
        <path stroke="#dd8057" strokeWidth="2" strokeLinecap="round"
          d="M-10 0H10 M-8.2-5.2L8.2 5.2 M-4.7-8.3L4.7 8.3 M-.4-10L.4 10 M5-8.7L-5 8.7 M8.2-5.3L-8.2 5.3" />
      ) : [0, 60, 120, 180, 240, 300].map(angle => (
        <path key={angle} transform={`rotate(${angle})`} stroke="currentColor" strokeWidth="1.7"
          d="M-3.46 2V-6L2.54-9.46A5.07 5.07 0 0 1 9.46-2.54" />
      ))}
    </svg>
  );
}
