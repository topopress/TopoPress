import type { BaseLayerSource, BoundingBox, GeoJsonFeatureCollection, PrintLayoutConfig } from '../types/map';
import { PAPER_PRESETS } from '../types/map';

const EARTH_CIRCUMFERENCE_M = 40075016.68557849;
const INCH_TO_METERS = 0.0254;
const MM_TO_INCHES = 1 / 25.4;

export function buildProxyTileUrl(layer: BaseLayerSource, z: number, x: number, y: number): string {
  if (layer.isCustom && layer.customTemplate) {
    const params = new URLSearchParams({
      template: layer.customTemplate,
      z: String(z),
      x: String(x),
      y: String(y),
    });
    return `/api/tiles/custom?${params.toString()}`;
  }
  return `/api/tiles/${encodeURIComponent(layer.id)}/${z}/${x}/${y}?v=2`;
}

export function buildLeafletTileTemplate(layer: BaseLayerSource): string {
  if (layer.isCustom && layer.customTemplate) {
    return `/api/tiles/custom?template=${encodeURIComponent(layer.customTemplate)}&z={z}&x={x}&y={y}`;
  }
  return `/api/tiles/${encodeURIComponent(layer.id)}/{z}/{x}/{y}?v=2`;
}

export function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export function lngLatToTileFloat(lng: number, lat: number, z: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

export function tileToBounds(x: number, y: number, z: number): BoundingBox {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const northRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const southRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  return {
    north: (northRad * 180) / Math.PI,
    south: (southRad * 180) / Math.PI,
    east,
    west,
  };
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export function enumerateTilesForBbox(
  bbox: BoundingBox,
  minZoom: number,
  maxZoom: number,
  maxLimit = 50000
): { tiles: TileCoord[]; totalCount: number } {
  let totalCount = 0;
  const tiles: TileCoord[] = [];
  const lo = Math.max(0, Math.min(minZoom, maxZoom));
  const hi = Math.min(20, Math.max(minZoom, maxZoom));

  for (let z = lo; z <= hi; z++) {
    const nw = lngLatToTile(bbox.west, bbox.north, z);
    const se = lngLatToTile(bbox.east, bbox.south, z);
    const xCount = se.x - nw.x + 1;
    const yCount = se.y - nw.y + 1;
    totalCount += xCount * yCount;
    if (tiles.length < maxLimit) {
      for (let y = nw.y; y <= se.y; y++) {
        for (let x = nw.x; x <= se.x; x++) {
          if (tiles.length >= maxLimit) break;
          tiles.push({ z, x, y });
        }
      }
    }
  }
  return { tiles, totalCount };
}

export function calculateAreaSqKm(bbox: BoundingBox): number {
  const midLatRad = (((bbox.north + bbox.south) / 2) * Math.PI) / 180;
  const heightKm = Math.abs(bbox.north - bbox.south) * 111.13292;
  const widthKm = Math.abs(bbox.east - bbox.west) * 111.31949 * Math.cos(midLatRad);
  return Math.max(0, widthKm * heightKm);
}

export function getPaperDimensionsIn(config: PrintLayoutConfig): {
  paperWidthIn: number;
  paperHeightIn: number;
  mapWidthIn: number;
  mapHeightIn: number;
  headerIn: number;
  footerIn: number;
} {
  let rawW: number;
  let rawH: number;
  if (config.paperSize === 'custom') {
    rawW = config.customUnits === 'mm' ? config.customWidth * MM_TO_INCHES : config.customWidth;
    rawH = config.customUnits === 'mm' ? config.customHeight * MM_TO_INCHES : config.customHeight;
  } else {
    const preset = PAPER_PRESETS.find((p) => p.id === config.paperSize) ?? PAPER_PRESETS[0];
    rawW = preset.widthIn;
    rawH = preset.heightIn;
  }

  rawW = Math.max(3, Math.min(48, rawW || 8.5));
  rawH = Math.max(3, Math.min(48, rawH || 11));

  const paperWidthIn = config.orientation === 'landscape' ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
  const paperHeightIn = config.orientation === 'landscape' ? Math.min(rawW, rawH) : Math.max(rawW, rawH);

  const margin = Math.max(0.25, Math.min(2, config.marginIn));
  const hasHeaderLogo = Boolean(config.showLogo && config.logoDataUrl && config.logoPosition !== 'map-corner');
  const hasHeaderText = Boolean(
    config.title.trim() ||
      config.subtitle.trim() ||
      config.marginaliaPosition === 'header-right'
  );
  const headerIn = hasHeaderLogo ? 0.74 : hasHeaderText ? 0.64 : 0.18;
  const footerIn = 0.86;

  const mapWidthIn = Math.max(1.5, paperWidthIn - margin * 2);
  const mapHeightIn = Math.max(1.5, paperHeightIn - margin * 2 - headerIn - footerIn);

  return {
    paperWidthIn,
    paperHeightIn,
    mapWidthIn,
    mapHeightIn,
    headerIn,
    footerIn,
  };
}

/**
 * Computes the exact geographic bounding box covered by the print layout's map viewport
 * at the configured representative fraction (1 : scaleDenominator) centered at config.center.
 */
export function computePrintFrameBounds(config: PrintLayoutConfig): BoundingBox {
  const { mapWidthIn, mapHeightIn } = getPaperDimensionsIn(config);
  const scale = Math.max(500, Math.min(2000000, config.scaleDenominator));

  const groundWidthM = mapWidthIn * INCH_TO_METERS * scale;
  const groundHeightM = mapHeightIn * INCH_TO_METERS * scale;

  const latRad = (config.center.lat * Math.PI) / 180;
  const metersPerDegLat = 111132.92 - 559.82 * Math.cos(2 * latRad);
  const metersPerDegLng = Math.max(1000, 111319.49 * Math.cos(latRad));

  const halfLat = groundHeightM / 2 / metersPerDegLat;
  const halfLng = groundWidthM / 2 / metersPerDegLng;

  return {
    north: Math.min(84.5, config.center.lat + halfLat),
    south: Math.max(-84.5, config.center.lat - halfLat),
    east: Math.min(179.99, config.center.lng + halfLng),
    west: Math.max(-179.99, config.center.lng - halfLng),
  };
}

/**
 * Computes the exact representative fraction scale needed to fit a bounding box cleanly inside the print frame.
 */
export function fitScaleToBounds(config: PrintLayoutConfig, bbox: BoundingBox): number {
  const { mapWidthIn, mapHeightIn } = getPaperDimensionsIn(config);
  const midLat = (bbox.north + bbox.south) / 2;
  const latRad = (midLat * Math.PI) / 180;
  const groundWidthM = Math.abs(bbox.east - bbox.west) * 111319.49 * Math.cos(latRad);
  const groundHeightM = Math.abs(bbox.north - bbox.south) * 111132.92;

  const scaleW = groundWidthM / (mapWidthIn * INCH_TO_METERS);
  const scaleH = groundHeightM / (mapHeightIn * INCH_TO_METERS);
  const rawScale = Math.max(scaleW, scaleH);
  // Round to a neat cartographic denominator
  if (rawScale < 5000) return Math.max(1000, Math.ceil(rawScale / 250) * 250);
  if (rawScale < 25000) return Math.ceil(rawScale / 500) * 500;
  return Math.ceil(rawScale / 1000) * 1000;
}

/**
 * Approximate representative fraction scale at a given map zoom and latitude (assuming 96 CSS DPI).
 */
export function zoomToApproxScale(zoom: number, lat: number): number {
  const metersPerPixel =
    (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** zoom);
  return Math.round(metersPerPixel / (INCH_TO_METERS / 96));
}

export function pickOptimalPrintZoom(
  bounds: BoundingBox,
  pixelWidth: number,
  maxLayerZoom: number
): number {
  const midLat = (bounds.north + bounds.south) / 2;
  const spanLng = Math.max(1e-5, bounds.east - bounds.west);
  const metersWidth = spanLng * 111319.49 * Math.cos((midLat * Math.PI) / 180);
  const desiredMetersPerPx = metersWidth / Math.max(256, pixelWidth);
  const rawZ = Math.log2(
    (EARTH_CIRCUMFERENCE_M * Math.cos((midLat * Math.PI) / 180)) / (256 * desiredMetersPerPx)
  );
  // Cap zoom slightly so print tile downloads stay fast (< ~180 tiles)
  let z = Math.max(1, Math.min(maxLayerZoom, Math.round(rawZ)));
  while (z > 4) {
    const { totalCount } = enumerateTilesForBbox(bounds, z, z, 1);
    if (totalCount <= 196) break;
    z -= 1;
  }
  return z;
}

export function formatCoord(val: number, axis: 'lat' | 'lng'): string {
  const abs = Math.abs(val).toFixed(4);
  const dir = axis === 'lat' ? (val >= 0 ? 'N' : 'S') : val >= 0 ? 'E' : 'W';
  return `${abs}° ${dir}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function computeGeoJsonBounds(fc: GeoJsonFeatureCollection): BoundingBox | null {
  let north = -Infinity;
  let south = Infinity;
  let east = -Infinity;
  let west = Infinity;

  const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const [lng, lat] = coords as [number, number];
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        if (lat > north) north = lat;
        if (lat < south) south = lat;
        if (lng > east) east = lng;
        if (lng < west) west = lng;
      }
      return;
    }
    for (const item of coords) {
      visit(item);
    }
  };

  for (const f of fc.features) {
    if (f.geometry) visit(f.geometry.coordinates);
  }

  if (!Number.isFinite(north)) return null;
  return { north, south, east, west };
}

export function pickScaleBarLength(groundMetersMax: number): {
  meters: number;
  label: string;
} {
  const candidates = [
    10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000,
    250000,
  ];
  let chosen = candidates[0];
  for (const c of candidates) {
    if (c <= groundMetersMax) chosen = c;
  }
  const label = chosen >= 1000 ? `${chosen / 1000} km` : `${chosen} m`;
  return { meters: chosen, label };
}

export function pickImperialScaleBarLength(groundMetersMax: number): {
  meters: number;
  label: string;
} {
  const FT_TO_M = 0.3048;
  const MI_TO_M = 1609.344;
  const candidates: Array<{ meters: number; label: string }> = [
    { meters: 50 * FT_TO_M, label: '50 ft' },
    { meters: 100 * FT_TO_M, label: '100 ft' },
    { meters: 250 * FT_TO_M, label: '250 ft' },
    { meters: 500 * FT_TO_M, label: '500 ft' },
    { meters: 1000 * FT_TO_M, label: '1,000 ft' },
    { meters: 2000 * FT_TO_M, label: '2,000 ft' },
    { meters: 0.5 * MI_TO_M, label: '0.5 mi' },
    { meters: 1 * MI_TO_M, label: '1 mi' },
    { meters: 2 * MI_TO_M, label: '2 mi' },
    { meters: 5 * MI_TO_M, label: '5 mi' },
    { meters: 10 * MI_TO_M, label: '10 mi' },
    { meters: 25 * MI_TO_M, label: '25 mi' },
    { meters: 50 * MI_TO_M, label: '50 mi' },
  ];
  let chosen = candidates[0];
  for (const c of candidates) {
    if (c.meters <= groundMetersMax) chosen = c;
  }
  return chosen;
}

export function isVectorLayerOnPrint(
  layer: { id: string; visible: boolean },
  config: PrintLayoutConfig
): boolean {
  const override = config.printLayerVisibility?.[layer.id];
  return override !== undefined ? override : layer.visible;
}

export function isVectorLayerInLegend(
  layer: { id: string; visible: boolean },
  config: PrintLayoutConfig
): boolean {
  const override = config.legendLayerVisibility?.[layer.id];
  if (override !== undefined) return override;
  return isVectorLayerOnPrint(layer, config);
}
