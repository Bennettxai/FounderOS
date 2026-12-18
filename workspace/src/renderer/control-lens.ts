/** Screen bounds include the canvas zoom. Keep the light in control-local percentages. */
export function lensPoint(box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, x: number, y: number) {
  const percent = (offset: number, length: number) =>
    length ? Math.max(0, Math.min(100, Math.round(100 * offset / length))) : 50;
  return [percent(x - box.left, box.width), percent(y - box.top, box.height)] as const;
}

/** One listener also reaches menus portalled outside the React root. */
export function installControlLens(reducedMotion: boolean) {
  if (reducedMotion) return;
  const events = new AbortController();
  const options = { signal: events.signal, passive: true };
  let active: HTMLElement | null = null;
  const clear = () => {
    active?.style.removeProperty('--lens-x');
    active?.style.removeProperty('--lens-y');
    active = null;
  };
  const move = (e: PointerEvent) => {
    if (e.buttons || e.pointerType === 'touch' || !(e.target instanceof Element)) return clear();
    const el = e.target.closest<HTMLElement>('button, [role="button"], [role="tab"], [role^="menuitem"], summary, [draggable="true"]');
    if (!el || el.matches(':disabled, [data-disabled], [aria-disabled="true"]')) return clear();
    if (active !== el) clear();
    active = el;
    const [x, y] = lensPoint(el.getBoundingClientRect(), e.clientX, e.clientY);
    el.style.setProperty('--lens-x', String(x));
    el.style.setProperty('--lens-y', String(y));
  };
  document.body.classList.add('desktop-motion');
  document.addEventListener('pointermove', move, options);
  document.addEventListener('pointerleave', clear, options);
  document.addEventListener('pointercancel', clear, options);
  window.addEventListener('blur', clear, options);
  return () => {
    events.abort();
    clear();
    document.body.classList.remove('desktop-motion');
  };
}
