import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import polygonClipping, {
  type MultiPolygon as ClipMultiPolygon,
  type Polygon as ClipPolygon,
} from 'polygon-clipping';

const OPENLAND_API_BASE = 'https://data.openlandtool.org/api';
const OPENLAND_TILES_BASE = 'https://tiles.openlandtool.org';
const USER_AGENT = 'TopoPress/1.0 (Cartographic Print & Parcel Studio)';

const SESSION_TTL_MS = 1000 * 60 * 50; // 50 minutes
const COOKIE_REFRESH_MS = 1000 * 60 * 35; // Refresh CloudFront cookies at 35 minutes
const COUNTY_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const PARCEL_DETAIL_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const TILE_CACHE_TTL_MS = 1000 * 60 * 15; // 15 minutes
const MAX_PARCEL_DETAIL_CACHE = 4000;
const MAX_TILE_CACHE = 250;
const MAX_USER_SESSIONS = 200;

export interface OpenLandCountyInfo {
  geoid: string;
  countyName: string;
  stateAbbr: string;
  parcelCount: number;
  totalAcres: number | null;
}

interface OpenLandSession {
  token: string;
  accessToken: string;
  tileCookieHeader: string;
  emailHint: string;
  expiresAt: number;
  refreshAt: number;
  fromEnv: boolean;
}

export interface OpenLandAuthStatus {
  configuredViaEnv: boolean;
  connected: boolean;
  via: 'env' | 'session' | 'none';
  emailHint?: string;
}

export interface OpenLandRawParcel {
  parcelId: string;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
  properties: Record<string, unknown>;
}

const OWNER_TYPE_LABELS: Record<number, string> = {
  1: 'Banking And Finance',
  2: 'Carceral Facilities',
  3: 'Cemetery Or Funeral Home',
  4: 'Colleges And Universities',
  5: 'Federal',
  6: 'General Corporate',
  7: 'Healthcare',
  9: 'Investors',
  10: 'Municipal And County',
  11: 'National Parks',
  12: 'Natural Resource Corporation',
  13: 'Other',
  14: 'Religious',
  15: 'State',
  16: 'State Parks',
  17: 'Tribal',
};

const ABSENTEE_STATUS_LABELS: Record<number, string> = {
  0: 'Local',
  1: 'In-state absentee',
  2: 'Out-of-state absentee',
};

const FEMA_RISK_LABELS: Record<number, string> = {
  0: 'No Rating',
  1: 'Very Low',
  2: 'Relatively Low',
  3: 'Relatively Moderate',
  4: 'Relatively High',
  5: 'Very High',
};

const userSessions = new Map<string, OpenLandSession>();
let envSession: OpenLandSession | null = null;
let envLoginPromise: Promise<OpenLandSession | null> | null = null;

const countyInfoCache = new Map<string, { info: OpenLandCountyInfo | null; ts: number }>();
const parcelDetailCache = new Map<string, { data: Record<string, unknown>; ts: number }>();
const mvtTileCache = new Map<string, { buf: Buffer | null; ts: number }>();

function maskEmail(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf('@');
  if (at <= 1) return trimmed.slice(0, 1) + '***';
  return `${trimmed[0]}***${trimmed.slice(at)}`;
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [k, s] of userSessions.entries()) {
    if (s.expiresAt <= now) {
      userSessions.delete(k);
    }
  }
  while (userSessions.size > MAX_USER_SESSIONS) {
    const oldestKey = userSessions.keys().next().value;
    if (!oldestKey) break;
    userSessions.delete(oldestKey);
  }
}

function extractCookieHeader(res: Response): string {
  const headersObj = res.headers as Headers & { getSetCookie?: () => string[] };
  const rawList: string[] =
    typeof headersObj.getSetCookie === 'function'
      ? headersObj.getSetCookie()
      : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie')!]
      : [];

  const pairs: string[] = [];
  for (const raw of rawList) {
    const firstPart = raw.split(';')[0]?.trim();
    if (firstPart && firstPart.includes('=')) {
      pairs.push(firstPart);
    }
  }
  return pairs.join('; ');
}

