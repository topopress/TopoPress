import type {
  BoundingBox,
  GeoJsonFeature,
  GeoJsonFeatureCollection,
  VectorLayer,
} from '../types/map';

export interface VectorFeatureStylePatch {
  visible?: boolean;
  color?: string;
  weight?: number;
  opacity?: number;
  showLabel?: boolean;
  labelText?: string;
}

const OVERRIDE_KEYS = [
  '_visible',
  '_color',
  '_weight',
  '_opacity',
  '_showLabel',
  '_labelText',
] as const;

export function getFeatureStyleOverride(feature: GeoJsonFeature): VectorFeatureStylePatch {
  const props = (feature.properties || {}) as Record<string, unknown>;
  const out: VectorFeatureStylePatch = {};
  if (typeof props._visible === 'boolean') out.visible = props._visible;
  if (typeof props._color === 'string' && props._color.trim()) out.color = props._color;
  if (typeof props._weight === 'number' && Number.isFinite(props._weight)) out.weight = props._weight;
  if (typeof props._opacity === 'number' && Number.isFinite(props._opacity)) out.opacity = props._opacity;
  if (typeof props._showLabel === 'boolean') out.showLabel = props._showLabel;
  if (typeof props._labelText === 'string') out.labelText = props._labelText;
  return out;
}

export function hasFeatureStyleOverride(feature: GeoJsonFeature): boolean {
  const props = (feature.properties || {}) as Record<string, unknown>;
  return OVERRIDE_KEYS.some((k) => props[k] !== undefined);
}

export function applyFeatureStylePatch(
  feature: GeoJsonFeature,
  patch: VectorFeatureStylePatch | null
): GeoJsonFeature {
  const nextProps: Record<string, unknown> = { ...(feature.properties || {}) };
  if (patch === null) {
    for (const key of OVERRIDE_KEYS) {
      delete nextProps[key];
    }
    return { ...feature, properties: nextProps };
  }

  if (patch.visible !== undefined) nextProps._visible = patch.visible;
  if (patch.color !== undefined) nextProps._color = patch.color;
  if (patch.weight !== undefined) nextProps._weight = patch.weight;
  if (patch.opacity !== undefined) nextProps._opacity = patch.opacity;
  if (patch.showLabel !== undefined) nextProps._showLabel = patch.showLabel;
  if (patch.labelText !== undefined) {
    if (patch.labelText.trim() === '') delete nextProps._labelText;
    else nextProps._labelText = patch.labelText;
  }

  return { ...feature, properties: nextProps };
}

export function isFeatureVisible(feature: GeoJsonFeature): boolean {
  const props = (feature.properties || {}) as Record<string, unknown>;
  return props._visible !== false;
}

export function getEffectiveFeatureColor(layer: VectorLayer, feature: GeoJsonFeature): string {
  const props = (feature.properties || {}) as Record<string, unknown>;
  return typeof props._color === 'string' && props._color.trim() ? props._color : layer.color;
}

export function getEffectiveFeatureWeight(layer: VectorLayer, feature: GeoJsonFeature): number {
  const props = (feature.properties || {}) as Record<string, unknown>;
  return typeof props._weight === 'number' && Number.isFinite(props._weight)
    ? props._weight
    : layer.weight;
}

export function getEffectiveFeatureOpacity(layer: VectorLayer, feature: GeoJsonFeature): number {
  const props = (feature.properties || {}) as Record<string, unknown>;
  return typeof props._opacity === 'number' && Number.isFinite(props._opacity)
    ? props._opacity
    : layer.opacity;
}

export function isFeatureLabelEnabled(layer: VectorLayer, feature: GeoJsonFeature): boolean {
  const props = (feature.properties || {}) as Record<string, unknown>;
  if (typeof props._showLabel === 'boolean') return props._showLabel;

  if (layer.kind === 'parcels') {
    return layer.showLabels !== false;
  }
  if (layer.kind === 'contours') {
    return layer.showLabels !== false && Boolean(props.isIndex);
  }
  if (layer.kind === 'deed') {
    const role = String(props.deedRole || '');
    const tract = layer.meta?.deedTract;
    if (role === 'call') return tract ? tract.showCallLabels !== false : layer.showLabels !== false;
    if (role === 'boundary') return tract ? tract.showTractLabel !== false : layer.showLabels !== false;
    return false;
  }
  return layer.showLabels === true;
}

