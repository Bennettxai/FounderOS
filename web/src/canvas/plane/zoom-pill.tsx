import { useCallback, useEffect, useRef, useSyncExternalStore, type MouseEvent, type PointerEvent } from 'react';
import { ArrowLeft, Columns2, LayoutDashboard, Minus, Plus, Scan } from 'lucide-react';
import { ButtonGroup, ButtonGroupItem } from '@/components/ui/button-group';
import { Slider } from '@/components/ui/slider';
import { arrange, fitAll, zoomTo100 } from '../commands';
import type { CanvasEngine } from '../engine';
import { stopGlide } from '../motion';
import { ZOOM_MAX, ZOOM_MIN } from '../types';

type Props = {
  engine: CanvasEngine;
  canStack: boolean;
  onStack: () => void;
  onBack?: () => void;
  backToStack: boolean;
};

/** The pill observes only whole zoom percentages. Panning never renders the controls. */
export function ZoomPill({ engine, canStack, onStack, onBack, backToStack }: Props) {
  const { camera } = engine;
  const subscribe = useCallback((l: () => void) => camera.subscribe(l), [camera]);
  const pct = useSyncExternalStore(subscribe, () => Math.round(camera.get().zoom * 100));
  const timer = useRef<number | undefined>(undefined);
  const stop = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => {
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('blur', stop);
      stop();
    };
  }, [stop, camera, onBack]);

  const zoomButton = (direction: 1 | -1) => {
    const step = () => {
      stopGlide();
      camera.step(direction);
    };
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0) return;
        stop();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        step();
        const repeat = () => {
          step();
          timer.current = window.setTimeout(repeat, 100);
        };
        timer.current = window.setTimeout(repeat, 350);
      },
      onPointerUp: stop,
      onPointerCancel: stop,
      onLostPointerCapture: stop,
      onClick(e: MouseEvent<HTMLButtonElement>) {
        if (e.detail === 0) step(); // Keyboard and assistive technology send a click without a pointer press.
      },
    };
  };

  return (
    <ButtonGroup toolbar aria-label="Zoom" className="cv-zoom-pill" data-canvas-zoom-pill="" onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }}>
      {onBack ? (
        <ButtonGroupItem size="compact" data-zoom="stack" onClick={() => {
          engine.stage?.focus({ preventScroll: true });
          onBack();
        }}>
          <ArrowLeft />
          {backToStack ? 'Back to stack' : 'Back to canvas'}
        </ButtonGroupItem>
      ) : (
        <>
          <ButtonGroupItem size="icon-sm" aria-label="Zoom out" title="Zoom out (-)" data-zoom="out" {...zoomButton(-1)}>
            <Minus />
          </ButtonGroupItem>
          <Slider
            className="cv-zoom-slider glass-convex bg-g-card-2"
            data-zoom="slider"
            aria-label="Canvas zoom"
            min={ZOOM_MIN * 100}
            max={ZOOM_MAX * 100}
            value={pct}
            formatValue={(n) => `${n}%`}
            onKeyDown={(e) => e.stopPropagation()}
            onValueChange={(n) => {
              if (typeof n !== 'number') return;
              stopGlide();
              const { w, h } = camera.getViewport();
              camera.zoomAbout({ x: w / 2, y: h / 2 }, n / 100);
            }}
          />
          <ButtonGroupItem size="icon-sm" aria-label="Zoom in" title="Zoom in (=)" data-zoom="in" {...zoomButton(1)}>
            <Plus />
          </ButtonGroupItem>
          <ButtonGroupItem size="compact" aria-label="Zoom to 100%" title="Reset to 100% (Shift 1)" onClick={() => void zoomTo100(engine)} data-zoom="100">
            <span className="cv-zoom-pct" data-zoom-pct="">{pct}%</span>
          </ButtonGroupItem>
          <ButtonGroupItem size="compact" aria-label="Arrange all windows" title="Arrange (Shift A)" onClick={() => arrange(engine, 'all')} data-zoom="arrange">
            <LayoutDashboard />
            <span className="cv-action-label">Arrange</span>
          </ButtonGroupItem>
          <ButtonGroupItem
            size="compact"
            aria-label="Stack terminals"
            title="Show open terminals side by side"
            disabled={!canStack}
            disabledReason="Open a terminal to use Stack"
            onClick={onStack}
            data-zoom="stack"
          >
            <Columns2 />
            <span className="cv-action-label">Stack</span>
          </ButtonGroupItem>
          <ButtonGroupItem size="compact" aria-label="Fit all windows" title="Fit (Shift 0)" onClick={() => void fitAll(engine)} data-zoom="fit">
            <Scan />
            <span className="cv-action-label">Fit</span>
          </ButtonGroupItem>
        </>
      )}
    </ButtonGroup>
  );
}
