// Capture-only helper for the GladOS archive copy (W16 §3.7), never run anywhere
// else. capture-gladOS.mjs copies it into the copy's scripts/ and runs it with the
// copy's tsx against the film instance's scratch GLADOS_DB. It writes one sample
// Studio chat thread, so the thread layout (messages column, cards, sticky
// composer) can be captured without calling a model. Prints the thread id.
// This is the script research 01 §3 used for studio--thread*.png.
import { getGlassjaw } from '@/lib/glassjaw/store';
import { getStudioChat } from '@/lib/studio-chat/store';
import { editView, noteView } from '@/lib/studio-chat/views';

const gj = getGlassjaw();
const chat = getStudioChat();
const cards = gj.editCards();
const product = cards.filter((c) => c.video === 'Sample product video');
const h2 = gj.edit('DEMO-H2B1');
if (!h2) throw new Error('DEMO-H2B1 missing: run scripts/glassjaw-fixture.ts first');
const t = chat.createThread({ title: 'Product video edits', subject: { kind: 'edit', id: 'DEMO-H2B1' } });
chat.addMessage(t.id, 'user', [{ type: 'text', text: 'Show me where the product video edits are at.' }]);
chat.addMessage(t.id, 'agent', [
  { type: 'text', text: `Three cuts of the product video. H1B1 is approved, H2B1 has 3 open notes on version 2, H3B1 is approved.` },
  { type: 'card', card: { kind: 'edit_list', edits: product.map(editView), filter: { video: 'Sample product video' }, total: product.length } },
]);
chat.addMessage(t.id, 'user', [{ type: 'text', text: 'Play H2B1 and show me the open notes.' }]);
chat.addMessage(t.id, 'agent', [
  { type: 'card', card: { kind: 'edit', ref: { kind: 'edit', id: 'DEMO-H2B1' }, edit: editView(h2.edit) } },
  { type: 'card', card: { kind: 'notes', edit: editView(h2.edit), notes: h2.notes.map(noteView), version: 2 } },
  { type: 'text', text: 'Want me to send these three as one revision?' },
]);
console.log(t.id);
