import express from 'express';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import initSqlJs from 'sql.js';
import {
  generateContours,
  sampleVertexElevations,
  type ElevationSourceId,
} from './server/contours.ts';
import {
  compositeOverlaysOnTile,
  deleteRasterOverlay,
  ingestImageryBuffer,
  listRasterOverlays,
  renderRasterTilePng,
  type OverlayBakeSpec,
} from './server/geotiffStore.ts';
import {
  cancelJob,
  getJob,
  MAX_MBTILES_ZOOM,
  startMbtilesJob,
} from './server/mbtilesJobs.ts';
import { getAllNadCoordinateSystems } from './server/nadCrs.ts';
import {
  getOpenLandAuthStatus,
  loginOpenLandUser,
  logoutOpenLandUser,
  type OpenLandCountyInfo,
} from './server/openland.ts';
import {
  fetchNormalizedOpenLandParcelDetail,
  queryParcelsForBounds,
  type ParcelSourcePreference,
} from './server/parcels.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '50mb' }));

// Convert XYZ tile coordinates to Bing VirtualEarth quadkey
function tileToQuadkey(x: number, y: number, z: number): string {
  let quadkey = '';
  for (let i = z; i > 0; i--) {
    let digit = 0;
    const mask = 1 << (i - 1);
    if ((x & mask) !== 0) digit += 1;
    if ((y & mask) !== 0) digit += 2;
    quadkey += digit.toString();
  }
  return quadkey;
}

// Bounded LRU cache for proxied tiles so panning, printing, and exports are snappy
interface CachedTile {
  buffer: Buffer;
  contentType: string;
  ts: number;
}
const MAX_CACHE_ENTRIES = 3500;
const MAX_CACHE_BYTES = 96 * 1024 * 1024; // 96 MB memory cap
const tileCache = new Map<string, CachedTile>();
let tileCacheBytes = 0;

function getCachedTile(key: string): CachedTile | undefined {
  const entry = tileCache.get(key);
  if (!entry) return undefined;
  // Refresh LRU order
  tileCache.delete(key);
  tileCache.set(key, entry);
  return entry;
}

function setCachedTile(key: string, entry: CachedTile): void {
  const existing = tileCache.get(key);
  if (existing) {
    tileCacheBytes -= existing.buffer.length;
    tileCache.delete(key);
  }
  while (
    tileCache.size > 0 &&
    (tileCache.size >= MAX_CACHE_ENTRIES || tileCacheBytes + entry.buffer.length > MAX_CACHE_BYTES)
  ) {
    const oldest = tileCache.entries().next().value;
    if (!oldest) break;
    tileCacheBytes -= oldest[1].buffer.length;
    tileCache.delete(oldest[0]);
  }
  tileCache.set(key, entry);
  tileCacheBytes += entry.buffer.length;
}

// Lightweight concurrency limiter so we never overwhelm USGS dynamic rendering servers
function createConcurrencyLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await task();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const usgs3DepLimiter = createConcurrencyLimiter(4);
const usgsCartoLimiter = createConcurrencyLimiter(8);
const inFlightMetatiles = new Map<string, Promise<void>>();
const inFlightTiles = new Map<string, Promise<CachedTile | null>>();

// Strict SSRF IP check for user-supplied custom tile servers
function isPrivateOrBlockedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  const normalized = ip.toLowerCase();
  if (
    normalized === '::1' ||
    normalized === '::' ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:10.') ||
    normalized.startsWith('::ffff:192.168.') ||
    normalized.startsWith('::ffff:169.254.')
  ) {
    return true;
  }
  return false;
}

async function validatePublicHttpsUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS tile URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked local hostname.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('Blocked private IP address.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error('Hostname could not be resolved.');
  }
  for (const rec of records) {
    if (isPrivateOrBlockedIp(rec.address)) {
      throw new Error('Resolved IP address is private or restricted.');
    }
  }
  return parsed;
}

function tileToMercatorBbox(z: number, x: number, y: number, spanTiles = 1): string {
  const originShift = 20037508.342789244;
  const tileSpan = (2 * originShift) / Math.pow(2, z);
  const xmin = -originShift + x * tileSpan;
  const xmax = xmin + tileSpan * spanTiles;
  const ymax = originShift - y * tileSpan;
  const ymin = ymax - tileSpan * spanTiles;
  return `${xmin},${ymin},${xmax},${ymax}`;
}

function buildUsgs3DepWmsUrl(
  layerName: string,
  z: number,
  x: number,
  y: number,
  spanTiles = 1
): string {
  const bbox = tileToMercatorBbox(z, x, y, spanTiles);
  const px = 256 * spanTiles;
  return `https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${encodeURIComponent(layerName)}&STYLES=&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg`;
}

function buildArcGisDynamicOverlayUrl(
  serviceBaseUrl: string,
  z: number,
  x: number,
  y: number,
  spanTiles = 1
): string {
  const bbox = tileToMercatorBbox(z, x, y, spanTiles);
  const px = 256 * spanTiles;
  return `${serviceBaseUrl}/export?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${px},${px}&dpi=96&format=png32&transparent=true&f=image`;
}

const USGS_3DEP_WMS_LAYERS: Record<string, string> = {
  'usgs-hillshade-multidirectional': '3DEPElevation:Hillshade Multidirectional',
  'usgs-hillshade-gray': '3DEPElevation:Hillshade Gray',
  'usgs-hillshade-tinted': '3DEPElevation:Hillshade Elevation Tinted',
  'usgs-slope-map': '3DEPElevation:Slope Map',
};

const USGS_CARTO_SERVICE_URLS: Record<string, string> = {
  'usgs-transportation': 'https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer',
  'usgs-nhd': 'https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer',
  'usgs-contours': 'https://carto.nationalmap.gov/arcgis/rest/services/contours/MapServer',
  'usgs-geonames': 'https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer',
  'usgs-govunits': 'https://carto.nationalmap.gov/arcgis/rest/services/govunits/MapServer',
  'usgs-structures': 'https://carto.nationalmap.gov/arcgis/rest/services/structures/MapServer',
  'usgs-wbd': 'https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer',
  'usgs-map-indices': 'https://carto.nationalmap.gov/arcgis/rest/services/map_indices/MapServer',
};

function isDynamicMetatileSource(source: string): boolean {
  return source in USGS_3DEP_WMS_LAYERS || source in USGS_CARTO_SERVICE_URLS;
}

function getTileTimeoutMs(source: string, defaultMs: number): number {
  if (source in USGS_3DEP_WMS_LAYERS) return 28000;
  if (source in USGS_CARTO_SERVICE_URLS) return 18000;
  return defaultMs;
}

