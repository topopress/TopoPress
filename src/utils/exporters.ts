import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import proj4 from 'proj4';
import {
  buildBaseMapCssFilter,
  type BaseLayerSource,
  type BaseMapStyleConfig,
  type BoundingBox,
  type DownloadedTileSet,
  type PrintLayoutConfig,
  type RasterOverlay,
  type VectorLayer,
} from '../types/map';
import {
  computeDeedPlatLabelLayout,
  type DeedLabelTractInput,
} from './deedLabelLayout';
import { computeDeedTract } from './deedPlotter';
import { US_SURVEY_FEET_PER_METER } from './dxfExporter';
import {
  buildProxyTileUrl,
  computePrintFrameBounds,
  enumerateTilesForBbox,
  formatBytes,
  formatCoord,
  getPaperDimensionsIn,
  isVectorLayerInLegend,
  isVectorLayerOnPrint,
  lngLatToTileFloat,
  pickImperialScaleBarLength,
  pickOptimalPrintZoom,
  pickScaleBarLength,
  tileToBounds,
} from './geo';
import { getAllTilesForSet, saveTileSetWithBlobs } from './tileDb';
import {
  getEffectiveFeatureColor,
  getEffectiveFeatureOpacity,
  getEffectiveFeatureWeight,
  getFeatureCustomLabelText,
  getFeatureLabelAnchor,
  isFeatureLabelEnabled,
  isFeatureVisible,
} from './vectorFeatureStyles';

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function sanitizeFileSlug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50) || 'topopress_map'
  );
}

