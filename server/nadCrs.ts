import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface NadCrsEntry {
  code: string;
  name: string;
  datum: 'NAD83' | 'NAD27';
  realization: string;
  category: 'state-plane' | 'utm' | 'geographic';
  proj4Meters: string;
  isGeographic: boolean;
  bbox: [number, number, number, number] | null; // [north, west, south, east]
}

interface RawEpsgRecord {
  code: string;
  name: string;
  kind?: string;
  unit?: string | null;
  proj4?: string | null;
  bbox?: [number, number, number, number] | null;
}

let cachedCatalog: NadCrsEntry[] | null = null;

function sanitizeProj4ToMeters(
  raw: string,
  name: string,
  bbox: [number, number, number, number] | null
): string {
  let s = raw
    .replace(/\+type=crs\b/g, '')
    .replace(/\+nadgrids=\S+/g, '')
    .replace(/\+units=\S+/g, '+units=m')
    .replace(/\+vunits=\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const isLongLat = /\+proj=longlat\b/.test(s);
  if (!isLongLat && !/\+units=m\b/.test(s)) {
    s += ' +units=m';
  }

  if (/^NAD27\b/.test(name) && !/\+towgs84=/.test(s)) {
    // Official DMA/NGA NAD27-to-WGS84 3-parameter datum shifts by North American region
    const midLat = bbox ? (bbox[0] + bbox[2]) / 2 : 39;
    const midLng = bbox ? (bbox[1] + bbox[3]) / 2 : -98;
    let shift = '-8,160,176'; // CONUS
    if (midLat > 51 && midLng < -128) shift = '-5,135,172'; // Alaska
    else if (midLat < 24 && midLng < -140) shift = '61,-285,-181'; // Hawaii
    else if (midLat < 22 && midLng > -70) shift = '11,72,-101'; // Puerto Rico & USVI
    else if (midLat > 49) shift = '-10,158,187'; // Canada
    s += ` +towgs84=${shift}`;
  }

  return s;
}

export function getAllNadCoordinateSystems(): NadCrsEntry[] {
  if (cachedCatalog) return cachedCatalog;

  const all = require('epsg-index/all.json') as Record<string, RawEpsgRecord>;
  const byNormName = new Map<string, { raw: RawEpsgRecord; cleanName: string }>();

  for (const rec of Object.values(all)) {
    if (!rec || !rec.proj4 || !rec.name) continue;
    if (!/^NAD(83|27)\b/.test(rec.name)) continue;
    if (
      rec.kind === 'CRS-GEOG3DCRS' ||
      rec.kind === 'CRS-GCENCRS' ||
      rec.kind === 'CRS-COMPOUNDCRS'
    ) {
      continue;
    }
    if (/\+proj=geocent\b/.test(rec.proj4)) continue;

    // Deduplicate (ftUS)/(ft)/(metre) twins since linear units are chosen explicitly in the DXF exporter
    const cleanName = rec.name
      .replace(/\s*\((ftUS|ft|US survey feet|metre|meter)\)\s*$/i, '')
      .trim();

    const existing = byNormName.get(cleanName);
    if (!existing || (existing.raw.unit !== 'metre' && rec.unit === 'metre')) {
      byNormName.set(cleanName, { raw: rec, cleanName });
    }
  }

  const list: NadCrsEntry[] = [];
  for (const { raw, cleanName } of byNormName.values()) {
    const datum: 'NAD83' | 'NAD27' = cleanName.startsWith('NAD27') ? 'NAD27' : 'NAD83';
    const realization = cleanName.includes(' / ') ? cleanName.split(' / ')[0] : cleanName;
    const proj4Meters = sanitizeProj4ToMeters(raw.proj4!, cleanName, raw.bbox ?? null);
    const isGeographic = /\+proj=longlat\b/.test(proj4Meters);
    const category: NadCrsEntry['category'] = isGeographic
      ? 'geographic'
      : /\bUTM\s+zone\b/i.test(cleanName)
      ? 'utm'
      : 'state-plane';

    list.push({
      code: `EPSG:${raw.code}`,
      name: cleanName,
      datum,
      realization,
      category,
      proj4Meters,
      isGeographic,
      bbox: raw.bbox ?? null,
    });
  }

  // Sort cleanly: canonical NAD83 & NAD27 first, then realizations alphabetically
  const realizationRank = (r: string) => {
    if (r === 'NAD83') return 0;
    if (r === 'NAD83(2011)') return 1;
    if (r === 'NAD83(HARN)') return 2;
    if (r === 'NAD27') return 3;
    return 4;
  };

  list.sort((a, b) => {
    const ra = realizationRank(a.realization);
    const rb = realizationRank(b.realization);
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  cachedCatalog = list;
  return list;
}
