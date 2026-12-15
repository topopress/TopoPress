import proj4 from 'proj4';
import type { VectorLayer } from '../types/map';
import { triggerFileDownload } from './exporters';

export type DxfLinearUnit = 'meters' | 'us-ft';
export type DxfPolylineMode = '3d-polyline' | '2d-elevated';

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

export interface DxfExportOptions {
  layer: VectorLayer;
  crs: NadCrsEntry;
  linearUnit: DxfLinearUnit;
  polylineMode?: DxfPolylineMode;
  includeLabels: boolean;
  labelHeight?: number;
}

export interface DxfProjectionPreview {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number | null;
  maxZ: number | null;
  entityCount: number;
  unitSuffix: string;
}

// Exact US Survey Foot definition: 1 ftUS = 1200 / 3937 m (1 m = 3937 / 1200 ftUS)
export const US_SURVEY_FEET_PER_METER = 3937 / 1200;
const INTL_FEET_PER_METER = 1 / 0.3048;

function parseFiniteNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function getElevationInUnit(
  props: Record<string, unknown> | null | undefined,
  linearUnit: DxfLinearUnit
): number {
  if (!props) return 0;

  // Prefer exact contour elevation directly when target unit matches contour unit to avoid float drift
  const rawElev = parseFiniteNum(props.elevation);
  const rawMeters = parseFiniteNum(props.elevationMeters);
  const rawFeet = parseFiniteNum(props.elevationFeet);

  if (rawElev !== null) {
    if (props.units === 'm') {
      return linearUnit === 'meters' ? rawElev : rawElev * US_SURVEY_FEET_PER_METER;
    }
    if (props.units === 'ft') {
      // Exact conversion from generated contour feet to target linear unit
      return linearUnit === 'us-ft' ? rawElev : rawElev / US_SURVEY_FEET_PER_METER;
    }
  }

  if (rawMeters !== null) {
    return linearUnit === 'us-ft' ? rawMeters * US_SURVEY_FEET_PER_METER : rawMeters;
  }

  if (rawFeet !== null) {
    const m = rawFeet / INTL_FEET_PER_METER;
    return linearUnit === 'us-ft' ? m * US_SURVEY_FEET_PER_METER : m;
  }

  return 0;
}

function createProjector(crs: NadCrsEntry, linearUnit: DxfLinearUnit) {
  const converter = proj4('EPSG:4326', crs.proj4Meters);
  const xyScale = crs.isGeographic
    ? 1
    : linearUnit === 'us-ft'
    ? US_SURVEY_FEET_PER_METER
    : 1;

  return (lng: number, lat: number): [number, number] => {
    const [rawX, rawY] = converter.forward([lng, lat]);
    return [rawX * xyScale, rawY * xyScale];
  };
}

