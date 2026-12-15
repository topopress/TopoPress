import dns from 'node:dns/promises';
import net from 'node:net';
import {
  fetchOpenLandParcelDetail,
  getOpenLandCountyInfo,
  queryOpenLandCountyParcels,
  type OpenLandCountyInfo,
} from './openland.ts';

export type ParcelSourceScope = 'county' | 'state' | 'openland' | 'custom';
export type ParcelSourcePreference = 'auto' | 'state' | 'openland' | 'custom';

export interface ParcelQueryRequest {
  north: number;
  south: number;
  east: number;
  west: number;
  sourcePreference?: ParcelSourcePreference;
  customServiceUrl?: string;
  openlandSessionToken?: string;
}

export interface NormalizedParcelProperties {
  parcelUid: string;
  parcelId: string;
  owner: string;
  acreage: number | null;
  acreageSource: 'attribute' | 'calculated' | null;
  siteAddress: string;
  mailingAddress: string;
  assessedValue: number | null;
  landValue: number | null;
  improvementValue: number | null;
  landUse: string;
  legalDescription: string;
  subdivision: string;
  county: string;
  state: string;
  dataSource: string;
  sourceScope: ParcelSourceScope;
  /** All original non-empty GIS fields preserved verbatim */
  rawAttributes: Record<string, string | number | boolean>;
  /** Flattened attributes also copied onto properties for GIS/GeoJSON tools */
  [key: string]: unknown;
}

export interface ParcelFeature {
  type: 'Feature';
  properties: NormalizedParcelProperties;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

export interface ParcelQueryResult {
  geojson: {
    type: 'FeatureCollection';
    features: ParcelFeature[];
  };
  meta: {
    jurisdiction: string;
    countyName: string;
    countyFips: string;
    stateCode: string;
    stateName: string;
    sourceScope: ParcelSourceScope;
    sourceName: string;
    serviceUrl: string;
    fallbackUsed: boolean;
    fallbackReason?: string;
    featureCount: number;
    exceededTransferLimit: boolean;
  };
}

interface JurisdictionInfo {
  countyName: string;
  countyFips: string;
  stateCode: string;
  stateName: string;
}

interface DiscoveredService {
  url: string;
  title: string;
  scope: ParcelSourceScope;
  ts: number;
}

interface CountyParcelRegistryEntry {
  title: string;
  url: string;
  protocol?: 'arcgis' | 'wfs';
  typeName?: string;
}

// Curated authoritative County / Locality GIS parcel endpoints keyed by 5-digit County FIPS
const COUNTY_PARCEL_REGISTRY: Record<string, CountyParcelRegistryEntry[]> = {
  '51027': [
    {
      title: 'Buchanan County, VA WebGIS Parcels',
      url: 'https://www.webgis.net/arcgis/rest/services/VA/Buchanan/MapServer/11',
    },
  ],
  '51051': [
    {
      title: 'Dickenson County, VA WebGIS Parcels',
      url: 'https://services8.arcgis.com/5gMtNRFayyAPvHSm/arcgis/rest/services/Dickenson_Co_Parcels_REJoin/FeatureServer/2',
    },
  ],
  '51185': [
    {
      title: 'Tazewell County, VA InteractiveGIS Parcels',
      url: 'https://tazewellcova.interactivegis.com/geoserver/tazewellcova/ows',
      protocol: 'wfs',
      typeName: 'tazewellcova:parcels',
    },
  ],
};

interface StateParcelRegistryEntry {
  title: string;
  url: string;
  /** Optional companion ArcGIS attribute table (e.g. MapWV ParcelSummary) joined by key field */
  joinTableUrl?: string;
  joinField?: string;
  /** Prefer this official statewide county-assessor system directly over generic ArcGIS Online county discovery */
  preferOverAutoCountyDiscovery?: boolean;
}

// Curated authoritative public statewide ArcGIS REST parcel endpoints (fallback when local county GIS is unavailable, or primary when marked authoritative statewide)
const STATE_PARCEL_REGISTRY: Record<string, StateParcelRegistryEntry[]> = {
  CO: [
    {
      title: 'Colorado Public Parcels (Statewide)',
      url: 'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0',
    },
  ],
  FL: [
    {
      title: 'Florida Statewide Cadastral Property Appraiser Parcels (DEP / DOR)',
      url: 'https://ca.dep.state.fl.us/arcgis/rest/services/Map_Direct/Boundaries/MapServer/16',
    },
  ],
  MD: [
    {
      title: 'Maryland MD iMAP Parcel Boundaries (Statewide)',
      url: 'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_ParcelBoundaries/MapServer/0',
    },
  ],
  NC: [
    {
      title: 'North Carolina NC OneMap Parcels (Statewide)',
      url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/0',
    },
  ],
  NY: [
    {
      title: 'New York State Tax Parcels Public (NYS GIS)',
      url: 'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcels_Public/FeatureServer/1',
    },
  ],
  VA: [
    {
      title: 'Virginia VGIN Statewide Parcels',
      url: 'https://vginmaps.vdem.virginia.gov/arcgis/rest/services/VA_Base_Layers/VA_Parcels/FeatureServer/0',
    },
  ],
  WA: [
    {
      title: 'Washington State Current Parcels (WaTech)',
      url: 'https://services.arcgis.com/jsIt88o09Q0r1j8h/arcgis/rest/services/Current_Parcels/FeatureServer/0',
    },
  ],
  WI: [
    {
      title: 'Wisconsin Statewide Parcels (WLIP / SCO)',
      url: 'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0',
    },
  ],
  WV: [
    {
      title: 'West Virginia MapWV Property Viewer (WVGISTC / WV Tax Dept)',
      url: 'https://services.wvgis.wvu.edu/arcgis/rest/services/Planning_Cadastre/WV_Parcels/MapServer/0',
      joinTableUrl:
        'https://services.wvgis.wvu.edu/arcgis/rest/services/Planning_Cadastre/WV_Parcels/MapServer/11',
      joinField: 'CleanParcelID',
      preferOverAutoCountyDiscovery: true,
    },
  ],
};

const COUNTY_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const countyServiceCache = new Map<string, DiscoveredService | null>();
const stateServiceCache = new Map<string, DiscoveredService | null>();
const resolvedLayerCache = new Map<string, { url: string; fields: string[]; ts: number }>();

const USER_AGENT = 'TopoPress/1.0 (Cartographic Print & Parcel Studio)';

// --- Strict SSRF & Public GIS Host Validation ---

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('ff')) return true; // multicast
    const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) return isPrivateOrReservedIpv4(v4Mapped[1]);
    return false;
  }
  return true;
}

export async function assertSafePublicGisUrl(rawUrl: string, allowWfs = false): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid GIS service URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('GIS service URL must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('GIS service URL must not contain embedded credentials.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    net.isIP(host) !== 0
  ) {
    throw new Error('GIS service URL must point to a public domain name.');
  }

  // Must look like an ArcGIS REST MapServer/FeatureServer URL (or GeoServer WFS when explicitly enabled)
  const pathLower = parsed.pathname.toLowerCase();
  const isArcGisRest =
    pathLower.includes('/rest/services/') &&
    (pathLower.includes('/featureserver') || pathLower.includes('/mapserver'));
  const isGeoServerWfs =
    allowWfs &&
    pathLower.includes('/geoserver/') &&
    (pathLower.endsWith('/ows') || pathLower.endsWith('/wfs'));
  if (!isArcGisRest && !isGeoServerWfs) {
    throw new Error('URL must be a public ArcGIS REST FeatureServer or MapServer endpoint.');
  }

  // Reject tile-only hosts that do not support vector attribute queries
  if (host === 'tiles.arcgis.com' || host.endsWith('.tiles.arcgis.com')) {
    throw new Error('Tile-only map services do not provide queryable parcel attributes.');
  }

  // Resolve DNS and block any private/loopback/metadata IP ranges
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Unable to resolve GIS host "${host}".`);
  }
  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for GIS host "${host}".`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Blocked request to non-public network address.');
    }
  }

  return parsed;
}

