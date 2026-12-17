import type {
  DeedCall,
  DeedDistanceUnit,
  DeedTractData,
  GeoJsonFeature,
  GeoJsonFeatureCollection,
  VectorLayer,
} from '../types/map';
import { preserveDeedFeatureOverrides } from './vectorFeatureStyles';

// Exact US Survey Foot & historic deed unit conversions (standard in Carlson Survey)
export const US_SURVEY_FT_TO_METERS = 1200 / 3937; // 0.3048006096012192 m
export const METERS_TO_US_SURVEY_FT = 3937 / 1200; // 3.2808333333333333 ft
export const SQ_FEET_PER_ACRE = 43560;

export const DEED_UNIT_TO_FEET: Record<DeedDistanceUnit, number> = {
  ft: 1,
  poles: 16.5,
  chains: 66,
  m: METERS_TO_US_SURVEY_FT,
};

export const DEED_UNIT_SHORT_LABEL: Record<DeedDistanceUnit, string> = {
  ft: "'",
  poles: ' P',
  chains: ' ch',
  m: ' m',
};

export const DEED_TRACT_COLOR_PALETTE = [
  '#dc2626', // Crimson
  '#1d4ed8', // Cobalt Blue
  '#059669', // Survey Emerald
  '#d97706', // Amber
  '#7c3aed', // Royal Purple
  '#0d9488', // Teal
  '#db2777', // Magenta
  '#0f172a', // Survey Ink
];

export interface ParsedCarlsonBearing {
  quadrant: 1 | 2 | 3 | 4; // 1=NE, 2=SE, 3=SW, 4=NW
  ns: 'N' | 'S';
  ew: 'E' | 'W';
  degrees: number;
  minutes: number;
  seconds: number;
  decimalDegrees: number;
  /** Clockwise azimuth from True North in decimal degrees [0, 360) */
  azimuthDeg: number;
  /** Canonical Carlson QDD.MMSS string (e.g. "145.3015") */
  qddmmss: string;
  /** Standard recorded plat notation (e.g. "N 45°30'15\" E") */
  formatted: string;
}

export interface ComputedDeedSegment {
  call: DeedCall;
  index: number;
  /** Standard survey plat line identifier (e.g. "L1", "L2", ...) */
  lineName: string;
  parsedBearing: ParsedCarlsonBearing;
  distanceUnit: DeedDistanceUnit;
  distanceFeet: number;
  distanceMeters: number;
  /** Rotated azimuth applied on map (includes tract declination/rotation) */
  effectiveAzimuthDeg: number;
  deltaNorthFt: number;
  deltaEastFt: number;
  startLocalFt: { east: number; north: number };
  endLocalFt: { east: number; north: number };
  startLatLng: { lat: number; lng: number };
  endLatLng: { lat: number; lng: number };
  /** Bearing & distance string without line name, e.g. N 45°30'15" E  245.50' */
  bearingDistLabel: string;
  /** Full recorded plat line label with line name, e.g. L1  N 45°30'15" E  245.50' */
  platLabel: string;
}

export interface ComputedDeedTract {
  tract: DeedTractData;
  segments: ComputedDeedSegment[];
  /** All vertices in order: [POB, End of Call 1, End of Call 2, ...] */
  verticesLatLng: Array<{ lat: number; lng: number; eastFt: number; northFt: number }>;
  /** True polygon ring coordinates (closed back to POB) */
  closedRingLngLat: [number, number][];
  centroidLatLng: { lat: number; lng: number };
  perimeterFeet: number;
  areaSqFeet: number;
  acres: number;
  /** Linear closure error from last vertex back to POB */
  closureDeltaNorthFt: number;
  closureDeltaEastFt: number;
  closureErrorFeet: number;
  /** Bearing FROM last vertex BACK to POB in Carlson format */
  closingBearing: ParsedCarlsonBearing | null;
  /** Precision denominator, e.g. 14250 means "1 : 14,250" (Infinity if closed) */
  precisionRatio: number | null;
  isClosed: boolean;
}