export function previewDxfProjection(
  layer: VectorLayer,
  crs: NadCrsEntry,
  linearUnit: DxfLinearUnit
): DxfProjectionPreview {
  const project = createProjector(crs, linearUnit);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let hasZ = false;
  let entityCount = 0;

  const coordZToUnit = (coord: number[], fallbackZ: number | null): number | null => {
    if (coord.length >= 3 && typeof coord[2] === 'number' && Number.isFinite(coord[2])) {
      return linearUnit === 'us-ft' ? coord[2] * US_SURVEY_FEET_PER_METER : coord[2];
    }
    return fallbackZ;
  };

  const visitCoord = (coord: number[], fallbackZ: number | null) => {
    const [x, y] = project(coord[0], coord[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const zVal = coordZToUnit(coord, fallbackZ);
    if (zVal !== null && Number.isFinite(zVal)) {
      hasZ = true;
      if (zVal < minZ) minZ = zVal;
      if (zVal > maxZ) maxZ = zVal;
    }
  };

  for (const f of layer.geojson.features) {
    const geom = f.geometry;
    if (!geom) continue;
    entityCount++;

    const propZ =
      f.properties &&
      (f.properties.elevation !== undefined ||
        f.properties.elevationMeters !== undefined ||
        f.properties.elevationFeet !== undefined)
        ? getElevationInUnit(f.properties, linearUnit)
        : null;

    if (geom.type === 'Point') {
      visitCoord(geom.coordinates as number[], propZ);
    } else if (geom.type === 'LineString') {
      const coords = geom.coordinates as number[][];
      for (const pt of coords) visitCoord(pt, propZ);
    } else if (geom.type === 'MultiLineString') {
      for (const line of geom.coordinates as number[][][]) {
        for (const pt of line) visitCoord(pt, propZ);
      }
    } else if (geom.type === 'Polygon') {
      const ring = (geom.coordinates as number[][][])[0] || [];
      for (const pt of ring) visitCoord(pt, propZ);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates as number[][][][]) {
        for (const pt of poly[0] || []) visitCoord(pt, propZ);
      }
    }
  }

  return {
    minX: Number.isFinite(minX) ? minX : 0,
    maxX: Number.isFinite(maxX) ? maxX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
    minZ: hasZ && Number.isFinite(minZ) ? minZ : null,
    maxZ: hasZ && Number.isFinite(maxZ) ? maxZ : null,
    entityCount,
    unitSuffix: crs.isGeographic ? 'deg' : linearUnit === 'us-ft' ? 'ftUS' : 'm',
  };
}

function fmtNum(n: number, decimals: number): string {
  return Number.isFinite(n) ? n.toFixed(decimals) : '0.000';
}

function sanitizeDxfText(value: unknown, maxLen = 240): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeAppIdName(key: string): string {
  const cleaned = sanitizeDxfText(key, 31)
    .toUpperCase()
    .replace(/[^A-Z0-9_$-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 31);
  if (!cleaned || cleaned === 'ACAD') return '';
  return cleaned;
}

function collectDxfAttributes(props: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();

  const push = (key: string, val: unknown) => {
    if (val === null || val === undefined || val === '' || typeof val === 'object') return;
    const cleanKey = sanitizeAppIdName(key);
    const cleanVal = sanitizeDxfText(val, 240);
    if (!cleanKey || !cleanVal) return;
    const lower = cleanKey.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    out.push([cleanKey, cleanVal]);
  };

  if (props.owner !== undefined) push('OWNER', props.owner);
  if (props.parcelId !== undefined) push('PARCEL_ID', props.parcelId);
  if (props.acreage !== undefined && props.acreage !== null) push('ACREAGE', `${props.acreage} ac`);
  if (props.siteAddress) push('SITE_ADDRESS', props.siteAddress);
  if (props.mailingAddress) push('MAILING_ADDRESS', props.mailingAddress);
  if (props.assessedValue !== undefined && props.assessedValue !== null) {
    push('ASSESSED_VALUE', props.assessedValue);
  }
  if (props.landValue !== undefined && props.landValue !== null) push('LAND_VALUE', props.landValue);
  if (props.improvementValue !== undefined && props.improvementValue !== null) {
    push('IMPROVEMENT_VALUE', props.improvementValue);
  }
  if (props.landUse) push('LAND_USE', props.landUse);
  if (props.subdivision) push('SUBDIVISION', props.subdivision);
  if (props.legalDescription) push('LEGAL_DESC', props.legalDescription);
  if (props.county) push('COUNTY', props.county);
  if (props.state) push('STATE', props.state);
  if (props.dataSource) push('GIS_SOURCE', props.dataSource);

  const raw = props.rawAttributes;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      push(k, v);
    }
  }

  for (const [k, v] of Object.entries(props)) {
    if (
      k === 'rawAttributes' ||
      k === 'parcelUid' ||
      k === 'acreageSource' ||
      k === 'sourceScope' ||
      k === 'parcelId' ||
      k === 'owner' ||
      k === 'acreage' ||
      k === 'siteAddress' ||
      k === 'mailingAddress' ||
      k === 'assessedValue' ||
      k === 'landValue' ||
      k === 'improvementValue' ||
      k === 'landUse' ||
      k === 'subdivision' ||
      k === 'legalDescription' ||
      k === 'county' ||
      k === 'state' ||
      k === 'dataSource'
    ) {
      continue;
    }
    push(k, v);
  }

  return out;
}

