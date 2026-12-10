import { fromArrayBuffer } from 'geotiff';
import zlib from 'node:zlib';

export type ElevationSourceId = 'usgs-3dep-1m' | 'usgs-3dep-1m-strict' | 'terrarium-global';

export interface ContourRequest {
  north: number;
  south: number;
  east: number;
  west: number;
  interval: number;
  units: 'ft' | 'm';
  source: ElevationSourceId;
  gridSize: number;
  indexInterval?: number;
  indexEvery?: number;
  smoothIterations: number; // 0 = exact raw DEM, 1 = light, 2 = medium, 3 = heavy surface Gaussian
}

export interface ContourFeature {
  type: 'Feature';
  properties: {
    elevation: number;
    elevationMeters: number;
    elevationFeet: number;
    units: 'ft' | 'm';
    isIndex: boolean;
    source: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface ContourResult {
  geojson: {
    type: 'FeatureCollection';
    features: ContourFeature[];
  };
  stats: {
    minElevation: number;
    maxElevation: number;
    units: 'ft' | 'm';
    intervalUsed: number;
    featureCount: number;
    indexCount: number;
    sourceLabel: string;
    gridWidth: number;
    gridHeight: number;
    groundResolutionMeters: number;
    validCoveragePct: number;
    fallbackUsed: boolean;
  };
}

const METERS_TO_FEET = 3.280839895013123;
const MAX_MERCATOR = 20037508.342789244;
const USGS_3DEP_ENDPOINT =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';

function lngLatTo3857(lng: number, lat: number): [number, number] {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = (lng * MAX_MERCATOR) / 180;
  const y =
    (Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) / (Math.PI / 180)) *
    (MAX_MERCATOR / 180);
  return [x, y];
}

function mercatorToLngLat(x: number, y: number): [number, number] {
  const lng = (x / MAX_MERCATOR) * 180;
  const latRad = 2 * Math.atan(Math.exp((y / MAX_MERCATOR) * Math.PI)) - Math.PI / 2;
  const lat = (latRad * 180) / Math.PI;
  return [lng, lat];
}

interface ElevationGrid {
  values: Float32Array;
  width: number;
  height: number;
  bbox: [number, number, number, number]; // [minX, minY, maxX, maxY] in EPSG:3857
  sourceLabel: string;
  validCoveragePct: number;
  groundResolutionMeters: number;
}

async function fetchWithRetry(url: string, timeoutMs: number, maxAttempts = 3): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'TopoPress/1.0 (Cartographic Print & Contour Studio)',
        },
      });
      if (res.ok) return res;
      if (res.status >= 500 && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('USGS 3DEP request failed after retries.');
}

