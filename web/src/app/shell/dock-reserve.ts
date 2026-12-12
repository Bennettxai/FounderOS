/**
 * W03-29: the chat dock's collapsed bar is the kit `Dock` with
 * `position="fixed"` (L-W02-1, kit v1.1.0), which centres itself in the
 * content column and takes no room in the page. Its ref (`dockReserveRef`) publishes the room
 * it covers as `--fos-dock-reserve` on <html> (its height plus its bottom
 * offset and an 8 px gap), and the shell pads every page's foot by it
 * (FrameContent, app-frame.tsx), so a page's last row can always scroll clear
 * of the bar. A bar a screen stands down with `visibility: hidden` (CR21)
 * keeps its reserve, so scrolling past the stage doesn't reflow the page; one
 * not drawn at all (`display: none`: Blueprint, below md) reserves nothing,
 * and neither does the open dock, whose panel sits beside the page.
 */
export const DOCK_RESERVE_VAR = '--fos-dock-reserve';
const RESERVE_GAP = 8;

/** A callback ref for the bar: it reserves while the bar is mounted, and stops (reserving nothing) when it unmounts. */
export function dockReserveRef(bar: HTMLElement | null): (() => void) | undefined {
  if (!bar) return;
  const root = document.documentElement;
  let reserved = -1;
  const reserve = () => {
    // From the layout box, not getBoundingClientRect: the kit's Arrive rise moves the bar by a translate as it mounts.
    const h = bar.offsetHeight;
    const px = h > 0 ? Math.ceil(h + (parseFloat(getComputedStyle(bar).bottom) || 0) + RESERVE_GAP) : 0;
    if (px === reserved) return;
    reserved = px;
    root.style.setProperty(DOCK_RESERVE_VAR, `${px}px`);
  };
  reserve();
  const ro = new ResizeObserver(reserve);
  ro.observe(bar);
  window.addEventListener('resize', reserve);
  return () => {
    ro.disconnect();
    window.removeEventListener('resize', reserve);
    root.style.removeProperty(DOCK_RESERVE_VAR);
  };
}