async function fetchJsonSafe(
  url: string,
  timeoutMs = 10000,
  skipGisPathCheck = false,
  allowWfs = false
): Promise<unknown> {
  if (!skipGisPathCheck) {
    await assertSafePublicGisUrl(url, allowWfs);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = url;
    for (let redirects = 0; redirects < 3; redirects++) {
      const res = await fetch(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json, application/geo+json',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error(`HTTP ${res.status}`);
        const nextUrl = new URL(loc, currentUrl).toString();
        if (!skipGisPathCheck) {
          await assertSafePublicGisUrl(nextUrl, allowWfs);
        } else {
          const parsedNext = new URL(nextUrl);
          if (parsedNext.protocol !== 'https:') throw new Error('Unsafe redirect protocol');
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const text = await res.text();
      if (!text || text.trimStart().startsWith('<')) {
        throw new Error('Non-JSON response from GIS server');
      }
      return JSON.parse(text);
    }
    throw new Error('Too many redirects');
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonSafePost(
  url: string,
  formParams: URLSearchParams,
  timeoutMs = 10000
): Promise<unknown> {
  await assertSafePublicGisUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formParams.toString(),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    if (!text || text.trimStart().startsWith('<')) {
      throw new Error('Non-JSON response from GIS server');
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

// --- Jurisdiction Resolution (County / Locality + State) ---

async function lookupJurisdiction(lat: number, lng: number): Promise<JurisdictionInfo | null> {
  // Primary: FCC Census Area API (fast, exact county + state FIPS)
  try {
    const fccUrl = `https://geo.fcc.gov/api/census/area?lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}&format=json`;
    const data = (await fetchJsonSafe(fccUrl, 6000, true)) as {
      results?: Array<{
        county_name?: string;
        county_fips?: string;
        state_code?: string;
        state_name?: string;
      }>;
    };
    const hit = data?.results?.[0];
    if (hit?.county_name && hit?.state_code && hit?.state_name) {
      return {
        countyName: hit.county_name.trim(),
        countyFips: String(hit.county_fips || '').trim(),
        stateCode: hit.state_code.trim().toUpperCase(),
        stateName: hit.state_name.trim(),
      };
    }
  } catch {
    // Fall through to TIGERweb
  }

  // Fallback: US Census TIGERweb Counties + States MapServer
  try {
    const geomParam = encodeURIComponent(`${lng},${lat}`);
    const countyUrl = `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query?f=json&geometry=${geomParam}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=NAME,BASENAME,GEOID,STATE&returnGeometry=false`;
    const stateUrl = `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/0/query?f=json&geometry=${geomParam}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=NAME,STUSAB&returnGeometry=false`;
    const [cData, sData] = (await Promise.all([
      fetchJsonSafe(countyUrl, 7000, true),
      fetchJsonSafe(stateUrl, 7000, true),
    ])) as [
      { features?: Array<{ attributes?: Record<string, string> }> },
      { features?: Array<{ attributes?: Record<string, string> }> }
    ];
    const cAttr = cData?.features?.[0]?.attributes;
    const sAttr = sData?.features?.[0]?.attributes;
    if (cAttr?.NAME && sAttr?.STUSAB && sAttr?.NAME) {
      return {
        countyName: cAttr.NAME.trim(),
        countyFips: String(cAttr.GEOID || '').trim(),
        stateCode: sAttr.STUSAB.trim().toUpperCase(),
        stateName: sAttr.NAME.trim(),
      };
    }
  } catch {
    // Ignore
  }

  return null;
}

// --- ArcGIS Layer Inspection & Parcel Candidate Scoring ---

const BAD_TITLE_KEYWORDS = [
  'footprint',
  'septic',
  'easement',
  'zoning',
  'flood',
  'wetland',
  'school',
  'voting',
  'precinct',
  'crime',
  'census',
  'tile',
  'basemap',
  'corridor',
  'pel ',
  'tylerepl',
  'park ',
  'parks ',
  'trails',
  'address point',
  'building',
  'permit',
  'hydrant',
  'utility',
  'sewer',
  'water',
];

function stripServiceTrailingSlash(url: string): string {
  return url.trim().replace(/\?.*$/, '').replace(/\/+$/, '');
}

async function resolveParcelLayerUrl(
  serviceUrl: string
): Promise<{ url: string; fields: string[] } | null> {
  const cleanUrl = stripServiceTrailingSlash(serviceUrl);
  const cached = resolvedLayerCache.get(cleanUrl);
  if (cached && Date.now() - cached.ts < COUNTY_CACHE_TTL_MS) {
    return { url: cached.url, fields: cached.fields };
  }

  try {
    await assertSafePublicGisUrl(cleanUrl);
  } catch {
    return null;
  }

  // If URL already ends in a numeric layer ID (e.g. .../FeatureServer/0), inspect it directly
  const endsWithLayerId = /\/(FeatureServer|MapServer)\/\d+$/i.test(cleanUrl);
  if (endsWithLayerId) {
    try {
      const meta = (await fetchJsonSafe(`${cleanUrl}?f=json`, 6500)) as {
        geometryType?: string;
        capabilities?: string;
        fields?: Array<{ name?: string }>;
        error?: unknown;
      };
      if (meta?.error) return null;
      if (meta?.geometryType && meta.geometryType !== 'esriGeometryPolygon') return null;
      if (meta?.capabilities && !meta.capabilities.toLowerCase().includes('query')) return null;
      const fields = (meta?.fields || []).map((f) => String(f.name || '')).filter(Boolean);
      const result = { url: cleanUrl, fields };
      resolvedLayerCache.set(cleanUrl, { ...result, ts: Date.now() });
      return result;
    } catch {
      return null;
    }
  }

  // Otherwise inspect the root FeatureServer / MapServer to locate the best polygon parcel sublayer
  try {
    const meta = (await fetchJsonSafe(`${cleanUrl}?f=json`, 6500)) as {
      layers?: Array<{ id: number; name?: string; subLayerIds?: number[] | null }>;
      capabilities?: string;
      error?: unknown;
    };
    if (meta?.error || !Array.isArray(meta?.layers) || meta.layers.length === 0) {
      return null;
    }

    const candidates = meta.layers
      .filter((l) => !Array.isArray(l.subLayerIds) || l.subLayerIds.length === 0)
      .map((l) => {
        const nameLower = String(l.name || '').toLowerCase();
        let score = 0;
        if (nameLower.includes('parcel')) score += 20;
        if (nameLower.includes('tax')) score += 10;
        if (nameLower.includes('owner')) score += 12;
        if (nameLower.includes('cadastral')) score += 10;
        if (nameLower.includes('property')) score += 6;
        if (nameLower.includes('footprint')) score -= 40;
        if (nameLower.includes('point') || nameLower.includes('label') || nameLower.includes('line')) {
          score -= 25;
        }
        for (const bad of BAD_TITLE_KEYWORDS) {
          if (nameLower.includes(bad)) score -= 18;
        }
        return { id: l.id, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    for (const cand of candidates) {
      const layerUrl = `${cleanUrl}/${cand.id}`;
      try {
        const lMeta = (await fetchJsonSafe(`${layerUrl}?f=json`, 5500)) as {
          geometryType?: string;
          capabilities?: string;
          fields?: Array<{ name?: string }>;
          error?: unknown;
        };
        if (lMeta?.error) continue;
        if (lMeta?.geometryType !== 'esriGeometryPolygon') continue;
        if (lMeta?.capabilities && !lMeta.capabilities.toLowerCase().includes('query')) continue;
        const fields = (lMeta?.fields || []).map((f) => String(f.name || '')).filter(Boolean);
        const result = { url: layerUrl, fields };
        resolvedLayerCache.set(cleanUrl, { ...result, ts: Date.now() });
        return result;
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }

  return null;
}

function scoreFieldRichness(fields: string[]): number {
  const upper = fields.map((f) => f.toUpperCase());
  let score = 0;
  if (upper.some((f) => /OWNER|OWNNAME|OWN_NAME|TAXPAYER|GRANTEE/.test(f))) score += 30;
  if (upper.some((f) => /PARCEL|APN|PIN|PARNO|ACCTID|TAXID|MAPBLKLOT|TMK/.test(f))) score += 25;
  if (upper.some((f) => /ACRE|GISAC|DEEDAC|AREA/.test(f))) score += 15;
  if (upper.some((f) => /ADDR|SITE|STREET|STRNUM|LOCATION/.test(f))) score += 10;
  if (upper.some((f) => /VAL|ASSESS|MARKET|LANDVAL|IMPROV/.test(f))) score += 10;
  return score;
}

async function discoverArcGisParcelServices(
  jurisdiction: JurisdictionInfo,
  bbox: { north: number; south: number; east: number; west: number },
  scope: 'county' | 'state'
): Promise<Array<{ title: string; url: string; score: number }>> {
  const bareCounty = jurisdiction.countyName
    .replace(/\b(County|Parish|Borough|Census Area|Municipality|City and Borough|City)\b/gi, '')
    .trim();

  const query =
    scope === 'county'
      ? `(title:parcel OR title:parcels OR title:cadastral OR title:"tax parcel" OR title:assessor) AND ("${bareCounty}" OR "${jurisdiction.countyName}") AND ("${jurisdiction.stateName}" OR "${jurisdiction.stateCode}") AND (type:"Feature Service" OR type:"Map Service")`
      : `(title:parcel OR title:parcels OR title:cadastral) AND ("${jurisdiction.stateName}" OR "Statewide") AND (type:"Feature Service" OR type:"Map Service")`;

  const bboxStr = `${bbox.west.toFixed(5)},${bbox.south.toFixed(5)},${bbox.east.toFixed(5)},${bbox.north.toFixed(5)}`;
  const searchUrl = `https://www.arcgis.com/sharing/rest/search?f=json&num=16&sortField=numViews&sortOrder=desc&bbox=${encodeURIComponent(
    bboxStr
  )}&q=${encodeURIComponent(query)}`;

  try {
    const data = (await fetchJsonSafe(searchUrl, 7500, true)) as {
      results?: Array<{
        title?: string;
        type?: string;
        url?: string;
        owner?: string;
        numViews?: number;
      }>;
    };

    const rawResults = Array.isArray(data?.results) ? data.results : [];
    const seen = new Set<string>();
    const scored: Array<{ title: string; url: string; score: number }> = [];

    for (const item of rawResults) {
      if (!item.url || typeof item.url !== 'string') continue;
      const clean = stripServiceTrailingSlash(item.url);
      if (!clean.startsWith('https://')) continue;
      if (clean.includes('tiles.arcgis.com')) continue;
      if (!/\/rest\/services\//i.test(clean)) continue;
      if (!/\/(FeatureServer|MapServer)(\/\d+)?$/i.test(clean)) continue;
      if (seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());

      const title = String(item.title || 'GIS Parcels').trim();
      const titleLower = title.toLowerCase();
      const urlLower = clean.toLowerCase();

      if (!titleLower.includes('parcel') && !titleLower.includes('cadastral') && !urlLower.includes('parcel')) {
        continue;
      }

      let score = 0;
      if (titleLower.includes('parcel')) score += 25;
      if (titleLower.includes('owner') || urlLower.includes('owner')) score += 20;
      if (titleLower.includes('tax') || titleLower.includes('assessor') || titleLower.includes('cadastral')) {
        score += 15;
      }
      if (urlLower.includes('.gov/') || urlLower.includes('.us/') || urlLower.includes('county')) {
        score += 18;
      }
      if (scope === 'county' && bareCounty.length > 2) {
        const bareLower = bareCounty.toLowerCase();
        if (titleLower.includes(bareLower) || urlLower.includes(bareLower.replace(/\s+/g, ''))) {
          score += 22;
        }
      }
      if (scope === 'state') {
        if (titleLower.includes('statewide') || titleLower.includes(jurisdiction.stateName.toLowerCase())) {
          score += 20;
        }
      }
      if (/\/(FeatureServer|MapServer)\/\d+$/i.test(clean)) score += 6;
      if (item.type === 'Feature Service') score += 5;

      for (const bad of BAD_TITLE_KEYWORDS) {
        if (titleLower.includes(bad)) score -= 35;
      }
      if (titleLower.includes('regrid')) score -= 50; // Tile/commercial demo

      if (score >= 10) {
        scored.push({ title, url: clean, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 6);
  } catch {
    return [];
  }
}

// --- Geometry Conversion & Geodesic Acreage Calculation ---

const EARTH_RADIUS_M = 6378137;
const SQ_METERS_PER_ACRE = 4046.8564224;

function ringAreaSqMeters(ring: number[][]): number {
  if (ring.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % ring.length];
    const lon1 = (p1[0] * Math.PI) / 180;
    const lat1 = (p1[1] * Math.PI) / 180;
    const lon2 = (p2[0] * Math.PI) / 180;
    const lat2 = (p2[1] * Math.PI) / 180;
    area += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2));
  }
  return Math.abs((area * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

function computeGeometryAcres(geom: ParcelFeature['geometry']): number | null {
  let totalSqM = 0;
  if (geom.type === 'Polygon') {
    const rings = geom.coordinates as number[][][];
    if (rings.length === 0) return null;
    totalSqM += ringAreaSqMeters(rings[0]);
    for (let i = 1; i < rings.length; i++) {
      totalSqM = Math.max(0, totalSqM - ringAreaSqMeters(rings[i]));
    }
  } else if (geom.type === 'MultiPolygon') {
    const polys = geom.coordinates as number[][][][];
    for (const rings of polys) {
      if (rings.length === 0) continue;
      let polySqM = ringAreaSqMeters(rings[0]);
      for (let i = 1; i < rings.length; i++) {
        polySqM = Math.max(0, polySqM - ringAreaSqMeters(rings[i]));
      }
      totalSqM += polySqM;
    }
  }
  if (!Number.isFinite(totalSqM) || totalSqM <= 0) return null;
  return Math.round((totalSqM / SQ_METERS_PER_ACRE) * 1000) / 1000;
}

function ringSignedArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  }
  return sum;
}

function esriRingsToGeoJsonGeometry(rings: number[][][]): ParcelFeature['geometry'] | null {
  const validRings = rings
    .filter((r) => Array.isArray(r) && r.length >= 4)
    .map((r) =>
      r.map((pt) => [Math.round(Number(pt[0]) * 1e6) / 1e6, Math.round(Number(pt[1]) * 1e6) / 1e6])
    );
  if (validRings.length === 0) return null;
  if (validRings.length === 1) {
    return { type: 'Polygon', coordinates: [validRings[0]] };
  }

  // Esri rings: clockwise (signed area > 0) are outer rings; counter-clockwise are holes
  const polygons: number[][][][] = [];
  for (const ring of validRings) {
    const isOuter = ringSignedArea(ring) >= 0;
    if (isOuter || polygons.length === 0) {
      polygons.push([ring]);
    } else {
      polygons[polygons.length - 1].push(ring);
    }
  }

  if (polygons.length === 1) {
    return { type: 'Polygon', coordinates: polygons[0] };
  }
  return { type: 'MultiPolygon', coordinates: polygons };
}

// --- Attribute Extraction & Normalization Across County / State Schemas ---

function pickStringAttr(
  attrs: Record<string, unknown>,
  patterns: RegExp[]
): string {
  const entries = Object.entries(attrs);
  for (const pat of patterns) {
    for (const [key, val] of entries) {
      if (!pat.test(key)) continue;
      if (val === null || val === undefined) continue;
      const str = String(val).trim();
      if (str && str.toLowerCase() !== 'null' && str.toLowerCase() !== 'n/a' && str !== '0') {
        return str;
      }
    }
  }
  return '';
}

function pickNumberAttr(
  attrs: Record<string, unknown>,
  patterns: RegExp[]
): number | null {
  const entries = Object.entries(attrs);
  for (const pat of patterns) {
    for (const [key, val] of entries) {
      if (!pat.test(key)) continue;
      if (val === null || val === undefined || val === '') continue;
      const num = typeof val === 'number' ? val : Number(String(val).replace(/[$,\s]/g, ''));
      if (Number.isFinite(num) && num > 0) {
        return num;
      }
    }
  }
  return null;
}

function buildCompositeAddress(attrs: Record<string, unknown>): string {
  // Handle split WebGIS property street number + street name (e.g. PROP_ADDR_ + PROP_ADDR)
  const propNum = pickStringAttr(attrs, [/^PROP_?ADDR_$/i]);
  const propStreet = pickStringAttr(attrs, [/^PROP_?ADDR$/i]);
  if (propNum && propStreet) {
    const propCity = pickStringAttr(attrs, [/^PROP_?CITY$/i]);
    const base = `${propNum} ${propStreet}`.replace(/\s{2,}/g, ' ').trim();
    return propCity ? `${base}, ${propCity}` : base;
  }

  const direct = pickStringAttr(attrs, [
    /^(SITE_?ADDR|SITEADDR|SITUS_?ADDR|SITUSADDR|PHY_?ADDR|FULL_?PHYSICAL_?ADDRESS|SAMS_?ADDRESS|PROP_?ADDR|PROPADR|PROPERTY_?ADDR|PROPERTY_?L|FULL_?ADDR|ST_?ADDR|STREET_?ADDR|LOC_?ADDR|ADDRESS|ADDR1|SITEADRESS|LOCATION)$/i,
    /SITE.*ADDR|SITUS.*ADDR|PHY.*ADDR|PROP.*ADD?R/i,
  ]);
  if (direct) {
    const cleaned = direct.replace(/\s*,\s*/g, ', ').replace(/\s{2,}/g, ' ').trim();
    const sCity = pickStringAttr(attrs, [/^(PHYSICAL_?CITY|SAMS_?CITY|SITE_?CITY|SITUS_?CITY|PHY_?CITY|SCITY)$/i]);
    const sState = pickStringAttr(attrs, [/^(SAMS_?STATE|PHYSICAL_?STATE|SITE_?STATE|STATE2)$/i]);
    const sZip = pickStringAttr(attrs, [/^(PHYSICAL_?ZIP|SAMS_?ZIP|SITE_?ZIP|SZIP)$/i]);
    if (sCity && !cleaned.toLowerCase().includes(sCity.toLowerCase())) {
      const tail = [sCity, [sState, sZip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      return tail ? `${cleaned}, ${tail}` : cleaned;
    }
    return cleaned;
  }

  const num = pickStringAttr(attrs, [/^(STR_?NUM|STRNUM|ST_?NUM|HOUSE_?NUM|ADD_?NUM|ADDR_?NUM|HNO|LOC_?NUM|PHYSICAL_?NUMBER)$/i]);
  const prx = pickStringAttr(attrs, [/^(STR_?PRX|STRPRX|PRE_?DIR|ST_?PRE|DIR|PHYSICAL_?DIRECTION)$/i]);
  const street = pickStringAttr(attrs, [/^(STREET|STR_?NAME|ST_?NAME|ROAD_?NAME|RD_?NAME|PHYSICAL_?STREET)$/i]);
  const suf = pickStringAttr(attrs, [/^(STR_?SUF|STRSUF|ST_?TYPE|ST_?SUF|SUFFIX|PHYSICAL_?SUFFIX)$/i]);
  const city = pickStringAttr(attrs, [/^(STR_?CITY|STRCITY|SITE_?CITY|SITUS_?CITY|PHY_?CITY|PHYSICAL_?CITY|SAMS_?CITY|SCITY|CITY|MUNI)$/i]);

  const streetPart = [num, prx, street, suf].filter(Boolean).join(' ').trim();
  if (streetPart && city) return `${streetPart}, ${city}`;
  return streetPart || '';
}

function buildMailingAddress(attrs: Record<string, unknown>): string {
  const direct = pickStringAttr(attrs, [
    /^(MAIL_?ADDR|MAILADD|MAILING_?ADDR|MAILING_?ADDRESS|PSTLADRESS|PSTL_?ADDR|OWN_?ADDR|OWNER_?ADDR|FULL_?OWNER_?ADDRESS|MADDR|MAIL_?ADD1|ADDR_?MAIL)$/i,
    /MAIL.*ADDR|PSTL.*ADDR|OWNER.*ADDR/i,
  ]);
  const mCity = pickStringAttr(attrs, [/^(MCITY|MAIL_?CITY|OWN_?CITY|OWNER_?CITY|PSTL_?CITY)$/i]);
  const mState = pickStringAttr(attrs, [/^(MSTATE|MAIL_?STATE|MAIL_?STATE2|OWN_?STATE|OWNER_?STATE_?CODE|PSTL_?STATE)$/i]);
  const mZip = pickStringAttr(attrs, [/^(MZIP|MAIL_?ZIP|OWN_?ZIP|OWNER_?ZIP_?CODE|PSTL_?ZIP)$/i]);

  if (direct) {
    if (mCity && !direct.toLowerCase().includes(mCity.toLowerCase())) {
      const tail = [mCity, [mState, mZip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      return tail ? `${direct}, ${tail}` : direct;
    }
    return direct;
  }

  // Support multi-line owner mailing addresses (e.g. WebGIS ADDRESS1/ADDRESS_1, ADDRESS2/ADDRESS_2, ADDRESS3/ADDRESS_3, ZIPCODE1/ZIP_CODE_5)
  const a1 = pickStringAttr(attrs, [/^(ADDRESS_?1|OWNER_?ADDRESS1)$/i]);
  const a2 = pickStringAttr(attrs, [/^(ADDRESS_?2|OWNER_?ADDRESS2)$/i]);
  const a3 = pickStringAttr(attrs, [/^(ADDRESS_?3|OWNER_?ADDRESS3)$/i]);
  const z1 = pickStringAttr(attrs, [/^(ZIP_?CODE_?[15]|MAIL_?ZIP1|OWNER_?ZIP_?CODE)$/i]);
  const lines = [a1, a2, a3].filter(Boolean);
  if (lines.length > 0) {
    const joined = lines.join(', ');
    return z1 && !joined.includes(z1) ? `${joined} ${z1}` : joined;
  }
  return '';
}

function buildOwnerName(attrs: Record<string, unknown>): string {
  const o1 = pickStringAttr(attrs, [
    /^(FULL_?OWNER_?NAME|OWNNAME|OWN_?NAME|OWNER_?NAME|OWNER_?FULL|OWNER1|OWNERNME1|OWNER_?1|OWN1|OWNER|OWNER_?STANDARDIZED|TAXPAYER|TAXPAYER_?NAME|NAME_?1|GRANTEE|DEED_?HOLDER|PROP_?OWNER)$/i,
    /OWNER.*NAME|OWN.*NAME|TAXPAYER/i,
    /^NAME$/i,
  ]);
  const o2 = pickStringAttr(attrs, [/^(OWNNAME2|OWNER2|OWNERNME2|OWNER_?2|OWN2|CO_?OWNER|NAME_?2)$/i]);
  if (o1 && o2 && !o1.toLowerCase().includes(o2.toLowerCase())) {
    return `${o1} & ${o2}`;
  }
  return o1;
}

function sanitizeRawAttributes(attrs: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    // Skip internal ESRI geometry shape artifacts that clutter attribute tables
    if (/^(shape__?area|shape__?length|shape\.starea\(\)|shape\.stlength\(\)|st_area|st_length)$/i.test(k)) {
      continue;
    }
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed && trimmed.toLowerCase() !== 'null') {
        out[k] = trimmed;
      }
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

function normalizeParcelFeature(
  rawGeom: ParcelFeature['geometry'],
  rawProps: Record<string, unknown>,
  idx: number,
  jurisdiction: JurisdictionInfo | null,
  sourceName: string,
  sourceScope: ParcelSourceScope
): ParcelFeature {
  const cleanRaw = sanitizeRawAttributes(rawProps);

  const parcelId =
    pickStringAttr(rawProps, [
      /^GISPID$/i,
      /^(PARCELNUMB|PARCEL_?ID|PARCELID|PARCEL_?NO|PARCELNO|PARNO|TAX_?PARCEL_?ID|TAXPARCELID|APN|PIN|PIN_?NO|MAP_?NUMBER|MAPNUMBER|GISLINK|TAX_?MAP_?|REMAP|ACCT_?ID|ACCTID|ACCOUNT_?NO|ACCOUNTNO|PARCEL_?NUM|PARCELNUM|MAP_?PAR_?ID|GIS_?PIN|TMK|PID|GPIN|VGIN_?QPID|SBL|PRINT_?KEY|ALT_?PARNO|LL_?UUID|OPENLAND_?PARCEL_?ID)$/i,
      /PARCEL.*(ID|NO|NUM)|APN|TAX.*ID|ACCT/i,
      /^(OBJECTID|FID|OID|GID)$/i,
    ]) || `PARCEL-${idx + 1}`;

  const owner = buildOwnerName(rawProps) || 'Not Listed in Public GIS';

  let acreage = pickNumberAttr(rawProps, [
    /^(GIS_?ACRES|GISACRES|LL_?GISACRE|CALC_?ACRES|CALCACRES|DEED_?ACRES|DEEDED_?ACRES|ACREAGE|ACRES|ACRE|LAND_?ACRES|TOTAL_?ACRES|ASSESSED_?ACRES|TAX_?ACRES|ACRES_?CALC|ACRES_?POLY|LEGAL_?ACRES|GROSS_?ACRES|NET_?ACRES|PARCEL_?ACRES)$/i,
    /ACRE/i,
  ]);
  let acreageSource: 'attribute' | 'calculated' | null = null;
  if (acreage !== null) {
    acreage = Math.round(acreage * 1000) / 1000;
    acreageSource = 'attribute';
  } else {
    const calc = computeGeometryAcres(rawGeom);
    if (calc !== null) {
      acreage = calc;
      acreageSource = 'calculated';
    }
  }

  const siteAddress = buildCompositeAddress(rawProps);
  const mailingAddress = buildMailingAddress(rawProps);

  const landValue = pickNumberAttr(rawProps, [
    /^(LAND_?VAL|LAND_?VALUE|LANDVAL|LND_?VAL|LNDVALUE|LANDVALUE|LAND_?MKT|LAND_?APPRAISAL)$/i,
    /LAND.*(VAL|APPRAISAL)/i,
  ]);
  const improvementValue = pickNumberAttr(rawProps, [
    /^(IMPROV_?VAL|IMPROVVAL|IMP_?VAL|IMP_?VALUE|BLDG_?VAL|BUILDING_?VAL|BUILDING_?V|IMPVALUE|IMPRV_?VAL|BUILDING_?APPRAISAL)$/i,
    /(IMPROV|BLDG|BUILDING|STRUCT|IMP).*(VAL|APPRAISAL)/i,
  ]);
  let assessedValue = pickNumberAttr(rawProps, [
    /^(PARVAL|TOTAL_?VAL|TOT_?VAL|ASSESSED_?VAL|ASSESSED_?V|ASSESS_?VAL|MARKET_?VAL|MKT_?VAL|JUST_?VAL|APPRAISED_?VAL|FULL_?VAL|CNTASSDVAL|ESTFMKVALUE|TOTALVALUE|T_?VALUE|TOTAL_?APPRAISAL)$/i,
    /(TOTAL|ASSESS|MARKET|APPRAIS|PAR).*(VAL|APPRAISAL)/i,
  ]);
  if (assessedValue === null && (landValue !== null || improvementValue !== null)) {
    assessedValue = (landValue ?? 0) + (improvementValue ?? 0);
  }

  const landUse = pickStringAttr(rawProps, [
    /^(LAND_?USE|LANDUSE|USE_?DESC|USEDESC|PROPERTY_?CLASS_?DESCRIPTION|OCCUPANCY_?DESCRIPTION|CLASS_?DESC|CLASSDESC|ZONE_?DESC|LUC_?DESC|PRESENT_?USE)$/i,
    /^(PROP_?CLASS|PROPCLASS|TAX_?CLASS\d?|ZONING|RESITYP|DOR_?UC|USE_?CODE)$/i,
    /LAND_?USE|USE_?DESC|ZONING|PROP.*CLASS/i,
  ]);

  let legalDescription = pickStringAttr(rawProps, [
    /^(FULL_?LEGAL_?DESCRIPTION|LEGAL_?DESC|LEGALDESC|LEGAL|LEGAL1|LEG_?DESC|BRIEF_?LEGAL|DEED_?DESC)$/i,
    /LEGAL/i,
  ]);
  if (!legalDescription) {
    const descParts = [
      pickStringAttr(rawProps, [/^(DESCRIPT1|DESC_?1)$/i]),
      pickStringAttr(rawProps, [/^(DESCRIPT2|DESC_?2)$/i]),
      pickStringAttr(rawProps, [/^(DESCRIPT3|DESC_?4)$/i]),
    ]
      .map((s) => s.replace(/\s{2,}/g, ' ').trim())
      .filter((s) => s && !/^0(\s+0)*$/.test(s));
    if (descParts.length > 0) {
      legalDescription = descParts.join(' · ');
    }
  }

  const subdivision = pickStringAttr(rawProps, [
    /^(SUB_?NAME|SUBNAME|SUBDIV|SUBDIVISION|SUB_?DSCR|SUBDSCR|PLAT_?NAME|TRACT)$/i,
    /SUBDIV|SUB_?NAME/i,
  ]);

  const rawCountyNamed = pickStringAttr(rawProps, [/^(COUNTY_?NAME|CNTY_?NAME|CONAME)$/i]);
  const rawCountyGeneric = pickStringAttr(rawProps, [/^(COUNTY|LOCALITY|JURIS)$/i]);
  const county =
    rawCountyNamed ||
    (rawCountyGeneric && !/^\d+$/.test(rawCountyGeneric) ? rawCountyGeneric : '') ||
    jurisdiction?.countyName ||
    '';
  const state =
    pickStringAttr(rawProps, [/^(STATE|ST_?ABBR|STATE_?ABBR|STATE_?NAME)$/i]) ||
    jurisdiction?.stateCode ||
    '';

  const objectId = pickStringAttr(rawProps, [/^(OBJECTID|FID|OID|GID|OBJECTID_1)$/i]) || String(idx);
  const parcelUid = `${sourceScope}_${jurisdiction?.countyFips || 'us'}_${parcelId}_${objectId}`
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 96);

  // Merge raw attributes underneath normalized summary keys so GeoJSON/KML/DXF carry EVERY attribute
  const normalized: NormalizedParcelProperties = {
    ...cleanRaw,
    parcelUid,
    parcelId,
    owner,
    acreage,
    acreageSource,
    siteAddress,
    mailingAddress,
    assessedValue,
    landValue,
    improvementValue,
    landUse,
    legalDescription,
    subdivision,
    county,
    state,
    dataSource: sourceName,
    sourceScope,
    rawAttributes: cleanRaw,
  };

  return {
    type: 'Feature',
    properties: normalized,
    geometry: rawGeom,
  };
}

// --- Query an OGC WFS (GeoServer) Layer for Parcels in BBOX ---

async function queryWfsParcelLayer(
  wfsUrl: string,
  typeName: string,
  bbox: { north: number; south: number; east: number; west: number },
  jurisdiction: JurisdictionInfo | null,
  sourceName: string,
  sourceScope: ParcelSourceScope,
  maxRecords = 350
): Promise<{ features: ParcelFeature[]; exceededTransferLimit: boolean }> {
  const params = new URLSearchParams({
    service: 'WFS',
    version: '1.1.0',
    request: 'GetFeature',
    typeName,
    outputFormat: 'application/json',
    srsName: 'EPSG:4326',
    bbox: `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)},EPSG:4326`,
    maxFeatures: String(maxRecords),
  });

  const data = (await fetchJsonSafe(`${wfsUrl}?${params.toString()}`, 12000, false, true)) as {
    type?: string;
    totalFeatures?: number;
    numberMatched?: number;
    features?: Array<{
      geometry?: { type?: string; coordinates?: unknown } | null;
      properties?: Record<string, unknown> | null;
    }>;
  };

  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    throw new Error('Unexpected WFS parcel response.');
  }

  const normalized: ParcelFeature[] = [];
  for (let i = 0; i < data.features.length; i++) {
    const f = data.features[i];
    if (!f?.geometry) continue;
    if (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon') continue;
    normalized.push(
      normalizeParcelFeature(
        f.geometry as ParcelFeature['geometry'],
        f.properties || {},
        i,
        jurisdiction,
        sourceName,
        sourceScope
      )
    );
  }

  const totalMatched =
    typeof data.numberMatched === 'number'
      ? data.numberMatched
      : typeof data.totalFeatures === 'number'
      ? data.totalFeatures
      : normalized.length;

  return {
    features: normalized,
    exceededTransferLimit: normalized.length >= maxRecords || totalMatched > normalized.length,
  };
}

// --- Batch-Join Companion ArcGIS Attribute Table (e.g. MapWV ParcelSummary Table 11) ---

function isNonEmptyAttrValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    return trimmed.length > 0 && trimmed.toLowerCase() !== 'null';
  }
  return true;
}

async function fetchRelatedTableRecords(
  tableUrl: string,
  joinField: string,
  rawRows: Array<Record<string, unknown>>
): Promise<Map<string, Record<string, unknown>>> {
  const resultMap = new Map<string, Record<string, unknown>>();
  const cleanTableUrl = stripServiceTrailingSlash(tableUrl);

  // Validate joinField is a safe SQL identifier
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(joinField)) {
    return resultMap;
  }

  const uniqueKeys = Array.from(
    new Set(
      rawRows
        .map((r) => r[joinField])
        .filter((v): v is string | number => v !== null && v !== undefined && String(v).trim().length > 0)
        .map((v) => String(v).trim())
    )
  );
  if (uniqueKeys.length === 0) return resultMap;

  const CHUNK_SIZE = 150;
  const chunks: string[][] = [];
  for (let i = 0; i < uniqueKeys.length; i += CHUNK_SIZE) {
    chunks.push(uniqueKeys.slice(i, i + CHUNK_SIZE));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const quoted = chunk.map((k) => `'${k.replace(/'/g, "''")}'`).join(',');
        const params = new URLSearchParams({
          where: `${joinField} IN (${quoted})`,
          outFields: '*',
          returnGeometry: 'false',
          f: 'json',
        });
        const data = (await fetchJsonSafePost(`${cleanTableUrl}/query`, params, 10000)) as {
          features?: Array<{ attributes?: Record<string, unknown> }>;
          error?: unknown;
        };
        if (data?.error || !Array.isArray(data?.features)) return;

        for (const feat of data.features) {
          const attrs = feat?.attributes;
          if (!attrs) continue;
          const key = attrs[joinField];
          if (key === null || key === undefined) continue;
          const keyStr = String(key).trim();
          if (!keyStr) continue;

          const existing = resultMap.get(keyStr);
          if (!existing) {
            resultMap.set(keyStr, attrs);
          } else {
            // For multi-card parcels, prefer the record with a positive TotalAppraisal
            const existingAppraisal = Number(existing.TotalAppraisal ?? 0);
            const nextAppraisal = Number(attrs.TotalAppraisal ?? 0);
            if (nextAppraisal > existingAppraisal) {
              resultMap.set(keyStr, attrs);
            }
          }
        }
      } catch {
        // Non-fatal: parcel geometry + Layer 0 attributes still succeed
      }
    })
  );

  return resultMap;
}

function mergeParcelAttributes(
  baseAttrs: Record<string, unknown>,
  joinedAttrs?: Record<string, unknown>
): Record<string, unknown> {
  if (!joinedAttrs) return baseAttrs;
  const merged: Record<string, unknown> = { ...baseAttrs };
  for (const [k, v] of Object.entries(joinedAttrs)) {
    if (isNonEmptyAttrValue(v)) {
      merged[k] = v;
    } else if (!(k in merged)) {
      merged[k] = v;
    }
  }
  return merged;
}

// --- Query an ArcGIS FeatureServer/MapServer Layer for Parcels in BBOX ---

async function queryArcGisParcelLayer(
  layerUrl: string,
  bbox: { north: number; south: number; east: number; west: number },
  jurisdiction: JurisdictionInfo | null,
  sourceName: string,
  sourceScope: ParcelSourceScope,
  maxRecords = 350,
  joinOptions?: { tableUrl: string; joinField: string }
): Promise<{ features: ParcelFeature[]; exceededTransferLimit: boolean }> {
  const cleanLayer = stripServiceTrailingSlash(layerUrl);
  const geomStr = `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;

  const baseParams = new URLSearchParams({
    where: '1=1',
    geometry: geomStr,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: '*',
    outSR: '4326',
    returnGeometry: 'true',
    resultRecordCount: String(maxRecords),
  });

  // Try GeoJSON first (cleanest geometry), then fall back to Esri JSON (universal on older county MapServers)
  try {
    const geoParams = new URLSearchParams(baseParams);
    geoParams.set('f', 'geojson');
    const data = (await fetchJsonSafe(`${cleanLayer}/query?${geoParams.toString()}`, 12000)) as {
      type?: string;
      features?: Array<{
        properties?: Record<string, unknown>;
        geometry?: { type?: string; coordinates?: unknown } | null;
      }>;
      properties?: { exceededTransferLimit?: boolean };
      exceededTransferLimit?: boolean;
      error?: { message?: string };
    };

    if (data && !data.error && Array.isArray(data.features)) {
      const validRaw: Array<{ geom: ParcelFeature['geometry']; props: Record<string, unknown> }> = [];
      for (const f of data.features) {
        const g = f.geometry;
        if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon') || !Array.isArray(g.coordinates)) {
          continue;
        }
        validRaw.push({
          geom: {
            type: g.type,
            coordinates: g.coordinates as number[][][] | number[][][][],
          },
          props: f.properties || {},
        });
      }

      const joinedMap =
        joinOptions && validRaw.length > 0
          ? await fetchRelatedTableRecords(
              joinOptions.tableUrl,
              joinOptions.joinField,
              validRaw.map((item) => item.props)
            )
          : null;

      const out: ParcelFeature[] = validRaw.map((item, idx) => {
        const keyVal = joinOptions ? item.props[joinOptions.joinField] : undefined;
        const joined =
          joinedMap && keyVal !== null && keyVal !== undefined
            ? joinedMap.get(String(keyVal).trim())
            : undefined;
        return normalizeParcelFeature(
          item.geom,
          mergeParcelAttributes(item.props, joined),
          idx,
          jurisdiction,
          sourceName,
          sourceScope
        );
      });

      return {
        features: out,
        exceededTransferLimit: Boolean(
          data.exceededTransferLimit || data.properties?.exceededTransferLimit
        ),
      };
    }
  } catch {
    // Fall back to Esri JSON below
  }

  // Fallback: Esri JSON (`f=json`)
  const esriParams = new URLSearchParams(baseParams);
  esriParams.set('f', 'json');
  const esriData = (await fetchJsonSafe(`${cleanLayer}/query?${esriParams.toString()}`, 12000)) as {
    features?: Array<{
      attributes?: Record<string, unknown>;
      geometry?: { rings?: number[][][] } | null;
    }>;
    exceededTransferLimit?: boolean;
    error?: { message?: string };
  };

  if (esriData?.error) {
    throw new Error(esriData.error.message || 'GIS layer returned an error.');
  }
  if (!Array.isArray(esriData?.features)) {
    return { features: [], exceededTransferLimit: false };
  }

  const validRaw: Array<{ geom: ParcelFeature['geometry']; props: Record<string, unknown> }> = [];
  for (const f of esriData.features) {
    const rings = f.geometry?.rings;
    if (!Array.isArray(rings) || rings.length === 0) continue;
    const geom = esriRingsToGeoJsonGeometry(rings);
    if (!geom) continue;
    validRaw.push({ geom, props: f.attributes || {} });
  }

  const joinedMap =
    joinOptions && validRaw.length > 0
      ? await fetchRelatedTableRecords(
          joinOptions.tableUrl,
          joinOptions.joinField,
          validRaw.map((item) => item.props)
        )
      : null;

  const out: ParcelFeature[] = validRaw.map((item, idx) => {
    const keyVal = joinOptions ? item.props[joinOptions.joinField] : undefined;
    const joined =
      joinedMap && keyVal !== null && keyVal !== undefined
        ? joinedMap.get(String(keyVal).trim())
        : undefined;
    return normalizeParcelFeature(
      item.geom,
      mergeParcelAttributes(item.props, joined),
      idx,
      jurisdiction,
      sourceName,
      sourceScope
    );
  });

  return {
    features: out,
    exceededTransferLimit: Boolean(esriData.exceededTransferLimit),
  };
}

// --- Helper: On-Demand OpenLand Parcel Attribute Enrichment ---

export async function fetchNormalizedOpenLandParcelDetail(params: {
  parcelId: string;
  stateFips: string;
  countyName?: string;
  countyFips?: string;
  stateCode?: string;
  stateName?: string;
  sourceName?: string;
  geometry: ParcelFeature['geometry'];
  sessionToken?: string | null;
}): Promise<NormalizedParcelProperties | null> {
  const detail = await fetchOpenLandParcelDetail(
    params.parcelId,
    params.stateFips,
    params.sessionToken
  );
  if (!detail) return null;
  const juris: JurisdictionInfo | null =
    params.countyName && params.stateCode
      ? {
          countyName: params.countyName,
          countyFips: params.countyFips || '',
          stateCode: params.stateCode,
          stateName: params.stateName || params.stateCode,
        }
      : null;
  const feature = normalizeParcelFeature(
    params.geometry,
    detail,
    0,
    juris,
    params.sourceName || 'OpenLand Parcel Observatory',
    'openland'
  );
  return feature.properties;
}

// --- Helper: Run OpenLand Parcel Observatory Query for a Specific County ---

async function runOpenLandCountyQuery(params: {
  jurisdiction: JurisdictionInfo;
  jurisdictionLabel: string;
  bbox: { north: number; south: number; east: number; west: number };
  sessionToken?: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
}): Promise<ParcelQueryResult> {
  const { jurisdiction, jurisdictionLabel, bbox, sessionToken, fallbackUsed, fallbackReason } = params;
  const ol = await queryOpenLandCountyParcels({
    countyFips: jurisdiction.countyFips,
    stateAbbr: jurisdiction.stateCode,
    bbox,
    sessionToken,
    maxRecords: 1500,
  });

  const sourceName = `OpenLand Parcel Observatory (${ol.countyInfo.countyName || jurisdiction.countyName} County, ${ol.countyInfo.stateAbbr || jurisdiction.stateCode})`;
  const features: ParcelFeature[] = ol.parcels.map((raw, idx) =>
    normalizeParcelFeature(raw.geometry, raw.properties, idx, jurisdiction, sourceName, 'openland')
  );

  return {
    geojson: { type: 'FeatureCollection', features },
    meta: {
      jurisdiction: jurisdictionLabel,
      countyName: jurisdiction.countyName,
      countyFips: jurisdiction.countyFips,
      stateCode: jurisdiction.stateCode,
      stateName: jurisdiction.stateName,
      sourceScope: 'openland',
      sourceName,
      serviceUrl: `https://openlandtool.org/counties/${jurisdiction.countyFips}`,
      fallbackUsed,
      fallbackReason,
      featureCount: features.length,
      exceededTransferLimit: ol.exceededTransferLimit,
    },
  };
}

// --- Main Orchestrator: County/Locality GIS First → State GIS → OpenLand Parcel Observatory Fallback ---

export async function queryParcelsForBounds(req: ParcelQueryRequest): Promise<ParcelQueryResult> {
  const {
    north,
    south,
    east,
    west,
    sourcePreference = 'auto',
    customServiceUrl,
    openlandSessionToken,
  } = req;
  const centerLat = (north + south) / 2;
  const centerLng = (east + west) / 2;
  const bbox = { north, south, east, west };

  const jurisdiction = await lookupJurisdiction(centerLat, centerLng);
  const jurisdictionLabel = jurisdiction
    ? `${jurisdiction.countyName}, ${jurisdiction.stateName}`
    : `${centerLat.toFixed(4)}, ${centerLng.toFixed(4)}`;

  // Option 0: Explicit OpenLand Parcel Observatory mode
  if (sourcePreference === 'openland') {
    if (!jurisdiction || !jurisdiction.countyFips) {
      throw new Error(
        'Unable to identify a US county FIPS for this map view to query OpenLand Parcel Observatory.'
      );
    }
    return runOpenLandCountyQuery({
      jurisdiction,
      jurisdictionLabel,
      bbox,
      sessionToken: openlandSessionToken,
      fallbackUsed: false,
    });
  }

  // Option 1: Explicit user-supplied Custom County/Locality ArcGIS REST URL
  if (sourcePreference === 'custom' && customServiceUrl && customServiceUrl.trim()) {
    await assertSafePublicGisUrl(customServiceUrl);
    const resolved = await resolveParcelLayerUrl(customServiceUrl);
    if (!resolved) {
      throw new Error(
        'Could not locate a queryable polygon parcel layer at that custom ArcGIS REST URL.'
      );
    }
    const queried = await queryArcGisParcelLayer(
      resolved.url,
      bbox,
      jurisdiction,
      'Custom GIS Parcel Service',
      'custom'
    );
    return {
      geojson: { type: 'FeatureCollection', features: queried.features },
      meta: {
        jurisdiction: jurisdictionLabel,
        countyName: jurisdiction?.countyName || '',
        countyFips: jurisdiction?.countyFips || '',
        stateCode: jurisdiction?.stateCode || '',
        stateName: jurisdiction?.stateName || '',
        sourceScope: 'custom',
        sourceName: 'Custom GIS Parcel Service',
        serviceUrl: resolved.url,
        fallbackUsed: false,
        featureCount: queried.features.length,
        exceededTransferLimit: queried.exceededTransferLimit,
      },
    };
  }

  let countyFailureReason: string | undefined;

  // Option 2: Default County / Locality Tax & GIS System Discovery
  if (sourcePreference === 'auto' && jurisdiction) {
    // 2a. Check curated authoritative County / Locality GIS endpoints first (by 5-digit County FIPS)
    const curatedCountyEntries = jurisdiction.countyFips
      ? COUNTY_PARCEL_REGISTRY[jurisdiction.countyFips] ?? []
      : [];
    for (const entry of curatedCountyEntries) {
      try {
        const queried =
          entry.protocol === 'wfs' && entry.typeName
            ? await queryWfsParcelLayer(
                entry.url,
                entry.typeName,
                bbox,
                jurisdiction,
                entry.title,
                'county'
              )
            : await queryArcGisParcelLayer(
                entry.url,
                bbox,
                jurisdiction,
                entry.title,
                'county'
              );
        if (queried.features.length > 0) {
          return {
            geojson: { type: 'FeatureCollection', features: queried.features },
            meta: {
              jurisdiction: jurisdictionLabel,
              countyName: jurisdiction.countyName,
              countyFips: jurisdiction.countyFips,
              stateCode: jurisdiction.stateCode,
              stateName: jurisdiction.stateName,
              sourceScope: 'county',
              sourceName: entry.title,
              serviceUrl: entry.url,
              fallbackUsed: false,
              featureCount: queried.features.length,
              exceededTransferLimit: queried.exceededTransferLimit,
            },
          };
        }
      } catch {
        countyFailureReason = `${entry.title} did not respond; attempting fallback GIS.`;
      }
    }

    // 2b. Check if this state has an authoritative statewide county-assessor parcel portal (e.g. West Virginia MapWV)
    const authoritativeStateEntries = (STATE_PARCEL_REGISTRY[jurisdiction.stateCode] || []).filter(
      (entry) => entry.preferOverAutoCountyDiscovery
    );
    for (const entry of authoritativeStateEntries) {
      try {
        const joinOptions =
          entry.joinTableUrl && entry.joinField
            ? { tableUrl: entry.joinTableUrl, joinField: entry.joinField }
            : undefined;
        const queried = await queryArcGisParcelLayer(
          entry.url,
          bbox,
          jurisdiction,
          entry.title,
          'state',
          350,
          joinOptions
        );
        if (queried.features.length > 0) {
          return {
            geojson: { type: 'FeatureCollection', features: queried.features },
            meta: {
              jurisdiction: jurisdictionLabel,
              countyName: jurisdiction.countyName,
              countyFips: jurisdiction.countyFips,
              stateCode: jurisdiction.stateCode,
              stateName: jurisdiction.stateName,
              sourceScope: 'state',
              sourceName: entry.title,
              serviceUrl: entry.url,
              fallbackUsed: false,
              featureCount: queried.features.length,
              exceededTransferLimit: queried.exceededTransferLimit,
            },
          };
        }
      } catch {
        countyFailureReason = `${entry.title} did not respond; attempting fallback GIS.`;
      }
    }

    const cacheKey = jurisdiction.countyFips || `${jurisdiction.stateCode}:${jurisdiction.countyName}`;
    const cachedCounty = countyServiceCache.get(cacheKey);

    if (cachedCounty && Date.now() - cachedCounty.ts < COUNTY_CACHE_TTL_MS) {
      try {
        const queried = await queryArcGisParcelLayer(
          cachedCounty.url,
          bbox,
          jurisdiction,
          cachedCounty.title,
          'county'
        );
        if (queried.features.length > 0) {
          return {
            geojson: { type: 'FeatureCollection', features: queried.features },
            meta: {
              jurisdiction: jurisdictionLabel,
              countyName: jurisdiction.countyName,
              countyFips: jurisdiction.countyFips,
              stateCode: jurisdiction.stateCode,
              stateName: jurisdiction.stateName,
              sourceScope: 'county',
              sourceName: cachedCounty.title,
              serviceUrl: cachedCounty.url,
              fallbackUsed: false,
              featureCount: queried.features.length,
              exceededTransferLimit: queried.exceededTransferLimit,
            },
          };
        }
      } catch {
        // Cached county service temporarily unavailable — try state fallback
        countyFailureReason = `${jurisdiction.countyName} GIS service did not respond; fell back to ${jurisdiction.stateName} state parcels.`;
      }
    } else if (cachedCounty === undefined) {
      const candidates = await discoverArcGisParcelServices(jurisdiction, bbox, 'county');

      // Inspect top candidates in parallel to rank by actual polygon layer + owner/APN/acreage richness
      const inspected = await Promise.all(
        candidates.slice(0, 5).map(async (c) => {
          const resolved = await resolveParcelLayerUrl(c.url);
          if (!resolved) return null;
          return {
            title: c.title,
            url: resolved.url,
            totalScore: c.score + scoreFieldRichness(resolved.fields),
          };
        })
      );

      const viable = inspected
        .filter((x): x is { title: string; url: string; totalScore: number } => x !== null)
        .sort((a, b) => b.totalScore - a.totalScore);

      for (const cand of viable) {
        try {
          const queried = await queryArcGisParcelLayer(
            cand.url,
            bbox,
            jurisdiction,
            cand.title,
            'county'
          );
          if (queried.features.length > 0) {
            countyServiceCache.set(cacheKey, {
              url: cand.url,
              title: cand.title,
              scope: 'county',
              ts: Date.now(),
            });
            return {
              geojson: { type: 'FeatureCollection', features: queried.features },
              meta: {
                jurisdiction: jurisdictionLabel,
                countyName: jurisdiction.countyName,
                countyFips: jurisdiction.countyFips,
                stateCode: jurisdiction.stateCode,
                stateName: jurisdiction.stateName,
                sourceScope: 'county',
                sourceName: cand.title,
                serviceUrl: cand.url,
                fallbackUsed: false,
                featureCount: queried.features.length,
                exceededTransferLimit: queried.exceededTransferLimit,
              },
            };
          }
        } catch {
          continue;
        }
      }

      // Remember that no direct county endpoint worked (short TTL so user can retry later)
      countyServiceCache.set(cacheKey, null);
      countyFailureReason = `No public ${jurisdiction.countyName} Tax/GIS parcel service was found for this area; using ${jurisdiction.stateName} state parcel GIS.`;
    } else {
      countyFailureReason = `No public ${jurisdiction.countyName} Tax/GIS parcel service was found; using ${jurisdiction.stateName} state parcel GIS.`;
    }
  }

  // Option 3: State-Level Parcel GIS Fallback (Curated Registry + Dynamic Statewide Discovery)
  if (jurisdiction) {
    const stateCode = jurisdiction.stateCode;
    const curated = STATE_PARCEL_REGISTRY[stateCode] || [];

    for (const entry of curated) {
      try {
        const resolved = await resolveParcelLayerUrl(entry.url);
        const targetUrl = resolved?.url || entry.url;
        const joinOptions =
          entry.joinTableUrl && entry.joinField
            ? { tableUrl: entry.joinTableUrl, joinField: entry.joinField }
            : undefined;
        const queried = await queryArcGisParcelLayer(
          targetUrl,
          bbox,
          jurisdiction,
          entry.title,
          'state',
          350,
          joinOptions
        );
        if (queried.features.length > 0) {
          return {
            geojson: { type: 'FeatureCollection', features: queried.features },
            meta: {
              jurisdiction: jurisdictionLabel,
              countyName: jurisdiction.countyName,
              countyFips: jurisdiction.countyFips,
              stateCode: jurisdiction.stateCode,
              stateName: jurisdiction.stateName,
              sourceScope: 'state',
              sourceName: entry.title,
              serviceUrl: targetUrl,
              fallbackUsed: sourcePreference === 'auto',
              fallbackReason: sourcePreference === 'auto' ? countyFailureReason : undefined,
              featureCount: queried.features.length,
              exceededTransferLimit: queried.exceededTransferLimit,
            },
          };
        }
      } catch {
        continue;
      }
    }

    // Dynamic statewide ArcGIS Online fallback for states not in curated registry
    const cachedState = stateServiceCache.get(stateCode);
    if (cachedState && Date.now() - cachedState.ts < COUNTY_CACHE_TTL_MS) {
      try {
        const queried = await queryArcGisParcelLayer(
          cachedState.url,
          bbox,
          jurisdiction,
          cachedState.title,
          'state'
        );
        if (queried.features.length > 0) {
          return {
            geojson: { type: 'FeatureCollection', features: queried.features },
            meta: {
              jurisdiction: jurisdictionLabel,
              countyName: jurisdiction.countyName,
              countyFips: jurisdiction.countyFips,
              stateCode: jurisdiction.stateCode,
              stateName: jurisdiction.stateName,
              sourceScope: 'state',
              sourceName: cachedState.title,
              serviceUrl: cachedState.url,
              fallbackUsed: sourcePreference === 'auto',
              fallbackReason: sourcePreference === 'auto' ? countyFailureReason : undefined,
              featureCount: queried.features.length,
              exceededTransferLimit: queried.exceededTransferLimit,
            },
          };
        }
      } catch {
        // Fall through
      }
    } else if (cachedState === undefined) {
      const stateCandidates = await discoverArcGisParcelServices(jurisdiction, bbox, 'state');
      for (const cand of stateCandidates.slice(0, 4)) {
        const resolved = await resolveParcelLayerUrl(cand.url);
        if (!resolved) continue;
        try {
          const queried = await queryArcGisParcelLayer(
            resolved.url,
            bbox,
            jurisdiction,
            cand.title,
            'state'
          );
          if (queried.features.length > 0) {
            stateServiceCache.set(stateCode, {
              url: resolved.url,
              title: cand.title,
              scope: 'state',
              ts: Date.now(),
            });
            return {
              geojson: { type: 'FeatureCollection', features: queried.features },
              meta: {
                jurisdiction: jurisdictionLabel,
                countyName: jurisdiction.countyName,
                countyFips: jurisdiction.countyFips,
                stateCode: jurisdiction.stateCode,
                stateName: jurisdiction.stateName,
                sourceScope: 'state',
                sourceName: cand.title,
                serviceUrl: resolved.url,
                fallbackUsed: sourcePreference === 'auto',
                fallbackReason: sourcePreference === 'auto' ? countyFailureReason : undefined,
                featureCount: queried.features.length,
                exceededTransferLimit: queried.exceededTransferLimit,
              },
            };
          }
        } catch {
          continue;
        }
      }
      stateServiceCache.set(stateCode, null);
    }

    // Option 4: OpenLand Parcel Observatory County Fallback (when County + State GIS return no data)
    if (jurisdiction.countyFips) {
      try {
        const olResult = await runOpenLandCountyQuery({
          jurisdiction,
          jurisdictionLabel,
          bbox,
          sessionToken: openlandSessionToken,
          fallbackUsed: true,
          fallbackReason: `No public County or State Tax GIS returned parcels for ${jurisdictionLabel}; loaded from OpenLand Parcel Observatory.`,
        });
        if (olResult.geojson.features.length > 0) {
          return olResult;
        }
      } catch (olErr) {
        const typedErr = olErr as Error & {
          code?: string;
          openlandCountyInfo?: OpenLandCountyInfo;
        };
        if (typedErr?.code === 'OPENLAND_AUTH_REQUIRED') {
          throw typedErr;
        }
        // Check if OpenLand at least has this county indexed for an informative error message
        const olInfo = await getOpenLandCountyInfo(jurisdiction.countyFips).catch(() => null);
        if (olInfo && olErr instanceof Error && olErr.message) {
          throw new Error(
            `No public County/State GIS returned parcels for ${jurisdictionLabel}, and OpenLand Parcel Observatory failed: ${olErr.message}`
          );
        }
      }
    }

    throw new Error(
      `No public Tax/GIS parcel service or OpenLand dataset returned parcels for ${jurisdictionLabel}. You can paste a custom county ArcGIS REST FeatureServer/MapServer URL in the Parcels panel.`
    );
  }

  throw new Error(
    'Unable to identify a US county or state for the current map view. Pan to a US location or enter a custom ArcGIS REST parcel URL.'
  );
}
