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

  const entityLines: string[] = [];
  const labelEntries: Array<{ x: number; y: number; z: number; angleDeg: number; text: string }> = [];

  const emitElevatedPolyline = (
    pts: [number, number, number][],
    headerZ: number,
    dxfLayer: string,
    closed: boolean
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

    entityLines.push(
      '0', 'POLYLINE',
      '8', dxfLayer,
      '66', '1',
      '10', '0.0',
      '20', '0.0',
      '30', headerZStr,
      '38', headerZStr,
      '70', String(polyFlag)
    );

    for (const [x, y, vz] of outPts) {
      trackExt(x, y, vz);
      entityLines.push(
        '0', 'VERTEX',
        '8', dxfLayer,
        '10', fmtNum(x, xyDecimals),
        '20', fmtNum(y, xyDecimals),
        '30', fmtNum(vz, zDecimals),
        '70', String(vertexFlag)
      );
    }

    entityLines.push('0', 'SEQEND', '8', dxfLayer);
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
    const isIndex = Boolean(props.isIndex);
    const fallbackZ = getElevationInUnit(props, linearUnit);
    const dxfLayer = isContour
      ? isIndex
        ? 'CONTOUR_INDEX'
        : 'CONTOUR_INTERMEDIATE'
      : 'VECTOR_FEATURES';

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
      for (const poly of polys) {
        const outer = poly[0];
        if (!outer) continue;
        const projected = outer
          .map((c) => projectCoord3d(c, fallbackZ))
          .filter((p): p is [number, number, number] => p !== null);
        const headerZ = projected.length > 0 ? projected[0][2] : fallbackZ;
        emitElevatedPolyline(projected, headerZ, dxfLayer, true);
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
    '70', '5',
    ...buildR12Layer('0', 7),
    ...buildR12Layer('CONTOUR_INDEX', 34),
    ...buildR12Layer('CONTOUR_INTERMEDIATE', 42),
    ...buildR12Layer('CONTOUR_LABELS', 34),
    ...buildR12Layer('VECTOR_FEATURES', 5),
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
