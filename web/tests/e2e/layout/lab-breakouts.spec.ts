// W10-16: Breakouts (W10 §5.4.2): the filter bar, the Field at full width and 480 tall, the card grid 4 across.
import { labLayout, labRecord } from '../lab-helpers';

labLayout(
  labRecord({
    screen: 'lab-breakouts',
    route: '/lab/breakouts',
    note: 'W10 §5.4.2.',
    states: { ready: { mock: 'labMock:ready', path: '/lab/breakouts' }, not_set_up: { mock: 'labMock:not_set_up', path: '/lab/breakouts' }, no_apify: { mock: 'labMock:no_apify', path: '/lab/breakouts' } },
    regions: [
      { id: 'lab-breakouts.filters', w: 1144 },
      { id: 'lab-breakouts.field', w: 1144, h: 480, fixed: 'h' },
      { id: 'lab-breakouts.cards', w: 1144 },
    ],
    order: [['lab-breakouts.filters'], ['lab-breakouts.field'], ['lab-breakouts.cards']],
  }),
);
