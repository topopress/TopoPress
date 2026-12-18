import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Image as ImageIcon,
  Landmark,
  Layers,
  MapPin,
  Mountain,
  Package,
  Pentagon,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Spline,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import {
  BASE_MAP_STYLE_PRESETS,
  BUILTIN_USGS_OVERLAYS,
  DEFAULT_BASE_MAP_STYLE,
  isBaseMapStyleModified,
  type BaseLayerSource,
  type BaseMapStyleConfig,
  type BaseMapStylePreset,
  type BaseOverlayLayer,
  type BoundingBox,
  type DownloadedTileSet,
  type MapToolMode,
  type ParcelLayerConfig,
  type RasterOverlay,
  type VectorLayer,
  type WorkspaceTab,
} from '../../types/map';
import { computeGeoJsonBounds, formatBytes } from '../../utils/geo';
import { geoJsonToKml } from '../../utils/vectorParsers';
import { triggerFileDownload } from '../../utils/exporters';
import {
  getEffectiveFeatureColor,
  getEffectiveFeatureOpacity,
  getEffectiveFeatureWeight,
  getFeatureBounds,
  getFeatureDisplayTitle,
  getFeatureGeometryKind,
  getFeatureStyleOverride,
  hasFeatureStyleOverride,
  isFeatureLabelEnabled,
  isFeatureVisible,
  type VectorFeatureStylePatch,
} from '../../utils/vectorFeatureStyles';

interface LayersPanelProps {
  baseSources: BaseLayerSource[];
  activeBaseId: string;
  onSelectBase: (id: string) => void;
  baseOpacity: number;
  onChangeBaseOpacity: (val: number) => void;
  baseMapStyle: BaseMapStyleConfig;
  onChangeBaseMapStyle: (patch: Partial<BaseMapStyleConfig>) => void;
  onApplyBaseMapPreset: (preset: BaseMapStylePreset) => void;
  onResetBaseMapStyle: () => void;
  foregroundBaseLayers: BaseOverlayLayer[];
  onToggleForegroundBaseLayer: (sourceId: string, defaultOpacity?: number) => void;
  onToggleForegroundBaseVisible: (sourceId: string) => void;
  onChangeForegroundBaseOpacity: (sourceId: string, opacity: number) => void;
  onMoveForegroundBaseLayer: (sourceId: string, direction: 'up' | 'down') => void;
  onRemoveForegroundBaseLayer: (sourceId: string) => void;
  onClearForegroundBaseLayers: () => void;
  onOpenCustomSourceModal: () => void;
  onDeleteCustomSource: (id: string) => void;
  rasterOverlays: RasterOverlay[];
  isUploadingRaster: boolean;
  onUploadGeoTiff: (file: File) => void;
  onToggleRasterVisible: (id: string) => void;
  onChangeRasterOpacity: (id: string, opacity: number) => void;
  onDeleteRasterOverlay: (id: string) => void;
  downloadedTileSets: DownloadedTileSet[];
  onToggleTileSetVisible: (id: string) => void;
  onChangeTileSetOpacity: (id: string, opacity: number) => void;
  onDeleteTileSet: (id: string) => void;
  onExportTileSetMbtiles: (tileSet: DownloadedTileSet) => void;
  onExportTileSetKmz: (tileSet: DownloadedTileSet) => void;
  vectorLayers: VectorLayer[];
  onImportVectorFile: (file: File) => void;
  onToggleVectorVisible: (id: string) => void;
  onUpdateVectorStyle: (
    id: string,
    patch: Partial<Pick<VectorLayer, 'color' | 'weight' | 'opacity' | 'showLabels'>>
  ) => void;
  onUpdateVectorFeatureStyle: (
    layerId: string,
    featureIndex: number,
    patch: VectorFeatureStylePatch | null
  ) => void;
  onDeleteVectorLayer: (id: string) => void;
  onExportVectorDxf: (layer: VectorLayer) => void;
  parcelConfig: ParcelLayerConfig;
  parcelCount: number;
  parcelSourceName?: string;
  onToggleParcelsEnabled: () => void;
  onChangeParcelsOpacity: (opacity: number) => void;
  onZoomToBounds: (bounds: BoundingBox) => void;
  onNavigateTab: (tab: WorkspaceTab) => void;
  onStartDrawMode: (mode: MapToolMode) => void;
  busyLabel: string | null;
}

