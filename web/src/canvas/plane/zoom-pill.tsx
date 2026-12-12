import { useEffect, useRef } from 'react';
import { LayoutDashboard, Minus, Plus, Scan } from 'lucide-react';
import { ButtonGroup, ButtonGroupItem } from '@/components/ui/button-group';
import { arrange, fitAll, zoomTo100 } from '../commands';
import type { CanvasEngine } from '../engine';

/**
 * The zoom pill, top right of the stage (C §3.1, C-18): −, the zoom %, +,
 * Arrange and Fit. The % is written straight to its text node, so a pinch
 * causes no React work.
 */
export function ZoomPill({ engine }: { engine: CanvasEngine }) {
  const pct = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const write = () => {
      if (pct.current) pct.current.textContent = `${Math.round(engine.camera.get().zoom * 100)}%`;
    };
    write();
    return engine.camera.subscribe(write);
  }, [engine]);
  return (
    <ButtonGroup toolbar aria-label="Zoom" className="cv-zoom-pill" data-canvas-zoom-pill="">
      <ButtonGroupItem size="icon-sm" aria-label="Zoom out" title="Zoom out (-)" onClick={() => engine.camera.step(-1)} data-zoom="out">
        <Minus />
      </ButtonGroupItem>
      <ButtonGroupItem size="compact" aria-label="Zoom to 100%" title="100% (Shift 1)" onClick={() => void zoomTo100(engine)} data-zoom="100">
        <span ref={pct} className="cv-zoom-pct" data-zoom-pct="">
          100%
        </span>
      </ButtonGroupItem>
      <ButtonGroupItem size="icon-sm" aria-label="Zoom in" title="Zoom in (=)" onClick={() => engine.camera.step(1)} data-zoom="in">
        <Plus />
      </ButtonGroupItem>
      <ButtonGroupItem size="compact" aria-label="Arrange all windows" title="Arrange (Shift A)" onClick={() => arrange(engine, 'all')} data-zoom="arrange">
        <LayoutDashboard />
        Arrange
      </ButtonGroupItem>
      <ButtonGroupItem size="compact" aria-label="Fit all windows" title="Fit (Shift 0)" onClick={() => void fitAll(engine)} data-zoom="fit">
        <Scan />
        Fit
      </ButtonGroupItem>
    </ButtonGroup>
  );
}
