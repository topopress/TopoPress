import L from 'leaflet';
import {
  Check,
  Compass,
  Frame,
  MapPin,
  Minus,
  MousePointer2,
  Pentagon,
  Plus,
  Search,
  Spline,
  SquareDashed,
  X,
} from 'lucide-react';
import proj4 from 'proj4';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildBaseMapCssFilter,
  type BaseLayerSource,
  type BaseMapStyleConfig,
  type BoundingBox,
  type DownloadedTileSet,
  type GeoJsonFeature,
  type MapToolMode,
  type ParcelFeature,
  type ParcelLayerConfig,
  type PrintLayoutConfig,
  type RasterOverlay,
  type VectorLayer,
} from '../types/map';
import {
  computeDeedPlatLabelLayout,
  type DeedLabelTractInput,
} from '../utils/deedLabelLayout';
import { computeDeedTract } from '../utils/deedPlotter';
import { US_SURVEY_FEET_PER_METER } from '../utils/dxfExporter';
import {
  buildLeafletTileTemplate,
  computePrintFrameBounds,
  formatCoord,
  zoomToApproxScale,
} from '../utils/geo';
import { getTileBlob } from '../utils/tileDb';
import {
  getEffectiveFeatureColor,
  getEffectiveFeatureOpacity,
  getEffectiveFeatureWeight,
  getFeatureCustomLabelText,
  getFeatureLabelAnchor,
  isFeatureLabelEnabled,
  isFeatureVisible,
} from '../utils/vectorFeatureStyles';
import { formatVerbalScale } from './sidebar/PrintPanel';

interface MapViewportProps {
  baseLayer: BaseLayerSource;
  baseOpacity: number;
  baseMapStyle: BaseMapStyleConfig;
  foregroundBaseLayers: Array<{
    source: BaseLayerSource;
    visible: boolean;
    opacity: number;
  }>;
  rasterOverlays: RasterOverlay[];
  downloadedTileSets: DownloadedTileSet[];
  vectorLayers: VectorLayer[];
  parcelConfig: ParcelLayerConfig;
  parcels: ParcelFeature[];
  selectedParcelIds: Set<string>;
  activeParcelId: string | null;
  parcelMultiSelectMode: boolean;
  onClickParcel: (parcel: ParcelFeature, toggleSelection: boolean) => void;
  onBoxSelectParcels: (bounds: BoundingBox) => void;
  activeDeedTractId: string | null;
  deedSnapVertexIndex: number;
  onSelectDeedTract: (id: string) => void;
  onMoveDeedTract: (id: string, dLat: number, dLng: number) => void;
  onSetDeedPob: (id: string, pob: { lat: number; lng: number }, snappedLabel?: string) => void;
  onSnapDeedCorner: (
    id: string,
    vertexIndex: number,
    target: { lat: number; lng: number },
    snappedLabel?: string
  ) => void;
  printConfig: PrintLayoutConfig;
  onUpdatePrintCenter: (center: { lat: number; lng: number }) => void;
  aoiBounds: BoundingBox | null;
  onUpdateAoiBounds: (bounds: BoundingBox | null) => void;
  toolMode: MapToolMode;
  onChangeToolMode: (mode: MapToolMode) => void;
  onViewportChange: (info: {
    center: { lat: number; lng: number };
    zoom: number;
    bounds: BoundingBox;
  }) => void;
  onAddDrawnFeature: (feature: GeoJsonFeature, kindLabel: string) => void;
  flyToRequest: { bounds?: BoundingBox; center?: { lat: number; lng: number }; zoom?: number; id: number } | null;
}

interface SearchResult {
  name: string;
  lat: number;
  lng: number;
  bbox?: BoundingBox;
}

const USA_BOUNDS: L.LatLngBoundsExpression = [
  [24.4, -125.0],
  [49.4, -66.9],
];
const USA_CENTER: [number, number] = [39.8283, -98.5795];

const PRESET_LOCATIONS = [
  { name: 'United States (Full View)', lat: 39.8283, lng: -98.5795, zoom: 4 },
  { name: 'Yosemite Valley, CA', lat: 37.7459, lng: -119.5332, zoom: 14 },
  { name: 'Boulder Flatirons, CO', lat: 39.9889, lng: -105.2932, zoom: 14 },
  { name: 'Mount Rainier, WA', lat: 46.7865, lng: -121.7353, zoom: 13 },
];

// Custom Leaflet GridLayer reading offline tile blobs straight from IndexedDB
class IndexedDBTileLayer extends L.GridLayer {
  private setId: string;
  private tileMinZ: number;
  private tileMaxZ: number;

  constructor(setId: string, minZ: number, maxZ: number, options?: L.GridLayerOptions) {
    super(options);
    this.setId = setId;
    this.tileMinZ = minZ;
    this.tileMaxZ = maxZ;
  }

  override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const img = document.createElement('img');
    img.width = 256;
    img.height = 256;
    img.alt = '';
    img.style.visibility = 'hidden';

    if (coords.z < this.tileMinZ || coords.z > this.tileMaxZ) {
      done(undefined, img);
      return img;
    }

    getTileBlob(this.setId, coords.z, coords.x, coords.y)
      .then((blob) => {
        if (!blob) {
          done(undefined, img);
          return;
        }
        const url = URL.createObjectURL(blob);
        img.onload = () => {
          img.style.visibility = 'visible';
          URL.revokeObjectURL(url);
          done(undefined, img);
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          done(undefined, img);
        };
        img.src = url;
      })
      .catch(() => {
        done(undefined, img);
      });

    return img;
  }
}

interface ProjectedContourSample {
  x: number;
  y: number;
  lat: number;
  lng: number;
}

function samplePointAtArcDistance(
  coords: [number, number][],
  pts: L.Point[],
  cumLen: number[],
  dist: number
): ProjectedContourSample {
  const total = cumLen[cumLen.length - 1];
  const clamped = Math.max(0, Math.min(total, dist));
  let lo = 0;
  let hi = cumLen.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid] <= clamped) lo = mid;
    else hi = mid;
  }
  const segLen = cumLen[hi] - cumLen[lo];
  const t = segLen > 1e-6 ? (clamped - cumLen[lo]) / segLen : 0;
  const p0 = pts[lo];
  const p1 = pts[hi];
  const c0 = coords[lo];
  const c1 = coords[hi];
  return {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
    lng: c0[0] + (c1[0] - c0[0]) * t,
    lat: c0[1] + (c1[1] - c0[1]) * t,
  };
}

function rebuildContourLabels(map: L.Map, group: L.LayerGroup, layers: VectorLayer[]): void {
  group.clearLayers();

  const contourLayers = layers.filter((l) => l.visible && l.kind === 'contours');
  if (contourLayers.length === 0) return;

  const size = map.getSize();
  if (size.x < 40 || size.y < 40) return;

  const zoom = map.getZoom();
  // Smooth zoom-scaled font size: ~8.5px at z11 up to 16px at z20+
  const fontSize = Math.round(Math.max(8.5, Math.min(16, 8.5 + (zoom - 11) * 0.85)) * 10) / 10;
  const minLineScreenPx = Math.max(52, fontSize * 5.2);
  const labelRepeatPx = Math.max(210, fontSize * 20);
  const minCollisionPx = Math.max(58, fontSize * 5.2);
  const tangentWindowPx = Math.min(20, Math.max(9, fontSize * 1.35));
  const marginPx = 22;
  const maxLabelsPerView = 180;

  const paddedBounds = map.getBounds().pad(0.08);
  const south = paddedBounds.getSouth();
  const north = paddedBounds.getNorth();
  const west = paddedBounds.getWest();
  const east = paddedBounds.getEast();

  const placed: Array<{ x: number; y: number }> = [];

  for (const layer of contourLayers) {
    for (const feature of layer.geojson.features) {
      if (placed.length >= maxLabelsPerView) break;
      const geom = feature.geometry;
      if (!geom) continue;
      if (!isFeatureVisible(feature)) continue;
      if (!isFeatureLabelEnabled(layer, feature)) continue;

      const props = (feature.properties || {}) as Record<string, unknown>;
      const rawCustom = typeof props._labelText === 'string' ? props._labelText.trim() : '';
      let elevText = rawCustom;
      if (!elevText) {
        if (props.elevation === undefined) continue;
        const elevNum = Number(props.elevation);
        if (!Number.isFinite(elevNum)) continue;
        elevText = Number.isInteger(elevNum)
          ? String(elevNum)
          : String(Math.round(elevNum * 10) / 10);
      }

      const rawColor = getEffectiveFeatureColor(layer, feature);
      const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#9A4A22';
      const opacity = Math.max(0.25, Math.min(1, getEffectiveFeatureOpacity(layer, feature)));

      const lineList: [number, number][][] =
        geom.type === 'LineString'
          ? [geom.coordinates as [number, number][]]
          : geom.type === 'MultiLineString'
          ? (geom.coordinates as [number, number][][])
          : [];

      for (const coords of lineList) {
        if (placed.length >= maxLabelsPerView) break;
        if (coords.length < 3) continue;

        // Quick geographic rejection against visible viewport
        let minLat = Infinity;
        let maxLat = -Infinity;
        let minLng = Infinity;
        let maxLng = -Infinity;
        for (let i = 0; i < coords.length; i++) {
          const lng = coords[i][0];
          const lat = coords[i][1];
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
        }
        if (maxLat < south || minLat > north || maxLng < west || minLng > east) {
          continue;
        }

        const pts: L.Point[] = new Array(coords.length);
        const cumLen: number[] = new Array(coords.length);
        pts[0] = map.latLngToContainerPoint([coords[0][1], coords[0][0]]);
        cumLen[0] = 0;
        for (let i = 1; i < coords.length; i++) {
          const p = map.latLngToContainerPoint([coords[i][1], coords[i][0]]);
          pts[i] = p;
          cumLen[i] = cumLen[i - 1] + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
        }

        const totalLen = cumLen[cumLen.length - 1];
        if (totalLen < minLineScreenPx) continue;

        const targetDists: number[] = [];
        if (totalLen < labelRepeatPx * 1.35) {
          targetDists.push(totalLen * 0.5);
        } else {
          for (
            let d = labelRepeatPx * 0.45;
            d <= totalLen - labelRepeatPx * 0.35;
            d += labelRepeatPx
          ) {
            targetDists.push(d);
          }
        }

        for (const dist of targetDists) {
          if (placed.length >= maxLabelsPerView) break;
          const mid = samplePointAtArcDistance(coords, pts, cumLen, dist);
          if (
            mid.x < marginPx ||
            mid.x > size.x - marginPx ||
            mid.y < marginPx ||
            mid.y > size.y - marginPx
          ) {
            continue;
          }

          const prev = samplePointAtArcDistance(coords, pts, cumLen, dist - tangentWindowPx);
          const next = samplePointAtArcDistance(coords, pts, cumLen, dist + tangentWindowPx);

          // Skip tight hairpin bends where the label wouldn't follow the line cleanly
          const v1x = mid.x - prev.x;
          const v1y = mid.y - prev.y;
          const v2x = next.x - mid.x;
          const v2y = next.y - mid.y;
          const l1 = Math.hypot(v1x, v1y);
          const l2 = Math.hypot(v2x, v2y);
          if (l1 < 3 || l2 < 3) continue;
          const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
          if (dot < 0.35) continue;

          if (placed.some((p) => Math.hypot(p.x - mid.x, p.y - mid.y) < minCollisionPx)) {
            continue;
          }

          let angleRad = Math.atan2(next.y - prev.y, next.x - prev.x);
          if (angleRad > Math.PI / 2) angleRad -= Math.PI;
          if (angleRad < -Math.PI / 2) angleRad += Math.PI;
          const angleDeg = (angleRad * 180) / Math.PI;

          placed.push({ x: mid.x, y: mid.y });

          const span = document.createElement('span');
          span.className = 'contour-index-label-text';
          span.style.position = 'absolute';
          span.style.left = '0';
          span.style.top = '0';
          span.style.transform = `translate(-50%,-50%) rotate(${angleDeg.toFixed(1)}deg)`;
          span.style.fontSize = `${fontSize.toFixed(1)}px`;
          span.style.color = safeColor;
          span.style.opacity = opacity.toFixed(2);
          span.textContent = elevText;

          const icon = L.divIcon({
            className: 'contour-index-label-icon',
            html: span,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
          });

          L.marker([mid.lat, mid.lng], {
            icon,
            interactive: false,
            keyboard: false,
            zIndexOffset: 250,
          }).addTo(group);
        }
      }
    }
  }
}

