import { Download, Globe, HardDriveDownload, SquareDashed, X } from 'lucide-react';
import type { BaseLayerSource, BoundingBox, TileExportConfig } from '../../types/map';
import { estimateKmzSizeBytes, MAX_KMZ_BYTES, MAX_KMZ_TILES } from '../../utils/exporters';
import { calculateAreaSqKm, enumerateTilesForBbox, formatBytes } from '../../utils/geo';

interface TileExportPanelProps {
  baseSources: BaseLayerSource[];
  baseOpacity: number;
  visibleForegroundLayers: BaseLayerSource[];
  config: TileExportConfig;
  onChange: (patch: Partial<TileExportConfig>) => void;
  aoiBounds: BoundingBox | null;
  onSetAoiBounds: (bounds: BoundingBox | null) => void;
  onStartDrawAoi: () => void;
  onUseViewportAsAoi: () => void;
  onDownloadOfflineOnly: () => void;
  onDownloadAndExportMbtiles: () => void;
  onExportKmz: () => void;
  onCancelExport?: () => void;
  visibleRasterCount: number;
  isBusy: boolean;
  progressPct: number;
  progressLabel: string | null;
  errorMsg: string | null;
}

const MAX_MBTILES_ZOOM = 20;
const MAX_MBTILES_TILES = 50000;
const MAX_LOCAL_CACHE_TILES = 5000;

