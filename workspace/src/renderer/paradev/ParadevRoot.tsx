/**
 * The root of everything drawn in Paradev's look. Its `paradev` class is the
 * scope of Paradev's theme tokens and of Tailwind's reset (paradev.css): the
 * vendored components and our own Tailwind chrome only look right inside it.
 * Menus and tooltips, which Radix mounts on <body>, are covered by the same
 * stylesheet through their popper wrapper.
 *
 * It also provides react-dnd, which the pane engine drags tabs and panes
 * with. Its HTML5 backend cancels every drag it does not know, wherever it
 * listens, and by default it listens on the window: with that, text or a file
 * could no longer be dropped anywhere in BUILD or APPS once TERMINAL had been
 * opened. So it is told to listen on this root only (the smoke run checks).
 * The backend can exist once per window, so mount ONE ParadevRoot.
 */
import { cn } from '@superset/ui/utils';
import { useMemo, useState, type ReactNode } from 'react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';

export function ParadevRoot({ children, className }: { children: ReactNode; className?: string }) {
  // The backend reads its options once, when the provider first renders, so
  // the provider waits for the root element to exist.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const options = useMemo(() => (root ? { rootElement: root } : undefined), [root]);
  return (
    <div ref={setRoot} className={cn('paradev bg-background text-foreground', className)}>
      {root && (
        <DndProvider backend={HTML5Backend} options={options}>
          {children}
        </DndProvider>
      )}
    </div>
  );
}
