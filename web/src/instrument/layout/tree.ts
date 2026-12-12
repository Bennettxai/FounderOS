/**
 * Level 2 geometry, the department tree (spec/v3/workstreams/B-brain.md §5.2,
 * B-16): pure. Root at bottom centre, the department's agents at depth 1,
 * skill groups at depth 2, skills at depth 3 on three bands. The scene
 * module (scene/tree.ts) draws it.
 */
export { layoutTree, type TreeLayout } from '../scene/tree';