export function TileExportPanel({
  baseSources,
  baseOpacity,
  visibleForegroundLayers,
  config,
  onChange,
  aoiBounds,
  onSetAoiBounds,
  onStartDrawAoi,
  onUseViewportAsAoi,
  onDownloadOfflineOnly,
  onDownloadAndExportMbtiles,
  onExportKmz,
  onCancelExport,
  visibleRasterCount,
  isBusy,
  progressPct,
  progressLabel,
  errorMsg,
}: TileExportPanelProps) {
  const selectedSource = baseSources.find((s) => s.id === config.sourceId) ?? baseSources[0];
  const nativeMaxZoom = selectedSource?.maxZoom ?? 18;
  const maxAllowedZoom = MAX_MBTILES_ZOOM;

  const isBaseTransparent = baseOpacity <= 0.001;
  const bakeForegrounds = config.bakeForegroundLayers !== false;
  const activeForegroundCount = bakeForegrounds ? visibleForegroundLayers.length : 0;
  const activeRasterCount = config.bakeRasters ? visibleRasterCount : 0;
  const hasNothingToExport =
    isBaseTransparent && activeForegroundCount === 0 && activeRasterCount === 0;
  const willExportPng = baseOpacity < 0.999 || selectedSource?.format === 'png';

  const tileStats = aoiBounds
    ? enumerateTilesForBbox(aoiBounds, config.minZoom, config.maxZoom, 1)
    : { totalCount: 0 };

  const kmzStats = aoiBounds
    ? enumerateTilesForBbox(aoiBounds, config.kmzZoom, config.kmzZoom, 1)
    : { totalCount: 0 };

  const estBytes = tileStats.totalCount * (willExportPng ? 38000 : 22000);
  const estKmzBytes = estimateKmzSizeBytes(kmzStats.totalCount);
  const tooManyMbtiles = tileStats.totalCount > MAX_MBTILES_TILES;
  const tooManyLocalTiles = tileStats.totalCount > MAX_LOCAL_CACHE_TILES;
  const exceedsNativeZoom = !isBaseTransparent && config.maxZoom > nativeMaxZoom;
  const tooManyKmzTiles = kmzStats.totalCount > MAX_KMZ_TILES;

  return (
    <div className="p-4 space-y-5">
      {/* Area of Interest Selection */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Area of Interest (AOI)</h2>
          {aoiBounds && (
            <button
              type="button"
              onClick={() => onSetAoiBounds(null)}
              className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
            >
              <X className="w-3 h-3" /> Clear
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onStartDrawAoi}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800/80 rounded-md transition-colors cursor-pointer"
        >
          <SquareDashed className="w-4 h-4" />
          Draw Selection Box on Map
        </button>

        <button
          type="button"
          onClick={onUseViewportAsAoi}
          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
        >
          <Globe className="w-3.5 h-3.5" />
          Current Map View
        </button>

        {aoiBounds ? (
          <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1.5 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
            <div className="flex justify-between">
              <span>N {aoiBounds.north.toFixed(5)}°</span>
              <span>S {aoiBounds.south.toFixed(5)}°</span>
            </div>
            <div className="flex justify-between">
              <span>W {aoiBounds.west.toFixed(5)}°</span>
              <span>E {aoiBounds.east.toFixed(5)}°</span>
            </div>
            <div className="pt-1 border-t border-slate-200 dark:border-slate-700 flex justify-between text-slate-800 dark:text-slate-200 font-medium">
              <span>Selected Area</span>
              <span>{calculateAreaSqKm(aoiBounds).toFixed(2)} km²</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Draw a bounding box or use the current map view to calculate tiles for MBTiles and KMZ export.
          </p>
        )}
      </div>

      {/* Source & Package Name */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div>
          <label className="block text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1.5">Map Data Source</label>
          <select
            value={config.sourceId}
            onChange={(e) => onChange({ sourceId: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            {baseSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.provider})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Package Name</label>
          <input
            type="text"
            value={config.packageName}
            onChange={(e) => onChange({ packageName: e.target.value })}
            placeholder="e.g. TopoPress Map"
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        {visibleForegroundLayers.length > 0 && (
          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={bakeForegrounds}
              onChange={(e) => onChange({ bakeForegroundLayers: e.target.checked })}
              className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
            />
            <span>
              Bake {visibleForegroundLayers.length} foreground layer{visibleForegroundLayers.length > 1 ? 's' : ''} into MBTiles &amp; KMZ{' '}
              <span className="text-slate-500 dark:text-slate-400">
                ({visibleForegroundLayers.map((l) => l.name).join(', ')})
              </span>
            </span>
          </label>
        )}

        {visibleRasterCount > 0 && (
          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={config.bakeRasters}
              onChange={(e) => onChange({ bakeRasters: e.target.checked })}
              className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
            />
            <span>
              Bake {visibleRasterCount} visible imagery overlay{visibleRasterCount > 1 ? 's' : ''} into MBTiles &amp; KMZ exports
            </span>
          </label>
        )}

        {isBaseTransparent && (
          hasNothingToExport ? (
            <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded px-2.5 py-1.5">
              Background base opacity is 0% (transparent). Enable at least one foreground layer or imagery overlay to export transparent PNG tiles.
            </p>
          ) : (
            <p className="text-[11px] text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 rounded px-2.5 py-1.5">
              Background base opacity is 0% (transparent) — MBTiles will export as transparent PNG overlay tiles.
            </p>
          )
        )}
      </div>

      {/* MBTiles Zoom Range */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">MBTiles &amp; Offline Cache</h3>
          <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
            z{config.minZoom} – z{config.maxZoom}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Min Zoom</label>
            <input
              type="number"
              min={1}
              max={Math.min(config.maxZoom, maxAllowedZoom)}
              value={config.minZoom}
              onChange={(e) => {
                const v = Math.max(1, Math.min(maxAllowedZoom, Number(e.target.value)));
                onChange({ minZoom: v, maxZoom: Math.max(v, config.maxZoom) });
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Max Zoom</label>
            <input
              type="number"
              min={config.minZoom}
              max={maxAllowedZoom}
              value={config.maxZoom}
              onChange={(e) => {
                const v = Math.max(config.minZoom, Math.min(maxAllowedZoom, Number(e.target.value)));
                onChange({ maxZoom: v });
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-slate-500 dark:text-slate-400">Tile Estimate</span>
          <span className={tooManyMbtiles ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-900 dark:text-slate-100 font-medium'}>
            {tileStats.totalCount.toLocaleString()} tiles · ~{formatBytes(estBytes)}
          </span>
        </div>

        {exceedsNativeZoom && (
          <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded px-2.5 py-1.5">
            {selectedSource?.name} natively serves up to z{nativeMaxZoom}; tiles above z{nativeMaxZoom} will be included where available.
          </p>
        )}

        {tooManyMbtiles ? (
          <p className="text-[11px] text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded px-2.5 py-1.5">
            MBTiles export limit is {MAX_MBTILES_TILES.toLocaleString()} tiles. Reduce Max Zoom or select a smaller area.
          </p>
        ) : tooManyLocalTiles ? (
          <p className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-1.5">
            Local browser cache supports up to {MAX_LOCAL_CACHE_TILES.toLocaleString()} tiles. Use Export .mbtiles for up to {MAX_MBTILES_TILES.toLocaleString()} tiles.
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!aoiBounds || tooManyLocalTiles || hasNothingToExport || isBusy}
            onClick={onDownloadOfflineOnly}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-45 rounded-md transition-colors cursor-pointer"
          >
            <HardDriveDownload className="w-3.5 h-3.5" />
            Cache Locally
          </button>
          <button
            type="button"
            disabled={!aoiBounds || tooManyMbtiles || hasNothingToExport || isBusy}
            onClick={onDownloadAndExportMbtiles}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-45 rounded-md transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export .mbtiles
          </button>
        </div>
      </div>

      {/* KMZ Imagery Export */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">KMZ GroundOverlay Imagery</h3>
          <span
            className={`text-[11px] font-mono tabular-nums ${
              tooManyKmzTiles ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {kmzStats.totalCount.toLocaleString()} base tiles
          </span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <label htmlFor="kmz-zoom" className="text-xs text-slate-600 dark:text-slate-400">
            KMZ Detail Zoom
          </label>
          <input
            id="kmz-zoom"
            type="number"
            min={1}
            max={maxAllowedZoom}
            value={config.kmzZoom}
            onChange={(e) =>
              onChange({ kmzZoom: Math.max(1, Math.min(maxAllowedZoom, Number(e.target.value))) })
            }
            className="w-20 px-2.5 py-1 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-slate-500 dark:text-slate-400">Est. KMZ Size</span>
          <span className={tooManyKmzTiles ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-900 dark:text-slate-100 font-medium'}>
            {aoiBounds
              ? `~${formatBytes(estKmzBytes)} · ${formatBytes(MAX_KMZ_BYTES)} cap`
              : `Up to ${formatBytes(MAX_KMZ_BYTES)}`}
          </span>
        </div>

        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={config.kmzBurnVectors}
              onChange={(e) => onChange({ kmzBurnVectors: e.target.checked })}
              className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
            />
            <span>Burn visible vector &amp; contour layers onto KMZ imagery</span>
          </label>

          {config.kmzBurnVectors && (
            <label className="flex items-center gap-2 pl-5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={config.kmzIncludeContourLabels}
                onChange={(e) => onChange({ kmzIncludeContourLabels: e.target.checked })}
                className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <span>Include index contour elevation labels</span>
            </label>
          )}
        </div>

        {tooManyKmzTiles ? (
          <p className="text-[11px] text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded px-2.5 py-1.5">
            KMZ detail zoom exceeds {MAX_KMZ_TILES.toLocaleString()} base tiles (30 MB cap). Lower KMZ Detail Zoom or shrink the area.
          </p>
        ) : kmzStats.totalCount > 1440 ? (
          <p className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-1.5">
            Adaptive JPEG compression will automatically keep the exported .kmz under 30 MB.
          </p>
        ) : null}

        <button
          type="button"
          disabled={!aoiBounds || tooManyKmzTiles || isBusy}
          onClick={onExportKmz}
          className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-45 rounded-md transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Export .kmz Imagery
        </button>
      </div>

      {/* Live Progress / Error */}
      {progressLabel && (
        <div className="space-y-1.5 pt-2">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
            <span className="truncate">{progressLabel}</span>
            <div className="flex items-center gap-2 shrink-0">
              <span>{progressPct}%</span>
              {isBusy && onCancelExport && (
                <button
                  type="button"
                  onClick={onCancelExport}
                  className="text-rose-600 hover:text-rose-800 dark:text-rose-400 dark:hover:text-rose-300 font-sans font-medium underline cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
          <div className="h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-700 dark:bg-blue-500 transition-all duration-150"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="px-3 py-2 text-xs text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded-md">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
