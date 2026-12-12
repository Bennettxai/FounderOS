/**
 * The FounderOS mark, icon only (W02-03): Brody's two PNGs, byte copies in
 * public/brand (desktop/resources/brand/sources.json), never redrawn. Both are
 * in the page; styles/shell.css shows the white one on the grey, black and
 * dots grounds and the dark one on white, so a ground change never reloads an
 * image. Decorative: the name sits beside it.
 */
export function BrandMark({ size }: { size: 20 | 32 }) {
  const box = size === 20 ? 'size-5' : 'size-8';
  return (
    <span className={`${box} inline-flex flex-none`} data-brand-mark-frame="">
      <img data-brand-mark="on-dark" src="/brand/founderos-mark.png" alt="" aria-hidden width={size} height={size} draggable={false} className="size-full object-contain" />
      <img data-brand-mark="on-white" src="/brand/founderos-mark-dark.png" alt="" aria-hidden width={size} height={size} draggable={false} className="size-full object-contain" />
    </span>
  );
}
