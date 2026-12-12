/**
 * Interims that use only the kit's public `className` props, each removed
 * when its library change lands. W02-12's tab-list interim went with kit
 * v1.1.0 (L-W02-2: `TabsList overflow="scroll"`, which `SettingsBlock` uses).
 */

/**
 * W02-13: the kit's PageHeader keeps its actions row `flex-none`, so the row
 * is as wide as all its actions in one line and runs off a narrow window.
 * On the header, this lets that row shrink, so its own `flex-wrap` wraps.
 */
export const HEADER_ACTIONS_WRAP = '[&>div:last-child>div:last-child]:min-w-0 [&>div:last-child>div:last-child]:shrink';
