import { Download, Mountain, SquareDashed } from 'lucide-react';
import { useEffect, useState } from 'react';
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

  const [intervalText, setIntervalText] = useState(String(config.interval));
  const [indexIntervalText, setIndexIntervalText] = useState(String(config.indexInterval));

  useEffect(() => {
    setIntervalText(String(config.interval));
  }, [config.interval]);

  useEffect(() => {
    setIndexIntervalText(String(config.indexInterval));
  }, [config.indexInterval]);

  const computeDefaultIndex = (intervalVal: number) =>
    Math.round(intervalVal * 5 * 1000) / 1000;

  const applyInterval = (nextInterval: number, nextUnits?: 'ft' | 'm') => {
    const clean = Math.max(0.25, Math.round(nextInterval * 1000) / 1000);
    onChange({
      ...(nextUnits ? { units: nextUnits } : {}),
      interval: clean,
      indexInterval: computeDefaultIndex(clean),
    });
  };

  return (
    <div className="p-4 space-y-5">
      {/* Elevation Data Source (Defaults to USGS 3DEP 1m DEM) */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Mountain className="w-4 h-4 text-slate-600 dark:text-slate-400" />
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">DEM Elevation Source</h2>
        </div>

        <select
          value={config.source}
          onChange={(e) => onChange({ source: e.target.value as ElevationSourceId })}
          className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          <option value="usgs-3dep-1m">USGS 3DEP 1m DEM (Default — 1m LiDAR Priority)</option>
          <option value="usgs-3dep-1m-strict">USGS 3DEP 1m LiDAR Only (Strict 1m Footprint)</option>
          <option value="terrarium-global">Global Terrarium DEM (Outside US Coverage)</option>
        </select>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Queries the USGS 3DEP ImageServer in native Web Mercator filtering for 1m LiDAR bare-earth DEMs (<span className="font-mono">LowPS=1</span>) using Ultra 1m sampling with clean cartographic smoothing.
        </p>
      </div>

      {/* Target Extent */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Contour Extent</h3>
          <button
            type="button"
            onClick={onStartDrawAoi}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
          >
            <SquareDashed className="w-3.5 h-3.5" />
            Draw Box
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
          {(
            [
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
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {config.regionMode === 'aoi' && !hasAoi ? (
          <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded px-2.5 py-1.5">
            No AOI box drawn yet. Draw a box on the map or switch extent to Map View.
          </p>
        ) : (
          targetBounds && (
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>Coverage Area</span>
              <span>{areaSqKm.toFixed(2)} km²</span>
            </div>
          )
        )}
      </div>

      {/* Interval & Units */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Contour Interval</h3>
          <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
            {(['ft', 'm'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => applyInterval(u === 'ft' ? 20 : 5, u)}
                className={`px-2.5 py-0.5 text-[11px] font-mono font-medium rounded transition-colors cursor-pointer ${
                  config.units === u
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
          {presets.map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => applyInterval(val)}
              className={`py-1 text-xs font-mono tabular-nums font-medium rounded transition-colors cursor-pointer ${
                config.interval === val
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {val} {config.units}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
              Custom Interval ({config.units})
            </label>
            <input
              type="number"
              min={0.25}
              max={5000}
              step="any"
              value={intervalText}
              onChange={(e) => {
                const text = e.target.value;
                setIntervalText(text);
                const raw = Number(text);
                if (text.trim() !== '' && Number.isFinite(raw) && raw >= 0.25 && raw <= 5000) {
                  onChange({
                    interval: raw,
                    indexInterval: computeDefaultIndex(raw),
                  });
                }
              }}
              onBlur={() => {
                const raw = Number(intervalText);
                if (!Number.isFinite(raw) || raw < 0.25) {
                  setIntervalText(String(config.interval));
                } else {
                  const clamped = Math.min(5000, Math.max(0.25, raw));
                  onChange({
                    interval: clamped,
                    indexInterval: computeDefaultIndex(clamped),
                  });
                  setIntervalText(String(clamped));
                }
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
              Index Interval ({config.units})
            </label>
            <input
              type="number"
              min={0.25}
              step="any"
              value={indexIntervalText}
              onChange={(e) => {
                const text = e.target.value;
                setIndexIntervalText(text);
                const raw = Number(text);
                if (text.trim() !== '' && Number.isFinite(raw) && raw > 0) {
                  onChange({ indexInterval: raw });
                }
              }}
              onBlur={() => {
                const raw = Number(indexIntervalText);
                if (!Number.isFinite(raw) || raw <= 0) {
                  setIndexIntervalText(String(config.indexInterval));
                } else {
                  const clean = Math.max(config.interval, raw);
                  onChange({ indexInterval: clean });
                  setIndexIntervalText(String(clean));
                }
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>
      </div>

      {/* Output Layer Style */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Output Layer Name</label>
            <input
              type="text"
              value={config.layerName}
              onChange={(e) => onChange({ layerName: e.target.value })}
              placeholder="USGS 3DEP 1m Contours"
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Color</label>
            <input
              type="color"
              value={config.color}
              onChange={(e) => onChange({ color: e.target.value })}
              className="w-9 h-8 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md cursor-pointer"
            />
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-0.5">
          <input
            type="checkbox"
            checked={config.showLabels}
            onChange={(e) => onChange({ showLabels: e.target.checked })}
            className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
          />
          <span>
            Label index contours with elevation
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Scales automatically with map zoom; toggleable in exports
            </span>
          </span>
        </label>
      </div>

      {/* Generate Action */}
      <div className="pt-2 space-y-3">
        <button
          type="button"
          disabled={isGenerating || !targetBounds}
          onClick={onGenerate}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
        >
          <Mountain className="w-4 h-4" />
          {isGenerating ? 'Sampling USGS 3DEP 1m DEM…' : 'Generate Contours'}
        </button>

        {errorMsg && (
          <div className="px-3 py-2 text-xs text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded-md">
            {errorMsg}
          </div>
        )}

        {lastStats && (
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{lastStats.sourceLabel}</span>
              {lastStats.groundResolutionMeters !== undefined && (
                <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 tabular-nums">
                  {lastStats.groundResolutionMeters} m/px
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-y-1 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
              <span>Min: {lastStats.minElevation.toLocaleString()} {lastStats.units}</span>
              <span>Max: {lastStats.maxElevation.toLocaleString()} {lastStats.units}</span>
              <span>Lines: {lastStats.featureCount.toLocaleString()}</span>
              <span>Interval: {lastStats.intervalUsed} {lastStats.units}</span>
            </div>
            {lastStats.fallbackUsed && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 pt-1">
                Area is outside US 3DEP coverage; automatically used Global Terrarium DEM.
              </p>
            )}
          </div>
        )}

        {hasContourLayer && (
          <button
            type="button"
            onClick={onExportLatestDxf}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Contours to DXF (NAD83 / NAD27)…
          </button>
        )}
      </div>
    </div>
  );
}
