// W10-15: Radar (W10 §5.4.1): filters; Open windows | Launch timeline at 1 : 2; Ping density | Watching at 2 : 1; the tide; Rising | Lead time at 1 : 1; the sources line.
import { labLayout, labRecord } from '../lab-helpers';

const third = (1144 - 20) / 3;
labLayout(
  labRecord({
    screen: 'lab-radar',
    route: '/lab/radar',
    note: 'W10 §5.4.1.',
    states: { ready: { mock: 'labMock:ready', path: '/lab/radar' }, not_set_up: { mock: 'labMock:not_set_up', keeps: 'ready', path: '/lab/radar' }, no_apify: { mock: 'labMock:no_apify', keeps: 'ready', path: '/lab/radar' } },
    regions: [
      { id: 'lab-radar.filters' },
      { id: 'lab-radar.open', w: third, row: 'r1' },
      { id: 'lab-radar.timeline', w: 2 * third, row: 'r1' },
      { id: 'lab-radar.pings', w: 2 * third, row: 'r2' },
      { id: 'lab-radar.watching', w: third, row: 'r2' },
      { id: 'lab-radar.tide', w: 1144 },
      { id: 'lab-radar.rising', w: 562, row: 'r4' },
      { id: 'lab-radar.lead', w: 562, row: 'r4' },
      { id: 'lab-radar.sources', w: 1144 },
    ],
    order: [['lab-radar.filters'], ['lab-radar.open', 'lab-radar.timeline'], ['lab-radar.pings', 'lab-radar.watching'], ['lab-radar.tide'], ['lab-radar.rising', 'lab-radar.lead'], ['lab-radar.sources']],
    gaps: { r1: 20, r2: 20, r4: 20 },
  }),
);
