import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { KgSpike } from './kg-spike';

/** Mount the engine spike page (test builds only; see main.tsx). */
export function mountSpike(root: HTMLElement): void {
  createRoot(root).render(
    <StrictMode>
      <KgSpike />
    </StrictMode>,
  );
}
