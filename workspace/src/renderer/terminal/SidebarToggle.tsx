/**
 * The button that collapses TERMINAL's sidebar to nothing and brings it
 * back. It sits in the sidebar's header while the sidebar is open and at the
 * start of the toolbar while it is not, so it is always in the top left
 * corner, as in Paradev.
 *
 * Follows Paradev's SidebarToggle (apps/desktop/src/renderer/routes/
 * _authenticated/_dashboard/components/SidebarToggle, MIT, see
 * THIRD_PARTY_NOTICES.md): the icon turns into the action under the pointer.
 */
import { HEADER_ICON_BUTTON_CLASS, HEADER_ICON_STROKE_WIDTH } from '@superset/ui/lib/header-controls';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { cn } from '@superset/ui/utils';
import { PanelLeft, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useTerminalSidebar } from './sidebar-context';

export function SidebarToggle() {
  const { hidden, toggleHidden } = useTerminalSidebar();
  const HoverIcon = hidden ? PanelLeftOpen : PanelLeftClose;
  const label = hidden ? 'Show the sidebar' : 'Hide the sidebar';
  return (
    <Tooltip delayDuration={1000}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn('group', HEADER_ICON_BUTTON_CLASS)}
          aria-label={label}
          aria-pressed={!hidden}
          data-sidebar-toggle=""
          onClick={toggleHidden}
        >
          <span className="group-hover:hidden">
            <PanelLeft className="size-4" strokeWidth={HEADER_ICON_STROKE_WIDTH} />
          </span>
          <span className="hidden group-hover:block">
            <HoverIcon className="size-4" strokeWidth={HEADER_ICON_STROKE_WIDTH} />
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
