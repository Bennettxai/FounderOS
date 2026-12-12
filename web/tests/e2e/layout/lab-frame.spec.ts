// W10-01: the Lab frame (W10 §5): one title row, then the actions row, both the content box's width; the page sits on the kit's ground.
import { labLayout, labRecord } from '../lab-helpers';

labLayout(
  labRecord({
    screen: 'lab-frame',
    route: '/lab',
    note: 'W10-01: the frame. The header (title row, then actions row) spans the content box above the page body.',
    regions: [{ id: 'lab-frame.header', w: 1144 }],
    order: [['lab-frame.header']],
  }),
);
