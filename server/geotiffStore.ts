import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fromFile, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import proj4 from 'proj4';
import sharp, { type OverlayOptions, type Sharp } from 'sharp';

function getFileDirTag(image: GeoTIFFImage, key: string): unknown {
  const fd = image.fileDirectory as unknown as {
    getValue?: (k: string) => unknown;
    [k: string]: unknown;
  };
  if (typeof fd.getValue === 'function') {
    const val = fd.getValue(key);
    if (val !== undefined) return val;
  }
  return fd[key];
}

const require = createRequire(import.meta.url);
const epsgAll = require('epsg-index/all.json') as Record<
  string,
  { code?: string; name?: string; proj4?: string }
>;

const RASTER_DIR = path.join(os.tmpdir(), 'topopress_rasters');
const INDEX_FILE = path.join(RASTER_DIR, 'index.json');
const MAX_RASTER_COUNT = 16;
const MAX_RASTER_BYTES = 200 * 1024 * 1024; // 200 MB per imagery file
const MAX_INMEM_PIXELS = 4096 * 4096;
const OVERVIEW_MAX_DIM = 3072;
const WORLD_HALF_MERC = 20037508.342789244;

const EPSG_3857_PROJ =
  '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs';
const EPSG_4326_PROJ = '+proj=longlat +datum=WGS84 +no_defs';

export type RasterOverlayKind = 'geotiff' | 'mbtiles';

export interface RasterOverlayMeta {
  id: string;
  kind: RasterOverlayKind;
  name: string;
  filename: string;
  sizeBytes: number;
  width: number;
  height: number;
  bands: number;
  crsCode: string;
  crsName: string;
  bounds: { north: number; south: number; east: number; west: number };
  mercBounds: { minX: number; maxX: number; minY: number; maxY: number };
  minZoom?: number;
  maxZoom?: number;
  tileCount?: number;
  tileFormat?: string;
  createdAt: number;
}

interface StoredRasterRecord extends RasterOverlayMeta {
  filePath: string;
  proj4Def: string;
  nativeBbox: [number, number, number, number]; // [minX, minY, maxX, maxY]
  noData: number | null;
  hasPalette: boolean;
  scaleMax: number;
  scaleMin: number;
}

interface DecodedImageCache {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  isFullRes: boolean;
}

const rasterRecords = new Map<string, StoredRasterRecord>();
const decodedCache = new Map<string, DecodedImageCache>();
const openTiffHandles = new Map<string, { tiff: GeoTIFF; image: GeoTIFFImage }>();
const openMbtilesHandles = new Map<string, DatabaseSync>();
const MAX_DECODED_CACHE = 4;

function ensureRasterDir() {
  if (!fs.existsSync(RASTER_DIR)) {
    fs.mkdirSync(RASTER_DIR, { recursive: true });
  }
}

function isConfinedPath(filePath: string): boolean {
  const safeRoot = path.resolve(RASTER_DIR) + path.sep;
  return path.resolve(filePath).startsWith(safeRoot);
}