async function blobToImageBitmapOrImg(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

async function fetchImageFromUrl(url: string): Promise<HTMLImageElement | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.size < 20) return null;
    return await blobToImageBitmapOrImg(blob);
  } catch {
    return null;
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

function drawVectorsOnMapRect(
  ctx: CanvasRenderingContext2D,
  vectorLayers: VectorLayer[],
  bounds: BoundingBox,
  rectX: number,
  rectY: number,
  rectW: number,
  rectH: number,
  zoomRef: number,
  scaleFactor: number,
  includeContourLabels = true
) {
  const nwTile = lngLatToTileFloat(bounds.west, bounds.north, zoomRef);
  const seTile = lngLatToTileFloat(bounds.east, bounds.south, zoomRef);
  const tileSpanX = Math.max(1e-9, seTile.x - nwTile.x);
  const tileSpanY = Math.max(1e-9, seTile.y - nwTile.y);

  const project = (lng: number, lat: number): [number, number] => {
    const pt = lngLatToTileFloat(lng, lat, zoomRef);
    const px = rectX + ((pt.x - nwTile.x) / tileSpanX) * rectW;
    const py = rectY + ((pt.y - nwTile.y) / tileSpanY) * rectH;
    return [px, py];
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(rectX, rectY, rectW, rectH);
  ctx.clip();

  const zoomFontMult =
    scaleFactor === 1 ? Math.max(0.95, Math.min(1.5, 0.95 + (zoomRef - 12) * 0.1)) : 1;
  const labelFontPx = Math.round(9.2 * scaleFactor * zoomFontMult);
  const minLinePx = Math.max(48 * scaleFactor, labelFontPx * 5.2);
  const repeatPx = Math.max(210 * scaleFactor, labelFontPx * 22);
  const tangentWindow = Math.max(10 * scaleFactor, labelFontPx * 1.4);
  const edgePadX = Math.max(24 * scaleFactor, labelFontPx * 2.5);
  const edgePadY = Math.max(18 * scaleFactor, labelFontPx * 1.9);

  for (const layer of vectorLayers) {
    if (!layer.visible) continue;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const labelCandidates: Array<{
      x: number;
      y: number;
      text: string;
      angle: number;
      color: string;
    }> = [];
    const parcelLabelCandidates: Array<{ x: number; y: number; owner: string; acres: string }> = [];
    const customLabelCandidates: Array<{
      x: number;
      y: number;
      text: string;
      color: string;
      isPoint: boolean;
    }> = [];

    const collectLineLabelCandidates = (
      projectedPts: Array<[number, number]>,
      elevText: string,
      color: string
    ) => {
      if (projectedPts.length < 3) return;
      const cumLen: number[] = new Array(projectedPts.length);
      cumLen[0] = 0;
      for (let i = 1; i < projectedPts.length; i++) {
        cumLen[i] =
          cumLen[i - 1] +
          Math.hypot(
            projectedPts[i][0] - projectedPts[i - 1][0],
            projectedPts[i][1] - projectedPts[i - 1][1]
          );
      }
      const totalLen = cumLen[cumLen.length - 1];
      if (totalLen < minLinePx) return;

      const sampleAt = (dist: number): [number, number] => {
        const clamped = Math.max(0, Math.min(totalLen, dist));
        let lo = 0;
        let hi = cumLen.length - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (cumLen[mid] <= clamped) lo = mid;
          else hi = mid;
        }
        const seg = cumLen[hi] - cumLen[lo];
        const t = seg > 1e-6 ? (clamped - cumLen[lo]) / seg : 0;
        return [
          projectedPts[lo][0] + (projectedPts[hi][0] - projectedPts[lo][0]) * t,
          projectedPts[lo][1] + (projectedPts[hi][1] - projectedPts[lo][1]) * t,
        ];
      };

      const targetDists: number[] = [];
      if (totalLen < repeatPx * 1.35) {
        targetDists.push(totalLen * 0.5);
      } else {
        for (let d = repeatPx * 0.45; d <= totalLen - repeatPx * 0.35; d += repeatPx) {
          targetDists.push(d);
        }
      }

      for (const dist of targetDists) {
        const [mx, my] = sampleAt(dist);
        if (
          mx <= rectX + edgePadX ||
          mx >= rectX + rectW - edgePadX ||
          my <= rectY + edgePadY ||
          my >= rectY + rectH - edgePadY
        ) {
          continue;
        }
        const [x1, y1] = sampleAt(dist - tangentWindow);
        const [x2, y2] = sampleAt(dist + tangentWindow);
        const v1x = mx - x1;
        const v1y = my - y1;
        const v2x = x2 - mx;
        const v2y = y2 - my;
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 < 2 || l2 < 2) continue;
        if ((v1x * v2x + v1y * v2y) / (l1 * l2) < 0.35) continue;

        let angle = Math.atan2(y2 - y1, x2 - x1);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        labelCandidates.push({ x: mx, y: my, text: elevText, angle, color });
      }
    };

    layer.geojson.features.forEach((feature, featIdx) => {
      const geom = feature.geometry;
      if (!geom) return;
      if (!isFeatureVisible(feature)) return;

      const props = (feature.properties || {}) as Record<string, unknown>;
      const isIndex = Boolean(props.isIndex);
      const deedRole = layer.kind === 'deed' ? String(props.deedRole || '') : '';
      const fColor = getEffectiveFeatureColor(layer, feature);
      const fWeight = getEffectiveFeatureWeight(layer, feature);
      const fOpacity = getEffectiveFeatureOpacity(layer, feature);
      const baseWeight = Math.max(0.75, fWeight) * scaleFactor;

      ctx.globalAlpha = fOpacity;
      ctx.strokeStyle = fColor;
      ctx.fillStyle = fColor;
      ctx.lineWidth = layer.kind === 'contours' ? (isIndex ? baseWeight * 1.85 : baseWeight * 0.85) : baseWeight;

      const allowContourFeatureLabel =
        includeContourLabels && layer.kind === 'contours' && isFeatureLabelEnabled(layer, feature);
      const customLabelOverride =
        typeof props._labelText === 'string' ? props._labelText.trim() : '';

      if (geom.type === 'Point') {
        const [lng, lat] = geom.coordinates as [number, number];
        const [px, py] = project(lng, lat);
        if (layer.kind === 'deed' && deedRole === 'pob') {
          const d = 4.5 * scaleFactor;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(px, py - d);
          ctx.lineTo(px + d, py);
          ctx.lineTo(px, py + d);
          ctx.lineTo(px - d, py);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.4 * scaleFactor;
          ctx.stroke();
          ctx.restore();
        } else {
          const r = 4.5 * scaleFactor;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5 * scaleFactor;
          ctx.stroke();
          ctx.strokeStyle = fColor;
        }
      } else if (geom.type === 'LineString') {
        const coords = geom.coordinates as [number, number][];
        if (coords.length < 2) return;
        const projected: Array<[number, number]> = new Array(coords.length);
        ctx.save();
        if (deedRole === 'closing-tie') {
          ctx.setLineDash([6 * scaleFactor, 4.5 * scaleFactor]);
          ctx.globalAlpha = fOpacity * 0.75;
        }
        ctx.beginPath();
        coords.forEach(([lng, lat], idx) => {
          const pt = project(lng, lat);
          projected[idx] = pt;
          if (idx === 0) ctx.moveTo(pt[0], pt[1]);
          else ctx.lineTo(pt[0], pt[1]);
        });
        ctx.stroke();
        ctx.restore();

        if (allowContourFeatureLabel) {
          let elevText = customLabelOverride;
          if (!elevText && props.elevation !== undefined) {
            const elevNum = Number(props.elevation);
            if (Number.isFinite(elevNum)) {
              elevText = Number.isInteger(elevNum)
                ? String(elevNum)
                : String(Math.round(elevNum * 10) / 10);
            }
          }
          if (elevText) collectLineLabelCandidates(projected, elevText, fColor);
        }
      } else if (geom.type === 'MultiLineString') {
        const lines = geom.coordinates as [number, number][][];
        for (const coords of lines) {
          if (coords.length < 2) continue;
          const projected: Array<[number, number]> = new Array(coords.length);
          ctx.beginPath();
          coords.forEach(([lng, lat], idx) => {
            const pt = project(lng, lat);
            projected[idx] = pt;
            if (idx === 0) ctx.moveTo(pt[0], pt[1]);
            else ctx.lineTo(pt[0], pt[1]);
          });
          ctx.stroke();

          if (allowContourFeatureLabel) {
            let elevText = customLabelOverride;
            if (!elevText && props.elevation !== undefined) {
              const elevNum = Number(props.elevation);
              if (Number.isFinite(elevNum)) {
                elevText = Number.isInteger(elevNum)
                  ? String(elevNum)
                  : String(Math.round(elevNum * 10) / 10);
              }
            }
            if (elevText) collectLineLabelCandidates(projected, elevText, fColor);
          }
        }
      } else if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
        const polygons =
          geom.type === 'Polygon'
            ? [geom.coordinates as [number, number][][]]
            : (geom.coordinates as [number, number][][][]);
        let minPx = Infinity;
        let maxPx = -Infinity;
        let minPy = Infinity;
        let maxPy = -Infinity;
        for (const poly of polygons) {
          const outer = poly[0];
          if (!outer || outer.length < 3) continue;
          ctx.beginPath();
          outer.forEach(([lng, lat], idx) => {
            const [px, py] = project(lng, lat);
            if (px < minPx) minPx = px;
            if (px > maxPx) maxPx = px;
            if (py < minPy) minPy = py;
            if (py > maxPy) maxPy = py;
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.closePath();
          ctx.save();
          ctx.globalAlpha = fOpacity * (layer.kind === 'deed' ? 0.12 : 0.18);
          ctx.fill();
          ctx.restore();
          ctx.stroke();
        }

        if (
          layer.kind === 'parcels' &&
          isFeatureLabelEnabled(layer, feature) &&
          Number.isFinite(minPx) &&
          Math.max(maxPx - minPx, maxPy - minPy) >= 18 * scaleFactor
        ) {
          const rawOwner = typeof props.owner === 'string' ? props.owner.trim() : '';
          const rawParcelId =
            props.parcelId !== undefined && props.parcelId !== null
              ? String(props.parcelId).trim()
              : typeof props.name === 'string'
              ? props.name.trim()
              : '';
          const ownerShort = customLabelOverride
            ? customLabelOverride.slice(0, 28)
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

          if (ownerShort || acresStr) {
            parcelLabelCandidates.push({
              x: (minPx + maxPx) / 2,
              y: (minPy + maxPy) / 2,
              owner: ownerShort,
              acres: acresStr,
            });
          }
        }
      }

      if (
        (layer.kind === 'drawn' || layer.kind === 'imported') &&
        isFeatureLabelEnabled(layer, feature)
      ) {
        const anchor = getFeatureLabelAnchor(feature);
        if (anchor) {
          const [ax, ay] = project(anchor.lng, anchor.lat);
          const text = getFeatureCustomLabelText(layer, feature, featIdx);
          if (text) {
            customLabelCandidates.push({
              x: ax,
              y: ay,
              text: text.slice(0, 48),
              color: fColor,
              isPoint: geom.type === 'Point' || geom.type === 'MultiPoint',
            });
          }
        }
      }
    });

    // Draw de-cluttered saved parcel owner & acreage labels above polygon strokes
    if (parcelLabelCandidates.length > 0) {
      const placedParcelLabels: Array<{ x: number; y: number }> = [];
      const minSpacing = 70 * scaleFactor;
      const ownerPx = Math.max(8, Math.round(9.5 * scaleFactor * 10) / 10);
      const acresPx = Math.max(7.2, Math.round(8.5 * scaleFactor * 10) / 10);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255,255,255,0.96)';
      ctx.fillStyle = '#1e293b';

      for (const lbl of parcelLabelCandidates) {
        if (placedParcelLabels.some((p) => Math.hypot(p.x - lbl.x, p.y - lbl.y) < minSpacing)) {
          continue;
        }
        placedParcelLabels.push({ x: lbl.x, y: lbl.y });
        if (lbl.owner && lbl.acres) {
          ctx.font = `600 ${ownerPx}px "DM Sans", sans-serif`;
          ctx.lineWidth = Math.max(2.4, 2.8 * scaleFactor);
          ctx.strokeText(lbl.owner, lbl.x, lbl.y - acresPx * 0.65);
          ctx.fillText(lbl.owner, lbl.x, lbl.y - acresPx * 0.65);

          ctx.font = `600 ${acresPx}px "IBM Plex Mono", monospace`;
          ctx.lineWidth = Math.max(2.2, 2.5 * scaleFactor);
          ctx.strokeText(lbl.acres, lbl.x, lbl.y + ownerPx * 0.58);
          ctx.fillText(lbl.acres, lbl.x, lbl.y + ownerPx * 0.58);
        } else if (lbl.owner) {
          ctx.font = `600 ${ownerPx}px "DM Sans", sans-serif`;
          ctx.lineWidth = Math.max(2.4, 2.8 * scaleFactor);
          ctx.strokeText(lbl.owner, lbl.x, lbl.y);
          ctx.fillText(lbl.owner, lbl.x, lbl.y);
        } else if (lbl.acres) {
          ctx.font = `600 ${acresPx}px "IBM Plex Mono", monospace`;
          ctx.lineWidth = Math.max(2.2, 2.5 * scaleFactor);
          ctx.strokeText(lbl.acres, lbl.x, lbl.y);
          ctx.fillText(lbl.acres, lbl.x, lbl.y);
        }
      }
      ctx.restore();
    }

    // Draw custom labels for drawn / imported vector features
    if (customLabelCandidates.length > 0) {
      const placedCustom: Array<{ x: number; y: number }> = [];
      const minSpacing = 40 * scaleFactor;
      const customPx = Math.max(8, Math.round(9.5 * scaleFactor * 10) / 10);
      ctx.save();
      ctx.font = `600 ${customPx}px "DM Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = Math.max(2.4, 2.8 * scaleFactor);

      for (const lbl of customLabelCandidates) {
        if (placedCustom.some((p) => Math.hypot(p.x - lbl.x, p.y - lbl.y) < minSpacing)) {
          continue;
        }
        placedCustom.push({ x: lbl.x, y: lbl.y });
        const ly = lbl.isPoint ? lbl.y - 10 * scaleFactor : lbl.y;
        ctx.strokeText(lbl.text, lbl.x, ly);
        ctx.fillStyle = lbl.color;
        ctx.fillText(lbl.text, lbl.x, ly);
      }
      ctx.restore();
    }

    // Draw de-cluttered contour elevation labels
    if (labelCandidates.length > 0) {
      const placed: Array<{ x: number; y: number }> = [];
      const minSpacing = Math.max(66 * scaleFactor, labelFontPx * 6.5);
      ctx.font = `600 ${labelFontPx}px "IBM Plex Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const lbl of labelCandidates) {
        const tooClose = placed.some((p) => Math.hypot(p.x - lbl.x, p.y - lbl.y) < minSpacing);
        if (tooClose) continue;
        placed.push({ x: lbl.x, y: lbl.y });
        ctx.save();
        ctx.translate(lbl.x, lbl.y);
        ctx.rotate(lbl.angle);
        ctx.lineWidth = Math.max(2.5, 3 * scaleFactor * zoomFontMult);
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.strokeText(lbl.text, 0, 0);
        ctx.fillStyle = lbl.color;
        ctx.fillText(lbl.text, 0, 0);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // Draw collision-free recorded-plat call labels (with automatic leaders/pointers) & tract labels across all visible deed layers
  const visibleDeedLayers = vectorLayers.filter(
    (l) => l.visible && l.kind === 'deed' && Boolean(l.meta?.deedTract)
  );
  if (visibleDeedLayers.length > 0) {
    const callFontPx = Math.max(8, Math.round(9.5 * scaleFactor * 10) / 10);
    const deedLayoutInputs: DeedLabelTractInput[] = [];

    for (const layer of visibleDeedLayers) {
      const tract = layer.meta?.deedTract;
      if (!tract) continue;
      const computed = computeDeedTract(tract);
      const [cx, cy] = project(computed.centroidLatLng.lng, computed.centroidLatLng.lat);
      const polygonPx = computed.verticesLatLng.map((v) => {
        const [vx, vy] = project(v.lng, v.lat);
        return { x: vx, y: vy };
      });

      const boundaryFeat = layer.geojson.features.find(
        (f) => String((f.properties as Record<string, unknown> | null)?.deedRole || '') === 'boundary'
      );
      const showTractLabel = boundaryFeat
        ? isFeatureVisible(boundaryFeat) && isFeatureLabelEnabled(layer, boundaryFeat)
        : tract.showTractLabel !== false;
      const tractColor = boundaryFeat ? getEffectiveFeatureColor(layer, boundaryFeat) : layer.color;
      const customTractName =
        boundaryFeat && typeof (boundaryFeat.properties as Record<string, unknown> | null)?._labelText === 'string'
          ? String((boundaryFeat.properties as Record<string, unknown>)._labelText).trim()
          : '';

      const callFeaturesById = new Map<string, (typeof layer.geojson.features)[number]>();
      const callFeaturesByNum = new Map<number, (typeof layer.geojson.features)[number]>();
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
          const [x1, y1] = project(seg.startLatLng.lng, seg.startLatLng.lat);
          const [x2, y2] = project(seg.endLatLng.lng, seg.endLatLng.lat);
          const customCallText =
            callFeat && typeof (callFeat.properties as Record<string, unknown> | null)?._labelText === 'string'
              ? String((callFeat.properties as Record<string, unknown>)._labelText).trim()
              : '';
          return {
            index: seg.index,
            lineName: seg.lineName,
            platLabel: customCallText || seg.platLabel,
            color: callFeat ? getEffectiveFeatureColor(layer, callFeat) : layer.color,
            p1: { x: x1, y: y1 },
            p2: { x: x2, y: y2 },
          };
        })
        .filter((s): s is NonNullable<typeof s> => s !== null);

      deedLayoutInputs.push({
        tractId: layer.id,
        tractName: customTractName || tract.name,
        color: tractColor,
        showCallLabels: visibleLabeledSegments.length > 0,
        autoLeaderLabels: tract.autoLeaderLabels !== false,
        showTractLabel,
        acres: computed.acres,
        centroidPx: { x: cx, y: cy },
        polygonPx,
        segments: visibleLabeledSegments,
      });
    }

    ctx.save();
    ctx.font = `700 ${callFontPx}px "IBM Plex Mono", monospace`;
    const deedLayout = computeDeedPlatLabelLayout(deedLayoutInputs, {
      fontSizePx: callFontPx,
      scaleFactor,
      measureText: (txt, px) => {
        ctx.font = `700 ${px}px "IBM Plex Mono", monospace`;
        return ctx.measureText(txt).width;
      },
    });

    // 1. Tract Name & Acreage centroid labels
    for (const tLbl of deedLayout.tractLabels) {
      const titlePx = Math.max(9.5, Math.round(11 * scaleFactor * 10) / 10);
      const subPx = Math.max(8.5, Math.round(9.5 * scaleFactor * 10) / 10);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255,255,255,0.96)';
      ctx.fillStyle = tLbl.color;

      ctx.font = `700 ${titlePx}px "Plus Jakarta Sans", sans-serif`;
      ctx.lineWidth = Math.max(3, 3.6 * scaleFactor);
      ctx.strokeText(tLbl.name, tLbl.x, tLbl.y - subPx * 0.65);
      ctx.fillText(tLbl.name, tLbl.x, tLbl.y - subPx * 0.65);

      ctx.font = `600 ${subPx}px "IBM Plex Mono", monospace`;
      ctx.lineWidth = Math.max(2.6, 3.2 * scaleFactor);
      ctx.strokeText(tLbl.acreageText, tLbl.x, tLbl.y + subPx * 0.7);
      ctx.fillText(tLbl.acreageText, tLbl.x, tLbl.y + subPx * 0.7);
      ctx.restore();
    }

    // 2. Call labels (inline parallel + leader/pointer callouts)
    for (const lbl of deedLayout.callLabels) {
      if (lbl.mode === 'leader' && lbl.leader) {
        const { anchorX, anchorY, elbowX, elbowY, landingX, landingY, arrowDirX, arrowDirY } =
          lbl.leader;

        // White haloed leader shaft + horizontal landing
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(anchorX, anchorY);
        ctx.lineTo(elbowX, elbowY);
        ctx.lineTo(landingX, landingY);
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.lineWidth = Math.max(2.6, 3.2 * scaleFactor);
        ctx.stroke();

        ctx.strokeStyle = lbl.color;
        ctx.lineWidth = Math.max(1.0, 1.25 * scaleFactor);
        ctx.stroke();

        // Filled pointer arrowhead touching the segment midpoint
        const headLen = 7.2 * scaleFactor;
        const headHalfW = 3.0 * scaleFactor;
        const baseX = anchorX - arrowDirX * headLen;
        const baseY = anchorY - arrowDirY * headLen;
        const perpX = -arrowDirY;
        const perpY = arrowDirX;

        ctx.beginPath();
        ctx.moveTo(anchorX, anchorY);
        ctx.lineTo(baseX + perpX * headHalfW, baseY + perpY * headHalfW);
        ctx.lineTo(baseX - perpX * headHalfW, baseY - perpY * headHalfW);
        ctx.closePath();
        ctx.fillStyle = lbl.color;
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.lineWidth = Math.max(0.8, 0.9 * scaleFactor);
        ctx.stroke();
        ctx.fill();

        // Crisp callout badge box + horizontal text
        ctx.font = `700 ${callFontPx}px "IBM Plex Mono", monospace`;
        const measuredW = ctx.measureText(lbl.text).width;
        const padH = 4.5 * scaleFactor;
        const padV = 2.4 * scaleFactor;
        const boxW = measuredW + padH * 2;
        const boxH = callFontPx * 1.25 + padV * 2;
        const boxX = lbl.align === 'right' ? lbl.labelX - boxW : lbl.labelX;
        const boxY = lbl.labelY - boxH / 2;
        const radius = 2.5 * scaleFactor;

        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxW, boxH, radius);
        ctx.fillStyle = 'rgba(255,255,255,0.93)';
        ctx.fill();
        ctx.strokeStyle = lbl.color;
        ctx.lineWidth = Math.max(0.85, 1.0 * scaleFactor);
        ctx.stroke();

        ctx.textAlign = lbl.align === 'right' ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = lbl.color;
        const textX = lbl.align === 'right' ? lbl.labelX - padH : lbl.labelX + padH;
        ctx.fillText(lbl.text, textX, lbl.labelY);
        ctx.restore();
      } else {
        ctx.save();
        ctx.font = `700 ${callFontPx}px "IBM Plex Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2.6, 3.2 * scaleFactor);
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.fillStyle = lbl.color;
        ctx.translate(lbl.labelX, lbl.labelY);
        ctx.rotate(lbl.angleRad);
        ctx.strokeText(lbl.text, 0, 0);
        ctx.fillText(lbl.text, 0, 0);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  ctx.restore();
}

function boundsIntersect(a: BoundingBox, b: BoundingBox): boolean {
  return a.east > b.west && a.west < b.east && a.north > b.south && a.south < b.north;
}

export interface RenderPrintOptions {
  config: PrintLayoutConfig;
  baseLayer: BaseLayerSource;
  baseOpacity: number;
  baseMapStyle?: BaseMapStyleConfig;
  foregroundBaseLayers?: Array<{ source: BaseLayerSource; opacity: number }>;
  rasterOverlays?: RasterOverlay[];
  vectorLayers: VectorLayer[];
  onProgress?: (pct: number, message: string) => void;
}

export interface RenderedPrintSheet {
  canvas: HTMLCanvasElement;
  paperWidthIn: number;
  paperHeightIn: number;
  bounds: BoundingBox;
  zoomUsed: number;
  effectiveDpi: number;
}

export async function renderPrintSheetCanvas(
  options: RenderPrintOptions
): Promise<RenderedPrintSheet> {
  const {
    config,
    baseLayer,
    baseOpacity,
    baseMapStyle,
    foregroundBaseLayers = [],
    rasterOverlays = [],
    vectorLayers,
    onProgress,
  } = options;
  const dims = getPaperDimensionsIn(config);
  const bounds = computePrintFrameBounds(config);

  // Clamp canvas pixels to max 4600px on longest side to guarantee crispness & browser stability
  const maxCanvasPx = 4600;
  const rawW = dims.paperWidthIn * config.dpi;
  const rawH = dims.paperHeightIn * config.dpi;
  const shrink = Math.min(1, maxCanvasPx / Math.max(rawW, rawH));
  const effectiveDpi = config.dpi * shrink;

  const canvasW = Math.round(dims.paperWidthIn * effectiveDpi);
  const canvasH = Math.round(dims.paperHeightIn * effectiveDpi);
  const scaleFactor = effectiveDpi / 96;

  const marginPx = config.marginIn * effectiveDpi;
  const headerPx = dims.headerIn * effectiveDpi;
  const mapX = Math.round(marginPx);
  const mapY = Math.round(marginPx + headerPx);
  const mapW = Math.round(dims.mapWidthIn * effectiveDpi);
  const mapH = Math.round(dims.mapHeightIn * effectiveDpi);

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D canvas context for print rendering.');

  // Crisp paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Light map well background (pure white when fading base map so prints stay clean)
  ctx.fillStyle = baseOpacity < 0.999 ? '#ffffff' : '#f1f5f9';
  ctx.fillRect(mapX, mapY, mapW, mapH);

  // Determine optimal zoom for target pixel width
  const zoomUsed = pickOptimalPrintZoom(bounds, mapW, baseLayer.maxZoom);
  const nwTileF = lngLatToTileFloat(bounds.west, bounds.north, zoomUsed);
  const seTileF = lngLatToTileFloat(bounds.east, bounds.south, zoomUsed);

  const minTx = Math.floor(nwTileF.x);
  const maxTx = Math.floor(seTileF.x);
  const minTy = Math.floor(nwTileF.y);
  const maxTy = Math.floor(seTileF.y);

  const tileCoords: Array<{ x: number; y: number }> = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      tileCoords.push({ x: tx, y: ty });
    }
  }

  onProgress?.(5, `Fetching ${tileCoords.length} tiles at zoom ${zoomUsed}...`);

  const tileSpanX = Math.max(1e-9, seTileF.x - nwTileF.x);
  const tileSpanY = Math.max(1e-9, seTileF.y - nwTileF.y);

  let completed = 0;
  const images: Array<{ x: number; y: number; img: HTMLImageElement }> = [];

  if (baseOpacity > 0.001) {
    await runWithConcurrency(tileCoords, 6, async (tc) => {
      const url = buildProxyTileUrl(baseLayer, zoomUsed, tc.x, tc.y);
      const img = await fetchImageFromUrl(url);
      if (img) {
        images.push({ x: tc.x, y: tc.y, img });
      }
      completed++;
      const pct = 5 + Math.round((completed / Math.max(1, tileCoords.length)) * 75);
      onProgress?.(pct, `Compositing tiles (${completed}/${tileCoords.length})...`);
    });

    // Composite base tiles clipped cleanly to map neatline (with optional base map styling filter)
    const baseFilter = buildBaseMapCssFilter(baseMapStyle);
    ctx.save();
    ctx.beginPath();
    ctx.rect(mapX, mapY, mapW, mapH);
    ctx.clip();
    ctx.globalAlpha = baseOpacity;
    if (baseFilter !== 'none') {
      ctx.filter = baseFilter;
    }

    for (const item of images) {
      const dx = mapX + ((item.x - nwTileF.x) / tileSpanX) * mapW;
      const dy = mapY + ((item.y - nwTileF.y) / tileSpanY) * mapH;
      const dw = (1 / tileSpanX) * mapW + 0.75; // +0.75px prevents hairline seams
      const dh = (1 / tileSpanY) * mapH + 0.75;
      ctx.drawImage(item.img, dx, dy, dw, dh);
    }
    ctx.restore();
  } else {
    onProgress?.(78, 'Skipping 0% transparent background base layer…');
  }

  // Composite foreground base / USGS overlay layers above the background base tiles
  const activeForegrounds = foregroundBaseLayers.filter((fg) => fg.opacity > 0);
  for (let fgIdx = 0; fgIdx < activeForegrounds.length; fgIdx++) {
    const fg = activeForegrounds[fgIdx];
    const fgZoom = pickOptimalPrintZoom(bounds, mapW, fg.source.maxZoom);
    const fgNw = lngLatToTileFloat(bounds.west, bounds.north, fgZoom);
    const fgSe = lngLatToTileFloat(bounds.east, bounds.south, fgZoom);
    const fgMinTx = Math.floor(fgNw.x);
    const fgMaxTx = Math.floor(fgSe.x);
    const fgMinTy = Math.floor(fgNw.y);
    const fgMaxTy = Math.floor(fgSe.y);
    const fgSpanX = Math.max(1e-9, fgSe.x - fgNw.x);
    const fgSpanY = Math.max(1e-9, fgSe.y - fgNw.y);
    const fgCoords: Array<{ x: number; y: number }> = [];
    for (let ty = fgMinTy; ty <= fgMaxTy; ty++) {
      for (let tx = fgMinTx; tx <= fgMaxTx; tx++) {
        fgCoords.push({ x: tx, y: ty });
      }
    }
    onProgress?.(
      80 + Math.round(((fgIdx + 1) / (activeForegrounds.length + 1)) * 4),
      `Compositing foreground layer: ${fg.source.name}…`
    );
    const fgImgs: Array<{ x: number; y: number; img: HTMLImageElement }> = [];
    await runWithConcurrency(fgCoords, 6, async (tc) => {
      const url = buildProxyTileUrl(fg.source, fgZoom, tc.x, tc.y);
      const img = await fetchImageFromUrl(url);
      if (img && img.naturalWidth > 1) {
        fgImgs.push({ x: tc.x, y: tc.y, img });
      }
    });
    if (fgImgs.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(mapX, mapY, mapW, mapH);
      ctx.clip();
      ctx.globalAlpha = fg.opacity;
      for (const item of fgImgs) {
        const dx = mapX + ((item.x - fgNw.x) / fgSpanX) * mapW;
        const dy = mapY + ((item.y - fgNw.y) / fgSpanY) * mapH;
        const dw = (1 / fgSpanX) * mapW + 0.75;
        const dh = (1 / fgSpanY) * mapH + 0.75;
        ctx.drawImage(item.img, dx, dy, dw, dh);
      }
      ctx.restore();
    }
  }

  // Composite visible GeoTIFF imagery overlays above base tiles
  const activeRasters = rasterOverlays.filter(
    (r) => r.visible && r.opacity > 0 && boundsIntersect(r.bounds, bounds)
  );
  if (activeRasters.length > 0) {
    onProgress?.(82, 'Compositing GeoTIFF imagery overlays...');
    for (const raster of activeRasters) {
      const overlayImgs: Array<{ x: number; y: number; img: HTMLImageElement }> = [];
      const overlappingCoords = tileCoords.filter((tc) =>
        boundsIntersect(tileToBounds(tc.x, tc.y, zoomUsed), raster.bounds)
      );
      await runWithConcurrency(overlappingCoords, 6, async (tc) => {
        const url = `/api/rasters/${encodeURIComponent(raster.id)}/tiles/${zoomUsed}/${tc.x}/${tc.y}.png`;
        const img = await fetchImageFromUrl(url);
        if (img && img.naturalWidth > 1) {
          overlayImgs.push({ x: tc.x, y: tc.y, img });
        }
      });
      if (overlayImgs.length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(mapX, mapY, mapW, mapH);
        ctx.clip();
        ctx.globalAlpha = raster.opacity;
        for (const item of overlayImgs) {
          const dx = mapX + ((item.x - nwTileF.x) / tileSpanX) * mapW;
          const dy = mapY + ((item.y - nwTileF.y) / tileSpanY) * mapH;
          const dw = (1 / tileSpanX) * mapW + 0.75;
          const dh = (1 / tileSpanY) * mapH + 0.75;
          ctx.drawImage(item.img, dx, dy, dw, dh);
        }
        ctx.restore();
      }
    }
  }

  // Draw selected vector & USGS 3DEP contour layers for print
  onProgress?.(86, 'Rendering vector & contour overlays...');
  const printVectors = vectorLayers
    .filter((v) => isVectorLayerOnPrint(v, config))
    .map((v) => ({ ...v, visible: true }));
  drawVectorsOnMapRect(
    ctx,
    printVectors,
    bounds,
    mapX,
    mapY,
    mapW,
    mapH,
    zoomUsed,
    scaleFactor,
    config.showContourLabels !== false
  );

  // Optional Coordinate Grid & Neatline Border Tick Marks (in selected CRS & units)
  const isImperial = config.unitSystem === 'imperial';
  const crs = config.crs;
  const projUnitScale = crs.isGeographic ? 1 : isImperial ? US_SURVEY_FEET_PER_METER : 1;
  const projUnitSuffix = crs.isGeographic ? '°' : isImperial ? 'ftUS' : 'm';

  // Helper to map (lng, lat) to print canvas pixels
  const lngLatToCanvas = (lng: number, lat: number): [number, number] => {
    const pt = lngLatToTileFloat(lng, lat, zoomUsed);
    return [
      mapX + ((pt.x - nwTileF.x) / tileSpanX) * mapW,
      mapY + ((pt.y - nwTileF.y) / tileSpanY) * mapH,
    ];
  };

  let projConverter: {
    forward: (coords: [number, number]) => [number, number];
    inverse: (coords: [number, number]) => [number, number];
  } | null = null;
  if (!crs.isGeographic || crs.code !== 'EPSG:4326') {
    try {
      const conv = proj4('EPSG:4326', crs.proj4Meters);
      projConverter = {
        forward: (c) => conv.forward(c),
        inverse: (c) => conv.inverse(c),
      };
    } catch {
      projConverter = null;
    }
  }

  const pickGridStep = (span: number): number => {
    const candidates = [
      10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000,
      100000, 200000, 250000, 500000, 1000000, 2000000,
    ];
    const target = span / 4.2;
    let best = candidates[candidates.length - 1];
    let bestDiff = Infinity;
    for (const c of candidates) {
      const diff = Math.abs(c - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = c;
      }
    }
    return best;
  };

  const formatProjectedTick = (val: number, axis: 'E' | 'N'): string => {
    const rounded = Math.round(val);
    return `${rounded.toLocaleString()} ${axis}`;
  };

  if (config.showGraticule) {
    ctx.save();
    let drewProjectedGrid = false;

    if (!crs.isGeographic && projConverter) {
      try {
        // Compute projected extents across perimeter of print frame
        const perimeterSamples: [number, number][] = [];
        for (let i = 0; i <= 8; i++) {
          const f = i / 8;
          const lng = bounds.west + f * (bounds.east - bounds.west);
          const lat = bounds.south + f * (bounds.north - bounds.south);
          perimeterSamples.push([lng, bounds.north], [lng, bounds.south], [bounds.west, lat], [bounds.east, lat]);
        }
        let minE = Infinity;
        let maxE = -Infinity;
        let minN = Infinity;
        let maxN = -Infinity;
        let validCount = 0;
        for (const [lng, lat] of perimeterSamples) {
          const [rx, ry] = projConverter.forward([lng, lat]);
          const e = rx * projUnitScale;
          const n = ry * projUnitScale;
          if (Number.isFinite(e) && Number.isFinite(n)) {
            validCount++;
            if (e < minE) minE = e;
            if (e > maxE) maxE = e;
            if (n < minN) minN = n;
            if (n > maxN) maxN = n;
          }
        }

        const spanE = maxE - minE;
        const spanN = maxN - minN;
        if (validCount >= 16 && spanE > 1 && spanN > 1 && spanE < 1e9 && spanN < 1e9) {
          const stepE = pickGridStep(spanE);
          const stepN = pickGridStep(spanN);
          const firstE = Math.ceil(minE / stepE) * stepE;
          const firstN = Math.ceil(minN / stepN) * stepN;

          const eastingValues: number[] = [];
          for (let e = firstE; e <= maxE && eastingValues.length < 12; e += stepE) {
            eastingValues.push(e);
          }
          const northingValues: number[] = [];
          for (let n = firstN; n <= maxN && northingValues.length < 12; n += stepN) {
            northingValues.push(n);
          }

          // Helper to trace a projected grid line and find intersections with top/bottom/left/right neatlines
          const sampleLine = (pts: Array<[number, number]>): Array<[number, number]> => {
            const out: Array<[number, number]> = [];
            for (const [e, n] of pts) {
              const [lng, lat] = projConverter!.inverse([e / projUnitScale, n / projUnitScale]);
              if (Number.isFinite(lng) && Number.isFinite(lat)) {
                out.push(lngLatToCanvas(lng, lat));
              }
            }
            return out;
          };

          const intersectHorizontal = (
            poly: Array<[number, number]>,
            targetY: number
          ): number | null => {
            for (let i = 0; i < poly.length - 1; i++) {
              const [x1, y1] = poly[i];
              const [x2, y2] = poly[i + 1];
              if ((y1 <= targetY && y2 >= targetY) || (y1 >= targetY && y2 <= targetY)) {
                const dy = y2 - y1;
                if (Math.abs(dy) < 1e-6) continue;
                const t = (targetY - y1) / dy;
                const ix = x1 + t * (x2 - x1);
                if (ix >= mapX + 2 && ix <= mapX + mapW - 2) return ix;
              }
            }
            return null;
          };

          const intersectVertical = (
            poly: Array<[number, number]>,
            targetX: number
          ): number | null => {
            for (let i = 0; i < poly.length - 1; i++) {
              const [x1, y1] = poly[i];
              const [x2, y2] = poly[i + 1];
              if ((x1 <= targetX && x2 >= targetX) || (x1 >= targetX && x2 <= targetX)) {
                const dx = x2 - x1;
                if (Math.abs(dx) < 1e-6) continue;
                const t = (targetX - x1) / dx;
                const iy = y1 + t * (y2 - y1);
                if (iy >= mapY + 2 && iy <= mapY + mapH - 2) return iy;
              }
            }
            return null;
          };

          const padN = spanN * 0.15;
          const padE = spanE * 0.15;
          const eLines = eastingValues.map((e) => {
            const pts: Array<[number, number]> = [];
            for (let s = 0; s <= 12; s++) {
              const n = minN - padN + (s / 12) * (spanN + padN * 2);
              pts.push([e, n]);
            }
            return { val: e, poly: sampleLine(pts) };
          });
          const nLines = northingValues.map((n) => {
            const pts: Array<[number, number]> = [];
            for (let s = 0; s <= 12; s++) {
              const e = minE - padE + (s / 12) * (spanE + padE * 2);
              pts.push([e, n]);
            }
            return { val: n, poly: sampleLine(pts) };
          });

          // Draw clipped dashed projected grid lines inside the neatline
          ctx.save();
          ctx.beginPath();
          ctx.rect(mapX, mapY, mapW, mapH);
          ctx.clip();
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.24)';
          ctx.lineWidth = Math.max(0.75, 0.6 * scaleFactor);
          ctx.setLineDash([4 * scaleFactor, 4 * scaleFactor]);

          for (const line of [...eLines, ...nLines]) {
            if (line.poly.length < 2) continue;
            ctx.beginPath();
            line.poly.forEach(([px, py], idx) => {
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.stroke();
          }
          ctx.restore();

          // Draw border tick marks and projected Easting/Northing labels
          ctx.font = `500 ${Math.round(7.2 * scaleFactor)}px "IBM Plex Mono", monospace`;
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1 * scaleFactor;
          const tickLen = 5 * scaleFactor;

          let placedTicks = 0;
          const minHorizGap = 58 * scaleFactor;
          let lastBottomLabelX = -Infinity;

          for (const line of eLines) {
            const topX = intersectHorizontal(line.poly, mapY);
            const botX = intersectHorizontal(line.poly, mapY + mapH);
            if (topX !== null) {
              ctx.beginPath();
              ctx.moveTo(topX, mapY);
              ctx.lineTo(topX, mapY - tickLen);
              ctx.stroke();
              placedTicks++;
            }
            if (botX !== null) {
              ctx.beginPath();
              ctx.moveTo(botX, mapY + mapH);
              ctx.lineTo(botX, mapY + mapH + tickLen);
              ctx.stroke();
              placedTicks++;
              if (botX - lastBottomLabelX >= minHorizGap) {
                lastBottomLabelX = botX;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillText(
                  formatProjectedTick(line.val, 'E'),
                  botX,
                  mapY + mapH + tickLen + 2 * scaleFactor
                );
              }
            }
          }

          const minVertGap = 52 * scaleFactor;
          let lastLeftLabelY = -Infinity;

          for (const line of nLines) {
            const leftY = intersectVertical(line.poly, mapX);
            const rightY = intersectVertical(line.poly, mapX + mapW);
            if (rightY !== null) {
              ctx.beginPath();
              ctx.moveTo(mapX + mapW, rightY);
              ctx.lineTo(mapX + mapW + tickLen, rightY);
              ctx.stroke();
              placedTicks++;
            }
            if (leftY !== null) {
              ctx.beginPath();
              ctx.moveTo(mapX, leftY);
              ctx.lineTo(mapX - tickLen, leftY);
              ctx.stroke();
              placedTicks++;
              if (Math.abs(leftY - lastLeftLabelY) >= minVertGap) {
                lastLeftLabelY = leftY;
                ctx.save();
                ctx.translate(mapX - tickLen - 3 * scaleFactor, leftY);
                ctx.rotate(-Math.PI / 2);
                ctx.textAlign = 'center';
                ctx.textBaseline = 'bottom';
                ctx.fillText(formatProjectedTick(line.val, 'N'), 0, 0);
                ctx.restore();
              }
            }
          }

          if (placedTicks >= 2) {
            drewProjectedGrid = true;
          }
        }
      } catch {
        drewProjectedGrid = false;
      }
    }

    // Standard Geographic (WGS84 / NAD Geographic) or fallback evenly-spaced border ticks
    if (!drewProjectedGrid) {
      const numCols = 4;
      const numRows = 4;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
      ctx.lineWidth = Math.max(0.75, 0.6 * scaleFactor);
      ctx.setLineDash([4 * scaleFactor, 4 * scaleFactor]);

      for (let i = 1; i < numCols; i++) {
        const gx = mapX + (i / numCols) * mapW;
        ctx.beginPath();
        ctx.moveTo(gx, mapY);
        ctx.lineTo(gx, mapY + mapH);
        ctx.stroke();
      }
      for (let j = 1; j < numRows; j++) {
        const gy = mapY + (j / numRows) * mapH;
        ctx.beginPath();
        ctx.moveTo(mapX, gy);
        ctx.lineTo(mapX + mapW, gy);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      ctx.font = `500 ${Math.round(7.4 * scaleFactor)}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = '#334155';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1 * scaleFactor;
      const tickLen = 5 * scaleFactor;

      for (let i = 0; i <= numCols; i++) {
        const frac = i / numCols;
        const gx = mapX + frac * mapW;
        const lng = bounds.west + frac * (bounds.east - bounds.west);
        let label = formatCoord(lng, 'lng');
        if (projConverter) {
          try {
            const [rx] = projConverter.forward([lng, bounds.south]);
            if (Number.isFinite(rx)) {
              label = crs.isGeographic
                ? formatCoord(rx, 'lng')
                : formatProjectedTick(rx * projUnitScale, 'E');
            }
          } catch {
            // keep geographic label
          }
        }
        ctx.beginPath();
        ctx.moveTo(gx, mapY);
        ctx.lineTo(gx, mapY - tickLen);
        ctx.moveTo(gx, mapY + mapH);
        ctx.lineTo(gx, mapY + mapH + tickLen);
        ctx.stroke();
        ctx.textAlign = i === 0 ? 'left' : i === numCols ? 'right' : 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(label, gx, mapY + mapH + tickLen + 2 * scaleFactor);
      }

      for (let j = 0; j <= numRows; j++) {
        const frac = j / numRows;
        const gy = mapY + frac * mapH;
        const lat = bounds.north - frac * (bounds.north - bounds.south);
        let label = formatCoord(lat, 'lat');
        if (projConverter) {
          try {
            const [, ry] = projConverter.forward([bounds.west, lat]);
            if (Number.isFinite(ry)) {
              label = crs.isGeographic
                ? formatCoord(ry, 'lat')
                : formatProjectedTick(ry * projUnitScale, 'N');
            }
          } catch {
            // keep geographic label
          }
        }
        ctx.beginPath();
        ctx.moveTo(mapX, gy);
        ctx.lineTo(mapX - tickLen, gy);
        ctx.moveTo(mapX + mapW, gy);
        ctx.lineTo(mapX + mapW + tickLen, gy);
        ctx.stroke();
        ctx.save();
        ctx.translate(mapX - tickLen - 3 * scaleFactor, gy);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = j === 0 ? 'right' : j === numRows ? 'left' : 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  // Cartographic double neatline border
  ctx.save();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = Math.max(1.5, 1.4 * scaleFactor);
  ctx.strokeRect(mapX, mapY, mapW, mapH);
  ctx.lineWidth = Math.max(0.75, 0.55 * scaleFactor);
  const outerOffset = 3 * scaleFactor;
  ctx.strokeRect(
    mapX - outerOffset,
    mapY - outerOffset,
    mapW + outerOffset * 2,
    mapH + outerOffset * 2
  );
  ctx.restore();

  // Optional Company Logo loading
  let logoImg: HTMLImageElement | null = null;
  if (config.showLogo && config.logoDataUrl) {
    logoImg = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = config.logoDataUrl!;
    });
  }

  // Draw Company Logo in header-left / header-right / map-corner
  let headerLeftX = mapX;
  let headerRightX = mapX + mapW;

  if (logoImg && logoImg.naturalWidth > 0 && logoImg.naturalHeight > 0) {
    const aspect = logoImg.naturalWidth / logoImg.naturalHeight;
    if (config.logoPosition === 'header-left' || config.logoPosition === 'header-right') {
      const maxH = Math.max(24 * scaleFactor, headerPx * 0.72);
      const maxW = Math.min(mapW * 0.24, 170 * scaleFactor);
      let drawH = maxH;
      let drawW = drawH * aspect;
      if (drawW > maxW) {
        drawW = maxW;
        drawH = drawW / aspect;
      }
      const drawY = mapY - 8 * scaleFactor - drawH;
      if (config.logoPosition === 'header-left') {
        ctx.drawImage(logoImg, mapX, drawY, drawW, drawH);
        headerLeftX = mapX + drawW + 12 * scaleFactor;
      } else {
        const drawX = mapX + mapW - drawW;
        ctx.drawImage(logoImg, drawX, drawY, drawW, drawH);
        headerRightX = drawX - 12 * scaleFactor;
      }
    } else if (config.logoPosition === 'map-corner') {
      const maxH = Math.min(mapH * 0.14, 56 * scaleFactor);
      const maxW = Math.min(mapW * 0.24, 160 * scaleFactor);
      let drawH = maxH;
      let drawW = drawH * aspect;
      if (drawW > maxW) {
        drawW = maxW;
        drawH = drawW / aspect;
      }
      const inset = 12 * scaleFactor;
      const drawX = mapX + mapW - drawW - inset;
      const drawY = mapY + mapH - drawH - inset;
      ctx.save();
      ctx.drawImage(logoImg, drawX, drawY, drawW, drawH);
      ctx.restore();
    }
  }

  // Verbal scale in selected display unit system (shown with bottom scale bar)
  const verbalScale = isImperial
    ? config.scaleDenominator / 12 >= 5280
      ? `1 in = ${(config.scaleDenominator / 12 / 5280).toFixed(2)} mi`
      : `1 in = ${Math.round(config.scaleDenominator / 12).toLocaleString()} ft`
    : config.scaleDenominator / 100 >= 1000
    ? `1 cm = ${(config.scaleDenominator / 100 / 1000).toFixed(2)} km`
    : `1 cm = ${Math.round(config.scaleDenominator / 100).toLocaleString()} m`;

  const titlePos = config.titlePosition ?? 'header-left';
  const marginaliaPos = config.marginaliaPosition ?? 'footer-center';

  // Prepare Marginalia text lines once
  const crsUnitBadge = crs.isGeographic ? 'Deg' : projUnitSuffix;
  const crsShortName = crs.name.length > 42 ? `${crs.name.slice(0, 41)}…` : crs.name;
  const marginaliaLine1 = `1:${config.scaleDenominator.toLocaleString()}  ·  ${crsShortName} (${crs.code}, ${crsUnitBadge})  ·  ${baseLayer.name}`;

  let centerText = `Center ${formatCoord(config.center.lat, 'lat')}, ${formatCoord(config.center.lng, 'lng')}`;
  if (!crs.isGeographic && projConverter) {
    try {
      const [ce, cn] = projConverter.forward([config.center.lng, config.center.lat]);
      if (Number.isFinite(ce) && Number.isFinite(cn)) {
        centerText = `Center E ${Math.round(ce * projUnitScale).toLocaleString()} ${projUnitSuffix}, N ${Math.round(cn * projUnitScale).toLocaleString()} ${projUnitSuffix}`;
      }
    } catch {
      // keep geographic center fallback
    }
  }
  const marginaliaLine2 = `${baseLayer.attribution}  ·  ${centerText}`;

  // If Marginalia is placed in Header Right, draw it cleanly in the top-right header
  let headerRightAvailableX = headerRightX;
  if (marginaliaPos === 'header-right') {
    ctx.save();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0f172a';
    ctx.font = `600 ${Math.round(9.8 * scaleFactor)}px "IBM Plex Mono", monospace`;
    const mLine1W = ctx.measureText(marginaliaLine1).width;
    ctx.fillText(marginaliaLine1, headerRightX, mapY - 25 * scaleFactor);

    ctx.fillStyle = '#64748b';
    ctx.font = `400 ${Math.round(8.8 * scaleFactor)}px "DM Sans", sans-serif`;
    const mLine2W = ctx.measureText(marginaliaLine2).width;
    ctx.fillText(marginaliaLine2, headerRightX, mapY - 10 * scaleFactor);
    ctx.restore();

    headerRightAvailableX = headerRightX - Math.max(mLine1W, mLine2W) - 16 * scaleFactor;
  }

  // Title & Subtitle (configurable placement: header-left | header-center | header-right | map-corner)
  const cleanTitle = config.title.trim();
  const cleanSubtitle = config.subtitle.trim();
  if (cleanTitle || cleanSubtitle) {
    ctx.save();
    const titleFont = `700 ${Math.round(19 * scaleFactor)}px "Plus Jakarta Sans", sans-serif`;
    const subFont = `400 ${Math.round(11.5 * scaleFactor)}px "DM Sans", sans-serif`;

    if (titlePos === 'map-corner') {
      ctx.font = titleFont;
      const titleW = cleanTitle ? ctx.measureText(cleanTitle).width : 0;
      ctx.font = subFont;
      const subW = cleanSubtitle ? ctx.measureText(cleanSubtitle).width : 0;
      const padX = 13 * scaleFactor;
      const padY = 10 * scaleFactor;
      const boxW = Math.min(mapW * 0.68, Math.max(titleW, subW) + padX * 2);
      const titleLineH = 21 * scaleFactor;
      const subLineH = 13.5 * scaleFactor;
      const lineGap = cleanTitle && cleanSubtitle ? 5 * scaleFactor : 0;
      const boxH =
        padY * 2 +
        (cleanTitle ? titleLineH : 0) +
        (cleanSubtitle ? subLineH : 0) +
        lineGap;
      const inset = 12 * scaleFactor;
      const bx = mapX + inset;
      const by = mapY + inset;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
      ctx.lineWidth = Math.max(0.9, 0.8 * scaleFactor);
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      let ty = by + padY;
      if (cleanTitle) {
        ctx.fillStyle = '#0f172a';
        ctx.font = titleFont;
        ctx.fillText(cleanTitle, bx + padX, ty, boxW - padX * 2);
        ty += titleLineH + lineGap;
      }
      if (cleanSubtitle) {
        ctx.fillStyle = '#475569';
        ctx.font = subFont;
        ctx.fillText(cleanSubtitle, bx + padX, ty, boxW - padX * 2);
      }
    } else {
      const tx =
        titlePos === 'header-center'
          ? mapX + mapW * 0.5
          : titlePos === 'header-right'
          ? headerRightAvailableX
          : headerLeftX;
      ctx.textAlign =
        titlePos === 'header-center'
          ? 'center'
          : titlePos === 'header-right'
          ? 'right'
          : 'left';
      ctx.textBaseline = 'alphabetic';

      if (cleanTitle) {
        ctx.fillStyle = '#0f172a';
        ctx.font = titleFont;
        ctx.fillText(cleanTitle, tx, mapY - (cleanSubtitle ? 27 : 13) * scaleFactor);
      }
      if (cleanSubtitle) {
        ctx.fillStyle = '#475569';
        ctx.font = subFont;
        ctx.fillText(cleanSubtitle, tx, mapY - 10 * scaleFactor);
      }
    }
    ctx.restore();
  }

  // Footer Marginalia (Scale Bar, North Arrow, Projection Metadata, Legend)
  const footerTop = mapY + mapH + (config.showGraticule ? 21 * scaleFactor : 10 * scaleFactor);
  const northArrowReserve = config.showNorthArrow ? 44 * scaleFactor : 0;

  // Calibrated Scale Bar in selected display unit system (shifts right if marginalia is footer-left)
  if (config.showScaleBar) {
    ctx.save();
    const maxBarPx = Math.min(mapW * 0.34, 240 * scaleFactor);
    const maxBarInches = maxBarPx / effectiveDpi;
    const maxGroundMeters = maxBarInches * 0.0254 * config.scaleDenominator;
    const chosen = isImperial
      ? pickImperialScaleBarLength(maxGroundMeters)
      : pickScaleBarLength(maxGroundMeters);

    const barPx = (chosen.meters / (0.0254 * config.scaleDenominator)) * effectiveDpi;
    const barH = 7 * scaleFactor;
    const segments = 4;
    const barStartX =
      marginaliaPos === 'footer-left'
        ? mapX + mapW - northArrowReserve - barPx
        : mapX;

    // Parse half-length label neatly
    const labelMatch = chosen.label.match(/^([\d,.]+)\s*(.+)$/);
    const halfLabel = labelMatch
      ? `${(Number(labelMatch[1].replace(/,/g, '')) / 2).toLocaleString(undefined, {
          maximumFractionDigits: 2,
        })}`
      : '';

    ctx.font = `600 ${Math.round(9 * scaleFactor)}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = '#0f172a';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText('0', barStartX, footerTop + 10.5 * scaleFactor);
    if (halfLabel) {
      ctx.textAlign = 'center';
      ctx.fillText(halfLabel, barStartX + barPx / 2, footerTop + 10.5 * scaleFactor);
    }
    ctx.textAlign = 'right';
    ctx.fillText(chosen.label, barStartX + barPx, footerTop + 10.5 * scaleFactor);

    for (let s = 0; s < segments; s++) {
      const sx = barStartX + (s / segments) * barPx;
      const sw = barPx / segments;
      ctx.fillStyle = s % 2 === 0 ? '#0f172a' : '#ffffff';
      ctx.fillRect(sx, footerTop + 12.5 * scaleFactor, sw, barH);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 0.85 * scaleFactor;
      ctx.strokeRect(sx, footerTop + 12.5 * scaleFactor, sw, barH);
    }

    ctx.fillStyle = '#475569';
    ctx.font = `500 ${Math.round(8.5 * scaleFactor)}px "IBM Plex Mono", monospace`;
    ctx.textAlign = marginaliaPos === 'footer-left' ? 'right' : 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      `${verbalScale} (${isImperial ? 'Imperial' : 'Metric'})`,
      marginaliaPos === 'footer-left' ? barStartX + barPx : barStartX,
      footerTop + 12.5 * scaleFactor + barH + 4 * scaleFactor
    );
    ctx.restore();
  }

  // Footer Projection & Source Metadata + Optional Active Layer Legend
  ctx.save();
  const centerX = mapX + mapW * 0.5;
  const footerMarginaliaX =
    marginaliaPos === 'footer-left'
      ? mapX
      : marginaliaPos === 'footer-right'
      ? mapX + mapW - northArrowReserve
      : centerX;
  const footerAlign: CanvasTextAlign =
    marginaliaPos === 'footer-left'
      ? 'left'
      : marginaliaPos === 'footer-right'
      ? 'right'
      : 'center';

  if (marginaliaPos !== 'header-right') {
    ctx.textAlign = footerAlign;
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#0f172a';
    ctx.font = `600 ${Math.round(9.8 * scaleFactor)}px "IBM Plex Mono", monospace`;
    ctx.fillText(marginaliaLine1, footerMarginaliaX, footerTop + 3 * scaleFactor);

    ctx.fillStyle = '#64748b';
    ctx.font = `400 ${Math.round(8.8 * scaleFactor)}px "DM Sans", sans-serif`;
    ctx.fillText(marginaliaLine2, footerMarginaliaX, footerTop + 17.5 * scaleFactor);
  }

  if (config.showLegend) {
    const legendVecs = vectorLayers.filter((v) => isVectorLayerInLegend(v, config));
    if (legendVecs.length > 0) {
      ctx.font = `500 ${Math.round(9 * scaleFactor)}px "DM Sans", sans-serif`;
      const swatchW = 14 * scaleFactor;
      const swatchGap = 5 * scaleFactor;
      const itemGap = 14 * scaleFactor;
      const maxRowW = Math.max(140 * scaleFactor, mapW - northArrowReserve - 12 * scaleFactor);

      const measured = legendVecs.map((layer) => {
        const textW = ctx.measureText(layer.name).width;
        const hasPolygon = layer.geojson.features.some(
          (f) => f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon'
        );
        return {
          layer,
          hasPolygon,
          contentW: swatchW + swatchGap + textW,
        };
      });

      // Wrap legend items cleanly into rows so all selected layers fit without truncation
      const rows: Array<{ items: typeof measured; width: number }> = [];
      for (const item of measured) {
        const current = rows[rows.length - 1];
        if (!current) {
          rows.push({ items: [item], width: item.contentW });
        } else if (current.width + itemGap + item.contentW <= maxRowW) {
          current.items.push(item);
          current.width += itemGap + item.contentW;
        } else {
          rows.push({ items: [item], width: item.contentW });
        }
      }

      const baseLy =
        marginaliaPos === 'header-right'
          ? footerTop + 12 * scaleFactor
          : footerTop + 33 * scaleFactor;
      const rowStep = 13.5 * scaleFactor;
      ctx.textBaseline = 'top';

      rows.forEach((row, rowIdx) => {
        const ly = baseLy + rowIdx * rowStep;
        let curX =
          marginaliaPos === 'footer-left'
            ? mapX
            : marginaliaPos === 'footer-right'
            ? mapX + mapW - northArrowReserve - row.width
            : centerX - row.width / 2;
        curX = Math.max(mapX, Math.min(mapX + mapW - northArrowReserve - row.width, curX));

        for (const item of row.items) {
          if (item.hasPolygon) {
            const boxH = 7 * scaleFactor;
            const boxY = ly + 1.5 * scaleFactor;
            ctx.save();
            ctx.fillStyle = item.layer.color;
            ctx.globalAlpha = Math.max(0.18, Math.min(0.35, (item.layer.opacity || 0.85) * 0.28));
            ctx.fillRect(curX, boxY, swatchW, boxH);
            ctx.restore();
            ctx.strokeStyle = item.layer.color;
            ctx.lineWidth = 1.6 * scaleFactor;
            ctx.strokeRect(curX, boxY, swatchW, boxH);
          } else {
            ctx.strokeStyle = item.layer.color;
            ctx.lineWidth = 2.4 * scaleFactor;
            ctx.beginPath();
            ctx.moveTo(curX, ly + 5 * scaleFactor);
            ctx.lineTo(curX + swatchW, ly + 5 * scaleFactor);
            ctx.stroke();
          }

          ctx.fillStyle = '#334155';
          ctx.textAlign = 'left';
          ctx.fillText(item.layer.name, curX + swatchW + swatchGap, ly);
          curX += item.contentW + itemGap;
        }
      });
    }
  }
  ctx.restore();

  // Right: Crisp North Arrow
  if (config.showNorthArrow) {
    ctx.save();
    const nx = mapX + mapW - 18 * scaleFactor;
    const ny = footerTop + 22 * scaleFactor;
    const h = 15.5 * scaleFactor;
    const w = 6.2 * scaleFactor;

    ctx.beginPath();
    ctx.moveTo(nx, ny - h);
    ctx.lineTo(nx + w, ny + h * 0.6);
    ctx.lineTo(nx, ny + h * 0.25);
    ctx.closePath();
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(nx, ny - h);
    ctx.lineTo(nx - w, ny + h * 0.6);
    ctx.lineTo(nx, ny + h * 0.25);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1 * scaleFactor;
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 ${Math.round(10 * scaleFactor)}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('N', nx, ny - h - 2 * scaleFactor);
    ctx.restore();
  }

  onProgress?.(100, 'Print sheet ready.');
  return {
    canvas,
    paperWidthIn: dims.paperWidthIn,
    paperHeightIn: dims.paperHeightIn,
    bounds,
    zoomUsed,
    effectiveDpi,
  };
}

export async function exportPrintPdf(sheet: RenderedPrintSheet, title: string): Promise<void> {
  const orientation = sheet.paperWidthIn >= sheet.paperHeightIn ? 'landscape' : 'portrait';
  const pdf = new jsPDF({
    orientation,
    unit: 'in',
    format: [sheet.paperWidthIn, sheet.paperHeightIn],
    compress: true,
  });
  const dataUrl = sheet.canvas.toDataURL('image/jpeg', 0.94);
  pdf.addImage(dataUrl, 'JPEG', 0, 0, sheet.paperWidthIn, sheet.paperHeightIn, undefined, 'FAST');
  pdf.save(`${sanitizeFileSlug(title || 'topopress_sheet')}.pdf`);
}

export async function exportPrintPng(sheet: RenderedPrintSheet, title: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) =>
    sheet.canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob) throw new Error('Failed to encode PNG print sheet.');
  triggerFileDownload(blob, `${sanitizeFileSlug(title || 'topopress_sheet')}.png`);
}

// --- Download AOI Tiles & Save to IndexedDB ---

export interface DownloadTilesOptions {
  bounds: BoundingBox;
  source: BaseLayerSource;
  minZoom: number;
  maxZoom: number;
  packageName: string;
  baseOpacity?: number;
  foregroundBaseLayers?: Array<{ source: BaseLayerSource; opacity: number }>;
  rasterOverlays?: RasterOverlay[];
  onProgress?: (completed: number, total: number) => void;
  signal?: AbortSignal;
}

export async function downloadAndSaveTileSet(
  options: DownloadTilesOptions
): Promise<DownloadedTileSet> {
  const {
    bounds,
    source,
    minZoom,
    maxZoom,
    packageName,
    baseOpacity = 1,
    foregroundBaseLayers = [],
    rasterOverlays = [],
    onProgress,
    signal,
  } = options;
  const { tiles, totalCount } = enumerateTilesForBbox(bounds, minZoom, maxZoom, 5000);

  if (totalCount === 0) {
    throw new Error('Selected area contains 0 tiles.');
  }
  if (totalCount > 5000) {
    throw new Error(
      `Local browser cache supports up to 5,000 tiles (selected ${totalCount.toLocaleString()}). Use Export .mbtiles for up to 50,000 tiles.`
    );
  }

  const activeForegrounds = foregroundBaseLayers.filter((fg) => fg.opacity > 0);
  const activeRasters = rasterOverlays.filter(
    (r) => r.visible && r.opacity > 0 && boundsIntersect(r.bounds, bounds)
  );

  if (baseOpacity <= 0.001 && activeForegrounds.length === 0 && activeRasters.length === 0) {
    throw new Error(
      'Background layer opacity is 0% and no foreground or imagery overlays are active.'
    );
  }

  const outputFormat: 'png' | 'jpg' =
    baseOpacity < 0.999 || source.format === 'png' ? 'png' : 'jpg';
  const outputMime = outputFormat === 'png' ? 'image/png' : 'image/jpeg';
  const needsCanvasComposite = baseOpacity < 0.999 || activeForegrounds.length > 0;

  const fetched: Array<{ z: number; x: number; y: number; blob: Blob }> = [];
  let sizeBytes = 0;
  let completed = 0;

  await runWithConcurrency(
    tiles,
    6,
    async (tc) => {
      if (signal?.aborted) return;

      let baseBlob: Blob | null = null;
      if (baseOpacity > 0.001) {
        const url = buildProxyTileUrl(source, tc.z, tc.x, tc.y);
        try {
          const res = await fetch(url, { signal });
          if (res.ok) {
            const blob = await res.blob();
            if (blob.size > 0) baseBlob = blob;
          }
        } catch {
          // Ignore single tile transient error
        }
      }

      // Bake overlapping GeoTIFF imagery into cached tile when active
      const tileBounds = activeRasters.length > 0 ? tileToBounds(tc.x, tc.y, tc.z) : null;
      const overlappingRasters = tileBounds
        ? activeRasters.filter((r) => boundsIntersect(r.bounds, tileBounds))
        : [];

      let finalBlob = baseBlob;

      // Fast path: 0% transparent background + single 100%-opacity foreground at native zoom + no GeoTIFFs
      if (
        baseOpacity <= 0.001 &&
        activeForegrounds.length === 1 &&
        activeForegrounds[0].opacity >= 0.999 &&
        activeForegrounds[0].source.format === 'png' &&
        tc.z <= activeForegrounds[0].source.maxZoom &&
        overlappingRasters.length === 0
      ) {
        try {
          const fgRes = await fetch(
            buildProxyTileUrl(activeForegrounds[0].source, tc.z, tc.x, tc.y),
            { signal }
          );
          if (fgRes.ok) {
            const fgBlob = await fgRes.blob();
            if (fgBlob.size > 0) finalBlob = fgBlob;
          }
        } catch {
          // Fall through to canvas path if needed
        }
      } else if (needsCanvasComposite || overlappingRasters.length > 0) {
        try {
          const fgDraws: Array<{
            img: HTMLImageElement;
            opacity: number;
            shift: number;
            subX: number;
            subY: number;
          }> = [];
          for (const fg of activeForegrounds) {
            const fgZoom = Math.min(tc.z, fg.source.maxZoom);
            const shift = Math.max(0, tc.z - fgZoom);
            const fx = tc.x >> shift;
            const fy = tc.y >> shift;
            const fgImg = await fetchImageFromUrl(buildProxyTileUrl(fg.source, fgZoom, fx, fy));
            if (fgImg && fgImg.naturalWidth > 1) {
              fgDraws.push({
                img: fgImg,
                opacity: fg.opacity,
                shift,
                subX: tc.x - (fx << shift),
                subY: tc.y - (fy << shift),
              });
            }
          }

          const overlayImgs: Array<{ img: HTMLImageElement; opacity: number }> = [];
          for (const r of overlappingRasters) {
            const ovImg = await fetchImageFromUrl(
              `/api/rasters/${encodeURIComponent(r.id)}/tiles/${tc.z}/${tc.x}/${tc.y}.png`
            );
            if (ovImg && ovImg.naturalWidth > 1) {
              overlayImgs.push({ img: ovImg, opacity: r.opacity });
            }
          }

          const shouldRenderCanvas =
            needsCanvasComposite || overlayImgs.length > 0;
          if (shouldRenderCanvas) {
            const c = document.createElement('canvas');
            c.width = 256;
            c.height = 256;
            const cctx = c.getContext('2d');
            if (cctx) {
              if (baseBlob && baseOpacity > 0.001) {
                const baseImg = await blobToImageBitmapOrImg(baseBlob);
                cctx.save();
                cctx.globalAlpha = baseOpacity;
                cctx.drawImage(baseImg, 0, 0, 256, 256);
                cctx.restore();
              }
              for (const fg of fgDraws) {
                cctx.save();
                cctx.globalAlpha = fg.opacity;
                if (fg.shift === 0) {
                  cctx.drawImage(fg.img, 0, 0, 256, 256);
                } else {
                  const scale = 1 << fg.shift;
                  const sw = fg.img.naturalWidth / scale;
                  const sh = fg.img.naturalHeight / scale;
                  cctx.drawImage(fg.img, fg.subX * sw, fg.subY * sh, sw, sh, 0, 0, 256, 256);
                }
                cctx.restore();
              }
              for (const ov of overlayImgs) {
                cctx.save();
                cctx.globalAlpha = ov.opacity;
                cctx.drawImage(ov.img, 0, 0, 256, 256);
                cctx.restore();
              }
              const baked = await new Promise<Blob | null>((resolve) =>
                c.toBlob((b) => resolve(b), outputMime, 0.88)
              );
              if (baked && baked.size > 0) finalBlob = baked;
            }
          }
        } catch {
          // Keep base tile if canvas blend fails
        }
      }

      if (finalBlob && finalBlob.size > 0) {
        fetched.push({ z: tc.z, x: tc.x, y: tc.y, blob: finalBlob });
        sizeBytes += finalBlob.size;
      }
      completed++;
      onProgress?.(completed, tiles.length);
    },
    signal
  );

  if (signal?.aborted) {
    throw new Error('Tile download cancelled.');
  }
  if (fetched.length === 0) {
    throw new Error('No tiles could be fetched from the selected map source.');
  }

  const fgNames = activeForegrounds.map((fg) => fg.source.name).join(' + ');
  const defaultName =
    baseOpacity <= 0.001 && fgNames
      ? `${fgNames} (z${minZoom}-${maxZoom})`
      : `${source.name} (z${minZoom}-${maxZoom})`;
  const sourceLabel =
    baseOpacity <= 0.001 && fgNames
      ? `${fgNames} (Transparent Overlay)`
      : activeForegrounds.length > 0
      ? `${source.name} + ${fgNames}`
      : source.name;

  const tileSet: DownloadedTileSet = {
    id: `tileset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: packageName.trim() || defaultName,
    sourceId: source.id,
    sourceName: sourceLabel,
    bounds,
    minZoom,
    maxZoom,
    tileCount: fetched.length,
    sizeBytes,
    format: outputFormat,
    createdAt: Date.now(),
    visible: true,
    opacity: 1,
  };

  await saveTileSetWithBlobs(tileSet, fetched);
  return tileSet;
}

