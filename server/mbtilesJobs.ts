import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface MbtilesJobConfig {
  name: string;
  description: string;
  sourceId: string;
  customTemplate?: string;
  format: 'jpg' | 'png';
  type?: 'baselayer' | 'overlay';
  bounds: { north: number; south: number; east: number; west: number };
  minZoom: number;
  maxZoom: number;
}

export interface MbtilesJobState {
  id: string;
  status: 'running' | 'ready' | 'error' | 'cancelled';
  name: string;
  filename: string;
  filePath: string;
  total: number;
  completed: number;
  written: number;
  failed: number;
  sizeBytes: number;
  error: string | null;
  createdAt: number;
  abortController: AbortController;
}

export const MAX_MBTILES_EXPORT_TILES = 50000;
export const MAX_MBTILES_ZOOM = 20;

const JOB_DIR = path.join(os.tmpdir(), 'topopress_mbtiles');
const jobs = new Map<string, MbtilesJobState>();

function ensureJobDir() {
  if (!fs.existsSync(JOB_DIR)) {
    fs.mkdirSync(JOB_DIR, { recursive: true });
  }
}

const JOB_RETENTION_MS = 20 * 60 * 1000;

function cleanupOldJobs() {
  const cutoff = Date.now() - JOB_RETENTION_MS;
  const activeFilePaths = new Set<string>();
  for (const [id, job] of jobs.entries()) {
    if (job.status === 'running') {
      activeFilePaths.add(path.resolve(job.filePath));
      continue;
    }
    if (job.createdAt < cutoff) {
      try {
        if (fs.existsSync(job.filePath)) fs.unlinkSync(job.filePath);
      } catch {
        // Ignore cleanup errors
      }
      jobs.delete(id);
    } else {
      activeFilePaths.add(path.resolve(job.filePath));
    }
  }

  // Also sweep orphaned .mbtiles files left on disk from prior server restarts
  try {
    if (!fs.existsSync(JOB_DIR)) return;
    const safeRoot = path.resolve(JOB_DIR) + path.sep;
    for (const entry of fs.readdirSync(JOB_DIR)) {
      if (!entry.endsWith('.mbtiles')) continue;
      const fullPath = path.resolve(JOB_DIR, entry);
      if (!fullPath.startsWith(safeRoot) || activeFilePaths.has(fullPath)) continue;
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // Ignore individual file errors
      }
    }
  } catch {
    // Ignore directory scan errors
  }
}

cleanupOldJobs();

function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export function enumerateJobTiles(
  bounds: { north: number; south: number; east: number; west: number },
  minZoom: number,
  maxZoom: number
): { tiles: Array<{ z: number; x: number; y: number }>; totalCount: number } {
  let totalCount = 0;
  const tiles: Array<{ z: number; x: number; y: number }> = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const nw = lngLatToTile(bounds.west, bounds.north, z);
    const se = lngLatToTile(bounds.east, bounds.south, z);
    const count = (se.x - nw.x + 1) * (se.y - nw.y + 1);
    totalCount += count;
    if (totalCount <= MAX_MBTILES_EXPORT_TILES) {
      for (let y = nw.y; y <= se.y; y++) {
        for (let x = nw.x; x <= se.x; x++) {
          tiles.push({ z, x, y });
        }
      }
    }
  }
  return { tiles, totalCount };
}

export function getJob(id: string): MbtilesJobState | undefined {
  if (!/^[a-f0-9]{16,32}$/.test(id)) return undefined;
  return jobs.get(id);
}

export function cancelJob(id: string): boolean {
  const job = getJob(id);
  if (!job) return false;
  job.abortController.abort();
  job.status = 'cancelled';
  setTimeout(() => {
    try {
      if (fs.existsSync(job.filePath)) fs.unlinkSync(job.filePath);
    } catch {
      // Ignore cleanup errors
    }
    jobs.delete(id);
  }, 1500);
  return true;
}