function saveIndex() {
  ensureRasterDir();
  const list = Array.from(rasterRecords.values());
  fs.writeFileSync(INDEX_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function loadIndex() {
  ensureRasterDir();
  if (!fs.existsSync(INDEX_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) as StoredRasterRecord[];
    if (!Array.isArray(raw)) return;
    for (const rec of raw) {
      if (
        rec &&
        typeof rec.id === 'string' &&
        /^[a-f0-9]{16,32}$/.test(rec.id) &&
        typeof rec.filePath === 'string' &&
        isConfinedPath(rec.filePath) &&
        fs.existsSync(rec.filePath)
      ) {
        rasterRecords.set(rec.id, {
          ...rec,
          kind: rec.kind === 'mbtiles' ? 'mbtiles' : 'geotiff',
        });
      }
    }
  } catch {
    // Ignore corrupt index file
  }
}

loadIndex();

function toPublicMeta(rec: StoredRasterRecord): RasterOverlayMeta {
  return {
    id: rec.id,
    kind: rec.kind ?? 'geotiff',
    name: rec.name,
    filename: rec.filename,
    sizeBytes: rec.sizeBytes,
    width: rec.width,
    height: rec.height,
    bands: rec.bands,
    crsCode: rec.crsCode,
    crsName: rec.crsName,
    bounds: rec.bounds,
    mercBounds: rec.mercBounds,
    minZoom: rec.minZoom,
    maxZoom: rec.maxZoom,
    tileCount: rec.tileCount,
    tileFormat: rec.tileFormat,
    createdAt: rec.createdAt,
  };
}

export function isValidTiffBuffer(buf: Buffer): boolean {
  if (buf.length < 8) return false;
  const b0 = buf[0];
  const b1 = buf[1];
  const b2 = buf[2];
  const b3 = buf[3];
  // Classic TIFF: II*\0 or MM\0* ; BigTIFF: II+\0 or MM\0+
  const isLE = b0 === 0x49 && b1 === 0x49 && ((b2 === 0x2a && b3 === 0x00) || (b2 === 0x2b && b3 === 0x00));
  const isBE = b0 === 0x4d && b1 === 0x4d && ((b2 === 0x00 && b3 === 0x2a) || (b2 === 0x00 && b3 === 0x2b));
  return isLE || isBE;
}

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');

export function isValidSqliteBuffer(buf: Buffer): boolean {
  if (buf.length < SQLITE_MAGIC.length) return false;
  return buf.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC);
}

function resolveGeoTiffCrs(
  image: GeoTIFFImage,
  bbox: [number, number, number, number]
): { code: string; name: string; proj4Def: string } {
  const geoKeys = (image.getGeoKeys() || {}) as Record<string, number | string | undefined>;
  const projCode = Number(geoKeys.ProjectedCSTypeGeoKey || 0);
  const geogCode = Number(geoKeys.GeographicTypeGeoKey || 0);

  const tryEpsg = (codeNum: number): { code: string; name: string; proj4Def: string } | null => {
    if (!Number.isInteger(codeNum) || codeNum <= 0 || codeNum === 32767) return null;
    if (codeNum === 3857 || codeNum === 900913 || codeNum === 3785) {
      return { code: 'EPSG:3857', name: 'WGS 84 / Web Mercator', proj4Def: EPSG_3857_PROJ };
    }
    if (codeNum === 4326) {
      return { code: 'EPSG:4326', name: 'WGS 84', proj4Def: EPSG_4326_PROJ };
    }
    const entry = epsgAll[String(codeNum)];
    if (entry?.proj4) {
      return {
        code: `EPSG:${codeNum}`,
        name: entry.name || `EPSG:${codeNum}`,
        proj4Def: entry.proj4,
      };
    }
    return null;
  };

  const fromProj = tryEpsg(projCode);
  if (fromProj) return fromProj;

  const fromGeog = tryEpsg(geogCode);
  if (fromGeog) return fromGeog;

  // Heuristic fallback when GeoTIFF has custom/missing EPSG code
  const [minX, minY, maxX, maxY] = bbox;
  if (minX >= -180.5 && maxX <= 180.5 && minY >= -90.5 && maxY <= 90.5) {
    return { code: 'EPSG:4326', name: 'WGS 84 (inferred)', proj4Def: EPSG_4326_PROJ };
  }
  if (
    Math.abs(minX) <= WORLD_HALF_MERC * 1.05 &&
    Math.abs(maxX) <= WORLD_HALF_MERC * 1.05 &&
    Math.abs(minY) <= WORLD_HALF_MERC * 1.05 &&
    Math.abs(maxY) <= WORLD_HALF_MERC * 1.05
  ) {
    return { code: 'EPSG:3857', name: 'Web Mercator (inferred)', proj4Def: EPSG_3857_PROJ };
  }

  throw new Error(
    `Unsupported or missing GeoTIFF CRS (ProjectedCSTypeGeoKey=${projCode || 'none'}, GeographicTypeGeoKey=${geogCode || 'none'}). Please reproject to WGS 84, Web Mercator, UTM, or a standard EPSG State Plane CRS.`
  );
}

function computeEnvelopes(
  nativeBbox: [number, number, number, number],
  proj4Def: string
): {
  bounds: { north: number; south: number; east: number; west: number };
  mercBounds: { minX: number; maxX: number; minY: number; maxY: number };
} {
  const [minX, minY, maxX, maxY] = nativeBbox;
  const toWgs = proj4(proj4Def, EPSG_4326_PROJ);
  const toMerc = proj4(proj4Def, EPSG_3857_PROJ);

  let north = -Infinity;
  let south = Infinity;
  let east = -Infinity;
  let west = Infinity;
  let mMinX = Infinity;
  let mMaxX = -Infinity;
  let mMinY = Infinity;
  let mMaxY = -Infinity;

  const steps = 8;
  for (let iy = 0; iy <= steps; iy++) {
    const ny = minY + ((maxY - minY) * iy) / steps;
    for (let ix = 0; ix <= steps; ix++) {
      const nx = minX + ((maxX - minX) * ix) / steps;
      const [lng, lat] = toWgs.forward([nx, ny]);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        if (lat > north) north = lat;
        if (lat < south) south = lat;
        if (lng > east) east = lng;
        if (lng < west) west = lng;
      }
      const [mx, my] = toMerc.forward([nx, ny]);
      if (Number.isFinite(mx) && Number.isFinite(my)) {
        if (mx < mMinX) mMinX = mx;
        if (mx > mMaxX) mMaxX = mx;
        if (my < mMinY) mMinY = my;
        if (my > mMaxY) mMaxY = my;
      }
    }
  }

  if (
    !Number.isFinite(north) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(west) ||
    south >= north ||
    west >= east
  ) {
    throw new Error('Could not transform GeoTIFF bounding box to geographic coordinates.');
  }

  return {
    bounds: {
      north: Math.min(85, north),
      south: Math.max(-85, south),
      east: Math.min(180, east),
      west: Math.max(-180, west),
    },
    mercBounds: { minX: mMinX, maxX: mMaxX, minY: mMinY, maxY: mMaxY },
  };
}

function estimateScaleRange(
  rasters: ArrayLike<number>[],
  bitsPerSample: number,
  sampleFormat: number,
  noData: number | null,
  hasPalette: boolean
): { scaleMin: number; scaleMax: number } {
  if (hasPalette || (bitsPerSample <= 8 && sampleFormat !== 3)) {
    return { scaleMin: 0, scaleMax: 255 };
  }
  // Sample up to 20,000 pixels to find sensible display stretch for 16-bit / float imagery
  const band0 = rasters[0];
  const len = band0.length;
  const stride = Math.max(1, Math.floor(len / 20000));
  const samples: number[] = [];
  for (let i = 0; i < len; i += stride) {
    const v = Number(band0[i]);
    if (!Number.isFinite(v)) continue;
    if (noData !== null && Math.abs(v - noData) < 1e-6) continue;
    samples.push(v);
  }
  if (samples.length === 0) {
    return { scaleMin: 0, scaleMax: bitsPerSample === 16 ? 65535 : 255 };
  }
  samples.sort((a, b) => a - b);
  const p2 = samples[Math.floor(samples.length * 0.02)];
  const p98 = samples[Math.floor(samples.length * 0.98)];
  if (p98 <= p2) {
    return { scaleMin: 0, scaleMax: bitsPerSample === 16 ? 65535 : 255 };
  }
  // If uint16 imagery is already standard 0..255 values stored in 16-bit container, preserve 0..255
  if (sampleFormat !== 3 && p2 >= 0 && p98 <= 255 && samples[samples.length - 1] <= 255) {
    return { scaleMin: 0, scaleMax: 255 };
  }
  return { scaleMin: p2, scaleMax: p98 };
}

