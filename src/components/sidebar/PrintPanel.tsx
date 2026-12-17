import {
  Crosshair,
  Download,
  Eye,
  FileImage,
  Globe,
  ImagePlus,
  Maximize2,
  Trash2,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type {
  BoundingBox,
  PaperSizeId,
  PrintLayoutConfig,
  PrintLogoPosition,
  PrintMarginaliaPosition,
  PrintTitlePosition,
  PrintUnitSystem,
  VectorLayer,
} from '../../types/map';
import { DEFAULT_WGS84_CRS, PAPER_PRESETS } from '../../types/map';
import {
  calculateAreaSqKm,
  computePrintFrameBounds,
  fitScaleToBounds,
  getPaperDimensionsIn,
  isVectorLayerInLegend,
  isVectorLayerOnPrint,
} from '../../utils/geo';
import { PrintCrsModal } from '../PrintCrsModal';

interface PrintPanelProps {
  config: PrintLayoutConfig;
  onChange: (patch: Partial<PrintLayoutConfig>) => void;
  vectorLayers: VectorLayer[];
  viewportCenter: { lat: number; lng: number };
  aoiBounds: BoundingBox | null;
  onPreviewSheet: () => void;
  onDirectExportPdf: () => void;
  onDirectExportPng: () => void;
  onZoomToPrintFrame: () => void;
  isRendering: boolean;
  progressText: string | null;
}

const SCALE_PRESETS = [10000, 24000, 50000, 100000];
const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const ALLOWED_LOGO_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'image/gif',
]);

export function formatVerbalScale(scaleDenominator: number, unitSystem: PrintUnitSystem): string {
  if (unitSystem === 'imperial') {
    const feetPerInch = scaleDenominator / 12;
    if (feetPerInch >= 5280) {
      return `1 in = ${(feetPerInch / 5280).toFixed(2)} mi`;
    }
    return `1 in = ${Math.round(feetPerInch).toLocaleString()} ft`;
  }
  const metersPerCm = scaleDenominator / 100;
  if (metersPerCm >= 1000) {
    return `1 cm = ${(metersPerCm / 1000).toFixed(2)} km`;
  }
  return `1 cm = ${Math.round(metersPerCm).toLocaleString()} m`;
}