export function getFeatureGeometryKind(feature: GeoJsonFeature): 'point' | 'line' | 'polygon' {
  const t = feature.geometry?.type;
  if (t === 'Point' || t === 'MultiPoint') return 'point';
  if (t === 'LineString' || t === 'MultiLineString') return 'line';
  return 'polygon';
}

export function getFeatureDisplayTitle(
  layer: VectorLayer,
  feature: GeoJsonFeature,
  index: number
): string {
  const props = (feature.properties || {}) as Record<string, unknown>;
  if (typeof props._labelText === 'string' && props._labelText.trim()) {
    return props._labelText.trim();
  }

  if (layer.kind === 'parcels') {
    const owner = typeof props.owner === 'string' ? props.owner.trim() : '';
    const parcelId =
      props.parcelId !== undefined && props.parcelId !== null ? String(props.parcelId).trim() : '';
    const acresNum =
      typeof props.acreage === 'number'
        ? props.acreage
        : props.acreage !== undefined && props.acreage !== null && props.acreage !== ''
        ? Number(props.acreage)
        : NaN;
    const base =
      owner && owner !== 'Not Listed in Public GIS'
        ? owner
        : parcelId
        ? `Parcel ${parcelId}`
        : `Parcel ${index + 1}`;
    return Number.isFinite(acresNum) ? `${base} (${acresNum.toFixed(2)} ac)` : base;
  }

  if (layer.kind === 'contours') {
    if (props.elevation !== undefined) {
      return `${props.elevation} ${props.units || layer.meta?.units || 'ft'}${
        props.isIndex ? ' · Index' : ''
      }`;
    }
    return `Contour ${index + 1}`;
  }

  if (layer.kind === 'deed') {
    const role = String(props.deedRole || '');
    if (role === 'call') {
      const lineName = typeof props.lineName === 'string' ? props.lineName : `L${props.callNumber ?? index + 1}`;
      const bearing = typeof props.bearingFormatted === 'string' ? props.bearingFormatted : '';
      return bearing ? `${lineName} · ${bearing}` : String(props.platLabel || lineName);
    }
    if (role === 'boundary') return `${String(props.name || layer.name)} (Polygon)`;
    if (role === 'traverse') return `${String(props.name || layer.name)} (Traverse)`;
    if (role === 'closing-tie') return 'Closing Tie';
    if (role === 'pob') return 'POB Monument';
  }

  for (const key of ['name', 'Name', 'title', 'Title', 'label', 'Label', 'id']) {
    const val = props[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }

  const kind = getFeatureGeometryKind(feature);
  const kindWord = kind === 'point' ? 'Point' : kind === 'line' ? 'Line' : 'Polygon';
  return `${kindWord} ${index + 1}`;
}

export function getFeatureCustomLabelText(
  layer: VectorLayer,
  feature: GeoJsonFeature,
  index: number
): string {
  const props = (feature.properties || {}) as Record<string, unknown>;
  if (typeof props._labelText === 'string' && props._labelText.trim()) {
    return props._labelText.trim();
  }
  for (const key of ['name', 'Name', 'title', 'Title', 'label', 'Label']) {
    const val = props[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return getFeatureDisplayTitle(layer, feature, index);
}

export function getFeatureBounds(feature: GeoJsonFeature): BoundingBox | null {
  if (!feature.geometry) return null;
  let north = -Infinity;
  let south = Infinity;
  let east = -Infinity;
  let west = Infinity;

  const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lng = coords[0];
      const lat = coords[1];
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        if (lat > north) north = lat;
        if (lat < south) south = lat;
        if (lng > east) east = lng;
        if (lng < west) west = lng;
      }
      return;
    }
    for (const c of coords) visit(c);
  };

  visit(feature.geometry.coordinates);
  if (!Number.isFinite(north)) return null;
  // Pad single points slightly so zoomToBounds works nicely
  if (north === south && east === west) {
    return {
      north: north + 0.001,
      south: south - 0.001,
      east: east + 0.0012,
      west: west - 0.0012,
    };
  }
  return { north, south, east, west };
}

