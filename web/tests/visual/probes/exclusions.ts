/**
 * CR12 and W03-20: the one thing the harness excludes by marking. Elements
 * matching this selector (W05's avatar marker) and their descendants are
 * masked from the pixel probe (box + 2 px), their damage is ignored by the
 * idle check, and they are never landmarks.
 *
 * Nothing else is excluded by marking. Popups and triggers are left out of
 * the pixel score by geometry (W03-14), and the engine stages get a damage
 * budget (W03 §5.4), not an exclusion. `tests/unit/exclusions.test.ts` scans
 * web/tests/visual and fails if any other selector reaches a mask or ignore
 * function.
 */
export const AVATAR = '[data-agent-avatar]';

/** Pixels around an avatar's box that the pixel probe also masks (W03-20). */
export const AVATAR_MARGIN_PX = 2;