// --- Export MBTiles 1.3 SQLite Archive ---

export async function exportTileSetAsMbtiles(
  tileSet: DownloadedTileSet,
  onProgress?: (pct: number, msg: string) => void
): Promise<void> {
  onProgress?.(10, 'Reading offline tiles from local store...');
  const records = await getAllTilesForSet(tileSet.id);
  if (records.length === 0) {
    throw new Error('No tile blobs found in this offline package.');
  }

  const payloadTiles: Array<{ z: number; x: number; y: number; dataBase64: string }> = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const b64 = await blobToBase64(r.blob);
    payloadTiles.push({ z: r.z, x: r.x, y: r.y, dataBase64: b64 });
    if (i % 20 === 0) {
      onProgress?.(10 + Math.round((i / records.length) * 55), `Encoding tiles (${i + 1}/${records.length})...`);
    }
  }

  onProgress?.(70, 'Packaging MBTiles 1.3 SQLite database...');
  const centerLng = (tileSet.bounds.west + tileSet.bounds.east) / 2;
  const centerLat = (tileSet.bounds.north + tileSet.bounds.south) / 2;
  const boundsStr = `${tileSet.bounds.west.toFixed(6)},${tileSet.bounds.south.toFixed(6)},${tileSet.bounds.east.toFixed(6)},${tileSet.bounds.north.toFixed(6)}`;

  const response = await fetch('/api/export/mbtiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      metadata: {
        name: tileSet.name,
        description: `${tileSet.sourceName} exported from TopoPress`,
        format: tileSet.format,
        bounds: boundsStr,
        center: `${centerLng.toFixed(6)},${centerLat.toFixed(6)},${tileSet.minZoom}`,
        minzoom: tileSet.minZoom,
        maxzoom: tileSet.maxZoom,
      },
      tiles: payloadTiles,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error((errBody as { error?: string }).error || 'MBTiles packaging failed.');
  }

  onProgress?.(95, 'Downloading .mbtiles archive...');
  const sqliteBlob = await response.blob();
  triggerFileDownload(sqliteBlob, `${sanitizeFileSlug(tileSet.name)}.mbtiles`);
  onProgress?.(100, 'MBTiles exported.');
}

