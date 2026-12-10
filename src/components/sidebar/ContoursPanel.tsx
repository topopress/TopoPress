import { Download, Mountain, SquareDashed } from 'lucide-react';
import type { BoundingBox, ContourConfig, ElevationSourceId } from '../../types/map';
import { calculateAreaSqKm } from '../../utils/geo';

interface ContoursPanelProps {
  config: ContourConfig;
  onChange: (patch: Partial<ContourConfig>) => void;
  targetBounds: BoundingBox | null;
  hasAoi: boolean;
  onStartDrawAoi: () => void;
  onGenerate: () => void;
  isGenerating: boolean;
  lastStats: {
    minElevation: number;
    maxElevation: number;
    units: 'ft' | 'm';
    intervalUsed: number;
    featureCount: number;
    indexCount: number;
    sourceLabel: string;
    groundResolutionMeters?: number;
    fallbackUsed: boolean;
  } | null;
  errorMsg: string | null;
  hasContourLayer: boolean;
  onExportLatestDxf: () => void;
}

const INTERVAL_PRESETS_FT = [1, 2, 5, 10, 20, 40];
const INTERVAL_PRESETS_M = [0.5, 1, 2, 5, 10, 20];

export function ContoursPanel({
  config,
  onChange,
  targetBounds,
  hasAoi,
  onStartDrawAoi,
  onGenerate,
  isGenerating,
  lastStats,
  errorMsg,
  hasContourLayer,
  onExportLatestDxf,
}: ContoursPanelProps) {
  const presets = config.units === 'ft' ? INTERVAL_PRESETS_FT : INTERVAL_PRESETS_M;
  const areaSqKm = targetBounds ? calculateAreaSqKm(targetBounds) : 0;

  return (
    <div className="p-4 space-y-5">
      {/* Elevation Data Source (Defaults to USGS 3DEP 1m DEM) */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Mountain className="w-4 h-4 text-slate-600" />
          <h2 className="text-xs font-semibold text-slate-900">DEM Elevation Source</h2>
        </div>

        <select
          value={config.source}
          onChange={(e) => onChange({ source: e.target.value as ElevationSourceId })}
          className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          <option value="usgs-3dep-1m">USGS 3DEP 1m DEM (Default — 1m LiDAR Priority)</option>
          <option value="usgs-3dep-1m-strict">USGS 3DEP 1m LiDAR Only (Strict 1m Footprint)</option>
          <option value="terrarium-global">Global Terrarium DEM (Outside US Coverage)</option>
        </select>

        <p className="text-[11px] text-slate-500 leading-relaxed">
          Queries the USGS 3DEP ImageServer in native Web Mercator filtering for 1m LiDAR bare-earth DEMs (<span className="font-mono">LowPS=1</span>). For native 1m spacing, draw a smaller AOI (&le; 650m wide) or choose Ultra sampling.
        </p>
      </div>

      {/* Target Extent */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900">Contour Extent</h3>
          <button
            type="button"
            onClick={onStartDrawAoi}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
          >
            <SquareDashed className="w-3.5 h-3.5" />
            Draw Box
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-md">
          {(
            [
              ['print-frame', 'Print Frame'],
              ['aoi', 'Selected AOI'],
              ['viewport', 'Map View'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChange({ regionMode: id })}
              className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                config.regionMode === id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {config.regionMode === 'aoi' && !hasAoi ? (
          <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
            No AOI box drawn yet. Draw a box on the map or switch extent to Print Frame or Map View.
          </p>
        ) : (
          targetBounds && (
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
              <span>Coverage Area</span>
              <span>{areaSqKm.toFixed(2)} km²</span>
            </div>
          )
        )}
      </div>

      {/* Interval & Units */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900">Contour Interval</h3>
          <div className="inline-flex p-0.5 bg-slate-100 rounded-md">
            {(['ft', 'm'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() =>
                  onChange({
                    units: u,
                    interval: u === 'ft' ? 20 : 5,
                  })
                }
                className={`px-2.5 py-0.5 text-[11px] font-mono font-medium rounded transition-colors cursor-pointer ${
                  config.units === u
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-md">
          {presets.map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => onChange({ interval: val })}
              className={`py-1 text-xs font-mono tabular-nums font-medium rounded transition-colors cursor-pointer ${
                config.interval === val
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {val} {config.units}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">
              Custom Interval ({config.units})
            </label>
            <input
              type="number"
              min={config.units === 'm' ? 0.25 : 0.5}
              max={2000}
              step={config.units === 'm' ? 0.25 : 0.5}
              value={config.interval}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (Number.isFinite(raw) && raw > 0) {
                  onChange({ interval: Math.max(0.25, raw) });
                }
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Index Every N Lines</label>
            <input
              type="number"
              min={2}
              max={10}
              value={config.indexEvery}
              onChange={(e) =>
                onChange({ indexEvery: Math.max(2, Math.min(10, Number(e.target.value))) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md"
            />
          </div>
        </div>
      </div>

      {/* Sampling Precision, Smoothing & Layer Style */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">DEM Sample Grid</label>
            <select
              value={config.gridSize}
              onChange={(e) => onChange({ gridSize: Number(e.target.value) })}
              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value={240}>Fast (240px)</option>
              <option value={400}>High Detail (400px)</option>
              <option value={640}>Ultra / 1m Native (640px)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Surface Smoothing</label>
            <select
              value={config.smoothIterations}
              onChange={(e) => onChange({ smoothIterations: Number(e.target.value) })}
              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value={0}>Off (Exact 1m Grid)</option>
              <option value={1}>Light (Cartographic)</option>
              <option value={2}>Medium (Clean Topo)</option>
              <option value={3}>Heavy (Generalized)</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex-1">
            <label className="block text-[11px] text-slate-500 mb-1">Output Layer Name</label>
            <input
              type="text"
              value={config.layerName}
              onChange={(e) => onChange({ layerName: e.target.value })}
              placeholder="USGS 3DEP 1m Contours"
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Color</label>
            <input
              type="color"
              value={config.color}
              onChange={(e) => onChange({ color: e.target.value })}
              className="w-9 h-8 border border-slate-300 rounded-md cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Generate Action */}
      <div className="pt-2 space-y-3">
        <button
          type="button"
          disabled={isGenerating || !targetBounds}
          onClick={onGenerate}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
        >
          <Mountain className="w-4 h-4" />
          {isGenerating ? 'Sampling USGS 3DEP 1m DEM…' : 'Generate Contours'}
        </button>

        {errorMsg && (
          <div className="px-3 py-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md">
            {errorMsg}
          </div>
        )}

        {lastStats && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">{lastStats.sourceLabel}</span>
              {lastStats.groundResolutionMeters !== undefined && (
                <span className="font-mono text-[11px] text-blue-700 tabular-nums">
                  {lastStats.groundResolutionMeters} m/px
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-y-1 font-mono tabular-nums text-[11px] text-slate-600">
              <span>Min: {lastStats.minElevation.toLocaleString()} {lastStats.units}</span>
              <span>Max: {lastStats.maxElevation.toLocaleString()} {lastStats.units}</span>
              <span>Lines: {lastStats.featureCount.toLocaleString()}</span>
              <span>Interval: {lastStats.intervalUsed} {lastStats.units}</span>
            </div>
            {lastStats.fallbackUsed && (
              <p className="text-[11px] text-amber-700 pt-1">
                Area is outside US 3DEP coverage; automatically used Global Terrarium DEM.
              </p>
            )}
          </div>
        )}

        {hasContourLayer && (
          <button
            type="button"
            onClick={onExportLatestDxf}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Contours to DXF (NAD83 / NAD27)…
          </button>
        )}
      </div>
    </div>
  );
}
