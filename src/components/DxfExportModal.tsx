import { Check, Download, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { VectorLayer } from '../types/map';
import type { DxfLinearUnit, DxfPolylineMode, NadCrsEntry } from '../utils/dxfExporter';
import { exportLayerToDxf, previewDxfProjection } from '../utils/dxfExporter';
import { computeGeoJsonBounds } from '../utils/geo';
import { getCachedNadCatalog, getRecommendedNadSystems, loadNadCatalog } from '../utils/nadCatalog';

interface DxfExportModalProps {
  layer: VectorLayer | null;
  onClose: () => void;
  onExportSuccess: (message: string) => void;
}

export function DxfExportModal({ layer, onClose, onExportSuccess }: DxfExportModalProps) {
  const [catalog, setCatalog] = useState<NadCrsEntry[]>(getCachedNadCatalog() ?? []);
  const [loading, setLoading] = useState(!getCachedNadCatalog());
  const [loadError, setLoadError] = useState<string | null>(null);

  const [datumFilter, setDatumFilter] = useState<'ALL' | 'NAD83' | 'NAD27'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'state-plane' | 'utm' | 'geographic'>('all');
  const [search, setSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState<string>('');
  const [linearUnit, setLinearUnit] = useState<DxfLinearUnit>('us-ft');
  const [polylineMode, setPolylineMode] = useState<DxfPolylineMode>('3d-polyline');
  const [includeLabels, setIncludeLabels] = useState<boolean>(true);
  const [isExporting, setIsExporting] = useState(false);

  // Fetch complete NAD83 / NAD27 catalog once via shared cache
  useEffect(() => {
    if (!layer) return;
    const existing = getCachedNadCatalog();
    if (existing) {
      setCatalog(existing);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    loadNadCatalog()
      .then((data) => {
        if (cancelled) return;
        setCatalog(data);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load CRS catalog.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [layer]);

  // Compute layer center for smart local CRS suggestions
  const layerCenter = useMemo(() => {
    if (!layer) return null;
    const b = computeGeoJsonBounds(layer.geojson);
    if (!b) return null;
    return { lat: (b.north + b.south) / 2, lng: (b.east + b.west) / 2 };
  }, [layer]);

  // Set sensible defaults matching contour layer units & label setting when opening modal
  useEffect(() => {
    if (!layer) return;
    if (layer.meta?.units === 'm') setLinearUnit('meters');
    else setLinearUnit('us-ft');
    setIncludeLabels(layer.showLabels !== false);
  }, [layer]);

  // Find NAD83 & NAD27 systems whose official EPSG bounding box covers this layer
  const recommendedSystems = useMemo(
    () => getRecommendedNadSystems(catalog, layerCenter, 8),
    [catalog, layerCenter]
  );

  // Auto-select the best matching NAD83 zone if nothing is chosen yet
  useEffect(() => {
    if (!layer || catalog.length === 0) return;
    if (selectedCode && catalog.some((c) => c.code === selectedCode)) return;
    const best =
      recommendedSystems.find((c) => c.datum === 'NAD83') ??
      recommendedSystems[0] ??
      catalog[0];
    if (best) setSelectedCode(best.code);
  }, [layer, catalog, recommendedSystems, selectedCode]);

  const filteredSystems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

    return catalog.filter((crs) => {
      if (datumFilter !== 'ALL' && crs.datum !== datumFilter) return false;
      if (categoryFilter !== 'all' && crs.category !== categoryFilter) return false;
      if (tokens.length > 0) {
        const hay = `${crs.code} ${crs.name} ${crs.realization}`.toLowerCase();
        for (const tok of tokens) {
          if (!hay.includes(tok)) return false;
        }
      }
      return true;
    });
  }, [catalog, datumFilter, categoryFilter, search]);

  const selectedCrs = useMemo(
    () => catalog.find((c) => c.code === selectedCode) ?? null,
    [catalog, selectedCode]
  );

  const preview = useMemo(() => {
    if (!layer || !selectedCrs) return null;
    try {
      return previewDxfProjection(layer, selectedCrs, linearUnit);
    } catch {
      return null;
    }
  }, [layer, selectedCrs, linearUnit]);

  if (!layer) return null;

  const handleExport = () => {
    if (!selectedCrs) return;
    setIsExporting(true);
    try {
      exportLayerToDxf({
        layer,
        crs: selectedCrs,
        linearUnit,
        polylineMode,
        includeLabels,
      });
      onExportSuccess(
        `Exported DXF in ${selectedCrs.name} (${
          selectedCrs.isGeographic
            ? 'Degrees'
            : linearUnit === 'us-ft'
            ? 'US Survey Feet'
            : 'Meters'
        }).`
      );
      onClose();
    } finally {
      setIsExporting(false);
    }
  };

  const visibleList = filteredSystems.slice(0, 180);

  return (
    <div
      className="fixed inset-0 z-[1000] bg-slate-950/65 dark:bg-slate-950/80 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dxf-export-heading"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="dxf-export-heading" className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Export to AutoCAD DXF — {layer.name}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              {layer.geojson.features.length.toLocaleString()} features ·{' '}
              {catalog.length.toLocaleString()} official NAD83 &amp; NAD27 systems available
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close DXF export dialog"
            className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 sidebar-scroll">
          {/* Linear Units Selection */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                Export Linear Units
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => setLinearUnit('us-ft')}
                  className={`py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    linearUnit === 'us-ft'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  US Survey Feet
                </button>
                <button
                  type="button"
                  onClick={() => setLinearUnit('meters')}
                  className={`py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    linearUnit === 'meters'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Metric (Meters)
                </button>
              </div>
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {linearUnit === 'us-ft'
                  ? '1 ftUS = 1200/3937 m · DXF $INSUNITS = 21'
                  : 'SI Meters · DXF $INSUNITS = 6'}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                Polyline Elevation Format
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => setPolylineMode('3d-polyline')}
                  className={`py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    polylineMode === '3d-polyline'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  3D Polyline (X,Y,Z)
                </button>
                <button
                  type="button"
                  onClick={() => setPolylineMode('2d-elevated')}
                  className={`py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    polylineMode === '2d-elevated'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  2D Elevated
                </button>
              </div>
              <label className="flex items-start gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeLabels}
                  onChange={(e) => setIncludeLabels(e.target.checked)}
                  className="mt-0.5 accent-blue-700 dark:accent-blue-500 cursor-pointer"
                />
                <span>
                  {layer.kind === 'parcels' ? (
                    <>
                      Include parcel <span className="font-mono">Owner</span> text label
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                        All parcel attributes appear in the CAD Properties panel (Attributes) and as polyline XDATA
                      </span>
                    </>
                  ) : (
                    <>
                      Include index elevation <span className="font-mono">TEXT</span> labels
                    </>
                  )}
                </span>
              </label>
            </div>
          </div>

          {/* Smart Location Recommendations */}
          {recommendedSystems.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Sparkles className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>Recommended NAD83 &amp; NAD27 Zones for This Area</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {recommendedSystems.map((crs) => {
                  const active = crs.code === selectedCode;
                  return (
                    <button
                      key={crs.code}
                      type="button"
                      onClick={() => setSelectedCode(crs.code)}
                      className={`text-left px-2.5 py-1.5 rounded-md border text-xs transition-colors cursor-pointer ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-500 text-slate-900 dark:text-slate-100'
                          : 'bg-slate-50/70 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="font-medium truncate">{crs.name}</div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {crs.code} · {crs.category === 'utm' ? 'UTM' : 'State Plane'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Full Searchable Catalog of All NAD83 & NAD27 Systems */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                All NAD83 &amp; NAD27 Coordinate Systems
              </label>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {filteredSystems.length.toLocaleString()} matching
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Datum Filter */}
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                {(['ALL', 'NAD83', 'NAD27'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDatumFilter(d)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                      datumFilter === d
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {d === 'ALL' ? 'All NAD' : d}
                  </button>
                ))}
              </div>

              {/* Category Filter */}
              <select
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(
                    e.target.value as 'all' | 'state-plane' | 'utm' | 'geographic'
                  )
                }
                className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="all">All Projections</option>
                <option value="state-plane">State Plane &amp; Regional</option>
                <option value="utm">UTM Zones</option>
                <option value="geographic">Geographic (Lat/Lon)</option>
              </select>

              {/* Search Input */}
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by state, zone, HARN, 2011, or EPSG…"
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            {/* Scrollable CRS Picker */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-slate-950/50">
              {loading ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Loading official NAD83 &amp; NAD27 coordinate systems…
                </div>
              ) : loadError ? (
                <div className="p-4 text-xs text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50">{loadError}</div>
              ) : visibleList.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No coordinate systems match &ldquo;{search}&rdquo;.
                </div>
              ) : (
                <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 sidebar-scroll">
                  {visibleList.map((crs) => {
                    const isSelected = crs.code === selectedCode;
                    return (
                      <button
                        key={crs.code}
                        type="button"
                        onClick={() => setSelectedCode(crs.code)}
                        className={`w-full text-left px-3 py-2 flex items-center justify-between gap-3 text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/60 text-slate-900 dark:text-slate-100'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{crs.name}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                            {crs.code} · {crs.datum} ·{' '}
                            {crs.category === 'utm'
                              ? 'UTM'
                              : crs.category === 'geographic'
                              ? 'Geographic'
                              : 'State Plane / Local'}
                          </div>
                        </div>
                        {isSelected && <Check className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />}
                      </button>
                    );
                  })}
                  {filteredSystems.length > visibleList.length && (
                    <div className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900 text-center">
                      Showing first {visibleList.length} of {filteredSystems.length.toLocaleString()}{' '}
                      systems — type a state, zone, or EPSG code above to narrow results.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Live Projected Coordinate Preview */}
          {selectedCrs && preview && (
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Selected: {selectedCrs.name}
                </span>
                <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 shrink-0">
                  {selectedCrs.code}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                <span>
                  Easting (X): {preview.minX.toLocaleString(undefined, { maximumFractionDigits: 2 })} –{' '}
                  {preview.maxX.toLocaleString(undefined, { maximumFractionDigits: 2 })}{' '}
                  {preview.unitSuffix}
                </span>
                <span>
                  Northing (Y): {preview.minY.toLocaleString(undefined, { maximumFractionDigits: 2 })} –{' '}
                  {preview.maxY.toLocaleString(undefined, { maximumFractionDigits: 2 })}{' '}
                  {preview.unitSuffix}
                </span>
                {preview.minZ !== null && preview.maxZ !== null && (
                  <span className="sm:col-span-2 text-slate-700 dark:text-slate-300">
                    Elevation (Z): {preview.minZ.toLocaleString(undefined, { maximumFractionDigits: 1 })} –{' '}
                    {preview.maxZ.toLocaleString(undefined, { maximumFractionDigits: 1 })}{' '}
                    {linearUnit === 'us-ft' ? 'ftUS' : 'm'}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            AutoCAD R12 (AC1009) · Full 3D vertex Z elevations · Civil 3D, AutoCAD, Carlson &amp; QGIS
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedCrs || isExporting}
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isExporting ? 'Exporting…' : 'Export .dxf'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