function buildAllowlistedTileUrl(source: string, z: number, x: number, y: number): string | null {
  const shard4 = (x + y) % 4;
  const shard3 = ['a', 'b', 'c'][(x + y) % 3];
  switch (source) {
    case 'google-imagery':
      return `https://mt${shard4}.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`;
    case 'bing-aerial': {
      const qk = tileToQuadkey(x, y, z);
      return `https://ecn.t${shard4}.tiles.virtualearth.net/tiles/a${qk}.jpeg?g=14123`;
    }
    case 'bing-hybrid': {
      const qk = tileToQuadkey(x, y, z);
      return `https://ecn.t${shard4}.tiles.virtualearth.net/tiles/h${qk}.jpeg?g=14123`;
    }
    case 'usgs-topo':
      return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-imagery-only':
      return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-shaded-relief':
      return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-scanned-quads':
      return `https://services.arcgisonline.com/arcgis/rest/services/USA_Topo_Maps/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-imagery-topo':
      // USGS retired USGSImageryTopo on Nov 16, 2026; use active USGSImageryOnly as base
      // (composited with USGS hydrography, roads, and place labels in fetchUsgsImageryTopoTile)
      return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-hillshade-multidirectional':
      return buildUsgs3DepWmsUrl('3DEPElevation:Hillshade Multidirectional', z, x, y);
    case 'usgs-hillshade-gray':
      return buildUsgs3DepWmsUrl('3DEPElevation:Hillshade Gray', z, x, y);
    case 'usgs-hillshade-tinted':
      return buildUsgs3DepWmsUrl('3DEPElevation:Hillshade Elevation Tinted', z, x, y);
    case 'usgs-slope-map':
      return buildUsgs3DepWmsUrl('3DEPElevation:Slope Map', z, x, y);
    // Transparent USGS National Map Overlays
    case 'usgs-hydro':
      return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/${z}/${y}/${x}`;
    case 'usgs-nhd':
      return buildArcGisDynamicOverlayUrl('https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer', z, x, y);
    case 'usgs-transportation':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer', z, x, y);
    case 'usgs-contours':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/contours/MapServer', z, x, y);
    case 'usgs-geonames':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer', z, x, y);
    case 'usgs-govunits':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/govunits/MapServer', z, x, y);
    case 'usgs-structures':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/structures/MapServer', z, x, y);
    case 'usgs-wbd':
      return buildArcGisDynamicOverlayUrl('https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer', z, x, y);
    case 'usgs-map-indices':
      return buildArcGisDynamicOverlayUrl('https://carto.nationalmap.gov/arcgis/rest/services/map_indices/MapServer', z, x, y);
    case 'opentopomap':
      return `https://${shard3}.tile.opentopomap.org/${z}/${x}/${y}.png`;
    default:
      return null;
  }
}

const TILE_FETCH_HEADERS = {
  'User-Agent': 'TopoPress/1.0 (+https://topopress.app; Cartographic Print Tool)',
  Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
};

async function fetchImageBufferOrNull(url: string, signal: AbortSignal): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal, headers: TILE_FETCH_HEADERS });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length >= 64 ? buf : null;
  } catch {
    return null;
  }
}

/**
 * Reconstructs USGS Imagery Topo by compositing active USGS National Map orthoimagery
 * (USGSImageryOnly) with transparent USGS hydrography (USGSHydroCached) and reference
 * transportation / boundary / place label tiles.
 */
