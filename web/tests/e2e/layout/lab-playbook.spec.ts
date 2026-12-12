// W10-17: Playbook (W10 §5.4.3): families; Beat shape | pace at 2 : 1; what lifts breakouts; Your DNA | the gaps at 1 : 1; script rules.
import { labLayout, labRecord } from '../lab-helpers';

const third = (1144 - 20) / 3;
labLayout(
  labRecord({
    screen: 'lab-playbook',
    route: '/lab/playbook',
    note: 'W10 §5.4.3. Under the family gate every card stays, the gate inside it.',
    states: { ready: { mock: 'labMock:ready', path: '/lab/playbook' }, not_set_up: { mock: 'labMock:not_set_up', keeps: 'ready', path: '/lab/playbook' }, no_apify: { mock: 'labMock:no_apify', keeps: 'ready', path: '/lab/playbook' } },
    regions: [
      { id: 'lab-playbook.families' },
      { id: 'lab-playbook.beats', w: 2 * third, row: 'r1' },
      { id: 'lab-playbook.pace', w: third, row: 'r1' },
      { id: 'lab-playbook.lifts', w: 1144 },
      { id: 'lab-playbook.dna', w: 562, row: 'r3' },
      { id: 'lab-playbook.gaps', w: 562, row: 'r3' },
      { id: 'lab-playbook.rules', w: 1144 },
    ],
    order: [['lab-playbook.families'], ['lab-playbook.beats', 'lab-playbook.pace'], ['lab-playbook.lifts'], ['lab-playbook.dna', 'lab-playbook.gaps'], ['lab-playbook.rules']],
    gaps: { r1: 20, r3: 20 },
  }),
);
