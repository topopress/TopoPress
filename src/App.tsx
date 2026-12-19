import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CustomSourceModal } from './components/CustomSourceModal';
import { DxfExportModal } from './components/DxfExportModal';
import { MapViewport } from './components/MapViewport';
import { PrintPreviewModal } from './components/PrintPreviewModal';
import { ContoursPanel } from './components/sidebar/ContoursPanel';
import { DeedPlotPanel } from './components/sidebar/DeedPlotPanel';
import { LayersPanel } from './components/sidebar/LayersPanel';
import { ParcelsPanel } from './components/sidebar/ParcelsPanel';
import { PrintPanel } from './components/sidebar/PrintPanel';
import { TileExportPanel } from './components/sidebar/TileExportPanel';
import { TopBar } from './components/TopBar';
import type {
  BaseLayerSource,
  BaseMapStyleConfig,
  BaseMapStylePreset,
  BaseOverlayLayer,
  BoundingBox,
  ContourConfig,
  DeedTractData,
  DownloadedTileSet,
  GeoJsonFeature,
  MapToolMode,
  OpenLandAuthStatus,
  OpenLandCountyHint,
  ParcelFeature,
  ParcelLayerConfig,
  ParcelProperties,
  ParcelQueryMeta,
  PrintCrsSelection,
  PrintLayoutConfig,
  PrintUnitSystem,
  RasterOverlay,
  TileExportConfig,
  VectorLayer,
  WorkspaceTab,
} from './types/map';
import {
  BUILTIN_BASE_LAYERS,
  BUILTIN_USGS_OVERLAYS,
  DEFAULT_BASE_MAP_STYLE,
  DEFAULT_WGS84_CRS,
} from './types/map';
import { buildDeedExcelBlob, buildDeedLineTableXlsx } from './utils/deedExcelExporter';
import {
  buildDeedVectorLayer,
  computeDeedTract,
  DEED_TRACT_COLOR_PALETTE,
  offsetLatLngByFeet,
} from './utils/deedPlotter';
import {
  applyFeatureStylePatch,
  type VectorFeatureStylePatch,
} from './utils/vectorFeatureStyles';
import type { RenderedPrintSheet } from './utils/exporters';
import {
  downloadAndSaveTileSet,
  exportAoiAsMbtilesJob,
  exportKmzImagery,
  exportPrintPdf,
  exportPrintPng,
  exportTileSetAsMbtiles,
  renderPrintSheetCanvas,
  triggerFileDownload,
} from './utils/exporters';
import { computeGeoJsonBounds, computePrintFrameBounds, formatBytes } from './utils/geo';
import {
  deleteCustomBaseSource,
  deleteTileSet,
  deleteVectorLayer,
  listCustomBaseSources,
  listTileSets,
  listVectorLayers,
  saveCustomBaseSource,
  saveVectorLayer,
  updateTileSetMeta,
} from './utils/tileDb';
import { buildParcelExportGeoJson, geoJsonToKml, parseVectorFile } from './utils/vectorParsers';

