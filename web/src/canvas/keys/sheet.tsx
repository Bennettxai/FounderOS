import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { KEYMAP } from './keymap';

/** The `?` shortcut sheet (C-25): every row of the keyboard map. */
export function ShortcutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" size={420} data-canvas-shortcuts="">
        <SheetHeader>
          <SheetTitle>Canvas shortcuts</SheetTitle>
          <SheetDescription>These work when the canvas has focus, not a window&apos;s content.</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <dl className="cv-keys">
            {KEYMAP.map((row) => (
              <div key={row.label} className="cv-keys-row">
                <dt>
                  <KbdGroup>
                    {row.keys.map((k) => (
                      <Kbd key={k}>{k}</Kbd>
                    ))}
                  </KbdGroup>
                </dt>
                <dd>{row.label}</dd>
              </div>
            ))}
          </dl>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