export function LayersPanel({
  baseSources,
  activeBaseId,
  onSelectBase,
  baseOpacity,
  onChangeBaseOpacity,
  baseMapStyle,
  onChangeBaseMapStyle,
  onApplyBaseMapPreset,
  onResetBaseMapStyle,
  foregroundBaseLayers,
  onToggleForegroundBaseLayer,
  onToggleForegroundBaseVisible,
  onChangeForegroundBaseOpacity,
  onMoveForegroundBaseLayer,
  onRemoveForegroundBaseLayer,
  onClearForegroundBaseLayers,
  onOpenCustomSourceModal,
  onDeleteCustomSource,
  rasterOverlays,
  isUploadingRaster,
  onUploadGeoTiff,
  onToggleRasterVisible,
  onChangeRasterOpacity,
  onDeleteRasterOverlay,
  downloadedTileSets,
  onToggleTileSetVisible,
  onChangeTileSetOpacity,
  onDeleteTileSet,
  onExportTileSetMbtiles,
  onExportTileSetKmz,
  vectorLayers,
  onImportVectorFile,
  onToggleVectorVisible,
  onUpdateVectorStyle,
  onUpdateVectorFeatureStyle,
  onDeleteVectorLayer,
  onExportVectorDxf,
  parcelConfig,
  parcelCount,
  parcelSourceName,
  onToggleParcelsEnabled,
  onChangeParcelsOpacity,
  onZoomToBounds,
  onNavigateTab,
  onStartDrawMode,
  busyLabel,
}: LayersPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const geotiffInputRef = useRef<HTMLInputElement | null>(null);
  const [baseStyleOpen, setBaseStyleOpen] = useState<boolean>(false);
  const [usgsOverlaysOpen, setUsgsOverlaysOpen] = useState<boolean>(true);
  const [extraForegroundSourceId, setExtraForegroundSourceId] = useState<string>('');
  const [expandedVectorId, setExpandedVectorId] = useState<string | null>(null);
  const [expandedFeatureKey, setExpandedFeatureKey] = useState<string | null>(null);
  const [featureSearchByLayer, setFeatureSearchByLayer] = useState<Record<string, string>>({});
  const [showAllFeaturesByLayer, setShowAllFeaturesByLayer] = useState<Record<string, boolean>>({});

  const allOverlayCatalogById = new Map<string, BaseLayerSource>(
    [...baseSources, ...BUILTIN_USGS_OVERLAYS].map((s) => [s.id, s])
  );
  const activeForegroundIds = new Set(foregroundBaseLayers.map((l) => l.sourceId));
  const addableBaseSources = baseSources.filter((s) => !activeForegroundIds.has(s.id));

  const baseStyleModified = isBaseMapStyleModified(baseMapStyle, baseOpacity);
  const activePresetId =
    BASE_MAP_STYLE_PRESETS.find(
      (p) =>
        Math.abs(p.opacity - baseOpacity) < 0.005 &&
        p.style.grayscale === baseMapStyle.grayscale &&
        p.style.saturation === baseMapStyle.saturation &&
        p.style.brightness === baseMapStyle.brightness &&
        p.style.contrast === baseMapStyle.contrast &&
        p.style.sepia === baseMapStyle.sepia &&
        p.style.hueRotate === baseMapStyle.hueRotate
    )?.id ?? null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportVectorFile(file);
      e.target.value = '';
    }
  };

  const handleGeoTiffChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadGeoTiff(file);
      e.target.value = '';
    }
  };

  const handleExportVectorGeoJson = (layer: VectorLayer) => {
    const blob = new Blob([JSON.stringify(layer.geojson, null, 2)], {
      type: 'application/geo+json',
    });
    const slug = layer.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'layer';
    triggerFileDownload(blob, `${slug}.geojson`);
  };

  const handleExportVectorKml = (layer: VectorLayer) => {
    const kml = geoJsonToKml(layer.name, layer.geojson, layer.color, layer.weight);
    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const slug = layer.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'layer';
    triggerFileDownload(blob, `${slug}.kml`);
  };

  return (
    <div className="divide-y divide-slate-200 dark:divide-slate-800">
      {/* Section 1: Base Map Data Sources */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Base Map Layers</h2>
          </div>
          <button
            type="button"
            onClick={onOpenCustomSourceModal}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Source
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Background Layer
          </div>
          <div className="space-y-1 max-h-60 overflow-y-auto pr-0.5 sidebar-scroll">
            {baseSources.map((src) => {
              const selected = src.id === activeBaseId;
              const inForeground = activeForegroundIds.has(src.id);
              return (
                <div
                  key={src.id}
                  className={`group flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-md border transition-colors ${
                    selected
                      ? 'bg-blue-50/70 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800/80'
                      : 'bg-white dark:bg-transparent border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60 hover:border-slate-200 dark:hover:border-slate-700/80'
                  }`}
                >
                  <label className="flex items-start gap-2.5 flex-1 min-w-0 cursor-pointer">
                    <input
                      type="radio"
                      name="base-layer"
                      checked={selected}
                      onChange={() => onSelectBase(src.id)}
                      className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">{src.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {src.provider} · z{src.minZoom}–{src.maxZoom}
                      </div>
                    </div>
                  </label>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {!selected && !inForeground && (
                      <button
                        type="button"
                        onClick={() => onToggleForegroundBaseLayer(src.id, 0.55)}
                        title={`Add ${src.name} as a foreground overlay`}
                        className="p-1 text-slate-400 dark:text-slate-500 hover:text-blue-700 dark:hover:text-blue-400 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {src.isCustom && (
                      <button
                        type="button"
                        onClick={() => onDeleteCustomSource(src.id)}
                        aria-label={`Remove ${src.name}`}
                        className="p-1 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Base Map Styling Controls */}
        <div className="pt-1 border border-slate-200 dark:border-slate-700/80 rounded-md bg-slate-50/70 dark:bg-slate-800/40 overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-2.5 py-2">
            <button
              type="button"
              onClick={() => setBaseStyleOpen((v) => !v)}
              className="flex items-center gap-1.5 text-left flex-1 min-w-0 cursor-pointer"
            >
              {baseStyleOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              )}
              <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                Base Map Styling
              </span>
              {baseStyleModified && (
                <span className="text-[10px] font-medium text-blue-700 dark:text-blue-400 whitespace-nowrap">
                  · Modified
                </span>
              )}
            </button>
            {baseStyleModified && (
              <button
                type="button"
                onClick={onResetBaseMapStyle}
                title="Reset base map styling to Original"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-400 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          {baseStyleOpen && (
            <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
              {/* Quick Style Presets */}
              <div className="grid grid-cols-3 gap-1">
                {BASE_MAP_STYLE_PRESETS.map((preset) => {
                  const isActive = activePresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onApplyBaseMapPreset(preset)}
                      title={preset.description}
                      className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors truncate cursor-pointer ${
                        isActive
                          ? 'bg-blue-600 text-white border-blue-600 dark:bg-blue-600 dark:border-blue-500'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* Fine-Grain Sliders */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-opacity"
                    onDoubleClick={() => onChangeBaseOpacity(1)}
                    title="Double-click to reset to 100%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Opacity
                  </label>
                  <input
                    id="base-opacity"
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={baseOpacity}
                    onChange={(e) => onChangeBaseOpacity(Number(e.target.value))}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {Math.round(baseOpacity * 100)}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-grayscale"
                    onDoubleClick={() => onChangeBaseMapStyle({ grayscale: DEFAULT_BASE_MAP_STYLE.grayscale })}
                    title="Double-click to reset to 0%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Grayscale
                  </label>
                  <input
                    id="base-grayscale"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={baseMapStyle.grayscale}
                    onChange={(e) => onChangeBaseMapStyle({ grayscale: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.grayscale}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-saturation"
                    onDoubleClick={() => onChangeBaseMapStyle({ saturation: DEFAULT_BASE_MAP_STYLE.saturation })}
                    title="Double-click to reset to 100%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Saturation
                  </label>
                  <input
                    id="base-saturation"
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={baseMapStyle.saturation}
                    onChange={(e) => onChangeBaseMapStyle({ saturation: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.saturation}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-brightness"
                    onDoubleClick={() => onChangeBaseMapStyle({ brightness: DEFAULT_BASE_MAP_STYLE.brightness })}
                    title="Double-click to reset to 100%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Brightness
                  </label>
                  <input
                    id="base-brightness"
                    type="range"
                    min={40}
                    max={180}
                    step={5}
                    value={baseMapStyle.brightness}
                    onChange={(e) => onChangeBaseMapStyle({ brightness: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.brightness}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-contrast"
                    onDoubleClick={() => onChangeBaseMapStyle({ contrast: DEFAULT_BASE_MAP_STYLE.contrast })}
                    title="Double-click to reset to 100%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Contrast
                  </label>
                  <input
                    id="base-contrast"
                    type="range"
                    min={50}
                    max={200}
                    step={5}
                    value={baseMapStyle.contrast}
                    onChange={(e) => onChangeBaseMapStyle({ contrast: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.contrast}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-sepia"
                    onDoubleClick={() => onChangeBaseMapStyle({ sepia: DEFAULT_BASE_MAP_STYLE.sepia })}
                    title="Double-click to reset to 0%"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Sepia
                  </label>
                  <input
                    id="base-sepia"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={baseMapStyle.sepia}
                    onChange={(e) => onChangeBaseMapStyle({ sepia: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.sepia}%
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="base-hue"
                    onDoubleClick={() => onChangeBaseMapStyle({ hueRotate: DEFAULT_BASE_MAP_STYLE.hueRotate })}
                    title="Double-click to reset to 0°"
                    className="text-[11px] text-slate-600 dark:text-slate-400 w-[72px] shrink-0 select-none cursor-pointer"
                  >
                    Hue Shift
                  </label>
                  <input
                    id="base-hue"
                    type="range"
                    min={-180}
                    max={180}
                    step={5}
                    value={baseMapStyle.hueRotate}
                    onChange={(e) => onChangeBaseMapStyle({ hueRotate: Number(e.target.value) })}
                    className="flex-1 accent-blue-700 dark:accent-blue-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right shrink-0">
                    {baseMapStyle.hueRotate > 0 ? `+${baseMapStyle.hueRotate}°` : `${baseMapStyle.hueRotate}°`}
                  </span>
                </div>
              </div>

              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                Applies to the background layer on the live map and Print / KMZ exports. Double-click any label to reset it.
              </p>
            </div>
          )}
        </div>

        {/* Foreground Map Layers (Multi-Layer Stack & All USGS Overlays) */}
        <div className="border border-slate-200 dark:border-slate-700/80 rounded-md bg-slate-50/70 dark:bg-slate-800/40 overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-2.5 py-2">
            <button
              type="button"
              onClick={() => setUsgsOverlaysOpen((v) => !v)}
              className="flex items-center gap-1.5 text-left flex-1 min-w-0 cursor-pointer"
            >
              {usgsOverlaysOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              )}
              <Layers className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                Foreground Layers ({foregroundBaseLayers.length})
              </span>
            </button>
            {foregroundBaseLayers.length > 0 && (
              <button
                type="button"
                onClick={onClearForegroundBaseLayers}
                title="Remove all foreground map layers"
                className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          {/* Active Foreground Stack (drawn bottom-to-top; displayed top-to-bottom) */}
          {foregroundBaseLayers.length > 0 && (
            <div className="px-2.5 pb-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-700/70 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-medium text-slate-500 dark:text-slate-400">
                <span>Active Stack (Top → Background)</span>
              </div>
              {[...foregroundBaseLayers].reverse().map((item, revIdx) => {
                const src = allOverlayCatalogById.get(item.sourceId);
                if (!src) return null;
                const isTop = revIdx === 0;
                const isBottom = revIdx === foregroundBaseLayers.length - 1;
                return (
                  <div
                    key={item.sourceId}
                    className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/80 px-2 py-1.5 space-y-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleForegroundBaseVisible(item.sourceId)}
                        title={item.visible ? 'Hide layer' : 'Show layer'}
                        className={`p-0.5 rounded cursor-pointer ${
                          item.visible
                            ? 'text-blue-700 dark:text-blue-400'
                            : 'text-slate-400 dark:text-slate-600'
                        }`}
                      >
                        {item.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="text-[11px] font-medium text-slate-900 dark:text-slate-100 truncate">
                          {src.name}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isTop}
                        onClick={() => onMoveForegroundBaseLayer(item.sourceId, 'up')}
                        title="Move layer toward top (foreground)"
                        className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={isBottom}
                        onClick={() => onMoveForegroundBaseLayer(item.sourceId, 'down')}
                        title="Move layer toward background"
                        className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveForegroundBaseLayer(item.sourceId)}
                        title={`Remove ${src.name}`}
                        className="p-0.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 pl-5">
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">Opacity</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={item.opacity}
                        onChange={(e) =>
                          onChangeForegroundBaseOpacity(item.sourceId, Number(e.target.value))
                        }
                        className="flex-1 accent-blue-700 dark:accent-blue-500"
                      />
                      <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400 w-8 text-right">
                        {Math.round(item.opacity * 100)}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {usgsOverlaysOpen && (
            <div className="px-2.5 pb-2.5 pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
              {/* Transparent USGS National Map Overlays */}
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  USGS Transparent Overlays
                </div>
                <div className="space-y-0.5">
                  {BUILTIN_USGS_OVERLAYS.map((ov) => {
                    const checked = activeForegroundIds.has(ov.id);
                    return (
                      <label
                        key={ov.id}
                        title={ov.description}
                        className="flex items-start gap-2 px-1.5 py-1 rounded hover:bg-slate-200/60 dark:hover:bg-slate-700/50 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleForegroundBaseLayer(ov.id, 1)}
                          className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-medium text-slate-800 dark:text-slate-200 truncate">
                            {ov.name}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {ov.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Stack Any Other Base Map as Foreground */}
              {addableBaseSources.length > 0 && (
                <div className="space-y-1 pt-1 border-t border-slate-200/80 dark:border-slate-700/70">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Stack Base Map in Foreground
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={extraForegroundSourceId}
                      onChange={(e) => setExtraForegroundSourceId(e.target.value)}
                      className="flex-1 min-w-0 text-[11px] rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 px-2 py-1"
                    >
                      <option value="">Choose a base map…</option>
                      {addableBaseSources.map((src) => (
                        <option key={src.id} value={src.id}>
                          {src.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!extraForegroundSourceId}
                      onClick={() => {
                        if (!extraForegroundSourceId) return;
                        onToggleForegroundBaseLayer(extraForegroundSourceId, 0.55);
                        setExtraForegroundSourceId('');
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 cursor-pointer disabled:cursor-default shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Uploaded Imagery Overlays (GeoTIFF & MBTiles) */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Imagery ({rasterOverlays.length})
            </h2>
          </div>
          <div>
            <input
              ref={geotiffInputRef}
              type="file"
              accept=".tif,.tiff,.geotiff,.mbtiles,image/tiff"
              onChange={handleGeoTiffChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={isUploadingRaster}
              onClick={() => geotiffInputRef.current?.click()}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              {isUploadingRaster ? 'Uploading…' : 'Upload Imagery'}
            </button>
          </div>
        </div>

        {rasterOverlays.length === 0 ? (
          <div className="px-3 py-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-md text-center space-y-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Upload georeferenced GeoTIFF (.tif, .tiff) or raster MBTiles (.mbtiles) imagery to overlay on the map and bake into MBTiles, KMZ, and Print exports.
            </p>
            <button
              type="button"
              disabled={isUploadingRaster}
              onClick={() => geotiffInputRef.current?.click()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded transition-colors cursor-pointer"
            >
              {isUploadingRaster ? 'Processing Imagery…' : 'Select GeoTIFF or MBTiles'}
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {rasterOverlays.map((raster) => {
              const isMbtiles = raster.kind === 'mbtiles';
              const metaLine = isMbtiles
                ? `MBTiles · z${raster.minZoom ?? 0}–${raster.maxZoom ?? 0} · ${(raster.tileCount ?? 0).toLocaleString()} tiles · ${formatBytes(raster.sizeBytes)}`
                : `GeoTIFF · ${raster.width}×${raster.height} · ${raster.crsCode} · ${formatBytes(raster.sizeBytes)}`;
              return (
                <div
                  key={raster.id}
                  className="p-2.5 bg-slate-50/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => onToggleRasterVisible(raster.id)}
                        aria-label={raster.visible ? 'Hide imagery overlay' : 'Show imagery overlay'}
                        title={raster.visible ? 'Hide on map & exports' : 'Show on map & bake into exports'}
                        className={`mt-0.5 p-1 rounded transition-colors cursor-pointer ${
                          raster.visible
                            ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70'
                            : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                      >
                        {raster.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">{raster.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                          {metaLine}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onZoomToBounds(raster.bounds)}
                        title="Zoom to imagery extent"
                        aria-label={`Zoom to ${raster.name}`}
                        className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteRasterOverlay(raster.id)}
                        title="Remove imagery"
                        aria-label={`Remove ${raster.name}`}
                        className="p-1 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {raster.visible && (
                    <div className="flex items-center gap-2 pl-7">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">Opacity</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={raster.opacity}
                        onChange={(e) => onChangeRasterOpacity(raster.id, Number(e.target.value))}
                        className="flex-1 accent-blue-700 dark:accent-blue-500"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-8 text-right">
                        {Math.round(raster.opacity * 100)}%
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Downloaded Tiles Manager */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Downloaded Tiles ({downloadedTileSets.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('export')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 whitespace-nowrap cursor-pointer"
          >
            New Area
          </button>
        </div>

        {downloadedTileSets.length === 0 ? (
          <div className="px-3 py-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-md text-center space-y-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No offline tile packages saved yet. Select an area to cache tiles and export MBTiles or KMZ imagery.
            </p>
            <button
              type="button"
              onClick={() => onNavigateTab('export')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors cursor-pointer"
            >
              Select Area to Download
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {downloadedTileSets.map((ts) => (
              <div
                key={ts.id}
                className="p-2.5 bg-slate-50/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => onToggleTileSetVisible(ts.id)}
                      aria-label={ts.visible ? 'Hide tile overlay' : 'Show tile overlay'}
                      title={ts.visible ? 'Hide on map' : 'Display offline tiles on map'}
                      className={`mt-0.5 p-1 rounded transition-colors cursor-pointer ${
                        ts.visible
                          ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70'
                          : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      {ts.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">{ts.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                        {ts.sourceName} · z{ts.minZoom}–{ts.maxZoom} · {ts.tileCount} tiles ·{' '}
                        {formatBytes(ts.sizeBytes)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onZoomToBounds(ts.bounds)}
                      title="Zoom to extent"
                      aria-label="Zoom to tile package extent"
                      className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteTileSet(ts.id)}
                      title="Delete offline tiles"
                      aria-label={`Delete ${ts.name}`}
                      className="p-1 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {ts.visible && (
                  <div className="flex items-center gap-2 pl-7">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Opacity</span>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={ts.opacity}
                      onChange={(e) => onChangeTileSetOpacity(ts.id, Number(e.target.value))}
                      className="flex-1 accent-blue-700 dark:accent-blue-500"
                    />
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-8 text-right">
                      {Math.round(ts.opacity * 100)}%
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-2 pl-7 pt-0.5">
                  <button
                    type="button"
                    disabled={Boolean(busyLabel)}
                    onClick={() => onExportTileSetMbtiles(ts)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 rounded transition-colors cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    MBTiles
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyLabel)}
                    onClick={() => onExportTileSetKmz(ts)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 rounded transition-colors cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    KMZ
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 4: Live Land Parcels Layer (Off by Default) */}
      <section className="p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Land Parcels (Tax GIS)</h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('parcels')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 whitespace-nowrap cursor-pointer"
          >
            Inspect &amp; Export
          </button>
        </div>

        <div className="p-2.5 bg-slate-50/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <button
                type="button"
                onClick={onToggleParcelsEnabled}
                aria-label={parcelConfig.enabled ? 'Hide land parcels layer' : 'Show land parcels layer'}
                title={parcelConfig.enabled ? 'Turn off Land Parcels' : 'Turn on Land Parcels'}
                className={`mt-0.5 p-1 rounded transition-colors cursor-pointer ${
                  parcelConfig.enabled
                    ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70'
                    : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
              >
                {parcelConfig.enabled ? (
                  <Eye className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
              </button>
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                  County / State Parcel Boundaries
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {parcelConfig.enabled
                    ? parcelSourceName
                      ? `${parcelSourceName} · ${parcelCount} in view`
                      : 'Active (zoom to z14+ to load parcels)'
                    : 'Off by default · Click eye to enable'}
                </div>
              </div>
            </div>
          </div>

          {parcelConfig.enabled && (
            <div className="flex items-center gap-2 pl-7">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Opacity</span>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={parcelConfig.opacity}
                onChange={(e) => onChangeParcelsOpacity(Number(e.target.value))}
                className="flex-1 accent-blue-700 dark:accent-blue-500"
              />
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-8 text-right">
                {Math.round(parcelConfig.opacity * 100)}%
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Section 5: Custom Vector & Contour Layers */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Mountain className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Custom Vector Layers ({vectorLayers.length})
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".geojson,.json,.kml,.gpx"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 whitespace-nowrap cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              Import
            </button>
          </div>
        </div>

        {/* Quick Vector Creation Strip */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onStartDrawMode('draw-marker')}
            className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <MapPin className="w-3 h-3" /> Point
          </button>
          <button
            type="button"
            onClick={() => onStartDrawMode('draw-line')}
            className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <Spline className="w-3 h-3" /> Line
          </button>
          <button
            type="button"
            onClick={() => onStartDrawMode('draw-polygon')}
            className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <Pentagon className="w-3 h-3" /> Polygon
          </button>
        </div>

        {vectorLayers.length === 0 ? (
          <div className="px-3 py-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-md text-center space-y-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Import GeoJSON, KML, or GPX files, draw custom features, or generate contours from USGS 3DEP 1m DEM.
            </p>
            <button
              type="button"
              onClick={() => onNavigateTab('contours')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors cursor-pointer"
            >
              Generate 3DEP Contours
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {vectorLayers.map((layer) => {
              const isExpanded = expandedVectorId === layer.id;
              const bounds = computeGeoJsonBounds(layer.geojson);
              const metaSummary =
                layer.kind === 'contours' && layer.meta
                  ? `Contours · ${layer.geojson.features.length} lines · ${layer.meta.interval ?? ''} ${layer.meta.units ?? 'ft'}`
                  : layer.kind === 'deed' && layer.meta?.deedTract
                  ? `Deed Tract · ${layer.meta.deedTract.calls.length} calls · ${layer.meta.deedTract.distanceUnit}`
                  : layer.kind === 'parcels'
                  ? `Parcels · ${layer.geojson.features.length} tracts${layer.meta?.source ? ` · ${layer.meta.source}` : ''}`
                  : layer.kind === 'drawn'
                  ? `Drawn · ${layer.geojson.features.length} features${layer.meta?.source ? ` · ${layer.meta.source}` : ''}`
                  : `Vector · ${layer.geojson.features.length} features`;

              return (
                <div
                  key={layer.id}
                  className="p-2.5 bg-slate-50/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-1.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => setExpandedVectorId(isExpanded ? null : layer.id)}
                        aria-label={isExpanded ? 'Collapse vector layer group' : 'Expand vector layer group'}
                        title={isExpanded ? 'Collapse group' : 'Expand group & edit individual items'}
                        className="mt-0.5 p-1 text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded transition-colors cursor-pointer shrink-0"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleVectorVisible(layer.id)}
                        aria-label={layer.visible ? 'Hide vector layer' : 'Show vector layer'}
                        className={`mt-0.5 p-1 rounded transition-colors cursor-pointer shrink-0 ${
                          layer.visible
                            ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70'
                            : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                      >
                        {layer.visible ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedVectorId(isExpanded ? null : layer.id)}
                        className="text-left min-w-0 flex-1 cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0 border border-black/15 dark:border-white/25"
                            style={{ backgroundColor: layer.color }}
                          />
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {layer.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                          {metaSummary}
                        </div>
                      </button>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      {bounds && (
                        <button
                          type="button"
                          onClick={() => onZoomToBounds(bounds)}
                          title="Zoom to layer"
                          aria-label={`Zoom to ${layer.name}`}
                          className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteVectorLayer(layer.id)}
                        title="Delete layer"
                        aria-label={`Delete ${layer.name}`}
                        className="p-1 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pl-2 pt-2 space-y-2.5 border-t border-slate-200/80 dark:border-slate-700/80">
                      {/* Group-level style controls */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] text-slate-600 dark:text-slate-400">
                            Group Color
                          </label>
                          <input
                            type="color"
                            value={layer.color}
                            onChange={(e) => onUpdateVectorStyle(layer.id, { color: e.target.value })}
                            className="w-7 h-5 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded cursor-pointer"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 w-12">Stroke</span>
                          <input
                            type="range"
                            min={0.5}
                            max={5}
                            step={0.5}
                            value={layer.weight}
                            onChange={(e) =>
                              onUpdateVectorStyle(layer.id, { weight: Number(e.target.value) })
                            }
                            className="flex-1 accent-blue-700 dark:accent-blue-500"
                          />
                          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-7 text-right">
                            {layer.weight}px
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 w-12">Opacity</span>
                          <input
                            type="range"
                            min={0.1}
                            max={1}
                            step={0.05}
                            value={layer.opacity}
                            onChange={(e) =>
                              onUpdateVectorStyle(layer.id, { opacity: Number(e.target.value) })
                            }
                            className="flex-1 accent-blue-700 dark:accent-blue-500"
                          />
                          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-7 text-right">
                            {Math.round(layer.opacity * 100)}%
                          </span>
                        </div>
                        {layer.kind === 'contours' && (
                          <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-0.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={layer.showLabels !== false}
                              onChange={(e) =>
                                onUpdateVectorStyle(layer.id, { showLabels: e.target.checked })
                              }
                              className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                            />
                            <span>Show index elevation labels</span>
                          </label>
                        )}
                        {layer.kind === 'parcels' && (
                          <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-0.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={layer.showLabels !== false}
                              onChange={(e) =>
                                onUpdateVectorStyle(layer.id, { showLabels: e.target.checked })
                              }
                              className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                            />
                            <span>Show owner &amp; acreage labels</span>
                          </label>
                        )}
                        {(layer.kind === 'drawn' || layer.kind === 'imported') && (
                          <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-0.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={layer.showLabels === true}
                              onChange={(e) =>
                                onUpdateVectorStyle(layer.id, { showLabels: e.target.checked })
                              }
                              className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                            />
                            <span>Show feature labels for group</span>
                          </label>
                        )}
                        {layer.kind === 'deed' && (
                          <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-0.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={layer.showLabels !== false}
                              onChange={(e) =>
                                onUpdateVectorStyle(layer.id, { showLabels: e.target.checked })
                              }
                              className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                            />
                            <span>Show plat call &amp; tract labels</span>
                          </label>
                        )}
                      </div>

                      {/* Expandable Per-Item Feature List (Lines, Polygons, Points) */}
                      {layer.geojson.features.length > 0 && (() => {
                        const searchVal = (featureSearchByLayer[layer.id] || '').trim().toLowerCase();
                        const indexedFeatures = layer.geojson.features.map((feat, idx) => ({
                          feat,
                          idx,
                          title: getFeatureDisplayTitle(layer, feat, idx),
                          geomKind: getFeatureGeometryKind(feat),
                        }));
                        const filteredFeatures = searchVal
                          ? indexedFeatures.filter((item) =>
                              item.title.toLowerCase().includes(searchVal)
                            )
                          : indexedFeatures;
                        const showAll = Boolean(showAllFeaturesByLayer[layer.id]);
                        const maxInitial = 60;
                        const displayedFeatures = showAll
                          ? filteredFeatures
                          : filteredFeatures.slice(0, maxInitial);

                        return (
                          <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/80 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                Items in Group ({layer.geojson.features.length})
                              </span>
                              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                Color · Label · Style
                              </span>
                            </div>

                            {layer.geojson.features.length > 8 && (
                              <div className="relative">
                                <Search className="w-3 h-3 text-slate-400 dark:text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                                <input
                                  type="text"
                                  value={featureSearchByLayer[layer.id] || ''}
                                  onChange={(e) =>
                                    setFeatureSearchByLayer((prev) => ({
                                      ...prev,
                                      [layer.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Filter lines or polygons…"
                                  className="w-full pl-6 pr-2 py-1 text-[11px] bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-slate-200 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                                />
                              </div>
                            )}

                            <div className="max-h-56 overflow-y-auto sidebar-scroll rounded border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 divide-y divide-slate-100 dark:divide-slate-800">
                              {displayedFeatures.length === 0 ? (
                                <div className="px-2.5 py-2 text-[11px] text-slate-400 dark:text-slate-500 text-center">
                                  No matching items
                                </div>
                              ) : (
                                displayedFeatures.map(({ feat, idx, title, geomKind }) => {
                                  const fKey = `${layer.id}:${idx}`;
                                  const fExpanded = expandedFeatureKey === fKey;
                                  const fVisible = isFeatureVisible(feat);
                                  const fColor = getEffectiveFeatureColor(layer, feat);
                                  const fWeight = getEffectiveFeatureWeight(layer, feat);
                                  const fOpacity = getEffectiveFeatureOpacity(layer, feat);
                                  const fShowLabel = isFeatureLabelEnabled(layer, feat);
                                  const fOverride = getFeatureStyleOverride(feat);
                                  const fCustomized = hasFeatureStyleOverride(feat);
                                  const fBounds = getFeatureBounds(feat);

                                  return (
                                    <div key={fKey} className="text-xs">
                                      <div className="flex items-center gap-1 px-1.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors">
                                        {/* Per-item Visibility */}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onUpdateVectorFeatureStyle(layer.id, idx, {
                                              visible: !fVisible,
                                            })
                                          }
                                          title={fVisible ? 'Hide item' : 'Show item'}
                                          aria-label={fVisible ? `Hide ${title}` : `Show ${title}`}
                                          className={`p-0.5 rounded cursor-pointer shrink-0 ${
                                            fVisible
                                              ? 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                                              : 'text-slate-300 dark:text-slate-600'
                                          }`}
                                        >
                                          {fVisible ? (
                                            <Eye className="w-3 h-3" />
                                          ) : (
                                            <EyeOff className="w-3 h-3" />
                                          )}
                                        </button>

                                        {/* Quick Per-Item Color Picker */}
                                        <label
                                          title="Change item color"
                                          className="relative w-3.5 h-3.5 rounded-xs border border-black/20 dark:border-white/25 shrink-0 cursor-pointer overflow-hidden"
                                          style={{ backgroundColor: fColor }}
                                        >
                                          <input
                                            type="color"
                                            value={fColor}
                                            onChange={(e) =>
                                              onUpdateVectorFeatureStyle(layer.id, idx, {
                                                color: e.target.value,
                                              })
                                            }
                                            aria-label={`Color for ${title}`}
                                            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                                          />
                                        </label>

                                        {/* Geometry Icon + Expandable Item Title */}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedFeatureKey(fExpanded ? null : fKey)
                                          }
                                          className="min-w-0 flex-1 flex items-center gap-1 text-left cursor-pointer"
                                          title={`${title} — click to adjust stroke, opacity, or label text`}
                                        >
                                          <span className="text-slate-400 dark:text-slate-500 shrink-0">
                                            {geomKind === 'line' ? (
                                              <Spline className="w-3 h-3" />
                                            ) : geomKind === 'point' ? (
                                              <MapPin className="w-3 h-3" />
                                            ) : (
                                              <Pentagon className="w-3 h-3" />
                                            )}
                                          </span>
                                          <span
                                            className={`text-[11px] truncate ${
                                              fVisible
                                                ? 'text-slate-800 dark:text-slate-200'
                                                : 'text-slate-400 dark:text-slate-500 line-through'
                                            }`}
                                          >
                                            {title}
                                          </span>
                                        </button>

                                        {/* One-Click Per-Item Label Toggle */}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onUpdateVectorFeatureStyle(layer.id, idx, {
                                              showLabel: !fShowLabel,
                                            })
                                          }
                                          title={
                                            fShowLabel
                                              ? 'Label shown on map & print (click to hide)'
                                              : 'Label hidden (click to show on map & print)'
                                          }
                                          aria-label={
                                            fShowLabel
                                              ? `Hide label for ${title}`
                                              : `Show label for ${title}`
                                          }
                                          className={`p-1 rounded transition-colors cursor-pointer shrink-0 ${
                                            fShowLabel
                                              ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70'
                                              : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                                          }`}
                                        >
                                          <Tag className="w-3 h-3" />
                                        </button>

                                        {/* Zoom to Item */}
                                        {fBounds && (
                                          <button
                                            type="button"
                                            onClick={() => onZoomToBounds(fBounds)}
                                            title="Zoom to item"
                                            aria-label={`Zoom to ${title}`}
                                            className="p-0.5 text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer shrink-0"
                                          >
                                            <Crosshair className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>

                                      {/* Expanded Per-Item Controls (Stroke, Opacity, Label Text, Reset) */}
                                      {fExpanded && (
                                        <div className="px-2.5 py-2 bg-slate-50/90 dark:bg-slate-950/60 border-t border-slate-100 dark:border-slate-800 space-y-2">
                                          <div className="space-y-1">
                                            <label className="block text-[10px] text-slate-500 dark:text-slate-400">
                                              Display Label Text
                                            </label>
                                            <input
                                              type="text"
                                              value={fOverride.labelText ?? ''}
                                              onChange={(e) =>
                                                onUpdateVectorFeatureStyle(layer.id, idx, {
                                                  labelText: e.target.value,
                                                  ...(e.target.value.trim() && !fShowLabel
                                                    ? { showLabel: true }
                                                    : {}),
                                                })
                                              }
                                              placeholder={title}
                                              className="w-full px-2 py-1 text-[11px] bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-slate-200 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                                            />
                                          </div>

                                          <div className="flex items-center gap-2">
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 w-11">
                                              Stroke
                                            </span>
                                            <input
                                              type="range"
                                              min={0.5}
                                              max={6}
                                              step={0.5}
                                              value={fWeight}
                                              onChange={(e) =>
                                                onUpdateVectorFeatureStyle(layer.id, idx, {
                                                  weight: Number(e.target.value),
                                                })
                                              }
                                              className="flex-1 accent-blue-700 dark:accent-blue-500"
                                            />
                                            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-7 text-right">
                                              {fWeight}px
                                            </span>
                                          </div>

                                          <div className="flex items-center gap-2">
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 w-11">
                                              Opacity
                                            </span>
                                            <input
                                              type="range"
                                              min={0.1}
                                              max={1}
                                              step={0.05}
                                              value={fOpacity}
                                              onChange={(e) =>
                                                onUpdateVectorFeatureStyle(layer.id, idx, {
                                                  opacity: Number(e.target.value),
                                                })
                                              }
                                              className="flex-1 accent-blue-700 dark:accent-blue-500"
                                            />
                                            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-7 text-right">
                                              {Math.round(fOpacity * 100)}%
                                            </span>
                                          </div>

                                          <div className="flex items-center justify-between pt-0.5">
                                            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                                              <input
                                                type="checkbox"
                                                checked={fShowLabel}
                                                onChange={(e) =>
                                                  onUpdateVectorFeatureStyle(layer.id, idx, {
                                                    showLabel: e.target.checked,
                                                  })
                                                }
                                                className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
                                              />
                                              <span>Show label</span>
                                            </label>
                                            {fCustomized && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  onUpdateVectorFeatureStyle(layer.id, idx, null)
                                                }
                                                className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 hover:text-blue-700 dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer"
                                              >
                                                <RotateCcw className="w-2.5 h-2.5" />
                                                Reset item
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })
                              )}
                            </div>

                            {filteredFeatures.length > maxInitial && !showAll && (
                              <button
                                type="button"
                                onClick={() =>
                                  setShowAllFeaturesByLayer((prev) => ({
                                    ...prev,
                                    [layer.id]: true,
                                  }))
                                }
                                className="w-full py-1 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                              >
                                Show all {filteredFeatures.length} items
                              </button>
                            )}
                          </div>
                        );
                      })()}

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => onExportVectorDxf(layer)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/80 hover:bg-blue-100 dark:hover:bg-blue-900/60 rounded cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          DXF
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportVectorGeoJson(layer)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          GeoJSON
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportVectorKml(layer)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          KML
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