export interface ExportMbtilesJobOptions {
  bounds: BoundingBox;
  source: BaseLayerSource;
  minZoom: number;
  maxZoom: number;
  packageName: string;
  baseOpacity?: number;
  foregroundBaseLayers?: Array<{ source: BaseLayerSource; opacity: number }>;
  rasterOverlays?: RasterOverlay[];
  onProgress?: (pct: number, msg: string) => void;
  signal?: AbortSignal;
}

export interface ExportMbtilesJobResult {
  written: number;
  total: number;
  failed: number;
  sizeBytes: number;
  filename: string;
}

/**
 * Streams up to 50,000 tiles (up to zoom level 20) directly into a disk-backed
 * SQLite MBTiles 1.3 database on the server and downloads the finished file.
 */
export async function exportAoiAsMbtilesJob(
  options: ExportMbtilesJobOptions
): Promise<ExportMbtilesJobResult> {
  const {
    bounds,
    source,
    minZoom,
    maxZoom,
    packageName,
    baseOpacity = 1,
    foregroundBaseLayers = [],
    rasterOverlays = [],
    onProgress,
    signal,
  } = options;
  const activeForegrounds = foregroundBaseLayers.filter((fg) => fg.opacity > 0);
  const fgNames = activeForegrounds.map((fg) => fg.source.name).join(' + ');
  const defaultExportName =
    baseOpacity <= 0.001 && fgNames
      ? `${fgNames} (z${minZoom}-${maxZoom})`
      : `${source.name} (z${minZoom}-${maxZoom})`;
  const exportName = packageName.trim() || defaultExportName;
  const layerSummary =
    baseOpacity <= 0.001 && fgNames
      ? `${fgNames} (transparent PNG overlay)`
      : activeForegrounds.length > 0
      ? `${source.name} + ${fgNames}`
      : source.name;
  const activeRasters = rasterOverlays
    .filter((r) => r.visible && r.opacity > 0 && boundsIntersect(r.bounds, bounds))
    .map((r) => ({ id: r.id, opacity: r.opacity }));
  const outputFormat: 'png' | 'jpg' = baseOpacity < 0.999 ? 'png' : source.format;

  onProgress?.(1, 'Initializing MBTiles 1.3 export job…');

  const startRes = await fetch('/api/export/mbtiles/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      name: exportName,
      description: `${layerSummary} exported from TopoPress (z${minZoom}-z${maxZoom})`,
      sourceId: source.id,
      customTemplate: source.isCustom ? source.customTemplate : undefined,
      baseMaxZoom: source.maxZoom,
      baseOpacity,
      format: outputFormat,
      bounds,
      minZoom,
      maxZoom,
      foregroundLayers: activeForegrounds.map((fg) => ({
        sourceId: fg.source.id,
        customTemplate: fg.source.isCustom ? fg.source.customTemplate : undefined,
        maxZoom: fg.source.maxZoom,
        opacity: fg.opacity,
      })),
      rasterOverlays: activeRasters,
    }),
  });

  const startPayload = (await startRes.json().catch(() => ({}))) as {
    id?: string;
    total?: number;
    error?: string;
  };
  if (!startRes.ok || !startPayload.id) {
    throw new Error(startPayload.error || 'Failed to start MBTiles export job.');
  }

  const jobId = startPayload.id;
  const cancelServerJob = () => {
    void fetch(`/api/export/mbtiles/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }).catch(() => {});
  };

  if (signal) {
    signal.addEventListener('abort', cancelServerJob, { once: true });
  }

  try {
    let pollCount = 0;
    while (true) {
      if (signal?.aborted) {
        throw new Error('MBTiles export cancelled.');
      }

      const waitMs = pollCount < 4 ? 350 : 650;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      pollCount++;

      if (signal?.aborted) {
        throw new Error('MBTiles export cancelled.');
      }

      const statusRes = await fetch(`/api/export/mbtiles/jobs/${encodeURIComponent(jobId)}`, {
        signal,
      });
      const status = (await statusRes.json().catch(() => ({}))) as {
        status?: 'running' | 'ready' | 'error' | 'cancelled';
        total?: number;
        completed?: number;
        written?: number;
        failed?: number;
        sizeBytes?: number;
        error?: string | null;
        filename?: string;
      };

      if (!statusRes.ok) {
        throw new Error(status.error || 'Lost connection to MBTiles export job.');
      }

      const total = Math.max(1, status.total ?? startPayload.total ?? 1);
      const completed = status.completed ?? 0;
      const pct = Math.min(85, Math.max(2, Math.round((completed / total) * 84)));

      if (status.status === 'running') {
        onProgress?.(
          pct,
          `Packaging ${completed.toLocaleString()} / ${total.toLocaleString()} tiles…`
        );
        continue;
      }

      if (status.status === 'cancelled') {
        throw new Error('MBTiles export cancelled.');
      }

      if (status.status === 'error') {
        throw new Error(status.error || 'MBTiles export failed on server.');
      }

      if (status.status === 'ready') {
        const totalBytes = status.sizeBytes ?? 0;
        const filename = status.filename || `${sanitizeFileSlug(exportName)}.mbtiles`;
        if (totalBytes < 100) {
          throw new Error('Generated MBTiles archive is empty.');
        }

        // Download in 8 MB chunks via authenticated fetch() so reverse-proxy response
        // caps and navigation auth redirects never corrupt or truncate the SQLite archive.
        const CHUNK_BYTES = 8 * 1024 * 1024;
        const SQLITE_MAGIC = [
          0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
          0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
        ];
        const chunks: Blob[] = [];
        let downloaded = 0;

        while (downloaded < totalBytes) {
          if (signal?.aborted) {
            throw new Error('MBTiles export cancelled.');
          }

          const remaining = totalBytes - downloaded;
          const requestLen = Math.min(CHUNK_BYTES, remaining);
          const chunkUrl = `/api/export/mbtiles/jobs/${encodeURIComponent(jobId)}/download?offset=${downloaded}&length=${requestLen}`;
          const chunkRes = await fetch(chunkUrl, { signal, credentials: 'same-origin' });
          if (!chunkRes.ok) {
            const errBody = await chunkRes.json().catch(() => ({}));
            throw new Error(
              (errBody as { error?: string }).error ||
                `Failed to download MBTiles archive (HTTP ${chunkRes.status}).`
            );
          }

          const contentType = (chunkRes.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/html')) {
            throw new Error('Download was interrupted by an unexpected HTML response. Please retry.');
          }

          if (downloaded === 0) {
            const firstBuf = await chunkRes.arrayBuffer();
            const headerBytes = new Uint8Array(firstBuf, 0, Math.min(16, firstBuf.byteLength));
            const isValidSqlite =
              headerBytes.length === 16 &&
              SQLITE_MAGIC.every((byte, idx) => headerBytes[idx] === byte);
            if (!isValidSqlite) {
              throw new Error('Downloaded MBTiles file failed SQLite integrity check.');
            }
            if (firstBuf.byteLength !== requestLen) {
              throw new Error(
                `Incomplete MBTiles chunk received (${firstBuf.byteLength} of ${requestLen} bytes).`
              );
            }
            chunks.push(new Blob([firstBuf], { type: 'application/vnd.sqlite3' }));
            downloaded += firstBuf.byteLength;
          } else {
            const chunkBlob = await chunkRes.blob();
            if (chunkBlob.size !== requestLen) {
              throw new Error(
                `Incomplete MBTiles chunk received (${chunkBlob.size} of ${requestLen} bytes).`
              );
            }
            chunks.push(chunkBlob);
            downloaded += chunkBlob.size;
          }

          const dlPct = 85 + Math.round((downloaded / totalBytes) * 14);
          const dlMb = (downloaded / (1024 * 1024)).toFixed(1);
          const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
          onProgress?.(dlPct, `Downloading .mbtiles (${dlMb} / ${totalMb} MB)…`);
        }

        const sqliteBlob = new Blob(chunks, { type: 'application/vnd.sqlite3' });
        triggerFileDownload(sqliteBlob, filename);
        onProgress?.(100, 'MBTiles exported.');
        return {
          written: status.written ?? 0,
          total,
          failed: status.failed ?? 0,
          sizeBytes: totalBytes,
          filename,
        };
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', cancelServerJob);
    }
  }
}

// --- Export Garmin / Google Earth KMZ GroundOverlay Imagery ---

export const MAX_KMZ_BYTES = 30 * 1024 * 1024; // 30 MB hard file size cap
export const MAX_KMZ_TILES = 4000; // Up to 4,000 base tiles (250 1024×1024 blocks)

export interface KmzExportResult {
  filename: string;
  sizeBytes: number;
  tileCount: number;
  blockCount: number;
}

function pickInitialKmzJpegQuality(totalBlocks: number): number {
  if (totalBlocks <= 90) return 0.86;
  if (totalBlocks <= 150) return 0.78;
  if (totalBlocks <= 225) return 0.7;
  return 0.62;
}

export function estimateKmzSizeBytes(tileCount: number): number {
  if (tileCount <= 0) return 0;
  const blocks = Math.ceil(tileCount / 16);
  const bytesPerTile =
    blocks <= 90 ? 12200 : blocks <= 150 ? 9100 : blocks <= 225 ? 7200 : 6000;
  const overhead = Math.max(8192, blocks * 512);
  return Math.min(MAX_KMZ_BYTES, Math.round(tileCount * bytesPerTile + overhead));
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
  );
}

export async function exportKmzImagery(options: {
  name: string;
  bounds: BoundingBox;
  zoom: number;
  source?: BaseLayerSource;
  tileSet?: DownloadedTileSet;
  baseOpacity?: number;
  baseMapStyle?: BaseMapStyleConfig;
  foregroundBaseLayers?: Array<{ source: BaseLayerSource; opacity: number }>;
  burnRasters?: RasterOverlay[];
  burnVectors?: VectorLayer[];
  includeContourLabels?: boolean;
  signal?: AbortSignal;
  onProgress?: (pct: number, msg: string) => void;
}): Promise<KmzExportResult> {
  const {
    name,
    bounds,
    zoom,
    source,
    tileSet,
    baseOpacity = 1,
    baseMapStyle,
    foregroundBaseLayers = [],
    burnRasters = [],
    burnVectors,
    includeContourLabels = true,
    signal,
    onProgress,
  } = options;
  const kmzBaseFilter = buildBaseMapCssFilter(baseMapStyle);
  const activeForegrounds = foregroundBaseLayers.filter((fg) => fg.opacity > 0);
  const nw = lngLatToTileFloat(bounds.west, bounds.north, zoom);
  const se = lngLatToTileFloat(bounds.east, bounds.south, zoom);

  const minTx = Math.floor(nw.x);
  const maxTx = Math.floor(se.x);
  const minTy = Math.floor(nw.y);
  const maxTy = Math.floor(se.y);

  const cols = maxTx - minTx + 1;
  const rows = maxTy - minTy + 1;
  const totalTiles = cols * rows;

  if (totalTiles > MAX_KMZ_TILES) {
    throw new Error(
      `KMZ export at zoom ${zoom} requires ${totalTiles.toLocaleString()} base tiles (max ${MAX_KMZ_TILES.toLocaleString()} tiles / 30 MB cap). Lower KMZ Detail Zoom or shrink the area.`
    );
  }

  if (signal?.aborted) {
    throw new Error('KMZ export cancelled.');
  }

  onProgress?.(4, `Preparing ${totalTiles.toLocaleString()} tiles for KMZ super-overlay...`);

  // Index cached tile blobs without decoding all images into GPU memory at once
  const cachedTileBlobs = new Map<string, Blob>();
  if (tileSet) {
    const stored = await getAllTilesForSet(tileSet.id);
    for (const rec of stored) {
      if (rec.z === zoom) {
        cachedTileBlobs.set(`${rec.x}_${rec.y}`, rec.blob);
      }
    }
  }

  const activeRasters = burnRasters.filter(
    (r) => r.visible && r.opacity > 0 && boundsIntersect(r.bounds, bounds)
  );

  // Group into Garmin/Google Earth-friendly blocks of 4×4 tiles (1024×1024 px max per JPEG)
  const BLOCK = 4;
  const blocks: Array<{ bx: number; by: number; bwTiles: number; bhTiles: number }> = [];
  for (let by = minTy; by <= maxTy; by += BLOCK) {
    for (let bx = minTx; bx <= maxTx; bx += BLOCK) {
      blocks.push({
        bx,
        by,
        bwTiles: Math.min(BLOCK, maxTx - bx + 1),
        bhTiles: Math.min(BLOCK, maxTy - by + 1),
      });
    }
  }

  const totalBlocks = blocks.length;
  const zipAndKmlOverhead = Math.max(96 * 1024, totalBlocks * 560);
  const maxImageBytes = MAX_KMZ_BYTES - zipAndKmlOverhead;
  const baseQuality = pickInitialKmzJpegQuality(totalBlocks);
  const MIN_JPEG_QUALITY = 0.42;

  const zip = new JSZip();
  const filesFolder = zip.folder('files');
  const overlays: string[] = [];

  const escapeXml = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

  const canvas = document.createElement('canvas');
  let accumulatedImageBytes = 0;

  for (let i = 0; i < totalBlocks; i++) {
    if (signal?.aborted) {
      throw new Error('KMZ export cancelled.');
    }

    const { bx, by, bwTiles, bhTiles } = blocks[i];
    const blockTileCoords: Array<{ tx: number; ty: number; dx: number; dy: number }> = [];
    for (let dy = 0; dy < bhTiles; dy++) {
      for (let dx = 0; dx < bwTiles; dx++) {
        blockTileCoords.push({ tx: bx + dx, ty: by + dy, dx, dy });
      }
    }

    // Fetch/decode only the tiles needed for this single 4×4 block so RAM stays bounded
    const blockBaseImages = new Map<string, HTMLImageElement>();
    if (tileSet) {
      for (const c of blockTileCoords) {
        const key = `${c.tx}_${c.ty}`;
        const blob = cachedTileBlobs.get(key);
        if (!blob) continue;
        try {
          const img = await blobToImageBitmapOrImg(blob);
          blockBaseImages.set(key, img);
        } catch {
          // Skip invalid cached blob
        }
      }
    } else if (source && baseOpacity > 0.001) {
      await runWithConcurrency(blockTileCoords, 8, async (c) => {
        if (signal?.aborted) return;
        const img = await fetchImageFromUrl(buildProxyTileUrl(source, zoom, c.tx, c.ty));
        if (img) blockBaseImages.set(`${c.tx}_${c.ty}`, img);
      });
    }

    if (signal?.aborted) {
      throw new Error('KMZ export cancelled.');
    }

    // Fetch foreground base / USGS overlay tiles for this block
    const blockForegroundImages = new Map<
      string,
      { fgZoom: number; tiles: Map<string, HTMLImageElement> }
    >();
    if (activeForegrounds.length > 0) {
      for (const fg of activeForegrounds) {
        const fgZoom = Math.min(zoom, fg.source.maxZoom);
        const shift = zoom - fgZoom;
        const uniqueFgCoords = new Map<string, { fx: number; fy: number }>();
        for (const c of blockTileCoords) {
          const fx = c.tx >> shift;
          const fy = c.ty >> shift;
          uniqueFgCoords.set(`${fx}_${fy}`, { fx, fy });
        }
        const tMap = new Map<string, HTMLImageElement>();
        await runWithConcurrency(Array.from(uniqueFgCoords.values()), 6, async ({ fx, fy }) => {
          if (signal?.aborted) return;
          const img = await fetchImageFromUrl(buildProxyTileUrl(fg.source, fgZoom, fx, fy));
          if (img && img.naturalWidth > 1) {
            tMap.set(`${fx}_${fy}`, img);
          }
        });
        blockForegroundImages.set(fg.source.id, { fgZoom, tiles: tMap });
      }
    }

    // Fetch overlapping GeoTIFF overlay tiles for this block
    const blockRasterImages = new Map<string, Map<string, HTMLImageElement>>();
    if (activeRasters.length > 0) {
      const nwBlockBounds = tileToBounds(bx, by, zoom);
      const seBlockBounds = tileToBounds(bx + bwTiles - 1, by + bhTiles - 1, zoom);
      const blockGeoBounds: BoundingBox = {
        north: nwBlockBounds.north,
        west: nwBlockBounds.west,
        south: seBlockBounds.south,
        east: seBlockBounds.east,
      };
      for (const raster of activeRasters) {
        if (!boundsIntersect(blockGeoBounds, raster.bounds)) continue;
        const rMap = new Map<string, HTMLImageElement>();
        const rCoords = blockTileCoords.filter((c) =>
          boundsIntersect(tileToBounds(c.tx, c.ty, zoom), raster.bounds)
        );
        await runWithConcurrency(rCoords, 8, async (c) => {
          if (signal?.aborted) return;
          const img = await fetchImageFromUrl(
            `/api/rasters/${encodeURIComponent(raster.id)}/tiles/${zoom}/${c.tx}/${c.ty}.png`
          );
          if (img && img.naturalWidth > 1) {
            rMap.set(`${c.tx}_${c.ty}`, img);
          }
        });
        blockRasterImages.set(raster.id, rMap);
      }
    }

    const targetW = bwTiles * 256;
    const targetH = bhTiles * 256;
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = baseOpacity < 0.999 ? '#ffffff' : '#e2e8f0';
    ctx.fillRect(0, 0, targetW, targetH);

    let hasAnyTile = false;
    ctx.save();
    ctx.globalAlpha = baseOpacity;
    if (kmzBaseFilter !== 'none') {
      ctx.filter = kmzBaseFilter;
    }
    for (const c of blockTileCoords) {
      const key = `${c.tx}_${c.ty}`;
      const img = blockBaseImages.get(key);
      if (img) {
        ctx.drawImage(img, c.dx * 256, c.dy * 256, 256, 256);
        hasAnyTile = true;
      }
    }
    ctx.restore();

    for (const fg of activeForegrounds) {
      const entry = blockForegroundImages.get(fg.source.id);
      if (!entry) continue;
      const shift = zoom - entry.fgZoom;
      const scale = 1 << shift;
      ctx.save();
      ctx.globalAlpha = fg.opacity;
      for (const c of blockTileCoords) {
        const fx = c.tx >> shift;
        const fy = c.ty >> shift;
        const fgImg = entry.tiles.get(`${fx}_${fy}`);
        if (!fgImg) continue;
        if (shift === 0) {
          ctx.drawImage(fgImg, c.dx * 256, c.dy * 256, 256, 256);
        } else {
          const subX = c.tx - (fx << shift);
          const subY = c.ty - (fy << shift);
          const sw = fgImg.naturalWidth / scale;
          const sh = fgImg.naturalHeight / scale;
          ctx.drawImage(fgImg, subX * sw, subY * sh, sw, sh, c.dx * 256, c.dy * 256, 256, 256);
        }
        hasAnyTile = true;
      }
      ctx.restore();
    }

    for (const c of blockTileCoords) {
      const key = `${c.tx}_${c.ty}`;
      for (const raster of activeRasters) {
        const ovImg = blockRasterImages.get(raster.id)?.get(key);
        if (ovImg) {
          ctx.save();
          ctx.globalAlpha = raster.opacity;
          ctx.drawImage(ovImg, c.dx * 256, c.dy * 256, 256, 256);
          ctx.restore();
          hasAnyTile = true;
        }
      }
    }
    if (!hasAnyTile) continue;

    const nwBounds = tileToBounds(bx, by, zoom);
    const seBounds = tileToBounds(bx + bwTiles - 1, by + bhTiles - 1, zoom);
    const blockBounds: BoundingBox = {
      north: nwBounds.north,
      west: nwBounds.west,
      south: seBounds.south,
      east: seBounds.east,
    };

    if (burnVectors && burnVectors.length > 0) {
      drawVectorsOnMapRect(
        ctx,
        burnVectors,
        blockBounds,
        0,
        0,
        targetW,
        targetH,
        zoom,
        1,
        includeContourLabels
      );
    }

    // Dynamically adjust JPEG quality if needed to stay under the 30 MB KMZ cap
    const remainingBytes = Math.max(0, maxImageBytes - accumulatedImageBytes);
    const remainingBlocks = totalBlocks - i;
    const perBlockTarget = Math.min(
      remainingBytes,
      Math.floor((remainingBytes / remainingBlocks) * 1.15)
    );

    let currentQuality = baseQuality;
    let jpgBlob = await canvasToJpegBlob(canvas, currentQuality);
    if (!jpgBlob) continue;

    if (jpgBlob.size > perBlockTarget && currentQuality > MIN_JPEG_QUALITY) {
      const ratio = Math.max(0.25, perBlockTarget / Math.max(1, jpgBlob.size));
      currentQuality = Math.max(
        MIN_JPEG_QUALITY,
        Math.min(currentQuality - 0.08, currentQuality * Math.sqrt(ratio))
      );
      const reencoded = await canvasToJpegBlob(canvas, currentQuality);
      if (reencoded) jpgBlob = reencoded;

      if (jpgBlob.size > perBlockTarget && currentQuality > MIN_JPEG_QUALITY) {
        const floorEncoded = await canvasToJpegBlob(canvas, MIN_JPEG_QUALITY);
        if (floorEncoded) jpgBlob = floorEncoded;
      }
    }

    if (accumulatedImageBytes + jpgBlob.size > maxImageBytes) {
      throw new Error(
        `KMZ imagery exceeded the 30 MB cap at block ${i + 1}/${totalBlocks}. Lower KMZ Detail Zoom by 1 or shrink the Area of Interest.`
      );
    }

    const fileName = `tile_${by}_${bx}.jpg`;
    // JPEGs are already compressed; STORE avoids redundant deflate work and speeds up large exports
    filesFolder?.file(fileName, jpgBlob, { compression: 'STORE' });
    accumulatedImageBytes += jpgBlob.size;

    overlays.push(`    <GroundOverlay>
      <name>${escapeXml(name)} (${bx},${by})</name>
      <drawOrder>50</drawOrder>
      <Icon>
        <href>files/${fileName}</href>
      </Icon>
      <LatLonBox>
        <north>${blockBounds.north.toFixed(7)}</north>
        <south>${blockBounds.south.toFixed(7)}</south>
        <east>${blockBounds.east.toFixed(7)}</east>
        <west>${blockBounds.west.toFixed(7)}</west>
      </LatLonBox>
    </GroundOverlay>`);

    onProgress?.(
      5 + Math.round(((i + 1) / Math.max(1, totalBlocks)) * 87),
      `Building KMZ (${i + 1}/${totalBlocks} blocks · ${formatBytes(accumulatedImageBytes)} / 30 MB)...`
    );
  }

  if (overlays.length === 0) {
    throw new Error('No imagery tiles were available to build the KMZ archive.');
  }

  const docKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Folder>
    <name>${escapeXml(name)}</name>
    <description>Exported from TopoPress (Zoom ${zoom})</description>
${overlays.join('\n')}
  </Folder>
</kml>`;

  zip.file('doc.kml', docKml, { compression: 'DEFLATE' });
  onProgress?.(94, 'Packaging .kmz archive...');
  const kmzBlob = await zip.generateAsync({ type: 'blob' });

  if (kmzBlob.size > MAX_KMZ_BYTES) {
    throw new Error(
      `Generated KMZ (${formatBytes(kmzBlob.size)}) exceeded the 30 MB cap. Lower KMZ Detail Zoom by 1 or shrink the Area of Interest.`
    );
  }

  const filename = `${sanitizeFileSlug(name)}.kmz`;
  triggerFileDownload(kmzBlob, filename);
  onProgress?.(100, `KMZ exported (${formatBytes(kmzBlob.size)}).`);

  return {
    filename,
    sizeBytes: kmzBlob.size,
    tileCount: totalTiles,
    blockCount: overlays.length,
  };
}