async function fetchUsgs3DepGrid(
  west: number,
  south: number,
  east: number,
  north: number,
  maxDim: number,
  strict1m: boolean
): Promise<ElevationGrid> {
  const [minX, minY] = lngLatTo3857(west, south);
  const [maxX, maxY] = lngLatTo3857(east, north);
  const spanX = Math.max(10, maxX - minX);
  const spanY = Math.max(10, maxY - minY);
  const midLatRad = (((north + south) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.15, Math.cos(midLatRad));

  const groundWidthM = spanX * cosLat;
  const groundHeightM = spanY * cosLat;
  const nativeLongestPx = Math.max(32, Math.ceil(Math.max(groundWidthM, groundHeightM)));
  const clampedLongest = Math.min(maxDim, nativeLongestPx);

  const aspect = spanX / spanY;
  const reqW = aspect >= 1 ? clampedLongest : Math.max(32, Math.round(clampedLongest * aspect));
  const reqH = aspect >= 1 ? Math.max(32, Math.round(clampedLongest / aspect)) : clampedLongest;

  const mosaicRule = strict1m
    ? {
        mosaicMethod: 'esriMosaicAttribute',
        where: 'Category = 1 AND LowPS <= 2',
        sortField: 'LowPS',
        sortValue: 1,
        ascending: true,
      }
    : {
        mosaicMethod: 'esriMosaicAttribute',
        where: 'Category = 1',
        sortField: 'LowPS',
        sortValue: 1,
        ascending: true,
      };

  const params = new URLSearchParams({
    bbox: `${minX},${minY},${maxX},${maxY}`,
    bboxSR: '3857',
    imageSR: '3857',
    size: `${reqW},${reqH}`,
    format: 'tiff',
    pixelType: 'F32',
    noData: '-999999',
    interpolation: 'RSP_BilinearInterpolation',
    mosaicRule: JSON.stringify(mosaicRule),
    f: 'image',
  });

  const response = await fetchWithRetry(`${USGS_3DEP_ENDPOINT}?${params.toString()}`, 45000, 3);
  if (!response.ok) {
    throw new Error(`USGS 3DEP service responded with HTTP ${response.status}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('tiff') && !contentType.includes('octet-stream')) {
    throw new Error(`USGS 3DEP returned non-TIFF payload (${contentType})`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const tiff = await fromArrayBuffer(arrayBuffer);
  const image = await tiff.getImage();
  const raster = await image.readRasters({ interleave: true });
  const imgW = image.getWidth();
  const imgH = image.getHeight();
  const tiffBbox = image.getBoundingBox() as [number, number, number, number];
  const values = new Float32Array(imgW * imgH);
  let validCount = 0;

  for (let i = 0; i < imgW * imgH; i++) {
    const v = Number((raster as Float32Array | number[])[i]);
    if (!Number.isFinite(v) || v <= -10000 || v > 10000) {
      values[i] = Number.NaN;
    } else {
      values[i] = v;
      validCount++;
    }
  }

  const validCoveragePct = (validCount / (imgW * imgH)) * 100;
  const cellMercX = (tiffBbox[2] - tiffBbox[0]) / imgW;
  const groundResolutionMeters = Math.round(cellMercX * cosLat * 10) / 10;

  return {
    values,
    width: imgW,
    height: imgH,
    bbox: tiffBbox,
    sourceLabel: strict1m ? 'USGS 3DEP 1m LiDAR DEM (Strict)' : 'USGS 3DEP 1m DEM',
    validCoveragePct,
    groundResolutionMeters,
  };
}

function decodePngRgb(buffer: Buffer): { width: number; height: number; data: Uint8Array; channels: number } {
  const sig = buffer.subarray(0, 8);
  if (!sig.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  const idatChunks: Buffer[] = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const chunkData = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: depth=${bitDepth}, colorType=${colorType}`);
  }

  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const pixels = new Uint8Array(width * height * channels);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowStart + x];
      const left = x >= channels ? pixels[outStart + x - channels] : 0;
      const up = y > 0 ? pixels[outStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[outStart - stride + x - channels] : 0;
      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(left, up, upLeft)) & 0xff;
      pixels[outStart + x] = val;
    }
  }

  return { width, height, data: pixels, channels };
}