interface ToastNotice {
  id: number;
  tone: 'info' | 'success' | 'error';
  message: string;
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('topopress_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('layers');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [customSourceModalOpen, setCustomSourceModalOpen] = useState(false);
  const [dxfExportLayer, setDxfExportLayer] = useState<VectorLayer | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('topopress_theme', theme);
    } catch {
      // Ignore storage quota errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Base layers & visual styling
  const [customSources, setCustomSources] = useState<BaseLayerSource[]>([]);
  const [activeBaseId, setActiveBaseId] = useState<string>('usgs-topo');
  const [baseOpacity, setBaseOpacity] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('topopress_base_opacity'));
      if (Number.isFinite(saved) && saved >= 0 && saved <= 1) return saved;
    } catch {
      // Ignore storage read errors
    }
    return 1;
  });
  const [baseMapStyle, setBaseMapStyle] = useState<BaseMapStyleConfig>(() => {
    try {
      const raw = localStorage.getItem('topopress_base_map_style');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<BaseMapStyleConfig>;
        return {
          grayscale:
            typeof parsed.grayscale === 'number'
              ? Math.max(0, Math.min(100, parsed.grayscale))
              : DEFAULT_BASE_MAP_STYLE.grayscale,
          saturation:
            typeof parsed.saturation === 'number'
              ? Math.max(0, Math.min(200, parsed.saturation))
              : DEFAULT_BASE_MAP_STYLE.saturation,
          brightness:
            typeof parsed.brightness === 'number'
              ? Math.max(40, Math.min(180, parsed.brightness))
              : DEFAULT_BASE_MAP_STYLE.brightness,
          contrast:
            typeof parsed.contrast === 'number'
              ? Math.max(50, Math.min(200, parsed.contrast))
              : DEFAULT_BASE_MAP_STYLE.contrast,
          sepia:
            typeof parsed.sepia === 'number'
              ? Math.max(0, Math.min(100, parsed.sepia))
              : DEFAULT_BASE_MAP_STYLE.sepia,
          hueRotate:
            typeof parsed.hueRotate === 'number'
              ? Math.max(-180, Math.min(180, parsed.hueRotate))
              : DEFAULT_BASE_MAP_STYLE.hueRotate,
        };
      }
    } catch {
      // Ignore invalid saved JSON
    }
    return { ...DEFAULT_BASE_MAP_STYLE };
  });

  useEffect(() => {
    try {
      localStorage.setItem('topopress_base_opacity', String(baseOpacity));
      localStorage.setItem('topopress_base_map_style', JSON.stringify(baseMapStyle));
    } catch {
      // Ignore storage quota errors
    }
  }, [baseOpacity, baseMapStyle]);

  const handleChangeBaseMapStyle = useCallback((patch: Partial<BaseMapStyleConfig>) => {
    setBaseMapStyle((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleApplyBaseMapPreset = useCallback((preset: BaseMapStylePreset) => {
    setBaseOpacity(preset.opacity);
    setBaseMapStyle({ ...preset.style });
  }, []);

  const handleResetBaseMapStyle = useCallback(() => {
    setBaseOpacity(1);
    setBaseMapStyle({ ...DEFAULT_BASE_MAP_STYLE });
  }, []);

  // Multi-layer foreground base / USGS overlay stack (ordered bottom-to-top)
  const [foregroundBaseLayers, setForegroundBaseLayers] = useState<BaseOverlayLayer[]>(() => {
    try {
      const raw = localStorage.getItem('topopress_foreground_base_layers');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed
            .filter(
              (item): item is BaseOverlayLayer =>
                Boolean(item) && typeof item.sourceId === 'string' && item.sourceId.length > 0
            )
            .map((item) => ({
              sourceId: item.sourceId,
              visible: item.visible !== false,
              opacity:
                typeof item.opacity === 'number' && Number.isFinite(item.opacity)
                  ? Math.max(0.1, Math.min(1, item.opacity))
                  : 1,
            }));
        }
      }
    } catch {
      // Ignore invalid saved JSON
    }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem('topopress_foreground_base_layers', JSON.stringify(foregroundBaseLayers));
    } catch {
      // Ignore storage quota errors
    }
  }, [foregroundBaseLayers]);

  const handleToggleForegroundBaseLayer = useCallback(
    (sourceId: string, defaultOpacity = 1) => {
      setForegroundBaseLayers((prev) => {
        if (prev.some((item) => item.sourceId === sourceId)) {
          return prev.filter((item) => item.sourceId !== sourceId);
        }
        return [...prev, { sourceId, visible: true, opacity: defaultOpacity }];
      });
    },
    []
  );

  const handleToggleForegroundBaseVisible = useCallback((sourceId: string) => {
    setForegroundBaseLayers((prev) =>
      prev.map((item) =>
        item.sourceId === sourceId ? { ...item, visible: !item.visible } : item
      )
    );
  }, []);

  const handleChangeForegroundBaseOpacity = useCallback((sourceId: string, opacity: number) => {
    setForegroundBaseLayers((prev) =>
      prev.map((item) => (item.sourceId === sourceId ? { ...item, opacity } : item))
    );
  }, []);

  const handleMoveForegroundBaseLayer = useCallback(
    (sourceId: string, direction: 'up' | 'down') => {
      // Array is ordered bottom-to-top (index 0 = closest to background, last = top foreground)
      setForegroundBaseLayers((prev) => {
        const idx = prev.findIndex((item) => item.sourceId === sourceId);
        if (idx < 0) return prev;
        const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
        if (targetIdx < 0 || targetIdx >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(idx, 1);
        next.splice(targetIdx, 0, moved);
        return next;
      });
    },
    []
  );

  const handleRemoveForegroundBaseLayer = useCallback((sourceId: string) => {
    setForegroundBaseLayers((prev) => prev.filter((item) => item.sourceId !== sourceId));
  }, []);

  const handleClearForegroundBaseLayers = useCallback(() => {
    setForegroundBaseLayers([]);
  }, []);

  const allBaseSources = useMemo(
    () => [...BUILTIN_BASE_LAYERS, ...customSources],
    [customSources]
  );

  const allStackableSourcesById = useMemo(
    () => new Map<string, BaseLayerSource>([...allBaseSources, ...BUILTIN_USGS_OVERLAYS].map((s) => [s.id, s])),
    [allBaseSources]
  );

  const resolvedForegroundBaseLayers = useMemo(
    () =>
      foregroundBaseLayers
        .map((item) => {
          const source = allStackableSourcesById.get(item.sourceId);
          return source ? { source, visible: item.visible, opacity: item.opacity } : null;
        })
        .filter((x): x is { source: BaseLayerSource; visible: boolean; opacity: number } => x !== null),
    [foregroundBaseLayers, allStackableSourcesById]
  );

  const activeBaseLayer = useMemo(
    () => allBaseSources.find((s) => s.id === activeBaseId) ?? BUILTIN_BASE_LAYERS[0],
    [allBaseSources, activeBaseId]
  );

  // Managed GeoTIFF Overlays, Offline Tiles & Custom Vector Layers
  const [rasterOverlays, setRasterOverlays] = useState<RasterOverlay[]>([]);
  const [isUploadingRaster, setIsUploadingRaster] = useState(false);
  const [downloadedTileSets, setDownloadedTileSets] = useState<DownloadedTileSet[]>([]);
  const [vectorLayers, setVectorLayers] = useState<VectorLayer[]>([]);

  // Map Viewport & Interactive Tool State (Initial view focuses on entire USA)
  const [toolMode, setToolMode] = useState<MapToolMode>('pan');
  const [aoiBounds, setAoiBounds] = useState<BoundingBox | null>(null);
  const [viewportInfo, setViewportInfo] = useState<{
    center: { lat: number; lng: number };
    zoom: number;
    bounds: BoundingBox;
  }>({
    center: { lat: 39.8283, lng: -98.5795 },
    zoom: 4,
    bounds: { north: 49.4, south: 24.4, east: -66.9, west: -125.0 },
  });
  const [flyToRequest, setFlyToRequest] = useState<{
    bounds?: BoundingBox;
    center?: { lat: number; lng: number };
    zoom?: number;
    id: number;
  } | null>(null);

  // Restore saved company logo from localStorage if present
  const savedLogo = useMemo(() => {
    try {
      const raw = localStorage.getItem('topopress_company_logo');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        dataUrl?: string;
        name?: string;
        position?: PrintLayoutConfig['logoPosition'];
      };
      if (typeof parsed.dataUrl === 'string' && parsed.dataUrl.startsWith('data:image/')) {
        return {
          dataUrl: parsed.dataUrl,
          name: typeof parsed.name === 'string' ? parsed.name : 'Company Logo',
          position:
            parsed.position === 'header-right' || parsed.position === 'map-corner'
              ? parsed.position
              : ('header-left' as const),
        };
      }
    } catch {
      // Ignore storage errors
    }
    return null;
  }, []);

  // Print Layout Config
  const [printConfig, setPrintConfig] = useState<PrintLayoutConfig>({
    showFrame: true,
    paperSize: 'letter',
    orientation: 'landscape',
    customWidth: 12,
    customHeight: 18,
    customUnits: 'in',
    marginIn: 0.45,
    scaleDenominator: 24000,
    dpi: 300,
    center: { lat: 39.8283, lng: -98.5795 },
    title: 'TopoPress Map',
    subtitle: 'Custom Scaled Topographic Sheet',
    titlePosition: 'header-left',
    marginaliaPosition: 'footer-center',
    unitSystem: 'imperial',
    crs: DEFAULT_WGS84_CRS,
    showLogo: Boolean(savedLogo),
    logoDataUrl: savedLogo?.dataUrl ?? null,
    logoName: savedLogo?.name ?? '',
    logoPosition: savedLogo?.position ?? 'header-left',
    showGraticule: true,
    showScaleBar: true,
    showNorthArrow: true,
    showLegend: true,
    showContourLabels: true,
  });

  // Deed Plot POB coordinate system & linear units for manual entry/display
  const [pobCrs, setPobCrs] = useState<PrintCrsSelection>(DEFAULT_WGS84_CRS);
  const [pobUnitSystem, setPobUnitSystem] = useState<PrintUnitSystem>('imperial');

  // Persist company logo preference safely in localStorage
  useEffect(() => {
    try {
      if (printConfig.logoDataUrl) {
        localStorage.setItem(
          'topopress_company_logo',
          JSON.stringify({
            dataUrl: printConfig.logoDataUrl,
            name: printConfig.logoName,
            position: printConfig.logoPosition,
          })
        );
      } else {
        localStorage.removeItem('topopress_company_logo');
      }
    } catch {
      // Ignore storage quota errors for very large logos
    }
  }, [printConfig.logoDataUrl, printConfig.logoName, printConfig.logoPosition]);

  const [renderedSheet, setRenderedSheet] = useState<RenderedPrintSheet | null>(null);
  const [isRenderingPrint, setIsRenderingPrint] = useState(false);
  const [printProgressText, setPrintProgressText] = useState<string | null>(null);

  // Tile Export Config & State
  const [tileExportConfig, setTileExportConfig] = useState<TileExportConfig>({
    sourceId: 'usgs-topo',
    minZoom: 12,
    maxZoom: 14,
    packageName: 'TopoPress Map',
    kmzBurnVectors: true,
    kmzIncludeContourLabels: true,
    kmzZoom: 14,
    bakeRasters: true,
    bakeForegroundLayers: true,
  });
  const [isExportingTiles, setIsExportingTiles] = useState(false);
  const [exportProgressPct, setExportProgressPct] = useState(0);
  const [exportProgressLabel, setExportProgressLabel] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  // Contour Generation Config (Defaults to USGS 3DEP 1m DEM, Ultra 1m Native + Medium Clean Topo)
  const [contourConfig, setContourConfig] = useState<ContourConfig>({
    source: 'usgs-3dep-1m',
    regionMode: 'viewport',
    interval: 40,
    units: 'ft',
    indexInterval: 200,
    gridSize: 640,
    smoothIterations: 2,
    color: '#9A4A22',
    layerName: 'USGS 3DEP 1m Contours',
    showLabels: true,
  });
  const [isGeneratingContours, setIsGeneratingContours] = useState(false);
  const [contourError, setContourError] = useState<string | null>(null);
  const [lastContourStats, setLastContourStats] = useState<{
    minElevation: number;
    maxElevation: number;
    units: 'ft' | 'm';
    intervalUsed: number;
    featureCount: number;
    indexCount: number;
    sourceLabel: string;
    groundResolutionMeters?: number;
    fallbackUsed: boolean;
  } | null>(null);

  // Land Parcels (Tax/GIS) Config & Live State — OFF by default
  const [parcelConfig, setParcelConfig] = useState<ParcelLayerConfig>({
    enabled: false,
    color: '#0000ff',
    opacity: 0.9,
    showLabels: true,
    sourcePreference: 'auto',
    customServiceUrl: '',
  });
  const [parcels, setParcels] = useState<ParcelFeature[]>([]);
  const [parcelMeta, setParcelMeta] = useState<ParcelQueryMeta | null>(null);
  const [isLoadingParcels, setIsLoadingParcels] = useState(false);
  const [parcelError, setParcelError] = useState<string | null>(null);
  const [selectedParcelMap, setSelectedParcelMap] = useState<Map<string, ParcelFeature>>(
    () => new Map()
  );
  const [activeParcel, setActiveParcel] = useState<ParcelFeature | null>(null);
  const [parcelMultiSelectMode, setParcelMultiSelectMode] = useState(false);
  const [parcelRefreshNonce, setParcelRefreshNonce] = useState(0);
  const parcelAbortRef = useRef<AbortController | null>(null);
  const [openlandSessionToken, setOpenlandSessionToken] = useState<string | null>(null);
  const [openlandStatus, setOpenlandStatus] = useState<OpenLandAuthStatus>({
    configuredViaEnv: false,
    connected: false,
    via: 'none',
  });
  const [openlandAuthPrompt, setOpenlandAuthPrompt] = useState<OpenLandCountyHint | null>(null);

  const selectedParcelIds = useMemo(
    () => new Set(selectedParcelMap.keys()),
    [selectedParcelMap]
  );
  const selectedParcelsList = useMemo(
    () => Array.from(selectedParcelMap.values()),
    [selectedParcelMap]
  );

  // Deed Plotter (Carlson QDD.MMSS) Active Tract & Snap Anchor State
  const [activeDeedTractId, setActiveDeedTractId] = useState<string | null>(null);
  const [deedSnapVertexIndex, setDeedSnapVertexIndex] = useState<number>(0);
  const deedSaveTimersRef = useRef<Map<string, number>>(new Map());

  const deedLayers = useMemo(
    () => vectorLayers.filter((l) => l.kind === 'deed' && Boolean(l.meta?.deedTract)),
    [vectorLayers]
  );

  const resolvedActiveDeedTractId = useMemo(() => {
    if (activeDeedTractId && deedLayers.some((l) => l.id === activeDeedTractId)) {
      return activeDeedTractId;
    }
    return deedLayers[0]?.id ?? null;
  }, [activeDeedTractId, deedLayers]);

  // Toast notifications
  const [toast, setToast] = useState<ToastNotice | null>(null);

  const notify = useCallback((message: string, tone: ToastNotice['tone'] = 'info') => {
    const id = Date.now();
    setToast({ id, tone, message });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4500);
  }, []);

  // Hydrate persisted offline tiles, vector layers, custom sources, and server GeoTIFF overlays
  useEffect(() => {
    Promise.all([listTileSets(), listVectorLayers(), listCustomBaseSources()])
      .then(([tileSets, vectors, custom]) => {
        setDownloadedTileSets(tileSets);
        setVectorLayers(vectors);
        setCustomSources(custom);
      })
      .catch(() => {
        // IndexedDB unavailable in restricted iframe contexts
      });

    fetch('/api/rasters')
      .then((res) => (res.ok ? res.json() : []))
      .then((items: Omit<RasterOverlay, 'visible' | 'opacity'>[]) => {
        if (Array.isArray(items) && items.length > 0) {
          setRasterOverlays(items.map((item) => ({ ...item, visible: true, opacity: 1 })));
        }
      })
      .catch(() => {});

    fetch('/api/parcels/openland/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((status: OpenLandAuthStatus | null) => {
        if (status && typeof status.connected === 'boolean') {
          setOpenlandStatus(status);
        }
      })
      .catch(() => {});
  }, []);

  const handleSelectBase = (id: string) => {
    setActiveBaseId(id);
    setTileExportConfig((prev) => ({ ...prev, sourceId: id }));
  };

  const handleAddCustomSource = async (source: BaseLayerSource) => {
    setCustomSources((prev) => [...prev, source]);
    setActiveBaseId(source.id);
    setTileExportConfig((prev) => ({ ...prev, sourceId: source.id }));
    await saveCustomBaseSource(source).catch(() => {});
    notify(`Added custom map source "${source.name}".`, 'success');
  };

  const handleDeleteCustomSource = async (id: string) => {
    setCustomSources((prev) => prev.filter((s) => s.id !== id));
    if (activeBaseId === id) {
      setActiveBaseId('usgs-topo');
    }
    setForegroundBaseLayers((prev) => prev.filter((item) => item.sourceId !== id));
    await deleteCustomBaseSource(id).catch(() => {});
  };

  const handleZoomToBounds = useCallback((bounds: BoundingBox) => {
    setFlyToRequest({ bounds, id: Date.now() });
  }, []);

  // --- Imagery Overlay Management (GeoTIFF & MBTiles) ---

  const handleUploadGeoTiff = async (file: File) => {
    setIsUploadingRaster(true);
    try {
      const res = await fetch(`/api/rasters/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((payload as { error?: string }).error || 'Imagery upload failed.');
      }
      const overlay: RasterOverlay = {
        ...(payload as Omit<RasterOverlay, 'visible' | 'opacity'>),
        visible: true,
        opacity: 1,
      };
      setRasterOverlays((prev) => [overlay, ...prev]);
      handleZoomToBounds(overlay.bounds);
      const kindLabel = overlay.kind === 'mbtiles' ? 'MBTiles' : 'GeoTIFF';
      const detailLabel =
        overlay.kind === 'mbtiles'
          ? `z${overlay.minZoom ?? 0}–${overlay.maxZoom ?? 0}`
          : overlay.crsCode;
      notify(
        `Loaded ${kindLabel} "${overlay.name}" (${detailLabel}). It will bake into MBTiles, KMZ, and Print exports.`,
        'success'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to upload imagery.', 'error');
    } finally {
      setIsUploadingRaster(false);
    }
  };

  const handleToggleRasterVisible = (id: string) => {
    setRasterOverlays((prev) =>
      prev.map((r) => (r.id === id ? { ...r, visible: !r.visible } : r))
    );
  };

  const handleChangeRasterOpacity = (id: string, opacity: number) => {
    setRasterOverlays((prev) =>
      prev.map((r) => (r.id === id ? { ...r, opacity } : r))
    );
  };

  const handleDeleteRasterOverlay = async (id: string) => {
    setRasterOverlays((prev) => prev.filter((r) => r.id !== id));
    await fetch(`/api/rasters/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    notify('Removed imagery overlay.', 'info');
  };

  // --- Downloaded Tile Set Management ---

  const handleToggleTileSetVisible = async (id: string) => {
    let updated: DownloadedTileSet | null = null;
    setDownloadedTileSets((prev) =>
      prev.map((ts) => {
        if (ts.id !== id) return ts;
        updated = { ...ts, visible: !ts.visible };
        return updated;
      })
    );
    if (updated) await updateTileSetMeta(updated).catch(() => {});
  };

  const handleChangeTileSetOpacity = async (id: string, opacity: number) => {
    let updated: DownloadedTileSet | null = null;
    setDownloadedTileSets((prev) =>
      prev.map((ts) => {
        if (ts.id !== id) return ts;
        updated = { ...ts, opacity };
        return updated;
      })
    );
    if (updated) await updateTileSetMeta(updated).catch(() => {});
  };

  const handleDeleteTileSet = async (id: string) => {
    setDownloadedTileSets((prev) => prev.filter((ts) => ts.id !== id));
    await deleteTileSet(id).catch(() => {});
    notify('Removed offline tile package.', 'info');
  };

  const handleExportSavedTileSetMbtiles = async (tileSet: DownloadedTileSet) => {
    setIsExportingTiles(true);
    setExportError(null);
    setExportProgressPct(10);
    setExportProgressLabel(`Exporting ${tileSet.name} to MBTiles…`);
    try {
      await exportTileSetAsMbtiles(tileSet, (pct, msg) => {
        setExportProgressPct(pct);
        setExportProgressLabel(msg);
      });
      notify(`Exported ${tileSet.name}.mbtiles`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MBTiles export failed.';
      setExportError(msg);
      notify(msg, 'error');
    } finally {
      setIsExportingTiles(false);
      setExportProgressLabel(null);
    }
  };

  const handleExportSavedTileSetKmz = async (tileSet: DownloadedTileSet) => {
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExportingTiles(true);
    setExportError(null);
    setExportProgressPct(5);
    setExportProgressLabel(`Building KMZ for ${tileSet.name}…`);
    try {
      const result = await exportKmzImagery({
        name: tileSet.name,
        bounds: tileSet.bounds,
        zoom: tileSet.maxZoom,
        tileSet,
        baseOpacity,
        baseMapStyle,
        foregroundBaseLayers:
          tileExportConfig.bakeForegroundLayers !== false
            ? resolvedForegroundBaseLayers
                .filter((fg) => fg.visible)
                .map((fg) => ({ source: fg.source, opacity: fg.opacity }))
            : [],
        burnRasters: tileExportConfig.bakeRasters
          ? rasterOverlays.filter((r) => r.visible)
          : undefined,
        burnVectors: tileExportConfig.kmzBurnVectors
          ? vectorLayers.filter((v) => v.visible)
          : undefined,
        includeContourLabels: tileExportConfig.kmzIncludeContourLabels,
        signal: controller.signal,
        onProgress: (pct, msg) => {
          setExportProgressPct(pct);
          setExportProgressLabel(msg);
        },
      });
      notify(
        `Exported ${result.filename} (${formatBytes(result.sizeBytes)} · ${result.tileCount.toLocaleString()} tiles).`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'KMZ export failed.';
      setExportError(msg);
      notify(msg, 'error');
    } finally {
      exportAbortRef.current = null;
      setIsExportingTiles(false);
      setExportProgressLabel(null);
    }
  };

  // --- Tile Area Download / MBTiles / KMZ Workflows ---

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleDownloadOfflineTiles = async () => {
    if (!aoiBounds) return;
    const source = allBaseSources.find((s) => s.id === tileExportConfig.sourceId) ?? activeBaseLayer;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setIsExportingTiles(true);
    setExportError(null);
    setExportProgressPct(2);
    setExportProgressLabel('Starting offline tile cache…');

    try {
      const savedSet = await downloadAndSaveTileSet({
        bounds: aoiBounds,
        source,
        minZoom: tileExportConfig.minZoom,
        maxZoom: tileExportConfig.maxZoom,
        packageName: tileExportConfig.packageName,
        baseOpacity,
        foregroundBaseLayers:
          tileExportConfig.bakeForegroundLayers !== false
            ? resolvedForegroundBaseLayers
                .filter((fg) => fg.visible)
                .map((fg) => ({ source: fg.source, opacity: fg.opacity }))
            : [],
        rasterOverlays: tileExportConfig.bakeRasters
          ? rasterOverlays.filter((r) => r.visible)
          : undefined,
        signal: controller.signal,
        onProgress: (done, total) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          setExportProgressPct(pct);
          setExportProgressLabel(`Cached ${done.toLocaleString()} / ${total.toLocaleString()} tiles`);
        },
      });

      setDownloadedTileSets((prev) => [savedSet, ...prev]);
      notify(`Cached ${savedSet.tileCount.toLocaleString()} tiles to Downloaded Tiles sidebar.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tile download failed.';
      setExportError(msg);
      notify(msg, 'error');
    } finally {
      exportAbortRef.current = null;
      setIsExportingTiles(false);
      setExportProgressLabel(null);
    }
  };

  const handleStreamExportMbtiles = async () => {
    if (!aoiBounds) return;
    const source = allBaseSources.find((s) => s.id === tileExportConfig.sourceId) ?? activeBaseLayer;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setIsExportingTiles(true);
    setExportError(null);
    setExportProgressPct(1);
    setExportProgressLabel('Starting MBTiles 1.3 export…');

    try {
      const result = await exportAoiAsMbtilesJob({
        bounds: aoiBounds,
        source,
        minZoom: tileExportConfig.minZoom,
        maxZoom: tileExportConfig.maxZoom,
        packageName: tileExportConfig.packageName,
        baseOpacity,
        foregroundBaseLayers:
          tileExportConfig.bakeForegroundLayers !== false
            ? resolvedForegroundBaseLayers
                .filter((fg) => fg.visible)
                .map((fg) => ({ source: fg.source, opacity: fg.opacity }))
            : [],
        rasterOverlays: tileExportConfig.bakeRasters
          ? rasterOverlays.filter((r) => r.visible)
          : undefined,
        signal: controller.signal,
        onProgress: (pct, msg) => {
          setExportProgressPct(pct);
          setExportProgressLabel(msg);
        },
      });
      notify(
        `Exported ${result.filename} (${result.written.toLocaleString()} tiles).`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MBTiles export failed.';
      setExportError(msg);
      notify(msg, 'error');
    } finally {
      exportAbortRef.current = null;
      setIsExportingTiles(false);
      setExportProgressLabel(null);
    }
  };

  const handleExportAoiKmz = async () => {
    if (!aoiBounds) return;
    const source = allBaseSources.find((s) => s.id === tileExportConfig.sourceId) ?? activeBaseLayer;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExportingTiles(true);
    setExportError(null);
    setExportProgressPct(4);
    setExportProgressLabel('Building KMZ imagery archive…');

    try {
      const result = await exportKmzImagery({
        name: tileExportConfig.packageName || `${source.name} KMZ`,
        bounds: aoiBounds,
        zoom: tileExportConfig.kmzZoom,
        source,
        baseOpacity,
        baseMapStyle,
        foregroundBaseLayers:
          tileExportConfig.bakeForegroundLayers !== false
            ? resolvedForegroundBaseLayers
                .filter((fg) => fg.visible)
                .map((fg) => ({ source: fg.source, opacity: fg.opacity }))
            : [],
        burnRasters: tileExportConfig.bakeRasters
          ? rasterOverlays.filter((r) => r.visible)
          : undefined,
        burnVectors: tileExportConfig.kmzBurnVectors
          ? vectorLayers.filter((v) => v.visible)
          : undefined,
        includeContourLabels: tileExportConfig.kmzIncludeContourLabels,
        signal: controller.signal,
        onProgress: (pct, msg) => {
          setExportProgressPct(pct);
          setExportProgressLabel(msg);
        },
      });
      notify(
        `Exported ${result.filename} (${formatBytes(result.sizeBytes)} · ${result.tileCount.toLocaleString()} tiles).`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'KMZ export failed.';
      setExportError(msg);
      notify(msg, 'error');
    } finally {
      exportAbortRef.current = null;
      setIsExportingTiles(false);
      setExportProgressLabel(null);
    }
  };

  // --- Custom Vector Layers Management ---

  const handleImportVectorFile = async (file: File) => {
    try {
      const text = await file.text();
      const fc = parseVectorFile(file.name, text);
      if (fc.features.length === 0) {
        notify('No valid geospatial features found in file.', 'error');
        return;
      }
      const palette = ['#1d4ed8', '#0f766e', '#b45309', '#be123c', '#6d28d9'];
      const color = palette[vectorLayers.length % palette.length];
      const layer: VectorLayer = {
        id: `vec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name.replace(/\.(geojson|json|kml|gpx)$/i, ''),
        kind: 'imported',
        geojson: fc,
        visible: true,
        color,
        weight: 2.5,
        opacity: 0.9,
        createdAt: Date.now(),
        meta: { featureCount: fc.features.length },
      };
      setVectorLayers((prev) => [layer, ...prev]);
      await saveVectorLayer(layer).catch(() => {});
      const bounds = computeGeoJsonBounds(fc);
      if (bounds) handleZoomToBounds(bounds);
      notify(`Imported "${layer.name}" (${fc.features.length} features).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to parse vector file.', 'error');
    }
  };

  const handleAddDrawnFeature = useCallback(
    async (feature: GeoJsonFeature, kindLabel: string) => {
      const featureId = `feat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const initialFeature: GeoJsonFeature = {
        ...feature,
        properties: {
          ...(feature.properties || {}),
          id: featureId,
          elevationLoading: true,
        },
      };

      const upsertDrawnFeature = (feat: GeoJsonFeature, demSource?: string) => {
        let targetLayer: VectorLayer | null = null;
        setVectorLayers((prev) => {
          const existingDrawn = prev.find((l) => l.kind === 'drawn');
          const replaceOrAppend = (list: GeoJsonFeature[]) => {
            const idx = list.findIndex((f) => f.properties?.id === featureId);
            if (idx >= 0) {
              const copy = [...list];
              copy[idx] = feat;
              return copy;
            }
            return [...list, feat];
          };

          if (existingDrawn) {
            const nextFeatures = replaceOrAppend(existingDrawn.geojson.features);
            targetLayer = {
              ...existingDrawn,
              visible: true,
              geojson: { type: 'FeatureCollection', features: nextFeatures },
              meta: {
                ...existingDrawn.meta,
                source: demSource ?? existingDrawn.meta?.source ?? 'USGS 3DEP 1m DEM',
                featureCount: nextFeatures.length,
              },
            };
            return prev.map((l) => (l.id === existingDrawn.id ? targetLayer! : l));
          }

          targetLayer = {
            id: `drawn_${Date.now()}`,
            name: 'Custom Field Markup',
            kind: 'drawn',
            geojson: { type: 'FeatureCollection', features: [feat] },
            visible: true,
            color: '#0f766e',
            weight: 2.5,
            opacity: 0.95,
            createdAt: Date.now(),
            meta: {
              source: demSource ?? 'USGS 3DEP 1m DEM',
              featureCount: 1,
            },
          };
          return [targetLayer, ...prev];
        });

        setTimeout(() => {
          if (targetLayer) saveVectorLayer(targetLayer).catch(() => {});
        }, 0);
      };

      // Insert feature immediately so drawing feels instant
      upsertDrawnFeature(initialFeature);
      notify(`Added ${kindLabel} — sampling USGS 3DEP 1m DEM vertex elevations…`, 'info');

      // Extract vertices to sample from USGS 3DEP 1m DEM
      const geom = feature.geometry;
      let rawCoords: number[][] = [];
      if (geom.type === 'Point') {
        rawCoords = [geom.coordinates as number[]];
      } else if (geom.type === 'LineString') {
        rawCoords = geom.coordinates as number[][];
      } else if (geom.type === 'Polygon') {
        const ring = (geom.coordinates as number[][][])[0] || [];
        // Sample unique ring vertices (exclude duplicated closing vertex, mirror it afterward)
        rawCoords =
          ring.length > 3 &&
          ring[0][0] === ring[ring.length - 1][0] &&
          ring[0][1] === ring[ring.length - 1][1]
            ? ring.slice(0, -1)
            : ring;
      }

      if (rawCoords.length === 0) return;

      const METERS_TO_FT = 3.280839895013123;
      // Preserve any elevations already fetched live during drawing; query 3DEP for any missing ones
      const elevMeters: Array<number | null> = rawCoords.map((c) =>
        c.length >= 3 && typeof c[2] === 'number' && Number.isFinite(c[2]) ? c[2] : null
      );
      const missingIndices: number[] = [];
      const missingPts: Array<[number, number]> = [];
      rawCoords.forEach((c, i) => {
        if (elevMeters[i] === null) {
          missingIndices.push(i);
          missingPts.push([c[0], c[1]]);
        }
      });

      let sourceLabel = 'USGS 3DEP 1m DEM';
      let minResM: number | null = null;

      if (missingPts.length > 0) {
        try {
          const res = await fetch('/api/elevation/sample', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ points: missingPts }),
          });
          if (res.ok) {
            const payload = (await res.json()) as {
              samples?: Array<{
                elevationMeters: number | null;
                elevationFeet: number | null;
                resolutionMeters: number | null;
              }>;
              sourceLabel?: string;
            };
            if (payload.sourceLabel) sourceLabel = payload.sourceLabel;
            if (Array.isArray(payload.samples)) {
              payload.samples.forEach((s, k) => {
                const targetIdx = missingIndices[k];
                if (targetIdx !== undefined && s.elevationMeters !== null) {
                  elevMeters[targetIdx] = s.elevationMeters;
                }
                if (s.resolutionMeters !== null && (minResM === null || s.resolutionMeters < minResM)) {
                  minResM = s.resolutionMeters;
                }
              });
            }
          }
        } catch {
          // Keep any partial elevations gracefully
        }
      }

      const to3d = (c: number[], zM: number | null): number[] =>
        zM !== null ? [c[0], c[1], Math.round(zM * 100) / 100] : [c[0], c[1]];

      const validM = elevMeters.filter((v): v is number => v !== null);
      const elevFeet = elevMeters.map((v) =>
        v !== null ? Math.round(v * METERS_TO_FT * 100) / 100 : null
      );
      const validFt = elevFeet.filter((v): v is number => v !== null);

      const minM = validM.length > 0 ? Math.min(...validM) : null;
      const maxM = validM.length > 0 ? Math.max(...validM) : null;
      const minFt = validFt.length > 0 ? Math.min(...validFt) : null;
      const maxFt = validFt.length > 0 ? Math.max(...validFt) : null;

      let gainM = 0;
      if (geom.type === 'LineString' && elevMeters.length >= 2) {
        for (let i = 1; i < elevMeters.length; i++) {
          const prev = elevMeters[i - 1];
          const cur = elevMeters[i];
          if (prev !== null && cur !== null && cur > prev) {
            gainM += cur - prev;
          }
        }
      }

      let enrichedGeometry: GeoJsonFeature['geometry'] = geom;
      if (geom.type === 'Point') {
        enrichedGeometry = {
          type: 'Point',
          coordinates: to3d(rawCoords[0], elevMeters[0]),
        };
      } else if (geom.type === 'LineString') {
        enrichedGeometry = {
          type: 'LineString',
          coordinates: rawCoords.map((c, i) => to3d(c, elevMeters[i])),
        };
      } else if (geom.type === 'Polygon') {
        const ring3d = rawCoords.map((c, i) => to3d(c, elevMeters[i]));
        if (ring3d.length >= 3) ring3d.push([...ring3d[0]]);
        enrichedGeometry = {
          type: 'Polygon',
          coordinates: [ring3d],
        };
      }

      const enrichedProps: Record<string, unknown> = {
        ...(feature.properties || {}),
        id: featureId,
        elevationLoading: false,
        elevationSource: sourceLabel,
        demResolutionMeters: minResM ?? 1,
        vertexElevationsMeters: elevMeters,
        vertexElevationsFeet: elevFeet,
      };

      if (geom.type === 'Point' && elevMeters[0] !== null && elevFeet[0] !== null) {
        enrichedProps.elevationMeters = elevMeters[0];
        enrichedProps.elevationFeet = elevFeet[0];
        enrichedProps.elevation = elevFeet[0];
        enrichedProps.units = 'ft';
      } else if (minM !== null && maxM !== null && minFt !== null && maxFt !== null) {
        enrichedProps.minElevationMeters = minM;
        enrichedProps.maxElevationMeters = maxM;
        enrichedProps.minElevationFeet = minFt;
        enrichedProps.maxElevationFeet = maxFt;
        if (geom.type === 'LineString') {
          enrichedProps.elevationGainMeters = Math.round(gainM * 10) / 10;
          enrichedProps.elevationGainFeet = Math.round(gainM * METERS_TO_FT * 10) / 10;
        }
      }

      upsertDrawnFeature(
        {
          type: 'Feature',
          properties: enrichedProps,
          geometry: enrichedGeometry,
        },
        sourceLabel
      );

      if (validM.length > 0) {
        const useMetric = printConfig.unitSystem === 'metric';
        if (geom.type === 'Point') {
          const label = useMetric
            ? `${elevMeters[0]!.toFixed(1)} m`
            : `${elevFeet[0]!.toLocaleString(undefined, { maximumFractionDigits: 1 })} ft`;
          notify(`Waypoint added · ${label} (${sourceLabel})`, 'success');
        } else {
          const rangeLabel = useMetric
            ? `${minM!.toFixed(1)} – ${maxM!.toFixed(1)} m`
            : `${Math.round(minFt!).toLocaleString()} – ${Math.round(maxFt!).toLocaleString()} ft`;
          notify(
            `${kindLabel} added · ${validM.length} vertices sampled from ${sourceLabel} (${rangeLabel})`,
            'success'
          );
        }
      } else {
        notify(`Added ${kindLabel} (outside USGS 3DEP DEM coverage).`, 'info');
      }
    },
    [notify, printConfig.unitSystem]
  );

  const handleToggleVectorVisible = async (id: string) => {
    let updated: VectorLayer | null = null;
    setVectorLayers((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        updated = { ...l, visible: !l.visible };
        return updated;
      })
    );
    if (updated) await saveVectorLayer(updated).catch(() => {});
  };

  const handleUpdateVectorStyle = async (
    id: string,
    patch: Partial<Pick<VectorLayer, 'color' | 'weight' | 'opacity' | 'showLabels' | 'visible'>>
  ) => {
    let updated: VectorLayer | null = null;
    setVectorLayers((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        if (l.kind === 'deed' && l.meta?.deedTract && patch.showLabels !== undefined) {
          const nextTract: DeedTractData = {
            ...l.meta.deedTract,
            showCallLabels: patch.showLabels,
            showTractLabel: patch.showLabels,
          };
          updated = buildDeedVectorLayer(nextTract, {
            color: patch.color ?? l.color,
            weight: patch.weight ?? l.weight,
            opacity: patch.opacity ?? l.opacity,
            visible: patch.visible ?? l.visible,
            createdAt: l.createdAt,
            previousGeoJson: l.geojson,
          });
          return updated;
        }
        updated = { ...l, ...patch };
        return updated;
      })
    );
    if (updated) await saveVectorLayer(updated).catch(() => {});
  };

  const handleUpdateVectorFeatureStyle = async (
    layerId: string,
    featureIndex: number,
    patch: VectorFeatureStylePatch | null
  ) => {
    let updated: VectorLayer | null = null;
    setVectorLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId) return l;
        if (featureIndex < 0 || featureIndex >= l.geojson.features.length) return l;
        const nextFeatures = l.geojson.features.map((feat, idx) =>
          idx === featureIndex ? applyFeatureStylePatch(feat, patch) : feat
        );
        updated = {
          ...l,
          geojson: {
            ...l.geojson,
            features: nextFeatures,
          },
        };
        return updated;
      })
    );
    if (updated) await saveVectorLayer(updated).catch(() => {});
  };

  const handleDeleteVectorLayer = async (id: string) => {
    setVectorLayers((prev) => prev.filter((l) => l.id !== id));
    if (activeDeedTractId === id) {
      setActiveDeedTractId(null);
      setDeedSnapVertexIndex(0);
      setToolMode((curr) =>
        curr === 'deed-move' || curr === 'deed-snap' || curr === 'deed-set-pob' ? 'pan' : curr
      );
    }
    await deleteVectorLayer(id).catch(() => {});
    notify('Deleted vector layer.', 'info');
  };

  // --- Deed Plotter (Carlson QDD.MMSS) Tract Management ---

  const scheduleDeedPersist = useCallback((layer: VectorLayer, debounced: boolean) => {
    const timers = deedSaveTimersRef.current;
    const existing = timers.get(layer.id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      timers.delete(layer.id);
    }
    if (!debounced) {
      saveVectorLayer(layer).catch(() => {});
      return;
    }
    const timer = window.setTimeout(() => {
      timers.delete(layer.id);
      saveVectorLayer(layer).catch(() => {});
    }, 240);
    timers.set(layer.id, timer);
  }, []);

  const handleSelectDeedTract = useCallback(
    (id: string) => {
      setActiveDeedTractId(id);
      setDeedSnapVertexIndex(0);
      if (activeTab !== 'deeds') {
        setActiveTab('deeds');
        setSidebarOpen(true);
      }
    },
    [activeTab]
  );

  const handleCreateDeedTract = useCallback(() => {
    const usedColors = new Set(deedLayers.map((l) => l.color.toLowerCase()));
    const nextColor =
      DEED_TRACT_COLOR_PALETTE.find((c) => !usedColors.has(c.toLowerCase())) ??
      DEED_TRACT_COLOR_PALETTE[deedLayers.length % DEED_TRACT_COLOR_PALETTE.length];

    const id = `deed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const tractNumber = deedLayers.length + 1;
    const newTract: DeedTractData = {
      id,
      name: `Tract ${tractNumber}`,
      pob: {
        lat: Math.round(viewportInfo.center.lat * 1e6) / 1e6,
        lng: Math.round(viewportInfo.center.lng * 1e6) / 1e6,
      },
      distanceUnit: 'ft',
      rotationDeg: 0,
      closed: true,
      showCallLabels: true,
      autoLeaderLabels: true,
      showTractLabel: true,
      calls: [],
    };
    const newLayer = buildDeedVectorLayer(newTract, {
      color: nextColor,
      weight: 2.4,
      opacity: 0.95,
      visible: true,
      createdAt: Date.now(),
    });
    setVectorLayers((prev) => [newLayer, ...prev]);
    setActiveDeedTractId(id);
    setDeedSnapVertexIndex(0);
    saveVectorLayer(newLayer).catch(() => {});
    notify(`Created "${newTract.name}" at current map center.`, 'success');
  }, [deedLayers, viewportInfo.center.lat, viewportInfo.center.lng, notify]);

  const handleDuplicateDeedTract = useCallback(
    (layer: VectorLayer) => {
      const src = layer.meta?.deedTract;
      if (!src) return;
      const usedColors = new Set(deedLayers.map((l) => l.color.toLowerCase()));
      const nextColor =
        DEED_TRACT_COLOR_PALETTE.find((c) => !usedColors.has(c.toLowerCase())) ??
        DEED_TRACT_COLOR_PALETTE[(deedLayers.length + 1) % DEED_TRACT_COLOR_PALETTE.length];

      const id = `deed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const shiftedPob = offsetLatLngByFeet(src.pob, 60, -60);
      const copyTract: DeedTractData = {
        ...src,
        id,
        name: `${src.name} (Copy)`,
        pob: {
          lat: Math.round(shiftedPob.lat * 1e6) / 1e6,
          lng: Math.round(shiftedPob.lng * 1e6) / 1e6,
        },
        calls: src.calls.map((c, i) => ({
          ...c,
          id: `call_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        })),
      };
      const copyLayer = buildDeedVectorLayer(copyTract, {
        color: nextColor,
        weight: layer.weight,
        opacity: layer.opacity,
        visible: true,
        createdAt: Date.now(),
      });
      setVectorLayers((prev) => [copyLayer, ...prev]);
      setActiveDeedTractId(id);
      setDeedSnapVertexIndex(0);
      saveVectorLayer(copyLayer).catch(() => {});
      notify(`Duplicated "${src.name}".`, 'success');
    },
    [deedLayers, notify]
  );

  const handleUpdateDeedTractData = useCallback(
    (id: string, updater: (prev: DeedTractData) => DeedTractData, debouncedPersist = false) => {
      let rebuilt: VectorLayer | null = null;
      setVectorLayers((prev) =>
        prev.map((l) => {
          if (l.id !== id || l.kind !== 'deed' || !l.meta?.deedTract) return l;
          const nextTract = updater(l.meta.deedTract);
          rebuilt = buildDeedVectorLayer(nextTract, {
            color: l.color,
            weight: l.weight,
            opacity: l.opacity,
            visible: l.visible,
            createdAt: l.createdAt,
            previousGeoJson: l.geojson,
          });
          return rebuilt;
        })
      );
      if (rebuilt) {
        scheduleDeedPersist(rebuilt, debouncedPersist);
      }
    },
    [scheduleDeedPersist]
  );

  const handleMoveDeedTract = useCallback(
    (id: string, dLat: number, dLng: number) => {
      handleUpdateDeedTractData(
        id,
        (prev) => ({
          ...prev,
          pob: {
            lat: prev.pob.lat + dLat,
            lng: prev.pob.lng + dLng,
          },
        }),
        true
      );
    },
    [handleUpdateDeedTractData]
  );

  const handleSetDeedPob = useCallback(
    (id: string, pob: { lat: number; lng: number }, snappedLabel?: string) => {
      handleUpdateDeedTractData(
        id,
        (prev) => ({
          ...prev,
          pob: {
            lat: Math.round(pob.lat * 1e7) / 1e7,
            lng: Math.round(pob.lng * 1e7) / 1e7,
          },
        }),
        false
      );
      if (snappedLabel) {
        notify(`POB snapped to ${snappedLabel}.`, 'success');
      } else {
        notify(`Updated POB to ${pob.lat.toFixed(6)}, ${pob.lng.toFixed(6)}.`, 'success');
      }
    },
    [handleUpdateDeedTractData, notify]
  );

  const handleSnapDeedCorner = useCallback(
    (
      id: string,
      vertexIndex: number,
      target: { lat: number; lng: number },
      snappedLabel?: string
    ) => {
      handleUpdateDeedTractData(
        id,
        (prev) => {
          const computed = computeDeedTract(prev);
          const corner = computed.verticesLatLng[vertexIndex] ?? computed.verticesLatLng[0];
          const dLat = target.lat - corner.lat;
          const dLng = target.lng - corner.lng;
          return {
            ...prev,
            pob: {
              lat: Math.round((prev.pob.lat + dLat) * 1e7) / 1e7,
              lng: Math.round((prev.pob.lng + dLng) * 1e7) / 1e7,
            },
          };
        },
        false
      );
      const cornerLabel = vertexIndex === 0 ? 'POB' : `Corner ${vertexIndex + 1}`;
      if (snappedLabel) {
        notify(`Snapped ${cornerLabel} to ${snappedLabel}.`, 'success');
      } else {
        notify(`Moved ${cornerLabel} to ${target.lat.toFixed(6)}, ${target.lng.toFixed(6)}.`, 'success');
      }
    },
    [handleUpdateDeedTractData, notify]
  );

  const handleExportDeedGeoJson = useCallback(
    (layer: VectorLayer) => {
      const blob = new Blob([JSON.stringify(layer.geojson, null, 2)], {
        type: 'application/geo+json',
      });
      const slug = layer.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'deed_tract';
      triggerFileDownload(blob, `${slug}.geojson`);
      notify(`Exported "${layer.name}" as GeoJSON.`, 'success');
    },
    [notify]
  );

  const handleExportDeedKml = useCallback(
    (layer: VectorLayer) => {
      const kml = geoJsonToKml(layer.name, layer.geojson, layer.color, layer.weight);
      const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
      const slug = layer.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'deed_tract';
      triggerFileDownload(blob, `${slug}.kml`);
      notify(`Exported "${layer.name}" as KML with bearing & distance attributes.`, 'success');
    },
    [notify]
  );

  const handleExportDeedExcel = useCallback(
    async (layer: VectorLayer) => {
      const tract = layer.meta?.deedTract;
      if (!tract) return;
      try {
        const bytes = await buildDeedLineTableXlsx(tract);
        const blob = buildDeedExcelBlob(bytes);
        const slug = layer.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'deed_tract';
        triggerFileDownload(blob, `${slug}_line_table.xlsx`);
        notify(`Exported "${layer.name}" line table as Excel (.xlsx).`, 'success');
      } catch (err) {
        notify(
          err instanceof Error ? err.message : 'Failed to export Excel line table.',
          'error'
        );
      }
    },
    [notify]
  );

  // --- USGS 3DEP 1m DEM Contour Generation ---

  const contourTargetBounds = useMemo((): BoundingBox | null => {
    if (contourConfig.regionMode === 'aoi') return aoiBounds;
    return viewportInfo.bounds;
  }, [contourConfig.regionMode, aoiBounds, viewportInfo.bounds]);

  const handleGenerateContours = async () => {
    if (!contourTargetBounds) return;
    setIsGeneratingContours(true);
    setContourError(null);

    try {
      const response = await fetch('/api/elevation/contours', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          north: contourTargetBounds.north,
          south: contourTargetBounds.south,
          east: contourTargetBounds.east,
          west: contourTargetBounds.west,
          interval: contourConfig.interval,
          units: contourConfig.units,
          source: contourConfig.source,
          gridSize: contourConfig.gridSize,
          indexInterval: contourConfig.indexInterval,
          smoothIterations: contourConfig.smoothIterations,
        }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || 'Contour generation failed.');
      }

      const { geojson, stats } = payload;
      setLastContourStats(stats);

      if (!geojson?.features || geojson.features.length === 0) {
        setContourError('Terrain relief in this extent is smaller than the chosen contour interval.');
        return;
      }

      const newLayer: VectorLayer = {
        id: `contours_${Date.now()}`,
        name:
          contourConfig.layerName.trim() ||
          `3DEP Contours (${stats.intervalUsed} ${stats.units})`,
        kind: 'contours',
        geojson,
        visible: true,
        color: contourConfig.color,
        weight: 1.4,
        opacity: 0.9,
        showLabels: contourConfig.showLabels,
        createdAt: Date.now(),
        meta: {
          source: stats.sourceLabel,
          interval: stats.intervalUsed,
          units: stats.units,
          minElevation: stats.minElevation,
          maxElevation: stats.maxElevation,
          featureCount: stats.featureCount,
        },
      };

      setVectorLayers((prev) => [newLayer, ...prev]);
      await saveVectorLayer(newLayer).catch(() => {});
      notify(
        `Generated ${stats.featureCount} contour lines from ${stats.sourceLabel}.`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch USGS 3DEP elevation data.';
      setContourError(msg);
      notify(msg, 'error');
    } finally {
      setIsGeneratingContours(false);
    }
  };

  // --- Print Sheet Rendering & Export ---

  const runPrintRender = async (action: 'preview' | 'pdf' | 'png') => {
    setIsRenderingPrint(true);
    setPrintProgressText('Preparing cartographic sheet…');
    try {
      const sheet = await renderPrintSheetCanvas({
        config: printConfig,
        baseLayer: activeBaseLayer,
        baseOpacity,
        baseMapStyle,
        foregroundBaseLayers: resolvedForegroundBaseLayers
          .filter((fg) => fg.visible)
          .map((fg) => ({ source: fg.source, opacity: fg.opacity })),
        rasterOverlays,
        vectorLayers,
        onProgress: (_pct, msg) => setPrintProgressText(msg),
      });

      if (action === 'preview') {
        setRenderedSheet(sheet);
      } else if (action === 'pdf') {
        await exportPrintPdf(sheet, printConfig.title || 'topopress_map');
        notify('Exported true-scale PDF map sheet.', 'success');
      } else {
        await exportPrintPng(sheet, printConfig.title || 'topopress_map');
        notify('Exported high-resolution PNG map sheet.', 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to render print sheet.', 'error');
    } finally {
      setIsRenderingPrint(false);
      setPrintProgressText(null);
    }
  };

  // --- Land Parcels (County / State Tax GIS) Fetching, Selection & Exports ---

  useEffect(() => {
    if (!parcelConfig.enabled) {
      parcelAbortRef.current?.abort();
      setIsLoadingParcels(false);
      setParcelError(null);
      return;
    }

    if (viewportInfo.zoom < 14) {
      parcelAbortRef.current?.abort();
      setIsLoadingParcels(false);
      setParcelError(null);
      return;
    }

    if (parcelConfig.sourcePreference === 'custom' && !parcelConfig.customServiceUrl.trim()) {
      setParcelError('Enter a valid HTTPS ArcGIS REST FeatureServer or MapServer layer URL.');
      return;
    }

    const timer = window.setTimeout(async () => {
      parcelAbortRef.current?.abort();
      const controller = new AbortController();
      parcelAbortRef.current = controller;

      setIsLoadingParcels(true);
      setParcelError(null);

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (openlandSessionToken) {
          headers['X-OpenLand-Session'] = openlandSessionToken;
        }
        const res = await fetch('/api/parcels/query', {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            north: viewportInfo.bounds.north,
            south: viewportInfo.bounds.south,
            east: viewportInfo.bounds.east,
            west: viewportInfo.bounds.west,
            sourcePreference: parcelConfig.sourcePreference,
            customServiceUrl: parcelConfig.customServiceUrl.trim() || undefined,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          openlandAuthRequired?: boolean;
          openlandCountyInfo?: OpenLandCountyHint | null;
          geojson?: { type?: string; features?: ParcelFeature[] };
          features?: ParcelFeature[];
          meta?: ParcelQueryMeta;
        };

        if (!res.ok) {
          if (payload.openlandAuthRequired) {
            setOpenlandAuthPrompt(payload.openlandCountyInfo ?? null);
          } else {
            setOpenlandAuthPrompt(null);
          }
          throw new Error(payload.error || 'Failed to load parcel data for this area.');
        }

        const loaded = Array.isArray(payload.geojson?.features)
          ? payload.geojson.features
          : Array.isArray(payload.features)
          ? payload.features
          : [];
        setOpenlandAuthPrompt(null);
        setParcels(loaded);
        setParcelMeta(payload.meta ?? null);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Parcel lookup failed.';
        setParcelError(msg);
      } finally {
        if (parcelAbortRef.current === controller) {
          setIsLoadingParcels(false);
        }
      }
    }, 420);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    parcelConfig.enabled,
    parcelConfig.sourcePreference,
    parcelConfig.customServiceUrl,
    viewportInfo.bounds.north,
    viewportInfo.bounds.south,
    viewportInfo.bounds.east,
    viewportInfo.bounds.west,
    viewportInfo.zoom,
    parcelRefreshNonce,
    openlandSessionToken,
  ]);

  const handleOpenLandLogin = useCallback(
    async (email: string, password: string): Promise<void> => {
      const res = await fetch('/api/parcels/openland/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        sessionToken?: string;
        status?: OpenLandAuthStatus;
      };
      if (!res.ok || !payload.sessionToken) {
        throw new Error(payload.error || 'OpenLand sign-in failed.');
      }
      setOpenlandSessionToken(payload.sessionToken);
      if (payload.status) {
        setOpenlandStatus(payload.status);
      }
      setOpenlandAuthPrompt(null);
      setParcelError(null);
      setParcelRefreshNonce((n) => n + 1);
      notify('Connected to OpenLand Parcel Observatory.', 'success');
    },
    [notify]
  );

  const handleOpenLandLogout = useCallback(async () => {
    const headers: Record<string, string> = {};
    if (openlandSessionToken) {
      headers['X-OpenLand-Session'] = openlandSessionToken;
    }
    const res = await fetch('/api/parcels/openland/logout', {
      method: 'POST',
      headers,
    }).catch(() => null);
    const payload = (await res?.json().catch(() => ({}))) as { status?: OpenLandAuthStatus };
    setOpenlandSessionToken(null);
    setOpenlandStatus(
      payload?.status ?? { configuredViaEnv: false, connected: false, via: 'none' }
    );
    notify('Signed out of OpenLand Parcel Observatory.', 'info');
  }, [openlandSessionToken, notify]);

  const enrichOpenLandParcelIfNeeded = useCallback(
    async (parcel: ParcelFeature) => {
      const raw = parcel.properties.rawAttributes;
      if (
        parcel.properties.sourceScope !== 'openland' ||
        raw?.openland_details_loaded !== false
      ) {
        return;
      }
      const olParcelId = typeof raw.openland_parcel_id === 'string' ? raw.openland_parcel_id : '';
      const olStateFips =
        typeof raw.openland_state_fips === 'string' ? raw.openland_state_fips : '';
      if (!olParcelId || !olStateFips) return;

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (openlandSessionToken) {
          headers['X-OpenLand-Session'] = openlandSessionToken;
        }
        const res = await fetch('/api/parcels/openland/detail', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            parcelId: olParcelId,
            stateFips: olStateFips,
            countyName: parcelMeta?.countyName,
            countyFips: parcelMeta?.countyFips,
            stateCode: parcelMeta?.stateCode,
            stateName: parcelMeta?.stateName,
            sourceName: parcel.properties.dataSource,
            geometry: parcel.geometry,
          }),
        });
        if (!res.ok) return;
        const payload = (await res.json()) as { properties?: ParcelProperties };
        if (!payload?.properties) return;

        const enriched: ParcelFeature = {
          ...parcel,
          properties: {
            ...payload.properties,
            parcelUid: parcel.properties.parcelUid,
          },
        };
        setParcels((prev) =>
          prev.map((p) => (p.properties.parcelUid === parcel.properties.parcelUid ? enriched : p))
        );
        setActiveParcel((curr) =>
          curr?.properties.parcelUid === parcel.properties.parcelUid ? enriched : curr
        );
        setSelectedParcelMap((prev) => {
          if (!prev.has(parcel.properties.parcelUid)) return prev;
          const next = new Map(prev);
          next.set(parcel.properties.parcelUid, enriched);
          return next;
        });
      } catch {
        // Non-fatal: parcel geometry and tile properties remain visible
      }
    },
    [openlandSessionToken, parcelMeta]
  );

  const handleToggleParcelSelection = useCallback((parcel: ParcelFeature) => {
    const uid = parcel.properties.parcelUid;
    setSelectedParcelMap((prev) => {
      const next = new Map(prev);
      if (next.has(uid)) {
        next.delete(uid);
      } else {
        next.set(uid, parcel);
      }
      return next;
    });
  }, []);

  const handleClickParcel = useCallback(
    (parcel: ParcelFeature, toggleSelection: boolean) => {
      setActiveParcel(parcel);
      void enrichOpenLandParcelIfNeeded(parcel);
      if (toggleSelection) {
        handleToggleParcelSelection(parcel);
      }
      if (activeTab !== 'parcels') {
        setActiveTab('parcels');
        setSidebarOpen(true);
      }
    },
    [activeTab, handleToggleParcelSelection, enrichOpenLandParcelIfNeeded]
  );

  const handleBoxSelectParcels = useCallback(
    (box: BoundingBox) => {
      let added = 0;
      setSelectedParcelMap((prev) => {
        const next = new Map(prev);
        for (const parcel of parcels) {
          const b = computeGeoJsonBounds({ type: 'FeatureCollection', features: [parcel] });
          if (!b) continue;
          const intersects =
            b.west <= box.east &&
            b.east >= box.west &&
            b.south <= box.north &&
            b.north >= box.south;
          if (intersects) {
            if (!next.has(parcel.properties.parcelUid)) added += 1;
            next.set(parcel.properties.parcelUid, parcel);
          }
        }
        return next;
      });
      if (added > 0) {
        notify(`Selected ${added} parcel${added === 1 ? '' : 's'} in box.`, 'success');
      } else {
        notify('No loaded parcels intersected the selection box.', 'info');
      }
    },
    [parcels, notify]
  );

  const handleSelectAllLoadedParcels = useCallback(() => {
    setSelectedParcelMap((prev) => {
      const next = new Map(prev);
      for (const p of parcels) {
        next.set(p.properties.parcelUid, p);
      }
      return next;
    });
  }, [parcels]);

  const handleDownloadParcelsGeoJson = useCallback(
    (features: ParcelFeature[], baseName: string) => {
      if (features.length === 0) return;
      const fc = buildParcelExportGeoJson(features);
      const blob = new Blob([JSON.stringify(fc, null, 2)], {
        type: 'application/geo+json',
      });
      const slug = baseName.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'parcels';
      triggerFileDownload(blob, `${slug}.geojson`);
      notify(
        `Downloaded ${features.length} parcel${features.length === 1 ? '' : 's'} as GeoJSON with all attributes.`,
        'success'
      );
    },
    [notify]
  );

  const handleDownloadParcelsKml = useCallback(
    (features: ParcelFeature[], baseName: string) => {
      if (features.length === 0) return;
      const fc = { type: 'FeatureCollection' as const, features };
      const kml = geoJsonToKml(baseName, fc, parcelConfig.color, 2);
      const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
      const slug = baseName.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'parcels';
      triggerFileDownload(blob, `${slug}.kml`);
      notify(
        `Downloaded ${features.length} parcel${features.length === 1 ? '' : 's'} as KML with ExtendedData attributes.`,
        'success'
      );
    },
    [parcelConfig.color, notify]
  );

  const handleOpenParcelsDxf = useCallback(
    (features: ParcelFeature[], baseName: string) => {
      if (features.length === 0) return;
      const tempLayer: VectorLayer = {
        id: `parcel_export_${Date.now()}`,
        name: baseName,
        kind: 'parcels',
        geojson: { type: 'FeatureCollection', features },
        visible: true,
        color: parcelConfig.color,
        weight: 2,
        opacity: 0.9,
        showLabels: true,
        createdAt: Date.now(),
        meta: {
          source: parcelMeta?.sourceName || 'Tax GIS',
          featureCount: features.length,
        },
      };
      setDxfExportLayer(tempLayer);
    },
    [parcelConfig.color, parcelMeta]
  );

  const handleSaveParcelsAsVectorLayer = useCallback(
    async (features: ParcelFeature[], baseName: string) => {
      if (features.length === 0) return;
      const newLayer: VectorLayer = {
        id: `parcels_${Date.now()}`,
        name: parcelMeta?.jurisdiction
          ? `${parcelMeta.jurisdiction} Parcels (${features.length})`
          : `${baseName} (${features.length})`,
        kind: 'parcels',
        geojson: { type: 'FeatureCollection', features },
        visible: true,
        color: parcelConfig.color,
        weight: 2,
        opacity: 0.9,
        showLabels: true,
        createdAt: Date.now(),
        meta: {
          source: parcelMeta?.sourceName || 'Tax GIS',
          featureCount: features.length,
        },
      };
      setVectorLayers((prev) => [newLayer, ...prev]);
      await saveVectorLayer(newLayer).catch(() => {});
      notify(
        `Saved ${features.length} parcel${features.length === 1 ? '' : 's'} to Custom Vector Layers.`,
        'success'
      );
    },
    [parcelConfig.color, parcelMeta, notify]
  );

  const sidebarTitle: Record<WorkspaceTab, string> = {
    layers: 'Layers & Offline Data',
    print: 'Print Layout & Scaling',
    export: 'Tile & Imagery Export',
    contours: 'USGS 3DEP 1m Contours',
    parcels: 'Land Parcels & Tax GIS',
    deeds: 'Deed Plotter (Carlson QDD.MMSS)',
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <TopBar
        activeTab={activeTab}
        onTabChange={(tab) => {
          setActiveTab(tab);
          setSidebarOpen(true);
        }}
        onOpenPrintPreview={() => runPrintRender('preview')}
        isRenderingPrint={isRenderingPrint}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <div className="flex-1 flex min-h-0 relative">
        {/* Left Precision Management Sidebar */}
        {sidebarOpen ? (
          <aside className="w-[348px] max-w-[88vw] shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col min-h-0 z-20 transition-colors">
            <div className="h-11 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0 bg-slate-50/70 dark:bg-slate-900/90">
              <h1 className="text-xs font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                {sidebarTitle[activeTab]}
              </h1>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                className="p-1 text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 rounded transition-colors cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto sidebar-scroll">
              {activeTab === 'layers' && (
                <LayersPanel
                  baseSources={allBaseSources}
                  activeBaseId={activeBaseLayer.id}
                  onSelectBase={handleSelectBase}
                  baseOpacity={baseOpacity}
                  onChangeBaseOpacity={setBaseOpacity}
                  baseMapStyle={baseMapStyle}
                  onChangeBaseMapStyle={handleChangeBaseMapStyle}
                  onApplyBaseMapPreset={handleApplyBaseMapPreset}
                  onResetBaseMapStyle={handleResetBaseMapStyle}
                  foregroundBaseLayers={foregroundBaseLayers}
                  onToggleForegroundBaseLayer={handleToggleForegroundBaseLayer}
                  onToggleForegroundBaseVisible={handleToggleForegroundBaseVisible}
                  onChangeForegroundBaseOpacity={handleChangeForegroundBaseOpacity}
                  onMoveForegroundBaseLayer={handleMoveForegroundBaseLayer}
                  onRemoveForegroundBaseLayer={handleRemoveForegroundBaseLayer}
                  onClearForegroundBaseLayers={handleClearForegroundBaseLayers}
                  onOpenCustomSourceModal={() => setCustomSourceModalOpen(true)}
                  onDeleteCustomSource={handleDeleteCustomSource}
                  rasterOverlays={rasterOverlays}
                  isUploadingRaster={isUploadingRaster}
                  onUploadGeoTiff={handleUploadGeoTiff}
                  onToggleRasterVisible={handleToggleRasterVisible}
                  onChangeRasterOpacity={handleChangeRasterOpacity}
                  onDeleteRasterOverlay={handleDeleteRasterOverlay}
                  downloadedTileSets={downloadedTileSets}
                  onToggleTileSetVisible={handleToggleTileSetVisible}
                  onChangeTileSetOpacity={handleChangeTileSetOpacity}
                  onDeleteTileSet={handleDeleteTileSet}
                  onExportTileSetMbtiles={handleExportSavedTileSetMbtiles}
                  onExportTileSetKmz={handleExportSavedTileSetKmz}
                  vectorLayers={vectorLayers}
                  onImportVectorFile={handleImportVectorFile}
                  onToggleVectorVisible={handleToggleVectorVisible}
                  onUpdateVectorStyle={handleUpdateVectorStyle}
                  onUpdateVectorFeatureStyle={handleUpdateVectorFeatureStyle}
                  onDeleteVectorLayer={handleDeleteVectorLayer}
                  onExportVectorDxf={(layer) => setDxfExportLayer(layer)}
                  parcelConfig={parcelConfig}
                  parcelCount={parcels.length}
                  parcelSourceName={parcelMeta?.sourceName}
                  onToggleParcelsEnabled={() =>
                    setParcelConfig((prev) => ({ ...prev, enabled: !prev.enabled }))
                  }
                  onChangeParcelsOpacity={(opacity) =>
                    setParcelConfig((prev) => ({ ...prev, opacity }))
                  }
                  onZoomToBounds={handleZoomToBounds}
                  onNavigateTab={(tab) => setActiveTab(tab)}
                  onStartDrawMode={(mode) => setToolMode(mode)}
                  busyLabel={exportProgressLabel}
                />
              )}

              {activeTab === 'print' && (
                <PrintPanel
                  config={printConfig}
                  onChange={(patch) => setPrintConfig((prev) => ({ ...prev, ...patch }))}
                  vectorLayers={vectorLayers}
                  viewportCenter={viewportInfo.center}
                  aoiBounds={aoiBounds}
                  onPreviewSheet={() => runPrintRender('preview')}
                  onDirectExportPdf={() => runPrintRender('pdf')}
                  onDirectExportPng={() => runPrintRender('png')}
                  onZoomToPrintFrame={() => handleZoomToBounds(computePrintFrameBounds(printConfig))}
                  isRendering={isRenderingPrint}
                  progressText={printProgressText}
                />
              )}

              {activeTab === 'export' && (
                <TileExportPanel
                  baseSources={allBaseSources}
                  baseOpacity={baseOpacity}
                  visibleForegroundLayers={resolvedForegroundBaseLayers
                    .filter((fg) => fg.visible)
                    .map((fg) => fg.source)}
                  config={tileExportConfig}
                  onChange={(patch) => setTileExportConfig((prev) => ({ ...prev, ...patch }))}
                  aoiBounds={aoiBounds}
                  onSetAoiBounds={setAoiBounds}
                  onStartDrawAoi={() => setToolMode('select-aoi')}
                  onUseViewportAsAoi={() => {
                    setAoiBounds(viewportInfo.bounds);
                  }}
                  onDownloadOfflineOnly={handleDownloadOfflineTiles}
                  onDownloadAndExportMbtiles={handleStreamExportMbtiles}
                  onExportKmz={handleExportAoiKmz}
                  onCancelExport={handleCancelExport}
                  visibleRasterCount={rasterOverlays.filter((r) => r.visible).length}
                  isBusy={isExportingTiles}
                  progressPct={exportProgressPct}
                  progressLabel={exportProgressLabel}
                  errorMsg={exportError}
                />
              )}

              {activeTab === 'contours' && (
                <ContoursPanel
                  config={contourConfig}
                  onChange={(patch) => setContourConfig((prev) => ({ ...prev, ...patch }))}
                  targetBounds={contourTargetBounds}
                  hasAoi={Boolean(aoiBounds)}
                  onStartDrawAoi={() => {
                    setContourConfig((prev) => ({ ...prev, regionMode: 'aoi' }));
                    setToolMode('select-aoi');
                  }}
                  onGenerate={handleGenerateContours}
                  isGenerating={isGeneratingContours}
                  lastStats={lastContourStats}
                  errorMsg={contourError}
                  hasContourLayer={vectorLayers.some((l) => l.kind === 'contours')}
                  onExportLatestDxf={() => {
                    const latest = vectorLayers.find((l) => l.kind === 'contours');
                    if (latest) setDxfExportLayer(latest);
                  }}
                />
              )}

              {activeTab === 'parcels' && (
                <ParcelsPanel
                  config={parcelConfig}
                  onChangeConfig={(patch) => setParcelConfig((prev) => ({ ...prev, ...patch }))}
                  parcels={parcels}
                  meta={parcelMeta}
                  isLoading={isLoadingParcels}
                  errorMsg={parcelError}
                  mapZoom={viewportInfo.zoom}
                  toolMode={toolMode}
                  multiSelectMode={parcelMultiSelectMode}
                  onToggleMultiSelectMode={() => setParcelMultiSelectMode((v) => !v)}
                  onStartBoxSelect={() => setToolMode('select-parcels')}
                  onCancelBoxSelect={() => setToolMode('pan')}
                  selectedParcelIds={selectedParcelIds}
                  selectedParcels={selectedParcelsList}
                  activeParcel={activeParcel}
                  onSelectActiveParcel={(parcel) => {
                    setActiveParcel(parcel);
                    void enrichOpenLandParcelIfNeeded(parcel);
                  }}
                  onToggleParcelSelection={handleToggleParcelSelection}
                  onSelectAllLoaded={handleSelectAllLoadedParcels}
                  onClearSelection={() => setSelectedParcelMap(new Map())}
                  onRefresh={() => setParcelRefreshNonce((n) => n + 1)}
                  onZoomInForParcels={() =>
                    setFlyToRequest({
                      center: viewportInfo.center,
                      zoom: 15,
                      id: Date.now(),
                    })
                  }
                  onZoomToBounds={handleZoomToBounds}
                  onDownloadGeoJson={handleDownloadParcelsGeoJson}
                  onDownloadKml={handleDownloadParcelsKml}
                  onDownloadDxf={handleOpenParcelsDxf}
                  onSaveAsVectorLayer={handleSaveParcelsAsVectorLayer}
                  openlandStatus={openlandStatus}
                  openlandAuthPrompt={openlandAuthPrompt}
                  onOpenLandLogin={handleOpenLandLogin}
                  onOpenLandLogout={handleOpenLandLogout}
                />
              )}

              {activeTab === 'deeds' && (
                <DeedPlotPanel
                  deedLayers={deedLayers}
                  activeTractId={resolvedActiveDeedTractId}
                  onSelectTract={(id) => {
                    setActiveDeedTractId(id);
                    setDeedSnapVertexIndex(0);
                  }}
                  onCreateTract={handleCreateDeedTract}
                  onDuplicateTract={handleDuplicateDeedTract}
                  onDeleteTract={handleDeleteVectorLayer}
                  onUpdateTractData={(id, updater) => handleUpdateDeedTractData(id, updater, false)}
                  onUpdateTractStyle={handleUpdateVectorStyle}
                  viewportCenter={viewportInfo.center}
                  pobCrs={pobCrs}
                  onChangePobCrs={setPobCrs}
                  pobUnitSystem={pobUnitSystem}
                  onChangePobUnitSystem={setPobUnitSystem}
                  toolMode={toolMode}
                  onChangeToolMode={setToolMode}
                  snapVertexIndex={deedSnapVertexIndex}
                  onChangeSnapVertexIndex={setDeedSnapVertexIndex}
                  onZoomToBounds={handleZoomToBounds}
                  onExportGeoJson={handleExportDeedGeoJson}
                  onExportKml={handleExportDeedKml}
                  onExportDxf={(layer) => setDxfExportLayer(layer)}
                  onExportExcel={handleExportDeedExcel}
                />
              )}
            </div>
          </aside>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open sidebar"
            title="Open sidebar"
            className="absolute top-3.5 left-3.5 z-[450] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md p-2 shadow-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        )}

        {/* Main Interactive Cartographic Map Canvas */}
        <MapViewport
          baseLayer={activeBaseLayer}
          baseOpacity={baseOpacity}
          baseMapStyle={baseMapStyle}
          foregroundBaseLayers={resolvedForegroundBaseLayers}
          rasterOverlays={rasterOverlays}
          downloadedTileSets={downloadedTileSets}
          vectorLayers={vectorLayers}
          parcelConfig={parcelConfig}
          parcels={parcels}
          selectedParcelIds={selectedParcelIds}
          activeParcelId={activeParcel?.properties.parcelUid ?? null}
          parcelMultiSelectMode={parcelMultiSelectMode}
          onClickParcel={handleClickParcel}
          onBoxSelectParcels={handleBoxSelectParcels}
          activeDeedTractId={resolvedActiveDeedTractId}
          deedSnapVertexIndex={deedSnapVertexIndex}
          onSelectDeedTract={handleSelectDeedTract}
          onMoveDeedTract={handleMoveDeedTract}
          onSetDeedPob={handleSetDeedPob}
          onSnapDeedCorner={handleSnapDeedCorner}
          printConfig={printConfig}
          onUpdatePrintCenter={(center) => setPrintConfig((prev) => ({ ...prev, center }))}
          aoiBounds={aoiBounds}
          onUpdateAoiBounds={(bounds) => setAoiBounds(bounds)}
          toolMode={toolMode}
          onChangeToolMode={setToolMode}
          onViewportChange={setViewportInfo}
          onAddDrawnFeature={handleAddDrawnFeature}
          flyToRequest={flyToRequest}
        />

        {/* Quiet Toast Notification */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-5 right-5 z-[900] max-w-sm px-3.5 py-2.5 rounded-md border shadow-md flex items-center gap-3 text-xs font-medium ${
              toast.tone === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/90 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                : toast.tone === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/90 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-slate-900 dark:bg-slate-800 border-slate-800 dark:border-slate-700 text-white'
            }`}
          >
            <span className="flex-1">{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      <PrintPreviewModal
        sheet={renderedSheet}
        config={printConfig}
        onClose={() => setRenderedSheet(null)}
      />

      <CustomSourceModal
        open={customSourceModalOpen}
        onClose={() => setCustomSourceModalOpen(false)}
        onAddSource={handleAddCustomSource}
      />

      <DxfExportModal
        layer={dxfExportLayer}
        onClose={() => setDxfExportLayer(null)}
        onExportSuccess={(msg) => notify(msg, 'success')}
      />
    </div>
  );
}