function lineMidpoint(coords: number[][]): { lat: number; lng: number } | null {
  if (coords.length === 0) return null;
  if (coords.length === 1) return { lng: coords[0][0], lat: coords[0][1] };

  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < coords.length; i++) {
    const d = Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
    segLens.push(d);
    total += d;
  }
  if (total <= 1e-12) {
    return { lng: coords[0][0], lat: coords[0][1] };
  }
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    if (acc + segLens[i] >= half) {
      const t = segLens[i] > 1e-12 ? (half - acc) / segLens[i] : 0;
      const a = coords[i];
      const b = coords[i + 1];
      return {
        lng: a[0] + (b[0] - a[0]) * t,
        lat: a[1] + (b[1] - a[1]) * t,
      };
    }
    acc += segLens[i];
  }
  const last = coords[coords.length - 1];
  return { lng: last[0], lat: last[1] };
}

export function getFeatureLabelAnchor(feature: GeoJsonFeature): { lat: number; lng: number } | null {
  const geom = feature.geometry;
  if (!geom) return null;

  if (geom.type === 'Point') {
    const pt = geom.coordinates as number[];
    if (pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      return { lng: pt[0], lat: pt[1] };
    }
    return null;
  }

  if (geom.type === 'MultiPoint') {
    const pts = geom.coordinates as number[][];
    if (pts.length > 0 && pts[0].length >= 2) {
      return { lng: pts[0][0], lat: pts[0][1] };
    }
    return null;
  }

  if (geom.type === 'LineString') {
    return lineMidpoint(geom.coordinates as number[][]);
  }

  if (geom.type === 'MultiLineString') {
    const lines = geom.coordinates as number[][][];
    let longest: number[][] = [];
    let bestLen = -1;
    for (const line of lines) {
      let len = 0;
      for (let i = 1; i < line.length; i++) {
        len += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      }
      if (len > bestLen) {
        bestLen = len;
        longest = line;
      }
    }
    return lineMidpoint(longest);
  }

  if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
    const rings =
      geom.type === 'Polygon'
        ? [((geom.coordinates as number[][][])[0] || [])]
        : (geom.coordinates as number[][][][]).map((p) => p[0] || []);
    let bestRing: number[][] = [];
    for (const r of rings) {
      if (r.length > bestRing.length) bestRing = r;
    }
    if (bestRing.length === 0) return null;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const pt of bestRing) {
      if (pt[1] < minLat) minLat = pt[1];
      if (pt[1] > maxLat) maxLat = pt[1];
      if (pt[0] < minLng) minLng = pt[0];
      if (pt[0] > maxLng) maxLng = pt[0];
    }
    if (!Number.isFinite(minLat)) return null;
    return { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 };
  }

  return null;
}

function getDeedFeatureStableKey(feature: GeoJsonFeature): string | null {
  const props = (feature.properties || {}) as Record<string, unknown>;
  const role = typeof props.deedRole === 'string' ? props.deedRole : '';
  if (!role) return null;
  if (role === 'call') {
    if (typeof props.callId === 'string' && props.callId) return `call:${props.callId}`;
    if (props.callNumber !== undefined) return `callNum:${props.callNumber}`;
  }
  return `role:${role}`;
}

export function preserveDeedFeatureOverrides(
  oldGeoJson: GeoJsonFeatureCollection | undefined,
  nextGeoJson: GeoJsonFeatureCollection
): GeoJsonFeatureCollection {
  if (!oldGeoJson || oldGeoJson.features.length === 0) return nextGeoJson;
  const overrideMap = new Map<string, VectorFeatureStylePatch>();
  for (const feat of oldGeoJson.features) {
    if (!hasFeatureStyleOverride(feat)) continue;
    const key = getDeedFeatureStableKey(feat);
    if (key) overrideMap.set(key, getFeatureStyleOverride(feat));
  }
  if (overrideMap.size === 0) return nextGeoJson;

  return {
    ...nextGeoJson,
    features: nextGeoJson.features.map((feat) => {
      const key = getDeedFeatureStableKey(feat);
      if (!key) return feat;
      const patch = overrideMap.get(key);
      return patch ? applyFeatureStylePatch(feat, patch) : feat;
    }),
  };
}