function computePolygonCentroidAndSpan(pts: [number, number, number][]): {
  cx: number;
  cy: number;
  spanX: number;
  spanY: number;
} {
  let pMinX = Infinity;
  let pMaxX = -Infinity;
  let pMinY = Infinity;
  let pMaxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < pMinX) pMinX = x;
    if (x > pMaxX) pMaxX = x;
    if (y < pMinY) pMinY = y;
    if (y > pMaxY) pMaxY = y;
  }

  let area2 = 0;
  let cxSum = 0;
  let cySum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cxSum += (x0 + x1) * cross;
    cySum += (y0 + y1) * cross;
  }

  const bboxCx = (pMinX + pMaxX) / 2;
  const bboxCy = (pMinY + pMaxY) / 2;
  if (Math.abs(area2) < 1e-9) {
    return { cx: bboxCx, cy: bboxCy, spanX: pMaxX - pMinX, spanY: pMaxY - pMinY };
  }
  const cx = cxSum / (3 * area2);
  const cy = cySum / (3 * area2);
  // Clamp centroid inside polygon bbox in case of extreme C-shaped concavity
  const safeCx = Number.isFinite(cx) && cx >= pMinX && cx <= pMaxX ? cx : bboxCx;
  const safeCy = Number.isFinite(cy) && cy >= pMinY && cy <= pMaxY ? cy : bboxCy;
  return { cx: safeCx, cy: safeCy, spanX: pMaxX - pMinX, spanY: pMaxY - pMinY };
}

/**
 * Generates a clean, universally compliant AutoCAD R12 (AC1009) ASCII DXF.
 * Using standard POLYLINE + VERTEX + SEQEND with explicit 30 (Z) on every vertex AND
 * 30/38 (elevation) on the POLYLINE header ensures AutoCAD, Civil 3D, Carlson,
 * MicroStation, Trimble, Global Mapper, QGIS, Rhino, and LibreCAD all read exact
 * contour elevations without dropping Z values or throwing AC1015 object-table errors.
 */