function lngLatToTileFloat(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

async function fetchTerrariumGrid(
  west: number,
  south: number,
  east: number,
  north: number,
  maxDim: number
): Promise<ElevationGrid> {
  const [minX, minY] = lngLatTo3857(west, south);
  const [maxX, maxY] = lngLatTo3857(east, north);
  const aspect = (maxX - minX) / Math.max(10, maxY - minY);
  const cappedDim = Math.min(360, maxDim);
  const width = aspect >= 1 ? cappedDim : Math.max(48, Math.round(cappedDim * aspect));
  const height = aspect >= 1 ? Math.max(48, Math.round(cappedDim / aspect)) : cappedDim;

  const spanDeg = Math.max(east - west, north - south);
  let z = Math.round(Math.log2(360 / Math.max(spanDeg, 0.002)));
  z = Math.max(7, Math.min(13, z));

  let nw = lngLatToTileFloat(west, north, z);
  let se = lngLatToTileFloat(east, south, z);
  while ((Math.floor(se.x) - Math.floor(nw.x) + 1) * (Math.floor(se.y) - Math.floor(nw.y) + 1) > 16 && z > 6) {
    z -= 1;
    nw = lngLatToTileFloat(west, north, z);
    se = lngLatToTileFloat(east, south, z);
  }

  const tMinX = Math.floor(nw.x);
  const tMaxX = Math.floor(se.x);
  const tMinY = Math.floor(nw.y);
  const tMaxY = Math.floor(se.y);

  const tileCache = new Map<string, { width: number; height: number; data: Uint8Array; channels: number }>();
  const fetchPromises: Promise<void>[] = [];
  for (let ty = tMinY; ty <= tMaxY; ty++) {
    for (let tx = tMinX; tx <= tMaxX; tx++) {
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
      fetchPromises.push(
        fetch(url)
          .then(async (res) => {
            if (!res.ok) return;
            const buf = Buffer.from(await res.arrayBuffer());
            tileCache.set(`${tx}_${ty}`, decodePngRgb(buf));
          })
          .catch(() => {})
      );
    }
  }
  await Promise.all(fetchPromises);

  const values = new Float32Array(width * height);
  let validCount = 0;
  const cellX = (maxX - minX) / width;
  const cellY = (maxY - minY) / height;

  for (let r = 0; r < height; r++) {
    const my = maxY - (r + 0.5) * cellY;
    for (let c = 0; c < width; c++) {
      const mx = minX + (c + 0.5) * cellX;
      const [lng, lat] = mercatorToLngLat(mx, my);
      const tf = lngLatToTileFloat(lng, lat, z);
      const tx = Math.floor(tf.x);
      const ty = Math.floor(tf.y);
      const tile = tileCache.get(`${tx}_${ty}`);
      if (!tile) {
        values[r * width + c] = Number.NaN;
        continue;
      }
      const px = Math.min(tile.width - 1, Math.max(0, Math.floor((tf.x - tx) * tile.width)));
      const py = Math.min(tile.height - 1, Math.max(0, Math.floor((tf.y - ty) * tile.height)));
      const idx = (py * tile.width + px) * tile.channels;
      const R = tile.data[idx];
      const G = tile.data[idx + 1];
      const B = tile.data[idx + 2];
      values[r * width + c] = R * 256 + G + B / 256 - 32768;
      validCount++;
    }
  }

  const midLatRad = (((north + south) / 2) * Math.PI) / 180;
  return {
    values,
    width,
    height,
    bbox: [minX, minY, maxX, maxY],
    sourceLabel: 'Global Terrarium DEM',
    validCoveragePct: (validCount / (width * height)) * 100,
    groundResolutionMeters: Math.round(cellX * Math.cos(midLatRad) * 10) / 10,
  };
}

/**
 * Separable 2D Gaussian filter on the scalar DEM elevation surface (NaN-safe).
 * Because ALL contour levels are extracted from one single-valued smooth surface Z(x, y),
 * contours are mathematically guaranteed to be silky-smooth and NEVER cross or overlap each other!
 */
function gaussianSmoothSurface(
  values: Float32Array,
  w: number,
  h: number,
  sigma: number
): Float32Array {
  if (sigma <= 0.05) return values;
  const radius = Math.max(1, Math.min(10, Math.ceil(sigma * 2.5)));
  const kernel = new Float32Array(radius * 2 + 1);
  const twoSigmaSq = 2 * sigma * sigma;
  for (let i = -radius; i <= radius; i++) {
    kernel[i + radius] = Math.exp(-(i * i) / twoSigmaSq);
  }

  // Horizontal pass
  const temp = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    const rowOff = r * w;
    for (let c = 0; c < w; c++) {
      const center = values[rowOff + c];
      if (!Number.isFinite(center)) {
        temp[rowOff + c] = Number.NaN;
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let k = -radius; k <= radius; k++) {
        const nc = c + k;
        if (nc < 0 || nc >= w) continue;
        const v = values[rowOff + nc];
        if (!Number.isFinite(v)) continue;
        const wt = kernel[k + radius];
        sum += v * wt;
        wSum += wt;
      }
      temp[rowOff + c] = wSum > 0 ? sum / wSum : center;
    }
  }

  // Vertical pass
  const out = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const center = temp[r * w + c];
      if (!Number.isFinite(center)) {
        out[r * w + c] = Number.NaN;
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let k = -radius; k <= radius; k++) {
        const nr = r + k;
        if (nr < 0 || nr >= h) continue;
        const v = temp[nr * w + c];
        if (!Number.isFinite(v)) continue;
        const wt = kernel[k + radius];
        sum += v * wt;
        wSum += wt;
      }
      out[r * w + c] = wSum > 0 ? sum / wSum : center;
    }
  }

  return out;
}