interface SnapCandidate {
  lat: number;
  lng: number;
  label: string;
}

function collectSnapCandidates(
  parcels: ParcelFeature[],
  parcelsEnabled: boolean,
  vectorLayers: VectorLayer[],
  excludeDeedId: string | null,
  mapBounds: L.LatLngBounds
): SnapCandidate[] {
  const padded = mapBounds.pad(0.08);
  const out: SnapCandidate[] = [];
  const pushPt = (lng: number, lat: number, label: string) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (!padded.contains([lat, lng])) return;
    out.push({ lat, lng, label });
  };

  if (parcelsEnabled) {
    for (const p of parcels) {
      const geom = p.geometry;
      const rings =
        geom.type === 'Polygon'
          ? (geom.coordinates as number[][][])
          : (geom.coordinates as number[][][][]).flat();
      for (const ring of rings) {
        for (const pt of ring) {
          pushPt(pt[0], pt[1], `Parcel corner (${p.properties.parcelId})`);
        }
      }
    }
  }

  for (const layer of vectorLayers) {
    if (!layer.visible) continue;
    if (layer.kind === 'contours') continue;
    if (layer.kind === 'deed' && layer.id === excludeDeedId) continue;

    for (const f of layer.geojson.features) {
      const g = f.geometry;
      if (!g) continue;
      const tag = layer.kind === 'deed' ? `${layer.name} corner` : `${layer.name} vertex`;
      if (g.type === 'Point') {
        const c = g.coordinates as number[];
        pushPt(c[0], c[1], String((f.properties as Record<string, unknown> | null)?.name || tag));
      } else if (g.type === 'LineString') {
        for (const c of g.coordinates as number[][]) pushPt(c[0], c[1], tag);
      } else if (g.type === 'MultiLineString' || g.type === 'Polygon') {
        for (const ring of g.coordinates as number[][][]) {
          for (const c of ring) pushPt(c[0], c[1], tag);
        }
      } else if (g.type === 'MultiPolygon') {
        for (const poly of g.coordinates as number[][][][]) {
          for (const ring of poly) {
            for (const c of ring) pushPt(c[0], c[1], tag);
          }
        }
      }
    }
  }

  return out;
}