export function buildDxfString(options: DxfExportOptions): string {
  const { layer, crs, linearUnit, includeLabels } = options;
  const polylineMode: DxfPolylineMode = options.polylineMode ?? '3d-polyline';
  const is3dPolyline = polylineMode === '3d-polyline';

  const project = createProjector(crs, linearUnit);
  const xyDecimals = crs.isGeographic ? 7 : 3;
  const zDecimals = 3;

  // AutoCAD DXF $INSUNITS: 6 = Meters, 21 = US Survey Feet (0 = Unitless for geographic degrees)
  const insUnits = crs.isGeographic ? 0 : linearUnit === 'us-ft' ? 21 : 6;
  const measurement = linearUnit === 'meters' ? 1 : 0;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const trackExt = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  const blockLines: string[] = [];
  const entityLines: string[] = [];
  const registeredAppIds = new Set<string>(['ACAD']);
  const labelEntries: Array<{ x: number; y: number; z: number; angleDeg: number; text: string }> = [];
  const parcelOwnerLabels: Array<{
    cx: number;
    cy: number;
    z: number;
    spanX: number;
    spanY: number;
    ownerText: string;
  }> = [];
  const deedCallLabels: Array<{
    x: number;
    y: number;
    z: number;
    angleDeg: number;
    segLen: number;
    text: string;
  }> = [];
  const deedTractLabels: Array<{
    cx: number;
    cy: number;
    z: number;
    spanX: number;
    spanY: number;
    title: string;
    acreageText: string;
  }> = [];
  let parcelBlockCounter = 0;

  const appendXdata = (target: string[], xdataPairs?: Array<[string, string]>) => {
    if (!xdataPairs || xdataPairs.length === 0) return;
    let xdataBytes = 0;
    const MAX_XDATA_BYTES = 14500;
    for (const [appId, val] of xdataPairs) {
      const entryCost = appId.length + val.length + 12;
      if (xdataBytes + entryCost > MAX_XDATA_BYTES) break;
      registeredAppIds.add(appId);
      target.push('1001', appId, '1000', val);
      xdataBytes += entryCost;
    }
  };

  const emitElevatedPolyline = (
    pts: [number, number, number][],
    headerZ: number,
    dxfLayer: string,
    closed: boolean,
    xdataPairs?: Array<[string, string]>,
    targetLines: string[] = entityLines,
    offset?: { dx: number; dy: number }
  ) => {
    if (pts.length < 2) return;
    const wrapsToStart =
      pts.length >= 4 &&
      Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-4 &&
      Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-4;
    const isClosed = closed || wrapsToStart;
    const outPts = wrapsToStart && pts.length > 2 ? pts.slice(0, -1) : pts;
    const hasVaryingZ = outPts.some((p) => Math.abs(p[2] - outPts[0][2]) > 1e-3);
    const use3d = is3dPolyline || hasVaryingZ;
    const headerZStr = fmtNum(headerZ, zDecimals);

    // Flag 70: bit 1 = closed, bit 8 = 3D polyline
    const polyFlag = (use3d ? 8 : 0) | (isClosed ? 1 : 0);
    // Vertex flag 70: bit 32 = 3D polyline vertex (0 for 2D elevated polyline vertex)
    const vertexFlag = use3d ? 32 : 0;

    targetLines.push(
      '0', 'POLYLINE',
      '8', dxfLayer,
      '66', '1',
      '10', '0.0',
      '20', '0.0',
      '30', headerZStr,
      '38', headerZStr,
      '70', String(polyFlag)
    );

    appendXdata(targetLines, xdataPairs);

    const dx = offset?.dx ?? 0;
    const dy = offset?.dy ?? 0;
    for (const [x, y, vz] of outPts) {
      trackExt(x, y, vz);
      targetLines.push(
        '0', 'VERTEX',
        '8', dxfLayer,
        '10', fmtNum(x - dx, xyDecimals),
        '20', fmtNum(y - dy, xyDecimals),
        '30', fmtNum(vz, zDecimals),
        '70', String(vertexFlag)
      );
    }

    targetLines.push('0', 'SEQEND', '8', dxfLayer);
  };

  const emitPoint = (x: number, y: number, z: number, dxfLayer: string) => {
    trackExt(x, y, z);
    entityLines.push(
      '0', 'POINT',
      '8', dxfLayer,
      '10', fmtNum(x, xyDecimals),
      '20', fmtNum(y, xyDecimals),
      '30', fmtNum(z, zDecimals)
    );
  };

  const projectCoord3d = (coord: number[], fallbackZ: number): [number, number, number] | null => {
    const [x, y] = project(coord[0], coord[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const zVal =
      coord.length >= 3 && typeof coord[2] === 'number' && Number.isFinite(coord[2])
        ? linearUnit === 'us-ft'
          ? coord[2] * US_SURVEY_FEET_PER_METER
          : coord[2]
        : fallbackZ;
    return [x, y, zVal];
  };

  for (const feature of layer.geojson.features) {
    const geom = feature.geometry;
    if (!geom) continue;
    const props = (feature.properties || {}) as Record<string, unknown>;
    const isContour = layer.kind === 'contours';
    const isDeed = layer.kind === 'deed';
    const isParcel = layer.kind === 'parcels' || props.parcelId !== undefined;
    const isIndex = Boolean(props.isIndex);
    const deedRole = isDeed ? String(props.deedRole || '') : '';
    const fallbackZ = getElevationInUnit(props, linearUnit);
    const dxfLayer = isContour
      ? isIndex
        ? 'CONTOUR_INDEX'
        : 'CONTOUR_INTERMEDIATE'
      : isDeed
      ? 'DEED_BOUNDARIES'
      : isParcel
      ? 'PARCEL_BOUNDARIES'
      : 'VECTOR_FEATURES';
    const xdataAttrs = isParcel ? collectDxfAttributes(props) : undefined;

    if (geom.type === 'Point') {
      const pt = projectCoord3d(geom.coordinates as number[], fallbackZ);
      if (pt) {
        emitPoint(pt[0], pt[1], pt[2], dxfLayer);
      }
    } else if (geom.type === 'LineString') {
      const raw = geom.coordinates as number[][];
      const projected = raw
        .map((c) => projectCoord3d(c, fallbackZ))
        .filter((p): p is [number, number, number] => p !== null);
      const headerZ = projected.length > 0 ? projected[0][2] : fallbackZ;
      emitElevatedPolyline(projected, headerZ, dxfLayer, false);

      if (includeLabels && isDeed && deedRole === 'call' && projected.length >= 2 && props.platLabel) {
        const p1 = projected[0];
        const p2 = projected[projected.length - 1];
        const dx = p2[0] - p1[0];
        const dy = p2[1] - p1[1];
        const segLen = Math.hypot(dx, dy);
        if (segLen > 1e-7) {
          let angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (angleDeg > 90) angleDeg -= 180;
          if (angleDeg < -90) angleDeg += 180;
          // AutoCAD R12 degree symbol is %%d
          const cadText = sanitizeDxfText(String(props.platLabel).replace(/°/g, '%%d'), 96);
          if (cadText) {
            deedCallLabels.push({
              x: (p1[0] + p2[0]) / 2,
              y: (p1[1] + p2[1]) / 2,
              z: headerZ,
              angleDeg,
              segLen,
              text: cadText,
            });
          }
        }
      }

      if (includeLabels && isContour && isIndex && projected.length >= 6) {
        const midIdx = Math.floor(projected.length / 2);
        const p1 = projected[midIdx - 1];
        const p2 = projected[midIdx + 1];
        let angleDeg = (Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180) / Math.PI;
        if (angleDeg > 90) angleDeg -= 180;
        if (angleDeg < -90) angleDeg += 180;
        const labelVal = Math.round(fallbackZ * 10) / 10;
        labelEntries.push({
          x: (p1[0] + p2[0]) / 2,
          y: (p1[1] + p2[1]) / 2,
          z: fallbackZ,
          angleDeg,
          text: String(labelVal),
        });
      }
    } else if (geom.type === 'MultiLineString') {
      for (const line of geom.coordinates as number[][][]) {
        const projected = line
          .map((c) => projectCoord3d(c, fallbackZ))
          .filter((p): p is [number, number, number] => p !== null);
        const headerZ = projected.length > 0 ? projected[0][2] : fallbackZ;
        emitElevatedPolyline(projected, headerZ, dxfLayer, false);
      }
    } else if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
      const polys =
        geom.type === 'Polygon'
          ? [geom.coordinates as number[][][]]
          : (geom.coordinates as number[][][][]);

      const projectedRings: Array<{ pts: [number, number, number][]; isOuter: boolean }> = [];
      let largestOuter: [number, number, number][] | null = null;
      let largestSpan = -1;

      for (const poly of polys) {
        for (let ringIdx = 0; ringIdx < poly.length; ringIdx++) {
          const ring = poly[ringIdx];
          if (!ring || ring.length < 3) continue;
          const projected = ring
            .map((c) => projectCoord3d(c, fallbackZ))
            .filter((p): p is [number, number, number] => p !== null);
          if (projected.length < 3) continue;
          const isOuter = ringIdx === 0;
          projectedRings.push({ pts: projected, isOuter });
          if (isOuter) {
            const info = computePolygonCentroidAndSpan(projected);
            const areaProxy = info.spanX * info.spanY;
            if (areaProxy > largestSpan) {
              largestSpan = areaProxy;
              largestOuter = projected;
            }
          }
        }
      }

      if (isParcel && projectedRings.length > 0 && largestOuter) {
        const { cx, cy, spanX, spanY } = computePolygonCentroidAndSpan(largestOuter);
        const insertXStr = fmtNum(cx, xyDecimals);
        const insertYStr = fmtNum(cy, xyDecimals);
        const insertX = Number(insertXStr);
        const insertY = Number(insertYStr);
        const attrs = xdataAttrs ?? [];
        const hasAttrs = attrs.length > 0;
        const blockName = `PARCEL_${++parcelBlockCounter}`;
        const attrHeight = crs.isGeographic
          ? Math.max(1e-5, Math.min(spanX, spanY) * 0.04)
          : linearUnit === 'us-ft'
          ? 5.0
          : 1.5;

        // Define a parcel BLOCK containing the closed boundary polyline(s) and invisible ATTDEFs
        // so selecting the parcel in AutoCAD / Civil 3D / Carlson / BricsCAD displays every attribute
        // directly inside the Properties palette (Ctrl+1 -> Attributes) without cluttering the drawing.
        blockLines.push(
          '0', 'BLOCK',
          '8', '0',
          '2', blockName,
          '70', hasAttrs ? '2' : '0',
          '10', '0.0',
          '20', '0.0',
          '30', '0.0',
          '3', blockName
        );

        for (const ringEntry of projectedRings) {
          emitElevatedPolyline(
            ringEntry.pts,
            ringEntry.pts[0][2],
            dxfLayer,
            true,
            ringEntry.isOuter ? attrs : undefined,
            blockLines,
            { dx: insertX, dy: insertY }
          );
        }

        for (const [tag, val] of attrs) {
          blockLines.push(
            '0', 'ATTDEF',
            '8', dxfLayer,
            '10', '0.0',
            '20', '0.0',
            '30', fmtNum(fallbackZ, zDecimals),
            '40', fmtNum(attrHeight, xyDecimals),
            '1', val,
            '7', 'STANDARD',
            '3', tag,
            '2', tag,
            '70', '1'
          );
        }

        blockLines.push('0', 'ENDBLK', '8', '0');

        // Insert the parcel block at its exact projected centroid with invisible ATTRIBs (flag 70=1)
        entityLines.push(
          '0', 'INSERT',
          '8', dxfLayer,
          ...(hasAttrs ? ['66', '1'] : []),
          '2', blockName,
          '10', insertXStr,
          '20', insertYStr,
          '30', '0.0',
          '41', '1.0',
          '42', '1.0',
          '43', '1.0',
          '50', '0.0'
        );
        appendXdata(entityLines, attrs);

        if (hasAttrs) {
          for (const [tag, val] of attrs) {
            entityLines.push(
              '0', 'ATTRIB',
              '8', dxfLayer,
              '10', insertXStr,
              '20', insertYStr,
              '30', fmtNum(fallbackZ, zDecimals),
              '40', fmtNum(attrHeight, xyDecimals),
              '1', val,
              '7', 'STANDARD',
              '2', tag,
              '70', '1'
            );
          }
          entityLines.push('0', 'SEQEND', '8', dxfLayer);
        }

        if (includeLabels) {
          const ownerStr = sanitizeDxfText(props.owner, 96);
          if (ownerStr && ownerStr !== 'Not Listed in Public GIS') {
            parcelOwnerLabels.push({
              cx,
              cy,
              z: fallbackZ,
              spanX,
              spanY,
              ownerText: ownerStr,
            });
          }
        }
      } else {
        for (const ringEntry of projectedRings) {
          emitElevatedPolyline(ringEntry.pts, ringEntry.pts[0][2], dxfLayer, true);
        }
        if (includeLabels && isDeed && deedRole === 'boundary' && largestOuter) {
          const { cx, cy, spanX, spanY } = computePolygonCentroidAndSpan(largestOuter);
          const titleStr = sanitizeDxfText(props.tractName || props.name || layer.name, 96);
          const acNum = Number(props.acreage);
          const acStr = Number.isFinite(acNum) && acNum > 0 ? `${acNum.toFixed(2)} Acres` : '';
          if (titleStr) {
            deedTractLabels.push({
              cx,
              cy,
              z: fallbackZ,
              spanX,
              spanY,
              title: titleStr,
              acreageText: acStr,
            });
          }
        }
      }
    }
  }

  // Emit nicely spaced contour elevation TEXT labels on CONTOUR_LABELS
  if (includeLabels && labelEntries.length > 0 && Number.isFinite(minX)) {
    const span = Math.max(maxX - minX, maxY - minY, 1);
    const textHeight =
      options.labelHeight && options.labelHeight > 0
        ? options.labelHeight
        : crs.isGeographic
        ? span * 0.006
        : Math.max(linearUnit === 'us-ft' ? 4 : 1.2, span * 0.007);
    const minDist = textHeight * 9;
    const placed: Array<{ x: number; y: number }> = [];

    for (const lbl of labelEntries) {
      if (placed.some((p) => Math.hypot(p.x - lbl.x, p.y - lbl.y) < minDist)) continue;
      placed.push({ x: lbl.x, y: lbl.y });
      entityLines.push(
        '0', 'TEXT',
        '8', 'CONTOUR_LABELS',
        '10', fmtNum(lbl.x, xyDecimals),
        '20', fmtNum(lbl.y, xyDecimals),
        '30', fmtNum(lbl.z, zDecimals),
        '40', fmtNum(textHeight, xyDecimals),
        '1', lbl.text,
        '50', fmtNum(lbl.angleDeg, 2),
        '72', '1',
        '73', '2',
        '11', fmtNum(lbl.x, xyDecimals),
        '21', fmtNum(lbl.y, xyDecimals),
        '31', fmtNum(lbl.z, zDecimals)
      );
    }
  }

  // Emit a single TEXT object per parcel exclusively for the Owner attribute (on PARCEL_LABELS)
  if (includeLabels && parcelOwnerLabels.length > 0 && Number.isFinite(minX)) {
    const globalSpan = Math.max(maxX - minX, maxY - minY, 1);
    for (const blk of parcelOwnerLabels) {
      const localSpan = Math.max(Math.min(blk.spanX, blk.spanY), globalSpan * 0.02);
      const baseH = crs.isGeographic
        ? Math.min(globalSpan * 0.006, localSpan * 0.065)
        : Math.max(
            linearUnit === 'us-ft' ? 2.5 : 0.8,
            Math.min(localSpan * 0.065, globalSpan * 0.012)
          );
      entityLines.push(
        '0', 'TEXT',
        '8', 'PARCEL_LABELS',
        '10', fmtNum(blk.cx, xyDecimals),
        '20', fmtNum(blk.cy, xyDecimals),
        '30', fmtNum(blk.z, zDecimals),
        '40', fmtNum(baseH, xyDecimals),
        '1', blk.ownerText,
        '50', '0.0',
        '72', '1',
        '73', '2',
        '11', fmtNum(blk.cx, xyDecimals),
        '21', fmtNum(blk.cy, xyDecimals),
        '31', fmtNum(blk.z, zDecimals)
      );
    }
  }

  // Emit rotated bearing & distance call TEXT labels on DEED_LABELS
  if (includeLabels && deedCallLabels.length > 0 && Number.isFinite(minX)) {
    const globalSpan = Math.max(maxX - minX, maxY - minY, 1);
    const defaultH =
      options.labelHeight && options.labelHeight > 0
        ? options.labelHeight
        : crs.isGeographic
        ? globalSpan * 0.009
        : Math.max(linearUnit === 'us-ft' ? 4 : 1.2, Math.min(globalSpan * 0.015, linearUnit === 'us-ft' ? 28 : 8.5));

    for (const lbl of deedCallLabels) {
      const h = Math.min(defaultH, Math.max(defaultH * 0.45, lbl.segLen * 0.075));
      const rad = (lbl.angleDeg * Math.PI) / 180;
      // Slight perpendicular offset so text sits cleanly above the line
      const offX = -Math.sin(rad) * (h * 0.9);
      const offY = Math.cos(rad) * (h * 0.9);
      const lx = lbl.x + offX;
      const ly = lbl.y + offY;
      entityLines.push(
        '0', 'TEXT',
        '8', 'DEED_LABELS',
        '10', fmtNum(lx, xyDecimals),
        '20', fmtNum(ly, xyDecimals),
        '30', fmtNum(lbl.z, zDecimals),
        '40', fmtNum(h, xyDecimals),
        '1', lbl.text,
        '50', fmtNum(lbl.angleDeg, 2),
        '72', '1',
        '73', '2',
        '11', fmtNum(lx, xyDecimals),
        '21', fmtNum(ly, xyDecimals),
        '31', fmtNum(lbl.z, zDecimals)
      );
    }
  }

  // Emit tract name & acreage TEXT labels at centroid on DEED_LABELS
  if (includeLabels && deedTractLabels.length > 0 && Number.isFinite(minX)) {
    const globalSpan = Math.max(maxX - minX, maxY - minY, 1);
    for (const tr of deedTractLabels) {
      const localSpan = Math.max(Math.min(tr.spanX, tr.spanY), globalSpan * 0.05);
      const baseH = crs.isGeographic
        ? Math.min(globalSpan * 0.014, localSpan * 0.075)
        : Math.max(
            linearUnit === 'us-ft' ? 5 : 1.5,
            Math.min(localSpan * 0.075, globalSpan * 0.022)
          );
      const titleY = tr.acreageText ? tr.cy + baseH * 0.75 : tr.cy;
      entityLines.push(
        '0', 'TEXT',
        '8', 'DEED_LABELS',
        '10', fmtNum(tr.cx, xyDecimals),
        '20', fmtNum(titleY, xyDecimals),
        '30', fmtNum(tr.z, zDecimals),
        '40', fmtNum(baseH, xyDecimals),
        '1', tr.title,
        '50', '0.0',
        '72', '1',
        '73', '2',
        '11', fmtNum(tr.cx, xyDecimals),
        '21', fmtNum(titleY, xyDecimals),
        '31', fmtNum(tr.z, zDecimals)
      );
      if (tr.acreageText) {
        const subY = tr.cy - baseH * 0.75;
        entityLines.push(
          '0', 'TEXT',
          '8', 'DEED_LABELS',
          '10', fmtNum(tr.cx, xyDecimals),
          '20', fmtNum(subY, xyDecimals),
          '30', fmtNum(tr.z, zDecimals),
          '40', fmtNum(baseH * 0.85, xyDecimals),
          '1', tr.acreageText,
          '50', '0.0',
          '72', '1',
          '73', '2',
          '11', fmtNum(tr.cx, xyDecimals),
          '21', fmtNum(subY, xyDecimals),
          '31', fmtNum(tr.z, zDecimals)
        );
      }
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 100;
    minY = 0;
    maxY = 100;
    minZ = 0;
    maxZ = 0;
  }

  const headerAndTables: string[] = [
    '999',
    `TopoPress DXF Export | CRS: ${crs.code} ${crs.name} | Units: ${
      crs.isGeographic ? 'Decimal Degrees' : linearUnit === 'us-ft' ? 'US Survey Feet' : 'Meters'
    } | Mode: ${polylineMode}`,
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$INSUNITS', '70', String(insUnits),
    '9', '$MEASUREMENT', '70', String(measurement),
    '9', '$EXTMIN', '10', fmtNum(minX, xyDecimals), '20', fmtNum(minY, xyDecimals), '30', fmtNum(minZ, zDecimals),
    '9', '$EXTMAX', '10', fmtNum(maxX, xyDecimals), '20', fmtNum(maxY, xyDecimals), '30', fmtNum(maxZ, zDecimals),
    '9', '$LIMMIN', '10', fmtNum(minX, xyDecimals), '20', fmtNum(minY, xyDecimals),
    '9', '$LIMMAX', '10', fmtNum(maxX, xyDecimals), '20', fmtNum(maxY, xyDecimals),
    '0', 'ENDSEC',

    '0', 'SECTION',
    '2', 'TABLES',

    '0', 'TABLE',
    '2', 'LTYPE',
    '70', '1',
    '0', 'LTYPE',
    '2', 'CONTINUOUS',
    '70', '0',
    '3', 'Solid line',
    '72', '65',
    '73', '0',
    '40', '0.0',
    '0', 'ENDTAB',

    '0', 'TABLE',
    '2', 'LAYER',
    '70', '9',
    ...buildR12Layer('0', 7),
    ...buildR12Layer('CONTOUR_INDEX', 34),
    ...buildR12Layer('CONTOUR_INTERMEDIATE', 42),
    ...buildR12Layer('CONTOUR_LABELS', 34),
    ...buildR12Layer('VECTOR_FEATURES', 5),
    ...buildR12Layer('PARCEL_BOUNDARIES', 5),
    ...buildR12Layer('PARCEL_LABELS', 7),
    ...buildR12Layer('DEED_BOUNDARIES', 1),
    ...buildR12Layer('DEED_LABELS', 7),
    '0', 'ENDTAB',

    '0', 'TABLE',
    '2', 'STYLE',
    '70', '1',
    '0', 'STYLE',
    '2', 'STANDARD',
    '70', '0',
    '40', '0.0',
    '41', '1.0',
    '50', '0.0',
    '71', '0',
    '42', '2.5',
    '3', 'txt',
    '4', '',
    '0', 'ENDTAB',

    '0', 'TABLE',
    '2', 'APPID',
    '70', String(registeredAppIds.size),
    ...Array.from(registeredAppIds).flatMap((appId) => ['0', 'APPID', '2', appId, '70', '0']),
    '0', 'ENDTAB',

    '0', 'ENDSEC',

    '0', 'SECTION',
    '2', 'BLOCKS',
    ...blockLines,
    '0', 'ENDSEC',

    '0', 'SECTION',
    '2', 'ENTITIES',
  ];

  return [...headerAndTables, ...entityLines, '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');
}

function buildR12Layer(name: string, aciColor: number): string[] {
  return [
    '0', 'LAYER',
    '2', name,
    '70', '0',
    '62', String(aciColor),
    '6', 'CONTINUOUS',
  ];
}

export function exportLayerToDxf(options: DxfExportOptions): void {
  const dxfContent = buildDxfString(options);
  const slug =
    options.layer.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 42) || 'contours';
  const epsgSlug = options.crs.code.replace(':', '_').toLowerCase();
  const unitSlug = options.crs.isGeographic
    ? 'deg'
    : options.linearUnit === 'us-ft'
    ? 'ftUS'
    : 'm';
  const blob = new Blob([dxfContent], { type: 'application/dxf' });
  triggerFileDownload(blob, `${slug}_${epsgSlug}_${unitSlug}.dxf`);
}