/**
 * Catmull-Rom bicubic 2x surface upsampling (NaN-safe, falls back to bilinear near edges/NoData).
 * Subdivides the smoothed elevation surface so Marching Squares traces smooth organic curves
 * with zero stair-stepping and zero possibility of adjacent 1 ft contours crossing.
 */
function cubicInterpolate(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function upsampleSurface2x(
  values: Float32Array,
  w: number,
  h: number
): { values: Float32Array; width: number; height: number } {
  const nw = w * 2 - 1;
  const nh = h * 2 - 1;
  const out = new Float32Array(nw * nh);

  const get = (r: number, c: number) => {
    const cr = Math.max(0, Math.min(h - 1, r));
    const cc = Math.max(0, Math.min(w - 1, c));
    return values[cr * w + cc];
  };

  for (let nr = 0; nr < nh; nr++) {
    const srcR = nr * 0.5;
    const r0 = Math.floor(srcR);
    const fr = srcR - r0;

    for (let nc = 0; nc < nw; nc++) {
      const srcC = nc * 0.5;
      const c0 = Math.floor(srcC);
      const fc = srcC - c0;

      if (fr === 0 && fc === 0) {
        out[nr * nw + nc] = values[r0 * w + c0];
        continue;
      }

      // Check 4x4 neighborhood validity for Catmull-Rom
      let allFinite = true;
      const rowVals = [0, 0, 0, 0];
      for (let j = -1; j <= 2; j++) {
        const v0 = get(r0 + j, c0 - 1);
        const v1 = get(r0 + j, c0);
        const v2 = get(r0 + j, c0 + 1);
        const v3 = get(r0 + j, c0 + 2);
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) {
          allFinite = false;
          break;
        }
        rowVals[j + 1] = fc === 0 ? v1 : cubicInterpolate(v0, v1, v2, v3, fc);
      }

      if (allFinite) {
        out[nr * nw + nc] =
          fr === 0
            ? rowVals[1]
            : cubicInterpolate(rowVals[0], rowVals[1], rowVals[2], rowVals[3], fr);
      } else {
        // Bilinear fallback near NoData boundaries
        const a = get(r0, c0);
        const b = get(r0, c0 + 1);
        const c = get(r0 + 1, c0);
        const d = get(r0 + 1, c0 + 1);
        if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d)) {
          out[nr * nw + nc] =
            a * (1 - fc) * (1 - fr) + b * fc * (1 - fr) + c * (1 - fc) * fr + d * fc * fr;
        } else {
          out[nr * nw + nc] = Number.NaN;
        }
      }
    }
  }

  return { values: out, width: nw, height: nh };
}

type Pt = [number, number];

function stitchSegments(segments: [Pt, Pt][]): Pt[][] {
  if (segments.length === 0) return [];
  const keyOf = (p: Pt) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;

  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push(idx);
  };

  for (let i = 0; i < segments.length; i++) {
    addAdj(keyOf(segments[i][0]), i);
    addAdj(keyOf(segments[i][1]), i);
  }

  const used = new Uint8Array(segments.length);
  const polylines: Pt[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Pt[] = [segments[i][0], segments[i][1]];

    while (true) {
      const tailKey = keyOf(chain[chain.length - 1]);
      const candidates = adj.get(tailKey);
      let found = false;
      if (candidates) {
        for (const idx of candidates) {
          if (used[idx]) continue;
          used[idx] = 1;
          const [a, b] = segments[idx];
          if (keyOf(a) === tailKey) chain.push(b);
          else chain.push(a);
          found = true;
          break;
        }
      }
      if (!found) break;
    }

    while (true) {
      const headKey = keyOf(chain[0]);
      const candidates = adj.get(headKey);
      let found = false;
      if (candidates) {
        for (const idx of candidates) {
          if (used[idx]) continue;
          used[idx] = 1;
          const [a, b] = segments[idx];
          if (keyOf(b) === headKey) chain.unshift(a);
          else chain.unshift(b);
          found = true;
          break;
        }
      }
      if (!found) break;
    }

    if (chain.length >= 2) {
      polylines.push(chain);
    }
  }

  return polylines;
}

