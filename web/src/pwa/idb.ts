/**
 * A small key-value store over IndexedDB (W14 §5, client side): one database
 * per use, one object store, values structured-cloned. `memoryStore` is the
 * same interface in memory, for tests and for browsers without IndexedDB.
 */
export interface KvStore<V> {
  get(key: string): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

const STORE = 'kv';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function idbStore<V>(dbName: string): KvStore<V> {
  let db: Promise<IDBDatabase> | null = null;
  const open = () => {
    db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(dbName, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
      };
      r.onsuccess = () => {
        // Another tab deleting or upgrading the database: let it, and reopen next time.
        r.result.onversionchange = () => {
          r.result.close();
          db = null;
        };
        resolve(r.result);
      };
      r.onerror = () => {
        db = null;
        reject(r.error);
      };
    });
    return db;
  };
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await open();
    const tx = d.transaction(STORE, mode);
    const out = await req(fn(tx.objectStore(STORE)));
    if (mode === 'readwrite') {
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    return out;
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key) as IDBRequest<V | undefined>),
    set: async (key, value) => void (await run('readwrite', (s) => s.put(value, key))),
    delete: async (key) => void (await run('readwrite', (s) => s.delete(key))),
    keys: async () => (await run('readonly', (s) => s.getAllKeys())).map(String),
    clear: async () => void (await run('readwrite', (s) => s.clear())),
  };
}

export function memoryStore<V>(): KvStore<V> {
  const m = new Map<string, V>();
  return {
    get: async (k) => (m.has(k) ? structuredClone(m.get(k)) : undefined),
    set: async (k, v) => void m.set(k, structuredClone(v)),
    delete: async (k) => void m.delete(k),
    keys: async () => [...m.keys()],
    clear: async () => m.clear(),
  };
}

/** IndexedDB when the browser has it, else memory (nothing survives a reload). */
export function kvStore<V>(dbName: string): KvStore<V> {
  return typeof indexedDB === 'undefined' ? memoryStore<V>() : idbStore<V>(dbName);
}