/**
 * Format degrees, minutes, seconds and quadrant into canonical Carlson QDD.MMSS
 * and recorded-plat bearing notation (e.g., N 45°30'15" E).
 */
export function buildParsedBearing(
  quadrant: 1 | 2 | 3 | 4,
  degrees: number,
  minutes: number,
  seconds: number
): ParsedCarlsonBearing {
  const ns: 'N' | 'S' = quadrant === 1 || quadrant === 4 ? 'N' : 'S';
  const ew: 'E' | 'W' = quadrant === 1 || quadrant === 2 ? 'E' : 'W';

  const dd = Math.max(0, Math.min(90, Math.floor(degrees)));
  const mm = dd === 90 ? 0 : Math.max(0, Math.min(59, Math.floor(minutes)));
  const ss = dd === 90 ? 0 : Math.max(0, Math.min(59.999, Math.round(seconds * 100) / 100));

  const decimalDegrees = dd + mm / 60 + ss / 3600;
  let azimuthDeg = 0;
  if (quadrant === 1) azimuthDeg = decimalDegrees; // NE
  else if (quadrant === 2) azimuthDeg = 180 - decimalDegrees; // SE
  else if (quadrant === 3) azimuthDeg = 180 + decimalDegrees; // SW
  else azimuthDeg = 360 - decimalDegrees; // NW
  azimuthDeg = ((azimuthDeg % 360) + 360) % 360;

  const ddStr = String(dd).padStart(2, '0');
  const mmStr = String(mm).padStart(2, '0');
  const ssWhole = Math.floor(ss);
  const ssFrac = Math.round((ss - ssWhole) * 10);
  const ssStr = String(ssWhole).padStart(2, '0') + (ssFrac > 0 ? String(ssFrac) : '');
  const qddmmss = `${quadrant}${ddStr}.${mmStr}${ssStr}`;

  const ssDisplay =
    Math.abs(ss - Math.round(ss)) > 0.05
      ? ss.toFixed(1).padStart(4, '0')
      : String(Math.round(ss)).padStart(2, '0');
  const formatted = `${ns} ${ddStr}°${mmStr}'${ssDisplay}" ${ew}`;

  return {
    quadrant,
    ns,
    ew,
    degrees: dd,
    minutes: mm,
    seconds: ss,
    decimalDegrees,
    azimuthDeg,
    qddmmss,
    formatted,
  };
}

/**
 * Convert an azimuth (0–360 clockwise from North) into a ParsedCarlsonBearing.
 */
export function azimuthToCarlsonBearing(azimuthDeg: number): ParsedCarlsonBearing {
  const az = ((azimuthDeg % 360) + 360) % 360;
  let quadrant: 1 | 2 | 3 | 4;
  let angle: number;

  if (az <= 90) {
    quadrant = 1;
    angle = az;
  } else if (az <= 180) {
    quadrant = 2;
    angle = 180 - az;
  } else if (az <= 270) {
    quadrant = 3;
    angle = az - 180;
  } else {
    quadrant = 4;
    angle = 360 - az;
  }

  const totalSeconds = Math.round(angle * 3600);
  const degrees = Math.floor(totalSeconds / 3600);
  const rem = totalSeconds - degrees * 3600;
  const minutes = Math.floor(rem / 60);
  const seconds = rem - minutes * 60;

  return buildParsedBearing(quadrant, degrees, minutes, seconds);
}

/**
 * Parse Carlson Survey QDD.MMSS bearing string OR standard deed bearing string.
 *
 * Carlson QDD.MMSS rules:
 *   Q = 1 (NE), 2 (SE), 3 (SW), 4 (NW)
 *   DD = two-digit degrees (00–90)
 *   .MMSS = minutes (MM) and seconds (SS), trailing zeros optional
 *     e.g. "145.3015" -> N 45°30'15" E
 *          "212.05"   -> S 12°05'00" E
 *          "389"      -> S 89°00'00" W
 *          "405.153"  -> N 05°15'30" W
 *
 * Also gracefully accepts traditional deed notation like:
 *   "N 45 30 15 E", "N45°30'15\"E", "S 12-05 E", "Due North", "N 45.3015 E"
 */
