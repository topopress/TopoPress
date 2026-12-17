import { Check, Globe, Search, Sparkles, X } from 'lucide-react';
import proj4 from 'proj4';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BoundingBox, PrintCrsSelection, PrintUnitSystem } from '../types/map';
import { DEFAULT_WGS84_CRS } from '../types/map';
import type { NadCrsEntry } from '../utils/dxfExporter';
import { US_SURVEY_FEET_PER_METER } from '../utils/dxfExporter';
import { getCachedNadCatalog, getRecommendedNadSystems, loadNadCatalog } from '../utils/nadCatalog';

interface PrintCrsModalProps {
  open: boolean;
  currentCrs: PrintCrsSelection;
  unitSystem: PrintUnitSystem;
  frameBounds: BoundingBox;
  onSelect: (crs: PrintCrsSelection) => void;
  onClose: () => void;
  onChangeUnitSystem?: (unitSystem: PrintUnitSystem) => void;
  title?: string;
  recommendedHeading?: string;
  footerHint?: string;
  applyLabel?: string;
  unitLabelPrefix?: string;
}

export function PrintCrsModal({
  open,
  currentCrs,
  unitSystem,
  frameBounds,
  onSelect,
  onClose,
  onChangeUnitSystem,
  title = 'Print Map Coordinate System & Border Ticks',
  recommendedHeading = 'Recommended NAD83 & NAD27 Zones for Print Frame',
  footerHint = 'Map neatline tick marks & grid lines will render in the selected projection.',
  applyLabel = 'Apply Projection',
  unitLabelPrefix = 'Border units',
}: PrintCrsModalProps) {
  const [catalog, setCatalog] = useState<NadCrsEntry[]>(getCachedNadCatalog() ?? []);
  const [loading, setLoading] = useState(!getCachedNadCatalog());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [datumFilter, setDatumFilter] = useState<'ALL' | 'NAD83' | 'NAD27'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'state-plane' | 'utm' | 'geographic'>('all');
  const [search, setSearch] = useState('');
  const [draftCrs, setDraftCrs] = useState<PrintCrsSelection>(currentCrs);

  useEffect(() => {
    if (!open) return;
    setDraftCrs(currentCrs);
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
  }, [open, currentCrs]);

  const frameCenter = useMemo(
    () => ({
      lat: (frameBounds.north + frameBounds.south) / 2,
      lng: (frameBounds.east + frameBounds.west) / 2,
    }),
    [frameBounds]
  );

  const recommended = useMemo(
    () => getRecommendedNadSystems(catalog, frameCenter, 8),
    [catalog, frameCenter]
  );

  const filtered = useMemo(() => {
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

  const previewExtents = useMemo(() => {
    try {
      if (draftCrs.isGeographic && draftCrs.code === 'EPSG:4326') {
        return {
          minX: frameBounds.west,
          maxX: frameBounds.east,
          minY: frameBounds.south,
          maxY: frameBounds.north,
          unit: 'deg',
        };
      }
      const conv = proj4('EPSG:4326', draftCrs.proj4Meters);
      const scale = draftCrs.isGeographic
        ? 1
        : unitSystem === 'imperial'
        ? US_SURVEY_FEET_PER_METER
        : 1;
      const corners: [number, number][] = [
        [frameBounds.west, frameBounds.south],
        [frameBounds.east, frameBounds.south],
        [frameBounds.west, frameBounds.north],
        [frameBounds.east, frameBounds.north],
      ];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [lng, lat] of corners) {
        const [rx, ry] = conv.forward([lng, lat]);
        const x = rx * scale;
        const y = ry * scale;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      return {
        minX,
        maxX,
        minY,
        maxY,
        unit: draftCrs.isGeographic ? 'deg' : unitSystem === 'imperial' ? 'ftUS' : 'm',
      };
    } catch {
      return null;
    }
  }, [draftCrs, frameBounds, unitSystem]);

  if (!open) return null;

  const toSelection = (entry: NadCrsEntry): PrintCrsSelection => ({
    code: entry.code,
    name: entry.name,
    datum: entry.datum,
    proj4Meters: entry.proj4Meters,
    isGeographic: entry.isGeographic,
  });

  const visibleList = filtered.slice(0, 180);

  return createPortal(
    <div
      className="fixed inset-0 z-[1200] bg-slate-950/65 dark:bg-slate-950/80 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-crs-heading"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="print-crs-heading" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              WGS 84 + {catalog.length.toLocaleString()} official NAD83 &amp; NAD27 systems · {unitLabelPrefix}:{' '}
              {draftCrs.isGeographic ? 'Degrees' : unitSystem === 'imperial' ? 'US Survey Feet (ftUS)' : 'Meters (m)'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onChangeUnitSystem && !draftCrs.isGeographic && (
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                {(['imperial', 'metric'] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => onChangeUnitSystem(u)}
                    className={`px-2 py-1 text-[11px] font-mono font-medium rounded transition-colors cursor-pointer ${
                      unitSystem === u
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {u === 'imperial' ? 'ftUS' : 'm'}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close coordinate system dialog"
              className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 sidebar-scroll">
          {/* WGS84 Quick Option */}
          <button
            type="button"
            onClick={() => setDraftCrs(DEFAULT_WGS84_CRS)}
            className={`w-full text-left px-3 py-2.5 rounded-md border flex items-center justify-between gap-3 transition-colors cursor-pointer ${
              draftCrs.code === DEFAULT_WGS84_CRS.code
                ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-500 text-slate-900 dark:text-slate-100'
                : 'bg-slate-50/70 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Globe className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">{DEFAULT_WGS84_CRS.name}</div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  EPSG:4326 · Standard latitude/longitude degree border ticks
                </div>
              </div>
            </div>
            {draftCrs.code === DEFAULT_WGS84_CRS.code && (
              <Check className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
            )}
          </button>

          {/* Local Recommendations */}
          {recommended.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Sparkles className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>{recommendedHeading}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {recommended.map((crs) => {
                  const active = crs.code === draftCrs.code;
                  return (
                    <button
                      key={crs.code}
                      type="button"
                      onClick={() => setDraftCrs(toSelection(crs))}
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

          {/* Full Catalog Search */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                All NAD83 &amp; NAD27 Coordinate Systems
              </label>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {filtered.length.toLocaleString()} matching
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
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

              <select
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(e.target.value as 'all' | 'state-plane' | 'utm' | 'geographic')
                }
                className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="all">All Projections</option>
                <option value="state-plane">State Plane &amp; Regional</option>
                <option value="utm">UTM Zones</option>
                <option value="geographic">Geographic (Lat/Lon)</option>
              </select>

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
                    const isSelected = crs.code === draftCrs.code;
                    return (
                      <button
                        key={crs.code}
                        type="button"
                        onClick={() => setDraftCrs(toSelection(crs))}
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
                  {filtered.length > visibleList.length && (
                    <div className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900 text-center">
                      Showing first {visibleList.length} of {filtered.length.toLocaleString()} systems — type above to narrow results.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Live Projected Border Preview */}
          {previewExtents && (
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Selected: {draftCrs.name}
                </span>
                <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 shrink-0">
                  {draftCrs.code}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                <span>
                  {draftCrs.isGeographic ? 'Lon' : 'Easting (E)'}:{' '}
                  {previewExtents.minX.toLocaleString(undefined, {
                    maximumFractionDigits: draftCrs.isGeographic ? 4 : 0,
                  })}{' '}
                  –{' '}
                  {previewExtents.maxX.toLocaleString(undefined, {
                    maximumFractionDigits: draftCrs.isGeographic ? 4 : 0,
                  })}{' '}
                  {previewExtents.unit}
                </span>
                <span>
                  {draftCrs.isGeographic ? 'Lat' : 'Northing (N)'}:{' '}
                  {previewExtents.minY.toLocaleString(undefined, {
                    maximumFractionDigits: draftCrs.isGeographic ? 4 : 0,
                  })}{' '}
                  –{' '}
                  {previewExtents.maxY.toLocaleString(undefined, {
                    maximumFractionDigits: draftCrs.isGeographic ? 4 : 0,
                  })}{' '}
                  {previewExtents.unit}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {footerHint}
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
              onClick={() => {
                onSelect(draftCrs);
                onClose();
              }}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {applyLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
