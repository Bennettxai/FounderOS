import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Machine } from '../../shared/machines';
import type { MacHost } from '../../shared/mac-vms';
import { founderos } from '../api';
import type { Point } from '../space/space-model';
import { canPlace, machineForCard, machineRead, sameAccount } from './choices';
import { disposeTerminal } from '../terminal/terminal-runtime';
import { displayVM, loadVMNames } from './vm-names';

type Place = (machineKey: string, at?: Point) => void;
type Layout = { placed: string[]; all: string[]; full: boolean };
type Console = { machine: Machine; account: string | null };

type Options = { active: boolean; computers: boolean; reloadSeq: number; onPlace: Place; onComputers(): void };

function useInventory({ active, computers, reloadSeq, onPlace, onComputers }: Options) {
  const [macPanel, setMacPanel] = useState<{ host: MacHost; resizeKey?: string }>();
  const [vmNames, setVMNames] = useState(loadVMNames);
  useEffect(() => { if (!computers) setMacPanel(undefined); }, [computers]);
  const [layout, setLayout] = useState<Layout>({ placed: [], all: [], full: false });
  const [consoles, setConsoles] = useState(() => new Map<string, Console>());
  const [menu, setMenu] = useState<Machine['kind'] | null>(null);
  const [{ inventory, billing, account, retry }, accept] = useReducer(machineRead, { account: null, confirmed: 0 });
  const latestAccount = useRef(account);
  useLayoutEffect(() => { latestAccount.current = account; }, [account]);
  const sequence = useRef(0);
  const [reading, setReading] = useState(false);
  const [billingLoading, setBillingLoading] = useState(false);
  const pending = useRef(false);
  const refreshBilling = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    const id = ++sequence.current;
    setBillingLoading(true);
    try {
      accept({ id, billing: await founderos.machines.usage() });
    } catch {
      accept({ id, billing: { ok: false, error: 'Could not read MIOSA usage.' } });
    } finally {
      setBillingLoading(false);
      pending.current = false;
    }
  }, []);
  useEffect(() => {
    const tick = () => { if (!document.hidden) void refreshBilling(); };
    const timer = window.setInterval(tick, computers ? 60_000 : 300_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [computers, refreshBilling]);
  const [dragging, setDragging] = useState(false);
  const dragKey = useRef<string | null>(null);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    revision.current = id;
    setReading(true);
    try {
      const result = await founderos.machines.list();
      if (id === revision.current) accept({ id, inventory: result });
    } catch {
      if (id === revision.current) accept({ id, inventory: { ok: false, error: 'Could not refresh machines.' } });
    } finally {
      if (id === revision.current) setReading(false);
    }
  }, []);

  const watching = active && (computers || !!menu || layout.placed.length > 0 || consoles.size > 0);
  useEffect(() => {
    if (!document.hidden) void refreshBilling();
  }, [refreshBilling, computers, reloadSeq]);
  useEffect(() => {
    if (retry === 'billing' && !billingLoading) void refreshBilling();
  }, [retry, billingLoading, refreshBilling]);
  useEffect(() => {
    if (retry === 'inventory' && watching) void refresh();
  }, [retry, watching, refresh]);
  useEffect(() => {
    if (watching) void refresh();
  }, [watching, refresh, computers, reloadSeq]);
  useEffect(() => {
    if (!watching || reading) return;
    const tick = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [watching, reading, refresh]);
  useEffect(() => {
    if (!active || computers) { setMenu(null); dragKey.current = null; setDragging(false); }
  }, [active, computers]);

  const rows = inventory?.ok ? inventory.machines.map(m => displayVM(m, vmNames)) : [];
  const byKey = new Map(rows.map(m => [m.key, m]));
  function setConsole(key: string, connection?: Console) {
    if (!connection) disposeTerminal('machine/' + key);
    setConsoles(old => {
      const next = new Map(old);
      if (connection) next.set(key, connection);
      else next.delete(key);
      return next;
    });
  }
  // A switch parks the console. Only its last card, account or machine going away releases it.
  useEffect(() => {
    for (const [key, { machine, account: opened }] of consoles) {
      if (!layout.all.includes(key) || !sameAccount(machine, opened, account) ||
        !machineForCard(byKey.get(key), machine, inventory)?.console) setConsole(key);
    }
  }, [consoles, layout.all, inventory, account]);
  const allowed = (key: string) => canPlace(key, layout.full, layout.placed);
  const drag = (key: string | null) => {
    dragKey.current = key;
    setDragging(Boolean(key));
  };
  const place: Place = (key, at) => {
    if (sameAccount(byKey.get(key), account, latestAccount.current) && allowed(key) && (!at || (key === dragKey.current && byKey.has(key)))) {
      onPlace(key, at);
      setMenu(null);
    }
    drag(null);
  };
  return { ...layout, setLayout, active, inventory, rows, byKey, menu, setMenu, reading, refresh, allowed, drag, dragging, place,
    consoles, setConsole, vmNames, setVMNames, macPanel, openMacs: (host: MacHost = 'local', resizeKey?: string) => {
      setMacPanel({ host, resizeKey });
      onComputers();
    }, closeMacs: () => setMacPanel(undefined),
    account, billing, billingLoading, refreshBilling };
}

const Machines = createContext<ReturnType<typeof useInventory> | null>(null);
export function MachineProvider({ children, ...options }: Options & { children: ReactNode }) {
  return <Machines.Provider value={useInventory(options)}>{children}</Machines.Provider>;
}

export const useMachines = () => useContext(Machines)!;