function rastersToRgba(
  rasters: ArrayLike<number>[],
  width: number,
  height: number,
  colorMap: Uint16Array | number[] | undefined,
  noData: number | null,
  scaleMin: number,
  scaleMax: number
): Uint8ClampedArray {
  const count = width * height;
  const rgba = new Uint8ClampedArray(count * 4);
  const bands = rasters.length;
  const range = Math.max(1e-6, scaleMax - scaleMin);
  const isDirectByte = scaleMin === 0 && scaleMax === 255;

  const toByte = (v: number): number => {
    if (isDirectByte) return v < 0 ? 0 : v > 255 ? 255 : v;
    const norm = ((v - scaleMin) / range) * 255;
    return norm < 0 ? 0 : norm > 255 ? 255 : norm;
  };

  if (colorMap && bands >= 1) {
    // TIFF Palette ColorMap stores 3 * N 16-bit entries: all Reds, then all Greens, then all Blues
    const nColors = Math.floor(colorMap.length / 3);
    const b0 = rasters[0];
    for (let i = 0; i < count; i++) {
      const idx = Number(b0[i]);
      const o = i * 4;
      if (!Number.isFinite(idx) || (noData !== null && Math.abs(idx - noData) < 1e-6)) {
        rgba[o + 3] = 0;
        continue;
      }
      const ci = Math.max(0, Math.min(nColors - 1, Math.round(idx)));
      rgba[o] = colorMap[ci] >> 8;
      rgba[o + 1] = colorMap[ci + nColors] >> 8;
      rgba[o + 2] = colorMap[ci + nColors * 2] >> 8;
      rgba[o + 3] = 255;
    }
    return rgba;
  }

  if (bands >= 3) {
    const rBand = rasters[0];
    const gBand = rasters[1];
    const bBand = rasters[2];
    const aBand = bands >= 4 ? rasters[3] : null;
    for (let i = 0; i < count; i++) {
      const rv = Number(rBand[i]);
      const gv = Number(gBand[i]);
      const bv = Number(bBand[i]);
      const o = i * 4;

      if (
        !Number.isFinite(rv) ||
        !Number.isFinite(gv) ||
        !Number.isFinite(bv) ||
        (noData !== null &&
          Math.abs(rv - noData) < 1e-6 &&
          Math.abs(gv - noData) < 1e-6 &&
          Math.abs(bv - noData) < 1e-6)
      ) {
        rgba[o + 3] = 0;
        continue;
      }

      rgba[o] = toByte(rv);
      rgba[o + 1] = toByte(gv);
      rgba[o + 2] = toByte(bv);
      if (aBand) {
        const av = Number(aBand[i]);
        rgba[o + 3] = !Number.isFinite(av) ? 0 : av > 255 ? Math.min(255, av >> 8) : Math.max(0, Math.min(255, av));
      } else {
        rgba[o + 3] = 255;
      }
    }
    return rgba;
  }

  // 1- or 2-band grayscale (+ optional alpha)
  const gBand = rasters[0];
  const aBand = bands === 2 ? rasters[1] : null;
  for (let i = 0; i < count; i++) {
    const v = Number(gBand[i]);
    const o = i * 4;
    if (!Number.isFinite(v) || (noData !== null && Math.abs(v - noData) < 1e-6)) {
      rgba[o + 3] = 0;
      continue;
    }
    const byte = toByte(v);
    rgba[o] = byte;
    rgba[o + 1] = byte;
    rgba[o + 2] = byte;
    if (aBand) {
      const av = Number(aBand[i]);
      rgba[o + 3] = !Number.isFinite(av) ? 0 : av > 255 ? Math.min(255, av >> 8) : Math.max(0, Math.min(255, av));
    } else {
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

async function getOpenTiff(rec: StoredRasterRecord): Promise<{ tiff: GeoTIFF; image: GeoTIFFImage }> {
  const existing = openTiffHandles.get(rec.id);
  if (existing) return existing;
  const tiff = await fromFile(rec.filePath);
  const image = await tiff.getImage();
  const handle = { tiff, image };
  openTiffHandles.set(rec.id, handle);
  return handle;
}

async function getDecodedOverview(rec: StoredRasterRecord): Promise<DecodedImageCache> {
  const cached = decodedCache.get(rec.id);
  if (cached) {
    decodedCache.delete(rec.id);
    decodedCache.set(rec.id, cached);
    return cached;
  }

  const { image } = await getOpenTiff(rec);
  const fullPixels = rec.width * rec.height;
  let targetW = rec.width;
  let targetH = rec.height;
  let isFullRes = true;

  if (fullPixels > MAX_INMEM_PIXELS) {
    const scale = Math.min(OVERVIEW_MAX_DIM / rec.width, OVERVIEW_MAX_DIM / rec.height);
    targetW = Math.max(64, Math.round(rec.width * scale));
    targetH = Math.max(64, Math.round(rec.height * scale));
    isFullRes = false;
  }

  const rasters = (await image.readRasters({
    width: targetW,
    height: targetH,
    resampleMethod: 'bilinear',
  })) as unknown as ArrayLike<number>[];

  const colorMap = rec.hasPalette
    ? (getFileDirTag(image, 'ColorMap') as Uint16Array | number[] | undefined)
    : undefined;
  const rgba = rastersToRgba(
    rasters,
    targetW,
    targetH,
    colorMap,
    rec.noData,
    rec.scaleMin,
    rec.scaleMax
  );

  const entry: DecodedImageCache = { width: targetW, height: targetH, rgba, isFullRes };
  if (decodedCache.size >= MAX_DECODED_CACHE) {
    const oldest = decodedCache.keys().next().value;
    if (oldest) decodedCache.delete(oldest);
  }
  decodedCache.set(rec.id, entry);
  return entry;
}

export async function ingestGeoTiffBuffer(
  buffer: Buffer,
  originalFilename: string
): Promise<RasterOverlayMeta> {
  if (buffer.length === 0) {
    throw new Error('Uploaded GeoTIFF file is empty.');
  }
  if (buffer.length > MAX_RASTER_BYTES) {
    throw new Error('GeoTIFF exceeds the 200 MB upload limit.');
  }
  if (!isValidTiffBuffer(buffer)) {
    throw new Error('File does not appear to be a valid TIFF / GeoTIFF image.');
  }
  if (rasterRecords.size >= MAX_RASTER_COUNT) {
    throw new Error(`Maximum of ${MAX_RASTER_COUNT} GeoTIFF overlays reached. Remove an existing overlay first.`);
  }

  ensureRasterDir();
  const id = crypto.randomBytes(12).toString('hex');
  const filePath = path.join(RASTER_DIR, `${id}.tif`);
  if (!isConfinedPath(filePath)) {
    throw new Error('Invalid storage path.');
  }

  fs.writeFileSync(filePath, buffer);

  try {
    const tiff = await fromFile(filePath);
    const image = await tiff.getImage();
    const width = image.getWidth();
    const height = image.getHeight();
    const bands = image.getSamplesPerPixel();

    if (width < 2 || height < 2) {
      throw new Error('GeoTIFF dimensions are too small.');
    }

    let nativeBbox: [number, number, number, number];
    try {
      const bb = image.getBoundingBox();
      if (!bb || bb.length !== 4 || !bb.every(Number.isFinite)) {
        throw new Error('Missing georeferencing tiepoints or pixel scale.');
      }
      nativeBbox = [bb[0], bb[1], bb[2], bb[3]];
    } catch {
      throw new Error(
        'TIFF is missing GeoTIFF georeferencing metadata (ModelTiepoint / ModelPixelScale). Export as a georeferenced GeoTIFF.'
      );
    }

    const crs = resolveGeoTiffCrs(image, nativeBbox);
    const { bounds, mercBounds } = computeEnvelopes(nativeBbox, crs.proj4Def);

    const noDataRaw = image.getGDALNoData();
    const noData = noDataRaw !== null && Number.isFinite(noDataRaw) ? noDataRaw : null;
    const hasPalette = Boolean(getFileDirTag(image, 'ColorMap'));
    const rawBps = getFileDirTag(image, 'BitsPerSample');
    const bitsPerSample = Array.isArray(rawBps) || ArrayBuffer.isView(rawBps)
      ? Number((rawBps as ArrayLike<number>)[0] ?? 8)
      : Number(rawBps || 8);
    const rawSf = getFileDirTag(image, 'SampleFormat');
    const sampleFormat = Array.isArray(rawSf) || ArrayBuffer.isView(rawSf)
      ? Number((rawSf as ArrayLike<number>)[0] ?? 1)
      : Number(rawSf || 1);

    // Quick overview read to compute accurate display stretch for 16-bit / float GeoTIFFs
    const probeW = Math.min(width, 256);
    const probeH = Math.min(height, 256);
    const probeRasters = (await image.readRasters({
      width: probeW,
      height: probeH,
    })) as unknown as ArrayLike<number>[];
    const { scaleMin, scaleMax } = estimateScaleRange(
      probeRasters,
      bitsPerSample,
      sampleFormat,
      noData,
      hasPalette
    );

    const cleanFilename = path
      .basename(originalFilename || 'imagery.tif')
      .replace(/[^\w.\- ()]+/g, '_')
      .slice(0, 120);
    const displayName = cleanFilename.replace(/\.(geo)?tiff?$/i, '') || 'GeoTIFF Imagery';

    const record: StoredRasterRecord = {
      id,
      kind: 'geotiff',
      name: displayName,
      filename: cleanFilename,
      sizeBytes: buffer.length,
      width,
      height,
      bands,
      crsCode: crs.code,
      crsName: crs.name,
      bounds,
      mercBounds,
      createdAt: Date.now(),
      filePath,
      proj4Def: crs.proj4Def,
      nativeBbox,
      noData,
      hasPalette,
      scaleMin,
      scaleMax,
    };

    rasterRecords.set(id, record);
    openTiffHandles.set(id, { tiff, image });
    saveIndex();

    // Warm overview cache asynchronously so first map tiles are instant
    void getDecodedOverview(record).catch(() => {});

    return toPublicMeta(record);
  } catch (err) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function xyzTileToLngLat(x: number, y: number, z: number): { lng: number; lat: number } {
  const n = 2 ** z;
  const lng = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lng, lat };
}

function sniffTileFormat(data: Uint8Array | Buffer): string | null {
  if (data.length < 4) return null;
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return 'webp';
  }
  if (data[0] === 0x1f && data[1] === 0x8b) return 'pbf'; // gzipped vector tile
  return null;
}

export async function ingestMbTilesBuffer(
  buffer: Buffer,
  originalFilename: string
): Promise<RasterOverlayMeta> {
  if (buffer.length === 0) {
    throw new Error('Uploaded MBTiles file is empty.');
  }
  if (buffer.length > MAX_RASTER_BYTES) {
    throw new Error('MBTiles file exceeds the 200 MB upload limit.');
  }
  if (!isValidSqliteBuffer(buffer)) {
    throw new Error('File does not appear to be a valid SQLite MBTiles archive.');
  }
  if (rasterRecords.size >= MAX_RASTER_COUNT) {
    throw new Error(`Maximum of ${MAX_RASTER_COUNT} imagery overlays reached. Remove an existing overlay first.`);
  }

  ensureRasterDir();
  const id = crypto.randomBytes(12).toString('hex');
  const filePath = path.join(RASTER_DIR, `${id}.mbtiles`);
  if (!isConfinedPath(filePath)) {
    throw new Error('Invalid storage path.');
  }

  fs.writeFileSync(filePath, buffer);
  let db: DatabaseSync | null = null;

  try {
    db = new DatabaseSync(filePath, { readOnly: true });

    const tilesTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = 'tiles'")
      .get() as { name?: string } | undefined;
    if (!tilesTable?.name) {
      throw new Error('SQLite file is missing the required MBTiles "tiles" table.');
    }

    const metaMap = new Map<string, string>();
    const hasMetadata = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = 'metadata'")
      .get() as { name?: string } | undefined;
    if (hasMetadata?.name) {
      const rows = db.prepare('SELECT name, value FROM metadata').all() as Array<{
        name?: unknown;
        value?: unknown;
      }>;
      for (const r of rows) {
        if (typeof r.name === 'string' && r.value !== null && r.value !== undefined) {
          metaMap.set(r.name.toLowerCase(), String(r.value));
        }
      }
    }

    const stats = db
      .prepare(
        'SELECT COUNT(*) AS cnt, MIN(zoom_level) AS minZ, MAX(zoom_level) AS maxZ FROM tiles'
      )
      .get() as { cnt?: number; minZ?: number | null; maxZ?: number | null } | undefined;

    const tileCount = Number(stats?.cnt ?? 0);
    if (!Number.isFinite(tileCount) || tileCount <= 0) {
      throw new Error('Uploaded MBTiles archive contains no imagery tiles.');
    }

    const minZoom = Number.isFinite(Number(stats?.minZ)) ? Number(stats!.minZ) : 0;
    const maxZoom = Number.isFinite(Number(stats?.maxZ)) ? Number(stats!.maxZ) : minZoom;

    // Inspect a sample tile to verify this is raster imagery (PNG/JPEG/WebP), not vector PBF
    const sampleRow = db.prepare('SELECT tile_data FROM tiles LIMIT 1').get() as
      | { tile_data?: Uint8Array }
      | undefined;
    const declaredFmt = (metaMap.get('format') || '').trim().toLowerCase();
    const sniffedFmt = sampleRow?.tile_data ? sniffTileFormat(sampleRow.tile_data) : null;
    if (declaredFmt === 'pbf' || declaredFmt === 'mvt' || sniffedFmt === 'pbf') {
      throw new Error(
        'This MBTiles file contains vector tiles (PBF/MVT). Please upload a raster imagery MBTiles file (PNG, JPEG, or WebP).'
      );
    }
    const tileFormat = sniffedFmt || (declaredFmt === 'jpeg' ? 'jpg' : declaredFmt || 'png');

    // Resolve geographic bounds from metadata or derive directly from tiles at maxZoom
    let bounds: { north: number; south: number; east: number; west: number } | null = null;
    const rawBounds = metaMap.get('bounds');
    if (rawBounds) {
      const parts = rawBounds.split(',').map((s) => Number(s.trim()));
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        const [west, south, east, north] = parts;
        if (east > west && north > south && west >= -180 && east <= 180 && south >= -90 && north <= 90) {
          bounds = {
            west: Math.max(-180, west),
            south: Math.max(-85.05112878, south),
            east: Math.min(180, east),
            north: Math.min(85.05112878, north),
          };
        }
      }
    }

    if (!bounds) {
      const ext = db
        .prepare(
          'SELECT MIN(tile_column) AS minX, MAX(tile_column) AS maxX, MIN(tile_row) AS minTmsY, MAX(tile_row) AS maxTmsY FROM tiles WHERE zoom_level = ?'
        )
        .get(maxZoom) as
        | { minX?: number; maxX?: number; minTmsY?: number; maxTmsY?: number }
        | undefined;
      if (
        ext &&
        Number.isFinite(ext.minX) &&
        Number.isFinite(ext.maxX) &&
        Number.isFinite(ext.minTmsY) &&
        Number.isFinite(ext.maxTmsY)
      ) {
        const maxRow = 2 ** maxZoom - 1;
        const minXyzY = maxRow - Number(ext.maxTmsY);
        const maxXyzY = maxRow - Number(ext.minTmsY);
        const nw = xyzTileToLngLat(Number(ext.minX), minXyzY, maxZoom);
        const se = xyzTileToLngLat(Number(ext.maxX) + 1, maxXyzY + 1, maxZoom);
        bounds = {
          west: Math.max(-180, nw.lng),
          north: Math.min(85.05112878, nw.lat),
          east: Math.min(180, se.lng),
          south: Math.max(-85.05112878, se.lat),
        };
      }
    }

    if (!bounds) {
      throw new Error('Could not determine geographic bounds for this MBTiles archive.');
    }

    const toMerc = proj4(EPSG_4326_PROJ, EPSG_3857_PROJ);
    const [minMercX, minMercY] = toMerc.forward([bounds.west, bounds.south]);
    const [maxMercX, maxMercY] = toMerc.forward([bounds.east, bounds.north]);
    const mercBounds = {
      minX: Math.min(minMercX, maxMercX),
      maxX: Math.max(minMercX, maxMercX),
      minY: Math.min(minMercY, maxMercY),
      maxY: Math.max(minMercY, maxMercY),
    };

    const cleanFilename = path
      .basename(originalFilename || 'imagery.mbtiles')
      .replace(/[^\w.\- ()]+/g, '_')
      .slice(0, 120);
    const metaName = (metaMap.get('name') || '').trim();
    const displayName =
      metaName || cleanFilename.replace(/\.mbtiles$/i, '') || 'MBTiles Imagery';

    const record: StoredRasterRecord = {
      id,
      kind: 'mbtiles',
      name: displayName,
      filename: cleanFilename,
      sizeBytes: buffer.length,
      width: 256,
      height: 256,
      bands: 4,
      crsCode: 'EPSG:3857',
      crsName: 'Web Mercator (MBTiles)',
      bounds,
      mercBounds,
      minZoom,
      maxZoom,
      tileCount,
      tileFormat,
      createdAt: Date.now(),
      filePath,
      proj4Def: EPSG_3857_PROJ,
      nativeBbox: [mercBounds.minX, mercBounds.minY, mercBounds.maxX, mercBounds.maxY],
      noData: null,
      hasPalette: false,
      scaleMin: 0,
      scaleMax: 255,
    };

    rasterRecords.set(id, record);
    openMbtilesHandles.set(id, db);
    saveIndex();

    return toPublicMeta(record);
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export async function ingestImageryBuffer(
  buffer: Buffer,
  originalFilename: string
): Promise<RasterOverlayMeta> {
  const lower = (originalFilename || '').toLowerCase();
  if (lower.endsWith('.mbtiles') || isValidSqliteBuffer(buffer)) {
    return ingestMbTilesBuffer(buffer, originalFilename);
  }
  if (lower.endsWith('.tif') || lower.endsWith('.tiff') || lower.endsWith('.geotiff') || isValidTiffBuffer(buffer)) {
    return ingestGeoTiffBuffer(buffer, originalFilename);
  }
  throw new Error(
    'Unsupported imagery format. Please upload a GeoTIFF (.tif, .tiff) or raster MBTiles (.mbtiles) file.'
  );
}

export function listRasterOverlays(): RasterOverlayMeta[] {
  return Array.from(rasterRecords.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicMeta);
}

export function getRasterOverlay(id: string): RasterOverlayMeta | undefined {
  if (!/^[a-f0-9]{16,32}$/.test(id)) return undefined;
  const rec = rasterRecords.get(id);
  return rec ? toPublicMeta(rec) : undefined;
}

export function deleteRasterOverlay(id: string): boolean {
  if (!/^[a-f0-9]{16,32}$/.test(id)) return false;
  const rec = rasterRecords.get(id);
  if (!rec) return false;
  rasterRecords.delete(id);
  decodedCache.delete(id);
  openTiffHandles.delete(id);
  const openDb = openMbtilesHandles.get(id);
  if (openDb) {
    try {
      openDb.close();
    } catch {
      // Ignore close error
    }
    openMbtilesHandles.delete(id);
  }
  if (isConfinedPath(rec.filePath) && fs.existsSync(rec.filePath)) {
    try {
      fs.unlinkSync(rec.filePath);
    } catch {
      // Ignore unlink error
    }
  }
  saveIndex();
  return true;
}

function tileToMercBounds(z: number, x: number, y: number) {
  const n = 2 ** z;
  const tileSize = (2 * WORLD_HALF_MERC) / n;
  const minX = -WORLD_HALF_MERC + x * tileSize;
  const maxX = minX + tileSize;
  const maxY = WORLD_HALF_MERC - y * tileSize;
  const minY = maxY - tileSize;
  return { minX, maxX, minY, maxY };
}

function mercIntersects(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number }
): boolean {
  return a.maxX > b.minX && a.minX < b.maxX && a.maxY > b.minY && a.minY < b.maxY;
}

function getOpenMbtiles(rec: StoredRasterRecord): DatabaseSync | null {
  const existing = openMbtilesHandles.get(rec.id);
  if (existing) return existing;
  if (!isConfinedPath(rec.filePath) || !fs.existsSync(rec.filePath)) return null;
  try {
    const db = new DatabaseSync(rec.filePath, { readOnly: true });
    openMbtilesHandles.set(rec.id, db);
    return db;
  } catch {
    return null;
  }
}

async function renderMbTilesTileRgba(
  rec: StoredRasterRecord,
  z: number,
  x: number,
  y: number,
  clampedOpacity: number
): Promise<Uint8ClampedArray | null> {
  const db = getOpenMbtiles(rec);
  if (!db) return null;

  const stmt = db.prepare(
    'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1'
  );

  // 1) Try exact (z, x, tmsY)
  const exactTmsY = 2 ** z - 1 - y;
  const exactRow = stmt.get(z, x, exactTmsY) as { tile_data?: Uint8Array } | undefined;
  let pipeline: Sharp | null = null;

  if (exactRow?.tile_data && exactRow.tile_data.length > 0) {
    pipeline = sharp(Buffer.from(exactRow.tile_data)).resize(256, 256, { fit: 'fill' });
  } else {
    // 2) Overzoom fallback: crop & upscale from highest available ancestor tile (up to 6 levels up)
    const minSearchZ = Math.max(rec.minZoom ?? 0, z - 6);
    const startZ = Math.min(z - 1, rec.maxZoom ?? z - 1);
    for (let az = startZ; az >= minSearchZ; az--) {
      const shift = z - az;
      const factor = 2 ** shift;
      const ax = Math.floor(x / factor);
      const ay = Math.floor(y / factor);
      const aTmsY = 2 ** az - 1 - ay;
      const row = stmt.get(az, ax, aTmsY) as { tile_data?: Uint8Array } | undefined;
      if (row?.tile_data && row.tile_data.length > 0) {
        const srcBuf = Buffer.from(row.tile_data);
        const meta = await sharp(srcBuf).metadata();
        const srcW = meta.width || 256;
        const srcH = meta.height || 256;
        const subX = x - ax * factor;
        const subY = y - ay * factor;
        const left = Math.min(srcW - 1, Math.floor((subX / factor) * srcW));
        const top = Math.min(srcH - 1, Math.floor((subY / factor) * srcH));
        const width = Math.max(1, Math.min(srcW - left, Math.ceil(srcW / factor)));
        const height = Math.max(1, Math.min(srcH - top, Math.ceil(srcH / factor)));
        pipeline = sharp(srcBuf)
          .extract({ left, top, width, height })
          .resize(256, 256, { fit: 'fill', kernel: sharp.kernel.cubic });
        break;
      }
    }
  }

  if (!pipeline) return null;

  try {
    const rawBuf = await pipeline.ensureAlpha().raw().toBuffer();
    if (rawBuf.length !== 256 * 256 * 4) return null;
    const out = new Uint8ClampedArray(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    if (clampedOpacity < 0.999) {
      for (let i = 3; i < out.length; i += 4) {
        out[i] = Math.round(out[i] * clampedOpacity);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Renders a geodetically reprojected 256x256 RGBA buffer for tile (z, x, y) from a stored imagery overlay (GeoTIFF or MBTiles).
 * Returns null if the tile does not intersect the overlay or contains only transparent pixels.
 */
export async function renderRasterTileRgba(
  id: string,
  z: number,
  x: number,
  y: number,
  opacity = 1
): Promise<Uint8ClampedArray | null> {
  if (!/^[a-f0-9]{16,32}$/.test(id)) return null;
  const rec = rasterRecords.get(id);
  if (!rec) return null;

  const tileMerc = tileToMercBounds(z, x, y);
  if (!mercIntersects(tileMerc, rec.mercBounds)) {
    return null;
  }

  const clampedOpacity = Math.max(0, Math.min(1, opacity));
  if (clampedOpacity <= 0.001) return null;

  if (rec.kind === 'mbtiles') {
    return renderMbTilesTileRgba(rec, z, x, y, clampedOpacity);
  }

  const [natMinX, natMinY, natMaxX, natMaxY] = rec.nativeBbox;
  const natSpanX = natMaxX - natMinX;
  const natSpanY = natMaxY - natMinY;
  if (natSpanX <= 0 || natSpanY <= 0) return null;

  // Build 17x17 control grid mapping tile pixel coordinates -> GeoTIFF native pixel coordinates
  const GRID = 17;
  const STEP = 16; // 16 * 16 = 256
  const gx = new Float64Array(GRID * GRID);
  const gy = new Float64Array(GRID * GRID);
  const isNativeMerc = rec.crsCode === 'EPSG:3857';
  const toNative = isNativeMerc ? null : proj4(EPSG_3857_PROJ, rec.proj4Def);

  const tileSpanX = tileMerc.maxX - tileMerc.minX;
  const tileSpanY = tileMerc.maxY - tileMerc.minY;

  let minNatPx = Infinity;
  let maxNatPx = -Infinity;
  let minNatPy = Infinity;
  let maxNatPy = -Infinity;

  for (let r = 0; r < GRID; r++) {
    const py = r === GRID - 1 ? 255.5 : r * STEP + 0.5;
    const my = tileMerc.maxY - (py / 256) * tileSpanY;
    for (let c = 0; c < GRID; c++) {
      const px = c === GRID - 1 ? 255.5 : c * STEP + 0.5;
      const mx = tileMerc.minX + (px / 256) * tileSpanX;
      let nx: number;
      let ny: number;
      if (toNative) {
        const pt = toNative.forward([mx, my]);
        nx = pt[0];
        ny = pt[1];
      } else {
        nx = mx;
        ny = my;
      }
      const natPx = ((nx - natMinX) / natSpanX) * rec.width;
      const natPy = ((natMaxY - ny) / natSpanY) * rec.height;
      const idx = r * GRID + c;
      gx[idx] = natPx;
      gy[idx] = natPy;
      if (natPx < minNatPx) minNatPx = natPx;
      if (natPx > maxNatPx) maxNatPx = natPx;
      if (natPy < minNatPy) minNatPy = natPy;
      if (natPy > maxNatPy) maxNatPy = natPy;
    }
  }

  // Fast reject if reprojected tile corners miss the native raster extent
  if (maxNatPx < 0 || minNatPx >= rec.width || maxNatPy < 0 || minNatPy >= rec.height) {
    return null;
  }

  const overview = await getDecodedOverview(rec);

  // Use exact native-res window read for huge GeoTIFFs when zoomed in close
  let srcRgba = overview.rgba;
  let srcW = overview.width;
  let srcH = overview.height;
  let offsetPxX = 0;
  let offsetPxY = 0;
  let scalePxX = srcW / rec.width;
  let scalePxY = srcH / rec.height;

  if (!overview.isFullRes) {
    const winX0 = Math.max(0, Math.floor(minNatPx) - 2);
    const winY0 = Math.max(0, Math.floor(minNatPy) - 2);
    const winX1 = Math.min(rec.width, Math.ceil(maxNatPx) + 2);
    const winY1 = Math.min(rec.height, Math.ceil(maxNatPy) + 2);
    const winW = winX1 - winX0;
    const winH = winY1 - winY0;
    if (winW > 1 && winH > 1 && winW <= 1536 && winH <= 1536) {
      try {
        const { image } = await getOpenTiff(rec);
        const readW = Math.min(winW, 512);
        const readH = Math.min(winH, 512);
        const rasters = (await image.readRasters({
          window: [winX0, winY0, winX1, winY1],
          width: readW,
          height: readH,
          resampleMethod: 'bilinear',
        })) as unknown as ArrayLike<number>[];
        const colorMap = rec.hasPalette
          ? (getFileDirTag(image, 'ColorMap') as Uint16Array | number[] | undefined)
          : undefined;
        srcRgba = rastersToRgba(
          rasters,
          readW,
          readH,
          colorMap,
          rec.noData,
          rec.scaleMin,
          rec.scaleMax
        );
        srcW = readW;
        srcH = readH;
        offsetPxX = winX0;
        offsetPxY = winY0;
        scalePxX = readW / winW;
        scalePxY = readH / winH;
      } catch {
        // Fallback to overview buffer if windowed read fails
      }
    }
  }

  const out = new Uint8ClampedArray(256 * 256 * 4);
  let hasOpaque = false;

  // Bilinearly warp each 16x16 cell using the 17x17 control grid
  for (let cellY = 0; cellY < 16; cellY++) {
    const row0 = cellY * GRID;
    const row1 = (cellY + 1) * GRID;
    for (let cellX = 0; cellX < 16; cellX++) {
      const x00 = gx[row0 + cellX];
      const x10 = gx[row0 + cellX + 1];
      const x01 = gx[row1 + cellX];
      const x11 = gx[row1 + cellX + 1];

      const y00 = gy[row0 + cellX];
      const y10 = gy[row0 + cellX + 1];
      const y01 = gy[row1 + cellX];
      const y11 = gy[row1 + cellX + 1];

      // Quick cell-level culling
      const cMinX = Math.min(x00, x10, x01, x11);
      const cMaxX = Math.max(x00, x10, x01, x11);
      const cMinY = Math.min(y00, y10, y01, y11);
      const cMaxY = Math.max(y00, y10, y01, y11);
      if (cMaxX < 0 || cMinX >= rec.width || cMaxY < 0 || cMinY >= rec.height) {
        continue;
      }

      for (let dy = 0; dy < 16; dy++) {
        const ty = dy / 16;
        const leftX = x00 + (x01 - x00) * ty;
        const rightX = x10 + (x11 - x10) * ty;
        const leftY = y00 + (y01 - y00) * ty;
        const rightY = y10 + (y11 - y10) * ty;
        const outRowBase = (cellY * 16 + dy) * 256 + cellX * 16;

        for (let dx = 0; dx < 16; dx++) {
          const tx = dx / 16;
          const natPx = leftX + (rightX - leftX) * tx;
          const natPy = leftY + (rightY - leftY) * tx;

          if (natPx < 0 || natPx >= rec.width || natPy < 0 || natPy >= rec.height) {
            continue;
          }

          const sx = (natPx - offsetPxX) * scalePxX - 0.5;
          const sy = (natPy - offsetPxY) * scalePxY - 0.5;

          const ix0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
          const iy0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
          const ix1 = Math.min(srcW - 1, ix0 + 1);
          const iy1 = Math.min(srcH - 1, iy0 + 1);
          const fx = Math.max(0, Math.min(1, sx - ix0));
          const fy = Math.max(0, Math.min(1, sy - iy0));

          const o00 = (iy0 * srcW + ix0) * 4;
          const o10 = (iy0 * srcW + ix1) * 4;
          const o01 = (iy1 * srcW + ix0) * 4;
          const o11 = (iy1 * srcW + ix1) * 4;

          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          const a00 = srcRgba[o00 + 3];
          const a10 = srcRgba[o10 + 3];
          const a01 = srcRgba[o01 + 3];
          const a11 = srcRgba[o11 + 3];

          const alphaSum = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
          if (alphaSum < 1) continue;

          // Premultiplied bilinear blend avoids dark fringes at NoData borders
          const pa00 = a00 * w00;
          const pa10 = a10 * w10;
          const pa01 = a01 * w01;
          const pa11 = a11 * w11;

          const outIdx = (outRowBase + dx) * 4;
          out[outIdx] = (srcRgba[o00] * pa00 + srcRgba[o10] * pa10 + srcRgba[o01] * pa01 + srcRgba[o11] * pa11) / alphaSum;
          out[outIdx + 1] =
            (srcRgba[o00 + 1] * pa00 + srcRgba[o10 + 1] * pa10 + srcRgba[o01 + 1] * pa01 + srcRgba[o11 + 1] * pa11) /
            alphaSum;
          out[outIdx + 2] =
            (srcRgba[o00 + 2] * pa00 + srcRgba[o10 + 2] * pa10 + srcRgba[o01 + 2] * pa01 + srcRgba[o11 + 2] * pa11) /
            alphaSum;
          out[outIdx + 3] = alphaSum * clampedOpacity;
          hasOpaque = true;
        }
      }
    }
  }

  return hasOpaque ? out : null;
}

export async function renderRasterTilePng(
  id: string,
  z: number,
  x: number,
  y: number
): Promise<Buffer | null> {
  const rgba = await renderRasterTileRgba(id, z, x, y, 1);
  if (!rgba) return null;
  return sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
    raw: { width: 256, height: 256, channels: 4 },
  })
    .png({ compressionLevel: 4 })
    .toBuffer();
}

export interface OverlayBakeSpec {
  id: string;
  opacity: number;
}

/**
 * Composites any overlapping GeoTIFF overlays on top of a fetched base tile buffer
 * for MBTiles baking. Fast-paths untouched baseBuffer when no GeoTIFF intersects the tile.
 */
export async function compositeOverlaysOnTile(
  baseBuffer: Buffer | null,
  format: 'jpg' | 'png',
  z: number,
  x: number,
  y: number,
  overlays: OverlayBakeSpec[]
): Promise<Buffer | null> {
  if (!overlays || overlays.length === 0) return baseBuffer;

  const tileMerc = tileToMercBounds(z, x, y);
  const matching: OverlayBakeSpec[] = [];
  for (const ov of overlays) {
    const rec = rasterRecords.get(ov.id);
    if (rec && mercIntersects(tileMerc, rec.mercBounds)) {
      matching.push(ov);
    }
  }
  if (matching.length === 0) return baseBuffer;

  const compositeInputs: OverlayOptions[] = [];
  for (const ov of matching) {
    const rgba = await renderRasterTileRgba(ov.id, z, x, y, ov.opacity);
    if (rgba) {
      compositeInputs.push({
        input: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength),
        raw: { width: 256, height: 256, channels: 4 },
        blend: 'over',
      });
    }
  }

  if (compositeInputs.length === 0) return baseBuffer;

  let pipeline: Sharp;
  if (baseBuffer) {
    pipeline = sharp(baseBuffer).resize(256, 256, { fit: 'fill' }).ensureAlpha();
  } else {
    pipeline = sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: format === 'png' ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 241, g: 245, b: 249, alpha: 1 },
      },
    });
  }

  pipeline = pipeline.composite(compositeInputs);

  if (format === 'png') {
    return pipeline.png({ compressionLevel: 5 }).toBuffer();
  }
  return pipeline.flatten({ background: '#f1f5f9' }).jpeg({ quality: 88 }).toBuffer();
}