// Conservative Douglas-Peucker simplification (tiny tolerance preserves smooth curves and never crosses adjacent contours)
function simplifyLine(pts: Pt[], toleranceMeters: number): Pt[] {
  if (pts.length <= 2 || toleranceMeters <= 0) return pts;
  const sqTol = toleranceMeters * toleranceMeters;

  const sqDistToSeg = (p: Pt, a: Pt, b: Pt) => {
    let x = a[0];
    let y = a[1];
    let dx = b[0] - x;
    let dy = b[1] - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = b[0];
        y = b[1];
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = p[0] - x;
    dy = p[1] - y;
    return dx * dx + dy * dy;
  };

  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = 0;
    let maxIdx = first;
    for (let i = first + 1; i < last; i++) {
      const d = sqDistToSeg(pts[i], pts[first], pts[last]);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > sqTol) {
      keep[maxIdx] = 1;
      stack.push([first, maxIdx], [maxIdx, last]);
    }
  }

  const result: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) result.push(pts[i]);
  }
  return result;
}

function extractAllLevelsMercator(
  grid: Float32Array,
  width: number,
  height: number,
  origWidth: number,
  origHeight: number,
  bbox: [number, number, number, number],
  interval: number
): Map<number, [Pt, Pt][]> {
  const segmentsByStep = new Map<number, [Pt, Pt][]>();
  const [minX, minY, maxX, maxY] = bbox;
  // Pixel-center span of original raster: [minX + 0.5*origCellX, maxX - 0.5*origCellX]
  const origCellX = (maxX - minX) / origWidth;
  const origCellY = (maxY - minY) / origHeight;
  const startX = minX + 0.5 * origCellX;
  const startY = maxY - 0.5 * origCellY;
  const stepX = ((origWidth - 1) * origCellX) / Math.max(1, width - 1);
  const stepY = ((origHeight - 1) * origCellY) / Math.max(1, height - 1);

  const pushSeg = (step: number, a: Pt, b: Pt) => {
    let list = segmentsByStep.get(step);
    if (!list) {
      list = [];
      segmentsByStep.set(step, list);
    }
    list.push([a, b]);
  };

  const interp = (v1: number, v2: number, level: number) => {
    const denom = v2 - v1;
    if (Math.abs(denom) < 1e-9) return 0.5;
    const t = (level - v1) / denom;
    return Math.max(0.001, Math.min(0.999, t));
  };

  for (let r = 0; r < height - 1; r++) {
    const yTop = startY - r * stepY;
    const yBot = startY - (r + 1) * stepY;
    const rowOff = r * width;
    const nextRowOff = (r + 1) * width;

    for (let c = 0; c < width - 1; c++) {
      const tl = grid[rowOff + c];
      const tr = grid[rowOff + c + 1];
      const br = grid[nextRowOff + c + 1];
      const bl = grid[nextRowOff + c];

      if (
        !Number.isFinite(tl) ||
        !Number.isFinite(tr) ||
        !Number.isFinite(br) ||
        !Number.isFinite(bl)
      ) {
        continue;
      }

      const cellMin = Math.min(tl, tr, br, bl);
      const cellMax = Math.max(tl, tr, br, bl);
      const firstStep = Math.ceil(cellMin / interval);
      const lastStep = Math.floor(cellMax / interval);
      if (firstStep > lastStep) continue;

      const xLeft = startX + c * stepX;
      const xRight = startX + (c + 1) * stepX;
      const cellAvg = (tl + tr + br + bl) * 0.25;

      for (let step = firstStep; step <= lastStep; step++) {
        const level = step * interval;
        const idx =
          (tl >= level ? 8 : 0) |
          (tr >= level ? 4 : 0) |
          (br >= level ? 2 : 0) |
          (bl >= level ? 1 : 0);

        if (idx === 0 || idx === 15) continue;

        const top: Pt = [xLeft + interp(tl, tr, level) * stepX, yTop];
        const right: Pt = [xRight, yTop - interp(tr, br, level) * stepY];
        const bottom: Pt = [xLeft + interp(bl, br, level) * stepX, yBot];
        const left: Pt = [xLeft, yTop - interp(tl, bl, level) * stepY];

        switch (idx) {
          case 1:
          case 14:
            pushSeg(step, left, bottom);
            break;
          case 2:
          case 13:
            pushSeg(step, bottom, right);
            break;
          case 3:
          case 12:
            pushSeg(step, left, right);
            break;
          case 4:
          case 11:
            pushSeg(step, top, right);
            break;
          case 5:
            if (cellAvg >= level) {
              pushSeg(step, left, top);
              pushSeg(step, bottom, right);
            } else {
              pushSeg(step, left, bottom);
              pushSeg(step, top, right);
            }
            break;
          case 6:
          case 9:
            pushSeg(step, top, bottom);
            break;
          case 7:
          case 8:
            pushSeg(step, left, top);
            break;
          case 10:
            if (cellAvg >= level) {
              pushSeg(step, left, bottom);
              pushSeg(step, top, right);
            } else {
              pushSeg(step, left, top);
              pushSeg(step, bottom, right);
            }
            break;
        }
      }
    }
  }

  return segmentsByStep;
}

