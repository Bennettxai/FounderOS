// W10-18: Ideas (W10 §5.4.4): the list pane 360 to 520 wide beside the detail pane, which takes the rest.
import { labLayout, labRecord } from '../lab-helpers';

labLayout(
  labRecord({
    screen: 'lab-ideas',
    route: '/lab/ideas',
    note: 'W10 §5.4.4. The list pane opens at about 400 px of a 1144 box, inside 360 to 520; the detail pane is the rest; each pane keeps 20 px around its card for the card shadow, so the cards sit about 41 px apart.',
    states: { ready: { mock: 'labMock:ready', path: '/lab/ideas' }, not_set_up: { mock: 'labMock:not_set_up', keeps: 'ready', path: '/lab/ideas' }, no_apify: { mock: 'labMock:no_apify', keeps: 'ready', path: '/lab/ideas' } },
    regions: [
      { id: 'lab-ideas.list', w: 398, row: 'panes' },
      { id: 'lab-ideas.detail', w: 700, row: 'panes' },
    ],
    order: [['lab-ideas.list', 'lab-ideas.detail']],
    gaps: { panes: 41 },
  }),
);
