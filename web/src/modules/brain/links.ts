/**
 * The Brain's deep links (W06-23): one page, `/brain`, and two links that
 * open it scrolled to a section. Cmd K lists them.
 */
export const BRAIN_LINKS = [
  { id: 'files', label: 'Files', href: '/brain/files', what: 'Brain files' },
  { id: 'ask', label: 'Ask', href: '/brain/ask', what: 'Ask the brain' },
] as const;