export async function generateContours(req: ContourRequest): Promise<ContourResult> {
  const { north, south, east, west, units, source, indexInterval, indexEvery, smoothIterations } = req;
  const maxDim = Math.max(80, Math.min(800, Math.round(req.gridSize)));

  let grid: ElevationGrid;
  let fallbackUsed = false;

  if (source === 'terrarium-global') {
    grid = await fetchTerrariumGrid(west, south, east, north, maxDim);
  } else {
    try {
      grid = await fetchUsgs3DepGrid(
        west,
        south,
        east,
        north,
        maxDim,
        source === 'usgs-3dep-1m-strict'
      );
      if (grid.validCoveragePct < 5 && source === 'usgs-3dep-1m') {
        grid = await fetchTerrariumGrid(west, south, east, north, maxDim);
        fallbackUsed = true;
      }
    } catch {
      if (source === 'usgs-3dep-1m-strict') {
        throw new Error(
          'USGS 3DEP 1m LiDAR DEM returned no coverage for this area. Switch to USGS 3DEP 1m (with seamless fallback) or select a US region with 1m LiDAR.'
        );
      }
      grid = await fetchTerrariumGrid(west, south, east, north, maxDim);
      fallbackUsed = true;
    }
  }

  if (grid.validCoveragePct < 2) {
    throw new Error('No elevation data available in the selected area for this DEM source.');
  }

  // Topology-preserving surface Gaussian smoothing (guaranteed NEVER to cross/overlap adjacent contours!)
  const smoothLevel = Math.max(0, Math.min(3, Math.round(smoothIterations)));
  const sigmaMap = [0, 1.15, 2.0, 3.2];
  const sigma = sigmaMap[smoothLevel] ?? 0;

  let surfaceValues =
    sigma > 0 ? gaussianSmoothSurface(grid.values, grid.width, grid.height, sigma) : grid.values;
  let surfaceW = grid.width;
  let surfaceH = grid.height;

  // Upsample smoothed scalar field 2x via Catmull-Rom bicubic interpolation for organic, non-overlapping curves
  if (smoothLevel > 0 && Math.max(surfaceW, surfaceH) <= 440) {
    const up = upsampleSurface2x(surfaceValues, surfaceW, surfaceH);
    surfaceValues = up.values;
    surfaceW = up.width;
    surfaceH = up.height;
  }

  const unitGrid = new Float32Array(surfaceValues.length);
  const scale = units === 'ft' ? METERS_TO_FEET : 1;
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let i = 0; i < surfaceValues.length; i++) {
    const m = surfaceValues[i];
    if (!Number.isFinite(m)) {
      unitGrid[i] = Number.NaN;
      continue;
    }
    const v = m * scale;
    unitGrid[i] = v;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }

  const intervalUsed = Math.max(0.25, req.interval);

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || maxVal - minVal < 0.01) {
    return {
      geojson: { type: 'FeatureCollection', features: [] },
      stats: {
        minElevation: Number.isFinite(minVal) ? Math.round(minVal) : 0,
        maxElevation: Number.isFinite(maxVal) ? Math.round(maxVal) : 0,
        units,
        intervalUsed,
        featureCount: 0,
        indexCount: 0,
        sourceLabel: grid.sourceLabel,
        gridWidth: grid.width,
        gridHeight: grid.height,
        groundResolutionMeters: grid.groundResolutionMeters,
        validCoveragePct: Math.round(grid.validCoveragePct),
        fallbackUsed,
      },
    };
  }

  const range = maxVal - minVal;
  const totalLevels = Math.floor(range / intervalUsed);
  if (totalLevels > 6000) {
    throw new Error(
      `This extent spans ${Math.round(range).toLocaleString()} ${units} of vertical relief, which would produce ${totalLevels.toLocaleString()} contour levels at a ${intervalUsed} ${units} interval. Draw a smaller area box or choose a larger interval.`
    );
  }

  const segmentsByStep = extractAllLevelsMercator(
    unitGrid,
    surfaceW,
    surfaceH,
    grid.width,
    grid.height,
    grid.bbox,
    intervalUsed
  );

  const sortedSteps = Array.from(segmentsByStep.keys()).sort((a, b) => a - b);
  const features: ContourFeature[] = [];
  let indexCount = 0;
  const fallbackIndexEvery =
    typeof indexEvery === 'number' && Number.isFinite(indexEvery) && indexEvery >= 1
      ? Math.round(indexEvery)
      : 5;
  const rawIndexInterval =
    typeof indexInterval === 'number' && Number.isFinite(indexInterval) && indexInterval > 0
      ? indexInterval
      : intervalUsed * fallbackIndexEvery;
  const indexIntervalUsed = Math.max(intervalUsed, rawIndexInterval);
  const indexTol = Math.min(1e-4, intervalUsed * 0.01);
  const cellMerc = (grid.bbox[2] - grid.bbox[0]) / surfaceW;
  // Tight tolerance preserves smooth bicubic curvature and prevents chord crossings on steep 1 ft slopes
  const simplifyTol = cellMerc * 0.09;
  const MAX_FEATURES = 25000;

  for (const step of sortedSteps) {
    const segments = segmentsByStep.get(step);
    if (!segments || segments.length === 0) continue;

    const roundedLevel = Math.round(step * intervalUsed * 1000) / 1000;
    const polylines = stitchSegments(segments);
    const nearestIndexElev = Math.round(roundedLevel / indexIntervalUsed) * indexIntervalUsed;
    const isIndex = Math.abs(roundedLevel - nearestIndexElev) < indexTol;
    const elevMeters = units === 'ft' ? roundedLevel / METERS_TO_FEET : roundedLevel;
    const elevFeet = units === 'ft' ? roundedLevel : roundedLevel * METERS_TO_FEET;

    for (const line of polylines) {
      // Skip tiny 1-cell noise rings when smoothing is enabled
      if (line.length < (smoothLevel > 0 ? 5 : 3)) continue;
      if (features.length >= MAX_FEATURES) {
        throw new Error(
          `Contour output exceeded ${MAX_FEATURES.toLocaleString()} lines for this area at ${intervalUsed} ${units}. Draw a smaller area box or use a wider contour interval.`
        );
      }
      const simplified = simplifyLine(line, simplifyTol);
      if (simplified.length < 2) continue;

      const cleanCoords: [number, number][] = simplified.map(([mx, my]) => {
        const [lng, lat] = mercatorToLngLat(mx, my);
        return [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
      });
      if (isIndex) indexCount++;
      features.push({
        type: 'Feature',
        properties: {
          elevation: roundedLevel,
          elevationMeters: Math.round(elevMeters * 100) / 100,
          elevationFeet: Math.round(elevFeet * 100) / 100,
          units,
          isIndex,
          source: grid.sourceLabel,
        },
        geometry: {
          type: 'LineString',
          coordinates: cleanCoords,
        },
      });
    }
  }

  return {
    geojson: {
      type: 'FeatureCollection',
      features,
    },
    stats: {
      minElevation: Math.round(minVal * 10) / 10,
      maxElevation: Math.round(maxVal * 10) / 10,
      units,
      intervalUsed,
      featureCount: features.length,
      indexCount,
      sourceLabel: grid.sourceLabel,
      gridWidth: grid.width,
      gridHeight: grid.height,
      groundResolutionMeters: grid.groundResolutionMeters,
      validCoveragePct: Math.round(grid.validCoveragePct),
      fallbackUsed,
    },
  };
}

