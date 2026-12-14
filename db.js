// Dünne Schicht über IndexedDB.
import { STORES } from './logic.js';

let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('tagwerk', 1);
    req.onupgradeneeded = () => {
      for (const s of STORES) req.result.createObjectStore(s, { keyPath: 'id' });
      req.result.createObjectStore('meta');
    };
    req.onsuccess = () => {
      // iOS kann die Verbindung im Hintergrund kappen; dann beim nächsten Zugriff neu öffnen.
      req.result.onclose = () => { opening = null; };
      resolve(req.result);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

async function run(stores, mode, work) {
  let tx;
  try {
    tx = (await open()).transaction(stores, mode);
  } catch (err) {
    if (err.name !== 'InvalidStateError') throw err;
    opening = null;
    tx = (await open()).transaction(stores, mode);
  }
  return new Promise((resolve, reject) => {
    const req = work(tx);
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const all = (store) => run([store], 'readonly', (tx) => tx.objectStore(store).getAll());
export const put = (store, item) => run([store], 'readwrite', (tx) => tx.objectStore(store).put(item));
export const remove = (store, id) => run([store], 'readwrite', (tx) => tx.objectStore(store).delete(id));
export const getMeta = (key) => run(['meta'], 'readonly', (tx) => tx.objectStore('meta').get(key));
export const setMeta = (key, value) =>
  run(['meta'], 'readwrite', (tx) => tx.objectStore('meta').put(value, key));

/** Ersetzt alles in einer einzigen Transaktion: entweder ganz oder gar nicht. */
export const replaceAll = (data) =>
  run(STORES, 'readwrite', (tx) => {
    for (const s of STORES) {
      const store = tx.objectStore(s);
      store.clear();
      for (const item of data[s]) store.put(item);
    }
  });
