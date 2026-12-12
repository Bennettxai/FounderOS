// W10-19: Ledger (W10 §5.4.5): Calibration | Reliability at 1 : 1; Predictors; Predictions; Tests | the Lab's own forecasts at 1 : 1.
import { labLayout, labRecord } from '../lab-helpers';

labLayout(
  labRecord({
    screen: 'lab-ledger',
    route: '/lab/ledger',
    note: 'W10 §5.4.5.',
    states: { ready: { mock: 'labMock:ready', path: '/lab/ledger' }, not_set_up: { mock: 'labMock:not_set_up', path: '/lab/ledger' }, no_apify: { mock: 'labMock:no_apify', path: '/lab/ledger' } },
    regions: [
      { id: 'lab-ledger.calibration', w: 562, row: 'r1' },
      { id: 'lab-ledger.reliability', w: 562, row: 'r1' },
      { id: 'lab-ledger.predictors', w: 1144 },
      { id: 'lab-ledger.predictions', w: 1144 },
      { id: 'lab-ledger.tests', w: 562, row: 'r4' },
      { id: 'lab-ledger.forecasts', w: 562, row: 'r4' },
    ],
    order: [['lab-ledger.calibration', 'lab-ledger.reliability'], ['lab-ledger.predictors'], ['lab-ledger.predictions'], ['lab-ledger.tests', 'lab-ledger.forecasts']],
    gaps: { r1: 20, r4: 20 },
  }),
);