export function parseCarlsonBearing(input: string): ParsedCarlsonBearing | null {
  const raw = input.trim();
  if (!raw) return null;

  // 1. Cardinal shorthand
  const lower = raw.toLowerCase();
  if (lower === 'n' || lower === 'north' || lower === 'due north' || lower === 'due n') {
    return buildParsedBearing(1, 0, 0, 0);
  }
  if (lower === 'e' || lower === 'east' || lower === 'due east' || lower === 'due e') {
    return buildParsedBearing(1, 90, 0, 0);
  }
  if (lower === 's' || lower === 'south' || lower === 'due south' || lower === 'due s') {
    return buildParsedBearing(2, 0, 0, 0);
  }
  if (lower === 'w' || lower === 'west' || lower === 'due west' || lower === 'due w') {
    return buildParsedBearing(3, 90, 0, 0);
  }

  // 2. Primary Carlson QDD.MMSS format (exact 3 digits before optional decimal)
  const carlsonMatch = raw.match(/^([1-4])(\d{2})(?:\.(\d+))?$/);
  if (carlsonMatch) {
    const q = Number(carlsonMatch[1]) as 1 | 2 | 3 | 4;
    const deg = Number(carlsonMatch[2]);
    const fracRaw = carlsonMatch[3] ?? '';
    const fracPadded = fracRaw.padEnd(4, '0');
    const min = Number(fracPadded.slice(0, 2));
    const secWhole = Number(fracPadded.slice(2, 4));
    const secSub = fracRaw.length > 4 ? Number(`0.${fracRaw.slice(4)}`) : 0;
    const sec = secWhole + secSub;

    if (deg > 90 || min >= 60 || sec >= 60) return null;
    if (deg === 90 && (min > 0 || sec > 0)) return null;
    return buildParsedBearing(q, deg, min, sec);
  }

  // 3. Traditional N/S DD°MM'SS" E/W or N DD-MM-SS E or N DD.MMSS E
  const dmsMatch = raw.match(
    /^([NS])\s*(\d{1,2})(?:[°\s:\-]+(\d{1,2})(?:['′\s:\-]+(\d{1,2}(?:\.\d+)?))?["″]?)?\s*([EW])$/i
  );
  if (dmsMatch) {
    const ns = dmsMatch[1].toUpperCase() as 'N' | 'S';
    const ew = dmsMatch[5].toUpperCase() as 'E' | 'W';
    const deg = Number(dmsMatch[2]);
    const min = dmsMatch[3] !== undefined ? Number(dmsMatch[3]) : 0;
    const sec = dmsMatch[4] !== undefined ? Number(dmsMatch[4]) : 0;
    if (deg > 90 || min >= 60 || sec >= 60) return null;
    if (deg === 90 && (min > 0 || sec > 0)) return null;
    const q: 1 | 2 | 3 | 4 =
      ns === 'N' && ew === 'E' ? 1 : ns === 'S' && ew === 'E' ? 2 : ns === 'S' && ew === 'W' ? 3 : 4;
    return buildParsedBearing(q, deg, min, sec);
  }

  // 4. Dotted deed notation with letters: e.g. "N45.3015E" or "S 12.05 W"
  const dottedLetterMatch = raw.match(/^([NS])\s*(\d{1,2})\.(\d+)\s*([EW])$/i);
  if (dottedLetterMatch) {
    const ns = dottedLetterMatch[1].toUpperCase() as 'N' | 'S';
    const ew = dottedLetterMatch[4].toUpperCase() as 'E' | 'W';
    const deg = Number(dottedLetterMatch[2]);
    const fracRaw = dottedLetterMatch[3];
    const fracPadded = fracRaw.padEnd(4, '0');
    const min = Number(fracPadded.slice(0, 2));
    const secWhole = Number(fracPadded.slice(2, 4));
    const secSub = fracRaw.length > 4 ? Number(`0.${fracRaw.slice(4)}`) : 0;
    const sec = secWhole + secSub;
    if (deg > 90 || min >= 60 || sec >= 60) return null;
    if (deg === 90 && (min > 0 || sec > 0)) return null;
    const q: 1 | 2 | 3 | 4 =
      ns === 'N' && ew === 'E' ? 1 : ns === 'S' && ew === 'E' ? 2 : ns === 'S' && ew === 'W' ? 3 : 4;
    return buildParsedBearing(q, deg, min, sec);
  }

  return null;
}

/**
 * Reverse a Carlson QDD.MMSS bearing (flip 180 degrees: 1↔3, 2↔4).
 */
export function reverseCarlsonBearing(bearing: string): string {
  const parsed = parseCarlsonBearing(bearing);
  if (!parsed) return bearing;
  const revQ: 1 | 2 | 3 | 4 =
    parsed.quadrant === 1 ? 3 : parsed.quadrant === 2 ? 4 : parsed.quadrant === 3 ? 1 : 2;
  return buildParsedBearing(revQ, parsed.degrees, parsed.minutes, parsed.seconds).qddmmss;
}

/**
 * Parse a distance input that may include a unit suffix (e.g. "245.5", "18.5p", "4.2ch", "100m").
 */
export function parseDistanceInput(
  raw: string,
  defaultUnit: DeedDistanceUnit
): { distance: number; unit: DeedDistanceUnit } | null {
  const cleaned = raw.trim().replace(/,/g, '');
  const m = cleaned.match(/^(\d+(?:\.\d+)?)\s*(ft|feet|'|p|pol|pole|poles|r|rod|rods|ch|chain|chains|m|meter|meters)?$/i);
  if (!m) return null;
  const dist = Number(m[1]);
  if (!Number.isFinite(dist) || dist <= 0) return null;
  const uRaw = (m[2] || '').toLowerCase();
  let unit: DeedDistanceUnit = defaultUnit;
  if (uRaw === 'ft' || uRaw === 'feet' || uRaw === "'") unit = 'ft';
  else if (uRaw === 'p' || uRaw === 'pol' || uRaw === 'pole' || uRaw === 'poles' || uRaw === 'r' || uRaw === 'rod' || uRaw === 'rods') unit = 'poles';
  else if (uRaw === 'ch' || uRaw === 'chain' || uRaw === 'chains') unit = 'chains';
  else if (uRaw === 'm' || uRaw === 'meter' || uRaw === 'meters') unit = 'm';
  return { distance: dist, unit };
}

export function formatPlatDistance(distance: number, unit: DeedDistanceUnit): string {
  const rounded = Math.round(distance * 100) / 100;
  const formattedNum = rounded.toLocaleString('en-US', {
    minimumFractionDigits: unit === 'ft' ? 2 : Number.isInteger(rounded) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${formattedNum}${DEED_UNIT_SHORT_LABEL[unit]}`;
}

/**
 * Exact WGS84 ellipsoidal meridional & prime-vertical meters-per-degree at latitude `latDeg`.
 * Gives sub-centimeter accuracy across typical land tracts (up to several miles).
 */
export function metersPerDegreeAtLat(latDeg: number): {
  metersPerDegLat: number;
  metersPerDegLng: number;
} {
  const latRad = (latDeg * Math.PI) / 180;
  const metersPerDegLat =
    111132.92 -
    559.82 * Math.cos(2 * latRad) +
    1.175 * Math.cos(4 * latRad) -
    0.0023 * Math.cos(6 * latRad);
  const metersPerDegLng =
    111412.84 * Math.cos(latRad) -
    93.5 * Math.cos(3 * latRad) +
    0.118 * Math.cos(5 * latRad);
  return {
    metersPerDegLat,
    metersPerDegLng: Math.max(1e-6, metersPerDegLng),
  };
}

export function localFeetToLatLng(
  pob: { lat: number; lng: number },
  eastFt: number,
  northFt: number
): { lat: number; lng: number } {
  const { metersPerDegLat, metersPerDegLng } = metersPerDegreeAtLat(pob.lat);
  const dLat = (northFt * US_SURVEY_FT_TO_METERS) / metersPerDegLat;
  const dLng = (eastFt * US_SURVEY_FT_TO_METERS) / metersPerDegLng;
  return {
    lat: pob.lat + dLat,
    lng: pob.lng + dLng,
  };
}

/**
 * Shift a tract's POB by a specified East/North offset in US Survey Feet.
 */
export function offsetLatLngByFeet(
  origin: { lat: number; lng: number },
  eastFt: number,
  northFt: number
): { lat: number; lng: number } {
  return localFeetToLatLng(origin, eastFt, northFt);
}

/**
 * Compute full traverse geometry, plat labels, acreage, and closure metrics for a DeedTractData.
 */
export function computeDeedTract(tract: DeedTractData): ComputedDeedTract {
  const segments: ComputedDeedSegment[] = [];
  const verticesLatLng: Array<{ lat: number; lng: number; eastFt: number; northFt: number }> = [
    { lat: tract.pob.lat, lng: tract.pob.lng, eastFt: 0, northFt: 0 },
  ];

  let curEast = 0;
  let curNorth = 0;
  let perimeterFeet = 0;
  const rot = Number.isFinite(tract.rotationDeg) ? tract.rotationDeg : 0;

  tract.calls.forEach((call, idx) => {
    const parsed = parseCarlsonBearing(call.bearing);
    if (!parsed || !Number.isFinite(call.distance) || call.distance <= 0) return;

    const unit = call.unit ?? tract.distanceUnit;
    const distanceFeet = call.distance * DEED_UNIT_TO_FEET[unit];
    const distanceMeters = distanceFeet * US_SURVEY_FT_TO_METERS;

    const effectiveAzimuthDeg = (((parsed.azimuthDeg + rot) % 360) + 360) % 360;
    const azRad = (effectiveAzimuthDeg * Math.PI) / 180;

    const deltaEastFt = distanceFeet * Math.sin(azRad);
    const deltaNorthFt = distanceFeet * Math.cos(azRad);

    const startLocalFt = { east: curEast, north: curNorth };
    const endLocalFt = { east: curEast + deltaEastFt, north: curNorth + deltaNorthFt };

    const startLatLng = localFeetToLatLng(tract.pob, startLocalFt.east, startLocalFt.north);
    const endLatLng = localFeetToLatLng(tract.pob, endLocalFt.east, endLocalFt.north);

    const lineName = `L${idx + 1}`;
    const bearingDistLabel = `${parsed.formatted}  ${formatPlatDistance(call.distance, unit)}`;
    const platLabel = `${lineName}  ${bearingDistLabel}`;

    segments.push({
      call,
      index: idx,
      lineName,
      parsedBearing: parsed,
      distanceUnit: unit,
      distanceFeet,
      distanceMeters,
      effectiveAzimuthDeg,
      deltaNorthFt,
      deltaEastFt,
      startLocalFt,
      endLocalFt,
      startLatLng,
      endLatLng,
      bearingDistLabel,
      platLabel,
    });

    curEast = endLocalFt.east;
    curNorth = endLocalFt.north;
    perimeterFeet += distanceFeet;
    verticesLatLng.push({
      lat: endLatLng.lat,
      lng: endLatLng.lng,
      eastFt: curEast,
      northFt: curNorth,
    });
  });

  // Misclosure vector from final vertex back to POB (0, 0)
  const closureDeltaEastFt = -curEast;
  const closureDeltaNorthFt = -curNorth;
  const closureErrorFeet = Math.hypot(closureDeltaEastFt, closureDeltaNorthFt);

  let closingBearing: ParsedCarlsonBearing | null = null;
  if (segments.length >= 2 && closureErrorFeet > 0.005) {
    // Compute closing azimuth in un-rotated deed coordinate frame
    const effectiveClosingAz =
      ((Math.atan2(closureDeltaEastFt, closureDeltaNorthFt) * 180) / Math.PI + 360) % 360;
    const deedClosingAz = (((effectiveClosingAz - rot) % 360) + 360) % 360;
    closingBearing = azimuthToCarlsonBearing(deedClosingAz);
  }

  const isClosed = segments.length >= 3 && closureErrorFeet <= 0.1;
  const precisionRatio =
    segments.length >= 3 && perimeterFeet > 0
      ? closureErrorFeet <= 0.001
        ? Infinity
        : Math.round(perimeterFeet / closureErrorFeet)
      : null;

  // Shoelace polygon area in local feet (implicitly closed back to POB)
  let signedArea2 = 0;
  let cxAcc = 0;
  let cyAcc = 0;
  const ringPts =
    verticesLatLng.length >= 3
      ? [...verticesLatLng, verticesLatLng[0]]
      : verticesLatLng;

  for (let i = 0; i < ringPts.length - 1; i++) {
    const p1 = ringPts[i];
    const p2 = ringPts[i + 1];
    const cross = p1.eastFt * p2.northFt - p2.eastFt * p1.northFt;
    signedArea2 += cross;
    cxAcc += (p1.eastFt + p2.eastFt) * cross;
    cyAcc += (p1.northFt + p2.northFt) * cross;
  }

  const areaSqFeet = Math.abs(signedArea2) / 2;
  const acres = areaSqFeet / SQ_FEET_PER_ACRE;

  let centroidEast = 0;
  let centroidNorth = 0;
  if (Math.abs(signedArea2) > 1e-3) {
    centroidEast = cxAcc / (3 * signedArea2);
    centroidNorth = cyAcc / (3 * signedArea2);
  } else if (verticesLatLng.length > 0) {
    for (const v of verticesLatLng) {
      centroidEast += v.eastFt;
      centroidNorth += v.northFt;
    }
    centroidEast /= verticesLatLng.length;
    centroidNorth /= verticesLatLng.length;
  }

  const centroidLatLng = localFeetToLatLng(tract.pob, centroidEast, centroidNorth);
  const closedRingLngLat: [number, number][] = ringPts.map((v) => [
    Math.round(v.lng * 1e7) / 1e7,
    Math.round(v.lat * 1e7) / 1e7,
  ]);

  return {
    tract,
    segments,
    verticesLatLng,
    closedRingLngLat,
    centroidLatLng,
    perimeterFeet,
    areaSqFeet,
    acres,
    closureDeltaNorthFt,
    closureDeltaEastFt,
    closureErrorFeet,
    closingBearing,
    precisionRatio,
    isClosed,
  };
}

/**
 * Build a rich GeoJSON FeatureCollection for a computed deed tract:
 * - Tract Polygon (or open LineString if < 3 calls) with full closure/acreage metadata
 * - Individual call LineStrings with bearing, QDD.MMSS, distance, and recorded-plat label
 * - Point of Beginning (POB) marker point
 */
export function buildDeedTractGeoJson(computed: ComputedDeedTract): GeoJsonFeatureCollection {
  const { tract, segments, closedRingLngLat, verticesLatLng } = computed;
  const features: GeoJsonFeature[] = [];

  const commonSummary = {
    tractId: tract.id,
    tractName: tract.name,
    name: tract.name,
    acreage: Math.round(computed.acres * 1000) / 1000,
    areaSqFt: Math.round(computed.areaSqFeet * 10) / 10,
    perimeterFt: Math.round(computed.perimeterFeet * 100) / 100,
    closureErrorFt: Math.round(computed.closureErrorFeet * 100) / 100,
    precisionRatio:
      computed.precisionRatio === Infinity
        ? 'Exact'
        : computed.precisionRatio
        ? `1:${computed.precisionRatio.toLocaleString()}`
        : 'Open',
    pobLat: Math.round(tract.pob.lat * 1e7) / 1e7,
    pobLng: Math.round(tract.pob.lng * 1e7) / 1e7,
    rotationDeg: tract.rotationDeg,
    distanceUnit: tract.distanceUnit,
    callCount: segments.length,
    ...(tract.notes ? { notes: tract.notes } : {}),
  };

  if (segments.length >= 3 && (tract.closed || computed.isClosed)) {
    features.push({
      type: 'Feature',
      properties: {
        ...commonSummary,
        deedRole: 'boundary',
        description: `${computed.acres.toFixed(2)} acres · Perimeter ${computed.perimeterFeet.toFixed(1)} ft · ${segments.length} calls`,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [closedRingLngLat],
      },
    });
  } else if (verticesLatLng.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {
        ...commonSummary,
        deedRole: 'traverse',
        description: `Open traverse · ${segments.length} calls · ${computed.perimeterFeet.toFixed(1)} ft`,
      },
      geometry: {
        type: 'LineString',
        coordinates: verticesLatLng.map((v) => [
          Math.round(v.lng * 1e7) / 1e7,
          Math.round(v.lat * 1e7) / 1e7,
        ]),
      },
    });
  }

  // Individual deed call segments with bearing & distance plat labels
  for (const seg of segments) {
    features.push({
      type: 'Feature',
      properties: {
        deedRole: 'call',
        callId: seg.call.id,
        tractId: tract.id,
        tractName: tract.name,
        lineName: seg.lineName,
        name: seg.platLabel,
        callNumber: seg.index + 1,
        bearingQddmmss: seg.parsedBearing.qddmmss,
        bearingFormatted: seg.parsedBearing.formatted,
        distance: seg.call.distance,
        distanceUnit: seg.distanceUnit,
        distanceFt: Math.round(seg.distanceFeet * 100) / 100,
        platLabel: seg.platLabel,
        azimuthDeg: Math.round(seg.effectiveAzimuthDeg * 10000) / 10000,
        ...(seg.call.note ? { note: seg.call.note } : {}),
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [Math.round(seg.startLatLng.lng * 1e7) / 1e7, Math.round(seg.startLatLng.lat * 1e7) / 1e7],
          [Math.round(seg.endLatLng.lng * 1e7) / 1e7, Math.round(seg.endLatLng.lat * 1e7) / 1e7],
        ],
      },
    });
  }

  // Optional closing tie line if user has >= 2 calls and has not closed yet (rendered dashed)
  if (segments.length >= 2 && !computed.isClosed && tract.closed && computed.closingBearing) {
    const lastV = verticesLatLng[verticesLatLng.length - 1];
    const distInUnit = computed.closureErrorFeet / DEED_UNIT_TO_FEET[tract.distanceUnit];
    const tieLabel = `TIE: ${computed.closingBearing.formatted}  ${formatPlatDistance(
      distInUnit,
      tract.distanceUnit
    )}`;
    features.push({
      type: 'Feature',
      properties: {
        deedRole: 'closing-tie',
        tractId: tract.id,
        tractName: tract.name,
        name: tieLabel,
        platLabel: tieLabel,
        bearingQddmmss: computed.closingBearing.qddmmss,
        bearingFormatted: computed.closingBearing.formatted,
        distanceFt: Math.round(computed.closureErrorFeet * 100) / 100,
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [Math.round(lastV.lng * 1e7) / 1e7, Math.round(lastV.lat * 1e7) / 1e7],
          [Math.round(tract.pob.lng * 1e7) / 1e7, Math.round(tract.pob.lat * 1e7) / 1e7],
        ],
      },
    });
  }

  // Point of Beginning (POB) feature
  features.push({
    type: 'Feature',
    properties: {
      deedRole: 'pob',
      tractId: tract.id,
      tractName: tract.name,
      name: `${tract.name} — POB`,
      description: `Point of Beginning (${tract.pob.lat.toFixed(6)}, ${tract.pob.lng.toFixed(6)})`,
    },
    geometry: {
      type: 'Point',
      coordinates: [
        Math.round(tract.pob.lng * 1e7) / 1e7,
        Math.round(tract.pob.lat * 1e7) / 1e7,
      ],
    },
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}

/**
 * Convert a DeedTractData into a first-class VectorLayer (`kind: 'deed'`)
 * so it automatically participates in Layers, Print Layout, GeoJSON, KML, and DXF.
 */
export function buildDeedVectorLayer(
  tract: DeedTractData,
  style: {
    color: string;
    weight?: number;
    opacity?: number;
    visible?: boolean;
    createdAt?: number;
    previousGeoJson?: GeoJsonFeatureCollection;
  }
): VectorLayer {
  const computed = computeDeedTract(tract);
  const rawGeojson = buildDeedTractGeoJson(computed);
  const geojson = preserveDeedFeatureOverrides(style.previousGeoJson, rawGeojson);
  return {
    id: tract.id,
    name: tract.name,
    kind: 'deed',
    geojson,
    visible: style.visible ?? true,
    color: style.color,
    weight: style.weight ?? 2.4,
    opacity: style.opacity ?? 0.95,
    showLabels: tract.showCallLabels,
    createdAt: style.createdAt ?? Date.now(),
    meta: {
      source: 'Deed Plotter (Carlson QDD.MMSS)',
      featureCount: geojson.features.length,
      deedTract: tract,
    },
  };
}

/**
 * Parse multi-line bulk deed text where each line has a bearing and distance:
 * Examples:
 *   145.3015 245.50
 *   212.05, 180.25, to iron pin
 *   N 45 30 15 E 245.5
 */
export function parseBulkDeedCalls(
  text: string,
  defaultUnit: DeedDistanceUnit
): { calls: DeedCall[]; skippedLines: number } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//'));

  const calls: DeedCall[] = [];
  let skippedLines = 0;

  for (const line of lines) {
    // Try Carlson QDD.MMSS at start: "<QDD.MMSS> <distance[unit]> [note]"
    const carlsonLine = line.match(
      /^([1-4]\d{2}(?:\.\d+)?)\s*[,\t\s]+\s*([0-9.,]+(?:\s*(?:ft|feet|'|p|pol|pole|poles|r|rod|rods|ch|chain|chains|m|meter|meters))?)(?:[\s,;]+(.+))?$/i
    );
    if (carlsonLine) {
      const parsedB = parseCarlsonBearing(carlsonLine[1]);
      const parsedD = parseDistanceInput(carlsonLine[2], defaultUnit);
      if (parsedB && parsedD) {
        calls.push({
          id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          bearing: parsedB.qddmmss,
          distance: parsedD.distance,
          unit: parsedD.unit !== defaultUnit ? parsedD.unit : undefined,
          note: carlsonLine[3]?.trim() || undefined,
        });
        continue;
      }
    }

    // Try standard N/S ... E/W followed by distance
    const letterLine = line.match(
      /^([NS]\s*\d{1,2}(?:[°\s:\-.]+\d{1,4}(?:['′\s:\-]+\d{1,2}(?:\.\d+)?)?["″]?)?\s*[EW])\s*[,\t\s]+\s*([0-9.,]+(?:\s*(?:ft|feet|'|p|pol|pole|poles|r|rod|rods|ch|chain|chains|m|meter|meters))?)(?:[\s,;]+(.+))?$/i
    );
    if (letterLine) {
      const parsedB = parseCarlsonBearing(letterLine[1]);
      const parsedD = parseDistanceInput(letterLine[2], defaultUnit);
      if (parsedB && parsedD) {
        calls.push({
          id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          bearing: parsedB.qddmmss,
          distance: parsedD.distance,
          unit: parsedD.unit !== defaultUnit ? parsedD.unit : undefined,
          note: letterLine[3]?.trim() || undefined,
        });
        continue;
      }
    }

    skippedLines++;
  }

  return { calls, skippedLines };
}
