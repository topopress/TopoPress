import type { BaseLayerSource, DownloadedTileSet, VectorLayer } from '../types/map';

const DB_NAME = 'topopress-workspace-db';
const DB_VERSION = 1;

const STORE_TILE_SETS = 'tileSets';
const STORE_TILES = 'tiles';
const STORE_VECTORS = 'vectorLayers';
const STORE_CUSTOM_SOURCES = 'customSources';

export interface StoredTileRecord {
  key: string; // `${setId}/${z}/${x}/${y}`
  setId: string;
  z: number;
  x: number;
  y: number;
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TILE_SETS)) {
        db.createObjectStore(STORE_TILE_SETS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_TILES)) {
        const store = db.createObjectStore(STORE_TILES, { keyPath: 'key' });
        store.createIndex('by_setId', 'setId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_VECTORS)) {
        db.createObjectStore(STORE_VECTORS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CUSTOM_SOURCES)) {
        db.createObjectStore(STORE_CUSTOM_SOURCES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// --- Tile Sets ---

export async function listTileSets(): Promise<DownloadedTileSet[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_TILE_SETS, 'readonly');
  const items = await reqPromise<DownloadedTileSet[]>(tx.objectStore(STORE_TILE_SETS).getAll());
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveTileSetWithBlobs(
  tileSet: DownloadedTileSet,
  tiles: Array<{ z: number; x: number; y: number; blob: Blob }>
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_TILE_SETS, STORE_TILES], 'readwrite');
  tx.objectStore(STORE_TILE_SETS).put(tileSet);
  const tileStore = tx.objectStore(STORE_TILES);
  for (const t of tiles) {
    const rec: StoredTileRecord = {
      key: `${tileSet.id}/${t.z}/${t.x}/${t.y}`,
      setId: tileSet.id,
      z: t.z,
      x: t.x,
      y: t.y,
      blob: t.blob,
    };
    tileStore.put(rec);
  }
  await txDone(tx);
}

export async function updateTileSetMeta(tileSet: DownloadedTileSet): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_TILE_SETS, 'readwrite');
  tx.objectStore(STORE_TILE_SETS).put(tileSet);
  await txDone(tx);
}

export async function deleteTileSet(setId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_TILE_SETS, STORE_TILES], 'readwrite');
  tx.objectStore(STORE_TILE_SETS).delete(setId);
  const index = tx.objectStore(STORE_TILES).index('by_setId');
  const cursorReq = index.openKeyCursor(IDBKeyRange.only(setId));
  await new Promise<void>((resolve, reject) => {
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        tx.objectStore(STORE_TILES).delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
  await txDone(tx);
}

export async function getTileBlob(
  setId: string,
  z: number,
  x: number,
  y: number
): Promise<Blob | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_TILES, 'readonly');
  const rec = await reqPromise<StoredTileRecord | undefined>(
    tx.objectStore(STORE_TILES).get(`${setId}/${z}/${x}/${y}`)
  );
  return rec ? rec.blob : null;
}

export async function getAllTilesForSet(setId: string): Promise<StoredTileRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_TILES, 'readonly');
  const index = tx.objectStore(STORE_TILES).index('by_setId');
  return reqPromise<StoredTileRecord[]>(index.getAll(IDBKeyRange.only(setId)));
}

// --- Vector Layers ---

export async function listVectorLayers(): Promise<VectorLayer[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_VECTORS, 'readonly');
  const items = await reqPromise<VectorLayer[]>(tx.objectStore(STORE_VECTORS).getAll());
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveVectorLayer(layer: VectorLayer): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_VECTORS, 'readwrite');
  tx.objectStore(STORE_VECTORS).put(layer);
  await txDone(tx);
}

export async function deleteVectorLayer(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_VECTORS, 'readwrite');
  tx.objectStore(STORE_VECTORS).delete(id);
  await txDone(tx);
}

// --- Custom Base Sources ---

export async function listCustomBaseSources(): Promise<BaseLayerSource[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_CUSTOM_SOURCES, 'readonly');
  return reqPromise<BaseLayerSource[]>(tx.objectStore(STORE_CUSTOM_SOURCES).getAll());
}

export async function saveCustomBaseSource(source: BaseLayerSource): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CUSTOM_SOURCES, 'readwrite');
  tx.objectStore(STORE_CUSTOM_SOURCES).put(source);
  await txDone(tx);
}

export async function deleteCustomBaseSource(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CUSTOM_SOURCES, 'readwrite');
  tx.objectStore(STORE_CUSTOM_SOURCES).delete(id);
  await txDone(tx);
}