function findNearestSnapCandidate(
  map: L.Map,
  cursorLatLng: L.LatLng,
  candidates: SnapCandidate[],
  thresholdPx = 18
): SnapCandidate | null {
  if (candidates.length === 0) return null;
  const cursorPt = map.latLngToContainerPoint(cursorLatLng);
  let best: SnapCandidate | null = null;
  let bestDist = thresholdPx;

  for (const cand of candidates) {
    const pt = map.latLngToContainerPoint([cand.lat, cand.lng]);
    const dist = Math.hypot(pt.x - cursorPt.x, pt.y - cursorPt.y);
    if (dist <= bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return best;
}

function rebuildDeedPlatLabels(
  map: L.Map,
  group: L.LayerGroup,
  layers: VectorLayer[],
  activeDeedTractId: string | null,
  toolMode: MapToolMode,
  snapVertexIndex: number,
  onSelectTract: (id: string) => void,
  onSetPob: (id: string, pob: { lat: number; lng: number }) => void
): void {
  group.clearLayers();
  const deedLayers = layers.filter((l) => l.visible && l.kind === 'deed' && l.meta?.deedTract);
  if (deedLayers.length === 0) return;

  const zoom = map.getZoom();
  const fontSize = Math.round(Math.max(9, Math.min(12.5, 8.5 + (zoom - 13) * 0.65)) * 10) / 10;

  // Build projected screen-space inputs for ALL visible deed tracts together so adjacent tracts never collide
  const tractEntries: Array<{
    layer: VectorLayer;
    tract: NonNullable<NonNullable<VectorLayer['meta']>['deedTract']>;
    computed: ReturnType<typeof computeDeedTract>;
    safeColor: string;
    isActive: boolean;
  }> = [];

  const layoutInputs: DeedLabelTractInput[] = [];

  for (const layer of deedLayers) {
    const tract = layer.meta?.deedTract;
    if (!tract) continue;
    const computed = computeDeedTract(tract);
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(layer.color) ? layer.color : '#dc2626';
    const isActive = layer.id === activeDeedTractId;
    tractEntries.push({ layer, tract, computed, safeColor, isActive });

    const centroidPt = map.latLngToLayerPoint([
      computed.centroidLatLng.lat,
      computed.centroidLatLng.lng,
    ]);
    const polygonPx = computed.verticesLatLng.map((v) => {
      const pt = map.latLngToLayerPoint([v.lat, v.lng]);
      return { x: pt.x, y: pt.y };
    });

    const boundaryFeat = layer.geojson.features.find(
      (f) => String((f.properties as Record<string, unknown> | null)?.deedRole || '') === 'boundary'
    );
    const showTractLabel = boundaryFeat
      ? isFeatureVisible(boundaryFeat) && isFeatureLabelEnabled(layer, boundaryFeat)
      : tract.showTractLabel !== false;
    const tractColorRaw = boundaryFeat ? getEffectiveFeatureColor(layer, boundaryFeat) : layer.color;
    const tractSafeColor = /^#[0-9a-fA-F]{3,8}$/.test(tractColorRaw) ? tractColorRaw : safeColor;
    const customTractName =
      boundaryFeat && typeof (boundaryFeat.properties as Record<string, unknown> | null)?._labelText === 'string'
        ? String((boundaryFeat.properties as Record<string, unknown>)._labelText).trim()
        : '';

    const callFeaturesById = new Map<string, GeoJsonFeature>();
    const callFeaturesByNum = new Map<number, GeoJsonFeature>();
    for (const f of layer.geojson.features) {
      const fp = (f.properties || {}) as Record<string, unknown>;
      if (fp.deedRole !== 'call') continue;
      if (typeof fp.callId === 'string' && fp.callId) callFeaturesById.set(fp.callId, f);
      if (typeof fp.callNumber === 'number') callFeaturesByNum.set(fp.callNumber, f);
    }

    const visibleLabeledSegments = computed.segments
      .map((seg) => {
        const callFeat =
          callFeaturesById.get(seg.call.id) ?? callFeaturesByNum.get(seg.index + 1);
        if (callFeat) {
          if (!isFeatureVisible(callFeat) || !isFeatureLabelEnabled(layer, callFeat)) {
            return null;
          }
        } else if (tract.showCallLabels === false) {
          return null;
        }
        const p1 = map.latLngToLayerPoint([seg.startLatLng.lat, seg.startLatLng.lng]);
        const p2 = map.latLngToLayerPoint([seg.endLatLng.lat, seg.endLatLng.lng]);
        const segColorRaw = callFeat ? getEffectiveFeatureColor(layer, callFeat) : layer.color;
        const segSafeColor = /^#[0-9a-fA-F]{3,8}$/.test(segColorRaw) ? segColorRaw : safeColor;
        const customCallText =
          callFeat && typeof (callFeat.properties as Record<string, unknown> | null)?._labelText === 'string'
            ? String((callFeat.properties as Record<string, unknown>)._labelText).trim()
            : '';
        return {
          index: seg.index,
          lineName: seg.lineName,
          platLabel: customCallText || seg.platLabel,
          color: segSafeColor,
          p1: { x: p1.x, y: p1.y },
          p2: { x: p2.x, y: p2.y },
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);

    layoutInputs.push({
      tractId: layer.id,
      tractName: customTractName || tract.name,
      color: tractSafeColor,
      showCallLabels: visibleLabeledSegments.length > 0,
      autoLeaderLabels: tract.autoLeaderLabels !== false,
      showTractLabel,
      acres: computed.acres,
      centroidPx: { x: centroidPt.x, y: centroidPt.y },
      polygonPx,
      segments: visibleLabeledSegments,
    });
  }

  const layout = computeDeedPlatLabelLayout(layoutInputs, {
    fontSizePx: fontSize,
    scaleFactor: 1,
  });

  // 1. Render call labels (both inline parallel and automatic leader/pointer callouts)
  for (const lbl of layout.callLabels) {
    if (lbl.mode === 'leader' && lbl.leader) {
      const { anchorX, anchorY, elbowX, elbowY, landingX, landingY, arrowDirX, arrowDirY } =
        lbl.leader;

      const anchorLatLng = map.layerPointToLatLng(L.point(anchorX, anchorY));
      const elbowLatLng = map.layerPointToLatLng(L.point(elbowX, elbowY));
      const landingLatLng = map.layerPointToLatLng(L.point(landingX, landingY));

      // White halo casing beneath leader line for crisp readability over imagery & dark maps
      L.polyline([anchorLatLng, elbowLatLng, landingLatLng], {
        color: '#ffffff',
        weight: 3.4,
        opacity: 0.92,
        interactive: false,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(group);

      // Colored surveyor leader shaft + horizontal landing shoulder
      L.polyline([anchorLatLng, elbowLatLng, landingLatLng], {
        color: lbl.color,
        weight: 1.35,
        opacity: 0.96,
        interactive: false,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(group);

      // Filled triangular pointer arrowhead pointing right at the line midpoint
      const headLen = 7.5;
      const headHalfW = 3.1;
      const baseX = anchorX - arrowDirX * headLen;
      const baseY = anchorY - arrowDirY * headLen;
      const perpX = -arrowDirY;
      const perpY = arrowDirX;
      const tipLatLng = anchorLatLng;
      const wing1LatLng = map.layerPointToLatLng(
        L.point(baseX + perpX * headHalfW, baseY + perpY * headHalfW)
      );
      const wing2LatLng = map.layerPointToLatLng(
        L.point(baseX - perpX * headHalfW, baseY - perpY * headHalfW)
      );

      L.polygon([tipLatLng, wing1LatLng, wing2LatLng], {
        color: '#ffffff',
        weight: 1,
        fillColor: lbl.color,
        fillOpacity: 1,
        interactive: false,
      }).addTo(group);

      // Horizontal callout badge aligned neatly to the landing shoulder
      const labelLatLng = map.layerPointToLatLng(L.point(lbl.labelX, lbl.labelY));
      const el = document.createElement('span');
      el.className = 'deed-leader-label-text';
      el.textContent = lbl.text;
      el.style.color = lbl.color;
      el.style.fontSize = `${fontSize}px`;
      el.style.transform =
        lbl.align === 'right' ? 'translate(-100%, -50%)' : 'translate(0%, -50%)';

      L.marker(labelLatLng, {
        interactive: false,
        keyboard: false,
        zIndexOffset: 260,
        icon: L.divIcon({
          className: 'deed-plat-label-icon',
          html: el,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
      }).addTo(group);
    } else {
      // Standard inline recorded-plat label aligned parallel to the boundary line
      const angleDeg = (lbl.angleRad * 180) / Math.PI;
      const labelLatLng = map.layerPointToLatLng(L.point(lbl.labelX, lbl.labelY));
      const el = document.createElement('span');
      el.className = 'deed-call-label-text';
      el.textContent = lbl.text;
      el.style.color = lbl.color;
      el.style.fontSize = `${fontSize}px`;
      el.style.transform = `translate(-50%, -50%) rotate(${angleDeg.toFixed(1)}deg)`;

      L.marker(labelLatLng, {
        interactive: false,
        keyboard: false,
        zIndexOffset: 240,
        icon: L.divIcon({
          className: 'deed-plat-label-icon',
          html: el,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
      }).addTo(group);
    }
  }

  // 2. Tract Name & Acreage labels at visual centroids
  for (const tLbl of layout.tractLabels) {
    const wrap = document.createElement('div');
    wrap.className = 'deed-tract-label-text';
    wrap.style.color = tLbl.color;
    wrap.style.transform = 'translate(-50%, -50%)';

    const nameEl = document.createElement('div');
    nameEl.style.fontSize = `${Math.max(10.5, fontSize + 1)}px`;
    nameEl.style.fontWeight = '700';
    nameEl.textContent = tLbl.name;
    wrap.appendChild(nameEl);

    const acEl = document.createElement('div');
    acEl.style.fontFamily = 'var(--font-mono)';
    acEl.style.fontSize = `${Math.max(9.5, fontSize - 0.5)}px`;
    acEl.style.fontWeight = '600';
    acEl.textContent = tLbl.acreageText;
    wrap.appendChild(acEl);

    const centroidLatLng = map.layerPointToLatLng(L.point(tLbl.x, tLbl.y));
    L.marker(centroidLatLng, {
      interactive: false,
      keyboard: false,
      zIndexOffset: 230,
      icon: L.divIcon({
        className: 'deed-plat-label-icon',
        html: wrap,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
    }).addTo(group);
  }

  // 3. Corner monuments & draggable POB handle for active tract
  for (const { layer, tract, computed, safeColor, isActive } of tractEntries) {
    if (isActive) {
      computed.verticesLatLng.forEach((v, vIdx) => {
        const isSnapAnchor = toolMode === 'deed-snap' && vIdx === snapVertexIndex;
        if (vIdx === 0) {
          // Draggable POB monument handle (works even in normal Pan mode)
          const pobEl = document.createElement('div');
          pobEl.style.width = isSnapAnchor ? '16px' : '13px';
          pobEl.style.height = isSnapAnchor ? '16px' : '13px';
          pobEl.style.background = isSnapAnchor ? '#f59e0b' : safeColor;
          pobEl.style.border = '2px solid #ffffff';
          pobEl.style.boxShadow = '0 1px 4px rgba(15,23,42,0.45)';
          pobEl.style.transform = 'translate(-50%, -50%) rotate(45deg)';
          pobEl.style.cursor = 'grab';

          const pobMarker = L.marker([v.lat, v.lng], {
            draggable: toolMode === 'pan' || toolMode === 'deed-move',
            zIndexOffset: 300,
            icon: L.divIcon({
              className: 'deed-pob-handle-icon',
              html: pobEl,
              iconSize: [16, 16],
              iconAnchor: [8, 8],
            }),
          });
          pobMarker.bindTooltip(
            `${tract.name} — POB (Drag to move tract)`,
            { direction: 'top', offset: [0, -8] }
          );
          pobMarker.on('click', () => onSelectTract(layer.id));
          pobMarker.on('dragend', () => {
            const pos = pobMarker.getLatLng();
            onSetPob(layer.id, { lat: pos.lat, lng: pos.lng });
          });
          pobMarker.addTo(group);
        } else {
          L.circleMarker([v.lat, v.lng], {
            radius: isSnapAnchor ? 6.5 : 3.5,
            color: '#ffffff',
            weight: isSnapAnchor ? 2.2 : 1.5,
            fillColor: isSnapAnchor ? '#f59e0b' : safeColor,
            fillOpacity: 1,
            interactive: false,
          }).addTo(group);
        }
      });
    }
  }
}

function computeFeatureBbox(geom: GeoJsonFeature['geometry']): {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
} | null {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  const visitRing = (ring: number[][]) => {
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lng = pt[0];
      const lat = pt[1];
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  };

  if (geom.type === 'Polygon') {
    const rings = geom.coordinates as number[][][];
    if (rings[0]) visitRing(rings[0]);
  } else if (geom.type === 'MultiPolygon') {
    const polys = geom.coordinates as number[][][][];
    for (const poly of polys) {
      if (poly[0]) visitRing(poly[0]);
    }
  } else {
    return null;
  }

  if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) return null;
  return { minLat, maxLat, minLng, maxLng };
}

function rebuildSavedParcelLabels(
  map: L.Map,
  group: L.LayerGroup,
  layers: VectorLayer[]
): void {
  group.clearLayers();
  const savedParcelLayers = layers.filter((l) => l.visible && l.kind === 'parcels');
  if (savedParcelLayers.length === 0) return;

  const viewBounds = map.getBounds();
  const placedLabels: Array<{ x: number; y: number }> = [];

  for (const layer of savedParcelLayers) {
    for (const feature of layer.geojson.features) {
      if (placedLabels.length >= 150) return;
      if (!feature.geometry) continue;
      if (!isFeatureVisible(feature)) continue;
      if (!isFeatureLabelEnabled(layer, feature)) continue;
      const bbox = computeFeatureBbox(feature.geometry);
      if (!bbox) continue;

      if (
        bbox.maxLat < viewBounds.getSouth() ||
        bbox.minLat > viewBounds.getNorth() ||
        bbox.maxLng < viewBounds.getWest() ||
        bbox.minLng > viewBounds.getEast()
      ) {
        continue;
      }

      const swPt = map.latLngToContainerPoint([bbox.minLat, bbox.minLng]);
      const nePt = map.latLngToContainerPoint([bbox.maxLat, bbox.maxLng]);
      if (Math.max(Math.abs(nePt.x - swPt.x), Math.abs(swPt.y - nePt.y)) < 18) {
        continue;
      }

      const centerLat = (bbox.minLat + bbox.maxLat) / 2;
      const centerLng = (bbox.minLng + bbox.maxLng) / 2;
      const pt = map.latLngToContainerPoint([centerLat, centerLng]);
      if (placedLabels.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 76)) {
        continue;
      }

      const props = (feature.properties || {}) as Record<string, unknown>;
      const customLabel = typeof props._labelText === 'string' ? props._labelText.trim() : '';
      const rawOwner = typeof props.owner === 'string' ? props.owner.trim() : '';
      const rawParcelId =
        props.parcelId !== undefined && props.parcelId !== null
          ? String(props.parcelId).trim()
          : typeof props.name === 'string'
          ? props.name.trim()
          : '';
      const ownerShort = customLabel
        ? customLabel.slice(0, 28)
        : rawOwner && rawOwner !== 'Not Listed in Public GIS'
        ? rawOwner.slice(0, 22)
        : rawParcelId.slice(0, 18);

      const rawAcres =
        typeof props.acreage === 'number'
          ? props.acreage
          : props.acreage !== undefined && props.acreage !== null && props.acreage !== ''
          ? Number(props.acreage)
          : NaN;
      const acresStr = Number.isFinite(rawAcres) ? `${rawAcres.toFixed(2)} ac` : '';

      if (!ownerShort && !acresStr) continue;

      placedLabels.push({ x: pt.x, y: pt.y });

      const el = document.createElement('div');
      el.className = 'parcel-centroid-label';
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.transform = 'translate(-50%, -50%)';

      if (ownerShort) {
        const line1 = document.createElement('div');
        line1.textContent = ownerShort;
        el.appendChild(line1);
      }
      if (acresStr) {
        const line2 = document.createElement('div');
        line2.style.fontFamily = 'var(--font-mono)';
        line2.style.fontSize = '9px';
        line2.textContent = acresStr;
        el.appendChild(line2);
      }

      const icon = L.divIcon({
        className: 'contour-index-label-icon',
        html: el,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker([centerLat, centerLng], {
        icon,
        interactive: false,
        keyboard: false,
        zIndexOffset: 245,
      }).addTo(group);
    }
  }
}

function rebuildCustomFeatureLabels(
  map: L.Map,
  group: L.LayerGroup,
  layers: VectorLayer[]
): void {
  group.clearLayers();
  const customLayers = layers.filter(
    (l) => l.visible && (l.kind === 'drawn' || l.kind === 'imported')
  );
  if (customLayers.length === 0) return;

  const viewBounds = map.getBounds().pad(0.08);
  const placed: Array<{ x: number; y: number }> = [];

  for (const layer of customLayers) {
    layer.geojson.features.forEach((feature, idx) => {
      if (placed.length >= 160) return;
      if (!feature.geometry) return;
      if (!isFeatureVisible(feature)) return;
      if (!isFeatureLabelEnabled(layer, feature)) return;

      const anchor = getFeatureLabelAnchor(feature);
      if (!anchor) return;
      if (!viewBounds.contains([anchor.lat, anchor.lng])) return;

      const pt = map.latLngToContainerPoint([anchor.lat, anchor.lng]);
      if (placed.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 42)) return;

      const labelText = getFeatureCustomLabelText(layer, feature, idx);
      if (!labelText) return;

      placed.push({ x: pt.x, y: pt.y });

      const rawColor = getEffectiveFeatureColor(layer, feature);
      const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#0f172a';
      const isPoint = feature.geometry.type === 'Point' || feature.geometry.type === 'MultiPoint';

      const el = document.createElement('div');
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.transform = isPoint ? 'translate(-50%, calc(-100% - 8px))' : 'translate(-50%, -50%)';
      el.style.whiteSpace = 'nowrap';
      el.style.fontSize = '11px';
      el.style.fontWeight = '600';
      el.style.color = safeColor;
      el.style.textShadow =
        '-1.2px -1.2px 0 rgba(255,255,255,0.96), 1.2px -1.2px 0 rgba(255,255,255,0.96), -1.2px 1.2px 0 rgba(255,255,255,0.96), 1.2px 1.2px 0 rgba(255,255,255,0.96), 0 0 4px rgba(255,255,255,0.95)';
      el.style.pointerEvents = 'none';
      el.textContent = labelText.slice(0, 48);

      L.marker([anchor.lat, anchor.lng], {
        icon: L.divIcon({
          className: 'contour-index-label-icon',
          html: el,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 248,
      }).addTo(group);
    });
  }
}

export function MapViewport({
  baseLayer,
  baseOpacity,
  baseMapStyle,
  foregroundBaseLayers,
  rasterOverlays,
  downloadedTileSets,
  vectorLayers,
  parcelConfig,
  parcels,
  selectedParcelIds,
  activeParcelId,
  parcelMultiSelectMode,
  onClickParcel,
  onBoxSelectParcels,
  activeDeedTractId,
  deedSnapVertexIndex,
  onSelectDeedTract,
  onMoveDeedTract,
  onSetDeedPob,
  onSnapDeedCorner,
  printConfig,
  onUpdatePrintCenter,
  aoiBounds,
  onUpdateAoiBounds,
  toolMode,
  onChangeToolMode,
  onViewportChange,
  onAddDrawnFeature,
  flyToRequest,
}: MapViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const foregroundBaseLayersRef = useRef<Map<string, L.TileLayer>>(new Map());
  const baseOpacityRef = useRef<number>(baseOpacity);
  const baseMapStyleRef = useRef<BaseMapStyleConfig>(baseMapStyle);
  const rasterLayersRef = useRef<Map<string, L.TileLayer>>(new Map());
  const offlineLayersRef = useRef<Map<string, L.GridLayer>>(new Map());
  const vectorGroupRef = useRef<L.LayerGroup | null>(null);
  const contourLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const deedLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const savedParcelLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const customFeatureLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const snapPreviewGroupRef = useRef<L.LayerGroup | null>(null);
  const parcelGroupRef = useRef<L.LayerGroup | null>(null);
  const parcelLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const printGroupRef = useRef<L.LayerGroup | null>(null);
  const aoiGroupRef = useRef<L.LayerGroup | null>(null);
  const draftGroupRef = useRef<L.LayerGroup | null>(null);

  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lng: number }>({
    lat: 39.8283,
    lng: -98.5795,
  });
  const [mapZoom, setMapZoom] = useState<number>(4);
  // Each draft vertex is [lng, lat, optionalElevationMetersFrom3DEP]
  const [draftPoints, setDraftPoints] = useState<Array<[number, number, number?]>>([]);
  const draftPointsRef = useRef<Array<[number, number, number?]>>([]);
  const draftSessionRef = useRef(0);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // Refs for latest callbacks inside Leaflet listeners
  const toolModeRef = useRef(toolMode);
  toolModeRef.current = toolMode;
  const onUpdateAoiRef = useRef(onUpdateAoiBounds);
  onUpdateAoiRef.current = onUpdateAoiBounds;
  const onChangeToolRef = useRef(onChangeToolMode);
  onChangeToolRef.current = onChangeToolMode;
  const onAddDrawnRef = useRef(onAddDrawnFeature);
  onAddDrawnRef.current = onAddDrawnFeature;
  const onViewportRef = useRef(onViewportChange);
  onViewportRef.current = onViewportChange;
  const onUpdatePrintCenterRef = useRef(onUpdatePrintCenter);
  onUpdatePrintCenterRef.current = onUpdatePrintCenter;
  const vectorLayersRef = useRef(vectorLayers);
  vectorLayersRef.current = vectorLayers;
  const parcelsRef = useRef(parcels);
  parcelsRef.current = parcels;
  const parcelsEnabledRef = useRef(parcelConfig.enabled);
  parcelsEnabledRef.current = parcelConfig.enabled;
  const onClickParcelRef = useRef(onClickParcel);
  onClickParcelRef.current = onClickParcel;
  const onBoxSelectParcelsRef = useRef(onBoxSelectParcels);
  onBoxSelectParcelsRef.current = onBoxSelectParcels;
  const parcelMultiSelectRef = useRef(parcelMultiSelectMode);
  parcelMultiSelectRef.current = parcelMultiSelectMode;
  const activeDeedTractIdRef = useRef(activeDeedTractId);
  activeDeedTractIdRef.current = activeDeedTractId;
  const deedSnapVertexIndexRef = useRef(deedSnapVertexIndex);
  deedSnapVertexIndexRef.current = deedSnapVertexIndex;
  const onSelectDeedTractRef = useRef(onSelectDeedTract);
  onSelectDeedTractRef.current = onSelectDeedTract;
  const onMoveDeedTractRef = useRef(onMoveDeedTract);
  onMoveDeedTractRef.current = onMoveDeedTract;
  const onSetDeedPobRef = useRef(onSetDeedPob);
  onSetDeedPobRef.current = onSetDeedPob;
  const onSnapDeedCornerRef = useRef(onSnapDeedCorner);
  onSnapDeedCornerRef.current = onSnapDeedCorner;

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: USA_CENTER,
      zoom: 4,
      minZoom: 2,
      maxZoom: 23,
      zoomControl: false,
      attributionControl: true,
    });
    map.fitBounds(USA_BOUNDS, { padding: [24, 24] });

    map.attributionControl.setPrefix('');
    vectorGroupRef.current = L.layerGroup().addTo(map);
    contourLabelGroupRef.current = L.layerGroup().addTo(map);
    deedLabelGroupRef.current = L.layerGroup().addTo(map);
    savedParcelLabelGroupRef.current = L.layerGroup().addTo(map);
    customFeatureLabelGroupRef.current = L.layerGroup().addTo(map);
    snapPreviewGroupRef.current = L.layerGroup().addTo(map);
    parcelGroupRef.current = L.layerGroup().addTo(map);
    parcelLabelGroupRef.current = L.layerGroup().addTo(map);
    aoiGroupRef.current = L.layerGroup().addTo(map);
    printGroupRef.current = L.layerGroup().addTo(map);
    draftGroupRef.current = L.layerGroup().addTo(map);

    const emitViewport = () => {
      const c = map.getCenter();
      const b = map.getBounds();
      const z = map.getZoom();
      setMapZoom(z);
      if (contourLabelGroupRef.current) {
        rebuildContourLabels(map, contourLabelGroupRef.current, vectorLayersRef.current);
      }
      if (deedLabelGroupRef.current) {
        rebuildDeedPlatLabels(
          map,
          deedLabelGroupRef.current,
          vectorLayersRef.current,
          activeDeedTractIdRef.current,
          toolModeRef.current,
          deedSnapVertexIndexRef.current,
          (id) => onSelectDeedTractRef.current(id),
          (id, pob) => onSetDeedPobRef.current(id, pob)
        );
      }
      if (savedParcelLabelGroupRef.current) {
        rebuildSavedParcelLabels(map, savedParcelLabelGroupRef.current, vectorLayersRef.current);
      }
      if (customFeatureLabelGroupRef.current) {
        rebuildCustomFeatureLabels(map, customFeatureLabelGroupRef.current, vectorLayersRef.current);
      }
      onViewportRef.current({
        center: { lat: c.lat, lng: c.lng },
        zoom: z,
        bounds: {
          north: b.getNorth(),
          south: b.getSouth(),
          east: b.getEast(),
          west: b.getWest(),
        },
      });
    };

    map.on('moveend zoomend resize', emitViewport);
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      setCursorCoords({ lat: e.latlng.lat, lng: e.latlng.lng });
      const mode = toolModeRef.current;
      if (snapPreviewGroupRef.current) {
        snapPreviewGroupRef.current.clearLayers();
        if (mode === 'deed-snap' || mode === 'deed-set-pob') {
          const candidates = collectSnapCandidates(
            parcelsRef.current,
            parcelsEnabledRef.current,
            vectorLayersRef.current,
            activeDeedTractIdRef.current,
            map.getBounds()
          );
          const hit = findNearestSnapCandidate(map, e.latlng, candidates, 18);
          if (hit) {
            const ring = L.circleMarker([hit.lat, hit.lng], {
              radius: 9,
              color: '#f59e0b',
              weight: 2.5,
              fillColor: '#fef3c7',
              fillOpacity: 0.45,
              interactive: false,
            });
            ring.bindTooltip(`Snap: ${hit.label}`, {
              permanent: true,
              direction: 'top',
              offset: [0, -10],
              className: 'print-frame-label',
            });
            ring.addTo(snapPreviewGroupRef.current);
          }
        }
      }
    });

    // AOI, Parcel Box-Select, and Deed Drag-to-Move interactions
    let dragStart: L.LatLng | null = null;
    let dragMode: 'select-aoi' | 'select-parcels' | null = null;
    let tempRect: L.Rectangle | null = null;
    let deedDragLast: L.LatLng | null = null;

    map.on('mousedown', (e: L.LeafletMouseEvent) => {
      const mode = toolModeRef.current;
      if (mode === 'deed-move' && activeDeedTractIdRef.current) {
        map.dragging.disable();
        deedDragLast = e.latlng;
        return;
      }
      if (mode !== 'select-aoi' && mode !== 'select-parcels') return;
      map.dragging.disable();
      dragStart = e.latlng;
      dragMode = mode;
      if (tempRect) {
        tempRect.remove();
        tempRect = null;
      }
      tempRect = L.rectangle(L.latLngBounds(dragStart, dragStart), {
        color: mode === 'select-parcels' ? '#0f766e' : '#1d4ed8',
        weight: 2,
        dashArray: '6 4',
        fillColor: mode === 'select-parcels' ? '#14b8a6' : '#2563eb',
        fillOpacity: 0.16,
      }).addTo(map);
    });

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      if (deedDragLast && activeDeedTractIdRef.current) {
        const dLat = e.latlng.lat - deedDragLast.lat;
        const dLng = e.latlng.lng - deedDragLast.lng;
        deedDragLast = e.latlng;
        if (Math.abs(dLat) > 1e-9 || Math.abs(dLng) > 1e-9) {
          onMoveDeedTractRef.current(activeDeedTractIdRef.current, dLat, dLng);
        }
        return;
      }
      if (!dragStart || !tempRect) return;
      tempRect.setBounds(L.latLngBounds(dragStart, e.latlng));
    });

    const finishBoxDrag = (endLatLng: L.LatLng) => {
      if (!dragStart || !dragMode) return;
      const b = L.latLngBounds(dragStart, endLatLng);
      const finishedMode = dragMode;
      dragStart = null;
      dragMode = null;
      if (tempRect) {
        tempRect.remove();
        tempRect = null;
      }
      map.dragging.enable();
      const latSpan = Math.abs(b.getNorth() - b.getSouth());
      const lngSpan = Math.abs(b.getEast() - b.getWest());
      if (latSpan > 0.00005 && lngSpan > 0.00005) {
        const box: BoundingBox = {
          north: b.getNorth(),
          south: b.getSouth(),
          east: b.getEast(),
          west: b.getWest(),
        };
        if (finishedMode === 'select-parcels') {
          onBoxSelectParcelsRef.current(box);
          onChangeToolRef.current('pan');
        } else if (latSpan > 0.0002 && lngSpan > 0.0002) {
          onUpdateAoiRef.current(box);
          onChangeToolRef.current('pan');
        }
      }
    };

    map.on('mouseup', (e: L.LeafletMouseEvent) => {
      if (deedDragLast) {
        deedDragLast = null;
        return;
      }
      if (dragStart) finishBoxDrag(e.latlng);
    });

    // Click handler for vector drawing & deed POB/Snap modes
    map.on('click', (e: L.LeafletMouseEvent) => {
      const mode = toolModeRef.current;
      if (mode === 'deed-set-pob' && activeDeedTractIdRef.current) {
        const candidates = collectSnapCandidates(
          parcelsRef.current,
          parcelsEnabledRef.current,
          vectorLayersRef.current,
          activeDeedTractIdRef.current,
          map.getBounds()
        );
        const hit = findNearestSnapCandidate(map, e.latlng, candidates, 18);
        const target = hit ? { lat: hit.lat, lng: hit.lng } : { lat: e.latlng.lat, lng: e.latlng.lng };
        onSetDeedPobRef.current(activeDeedTractIdRef.current, target, hit?.label);
        snapPreviewGroupRef.current?.clearLayers();
        onChangeToolRef.current('pan');
        return;
      }
      if (mode === 'deed-snap' && activeDeedTractIdRef.current) {
        const candidates = collectSnapCandidates(
          parcelsRef.current,
          parcelsEnabledRef.current,
          vectorLayersRef.current,
          activeDeedTractIdRef.current,
          map.getBounds()
        );
        const hit = findNearestSnapCandidate(map, e.latlng, candidates, 18);
        const target = hit ? { lat: hit.lat, lng: hit.lng } : { lat: e.latlng.lat, lng: e.latlng.lng };
        onSnapDeedCornerRef.current(
          activeDeedTractIdRef.current,
          deedSnapVertexIndexRef.current,
          target,
          hit?.label
        );
        snapPreviewGroupRef.current?.clearLayers();
        onChangeToolRef.current('pan');
        return;
      }
      if (mode === 'draw-marker') {
        const pt: [number, number] = [
          Math.round(e.latlng.lng * 1e6) / 1e6,
          Math.round(e.latlng.lat * 1e6) / 1e6,
        ];
        onAddDrawnRef.current(
          {
            type: 'Feature',
            properties: {
              name: `Waypoint (${formatCoord(e.latlng.lat, 'lat')}, ${formatCoord(e.latlng.lng, 'lng')})`,
            },
            geometry: { type: 'Point', coordinates: pt },
          },
          'Waypoint'
        );
        onChangeToolRef.current('pan');
      } else if (mode === 'draw-line' || mode === 'draw-polygon') {
        const pt: [number, number, number?] = [
          Math.round(e.latlng.lng * 1e6) / 1e6,
          Math.round(e.latlng.lat * 1e6) / 1e6,
        ];
        const vertexIdx = draftPointsRef.current.length;
        const sessionId = draftSessionRef.current;
        const next = [...draftPointsRef.current, pt];
        draftPointsRef.current = next;
        setDraftPoints(next);

        // Non-blocking USGS 3DEP 1m DEM elevation fetch for this vertex
        fetch('/api/elevation/sample', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ points: [[pt[0], pt[1]]] }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (
              data: {
                samples?: Array<{ elevationMeters: number | null }>;
              } | null
            ) => {
              if (draftSessionRef.current !== sessionId) return;
              const elevM = data?.samples?.[0]?.elevationMeters;
              if (typeof elevM !== 'number' || !Number.isFinite(elevM)) return;
              const cur = draftPointsRef.current;
              if (vertexIdx >= cur.length) return;
              const updated = cur.map((p, idx) =>
                idx === vertexIdx ? ([p[0], p[1], elevM] as [number, number, number?]) : p
              );
              draftPointsRef.current = updated;
              setDraftPoints(updated);
            }
          )
          .catch(() => {});
      }
    });

    mapRef.current = map;
    emitViewport();

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Clear draft geometry if mode switches away from line/polygon
  useEffect(() => {
    if (toolMode !== 'draw-line' && toolMode !== 'draw-polygon') {
      draftSessionRef.current++;
      draftPointsRef.current = [];
      setDraftPoints([]);
    }
    if (toolMode !== 'deed-snap' && toolMode !== 'deed-set-pob') {
      snapPreviewGroupRef.current?.clearLayers();
    }
    const map = mapRef.current;
    if (!map) return;
    if (toolMode === 'select-aoi' || toolMode === 'select-parcels' || toolMode === 'deed-move') {
      map.dragging.disable();
    } else {
      map.dragging.enable();
    }
  }, [toolMode]);

  // Render draft drawing geometry with live 3DEP 1m vertex elevation tooltips
  useEffect(() => {
    const group = draftGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (draftPoints.length === 0) return;

    const METERS_TO_FT = 3.280839895013123;
    const isMetric = printConfig.unitSystem === 'metric';
    const latLngs = draftPoints.map(([lng, lat]) => [lat, lng] as [number, number]);
    if (toolMode === 'draw-polygon' && latLngs.length >= 3) {
      L.polygon(latLngs, {
        color: '#0f766e',
        weight: 2,
        dashArray: '5 4',
        fillColor: '#14b8a6',
        fillOpacity: 0.18,
      }).addTo(group);
    } else if (latLngs.length >= 2) {
      L.polyline(latLngs, {
        color: '#0f766e',
        weight: 2.5,
        dashArray: '5 4',
      }).addTo(group);
    }

    draftPoints.forEach((pt, idx) => {
      const marker = L.circleMarker([pt[1], pt[0]], {
        radius: 4.5,
        color: '#ffffff',
        weight: 2,
        fillColor: '#0f766e',
        fillOpacity: 1,
      }).addTo(group);
      const zText =
        typeof pt[2] === 'number'
          ? isMetric
            ? `${pt[2].toFixed(1)} m`
            : `${(pt[2] * METERS_TO_FT).toLocaleString(undefined, { maximumFractionDigits: 1 })} ft`
          : 'sampling 3DEP…';
      marker.bindTooltip(`V${idx + 1}: ${zText}`, {
        direction: 'top',
        offset: [0, -6],
        className: 'contour-label-tooltip',
      });
    });
  }, [draftPoints, toolMode, printConfig.unitSystem]);

  const finishDrawing = () => {
    const pts = draftPointsRef.current.map((p) =>
      typeof p[2] === 'number' ? [p[0], p[1], p[2]] : [p[0], p[1]]
    );
    if (toolMode === 'draw-line' && pts.length >= 2) {
      onAddDrawnFeature(
        {
          type: 'Feature',
          properties: { name: `Track (${pts.length} vertices)` },
          geometry: { type: 'LineString', coordinates: pts },
        },
        'Polyline'
      );
    } else if (toolMode === 'draw-polygon' && pts.length >= 3) {
      const closed = [...pts, [...pts[0]]];
      onAddDrawnFeature(
        {
          type: 'Feature',
          properties: { name: `Polygon (${pts.length} vertices)` },
          geometry: { type: 'Polygon', coordinates: [closed] },
        },
        'Polygon'
      );
    }
    draftSessionRef.current++;
    draftPointsRef.current = [];
    setDraftPoints([]);
    onChangeToolMode('pan');
  };

  // Sync Base Tile Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (baseLayerRef.current) {
      baseLayerRef.current.remove();
      baseLayerRef.current = null;
    }

    const template = buildLeafletTileTemplate(baseLayer);
    const tileLayer = L.tileLayer(template, {
      maxNativeZoom: baseLayer.maxZoom,
      maxZoom: 23,
      minZoom: baseLayer.minZoom,
      attribution: baseLayer.attribution,
      opacity: baseOpacityRef.current,
      zIndex: 1,
      updateWhenZooming: false,
      keepBuffer: 3,
    });
    tileLayer.addTo(map);
    tileLayer.bringToBack();
    const container = tileLayer.getContainer();
    if (container) {
      const cssFilter = buildBaseMapCssFilter(baseMapStyleRef.current);
      container.style.filter = cssFilter === 'none' ? '' : cssFilter;
    }
    baseLayerRef.current = tileLayer;
  }, [baseLayer]);

  useEffect(() => {
    baseOpacityRef.current = baseOpacity;
    if (baseLayerRef.current) {
      baseLayerRef.current.setOpacity(baseOpacity);
    }
  }, [baseOpacity]);

  useEffect(() => {
    baseMapStyleRef.current = baseMapStyle;
    const container = baseLayerRef.current?.getContainer();
    if (container) {
      const cssFilter = buildBaseMapCssFilter(baseMapStyle);
      container.style.filter = cssFilter === 'none' ? '' : cssFilter;
    }
  }, [baseMapStyle]);

  // Sync Foreground Base / USGS Overlay Tile Layers (ordered bottom-to-top above base layer)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = foregroundBaseLayersRef.current;
    const visibleItems = foregroundBaseLayers.filter((item) => item.visible && item.opacity > 0);
    const wantedIds = new Set(visibleItems.map((item) => item.source.id));

    for (const [id, layer] of existing.entries()) {
      if (!wantedIds.has(id)) {
        layer.remove();
        existing.delete(id);
      }
    }

    visibleItems.forEach((item, idx) => {
      const zIdx = 5 + idx;
      let layer = existing.get(item.source.id);
      if (!layer) {
        const template = buildLeafletTileTemplate(item.source);
        layer = L.tileLayer(template, {
          maxNativeZoom: item.source.maxZoom,
          maxZoom: 23,
          minZoom: item.source.minZoom,
          attribution: item.source.attribution,
          opacity: item.opacity,
          zIndex: zIdx,
          updateWhenZooming: false,
          keepBuffer: 3,
        });
        layer.addTo(map);
        existing.set(item.source.id, layer);
      } else {
        layer.setOpacity(item.opacity);
        layer.setZIndex(zIdx);
      }
    });
  }, [foregroundBaseLayers]);

  // Sync Uploaded GeoTIFF Imagery Overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = rasterLayersRef.current;
    const wantedIds = new Set(rasterOverlays.filter((r) => r.visible).map((r) => r.id));

    for (const [id, layer] of existing.entries()) {
      if (!wantedIds.has(id)) {
        layer.remove();
        existing.delete(id);
      }
    }

    for (const raster of rasterOverlays) {
      if (!raster.visible) continue;
      let layer = existing.get(raster.id);
      if (!layer) {
        layer = L.tileLayer(
          `/api/rasters/${encodeURIComponent(raster.id)}/tiles/{z}/{x}/{y}.png`,
          {
            opacity: raster.opacity,
            zIndex: 25,
            minZoom: 1,
            maxNativeZoom:
              raster.kind === 'mbtiles' && typeof raster.maxZoom === 'number'
                ? Math.max(1, Math.min(20, raster.maxZoom))
                : 20,
            maxZoom: 23,
            bounds: L.latLngBounds(
              [raster.bounds.south, raster.bounds.west],
              [raster.bounds.north, raster.bounds.east]
            ),
          }
        );
        layer.addTo(map);
        existing.set(raster.id, layer);
      } else {
        layer.setOpacity(raster.opacity);
      }
    }
  }, [rasterOverlays]);

  // Sync Offline Downloaded Tile Sets rendered straight from IndexedDB
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = offlineLayersRef.current;
    const wantedIds = new Set(downloadedTileSets.filter((s) => s.visible).map((s) => s.id));

    for (const [id, layer] of existing.entries()) {
      if (!wantedIds.has(id)) {
        layer.remove();
        existing.delete(id);
      }
    }

    for (const ts of downloadedTileSets) {
      if (!ts.visible) continue;
      let layer = existing.get(ts.id);
      if (!layer) {
        layer = new IndexedDBTileLayer(ts.id, ts.minZoom, ts.maxZoom, {
          opacity: ts.opacity,
          zIndex: 20,
          maxNativeZoom: ts.maxZoom,
          maxZoom: 23,
          bounds: L.latLngBounds(
            [ts.bounds.south, ts.bounds.west],
            [ts.bounds.north, ts.bounds.east]
          ),
        });
        layer.addTo(map);
        existing.set(ts.id, layer);
      } else {
        layer.setOpacity(ts.opacity);
      }
    }
  }, [downloadedTileSets]);

  // Sync Custom Vector & Contour Layers
  useEffect(() => {
    const group = vectorGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const layer of vectorLayers) {
      if (!layer.visible) continue;
      const geoLayer = L.geoJSON(layer.geojson as unknown as GeoJSON.GeoJsonObject, {
        filter: (feature) => isFeatureVisible(feature as unknown as GeoJsonFeature),
        style: (feature) => {
          const gf = feature as unknown as GeoJsonFeature | undefined;
          const props = (feature?.properties || {}) as Record<string, unknown>;
          const fColor = gf ? getEffectiveFeatureColor(layer, gf) : layer.color;
          const fWeight = gf ? getEffectiveFeatureWeight(layer, gf) : layer.weight;
          const fOpacity = gf ? getEffectiveFeatureOpacity(layer, gf) : layer.opacity;
          const isIndex = Boolean(props.isIndex);
          if (layer.kind === 'contours') {
            return {
              color: fColor,
              weight: isIndex ? Math.max(1.8, fWeight * 1.7) : Math.max(0.8, fWeight * 0.8),
              opacity: isIndex ? Math.min(1, fOpacity) : fOpacity * 0.72,
            };
          }
          if (layer.kind === 'deed') {
            const role = String(props.deedRole || '');
            if (role === 'closing-tie') {
              return {
                color: fColor,
                weight: Math.max(1.5, fWeight * 0.75),
                opacity: fOpacity * 0.75,
                dashArray: '6 5',
              };
            }
            if (role === 'call') {
              return {
                color: fColor,
                weight: layer.id === activeDeedTractId ? Math.max(2.6, fWeight + 0.4) : fWeight,
                opacity: fOpacity,
              };
            }
            return {
              color: fColor,
              weight: layer.id === activeDeedTractId ? Math.max(2.4, fWeight) : fWeight,
              opacity: fOpacity,
              fillColor: fColor,
              fillOpacity: fOpacity * 0.14,
            };
          }
          return {
            color: fColor,
            weight: fWeight,
            opacity: fOpacity,
            fillColor: fColor,
            fillRule: 'nonzero',
            fillOpacity: fOpacity * 0.18,
          };
        },
        pointToLayer: (feature, latlng) => {
          const gf = feature as unknown as GeoJsonFeature;
          const props = (feature?.properties || {}) as Record<string, unknown>;
          const fColor = getEffectiveFeatureColor(layer, gf);
          const fOpacity = getEffectiveFeatureOpacity(layer, gf);
          if (layer.kind === 'deed' && props.deedRole === 'pob') {
            return L.circleMarker(latlng, {
              radius: 4.5,
              color: '#ffffff',
              weight: 2,
              fillColor: fColor,
              fillOpacity: fOpacity,
            });
          }
          return L.circleMarker(latlng, {
            radius: 5.5,
            color: '#ffffff',
            weight: 2,
            fillColor: fColor,
            fillOpacity: fOpacity,
          });
        },
        onEachFeature: (feature, leafletLayer) => {
          const props = (feature.properties || {}) as Record<string, unknown>;
          const isMetric = printConfig.unitSystem === 'metric';
          const METERS_TO_FT = 3.280839895013123;
          const fmtElev = (m: number) =>
            isMetric
              ? `${m.toFixed(1)} m`
              : `${(m * METERS_TO_FT).toLocaleString(undefined, { maximumFractionDigits: 1 })} ft`;

          if (layer.kind === 'parcels') {
            const ownerText =
              typeof props.owner === 'string' && props.owner.trim()
                ? props.owner.trim()
                : 'Owner Not Listed';
            const parcelIdText =
              props.parcelId !== undefined && props.parcelId !== null
                ? String(props.parcelId).trim()
                : '';
            const acresVal =
              typeof props.acreage === 'number'
                ? props.acreage
                : props.acreage !== undefined && props.acreage !== null && props.acreage !== ''
                ? Number(props.acreage)
                : NaN;

            const tip = document.createElement('div');
            tip.className = 'space-y-0.5 max-w-[240px]';

            const ownerLine = document.createElement('div');
            ownerLine.className = 'font-semibold text-white truncate';
            ownerLine.textContent = ownerText;
            tip.appendChild(ownerLine);

            const parts: string[] = [];
            if (parcelIdText) parts.push(`ID: ${parcelIdText}`);
            if (Number.isFinite(acresVal)) parts.push(`${acresVal.toFixed(2)} ac`);
            if (parts.length > 0) {
              const metaLine = document.createElement('div');
              metaLine.className = 'font-mono text-[10px] text-slate-300';
              metaLine.textContent = parts.join(' · ');
              tip.appendChild(metaLine);
            }

            if (typeof props.siteAddress === 'string' && props.siteAddress.trim()) {
              const addrLine = document.createElement('div');
              addrLine.className = 'text-[10px] text-slate-300 truncate';
              addrLine.textContent = props.siteAddress.trim();
              tip.appendChild(addrLine);
            }

            leafletLayer.bindTooltip(tip, {
              sticky: true,
              direction: 'top',
              offset: [0, -8],
              className: 'parcel-hover-tooltip',
            });
            return;
          }

          if (layer.kind === 'deed') {
            leafletLayer.on('click', () => {
              if (toolModeRef.current === 'pan') {
                onSelectDeedTractRef.current(layer.id);
              }
            });
            if (props.deedRole === 'call' && props.platLabel) {
              leafletLayer.bindTooltip(`L${props.callNumber}: ${String(props.platLabel)}`, {
                sticky: true,
                direction: 'top',
                className: 'parcel-hover-tooltip',
              });
              return;
            }
            if (props.deedRole === 'closing-tie' && props.platLabel) {
              leafletLayer.bindTooltip(String(props.platLabel), {
                sticky: true,
                direction: 'top',
                className: 'parcel-hover-tooltip',
              });
              return;
            }
          }

          if (layer.kind === 'contours' && props.elevation !== undefined) {
            const label = `${props.elevation} ${props.units || 'ft'}${props.isIndex ? ' (Index)' : ''}`;
            leafletLayer.bindTooltip(label, {
              sticky: true,
              direction: 'top',
              className: 'contour-label-tooltip',
            });
          } else if (props.name || props.elevationMeters !== undefined || Array.isArray(props.vertexElevationsMeters)) {
            const container = document.createElement('div');
            container.className = 'text-xs space-y-1 min-w-[180px]';

            if (props.name) {
              const title = document.createElement('div');
              title.className = 'font-semibold text-slate-900 dark:text-slate-100';
              title.textContent = String(props.name);
              container.appendChild(title);
            }

            if (props.elevationLoading) {
              const loadingEl = document.createElement('div');
              loadingEl.className = 'text-[11px] font-mono text-blue-700 dark:text-blue-400';
              loadingEl.textContent = 'Sampling USGS 3DEP 1m DEM…';
              container.appendChild(loadingEl);
            } else if (typeof props.elevationMeters === 'number') {
              const elevRow = document.createElement('div');
              elevRow.className = 'text-[11px] font-mono text-slate-800 dark:text-slate-200';
              const m = props.elevationMeters;
              const ft = typeof props.elevationFeet === 'number' ? props.elevationFeet : m * METERS_TO_FT;
              elevRow.textContent = isMetric
                ? `Elevation: ${m.toFixed(2)} m (${ft.toLocaleString(undefined, { maximumFractionDigits: 1 })} ft)`
                : `Elevation: ${ft.toLocaleString(undefined, { maximumFractionDigits: 1 })} ft (${m.toFixed(2)} m)`;
              container.appendChild(elevRow);
            } else if (Array.isArray(props.vertexElevationsMeters)) {
              const vals = props.vertexElevationsMeters as Array<number | null>;
              const valid = vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
              if (valid.length > 0) {
                const summary = document.createElement('div');
                summary.className = 'text-[11px] font-mono text-slate-800 dark:text-slate-200';
                const minV = Math.min(...valid);
                const maxV = Math.max(...valid);
                summary.textContent = `Elev: ${fmtElev(minV)} – ${fmtElev(maxV)}`;
                if (typeof props.elevationGainMeters === 'number' && props.elevationGainMeters > 0) {
                  summary.textContent += ` · +${fmtElev(props.elevationGainMeters)}`;
                }
                container.appendChild(summary);

                const listBox = document.createElement('div');
                listBox.className =
                  'max-h-28 overflow-y-auto border-t border-slate-200 dark:border-slate-700 pt-1 mt-1 space-y-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300';
                vals.forEach((v, idx) => {
                  const row = document.createElement('div');
                  row.textContent = `V${idx + 1}: ${typeof v === 'number' ? fmtElev(v) : 'No DEM data'}`;
                  listBox.appendChild(row);
                });
                container.appendChild(listBox);
              }
            }

            if (props.elevationSource && !props.elevationLoading) {
              const src = document.createElement('div');
              src.className = 'text-[10px] text-slate-500 dark:text-slate-400';
              src.textContent = `Source: ${String(props.elevationSource)}`;
              container.appendChild(src);
            }

            if (props.description) {
              const desc = document.createElement('div');
              desc.className = 'text-slate-600 dark:text-slate-300 mt-0.5';
              desc.textContent = String(props.description);
              container.appendChild(desc);
            }
            leafletLayer.bindPopup(container);
          }
        },
      });
      geoLayer.addTo(group);
    }

    if (mapRef.current && contourLabelGroupRef.current) {
      rebuildContourLabels(mapRef.current, contourLabelGroupRef.current, vectorLayers);
    }
    if (mapRef.current && deedLabelGroupRef.current) {
      rebuildDeedPlatLabels(
        mapRef.current,
        deedLabelGroupRef.current,
        vectorLayers,
        activeDeedTractId,
        toolMode,
        deedSnapVertexIndex,
        (id) => onSelectDeedTractRef.current(id),
        (id, pob) => onSetDeedPobRef.current(id, pob)
      );
    }
    if (mapRef.current && savedParcelLabelGroupRef.current) {
      rebuildSavedParcelLabels(mapRef.current, savedParcelLabelGroupRef.current, vectorLayers);
    }
    if (mapRef.current && customFeatureLabelGroupRef.current) {
      rebuildCustomFeatureLabels(mapRef.current, customFeatureLabelGroupRef.current, vectorLayers);
    }
  }, [vectorLayers, printConfig.unitSystem, activeDeedTractId, toolMode, deedSnapVertexIndex]);

  // Sync Land Parcels Layer (Off by default; clickable to inspect or multi-select)
  useEffect(() => {
    const group = parcelGroupRef.current;
    const labelGroup = parcelLabelGroupRef.current;
    const map = mapRef.current;
    if (!group || !labelGroup || !map) return;

    group.clearLayers();
    labelGroup.clearLayers();

    if (!parcelConfig.enabled || parcels.length === 0) return;

    const placedLabels: Array<{ x: number; y: number }> = [];
    const showCentroidLabels = parcelConfig.showLabels && mapZoom >= 16;

    // Render larger tracts first so smaller enclave parcels sit on top and remain clickable
    const orderedParcels = [...parcels].sort((a, b) => {
      const aAc = typeof a.properties.acreage === 'number' ? a.properties.acreage : 0;
      const bAc = typeof b.properties.acreage === 'number' ? b.properties.acreage : 0;
      return bAc - aAc;
    });

    for (const parcel of orderedParcels) {
      const uid = parcel.properties.parcelUid;
      const isSelected = selectedParcelIds.has(uid);
      const isActive = activeParcelId === uid;

      const geoLayer = L.geoJSON(parcel as unknown as GeoJSON.GeoJsonObject, {
        style: () => ({
          color: isSelected ? '#d97706' : isActive ? '#0f172a' : parcelConfig.color,
          weight: isSelected ? 2.8 : isActive ? 2.3 : 1.35,
          opacity: isSelected || isActive ? 1 : parcelConfig.opacity,
          fillColor: isSelected ? '#f59e0b' : isActive ? '#0f172a' : parcelConfig.color,
          fillRule: 'nonzero',
          fillOpacity: isSelected
            ? 0.28
            : isActive
            ? 0.14
            : Math.min(0.12, parcelConfig.opacity * 0.08),
        }),
        onEachFeature: (_feat, leafletLayer) => {
          const props = parcel.properties;
          const tip = document.createElement('div');
          tip.className = 'space-y-0.5 max-w-[240px]';

          const ownerLine = document.createElement('div');
          ownerLine.className = 'font-semibold text-white truncate';
          ownerLine.textContent = props.owner || 'Owner Not Listed';
          tip.appendChild(ownerLine);

          const metaLine = document.createElement('div');
          metaLine.className = 'font-mono text-[10px] text-slate-300';
          const parts = [`ID: ${props.parcelId}`];
          if (typeof props.acreage === 'number') {
            parts.push(`${props.acreage.toFixed(2)} ac`);
          }
          metaLine.textContent = parts.join(' · ');
          tip.appendChild(metaLine);

          if (props.siteAddress) {
            const addrLine = document.createElement('div');
            addrLine.className = 'text-[10px] text-slate-300 truncate';
            addrLine.textContent = props.siteAddress;
            tip.appendChild(addrLine);
          }

          leafletLayer.bindTooltip(tip, {
            sticky: true,
            direction: 'top',
            offset: [0, -8],
            className: 'parcel-hover-tooltip',
          });

          leafletLayer.on('click', (e: L.LeafletMouseEvent) => {
            if (toolModeRef.current !== 'pan') return;
            L.DomEvent.stopPropagation(e);
            const ev = e.originalEvent;
            const toggleSel =
              parcelMultiSelectRef.current || Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey);
            onClickParcelRef.current(parcel, toggleSel);
          });
        },
      });

      geoLayer.addTo(group);
      if (isSelected || isActive) {
        geoLayer.bringToFront();
      }

      if (showCentroidLabels && placedLabels.length < 90) {
        const bounds = geoLayer.getBounds();
        if (bounds.isValid()) {
          const center = bounds.getCenter();
          const pt = map.latLngToContainerPoint(center);
          if (!placedLabels.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 76)) {
            placedLabels.push({ x: pt.x, y: pt.y });
            const el = document.createElement('div');
            el.className = 'parcel-centroid-label';
            el.style.position = 'absolute';
            el.style.left = '0';
            el.style.top = '0';
            el.style.transform = 'translate(-50%, -50%)';
            const ownerShort =
              parcel.properties.owner &&
              parcel.properties.owner !== 'Not Listed in Public GIS'
                ? parcel.properties.owner.slice(0, 22)
                : parcel.properties.parcelId.slice(0, 18);
            const acresStr =
              typeof parcel.properties.acreage === 'number'
                ? `${parcel.properties.acreage.toFixed(2)} ac`
                : '';
            const line1 = document.createElement('div');
            line1.textContent = ownerShort;
            el.appendChild(line1);
            if (acresStr) {
              const line2 = document.createElement('div');
              line2.style.fontFamily = 'var(--font-mono)';
              line2.style.fontSize = '9px';
              line2.textContent = acresStr;
              el.appendChild(line2);
            }
            const icon = L.divIcon({
              className: 'contour-index-label-icon',
              html: el,
              iconSize: [0, 0],
              iconAnchor: [0, 0],
            });
            L.marker(center, {
              icon,
              interactive: false,
              keyboard: false,
              zIndexOffset: 240,
            }).addTo(labelGroup);
          }
        }
      }
    }
  }, [parcelConfig, parcels, selectedParcelIds, activeParcelId, mapZoom]);

  // Sync AOI Selection Overlay
  useEffect(() => {
    const group = aoiGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!aoiBounds) return;

    const rect = L.rectangle(
      [
        [aoiBounds.south, aoiBounds.west],
        [aoiBounds.north, aoiBounds.east],
      ],
      {
        color: '#1d4ed8',
        weight: 2,
        dashArray: '6 4',
        fillColor: '#2563eb',
        fillOpacity: 0.1,
      }
    );
    rect.addTo(group);
  }, [aoiBounds]);

  // Sync Draggable Print Frame Overlay
  useEffect(() => {
    const group = printGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!printConfig.showFrame) return;

    const bounds = computePrintFrameBounds(printConfig);
    const rect = L.rectangle(
      [
        [bounds.south, bounds.west],
        [bounds.north, bounds.east],
      ],
      {
        color: '#0f172a',
        weight: 2,
        fillColor: '#0f172a',
        fillOpacity: 0.04,
      }
    );
    rect.addTo(group);

    // Center drag handle for Print Frame
    const handleIcon = L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;border-radius:9999px;background:#0f172a;color:#ffffff;border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;cursor:grab;font-size:11px;font-weight:700;">✛</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });

    const handle = L.marker([printConfig.center.lat, printConfig.center.lng], {
      icon: handleIcon,
      draggable: true,
    });

    const verbal = formatVerbalScale(printConfig.scaleDenominator, printConfig.unitSystem);
    handle.bindTooltip(
      `Print Sheet · 1:${printConfig.scaleDenominator.toLocaleString()} (${verbal}) · ${printConfig.crs.code}`,
      {
        direction: 'top',
        offset: [0, -14],
        className: 'print-frame-label',
      }
    );

    handle.on('drag', (e: L.LeafletEvent) => {
      const pos = (e.target as L.Marker).getLatLng();
      const previewBounds = computePrintFrameBounds({
        ...printConfig,
        center: { lat: pos.lat, lng: pos.lng },
      });
      rect.setBounds([
        [previewBounds.south, previewBounds.west],
        [previewBounds.north, previewBounds.east],
      ]);
    });

    handle.on('dragend', (e: L.LeafletEvent) => {
      const pos = (e.target as L.Marker).getLatLng();
      onUpdatePrintCenterRef.current({ lat: pos.lat, lng: pos.lng });
    });

    handle.addTo(group);
  }, [printConfig]);

  // Handle external fly-to / fit-bounds requests
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToRequest) return;
    if (flyToRequest.bounds) {
      map.fitBounds(
        [
          [flyToRequest.bounds.south, flyToRequest.bounds.west],
          [flyToRequest.bounds.north, flyToRequest.bounds.east],
        ],
        { padding: [48, 48], maxZoom: 20 }
      );
    } else if (flyToRequest.center) {
      map.setView([flyToRequest.center.lat, flyToRequest.center.lng], flyToRequest.zoom ?? map.getZoom());
    }
  }, [flyToRequest]);

  // Handle location search or direct "lat, lng" jump
  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) return;

    // Direct lat,lng detection
    const coordMatch = trimmed.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coordMatch) {
      const lat = Number(coordMatch[1]);
      const lng = Number(coordMatch[2]);
      if (lat >= -85 && lat <= 85 && lng >= -180 && lng <= 180) {
        mapRef.current?.setView([lat, lng], 14);
        setSearchOpen(false);
        return;
      }
    }

    setIsSearching(true);
    setSearchOpen(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(trimmed)}`);
      if (res.ok) {
        const data = (await res.json()) as SearchResult[];
        setSearchResults(data);
      } else {
        setSearchResults([]);
      }
    } catch {
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  const selectSearchResult = (item: SearchResult) => {
    const map = mapRef.current;
    if (!map) return;
    if (item.bbox) {
      map.fitBounds(
        [
          [item.bbox.south, item.bbox.west],
          [item.bbox.north, item.bbox.east],
        ],
        { maxZoom: 14 }
      );
    } else {
      map.setView([item.lat, item.lng], 14);
    }
    setSearchOpen(false);
    setSearchResults([]);
  };

  const approxScale = zoomToApproxScale(mapZoom, cursorCoords.lat);
  const isMoveMode = toolMode === 'deed-move';
  const isCrosshair = toolMode !== 'pan' && !isMoveMode;

  const cursorProjectedLabel = useMemo(() => {
    if (printConfig.crs.isGeographic) return null;
    try {
      const conv = proj4('EPSG:4326', printConfig.crs.proj4Meters);
      const [rx, ry] = conv.forward([cursorCoords.lng, cursorCoords.lat]);
      if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
      const scale = printConfig.unitSystem === 'imperial' ? US_SURVEY_FEET_PER_METER : 1;
      const unit = printConfig.unitSystem === 'imperial' ? 'ftUS' : 'm';
      return `${printConfig.crs.code} E ${Math.round(rx * scale).toLocaleString()} N ${Math.round(
        ry * scale
      ).toLocaleString()} ${unit}`;
    } catch {
      return null;
    }
  }, [cursorCoords.lat, cursorCoords.lng, printConfig.crs, printConfig.unitSystem]);

  const lastDraftElevLabel = useMemo(() => {
    for (let i = draftPoints.length - 1; i >= 0; i--) {
      const zM = draftPoints[i][2];
      if (typeof zM === 'number' && Number.isFinite(zM)) {
        return printConfig.unitSystem === 'metric'
          ? `V${i + 1}: ${zM.toFixed(1)} m (3DEP 1m)`
          : `V${i + 1}: ${(zM * 3.280839895013123).toLocaleString(undefined, {
              maximumFractionDigits: 1,
            })} ft (3DEP 1m)`;
      }
    }
    return null;
  }, [draftPoints, printConfig.unitSystem]);

  return (
    <div
      className={`relative flex-1 h-full min-w-0 bg-slate-200 dark:bg-slate-950 overflow-hidden ${
        isMoveMode ? 'mode-move' : isCrosshair ? 'mode-crosshair' : ''
      }`}
    >
      <div ref={containerRef} className="w-full h-full z-0" />

      {/* Top-Left Floating Location Search & Tool Strip */}
      <div className="absolute top-3.5 left-3.5 z-[400] flex flex-col gap-2 max-w-[calc(100%-28px)]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search Input */}
          <div className="relative">
            <form
              onSubmit={handleSearch}
              className="flex items-center bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md shadow-xs overflow-hidden"
            >
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 ml-2.5 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => setSearchOpen(true)}
                placeholder="Search place or lat, lng"
                className="w-52 sm:w-60 px-2 py-1.5 text-xs bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                  }}
                  aria-label="Clear search"
                  className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </form>

            {searchOpen && (searchResults.length > 0 || isSearching || !searchQuery.trim()) && (
              <div className="absolute top-full left-0 mt-1 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-md overflow-hidden z-50">
                {isSearching ? (
                  <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">Searching coordinates…</div>
                ) : searchResults.length > 0 ? (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
                    {searchResults.map((item, idx) => (
                      <li key={idx}>
                        <button
                          type="button"
                          onClick={() => selectSearchResult(item)}
                          className="w-full text-left px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{item.name}</div>
                          <div className="font-mono text-[11px] text-slate-400 dark:text-slate-500 tabular-nums mt-0.5">
                            {formatCoord(item.lat, 'lat')} · {formatCoord(item.lng, 'lng')}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="py-1.5">
                    <div className="px-3 py-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                      Quick US 3DEP 1m Presets
                    </div>
                    {PRESET_LOCATIONS.map((loc) => (
                      <button
                        key={loc.name}
                        type="button"
                        onClick={() => {
                          mapRef.current?.setView([loc.lat, loc.lng], loc.zoom);
                          setSearchOpen(false);
                        }}
                        className="w-full text-left px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                      >
                        <span>{loc.name}</span>
                        <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                          {loc.lat.toFixed(2)}, {loc.lng.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Interactive Map Tool Strip */}
          <div className="flex items-center bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md shadow-xs p-0.5 gap-0.5">
            {(
              [
                { id: 'pan', label: 'Pan', icon: MousePointer2 },
                { id: 'select-aoi', label: 'Select Area', icon: SquareDashed },
                { id: 'draw-marker', label: 'Point', icon: MapPin },
                { id: 'draw-line', label: 'Line', icon: Spline },
                { id: 'draw-polygon', label: 'Polygon', icon: Pentagon },
              ] as const
            ).map((tool) => {
              const Icon = tool.icon;
              const active = toolMode === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => onChangeToolMode(tool.id)}
                  title={tool.label}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{tool.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Mode Prompt Bar */}
        {toolMode === 'select-aoi' && (
          <div className="inline-flex items-center gap-3 self-start bg-slate-900 dark:border dark:border-slate-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>Click and drag on the map to define an Area of Interest</span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {toolMode === 'select-parcels' && (
          <div className="inline-flex items-center gap-3 self-start bg-teal-900 dark:border dark:border-teal-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>Click and drag a box on the map to select multiple parcels</span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="text-teal-200 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {(toolMode === 'draw-line' || toolMode === 'draw-polygon') && (
          <div className="inline-flex items-center gap-3 self-start bg-slate-900 dark:border dark:border-slate-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>
              Click to add vertices ({draftPoints.length} placed)
              {lastDraftElevLabel && (
                <span className="ml-2 font-mono text-emerald-300">· {lastDraftElevLabel}</span>
              )}
            </span>
            {((toolMode === 'draw-line' && draftPoints.length >= 2) ||
              (toolMode === 'draw-polygon' && draftPoints.length >= 3)) && (
              <button
                type="button"
                onClick={finishDrawing}
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded cursor-pointer"
              >
                <Check className="w-3 h-3" /> Finish
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                draftSessionRef.current++;
                draftPointsRef.current = [];
                setDraftPoints([]);
                onChangeToolMode('pan');
              }}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {toolMode === 'draw-marker' && (
          <div className="inline-flex items-center gap-3 self-start bg-slate-900 dark:border dark:border-slate-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>Click anywhere on the map to place a waypoint (samples USGS 3DEP 1m DEM)</span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {toolMode === 'deed-move' && (
          <div className="inline-flex items-center gap-3 self-start bg-slate-900 dark:border dark:border-slate-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>Click and drag anywhere on the map to slide the active deed tract onto topography</span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="px-2 py-0.5 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded cursor-pointer"
            >
              Done
            </button>
          </div>
        )}

        {toolMode === 'deed-snap' && (
          <div className="inline-flex items-center gap-3 self-start bg-amber-900 dark:border dark:border-amber-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>
              Click a parcel corner, drawn vertex, deed corner, or map point to snap{' '}
              {deedSnapVertexIndex === 0 ? 'POB (Corner 1)' : `Corner ${deedSnapVertexIndex + 1}`}
            </span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="text-amber-200 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {toolMode === 'deed-set-pob' && (
          <div className="inline-flex items-center gap-3 self-start bg-slate-900 dark:border dark:border-slate-700 text-white text-xs px-3 py-1.5 rounded-md shadow-sm">
            <span>Click anywhere on the map (or near a corner to snap) to set the Point of Beginning</span>
            <button
              type="button"
              onClick={() => onChangeToolMode('pan')}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Bottom-Left Live Coordinate & Scale Telemetry HUD */}
      <div className="absolute bottom-3.5 left-3.5 z-[400] bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-1.5 shadow-xs flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 dark:text-slate-200 font-mono tabular-nums max-w-[calc(100%-70px)]">
        <span>
          {formatCoord(cursorCoords.lat, 'lat')}, {formatCoord(cursorCoords.lng, 'lng')}
        </span>
        {cursorProjectedLabel && (
          <>
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
              |
            </span>
            <span className="text-blue-800 dark:text-blue-400">{cursorProjectedLabel}</span>
          </>
        )}
        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
          |
        </span>
        <span>
          Zoom {mapZoom}
          {mapZoom > baseLayer.maxZoom && (
            <span className="text-slate-400 dark:text-slate-500"> (overzoom)</span>
          )}
        </span>
        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
          |
        </span>
        <span>~1:{approxScale.toLocaleString()}</span>
      </div>

      {/* Bottom-Right Map Navigation Controls */}
      <div className="absolute bottom-8 right-3.5 z-[400] flex flex-col gap-1.5">
        <div className="flex flex-col bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md shadow-xs overflow-hidden divide-y divide-slate-200 dark:divide-slate-800">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            aria-label="Zoom in"
            title="Zoom in"
            className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            aria-label="Zoom out"
            title="Zoom out"
            className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            const c = mapRef.current?.getCenter();
            if (c) onUpdatePrintCenter({ lat: c.lat, lng: c.lng });
          }}
          aria-label="Center print frame on view"
          title="Center print frame here"
          className="w-9 h-9 bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md shadow-xs flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <Frame className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            mapRef.current?.fitBounds(USA_BOUNDS, { padding: [24, 24] });
          }}
          aria-label="Reset view to United States"
          title="Reset view to United States"
          className="w-9 h-9 bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-md shadow-xs flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <Compass className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
