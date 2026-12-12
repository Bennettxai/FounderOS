// The checks CONTRACTS.md lists under "Conformance:" in each K section, by id.
// A check marked sec is a [sec] check: it must pass for any server that claims K5.
//
// Behavioural checks live in per-section modules that later phases add, named in
// `module` below (for example src/k3-sync.ts, which M writes). A module exports
// `checks: Record<checkId, (ctx) => Promise<CheckOutcome>>`. Until a module exists,
// or while it lacks a check, the runner reports that check as not_built.

export type SectionId = 'K1' | 'K2' | 'K3' | 'K4' | 'K5' | 'K6' | 'K7' | 'K8' | 'K9' | 'K10';
export type CheckDef = { id: string; title: string; sec?: boolean };
export type SectionDef = {
  id: SectionId;
  title: string;
  version: string;
  /** contracts/<area> directories whose fixtures belong to this section. */
  areas: string[];
  /** Modules that may implement this section's behavioural checks, relative to src/. */
  modules: string[];
  checks: CheckDef[];
};

export const CONTRACTS_VERSION = '1.2';

export const SECTIONS: SectionDef[] = [
  {
    id: 'K1', title: 'Canvas model', version: '1', areas: ['canvas'], modules: ['k1.ts'],
    checks: [
      { id: 'K1.1', title: 'Create a space and windows of every kind the profile claims, and read them back unchanged' },
      { id: 'K1.2', title: 'A change to ref is rejected with invalid' },
      { id: 'K1.3', title: 'Oversized props, a non-finite rect or an out-of-range rect is rejected' },
      { id: 'K1.4', title: 'A deleted window can be restored' },
      { id: 'K1.5', title: 'The 251st window is rejected with space_full' },
    ],
  },
  {
    id: 'K2', title: 'Window-kind registry', version: '1', areas: ['canvas'], modules: ['k2.ts'],
    checks: [
      { id: 'K2.1', title: "The registry validates, and each kind's props_schema resolves" },
      { id: 'K2.2', title: 'A guest never receives a window whose kind is shareable: false, or a loopback embed', sec: true },
      { id: 'K2.3', title: 'A guest never receives a props key outside guest_props', sec: true },
      { id: 'K2.4', title: 'Creating a reserved kind is rejected' },
    ],
  },
  {
    id: 'K3', title: 'Sync protocol', version: '1', areas: ['ws'], modules: ['k3-sync.ts'],
    checks: [
      { id: 'K3.1', title: 'Concurrent writers converge' },
      { id: 'K3.2', title: 'A duplicate op_id gets the same ack, over both the socket and REST' },
      { id: 'K3.3', title: 'A gap is refilled after a reconnect' },
      { id: 'K3.4', title: "A guest's win.create is rejected", sec: true },
      { id: 'K3.5', title: "A window-scoped guest's win.set is rejected", sec: true },
      { id: 'K3.6', title: 'A client frame over 16 KB closes the socket with 4400' },
      { id: 'K3.7', title: 'A foreign Origin is refused, and so is a missing one', sec: true },
      { id: 'K3.8', title: 'Killing the server after an ack loses nothing' },
    ],
  },
  {
    id: 'K4', title: 'Presence', version: '1', areas: ['ws'], modules: ['k4-presence.ts'],
    checks: [
      { id: 'K4.1', title: 'The cursor round trip is within 150 ms at p95, with a 40 ms round trip injected' },
      { id: 'K4.2', title: 'A window guest gets no coordinates from outside its window, and no play frame for another window', sec: true },
      { id: 'K4.3', title: 'A peer is marked away after 30 s' },
    ],
  },
  {
    id: 'K5', title: 'Sharing and guests', version: '1', areas: ['share'], modules: ['k5-share.ts', 'k5-share-sec.ts'],
    checks: [
      { id: 'K5.1', title: 'A token never appears in the logs captured during the run', sec: true },
      { id: 'K5.2', title: 'A link from workspace A gives not_found on every id in workspace B', sec: true },
      { id: 'K5.3', title: 'A window guest gets not_found on sibling windows', sec: true },
      { id: 'K5.4', title: 'A view guest gets forbidden on every edit route and every edit action', sec: true },
      { id: 'K5.5', title: 'A guest cookie on a member route gets 401', sec: true },
      { id: 'K5.6', title: 'Concurrent single-use redeems give exactly one success', sec: true },
      { id: 'K5.7', title: 'The four 404 outcomes are in the same timing class', sec: true },
      { id: 'K5.8', title: "A revoked guest's socket closes within 1 s", sec: true },
      { id: 'K5.9', title: 'Minting a link with role: control is rejected', sec: true },
      { id: 'K5.10', title: 'The projection property test: random streams x random scopes leak no id from outside the scope', sec: true },
    ],
  },
  {
    id: 'K6', title: 'Brain events', version: '1', areas: ['brain'], modules: ['k6.ts'],
    checks: [
      { id: 'K6.1', title: 'An ingest of one fixture file produces ingest.* and knowledge.write, in order' },
      { id: 'K6.2', title: 'No event fires while the server is idle for 60 s' },
      { id: 'K6.3', title: 'A refresh of 60 nodes produces one graph.changed' },
    ],
  },
  {
    id: 'K7', title: 'Agents, the Conductor and dispatch', version: '1', areas: ['agents'], modules: ['k7.ts'],
    checks: [
      { id: 'K7.1', title: 'A scripted Conductor request yields proposed, accepted and finished, in that order' },
      { id: 'K7.2', title: 'A refused dispatch yields no accepted' },
      { id: 'K7.3', title: 'A guest never receives approval.*, dispatch.proposed or terminal.status', sec: true },
    ],
  },
  {
    id: 'K8', title: 'Module manifest', version: '1.1', areas: ['modules'], modules: ['k8.ts'],
    checks: [
      { id: 'K8.1', title: 'The list validates against the schema' },
      { id: 'K8.2', title: 'Every route answers 200 text/html' },
      { id: 'K8.3', title: 'Every window page resolves' },
    ],
  },
  {
    id: 'K9', title: 'Timeline and edit operations', version: '1', areas: ['video'], modules: ['k9.ts'],
    checks: [
      { id: 'K9.1', title: 'Every fixture timeline validates' },
      { id: 'K9.2', title: "A cut inside a word snaps to the word's boundary" },
      { id: 'K9.3', title: 'A stale overlapping op answers 409, with the clashing op ids' },
      { id: 'K9.4', title: 'A stale op that overlaps nothing is accepted' },
    ],
  },
  {
    id: 'K10', title: 'Import records', version: '1', areas: ['import'], modules: ['k10.ts'],
    checks: [
      { id: 'K10.1', title: 'The fixture importer, run against the fixture homes, yields the expected records' },
      { id: 'K10.2', title: 'A record carrying an env value or an email is rejected by the schema', sec: true },
      { id: 'K10.3', title: 'A fixture preset with a bypass flag is skipped with bypass_flag', sec: true },
    ],
  },
];

export const SECTION_IDS = SECTIONS.map((s) => s.id);

export function section(id: string): SectionDef | undefined {
  return SECTIONS.find((s) => s.id === id);
}