async function fetchTileserverCookies(accessToken: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${OPENLAND_TILES_BASE}/auth`, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) {
      throw new Error(`OpenLand tileserver auth failed (HTTP ${res.status}).`);
    }
    const cookieHeader = extractCookieHeader(res);
    if (!cookieHeader) {
      throw new Error('OpenLand tileserver did not return signed tile cookies.');
    }
    return cookieHeader;
  } finally {
    clearTimeout(timer);
  }
}

async function authenticateWithCredentials(
  email: string,
  password: string,
  fromEnv: boolean
): Promise<OpenLandSession> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let loginPayload: {
    status?: string;
    token?: string;
    accessToken?: string;
    message?: string;
  };
  try {
    const res = await fetch(`${OPENLAND_API_BASE}/auth/login`, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
    loginPayload = (await res.json().catch(() => ({}))) as typeof loginPayload;
    if (!res.ok) {
      throw new Error(
        loginPayload?.message || 'OpenLand sign-in failed. Check your email and password.'
      );
    }
  } finally {
    clearTimeout(timer);
  }

  if (loginPayload.status === 'NEW_PASSWORD_REQUIRED') {
    throw new Error(
      'Your OpenLand account requires setting a new password at openlandtool.org before connecting.'
    );
  }
  if (loginPayload.status !== 'SUCCESS' || !loginPayload.token || !loginPayload.accessToken) {
    throw new Error('OpenLand sign-in did not succeed. Verify your OpenLand account credentials.');
  }

  const tileCookieHeader = await fetchTileserverCookies(loginPayload.accessToken);
  const now = Date.now();
  return {
    token: loginPayload.token,
    accessToken: loginPayload.accessToken,
    tileCookieHeader,
    emailHint: maskEmail(email),
    expiresAt: now + SESSION_TTL_MS,
    refreshAt: now + COOKIE_REFRESH_MS,
    fromEnv,
  };
}

export function isOpenLandEnvConfigured(): boolean {
  return Boolean(process.env.OPENLAND_EMAIL?.trim() && process.env.OPENLAND_PASSWORD?.trim());
}

export async function loginOpenLandUser(
  email: string,
  password: string
): Promise<{ sessionToken: string; emailHint: string }> {
  const cleanEmail = email.trim();
  if (!cleanEmail || cleanEmail.length > 200 || !cleanEmail.includes('@')) {
    throw new Error('Enter a valid OpenLand account email address.');
  }
  if (!password || password.length > 200) {
    throw new Error('Enter your OpenLand account password.');
  }

  pruneExpiredSessions();
  const session = await authenticateWithCredentials(cleanEmail, password, false);
  const sessionToken = crypto.randomBytes(32).toString('hex');
  userSessions.set(sessionToken, session);
  return { sessionToken, emailHint: session.emailHint };
}

export function logoutOpenLandUser(sessionToken?: string | null): void {
  if (sessionToken && userSessions.has(sessionToken)) {
    userSessions.delete(sessionToken);
  }
}

export function getOpenLandAuthStatus(sessionToken?: string | null): OpenLandAuthStatus {
  pruneExpiredSessions();
  const configuredViaEnv = isOpenLandEnvConfigured();

  if (sessionToken) {
    const userSess = userSessions.get(sessionToken);
    if (userSess && userSess.expiresAt > Date.now()) {
      return {
        configuredViaEnv,
        connected: true,
        via: 'session',
        emailHint: userSess.emailHint,
      };
    }
  }

  if (configuredViaEnv) {
    return {
      configuredViaEnv: true,
      connected: true,
      via: 'env',
      emailHint: maskEmail(process.env.OPENLAND_EMAIL || ''),
    };
  }

  return {
    configuredViaEnv: false,
    connected: false,
    via: 'none',
  };
}

async function resolveActiveSession(sessionToken?: string | null): Promise<OpenLandSession | null> {
  pruneExpiredSessions();
  const now = Date.now();

  if (sessionToken) {
    const userSess = userSessions.get(sessionToken);
    if (userSess && userSess.expiresAt > now) {
      if (now >= userSess.refreshAt) {
        try {
          userSess.tileCookieHeader = await fetchTileserverCookies(userSess.accessToken);
          userSess.refreshAt = Date.now() + COOKIE_REFRESH_MS;
        } catch {
          userSessions.delete(sessionToken);
          return null;
        }
      }
      return userSess;
    }
  }

  if (!isOpenLandEnvConfigured()) return null;

  if (envSession && envSession.expiresAt > now) {
    if (now >= envSession.refreshAt) {
      try {
        envSession.tileCookieHeader = await fetchTileserverCookies(envSession.accessToken);
        envSession.refreshAt = Date.now() + COOKIE_REFRESH_MS;
      } catch {
        envSession = null;
      }
    }
    if (envSession) return envSession;
  }

  if (!envLoginPromise) {
    const email = process.env.OPENLAND_EMAIL!.trim();
    const password = process.env.OPENLAND_PASSWORD!.trim();
    envLoginPromise = authenticateWithCredentials(email, password, true)
      .then((sess) => {
        envSession = sess;
        return sess;
      })
      .catch(() => {
        envSession = null;
        return null;
      })
      .finally(() => {
        envLoginPromise = null;
      });
  }
  return envLoginPromise;
}

async function forceRefreshSessionCookies(
  session: OpenLandSession,
  sessionToken?: string | null
): Promise<OpenLandSession | null> {
  try {
    session.tileCookieHeader = await fetchTileserverCookies(session.accessToken);
    session.refreshAt = Date.now() + COOKIE_REFRESH_MS;
    return session;
  } catch {
    if (session.fromEnv && isOpenLandEnvConfigured()) {
      envSession = null;
      return resolveActiveSession(null);
    }
    if (sessionToken) {
      userSessions.delete(sessionToken);
    }
    return null;
  }
}

// --- Public County Metadata Lookup ---

export async function getOpenLandCountyInfo(
  countyFips: string
): Promise<OpenLandCountyInfo | null> {
  if (!/^\d{5}$/.test(countyFips)) return null;

  const cached = countyInfoCache.get(countyFips);
  if (cached && Date.now() - cached.ts < COUNTY_CACHE_TTL_MS) {
    return cached.info;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(`${OPENLAND_API_BASE}/counties/id/${countyFips}`, {
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      countyInfoCache.set(countyFips, { info: null, ts: Date.now() });
      return null;
    }
    const data = (await res.json()) as {
      geoid?: string;
      county_name?: string;
      state_abbr?: string;
      parcel_count?: number;
      total_acres?: number;
    };
    const parcelCount = Number(data?.parcel_count ?? 0);
    if (!data?.geoid || !data?.state_abbr || !Number.isFinite(parcelCount) || parcelCount <= 0) {
      countyInfoCache.set(countyFips, { info: null, ts: Date.now() });
      return null;
    }
    const info: OpenLandCountyInfo = {
      geoid: String(data.geoid).trim(),
      countyName: String(data.county_name || '').trim(),
      stateAbbr: String(data.state_abbr).trim().toUpperCase(),
      parcelCount,
      totalAcres: Number.isFinite(Number(data.total_acres)) ? Number(data.total_acres) : null,
    };
    countyInfoCache.set(countyFips, { info, ts: Date.now() });
    return info;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// --- Tile Math & Geometry Helpers ---

function lngLatToTile(lng: number, lat: number, zoom: number): { x: number; y: number } {
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function enumerateTilesForBbox(
  bbox: { north: number; south: number; east: number; west: number },
  maxTiles = 30
): { zoom: number; tiles: Array<{ x: number; y: number }> } {
  // Always pick the highest zoom whose COMPLETE tile grid fits within maxTiles — never truncate a grid mid-row/column
  for (const zoom of [14, 13, 12, 11, 10]) {
    const nw = lngLatToTile(bbox.west, bbox.north, zoom);
    const se = lngLatToTile(bbox.east, bbox.south, zoom);
    const count = (se.x - nw.x + 1) * (se.y - nw.y + 1);
    if (count <= maxTiles || zoom === 10) {
      const tiles: Array<{ x: number; y: number }> = [];
      for (let x = nw.x; x <= se.x; x++) {
        for (let y = nw.y; y <= se.y; y++) {
          tiles.push({ x, y });
        }
      }
      return { zoom, tiles };
    }
  }
  return { zoom: 14, tiles: [] };
}

function computePolygonBbox(
  geom: OpenLandRawParcel['geometry']
): { minLng: number; minLat: number; maxLng: number; maxLat: number } {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const visitRing = (ring: number[][]) => {
    for (const pt of ring) {
      if (pt[0] < minLng) minLng = pt[0];
      if (pt[0] > maxLng) maxLng = pt[0];
      if (pt[1] < minLat) minLat = pt[1];
      if (pt[1] > maxLat) maxLat = pt[1];
    }
  };

  if (geom.type === 'Polygon') {
    for (const ring of geom.coordinates as number[][][]) visitRing(ring);
  } else {
    for (const poly of geom.coordinates as number[][][][]) {
      for (const ring of poly) visitRing(ring);
    }
  }
  return { minLng, minLat, maxLng, maxLat };
}

function roundCoords(coords: number[][][]): number[][][] {
  return coords.map((ring) =>
    ring.map((pt) => [Math.round(pt[0] * 1e6) / 1e6, Math.round(pt[1] * 1e6) / 1e6])
  );
}

function sanitizeRing(ring: number[][]): [number, number][] | null {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const cleaned: [number, number][] = [];
  for (const pt of ring) {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = cleaned[cleaned.length - 1];
    if (!prev || prev[0] !== x || prev[1] !== y) {
      cleaned.push([x, y]);
    }
  }
  if (cleaned.length < 3) return null;
  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    cleaned.push([first[0], first[1]]);
  }
  if (cleaned.length < 4) return null;
  return cleaned;
}

function sanitizeClipPolygon(poly: number[][][]): ClipPolygon | null {
  if (!Array.isArray(poly) || poly.length === 0) return null;
  const rings: [number, number][][] = [];
  for (const r of poly) {
    const clean = sanitizeRing(r);
    if (clean) rings.push(clean);
  }
  return rings.length > 0 ? rings : null;
}

/**
 * Geometrically dissolves overlapping MVT tile-buffered polygon pieces belonging to the same parcel
 * so tile seam lines and overlapping buffer strips are completely eliminated.
 */
export function dissolveTilePolygons(rawPolygons: number[][][][]): OpenLandRawParcel['geometry'] | null {
  const valid: ClipPolygon[] = [];
  for (const poly of rawPolygons) {
    const clean = sanitizeClipPolygon(poly);
    if (clean) valid.push(clean);
  }
  if (valid.length === 0) return null;
  if (valid.length === 1) {
    return { type: 'Polygon', coordinates: roundCoords(valid[0]) };
  }

  let dissolved: ClipMultiPolygon | null = null;
  try {
    dissolved = polygonClipping.union(valid[0], ...valid.slice(1));
  } catch {
    // Fallback: iteratively union one piece at a time so one malformed ring never breaks the whole parcel
    let acc: ClipMultiPolygon = [valid[0]];
    for (let i = 1; i < valid.length; i++) {
      try {
        acc = polygonClipping.union(acc, valid[i]);
      } catch {
        acc.push(valid[i]);
      }
    }
    dissolved = acc;
  }

  const finalPolys = (dissolved || [])
    .map((poly) => sanitizeClipPolygon(poly))
    .filter((p): p is ClipPolygon => p !== null)
    .map((p) => roundCoords(p));

  if (finalPolys.length === 0) {
    const fallback = valid.map((p) => roundCoords(p));
    return fallback.length === 1
      ? { type: 'Polygon', coordinates: fallback[0] }
      : { type: 'MultiPolygon', coordinates: fallback };
  }
  if (finalPolys.length === 1) {
    return { type: 'Polygon', coordinates: finalPolys[0] };
  }
  return { type: 'MultiPolygon', coordinates: finalPolys };
}

function decorateOpenLandAttributes(
  raw: Record<string, unknown>,
  parcelId: string,
  stateFips: string,
  detailsLoaded: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };

  // Decode OpenLand categorical lookup codes into readable fields
  const ownerTypeNum = Number(out.owner_type);
  if (out.owner_type !== undefined && Number.isInteger(ownerTypeNum) && OWNER_TYPE_LABELS[ownerTypeNum]) {
    out.owner_type_label = OWNER_TYPE_LABELS[ownerTypeNum];
  }
  const absenteeNum = Number(out.owner_location);
  if (
    out.owner_location !== undefined &&
    Number.isInteger(absenteeNum) &&
    ABSENTEE_STATUS_LABELS[absenteeNum]
  ) {
    out.absentee_status = ABSENTEE_STATUS_LABELS[absenteeNum];
  }
  const femaNum = Number(out.fema_nri_risk_rating);
  if (
    out.fema_nri_risk_rating !== undefined &&
    Number.isInteger(femaNum) &&
    FEMA_RISK_LABELS[femaNum]
  ) {
    out.fema_nri_risk_label = FEMA_RISK_LABELS[femaNum];
  }

  // Synthesize readable mailing address when OpenLand provides city/state/zip
  if (!out.mailing_address && (out.mail_city || out.mail_state2 || out.mail_zip)) {
    const cityState = [out.mail_city, out.mail_state2].filter(Boolean).join(', ');
    const fullMail = [cityState, out.mail_zip].filter(Boolean).join(' ').trim();
    if (fullMail) out.mailing_address = fullMail;
  }

  // Ensure owner falls back to owner_standardized if raw owner is empty
  if (!out.owner && out.owner_standardized) {
    out.owner = out.owner_standardized;
  }

  out.openland_parcel_id = parcelId;
  out.openland_state_fips = stateFips;
  out.openland_details_loaded = detailsLoaded;
  return out;
}

// --- Fetch Single Parcel Record (with In-Memory LRU Cache) ---

export async function fetchOpenLandParcelDetail(
  parcelId: string,
  stateFips: string,
  sessionToken?: string | null
): Promise<Record<string, unknown> | null> {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(parcelId) || !/^\d{2}$/.test(stateFips)) {
    throw new Error('Invalid OpenLand parcel identifier.');
  }

  const cacheKey = `${stateFips}:${parcelId}`;
  const cached = parcelDetailCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < PARCEL_DETAIL_CACHE_TTL_MS) {
    return decorateOpenLandAttributes(cached.data, parcelId, stateFips, true);
  }

  const session = await resolveActiveSession(sessionToken);
  if (!session) {
    throw new Error('Sign in to OpenLand Parcel Observatory to load full parcel details.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(
      `${OPENLAND_API_BASE}/parcels/id/${encodeURIComponent(parcelId)}/state/${stateFips}`,
      {
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    if (!data || typeof data !== 'object') return null;

    if (parcelDetailCache.size >= MAX_PARCEL_DETAIL_CACHE) {
      const oldest = parcelDetailCache.keys().next().value;
      if (oldest) parcelDetailCache.delete(oldest);
    }
    parcelDetailCache.set(cacheKey, { data, ts: Date.now() });
    return decorateOpenLandAttributes(data, parcelId, stateFips, true);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// --- Fetch & Decode County MVT Tiles from OpenLand Parcel Observatory ---

async function fetchSingleMvtTile(
  stateAbbr: string,
  countyFips: string,
  zoom: number,
  x: number,
  y: number,
  session: OpenLandSession,
  sessionToken?: string | null
): Promise<Buffer | null> {
  const cacheKey = `${stateAbbr}/${countyFips}/${zoom}/${x}/${y}`;
  const cached = mvtTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TILE_CACHE_TTL_MS) {
    return cached.buf;
  }

  const url = `${OPENLAND_TILES_BASE}/tiles/${stateAbbr}/${countyFips}/${zoom}/${x}/${y}/tile.pbf`;

  const doFetch = async (cookieHeader: string): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      return await fetch(url, {
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/x-protobuf, application/octet-stream',
          Cookie: cookieHeader,
        },
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let lastErr: unknown = null;
  let activeSession = session;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let res = await doFetch(activeSession.tileCookieHeader);
      if (res.status === 401 || res.status === 403) {
        const refreshed = await forceRefreshSessionCookies(activeSession, sessionToken);
        if (!refreshed) {
          throw new Error('OpenLand session expired. Please sign in to OpenLand again.');
        }
        activeSession = refreshed;
        res = await doFetch(activeSession.tileCookieHeader);
      }

      if (res.status === 204 || res.status === 404) {
        if (mvtTileCache.size >= MAX_TILE_CACHE) {
          const oldest = mvtTileCache.keys().next().value;
          if (oldest) mvtTileCache.delete(oldest);
        }
        mvtTileCache.set(cacheKey, { buf: null, ts: Date.now() });
        return null;
      }

      if (res.status >= 500 || res.status === 429) {
        lastErr = new Error(`OpenLand tileserver returned HTTP ${res.status}.`);
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        throw lastErr;
      }

      if (!res.ok) {
        throw new Error(`OpenLand tileserver returned HTTP ${res.status}.`);
      }

      const arrBuf = await res.arrayBuffer();
      let buf: Buffer | null = arrBuf.byteLength === 0 ? null : Buffer.from(arrBuf);
      if (buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        buf = zlib.gunzipSync(buf);
      }
      if (mvtTileCache.size >= MAX_TILE_CACHE) {
        const oldest = mvtTileCache.keys().next().value;
        if (oldest) mvtTileCache.delete(oldest);
      }
      mvtTileCache.set(cacheKey, { buf, ts: Date.now() });
      return buf;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('session expired')) throw err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch OpenLand parcel tile.');
}

export async function queryOpenLandCountyParcels(params: {
  countyFips: string;
  stateAbbr: string;
  bbox: { north: number; south: number; east: number; west: number };
  sessionToken?: string | null;
  maxRecords?: number;
}): Promise<{
  countyInfo: OpenLandCountyInfo;
  parcels: OpenLandRawParcel[];
  exceededTransferLimit: boolean;
}> {
  const { countyFips, stateAbbr, bbox, sessionToken, maxRecords = 1500 } = params;
  const cleanState = stateAbbr.trim().toUpperCase();
  if (!/^\d{5}$/.test(countyFips) || !/^[A-Z]{2}$/.test(cleanState)) {
    throw new Error('Valid US county FIPS and state code are required for OpenLand lookup.');
  }

  const countyInfo = await getOpenLandCountyInfo(countyFips);
  if (!countyInfo) {
    throw new Error(`OpenLand Parcel Observatory does not have county ${countyFips} indexed.`);
  }

  const session = await resolveActiveSession(sessionToken);
  if (!session) {
    const err = new Error(
      `OpenLand Parcel Observatory has ${countyInfo.parcelCount.toLocaleString()} parcels for ${countyInfo.countyName} County, ${countyInfo.stateAbbr}. Sign in to your OpenLand account in the Parcels panel to load them.`
    ) as Error & { code?: string; openlandCountyInfo?: OpenLandCountyInfo };
    err.code = 'OPENLAND_AUTH_REQUIRED';
    err.openlandCountyInfo = countyInfo;
    throw err;
  }

  const { zoom, tiles } = enumerateTilesForBbox(bbox, 30);
  const stateFips = countyFips.slice(0, 2);

  // Fetch complete tile grid in parallel batches of 8
  const tileResults: Array<{ x: number; y: number; buf: Buffer | null }> = [];
  for (let i = 0; i < tiles.length; i += 8) {
    const batch = tiles.slice(i, i + 8);
    const settled = await Promise.all(
      batch.map(async (t) => ({
        x: t.x,
        y: t.y,
        buf: await fetchSingleMvtTile(
          countyInfo.stateAbbr || cleanState,
          countyFips,
          zoom,
          t.x,
          t.y,
          session,
          sessionToken
        ),
      }))
    );
    tileResults.push(...settled);
  }

  // Decode full-precision MVT geometries and group by parcel ID so multi-tile pieces can be cleanly dissolved
  const mergedById = new Map<
    string,
    {
      polygons: number[][][][];
      props: Record<string, unknown>;
      minLng: number;
      minLat: number;
      maxLng: number;
      maxLat: number;
    }
  >();
  let anonCounter = 0;

  for (const tileRes of tileResults) {
    if (!tileRes.buf) continue;
    let vt: VectorTile;
    try {
      vt = new VectorTile(new PbfReader(tileRes.buf));
    } catch {
      continue;
    }

    const layer = vt.layers['layer'] ?? Object.values(vt.layers)[0];
    if (!layer) continue;

    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      // 3 === Polygon in MVT spec
      if (feature.type !== 3) continue;

      const geojson = feature.toGeoJSON(tileRes.x, tileRes.y, zoom);
      const geom = geojson.geometry;
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue;

      const typedGeom = geom as OpenLandRawParcel['geometry'];
      const fb = computePolygonBbox(typedGeom);
      const intersects =
        fb.minLng <= bbox.east &&
        fb.maxLng >= bbox.west &&
        fb.minLat <= bbox.north &&
        fb.maxLat >= bbox.south;
      if (!intersects) continue;

      const props = (geojson.properties || {}) as Record<string, unknown>;
      // OpenLand vector tiles use promoteId: "id" (UUID/string ID stored in feature properties)
      const idCandidate =
        props.ll_uuid ?? props.id ?? props.ID ?? props.parcel_id ?? feature.id ?? null;
      const rawId =
        idCandidate !== null && idCandidate !== undefined && String(idCandidate).trim()
          ? String(idCandidate).trim()
          : `ol_${tileRes.x}_${tileRes.y}_${anonCounter++}`;

      // Keep full IEEE-754 precision until AFTER polygonClipping.union so tile edges align bit-for-bit
      const polyParts: number[][][][] =
        typedGeom.type === 'Polygon'
          ? [typedGeom.coordinates as number[][][]]
          : (typedGeom.coordinates as number[][][][]);

      const existing = mergedById.get(rawId);
      if (existing) {
        existing.polygons.push(...polyParts);
        existing.minLng = Math.min(existing.minLng, fb.minLng);
        existing.minLat = Math.min(existing.minLat, fb.minLat);
        existing.maxLng = Math.max(existing.maxLng, fb.maxLng);
        existing.maxLat = Math.max(existing.maxLat, fb.maxLat);
        for (const [k, v] of Object.entries(props)) {
          if (v !== null && v !== undefined && !(k in existing.props)) {
            existing.props[k] = v;
          }
        }
      } else {
        mergedById.set(rawId, {
          polygons: [...polyParts],
          props: { ...props },
          minLng: fb.minLng,
          minLat: fb.minLat,
          maxLng: fb.maxLng,
          maxLat: fb.maxLat,
        });
      }
    }
  }

  // Sort by proximity to viewport center (0 distance if parcel contains viewport center) and cap at maxRecords
  const centerLng = (bbox.west + bbox.east) / 2;
  const centerLat = (bbox.south + bbox.north) / 2;
  const distToViewportCenter = (b: {
    minLng: number;
    minLat: number;
    maxLng: number;
    maxLat: number;
  }) => {
    const dx = centerLng < b.minLng ? b.minLng - centerLng : centerLng > b.maxLng ? centerLng - b.maxLng : 0;
    const dy = centerLat < b.minLat ? b.minLat - centerLat : centerLat > b.maxLat ? centerLat - b.maxLat : 0;
    return Math.hypot(dx, dy);
  };

  const sortedEntries = Array.from(mergedById.entries()).sort(([, a], [, b]) => {
    return distToViewportCenter(a) - distToViewportCenter(b);
  });

  const exceededTransferLimit = sortedEntries.length > maxRecords;
  const limited = sortedEntries.slice(0, maxRecords);

  // Enrich cached parcels immediately and batch-fetch up to 48 uncached parcel details within a 4.5s budget
  const enrichDeadline = Date.now() + 4500;
  const uncachedIds: string[] = [];
  const enrichedPropsMap = new Map<string, Record<string, unknown>>();

  for (const [id] of limited) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(id) || id.startsWith('ol_')) continue;
    const cached = parcelDetailCache.get(`${stateFips}:${id}`);
    if (cached && Date.now() - cached.ts < PARCEL_DETAIL_CACHE_TTL_MS) {
      enrichedPropsMap.set(id, cached.data);
    } else if (uncachedIds.length < 48) {
      uncachedIds.push(id);
    }
  }

  const CONCURRENCY = 8;
  for (let i = 0; i < uncachedIds.length; i += CONCURRENCY) {
    if (Date.now() >= enrichDeadline) break;
    const batch = uncachedIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (id) => {
        if (Date.now() >= enrichDeadline) return;
        const detail = await fetchOpenLandParcelDetail(id, stateFips, sessionToken).catch(() => null);
        if (detail) {
          enrichedPropsMap.set(id, detail);
        }
      })
    );
  }

  const parcels: OpenLandRawParcel[] = [];
  for (const [id, entry] of limited) {
    const geometry = dissolveTilePolygons(entry.polygons);
    if (!geometry) continue;
    const detail = enrichedPropsMap.get(id);
    const mergedProps = decorateOpenLandAttributes(
      detail ? { ...entry.props, ...detail } : entry.props,
      id,
      stateFips,
      Boolean(detail)
    );
    parcels.push({
      parcelId: id,
      geometry,
      properties: mergedProps,
    });
  }

  return {
    countyInfo,
    parcels,
    exceededTransferLimit,
  };
}
