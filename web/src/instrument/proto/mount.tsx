import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { InstrumentLookdev } from './lookdev';

/** Mount the Instrument look-dev page (test builds only; see main.tsx). */
export function mountLookdev(root: HTMLElement): void {
  createRoot(root).render(
    <StrictMode>
      <InstrumentLookdev />
    </StrictMode>,
  );
}
