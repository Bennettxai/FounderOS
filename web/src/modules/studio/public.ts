/**
 * What other modules use from M02 Studio:
 *
 * - `registerStudioRenderers()`: registers the card renderer for every
 *   studio_* tool with M05 (R4). The Studio frame calls it; the app shell can
 *   call it at boot so the dock on other routes draws Studio cards too.
 * - `StudioPlayer`: the library's video-player in Studio's units (ms, notes as markers).
 */
export { registerStudioRenderers, STUDIO_TOOLS } from './cards';
export { StudioPlayer, type StudioPlayerProps } from './player';
