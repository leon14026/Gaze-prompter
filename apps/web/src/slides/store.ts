/**
 * The loaded PDF is kept in IndexedDB (it can be many megabytes) so it survives a reload
 * and the audience window can read the same file. Nothing leaves the browser.
 */
const DB_NAME = 'gazeprompter';
const STORE = 'deck';
const KEY = 'current';

export interface StoredDeck {
  /** Changes every time a PDF is loaded; lets the audience window notice a new deck. */
  id: string;
  name: string;
  data: ArrayBuffer;
  savedAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB error'));
  });
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        t.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        t.onerror = () => {
          db.close();
          reject(t.error ?? new Error('IndexedDB error'));
        };
        t.onabort = () => {
          db.close();
          reject(t.error ?? new Error('IndexedDB write aborted (storage may be full)'));
        };
      }),
  );
}

export async function saveDeck(deck: StoredDeck): Promise<void> {
  await tx('readwrite', (s) => s.put(deck, KEY));
}

export async function loadDeck(): Promise<StoredDeck | null> {
  try {
    const v = (await tx('readonly', (s) => s.get(KEY))) as Partial<StoredDeck> | undefined;
    if (!v || !(v.data instanceof ArrayBuffer) || typeof v.id !== 'string' || typeof v.name !== 'string') return null;
    return v as StoredDeck;
  } catch {
    return null;
  }
}

export async function clearDeck(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing to clear */
  }
}
