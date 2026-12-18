/**
 * The Space's state in React: the pure reducer (space-model.ts) plus what is
 * remembered between launches. Storage is a per-viewer convenience: it can be
 * missing or throw, and the Space must draw the same either way.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Size, SpaceAction } from './space-model';
import { activeCanvas, editCanvas, readCanvases, writeCanvases } from './project-canvases';

const CANVASES_KEY = 'founderos.canvases.v1';

/** Start with the old shell's dimensions so its saved fitted views follow the first real measurement too. */
export function guessSize(): Size {
  return {
    w: Math.max(640, window.innerWidth - 236),
    h: Math.max(420, window.innerHeight - 46),
  };
}

function load() {
  const size = guessSize();
  try {
    return readCanvases(localStorage.getItem(CANVASES_KEY), localStorage.getItem('founderos.space.v1'), size);
  } catch {
    return readCanvases(null, null, size);
  }
}

export function useSpace(host: string) {
  const [book, setBook] = useState(load);
  const page = activeCanvas(book, host);
  const dispatch = useCallback((action: SpaceAction) => setBook(b => editCanvas(b, page.id, action)), [page.id]);

  // Dragging a card changes the state on every frame; write once it has settled.
  useEffect(() => {
    const save = () => {
      try {
        localStorage.setItem(CANVASES_KEY, writeCanvases(book));
      } catch {
        // only the remembered layout is lost
      }
    };
    const timer = setTimeout(save, 400);
    window.addEventListener('pagehide', save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', save);
    };
  }, [book]);

  return { book, page, dispatch, setBook };
}