export function startMbtilesJob(
  config: MbtilesJobConfig,
  fetchTileBuffer: (z: number, x: number, y: number, signal: AbortSignal) => Promise<Buffer | null>
): MbtilesJobState {
  cleanupOldJobs();
  ensureJobDir();

  const { tiles, totalCount } = enumerateJobTiles(config.bounds, config.minZoom, config.maxZoom);
  if (totalCount === 0) {
    throw new Error('Selected area contains 0 tiles.');
  }
  if (totalCount > MAX_MBTILES_EXPORT_TILES) {
    throw new Error(
      `Selection requires ${totalCount.toLocaleString()} tiles (maximum ${MAX_MBTILES_EXPORT_TILES.toLocaleString()}). Reduce Max Zoom or shrink the area.`
    );
  }

  const id = crypto.randomBytes(12).toString('hex');
  const safeBase =
    config.name
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'topopress_export';
  const filePath = path.resolve(JOB_DIR, `${id}.mbtiles`);
  if (!filePath.startsWith(JOB_DIR + path.sep)) {
    throw new Error('Invalid output path.');
  }

  const job: MbtilesJobState = {
    id,
    status: 'running',
    name: config.name,
    filename: `${safeBase}.mbtiles`,
    filePath,
    total: tiles.length,
    completed: 0,
    written: 0,
    failed: 0,
    sizeBytes: 0,
    error: null,
    createdAt: Date.now(),
    abortController: new AbortController(),
  };

  jobs.set(id, job);

  // Run asynchronous disk-backed SQLite packager so HTTP responds immediately with jobId
  void (async () => {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(filePath);
      db.exec(`
        PRAGMA synchronous = OFF;
        PRAGMA journal_mode = MEMORY;
        CREATE TABLE metadata (name text, value text);
        CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);
        CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
      `);

      const centerLng = (config.bounds.west + config.bounds.east) / 2;
      const centerLat = (config.bounds.north + config.bounds.south) / 2;
      const boundsStr = `${config.bounds.west.toFixed(6)},${config.bounds.south.toFixed(6)},${config.bounds.east.toFixed(6)},${config.bounds.north.toFixed(6)}`;

      const metaStmt = db.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
      const metaEntries: [string, string][] = [
        ['name', String(config.name || 'TopoPress Export').slice(0, 120)],
        ['type', config.type === 'overlay' ? 'overlay' : 'baselayer'],
        ['version', '1.3'],
        ['description', String(config.description || 'Exported with TopoPress').slice(0, 300)],
        ['format', config.format === 'png' ? 'png' : 'jpg'],
        ['bounds', boundsStr],
        ['center', `${centerLng.toFixed(6)},${centerLat.toFixed(6)},${config.minZoom}`],
        ['minzoom', String(config.minZoom)],
        ['maxzoom', String(config.maxZoom)],
      ];
      for (const [k, v] of metaEntries) {
        metaStmt.run(k, v);
      }

      const insertTileStmt = db.prepare(
        'INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'
      );

      // Process in chunks of 120 tiles with 14 concurrent fetchers and batched SQLite commits
      const CHUNK_SIZE = 120;
      const CONCURRENCY = 14;

      for (let start = 0; start < tiles.length; start += CHUNK_SIZE) {
        if (job.abortController.signal.aborted) break;
        const slice = tiles.slice(start, start + CHUNK_SIZE);
        const fetched: Array<{ z: number; x: number; y: number; buf: Buffer }> = [];

        let cursor = 0;
        const workers = Array.from({ length: Math.min(CONCURRENCY, slice.length) }, async () => {
          while (cursor < slice.length) {
            if (job.abortController.signal.aborted) return;
            const tc = slice[cursor++];
            try {
              const buf = await fetchTileBuffer(tc.z, tc.x, tc.y, job.abortController.signal);
              if (buf && buf.length > 0) {
                fetched.push({ z: tc.z, x: tc.x, y: tc.y, buf });
              } else {
                job.failed++;
              }
            } catch {
              job.failed++;
            }
            job.completed++;
          }
        });
        await Promise.all(workers);

        if (job.abortController.signal.aborted) break;

        if (fetched.length > 0) {
          db.exec('BEGIN TRANSACTION');
          for (const item of fetched) {
            // MBTiles 1.3 specification requires TMS Y-flip
            const tmsY = (1 << item.z) - 1 - item.y;
            insertTileStmt.run(item.z, item.x, tmsY, item.buf);
            job.written++;
          }
          db.exec('COMMIT');
        }
      }

      db.close();
      db = null;

      if (job.abortController.signal.aborted) {
        job.status = 'cancelled';
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return;
      }

      if (job.written === 0) {
        job.status = 'error';
        job.error = 'No imagery tiles were returned by the map source for this zoom range.';
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return;
      }

      const stat = fs.statSync(filePath);
      job.sizeBytes = stat.size;
      job.status = 'ready';
    } catch (err) {
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
      }
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // Ignore cleanup error
        }
      }
      if (!job.abortController.signal.aborted) {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : 'Failed to build MBTiles archive.';
      }
    }
  })();

  return job;
}
