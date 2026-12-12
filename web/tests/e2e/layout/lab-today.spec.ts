/**
 * W10-02: Today's layout (W10 §5.1) on W16's harness: the bands in order, the
 * signature row 420 ± 8 tall, every band the content box's width, Pipeline and
 * Ledger at 1 : 1 with a 20 px gap. The not-configured states keep the ready
 * layout (SPEC §3.3). The two widgets' 302 x 420 cards and the hero pair are
 * the parity record `lab-top` (lab-top.spec.ts, enforced).
 */
import { labLayout, labRecord } from '../lab-helpers';

const BAND = 1144;
labLayout(
  labRecord({
    screen: 'lab-today',
    route: '/lab',
    note: 'W10 §5.1: signature row, setup bar (until the checklist is done), Brief and Ask, Your posts, Launch radar, Next to make, then Pipeline | Ledger at 1 : 1.',
    states: {
      ready: { mock: 'labMock:ready' },
      empty: { mock: 'labMock:empty' },
      not_set_up: { mock: 'labMock:not_set_up', keeps: 'ready' },
      no_apify: { mock: 'labMock:no_apify', keeps: 'ready' },
    },
    regions: [
      { id: 'lab-today.signature', w: BAND, h: 420, fixed: 'h' },
      { id: 'lab-today.setup', w: BAND, states: ['empty'] },
      { id: 'lab-today.brief', w: BAND },
      { id: 'lab-today.posts', w: BAND },
      { id: 'lab-today.launches', w: BAND },
      { id: 'lab-today.next', w: BAND },
      { id: 'lab-today.pipeline', w: 562, row: 'pair' },
      { id: 'lab-today.ledger', w: 562, row: 'pair' },
    ],
    order: [['lab-today.signature'], ['lab-today.setup'], ['lab-today.brief'], ['lab-today.posts'], ['lab-today.launches'], ['lab-today.next'], ['lab-today.pipeline', 'lab-today.ledger']],
    gaps: { pair: 20 },
  }),
);