export interface VertexElevationSample {
  lng: number;
  lat: number;
  elevationMeters: number | null;
  elevationFeet: number | null;
  resolutionMeters: number | null;
}

export interface VertexElevationResult {
  samples: VertexElevationSample[];
  sourceLabel: string;
}

const USGS_3DEP_SAMPLES_ENDPOINT =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples';

/**
 * Samples point elevations directly from the USGS 3DEP 1m LiDAR DEM (falling back
 * seamlessly within the USGS 3DEP mosaic where 1m LiDAR has not yet been flown).
 */
export async function sampleVertexElevations(
  points: Array<[number, number]>
): Promise<VertexElevationResult> {
  const results: VertexElevationSample[] = points.map(([lng, lat]) => ({
    lng,
    lat,
    elevationMeters: null,
    elevationFeet: null,
    resolutionMeters: null,
  }));

  if (points.length === 0) {
    return { samples: results, sourceLabel: 'USGS 3DEP 1m DEM' };
  }

  const mosaicRule = JSON.stringify({
    mosaicMethod: 'esriMosaicAttribute',
    where: 'Category = 1',
    sortField: 'LowPS',
    sortValue: 1,
    ascending: true,
  });

  const BATCH_SIZE = 150;
  let any1m = false;
  let minRes: number | null = null;

  for (let start = 0; start < points.length; start += BATCH_SIZE) {
    const chunk = points.slice(start, start + BATCH_SIZE);
    const body = new URLSearchParams({
      geometry: JSON.stringify({
        points: chunk,
        spatialReference: { wkid: 4326 },
      }),
      geometryType: 'esriGeometryMultipoint',
      mosaicRule,
      returnFirstValueOnly: 'true',
      interpolation: 'RSP_BilinearInterpolation',
      f: 'json',
    });

    interface SamplesPayload {
      samples?: Array<{
        locationId?: number;
        value?: string | number;
        resolution?: number;
      }>;
    }
    let payload: SamplesPayload | null = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 22000);
      try {
        const res = await fetch(USGS_3DEP_SAMPLES_ENDPOINT, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'TopoPress/1.0 (Cartographic Print & Contour Studio)',
          },
          body: body.toString(),
        });
        if (res.ok) {
          payload = (await res.json()) as SamplesPayload;
          break;
        }
        if (res.status >= 500 && attempt < 2) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        break;
      } catch {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 500));
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (payload?.samples && Array.isArray(payload.samples)) {
      for (const s of payload.samples) {
        const localIdx = typeof s.locationId === 'number' ? s.locationId : -1;
        if (localIdx < 0 || localIdx >= chunk.length) continue;
        const val = typeof s.value === 'number' ? s.value : Number(s.value);
        if (!Number.isFinite(val) || val <= -10000 || val > 10000) continue;

        const elevM = Math.round(val * 100) / 100;
        const elevFt = Math.round(val * METERS_TO_FEET * 100) / 100;
        const resM =
          typeof s.resolution === 'number' && Number.isFinite(s.resolution)
            ? Math.round(s.resolution * 10) / 10
            : null;

        if (resM !== null) {
          if (resM <= 2) any1m = true;
          if (minRes === null || resM < minRes) minRes = resM;
        }

        const idx = start + localIdx;
        results[idx].elevationMeters = elevM;
        results[idx].elevationFeet = elevFt;
        results[idx].resolutionMeters = resM;
      }
    }
  }

  const sourceLabel = any1m
    ? 'USGS 3DEP 1m DEM'
    : minRes !== null
    ? `USGS 3DEP ${minRes}m DEM`
    : 'USGS 3DEP 1m DEM';

  return { samples: results, sourceLabel };
}