async function fetchUsgsImageryTopoTile(
  z: number,
  x: number,
  y: number,
  signal: AbortSignal
): Promise<{ status: 'ok'; buffer: Buffer; contentType: string } | { status: 'not-found' } | { status: 'error'; code: number }> {
  const baseUrl = `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
  const overlayUrls = [
    `https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/${z}/${y}/${x}`,
    `https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Transportation/MapServer/tile/${z}/${y}/${x}`,
    `https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`,
  ];

  const [baseRes, ...overlayBufs] = await Promise.all([
    fetch(baseUrl, { signal, headers: TILE_FETCH_HEADERS }),
    ...overlayUrls.map((u) => fetchImageBufferOrNull(u, signal)),
  ]);

  if (baseRes.status === 404 || baseRes.status === 204) {
    return { status: 'not-found' };
  }
  if (!baseRes.ok) {
    return { status: 'error', code: baseRes.status };
  }
  const baseCt = (baseRes.headers.get('content-type') || 'image/jpeg').toLowerCase();
  if (!baseCt.startsWith('image/')) {
    return { status: 'not-found' };
  }
  const baseBuf = Buffer.from(await baseRes.arrayBuffer());
  if (baseBuf.length < 64) {
    return { status: 'not-found' };
  }

  const validOverlays = overlayBufs.filter((b): b is Buffer => b !== null);
  if (validOverlays.length === 0) {
    return { status: 'ok', buffer: baseBuf, contentType: baseCt };
  }

  try {
    const composited = await sharp(baseBuf)
      .resize(256, 256)
      .composite(validOverlays.map((input) => ({ input, blend: 'over' as const })))
      .jpeg({ quality: 88 })
      .toBuffer();
    return { status: 'ok', buffer: composited, contentType: 'image/jpeg' };
  } catch {
    return { status: 'ok', buffer: baseBuf, contentType: baseCt };
  }
}

// 1x1 fully transparent PNG (RGBA 0,0,0,0) fallback when a tile is out-of-bounds (404) or completely blank
const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * Fetches a 4x4 (1024x1024) metatile at identical native meters/pixel resolution
 * for dynamic USGS 3DEP and Carto/Hydro services, slices all 16 crisp 256x256
 * sub-tiles from a single decoded pixel buffer, and populates tileCache for all
 * sibling tiles. Deduplicates concurrent requests within the same 4x4 block.
 */
async function fetchDynamicMetatileTile(
  source: string,
  z: number,
  x: number,
  y: number
): Promise<CachedTile | null> {
  const cacheKey = `${source}/${z}/${x}/${y}`;
  const immediate = getCachedTile(cacheKey);
  if (immediate) return immediate;

  const metaSpan = Math.min(4, 1 << z);
  const mx = Math.floor(x / metaSpan);
  const my = Math.floor(y / metaSpan);
  const baseX = mx * metaSpan;
  const baseY = my * metaSpan;
  const metaKey = `${source}/${z}/${mx}/${my}`;

  let pending = inFlightMetatiles.get(metaKey);
  if (!pending) {
    const is3Dep = source in USGS_3DEP_WMS_LAYERS;
    const limiter = is3Dep ? usgs3DepLimiter : usgsCartoLimiter;
    const timeoutMs = getTileTimeoutMs(source, 16000);
    const metaUrl = is3Dep
      ? buildUsgs3DepWmsUrl(USGS_3DEP_WMS_LAYERS[source], z, baseX, baseY, metaSpan)
      : buildArcGisDynamicOverlayUrl(USGS_CARTO_SERVICE_URLS[source], z, baseX, baseY, metaSpan);
    const fallback3DepUrl = is3Dep
      ? `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=${tileToMercatorBbox(z, baseX, baseY, metaSpan)}&bboxSR=3857&imageSR=3857&size=${256 * metaSpan},${256 * metaSpan}&format=jpg&compressionQuality=85&renderingRule=${encodeURIComponent(JSON.stringify({ rasterFunction: USGS_3DEP_WMS_LAYERS[source].replace(/^3DEPElevation:/, '') }))}&f=image`
      : metaUrl;
    const expectedPx = 256 * metaSpan;

    pending = limiter(async () => {
      let imageBuf: Buffer | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const targetUrl = attempt === 0 ? metaUrl : fallback3DepUrl;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(targetUrl, {
            signal: controller.signal,
            headers: TILE_FETCH_HEADERS,
          });
          if (res.ok) {
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (ct.startsWith('image/')) {
              const buf = Buffer.from(await res.arrayBuffer());
              if (buf.length >= 64) {
                imageBuf = buf;
                break;
              }
            }
          } else if (res.status !== 502 && res.status !== 503 && res.status !== 504 && res.status !== 429) {
            break;
          }
        } catch {
          // Retry transient timeout or network error once
        } finally {
          clearTimeout(timer);
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
        }
      }

      if (!imageBuf) return;

      const ts = Date.now();
      if (metaSpan === 1) {
        setCachedTile(`${source}/${z}/${baseX}/${baseY}`, {
          buffer: imageBuf,
          contentType: is3Dep ? 'image/jpeg' : 'image/png',
          ts,
        });
        return;
      }

      if (is3Dep) {
        // Opaque 3DEP hillshade/slope JPEG: decode once into RGB, slice 16 tiles in parallel
        let pipeline = sharp(imageBuf);
        const meta = await pipeline.metadata();
        if (meta.width !== expectedPx || meta.height !== expectedPx) {
          pipeline = pipeline.resize(expectedPx, expectedPx, { fit: 'fill' });
        }
        const { data, info } = await pipeline
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        const channels = info.channels;
        const rowBytes = 256 * channels;
        const encodeJobs: Array<Promise<void>> = [];

        for (let dy = 0; dy < metaSpan; dy++) {
          for (let dx = 0; dx < metaSpan; dx++) {
            const tileRaw = Buffer.allocUnsafe(256 * rowBytes);
            for (let row = 0; row < 256; row++) {
              const srcOff = ((dy * 256 + row) * info.width + dx * 256) * channels;
              data.copy(tileRaw, row * rowBytes, srcOff, srcOff + rowBytes);
            }
            const tx = baseX + dx;
            const ty = baseY + dy;
            encodeJobs.push(
              sharp(tileRaw, { raw: { width: 256, height: 256, channels } })
                .jpeg({ quality: 86, mozjpeg: false })
                .toBuffer()
                .then((buf) => {
                  setCachedTile(`${source}/${z}/${tx}/${ty}`, {
                    buffer: buf,
                    contentType: 'image/jpeg',
                    ts,
                  });
                })
            );
          }
        }
        await Promise.all(encodeJobs);
      } else {
        // Transparent USGS Carto/Hydro PNG overlay: decode once into RGBA, short-circuit blank tiles
        let pipeline = sharp(imageBuf);
        const meta = await pipeline.metadata();
        if (meta.width !== expectedPx || meta.height !== expectedPx) {
          pipeline = pipeline.resize(expectedPx, expectedPx, { fit: 'fill' });
        }
        const { data, info } = await pipeline
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        const rowBytes = 256 * 4;
        const encodeJobs: Array<Promise<void>> = [];

        for (let dy = 0; dy < metaSpan; dy++) {
          for (let dx = 0; dx < metaSpan; dx++) {
            const tileRaw = Buffer.allocUnsafe(256 * rowBytes);
            let hasVisiblePixel = false;
            for (let row = 0; row < 256; row++) {
              const srcOff = ((dy * 256 + row) * info.width + dx * 256) * 4;
              const dstOff = row * rowBytes;
              data.copy(tileRaw, dstOff, srcOff, srcOff + rowBytes);
              if (!hasVisiblePixel) {
                for (let a = 3; a < rowBytes; a += 4) {
                  if (tileRaw[dstOff + a] !== 0) {
                    hasVisiblePixel = true;
                    break;
                  }
                }
              }
            }
            const tx = baseX + dx;
            const ty = baseY + dy;
            if (!hasVisiblePixel) {
              setCachedTile(`${source}/${z}/${tx}/${ty}`, {
                buffer: TRANSPARENT_PNG,
                contentType: 'image/png',
                ts,
              });
            } else {
              encodeJobs.push(
                sharp(tileRaw, { raw: { width: 256, height: 256, channels: 4 } })
                  .png({ compressionLevel: 4, adaptiveFiltering: false })
                  .toBuffer()
                  .then((buf) => {
                    setCachedTile(`${source}/${z}/${tx}/${ty}`, {
                      buffer: buf,
                      contentType: 'image/png',
                      ts,
                    });
                  })
              );
            }
          }
        }
        await Promise.all(encodeJobs);
      }
    }).finally(() => {
      inFlightMetatiles.delete(metaKey);
    });

    inFlightMetatiles.set(metaKey, pending);
  }

  await pending;
  return getCachedTile(cacheKey) ?? null;
}

// Built-in allowlisted tile proxy (ensures CORS-clean canvas compositing for printing, MBTiles, and KMZ)
app.get('/api/tiles/:source/:z/:x/:y', async (req, res) => {
  const { source } = req.params;
  const z = Number.parseInt(req.params.z, 10);
  const x = Number.parseInt(req.params.x, 10);
  const y = Number.parseInt(req.params.y, 10);

  if (
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 20 ||
    x < 0 ||
    y < 0 ||
    x >= 2 ** z ||
    y >= 2 ** z
  ) {
    res.status(400).json({ error: 'Invalid tile coordinates.' });
    return;
  }

  const upstreamUrl = buildAllowlistedTileUrl(source, z, x, y);
  if (!upstreamUrl) {
    res.status(400).json({ error: 'Unsupported tile source.' });
    return;
  }

  const cacheKey = `${source}/${z}/${x}/${y}`;
  const cached = getCachedTile(cacheKey);
  if (cached) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.buffer);
    return;
  }

  // Fast path: 4x4 metatile batching & slicing for dynamic USGS 3DEP / Carto / Hydro layers
  if (isDynamicMetatileSource(source)) {
    try {
      const tile = await fetchDynamicMetatileTile(source, z, x, y);
      if (!tile) {
        res.status(502).json({ error: 'Upstream USGS tile server did not return an image.' });
        return;
      }
      res.setHeader('Content-Type', tile.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(tile.buffer);
    } catch {
      res.status(504).json({ error: 'Tile fetch timed out or failed.' });
    }
    return;
  }

  // Deduplicate concurrent requests for standard cached tile sources
  let pendingTile = inFlightTiles.get(cacheKey);
  if (!pendingTile) {
    pendingTile = (async (): Promise<CachedTile | null> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        if (source === 'usgs-imagery-topo') {
          const result = await fetchUsgsImageryTopoTile(z, x, y, controller.signal);
          if (result.status === 'not-found') {
            return { buffer: TRANSPARENT_PNG, contentType: 'image/png', ts: Date.now() };
          }
          if (result.status === 'error') {
            return null;
          }
          const entry: CachedTile = {
            buffer: result.buffer,
            contentType: result.contentType,
            ts: Date.now(),
          };
          setCachedTile(cacheKey, entry);
          return entry;
        }

        const upstream = await fetch(upstreamUrl, {
          signal: controller.signal,
          headers: TILE_FETCH_HEADERS,
        });
        if (upstream.status === 404 || upstream.status === 204) {
          return { buffer: TRANSPARENT_PNG, contentType: 'image/png', ts: Date.now() };
        }
        if (!upstream.ok) {
          return null;
        }
        const contentType = upstream.headers.get('content-type') || 'image/jpeg';
        if (!contentType.toLowerCase().startsWith('image/')) {
          return null;
        }
        const buffer = Buffer.from(await upstream.arrayBuffer());
        const entry: CachedTile = { buffer, contentType, ts: Date.now() };
        setCachedTile(cacheKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        inFlightTiles.delete(cacheKey);
      }
    })();
    inFlightTiles.set(cacheKey, pendingTile);
  }

  const tile = await pendingTile;
  if (!tile) {
    res.status(504).json({ error: 'Tile fetch timed out or failed.' });
    return;
  }
  res.setHeader('Content-Type', tile.contentType);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(tile.buffer);
});

// Custom HTTPS XYZ/TMS tile proxy with strict SSRF protection
app.get('/api/tiles/custom', async (req, res) => {
  const template = typeof req.query.template === 'string' ? req.query.template : '';
  const z = Number.parseInt(String(req.query.z ?? ''), 10);
  const x = Number.parseInt(String(req.query.x ?? ''), 10);
  const y = Number.parseInt(String(req.query.y ?? ''), 10);

  if (
    !template ||
    template.length > 500 ||
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 20 ||
    x < 0 ||
    y < 0 ||
    x >= 2 ** z ||
    y >= 2 ** z
  ) {
    res.status(400).json({ error: 'Invalid custom tile parameters.' });
    return;
  }

  const tmsY = (1 << z) - 1 - y;
  const resolved = template
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{y}', String(y))
    .replaceAll('{-y}', String(tmsY))
    .replaceAll('{s}', ['a', 'b', 'c'][(x + y) % 3]);

  try {
    const safeUrl = await validatePublicHttpsUrl(resolved);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const upstream = await fetch(safeUrl.toString(), {
        signal: controller.signal,
        redirect: 'error',
        headers: {
          'User-Agent': 'TopoPress/1.0 (Cartographic Print Tool)',
          Accept: 'image/png,image/jpeg,image/webp,image/*;q=0.8',
        },
      });
      if (!upstream.ok) {
        res.status(upstream.status === 404 ? 404 : 502).end();
        return;
      }
      const contentType = upstream.headers.get('content-type') || 'image/png';
      if (!contentType.startsWith('image/')) {
        res.status(415).json({ error: 'Custom tile endpoint did not return an image.' });
        return;
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buffer);
    } finally {
      clearTimeout(timeout);
    }
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid custom URL.' });
  }
});

// USGS 3DEP 1m DEM Contour generation endpoint
app.post('/api/elevation/contours', async (req, res) => {
  const body = req.body ?? {};
  const north = Number(body.north);
  const south = Number(body.south);
  const east = Number(body.east);
  const west = Number(body.west);
  const interval = Number(body.interval);
  const units = body.units === 'm' ? 'm' : 'ft';
  const allowedSources: ElevationSourceId[] = ['usgs-3dep-1m', 'usgs-3dep-1m-strict', 'terrarium-global'];
  const source: ElevationSourceId = allowedSources.includes(body.source) ? body.source : 'usgs-3dep-1m';
  const gridSize = Number(body.gridSize) || 400;
  const rawIndexInterval = Number(body.indexInterval);
  const indexInterval =
    Number.isFinite(rawIndexInterval) && rawIndexInterval > 0 ? rawIndexInterval : undefined;
  const rawIndexEvery = Number(body.indexEvery);
  const indexEvery = Number.isFinite(rawIndexEvery) && rawIndexEvery >= 1 ? rawIndexEvery : 5;
  const smoothIterations = Number(body.smoothIterations ?? 1);

  if (
    !Number.isFinite(north) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(west) ||
    south >= north ||
    west >= east ||
    south < -85 ||
    north > 85 ||
    west < -180 ||
    east > 180
  ) {
    res.status(400).json({ error: 'Invalid geographic bounding box.' });
    return;
  }

  if (north - south > 2.5 || east - west > 2.5) {
    res.status(400).json({ error: 'Selected contour area is too large. Zoom in or select a smaller bounding box (under 2.5 degrees).' });
    return;
  }

  if (!Number.isFinite(interval) || interval < 0.25 || interval > 5000) {
    res.status(400).json({ error: 'Contour interval must be between 0.25 and 5,000.' });
    return;
  }

  try {
    const result = await generateContours({
      north,
      south,
      east,
      west,
      interval,
      units,
      source,
      gridSize,
      indexInterval,
      indexEvery,
      smoothIterations,
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to generate contours from DEM.',
    });
  }
});

// OpenLand Parcel Observatory session status, sign-in, sign-out, and on-demand parcel detail
app.get('/api/parcels/openland/status', (req, res) => {
  const sessionToken = req.header('x-openland-session') || null;
  res.json(getOpenLandAuthStatus(sessionToken));
});

app.post('/api/parcels/openland/login', async (req, res) => {
  const body = req.body ?? {};
  const email = typeof body.email === 'string' ? body.email : '';
  const password = typeof body.password === 'string' ? body.password : '';
  try {
    const result = await loginOpenLandUser(email, password);
    res.json({
      ok: true,
      sessionToken: result.sessionToken,
      emailHint: result.emailHint,
      status: getOpenLandAuthStatus(result.sessionToken),
    });
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'OpenLand sign-in failed.',
    });
  }
});

app.post('/api/parcels/openland/logout', (req, res) => {
  const sessionToken = req.header('x-openland-session') || null;
  logoutOpenLandUser(sessionToken);
  res.json({ ok: true, status: getOpenLandAuthStatus(null) });
});

app.post('/api/parcels/openland/detail', async (req, res) => {
  const body = req.body ?? {};
  const parcelId = typeof body.parcelId === 'string' ? body.parcelId.trim() : '';
  const stateFips = typeof body.stateFips === 'string' ? body.stateFips.trim() : '';
  const geometry = body.geometry;
  if (
    !parcelId ||
    !stateFips ||
    !geometry ||
    (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon') ||
    !Array.isArray(geometry.coordinates)
  ) {
    res.status(400).json({ error: 'Invalid OpenLand parcel detail request.' });
    return;
  }

  const sessionToken = req.header('x-openland-session') || null;
  try {
    const properties = await fetchNormalizedOpenLandParcelDetail({
      parcelId,
      stateFips,
      countyName: typeof body.countyName === 'string' ? body.countyName : undefined,
      countyFips: typeof body.countyFips === 'string' ? body.countyFips : undefined,
      stateCode: typeof body.stateCode === 'string' ? body.stateCode : undefined,
      stateName: typeof body.stateName === 'string' ? body.stateName : undefined,
      sourceName: typeof body.sourceName === 'string' ? body.sourceName : undefined,
      geometry,
      sessionToken,
    });
    if (!properties) {
      res.status(404).json({ error: 'OpenLand parcel record not found.' });
      return;
    }
    res.json({ properties });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to load OpenLand parcel record.',
    });
  }
});

// Land Parcel Tax/GIS query endpoint (Locality/County GIS -> State GIS -> OpenLand Parcel Observatory fallback)
app.post('/api/parcels/query', async (req, res) => {
  const body = req.body ?? {};
  const north = Number(body.north);
  const south = Number(body.south);
  const east = Number(body.east);
  const west = Number(body.west);
  const allowedPrefs: ParcelSourcePreference[] = ['auto', 'state', 'openland', 'custom'];
  const sourcePreference: ParcelSourcePreference = allowedPrefs.includes(body.sourcePreference)
    ? body.sourcePreference
    : 'auto';
  const customServiceUrl =
    typeof body.customServiceUrl === 'string' ? body.customServiceUrl.trim().slice(0, 600) : '';
  const openlandSessionToken = req.header('x-openland-session') || undefined;

  if (
    !Number.isFinite(north) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(west) ||
    south >= north ||
    west >= east ||
    south < -85 ||
    north > 85 ||
    west < -180 ||
    east > 180
  ) {
    res.status(400).json({ error: 'Invalid geographic bounding box.' });
    return;
  }

  if (north - south > 0.18 || east - west > 0.25) {
    res.status(400).json({
      error: 'Zoom in closer (Zoom 14+) to query land parcels for this area.',
    });
    return;
  }

  if (sourcePreference === 'custom' && !customServiceUrl) {
    res.status(400).json({ error: 'Enter a valid HTTPS ArcGIS REST FeatureServer or MapServer URL.' });
    return;
  }

  try {
    const result = await queryParcelsForBounds({
      north,
      south,
      east,
      west,
      sourcePreference,
      customServiceUrl: sourcePreference === 'custom' ? customServiceUrl : undefined,
      openlandSessionToken,
    });
    res.json(result);
  } catch (err) {
    const typed = err as Error & {
      code?: string;
      openlandCountyInfo?: OpenLandCountyInfo;
    };
    const msg = typed instanceof Error ? typed.message : 'Failed to load parcel records from GIS.';
    if (typed?.code === 'OPENLAND_AUTH_REQUIRED') {
      res.status(401).json({
        error: msg,
        openlandAuthRequired: true,
        openlandCountyInfo: typed.openlandCountyInfo ?? null,
      });
      return;
    }
    const isClientError =
      msg.includes('Invalid GIS') ||
      msg.includes('must use HTTPS') ||
      msg.includes('public domain') ||
      msg.includes('Blocked request') ||
      msg.includes('must be a public ArcGIS');
    res.status(isClientError ? 400 : 502).json({ error: msg });
  }
});

// Lazy-initialized sql.js engine for genuine MBTiles 1.3 SQLite binary exports
let sqlPromise: ReturnType<typeof initSqlJs> | null = null;
function getSqlEngine() {
  if (!sqlPromise) {
    const wasmPath = path.resolve(__dirname, 'node_modules/sql.js/dist/sql-wasm.wasm');
    sqlPromise = initSqlJs({
      locateFile: () => wasmPath,
    });
  }
  return sqlPromise;
}

// Genuine MBTiles 1.3 SQLite binary packager
app.post('/api/export/mbtiles', async (req, res) => {
  const body = req.body ?? {};
  const meta = body.metadata ?? {};
  const tiles = Array.isArray(body.tiles) ? body.tiles : [];

  if (tiles.length === 0 || tiles.length > 5000) {
    res.status(400).json({ error: 'Tile batch must contain between 1 and 5,000 tiles.' });
    return;
  }

  try {
    const SQL = await getSqlEngine();
    const db = new SQL.Database();

    db.run(`
      CREATE TABLE metadata (name text, value text);
      CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);
      CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
    `);

    const safeMeta: [string, string][] = [
      ['name', String(meta.name || 'TopoPress Map Export').slice(0, 120)],
      ['type', 'baselayer'],
      ['version', '1.3'],
      ['description', String(meta.description || 'Exported with TopoPress').slice(0, 300)],
      ['format', meta.format === 'png' ? 'png' : 'jpg'],
      ['bounds', String(meta.bounds || '-180,-85,180,85').slice(0, 100)],
      ['center', String(meta.center || '0,0,12').slice(0, 60)],
      ['minzoom', String(Number.parseInt(String(meta.minzoom ?? 0), 10) || 0)],
      ['maxzoom', String(Number.parseInt(String(meta.maxzoom ?? 14), 10) || 14)],
    ];

    const metaStmt = db.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
    for (const [k, v] of safeMeta) {
      metaStmt.run([k, v]);
    }
    metaStmt.free();

    const tileStmt = db.prepare(
      'INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'
    );

    for (const t of tiles) {
      const z = Number.parseInt(String(t?.z), 10);
      const x = Number.parseInt(String(t?.x), 10);
      const y = Number.parseInt(String(t?.y), 10);
      const b64 = typeof t?.dataBase64 === 'string' ? t.dataBase64 : '';
      if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y) || !b64) {
        continue;
      }
      // MBTiles specification requires TMS row numbering (flipped Y)
      const tmsY = (1 << z) - 1 - y;
      const bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
      tileStmt.run([z, x, tmsY, bytes]);
    }
    tileStmt.free();

    const binary = db.export();
    db.close();

    const safeFilename = String(meta.name || 'topopress-export')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 60);

    res.setHeader('Content-Type', 'application/vnd.sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.mbtiles"`);
    res.send(Buffer.from(binary));
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to package MBTiles SQLite archive.',
    });
  }
});