export function PrintPanel({
  config,
  onChange,
  vectorLayers,
  viewportCenter,
  aoiBounds,
  onPreviewSheet,
  onDirectExportPdf,
  onDirectExportPng,
  onZoomToPrintFrame,
  isRendering,
  progressText,
}: PrintPanelProps) {
  const [crsModalOpen, setCrsModalOpen] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const printSelectedCount = vectorLayers.filter((v) => isVectorLayerOnPrint(v, config)).length;
  const legendSelectedCount = vectorLayers.filter((v) => isVectorLayerInLegend(v, config)).length;
  const allOnPrint = vectorLayers.length > 0 && printSelectedCount === vectorLayers.length;
  const allInLegend = vectorLayers.length > 0 && legendSelectedCount === vectorLayers.length;
  const hasLayerOverrides = vectorLayers.some(
    (v) =>
      config.printLayerVisibility?.[v.id] !== undefined ||
      config.legendLayerVisibility?.[v.id] !== undefined
  );

  const handleToggleLayerPrint = (layerId: string, checked: boolean) => {
    onChange({
      printLayerVisibility: {
        ...(config.printLayerVisibility ?? {}),
        [layerId]: checked,
      },
    });
  };

  const handleToggleLayerLegend = (layerId: string, checked: boolean) => {
    const patch: Partial<PrintLayoutConfig> = {
      legendLayerVisibility: {
        ...(config.legendLayerVisibility ?? {}),
        [layerId]: checked,
      },
    };
    if (checked && !config.showLegend) {
      patch.showLegend = true;
    }
    onChange(patch);
  };

  const handleToggleAllPrint = (checked: boolean) => {
    const next: Record<string, boolean> = {};
    for (const layer of vectorLayers) {
      next[layer.id] = checked;
    }
    onChange({ printLayerVisibility: next });
  };

  const handleToggleAllLegend = (checked: boolean) => {
    const next: Record<string, boolean> = {};
    for (const layer of vectorLayers) {
      next[layer.id] = checked;
    }
    const patch: Partial<PrintLayoutConfig> = { legendLayerVisibility: next };
    if (checked && !config.showLegend) {
      patch.showLegend = true;
    }
    onChange(patch);
  };

  const handleResetLayerSelection = () => {
    onChange({
      printLayerVisibility: {},
      legendLayerVisibility: {},
    });
  };

  const isImperial = config.unitSystem === 'imperial';
  const dims = getPaperDimensionsIn(config);
  const frameBounds = computePrintFrameBounds(config);
  const areaSqKm = calculateAreaSqKm(frameBounds);
  const midLatRad = (config.center.lat * Math.PI) / 180;
  const groundWKm = Math.abs(frameBounds.east - frameBounds.west) * 111.31949 * Math.cos(midLatRad);
  const groundHKm = Math.abs(frameBounds.north - frameBounds.south) * 111.13292;

  // Format footprint & area in selected unit system
  const KM_TO_MI = 0.6213711922;
  const KM_TO_FT = 3280.839895;
  const SQKM_TO_SQMI = 0.3861021585;
  const SQKM_TO_ACRES = 247.1053815;
  const IN_TO_MM = 25.4;

  const footprintText = isImperial
    ? groundWKm * KM_TO_MI < 1 && groundHKm * KM_TO_MI < 1
      ? `${Math.round(groundWKm * KM_TO_FT).toLocaleString()} × ${Math.round(groundHKm * KM_TO_FT).toLocaleString()} ft`
      : `${(groundWKm * KM_TO_MI).toFixed(2)} × ${(groundHKm * KM_TO_MI).toFixed(2)} mi`
    : groundWKm < 1 && groundHKm < 1
    ? `${Math.round(groundWKm * 1000).toLocaleString()} × ${Math.round(groundHKm * 1000).toLocaleString()} m`
    : `${groundWKm.toFixed(2)} × ${groundHKm.toFixed(2)} km`;

  const areaText = isImperial
    ? areaSqKm * SQKM_TO_SQMI < 0.5
      ? `${(areaSqKm * SQKM_TO_ACRES).toFixed(1)} ac`
      : `${(areaSqKm * SQKM_TO_SQMI).toFixed(2)} mi²`
    : areaSqKm < 0.5
    ? `${(areaSqKm * 100).toFixed(1)} ha`
    : `${areaSqKm.toFixed(2)} km²`;

  const sheetDimText = isImperial
    ? `${dims.paperWidthIn.toFixed(1)} × ${dims.paperHeightIn.toFixed(1)} in`
    : `${Math.round(dims.paperWidthIn * IN_TO_MM)} × ${Math.round(dims.paperHeightIn * IN_TO_MM)} mm`;

  const mapWellDimText = isImperial
    ? `${dims.mapWidthIn.toFixed(1)} × ${dims.mapHeightIn.toFixed(1)} in`
    : `${Math.round(dims.mapWidthIn * IN_TO_MM)} × ${Math.round(dims.mapHeightIn * IN_TO_MM)} mm`;

  // Logarithmic slider mapping for smooth custom scaling (1:1,000 to 1:500,000)
  const logMin = Math.log10(1000);
  const logMax = Math.log10(500000);
  const sliderVal = Math.max(logMin, Math.min(logMax, Math.log10(Math.max(1000, config.scaleDenominator))));

  const handleUnitChange = (nextUnit: PrintUnitSystem) => {
    if (nextUnit === config.unitSystem) return;
    const patch: Partial<PrintLayoutConfig> = { unitSystem: nextUnit };
    if (config.paperSize === 'custom') {
      if (nextUnit === 'metric' && config.customUnits === 'in') {
        patch.customUnits = 'mm';
        patch.customWidth = Math.round(config.customWidth * IN_TO_MM);
        patch.customHeight = Math.round(config.customHeight * IN_TO_MM);
      } else if (nextUnit === 'imperial' && config.customUnits === 'mm') {
        patch.customUnits = 'in';
        patch.customWidth = Math.round((config.customWidth / IN_TO_MM) * 10) / 10;
        patch.customHeight = Math.round((config.customHeight / IN_TO_MM) * 10) / 10;
      }
    }
    onChange(patch);
  };

  const handleFitAoi = () => {
    if (!aoiBounds) return;
    const fittedScale = fitScaleToBounds(config, aoiBounds);
    onChange({
      showFrame: true,
      scaleDenominator: fittedScale,
      center: {
        lat: (aoiBounds.north + aoiBounds.south) / 2,
        lng: (aoiBounds.east + aoiBounds.west) / 2,
      },
    });
  };

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLogoError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_LOGO_TYPES.has(file.type) && !/\.(png|jpe?g|webp|svg|gif)$/i.test(file.name)) {
      setLogoError('Please choose a PNG, JPEG, WebP, or SVG image.');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError('Logo image must be 5 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl.startsWith('data:image/')) {
        setLogoError('Unsupported image format.');
        return;
      }
      // Verify image decodes cleanly before applying
      const testImg = new Image();
      testImg.onload = () => {
        onChange({
          showLogo: true,
          logoDataUrl: dataUrl,
          logoName: file.name,
        });
      };
      testImg.onerror = () => {
        setLogoError('Could not decode this image file.');
      };
      testImg.src = dataUrl;
    };
    reader.onerror = () => {
      setLogoError('Failed to read logo file.');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="p-4 space-y-5">
      {/* Print Frame Toggle & Positioning */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer">
            <input
              type="checkbox"
              checked={config.showFrame}
              onChange={(e) => onChange({ showFrame: e.target.checked })}
              className="accent-blue-700 dark:accent-blue-500 rounded cursor-pointer"
            />
            Show Print Frame on Map
          </label>
          <button
            type="button"
            onClick={onZoomToPrintFrame}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
          >
            Zoom to Frame
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChange({ showFrame: true, center: viewportCenter })}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5" />
            Center Here
          </button>
          <button
            type="button"
            disabled={!aoiBounds}
            onClick={handleFitAoi}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-45 rounded-md transition-colors cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Fit to Area
          </button>
        </div>
      </div>

      {/* Display Units (Imperial vs Metric) */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-slate-900 dark:text-slate-100">Display Units</label>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {isImperial ? 'in · ft / mi · ftUS' : 'mm · m / km · m'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
          <button
            type="button"
            onClick={() => handleUnitChange('imperial')}
            className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
              isImperial
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Imperial (ft / mi)
          </button>
          <button
            type="button"
            onClick={() => handleUnitChange('metric')}
            className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
              !isImperial
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Metric (m / km)
          </button>
        </div>
      </div>

      {/* Custom Representative Fraction Scaling */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <label htmlFor="custom-scale-input" className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Custom Map Scale
          </label>
          <div className="text-right">
            <span className="text-xs font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400">
              1 : {config.scaleDenominator.toLocaleString()}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
          {SCALE_PRESETS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onChange({ scaleDenominator: s, showFrame: true })}
              className={`py-1 text-[11px] font-mono tabular-nums font-medium rounded transition-colors cursor-pointer ${
                config.scaleDenominator === s
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              1:{s / 1000}k
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">1 :</span>
          <input
            id="custom-scale-input"
            type="number"
            min={500}
            max={2000000}
            step={500}
            value={config.scaleDenominator}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (Number.isFinite(val) && val >= 500) {
                onChange({ scaleDenominator: Math.min(2000000, Math.round(val)), showFrame: true });
              }
            }}
            className="flex-1 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
            {formatVerbalScale(config.scaleDenominator, config.unitSystem)}
          </span>
        </div>

        <input
          type="range"
          min={logMin}
          max={logMax}
          step={0.01}
          value={sliderVal}
          onChange={(e) => {
            const raw = Math.round(10 ** Number(e.target.value));
            const rounded = raw < 10000 ? Math.round(raw / 250) * 250 : Math.round(raw / 500) * 500;
            onChange({ scaleDenominator: Math.max(1000, rounded), showFrame: true });
          }}
          className="w-full accent-blue-700 dark:accent-blue-500"
        />

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>Footprint: {footprintText}</span>
          <span>{areaText}</span>
        </div>
      </div>

      {/* Coordinate System & Border Projection */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Coordinate System</h3>
          <span className="text-[11px] font-mono text-blue-700 dark:text-blue-400">{config.crs.code}</span>
        </div>

        <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1">
          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 leading-snug">{config.crs.name}</div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            Border ticks:{' '}
            {config.crs.isGeographic
              ? 'Lat / Lon Degrees (°)'
              : isImperial
              ? 'Projected E / N (US Survey Feet)'
              : 'Projected E / N (Meters)'}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setCrsModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800/80 rounded-md transition-colors cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            NAD83 / NAD27…
          </button>
          <button
            type="button"
            disabled={config.crs.code === DEFAULT_WGS84_CRS.code}
            onClick={() => onChange({ crs: DEFAULT_WGS84_CRS })}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-45 rounded-md transition-colors cursor-pointer"
          >
            Reset WGS 84
          </button>
        </div>
      </div>

      {/* Paper Size & Orientation */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Page Setup</h3>

        <div className="space-y-2">
          <label className="block text-xs text-slate-600 dark:text-slate-400">Paper Format</label>
          <select
            value={config.paperSize}
            onChange={(e) => onChange({ paperSize: e.target.value as PaperSizeId })}
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            {PAPER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        {config.paperSize === 'custom' && (
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Width</label>
              <input
                type="number"
                min={3}
                max={1200}
                step={0.5}
                value={config.customWidth}
                onChange={(e) => onChange({ customWidth: Number(e.target.value) })}
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Height</label>
              <input
                type="number"
                min={3}
                max={1200}
                step={0.5}
                value={config.customHeight}
                onChange={(e) => onChange({ customHeight: Number(e.target.value) })}
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Units</label>
              <select
                value={config.customUnits}
                onChange={(e) => onChange({ customUnits: e.target.value as 'in' | 'mm' })}
                className="w-full px-2 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="in">in</option>
                <option value="mm">mm</option>
              </select>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Orientation</label>
            <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
              {(['portrait', 'landscape'] as const).map((ori) => (
                <button
                  key={ori}
                  type="button"
                  onClick={() => onChange({ orientation: ori })}
                  className={`py-1 text-xs font-medium capitalize rounded transition-colors cursor-pointer ${
                    config.orientation === ori
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {ori}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Print Resolution</label>
            <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
              {([150, 300] as const).map((dpi) => (
                <button
                  key={dpi}
                  type="button"
                  onClick={() => onChange({ dpi })}
                  className={`py-1 text-xs font-mono tabular-nums font-medium rounded transition-colors cursor-pointer ${
                    config.dpi === dpi
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {dpi} DPI
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>Sheet: {sheetDimText}</span>
          <span>Map well: {mapWellDimText}</span>
        </div>
      </div>

      {/* Title, Company Logo & Cartographic Marginalia */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Title &amp; Marginalia</h3>
        <input
          type="text"
          value={config.title}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder="Map Sheet Title"
          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
        <input
          type="text"
          value={config.subtitle}
          onChange={(e) => onChange({ subtitle: e.target.value })}
          placeholder="Subtitle or quadrangle note"
          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
        />

        {/* Title Placement */}
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-500 dark:text-slate-400">Title Placement</label>
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
            {(
              [
                ['header-left', 'Header Left'],
                ['header-center', 'Header Center'],
                ['header-right', 'Header Right'],
                ['map-corner', 'Map Corner'],
              ] as Array<[PrintTitlePosition, string]>
            ).map(([pos, label]) => (
              <button
                key={pos}
                type="button"
                onClick={() => onChange({ titlePosition: pos })}
                className={`py-1 px-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                  config.titlePosition === pos
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Marginalia Info Placement */}
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-500 dark:text-slate-400">Marginalia Info Placement</label>
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
            {(
              [
                ['footer-left', 'Footer Left'],
                ['footer-center', 'Footer Center'],
                ['footer-right', 'Footer Right'],
                ['header-right', 'Header Right'],
              ] as Array<[PrintMarginaliaPosition, string]>
            ).map(([pos, label]) => (
              <button
                key={pos}
                type="button"
                onClick={() => onChange({ marginaliaPosition: pos })}
                className={`py-1 px-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                  config.marginaliaPosition === pos
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Company Logo Upload & Placement */}
        <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={config.showLogo}
                onChange={(e) => onChange({ showLogo: e.target.checked })}
                className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <span>Company Logo</span>
            </label>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              onChange={handleLogoFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => logoInputRef.current?.click()}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              {config.logoDataUrl ? 'Replace' : 'Upload Image'}
            </button>
          </div>

          {logoError && (
            <div className="text-[11px] text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded px-2 py-1">
              {logoError}
            </div>
          )}

          {config.logoDataUrl ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded p-2">
                <div className="bg-white rounded p-1 shrink-0 border border-slate-200/70">
                  <img
                    src={config.logoDataUrl}
                    alt={config.logoName || 'Company logo preview'}
                    className="h-8 max-w-[92px] object-contain"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium text-slate-800 dark:text-slate-200 truncate">
                    {config.logoName || 'Uploaded Logo'}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {config.showLogo ? 'Visible on printed sheet' : 'Hidden (toggle checkbox above)'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChange({ showLogo: false, logoDataUrl: null, logoName: '' })
                  }
                  aria-label="Remove company logo"
                  title="Remove logo"
                  className="p-1 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">Logo Placement</label>
                <div className="grid grid-cols-3 gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-900 rounded-md">
                  {(
                    [
                      ['header-left', 'Header Left'],
                      ['header-right', 'Header Right'],
                      ['map-corner', 'Map Corner'],
                    ] as Array<[PrintLogoPosition, string]>
                  ).map(([pos, label]) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => onChange({ logoPosition: pos, showLogo: true })}
                      className={`py-1 px-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        config.logoPosition === pos
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Upload a PNG, JPG, WebP, or SVG logo to print in the title block or map corner.
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-y-2 gap-x-3 pt-1">
          {(
            [
              ['showGraticule', 'Grid & Border Ticks'],
              ['showScaleBar', isImperial ? 'Imperial Scale Bar' : 'Metric Scale Bar'],
              ['showNorthArrow', 'North Arrow'],
              ['showLegend', 'Vector Legend'],
              ['showContourLabels', 'Contour Labels'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={config[key]}
                onChange={(e) => onChange({ [key]: e.target.checked })}
                className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Per-Layer Print & Legend Selection */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Print & Legend Layers
          </div>
          {vectorLayers.length > 0 && (
            <div className="flex items-center gap-2">
              {hasLayerOverrides ? (
                <button
                  type="button"
                  onClick={handleResetLayerSelection}
                  className="text-[11px] font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
                >
                  Match Map
                </button>
              ) : (
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {printSelectedCount}/{vectorLayers.length} print
                </span>
              )}
            </div>
          )}
        </div>

        {vectorLayers.length === 0 ? (
          <div className="px-3 py-2.5 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md">
            No vector layers yet. Imported vectors, contours, saved parcels, and deed tracts will appear here for print and legend selection.
          </div>
        ) : (
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
            <div className="grid grid-cols-[1fr_54px_62px] items-center gap-1 px-2.5 py-1.5 bg-slate-100/90 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Vector Layer</span>
              <label className="inline-flex items-center justify-center gap-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allOnPrint}
                  onChange={(e) => handleToggleAllPrint(e.target.checked)}
                  aria-label="Toggle all vector layers on print"
                  className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                />
                <span>Print</span>
              </label>
              <label
                className={`inline-flex items-center justify-center gap-1 cursor-pointer select-none ${
                  !config.showLegend ? 'opacity-60' : ''
                }`}
              >
                <input
                  type="checkbox"
                  checked={allInLegend}
                  onChange={(e) => handleToggleAllLegend(e.target.checked)}
                  aria-label="Toggle all vector layers in legend"
                  className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                />
                <span>Legend</span>
              </label>
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/80">
              {vectorLayers.map((layer) => {
                const onPrint = isVectorLayerOnPrint(layer, config);
                const inLegend = isVectorLayerInLegend(layer, config);
                return (
                  <div
                    key={layer.id}
                    className="grid grid-cols-[1fr_54px_62px] items-center gap-1 px-2.5 py-1.5 text-xs hover:bg-white/70 dark:hover:bg-slate-800/90 transition-colors"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0 border border-black/15 dark:border-white/15"
                        style={{ backgroundColor: layer.color }}
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate"
                          title={layer.name}
                        >
                          {layer.name}
                        </div>
                        {!layer.visible && (
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-tight">
                            Hidden on live map
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex justify-center">
                      <input
                        type="checkbox"
                        checked={onPrint}
                        onChange={(e) => handleToggleLayerPrint(layer.id, e.target.checked)}
                        aria-label={`Show ${layer.name} on print`}
                        title="Show on printed map"
                        className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                      />
                    </div>

                    <div className="flex justify-center">
                      <input
                        type="checkbox"
                        checked={inLegend}
                        onChange={(e) => handleToggleLayerLegend(layer.id, e.target.checked)}
                        aria-label={`Show ${layer.name} in legend`}
                        title={
                          config.showLegend
                            ? 'Show in footer legend'
                            : 'Check to include in legend and enable Vector Legend'
                        }
                        className={`accent-blue-700 dark:accent-blue-500 cursor-pointer ${
                          !config.showLegend ? 'opacity-50' : ''
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {!config.showLegend && (
              <div className="px-2.5 py-1.5 text-[10px] text-slate-500 dark:text-slate-400 bg-slate-100/70 dark:bg-slate-900/50 border-t border-slate-200 dark:border-slate-800">
                Vector Legend is off above — checking any Legend box will enable it.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Export Actions */}
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
        {progressText && (
          <div className="px-3 py-2 text-xs font-mono text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/80 rounded-md">
            {progressText}
          </div>
        )}
        <button
          type="button"
          disabled={isRendering}
          onClick={onPreviewSheet}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 dark:border dark:border-slate-700 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview Scaled Sheet
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isRendering}
            onClick={onDirectExportPdf}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export PDF
          </button>
          <button
            type="button"
            disabled={isRendering}
            onClick={onDirectExportPng}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
          >
            <FileImage className="w-3.5 h-3.5" />
            Export PNG
          </button>
        </div>
      </div>

      <PrintCrsModal
        open={crsModalOpen}
        currentCrs={config.crs}
        unitSystem={config.unitSystem}
        frameBounds={frameBounds}
        onSelect={(crs) => onChange({ crs })}
        onClose={() => setCrsModalOpen(false)}
      />
    </div>
  );
}
