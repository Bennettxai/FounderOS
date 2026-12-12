/**
 * What the app frame and other modules use from M07 Brain:
 *
 * - `<GlobalSearch open onOpenChange />`: the Cmd K palette on the library's
 *   command-palette block (Navigation, Actions, Brain hits with the preview
 *   sheet, Recent). The frame's search dialog renders it.
 * - `registerCommand({id, label, keywords, run})` lives in `@/lib/commands`:
 *   modules add their actions there (M05 Add agent, M08 New skill).
 * - `<BrainPreviewSheet uri onClose />`: open any brain item by its uri.
 * - `<BrainMappingSettings departments />`: the department to brain folder
 *   mapping for Settings, Workspace (W06-17).
 *
 * Nothing here pulls in the Knowledge tree or d3 (the tree is its route's chunk).
 */
export { GlobalSearch, type GlobalSearchProps } from './palette';
export { BrainPreviewSheet } from './preview';
export { BrainMappingSettings } from './mapping';