// Place / coordinate geocoding proxy via Nominatim
app.get('/api/geocode', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q || q.length > 120) {
    res.status(400).json({ error: 'Query must be between 1 and 120 characters.' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`;
    const upstream = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'TopoPress/1.0 (Cartographic Print Studio)',
        Accept: 'application/json',
      },
    });
    if (!upstream.ok) {
      res.status(502).json({ error: 'Geocoding service unavailable.' });
      return;
    }
    const items = (await upstream.json()) as Array<{
      display_name: string;
      lat: string;
      lon: string;
      boundingbox?: [string, string, string, string];
    }>;
    res.json(
      items.map((item) => ({
        name: item.display_name,
        lat: Number(item.lat),
        lng: Number(item.lon),
        bbox: item.boundingbox
          ? {
              south: Number(item.boundingbox[0]),
              north: Number(item.boundingbox[1]),
              west: Number(item.boundingbox[2]),
              east: Number(item.boundingbox[3]),
            }
          : undefined,
      }))
    );
  } catch {
    res.status(504).json({ error: 'Location search timed out.' });
  } finally {
    clearTimeout(timeout);
  }
});

let cachedTransparentTile256Png: Buffer | null = null;
async function getTransparentTile256Png(): Promise<Buffer> {
  if (!cachedTransparentTile256Png) {
    cachedTransparentTile256Png = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png({ compressionLevel: 6 })
      .toBuffer();
  }
  return cachedTransparentTile256Png;
}

function isEmptyTransparentBuf(buf: Buffer | null): boolean {
  if (!buf || buf.length === 0) return true;
  if (buf === TRANSPARENT_PNG) return true;
  if (buf.length === TRANSPARENT_PNG.length && buf.equals(TRANSPARENT_PNG)) return true;
  return false;
}

async function applyOpacityToTileRgba(
  buf: Buffer,
  opacity: number
): Promise<{ input: Buffer; raw: { width: 256; height: 256; channels: 4 } }> {
  const { data } = await sharp(buf)
    .resize(256, 256, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const clamped = Math.max(0, Math.min(1, opacity));
  if (clamped < 0.999) {
    for (let i = 3; i < data.length; i += 4) {
      data[i] = Math.round(data[i] * clamped);
    }
  }
  return { input: data, raw: { width: 256, height: 256, channels: 4 } };
}

interface MbtilesSourceSpec {
  sourceId: string;
  customTemplate: string;
  isCustom: boolean;
  maxZoom: number;
  opacity: number;
}

async function fetchTileForMbtilesSpec(
  spec: MbtilesSourceSpec,
  z: number,
  x: number,
  y: number,
  signal: AbortSignal
): Promise<Buffer | null> {
  const fetchZoom = Math.min(z, spec.maxZoom);
  const shift = z - fetchZoom;
  const fx = x >> shift;
  const fy = y >> shift;

  let rawBuf: Buffer | null = null;
  let url: string | null = null;

  if (spec.isCustom) {
    const tmsY = (1 << fetchZoom) - 1 - fy;
    url = spec.customTemplate
      .replaceAll('{z}', String(fetchZoom))
      .replaceAll('{x}', String(fx))
      .replaceAll('{y}', String(fy))
      .replaceAll('{-y}', String(tmsY))
      .replaceAll('{s}', ['a', 'b', 'c'][(fx + fy) % 3]);
  } else {
    const cacheKey = `${spec.sourceId}/${fetchZoom}/${fx}/${fy}`;
    const cached = getCachedTile(cacheKey);
    if (cached) {
      rawBuf = cached.buffer;
    } else {
      url = buildAllowlistedTileUrl(spec.sourceId, fetchZoom, fx, fy);
    }
  }

  if (!rawBuf && !spec.isCustom && isDynamicMetatileSource(spec.sourceId)) {
    if (!signal.aborted) {
      const metaTile = await fetchDynamicMetatileTile(spec.sourceId, fetchZoom, fx, fy);
      if (metaTile) {
        rawBuf = metaTile.buffer;
      }
    }
  } else if (!rawBuf && !spec.isCustom && spec.sourceId === 'usgs-imagery-topo') {
    const reqController = new AbortController();
    const onParentAbort = () => reqController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => reqController.abort(), 12000);
    try {
      const result = await fetchUsgsImageryTopoTile(fetchZoom, fx, fy, reqController.signal);
      if (result.status === 'ok') {
        rawBuf = result.buffer;
      } else if (result.status === 'not-found') {
        rawBuf = TRANSPARENT_PNG;
      }
    } catch {
      rawBuf = null;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onParentAbort);
    }
  } else if (!rawBuf && url) {
    const reqController = new AbortController();
    const onParentAbort = () => reqController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });
    const timeoutMs = getTileTimeoutMs(spec.sourceId, 12000);
    const timer = setTimeout(() => reqController.abort(), timeoutMs);

    try {
      const upstream = await fetch(url, {
        signal: reqController.signal,
        redirect: spec.isCustom ? 'error' : 'follow',
        headers: TILE_FETCH_HEADERS,
      });
      if (upstream.status === 404 || upstream.status === 204) {
        rawBuf = TRANSPARENT_PNG;
      } else if (upstream.ok) {
        const contentType = upstream.headers.get('content-type') || '';
        if (contentType.toLowerCase().startsWith('image/')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.length >= 20) {
            rawBuf = buf;
            if (!spec.isCustom) {
              setCachedTile(`${spec.sourceId}/${fetchZoom}/${fx}/${fy}`, {
                buffer: buf,
                contentType: contentType || 'image/png',
                ts: Date.now(),
              });
            }
          }
        }
      }
    } catch {
      rawBuf = null;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onParentAbort);
    }
  }

  if (!rawBuf || isEmptyTransparentBuf(rawBuf)) {
    return rawBuf;
  }

  // If exporting above this layer's native maxZoom, crop the exact sub-tile quadrant
  if (shift > 0) {
    try {
      const scale = 1 << shift;
      const subX = x - (fx << shift);
      const subY = y - (fy << shift);
      const meta = await sharp(rawBuf).metadata();
      const srcW = meta.width ?? 256;
      const srcH = meta.height ?? 256;
      const left = Math.max(0, Math.floor((subX * srcW) / scale));
      const top = Math.max(0, Math.floor((subY * srcH) / scale));
      const cropW = Math.max(1, Math.min(srcW - left, Math.ceil(srcW / scale)));
      const cropH = Math.max(1, Math.min(srcH - top, Math.ceil(srcH / scale)));
      return await sharp(rawBuf)
        .extract({ left, top, width: cropW, height: cropH })
        .resize(256, 256, { fit: 'fill' })
        .png({ compressionLevel: 4, adaptiveFiltering: false })
        .toBuffer();
    } catch {
      return rawBuf;
    }
  }

  return rawBuf;
}

// Streaming disk-backed MBTiles 1.3 export job (supports up to 50,000 tiles and zoom level 20)
app.post('/api/export/mbtiles/start', async (req, res) => {
  const body = req.body ?? {};
  const b = body.bounds ?? {};
  const north = Number(b.north);
  const south = Number(b.south);
  const east = Number(b.east);
  const west = Number(b.west);
  const minZoom = Number.parseInt(String(body.minZoom ?? ''), 10);
  const maxZoom = Number.parseInt(String(body.maxZoom ?? ''), 10);
  const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
  const customTemplate = typeof body.customTemplate === 'string' ? body.customTemplate.trim() : '';
  const rawBaseMaxZoom = Number.parseInt(String(body.baseMaxZoom ?? '20'), 10);
  const baseMaxZoom = Number.isInteger(rawBaseMaxZoom) ? Math.max(1, Math.min(20, rawBaseMaxZoom)) : 20;
  const rawBaseOpacity = body.baseOpacity !== undefined ? Number(body.baseOpacity) : 1;
  const baseOpacity = Number.isFinite(rawBaseOpacity) ? Math.max(0, Math.min(1, rawBaseOpacity)) : 1;
  const name = typeof body.name === 'string' ? body.name : 'TopoPress Map';
  const description = typeof body.description === 'string' ? body.description : 'Exported with TopoPress';

  const rawOverlays = Array.isArray(body.rasterOverlays) ? body.rasterOverlays : [];
  const rasterOverlays: OverlayBakeSpec[] = [];
  for (const item of rawOverlays.slice(0, 12)) {
    if (
      item &&
      typeof item.id === 'string' &&
      /^[a-f0-9]{16,32}$/.test(item.id)
    ) {
      const op = Number(item.opacity);
      rasterOverlays.push({
        id: item.id,
        opacity: Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1,
      });
    }
  }

  const rawFgLayers = Array.isArray(body.foregroundLayers) ? body.foregroundLayers : [];
  const foregroundLayers: MbtilesSourceSpec[] = [];
  for (const fg of rawFgLayers.slice(0, 12)) {
    if (!fg || typeof fg !== 'object') continue;
    const fgSourceId = typeof fg.sourceId === 'string' ? fg.sourceId : '';
    const fgTemplate = typeof fg.customTemplate === 'string' ? fg.customTemplate.trim() : '';
    const fgOp = Number(fg.opacity);
    const opacity = Number.isFinite(fgOp) ? Math.max(0, Math.min(1, fgOp)) : 1;
    if (opacity <= 0) continue;
    const fgMz = Number.parseInt(String(fg.maxZoom ?? '18'), 10);
    const maxZ = Number.isInteger(fgMz) ? Math.max(1, Math.min(20, fgMz)) : 18;
    const fgIsCustom = Boolean(fgTemplate);
    if (fgIsCustom) {
      try {
        const subdomains = fgTemplate.includes('{s}') ? ['a', 'b', 'c'] : ['a'];
        for (const s of subdomains) {
          const sample = fgTemplate
            .replaceAll('{z}', '1')
            .replaceAll('{x}', '0')
            .replaceAll('{y}', '0')
            .replaceAll('{-y}', '1')
            .replaceAll('{s}', s);
          await validatePublicHttpsUrl(sample);
        }
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid foreground custom tile URL.' });
        return;
      }
    } else if (!buildAllowlistedTileUrl(fgSourceId, 1, 0, 0)) {
      continue;
    }
    foregroundLayers.push({
      sourceId: fgSourceId,
      customTemplate: fgTemplate,
      isCustom: fgIsCustom,
      maxZoom: maxZ,
      opacity,
    });
  }

  // Automatically export transparent PNG tiles whenever the background is transparent or translucent
  const needsAlpha = baseOpacity < 0.999 || body.format === 'png';
  const format: 'png' | 'jpg' = needsAlpha ? 'png' : 'jpg';
  const mbtilesType: 'baselayer' | 'overlay' = baseOpacity <= 0.001 ? 'overlay' : 'baselayer';

  if (
    !Number.isFinite(north) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(west) ||
    south >= north ||
    west >= east ||
    south < -85 ||
    north > 85 ||
    west < -180 ||
    east > 180
  ) {
    res.status(400).json({ error: 'Invalid geographic bounding box.' });
    return;
  }

  if (
    !Number.isInteger(minZoom) ||
    !Number.isInteger(maxZoom) ||
    minZoom < 0 ||
    maxZoom > MAX_MBTILES_ZOOM ||
    minZoom > maxZoom
  ) {
    res.status(400).json({ error: `Zoom range must be between 0 and ${MAX_MBTILES_ZOOM}.` });
    return;
  }

  const isCustom = Boolean(customTemplate);
  if (baseOpacity > 0.001) {
    if (isCustom) {
      try {
        const subdomains = customTemplate.includes('{s}') ? ['a', 'b', 'c'] : ['a'];
        for (const s of subdomains) {
          const sample = customTemplate
            .replaceAll('{z}', '1')
            .replaceAll('{x}', '0')
            .replaceAll('{y}', '0')
            .replaceAll('{-y}', '1')
            .replaceAll('{s}', s);
          await validatePublicHttpsUrl(sample);
        }
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid custom tile URL.' });
        return;
      }
    } else if (!buildAllowlistedTileUrl(sourceId, 1, 0, 0)) {
      res.status(400).json({ error: 'Unsupported built-in tile source.' });
      return;
    }
  } else if (foregroundLayers.length === 0 && rasterOverlays.length === 0) {
    res.status(400).json({
      error: 'Background layer opacity is 0% and no foreground or imagery overlays are active.',
    });
    return;
  }

  const baseSpec: MbtilesSourceSpec = {
    sourceId,
    customTemplate,
    isCustom,
    maxZoom: baseMaxZoom,
    opacity: baseOpacity,
  };

  const fetchTileBuffer = async (
    z: number,
    x: number,
    y: number,
    signal: AbortSignal
  ): Promise<Buffer | null> => {
    const basePromise =
      baseOpacity > 0.001
        ? fetchTileForMbtilesSpec(baseSpec, z, x, y, signal)
        : Promise.resolve<Buffer | null>(null);

    const fgPromises = foregroundLayers.map((fg) => fetchTileForMbtilesSpec(fg, z, x, y, signal));

    const [rawBaseBuf, ...fgBufs] = await Promise.all([basePromise, ...fgPromises]);
    const validBaseBuf = isEmptyTransparentBuf(rawBaseBuf) ? null : rawBaseBuf;

    // Fast path: full-opacity background only, no foreground layers
    if (baseOpacity >= 0.999 && foregroundLayers.length === 0) {
      if (rasterOverlays.length > 0) {
        try {
          return await compositeOverlaysOnTile(validBaseBuf, format, z, x, y, rasterOverlays);
        } catch {
          return validBaseBuf;
        }
      }
      return validBaseBuf;
    }

    // Fast path: transparent background (0%) + single 100%-opacity PNG foreground layer + no GeoTIFFs
    if (
      baseOpacity <= 0.001 &&
      foregroundLayers.length === 1 &&
      foregroundLayers[0].opacity >= 0.999 &&
      rasterOverlays.length === 0
    ) {
      const onlyBuf = fgBufs[0];
      if (!onlyBuf || isEmptyTransparentBuf(onlyBuf)) {
        return await getTransparentTile256Png();
      }
      try {
        const meta = await sharp(onlyBuf).metadata();
        if (meta.format === 'png' && meta.width === 256 && meta.height === 256) {
          return onlyBuf;
        }
        return await sharp(onlyBuf)
          .resize(256, 256, { fit: 'fill' })
          .ensureAlpha()
          .png({ compressionLevel: 5 })
          .toBuffer();
      } catch {
        return onlyBuf;
      }
    }

    // General multi-layer compositing path (background + foreground stack with per-layer opacity)
    const compositeInputs: OverlayOptions[] = [];

    if (validBaseBuf && baseOpacity > 0.001) {
      if (baseOpacity < 0.999) {
        const tinted = await applyOpacityToTileRgba(validBaseBuf, baseOpacity);
        compositeInputs.push({ ...tinted, blend: 'over' });
      } else {
        const resizedBase = await sharp(validBaseBuf)
          .resize(256, 256, { fit: 'fill' })
          .ensureAlpha()
          .png({ compressionLevel: 2, adaptiveFiltering: false })
          .toBuffer();
        compositeInputs.push({ input: resizedBase, blend: 'over' });
      }
    }

    for (let i = 0; i < foregroundLayers.length; i++) {
      const fgBuf = fgBufs[i];
      if (!fgBuf || isEmptyTransparentBuf(fgBuf)) continue;
      const fgOp = foregroundLayers[i].opacity;
      if (fgOp < 0.999) {
        const tinted = await applyOpacityToTileRgba(fgBuf, fgOp);
        compositeInputs.push({ ...tinted, blend: 'over' });
      } else {
        const normalized = await sharp(fgBuf)
          .resize(256, 256, { fit: 'fill' })
          .ensureAlpha()
          .png({ compressionLevel: 2, adaptiveFiltering: false })
          .toBuffer();
        compositeInputs.push({ input: normalized, blend: 'over' });
      }
    }

    let stackedBuf: Buffer | null = null;
    if (compositeInputs.length === 0) {
      stackedBuf = format === 'png' ? await getTransparentTile256Png() : null;
    } else {
      const canvasBg =
        format === 'png'
          ? { r: 0, g: 0, b: 0, alpha: 0 }
          : { r: 241, g: 245, b: 249, alpha: 1 };
      let pipeline = sharp({
        create: { width: 256, height: 256, channels: 4, background: canvasBg },
      }).composite(compositeInputs);

      if (format === 'png') {
        stackedBuf = await pipeline.png({ compressionLevel: 5 }).toBuffer();
      } else {
        stackedBuf = await pipeline.flatten({ background: '#f1f5f9' }).jpeg({ quality: 88 }).toBuffer();
      }
    }

    if (rasterOverlays.length > 0) {
      try {
        return await compositeOverlaysOnTile(stackedBuf, format, z, x, y, rasterOverlays);
      } catch {
        return stackedBuf;
      }
    }
    return stackedBuf;
  };

  try {
    const job = startMbtilesJob(
      {
        name,
        description,
        sourceId,
        customTemplate: isCustom ? customTemplate : undefined,
        format,
        type: mbtilesType,
        bounds: { north, south, east, west },
        minZoom,
        maxZoom,
      },
      fetchTileBuffer
    );
    res.json({
      id: job.id,
      status: job.status,
      total: job.total,
      completed: job.completed,
      written: job.written,
      failed: job.failed,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start MBTiles export.' });
  }
});

app.get('/api/export/mbtiles/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'MBTiles export job not found.' });
    return;
  }
  res.json({
    id: job.id,
    status: job.status,
    total: job.total,
    completed: job.completed,
    written: job.written,
    failed: job.failed,
    sizeBytes: job.sizeBytes,
    error: job.error,
    filename: job.filename,
  });
});

app.delete('/api/export/mbtiles/jobs/:id', (req, res) => {
  const ok = cancelJob(req.params.id);
  res.json({ cancelled: ok });
});

app.get('/api/export/mbtiles/jobs/:id/download', (req, res) => {
  const job = getJob(req.params.id);
  const safeRoot = path.resolve(os.tmpdir(), 'topopress_mbtiles') + path.sep;
  if (
    !job ||
    job.status !== 'ready' ||
    !path.resolve(job.filePath).startsWith(safeRoot) ||
    !fs.existsSync(job.filePath)
  ) {
    res.status(404).json({ error: 'MBTiles file is not ready or has expired.' });
    return;
  }

  const totalSize = job.sizeBytes;
  const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
  res.setHeader('Content-Type', 'application/vnd.sqlite3');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Total-Size', String(totalSize));

  // Proxy-safe chunk slicing via query params (?offset=0&length=8388608)
  if (req.query.offset !== undefined || req.query.length !== undefined) {
    const rawOffset = String(req.query.offset ?? '');
    const rawLength = String(req.query.length ?? '');
    if (!/^\d+$/.test(rawOffset) || !/^\d+$/.test(rawLength)) {
      res.status(400).json({ error: 'Invalid chunk offset or length.' });
      return;
    }
    const offset = Number.parseInt(rawOffset, 10);
    const requestedLen = Number.parseInt(rawLength, 10);
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(requestedLen) ||
      offset < 0 ||
      offset >= totalSize ||
      requestedLen < 1 ||
      requestedLen > MAX_CHUNK_BYTES
    ) {
      res.status(416).json({ error: 'Requested chunk range is out of bounds.' });
      return;
    }
    const end = Math.min(totalSize - 1, offset + requestedLen - 1);
    const chunkLen = end - offset + 1;
    res.setHeader('Content-Length', String(chunkLen));
    res.setHeader('Content-Range', `bytes ${offset}-${end}/${totalSize}`);
    const stream = fs.createReadStream(job.filePath, { start: offset, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
    return;
  }

  // Standard HTTP Range support
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && /^bytes=\d+-\d*$/.test(rangeHeader)) {
    const [rawStart, rawEnd] = rangeHeader.replace('bytes=', '').split('-');
    const start = Number.parseInt(rawStart, 10);
    const parsedEnd = rawEnd ? Number.parseInt(rawEnd, 10) : Math.min(totalSize - 1, start + MAX_CHUNK_BYTES - 1);
    const end = Math.min(totalSize - 1, parsedEnd);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= totalSize) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    const chunkLen = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(chunkLen));
    const stream = fs.createReadStream(job.filePath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
    return;
  }

  res.setHeader('Content-Disposition', `attachment; filename="${job.filename}"`);
  res.setHeader('Content-Length', String(totalSize));
  const stream = fs.createReadStream(job.filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.end();
  });
  stream.pipe(res);
});

// Imagery Overlay (GeoTIFF & MBTiles) upload, listing, tile serving, and deletion
app.get('/api/rasters', (_req, res) => {
  res.json(listRasterOverlays());
});

app.post(
  '/api/rasters/upload',
  express.raw({ type: '*/*', limit: '205mb' }),
  async (req, res) => {
    const rawName = typeof req.query.name === 'string' ? req.query.name : 'imagery.tif';
    const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (bodyBuf.length === 0) {
      res.status(400).json({ error: 'No imagery file payload received.' });
      return;
    }
    try {
      const meta = await ingestImageryBuffer(bodyBuf, rawName);
      res.status(201).json(meta);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process uploaded imagery.',
      });
    }
  }
);

app.delete('/api/rasters/:id', (req, res) => {
  const deleted = deleteRasterOverlay(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Imagery overlay not found.' });
    return;
  }
  res.json({ deleted: true });
});

app.get('/api/rasters/:id/tiles/:z/:x/:y.png', async (req, res) => {
  const { id } = req.params;
  const z = Number.parseInt(req.params.z, 10);
  const x = Number.parseInt(req.params.x, 10);
  const y = Number.parseInt(req.params.y, 10);

  if (
    !/^[a-f0-9]{16,32}$/.test(id) ||
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 23 ||
    x < 0 ||
    y < 0 ||
    x >= 2 ** z ||
    y >= 2 ** z
  ) {
    res.status(400).end();
    return;
  }

  try {
    const png = await renderRasterTilePng(id, z, x, y);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(png ?? TRANSPARENT_PNG);
  } catch {
    res.setHeader('Content-Type', 'image/png');
    res.send(TRANSPARENT_PNG);
  }
});

// Catalog of all official EPSG NAD83 & NAD27 coordinate systems for CAD/DXF & Print Layout
app.get('/api/crs/nad', (_req, res) => {
  try {
    const systems = getAllNadCoordinateSystems();
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.json(systems);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load NAD coordinate system catalog.',
    });
  }
});

// Sample vertex elevations from USGS 3DEP 1m DEM for custom drawn vector features
app.post('/api/elevation/sample', async (req, res) => {
  const rawPoints = req.body?.points;
  if (!Array.isArray(rawPoints) || rawPoints.length === 0 || rawPoints.length > 500) {
    res.status(400).json({ error: 'Provide between 1 and 500 [lng, lat] points.' });
    return;
  }

  const points: Array<[number, number]> = [];
  for (const pt of rawPoints) {
    if (!Array.isArray(pt) || pt.length < 2) {
      res.status(400).json({ error: 'Each point must be a [lng, lat] pair.' });
      return;
    }
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (
      !Number.isFinite(lng) ||
      !Number.isFinite(lat) ||
      lng < -180 ||
      lng > 180 ||
      lat < -85 ||
      lat > 85
    ) {
      res.status(400).json({ error: 'Coordinates out of valid geographic bounds.' });
      return;
    }
    points.push([lng, lat]);
  }

  try {
    const result = await sampleVertexElevations(points);
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'USGS 3DEP elevation sampling failed.',
    });
  }
});

export interface StartServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
  production?: boolean;
}

export interface StartedServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
}

let frontendMiddlewareMounted = false;

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const requestedPort =
    options.port !== undefined
      ? options.port
      : process.env.PORT !== undefined && process.env.PORT !== ''
        ? Number(process.env.PORT)
        : 3000;
  const isProd = options.production ?? process.env.NODE_ENV === 'production';
  const distDir = options.distDir ?? path.resolve(__dirname, 'dist');

  if (!frontendMiddlewareMounted) {
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
      frontendMiddlewareMounted = true;
    } else if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
      frontendMiddlewareMounted = true;
    }
  }

  return await new Promise<StartedServer>((resolve, reject) => {
    const server = app.listen(requestedPort, host);
    server.once('error', (err) => {
      reject(err);
    });
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
      const url = `http://${host}:${actualPort}`;
      console.log(`TopoPress server listening on ${url}`);
      resolve({ server, host, port: actualPort, url });
    });
  });
}

if (process.env.TOPOPRESS_EMBEDDED !== '1') {
  startServer().catch((err) => {
    console.error('Failed to start TopoPress server:', err);
    process.exit(1);
  });
}
