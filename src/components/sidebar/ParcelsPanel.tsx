import {
  AlertCircle,
  BookmarkPlus,
  Building2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Landmark,
  Loader2,
  Lock,
  LogOut,
  MousePointerClick,
  RefreshCw,
  Search,
  Settings2,
  Square,
  SquareDashed,
  ZoomIn,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  BoundingBox,
  MapToolMode,
  OpenLandAuthStatus,
  OpenLandCountyHint,
  ParcelFeature,
  ParcelLayerConfig,
  ParcelQueryMeta,
  ParcelSourcePreference,
} from '../../types/map';
import { computeGeoJsonBounds } from '../../utils/geo';

interface ParcelsPanelProps {
  config: ParcelLayerConfig;
  onChangeConfig: (patch: Partial<ParcelLayerConfig>) => void;
  parcels: ParcelFeature[];
  meta: ParcelQueryMeta | null;
  isLoading: boolean;
  errorMsg: string | null;
  mapZoom: number;
  toolMode: MapToolMode;
  multiSelectMode: boolean;
  onToggleMultiSelectMode: () => void;
  onStartBoxSelect: () => void;
  onCancelBoxSelect: () => void;
  selectedParcelIds: Set<string>;
  selectedParcels: ParcelFeature[];
  activeParcel: ParcelFeature | null;
  onSelectActiveParcel: (parcel: ParcelFeature) => void;
  onToggleParcelSelection: (parcel: ParcelFeature) => void;
  onSelectAllLoaded: () => void;
  onClearSelection: () => void;
  onRefresh: () => void;
  onZoomInForParcels: () => void;
  onZoomToBounds: (bounds: BoundingBox) => void;
  onDownloadGeoJson: (features: ParcelFeature[], baseName: string) => void;
  onDownloadKml: (features: ParcelFeature[], baseName: string) => void;
  onDownloadDxf: (features: ParcelFeature[], baseName: string) => void;
  onSaveAsVectorLayer: (features: ParcelFeature[], baseName: string) => void;
  openlandStatus: OpenLandAuthStatus;
  openlandAuthPrompt: OpenLandCountyHint | null;
  onOpenLandLogin: (email: string, password: string) => Promise<void>;
  onOpenLandLogout: () => Promise<void>;
}

function formatCurrency(val: number | null): string | null {
  if (val === null || !Number.isFinite(val)) return null;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(val);
}

function formatAcres(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (val >= 100) return `${val.toLocaleString(undefined, { maximumFractionDigits: 1 })} ac`;
  return `${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ac`;
}

function makeSingleParcelSlug(parcel: ParcelFeature): string {
  const idPart = parcel.properties.parcelId || 'parcel';
  const ownerPart =
    parcel.properties.owner && parcel.properties.owner !== 'Not Listed in Public GIS'
      ? `_${parcel.properties.owner.slice(0, 24)}`
      : '';
  return `parcel_${idPart}${ownerPart}`.replace(/[^a-zA-Z0-9_-]+/g, '_');
}

export function ParcelsPanel({
  config,
  onChangeConfig,
  parcels,
  meta,
  isLoading,
  errorMsg,
  mapZoom,
  toolMode,
  multiSelectMode,
  onToggleMultiSelectMode,
  onStartBoxSelect,
  onCancelBoxSelect,
  selectedParcelIds,
  selectedParcels,
  activeParcel,
  onSelectActiveParcel,
  onToggleParcelSelection,
  onSelectAllLoaded,
  onClearSelection,
  onRefresh,
  onZoomInForParcels,
  onZoomToBounds,
  onDownloadGeoJson,
  onDownloadKml,
  onDownloadDxf,
  onSaveAsVectorLayer,
  openlandStatus,
  openlandAuthPrompt,
  onOpenLandLogin,
  onOpenLandLogout,
}: ParcelsPanelProps) {
  const [searchText, setSearchText] = useState('');
  const [showAllAttrs, setShowAllAttrs] = useState(false);
  const [showSourceOptions, setShowSourceOptions] = useState(false);
  const [customUrlDraft, setCustomUrlDraft] = useState(config.customServiceUrl);
  const [olEmail, setOlEmail] = useState('');
  const [olPassword, setOlPassword] = useState('');
  const [olBusy, setOlBusy] = useState(false);
  const [olError, setOlError] = useState<string | null>(null);

  const handleSubmitOpenLandLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!olEmail.trim() || !olPassword) return;
    setOlBusy(true);
    setOlError(null);
    try {
      await onOpenLandLogin(olEmail.trim(), olPassword);
      setOlPassword('');
    } catch (err) {
      setOlError(err instanceof Error ? err.message : 'OpenLand sign-in failed.');
    } finally {
      setOlBusy(false);
    }
  };

  const isBoxSelecting = toolMode === 'select-parcels';

  const selectedTotalAcres = useMemo(() => {
    let sum = 0;
    for (const p of selectedParcels) {
      if (typeof p.properties.acreage === 'number' && Number.isFinite(p.properties.acreage)) {
        sum += p.properties.acreage;
      }
    }
    return sum;
  }, [selectedParcels]);

  const filteredParcels = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return parcels;
    return parcels.filter((p) => {
      const props = p.properties;
      return (
        props.owner.toLowerCase().includes(q) ||
        props.parcelId.toLowerCase().includes(q) ||
        props.siteAddress.toLowerCase().includes(q) ||
        props.subdivision.toLowerCase().includes(q)
      );
    });
  }, [parcels, searchText]);

  const activeParcelRawEntries = useMemo(() => {
    if (!activeParcel?.properties.rawAttributes) return [];
    return Object.entries(activeParcel.properties.rawAttributes).sort(([a], [b]) =>
      a.localeCompare(b)
    );
  }, [activeParcel]);

  const batchBaseName = useMemo(() => {
    const juris = meta?.countyName
      ? `${meta.countyName}_${meta.stateCode}`
      : meta?.stateCode || 'parcels';
    const clean = juris.replace(/[^a-zA-Z0-9]+/g, '_');
    return `${clean}_${selectedParcels.length}_parcels`.toLowerCase();
  }, [meta, selectedParcels.length]);

  const handleApplyCustomUrl = () => {
    const trimmed = customUrlDraft.trim();
    onChangeConfig({
      sourcePreference: 'custom',
      customServiceUrl: trimmed,
      enabled: true,
    });
  };

  const handleSourcePrefChange = (pref: ParcelSourcePreference) => {
    onChangeConfig({ sourcePreference: pref });
  };

  const handleZoomToParcel = (parcel: ParcelFeature) => {
    const bounds = computeGeoJsonBounds({ type: 'FeatureCollection', features: [parcel] });
    if (bounds) onZoomToBounds(bounds);
  };

  return (
    <div className="divide-y divide-slate-200 dark:divide-slate-800">
      {/* Section 1: Layer Toggle & Visual Controls */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Land Parcel Layer</h2>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            onClick={() => onChangeConfig({ enabled: !config.enabled })}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
              config.enabled
                ? 'bg-blue-700 text-white border-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:border-blue-600 dark:hover:bg-blue-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {config.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            {config.enabled ? 'Layer On' : 'Layer Off'}
          </button>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Automatically queries the local County/Locality Tax GIS first, falls back to State GIS, and uses OpenLand Parcel Observatory when public GIS is unavailable.
        </p>

        {config.enabled && (
          <div className="pt-1 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <label className="text-xs text-slate-600 dark:text-slate-400">Boundary Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={config.color}
                  onChange={(e) => onChangeConfig({ color: e.target.value })}
                  className="w-7 h-6 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded cursor-pointer"
                />
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={isLoading || mapZoom < 14}
                  title="Reload parcels for current map view"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 rounded cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600 dark:text-slate-400 w-16">Opacity</span>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={config.opacity}
                onChange={(e) => onChangeConfig({ opacity: Number(e.target.value) })}
                className="flex-1 accent-blue-700 dark:accent-blue-500"
              />
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 w-9 text-right">
                {Math.round(config.opacity * 100)}%
              </span>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={config.showLabels}
                onChange={(e) => onChangeConfig({ showLabels: e.target.checked })}
                className="accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <span>Show Owner / Parcel ID labels (zoom 16+)</span>
            </label>
          </div>
        )}
      </section>

      {/* Section 2: Active GIS Source & Fallback Override */}
      <section className="p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Tax / GIS Source</h2>
          </div>
          <button
            type="button"
            onClick={() => setShowSourceOptions((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
          >
            <Settings2 className="w-3 h-3" />
            {showSourceOptions ? 'Hide Options' : 'Source Options'}
          </button>
        </div>

        {meta ? (
          <div className="p-2.5 bg-slate-50/80 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {meta.jurisdiction}
              </span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-semibold rounded shrink-0 ${
                  meta.sourceScope === 'county'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : meta.sourceScope === 'state'
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                    : meta.sourceScope === 'openland'
                    ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300'
                    : 'bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300'
                }`}
              >
                {meta.sourceScope === 'county'
                  ? 'County / Locality GIS'
                  : meta.sourceScope === 'state'
                  ? 'State GIS Fallback'
                  : meta.sourceScope === 'openland'
                  ? 'OpenLand Observatory'
                  : 'Custom GIS'}
              </span>
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate" title={meta.sourceName}>
              {meta.sourceName}
            </div>
            {meta.fallbackUsed && meta.fallbackReason && (
              <div className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
                {meta.fallbackReason}
              </div>
            )}
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {parcels.length.toLocaleString()} parcels in view
              {meta.exceededTransferLimit ? ' (limit reached — zoom in closer)' : ''}
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {config.enabled
              ? mapZoom < 14
                ? 'Zoom to level 14 or closer to query local Tax/GIS parcels.'
                : isLoading
                ? 'Resolving county, state, & OpenLand parcel services…'
                : 'Pan or zoom to load parcels for the visible area.'
              : 'Turn the Land Parcel layer on above (or in Layers) to query county and state parcel boundaries.'}
          </div>
        )}

        {showSourceOptions && (
          <div className="p-2.5 bg-white dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2.5">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                Lookup Strategy
              </label>
              <select
                value={config.sourcePreference}
                onChange={(e) => handleSourcePrefChange(e.target.value as ParcelSourcePreference)}
                className="w-full px-2 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
              >
                <option value="auto">Auto: County GIS → State → OpenLand</option>
                <option value="state">Statewide GIS → OpenLand Fallback</option>
                <option value="openland">OpenLand Parcel Observatory (County)</option>
                <option value="custom">Custom ArcGIS REST Parcel Layer URL</option>
              </select>
            </div>

            {config.sourcePreference === 'custom' && (
              <div className="space-y-1.5 pt-1">
                <label className="block text-[11px] text-slate-600 dark:text-slate-400">
                  HTTPS ArcGIS FeatureServer or MapServer Layer URL
                </label>
                <input
                  type="url"
                  value={customUrlDraft}
                  onChange={(e) => setCustomUrlDraft(e.target.value)}
                  placeholder="https://.../rest/services/.../FeatureServer/0"
                  className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={handleApplyCustomUrl}
                  disabled={!customUrlDraft.trim()}
                  className="w-full px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded cursor-pointer"
                >
                  Query Custom Parcel Service
                </button>
              </div>
            )}

            {/* OpenLand Parcel Observatory Connection Status / Sign-In */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-700/80 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                  <Lock className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                  OpenLand Parcel Observatory
                </span>
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                    openlandStatus.connected
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {openlandStatus.connected ? 'Connected' : 'Sign-In Required'}
                </span>
              </div>

              {openlandStatus.connected ? (
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  <span className="truncate">
                    {openlandStatus.via === 'env'
                      ? `Server account (${openlandStatus.emailHint || 'configured'})`
                      : `Signed in (${openlandStatus.emailHint || 'session'})`}
                  </span>
                  {openlandStatus.via === 'session' && (
                    <button
                      type="button"
                      onClick={() => void onOpenLandLogout()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 border border-slate-200 dark:border-slate-700 rounded cursor-pointer shrink-0"
                    >
                      <LogOut className="w-3 h-3" />
                      Sign Out
                    </button>
                  )}
                </div>
              ) : (
                <form onSubmit={handleSubmitOpenLandLogin} className="space-y-1.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    Sign in with your{' '}
                    <a
                      href="https://openlandtool.org"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-700 dark:text-blue-400 underline"
                    >
                      openlandtool.org
                    </a>{' '}
                    account to unlock nationwide county parcel fallback.
                  </p>
                  <input
                    type="email"
                    autoComplete="username"
                    value={olEmail}
                    onChange={(e) => setOlEmail(e.target.value)}
                    placeholder="OpenLand email"
                    className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={olPassword}
                    onChange={(e) => setOlPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                  {olError && (
                    <div className="text-[11px] text-rose-700 dark:text-rose-300">{olError}</div>
                  )}
                  <button
                    type="submit"
                    disabled={olBusy || !olEmail.trim() || !olPassword}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 disabled:opacity-50 rounded cursor-pointer"
                  >
                    {olBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                    {olBusy ? 'Connecting…' : 'Sign In to OpenLand'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Zoom Prompt, Loading, or Error Status */}
        {config.enabled && mapZoom < 14 && (
          <div className="p-2.5 bg-blue-50/70 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/80 rounded-md space-y-2">
            <p className="text-[11px] text-blue-900 dark:text-blue-200 leading-snug">
              Zoom in closer (currently z{mapZoom}; requires z14+) to query individual parcel boundaries without overloading county GIS servers.
            </p>
            <button
              type="button"
              onClick={onZoomInForParcels}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded transition-colors cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
              Zoom In to View Parcels (z15)
            </button>
          </div>
        )}

        {config.enabled && isLoading && (
          <div className="flex items-center gap-2 px-2.5 py-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-md text-xs text-slate-700 dark:text-slate-200">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700 dark:text-blue-400 shrink-0" />
            <span>Querying county, state, &amp; OpenLand parcels…</span>
          </div>
        )}

        {config.enabled && errorMsg && !isLoading && (
          <div className="space-y-2">
            <div className="flex items-start gap-2 px-2.5 py-2 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded-md text-[11px] text-rose-800 dark:text-rose-200">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>

            {/* Inline OpenLand Fallback Sign-In Card when OpenLand has this county indexed */}
            {openlandAuthPrompt && !openlandStatus.connected && !showSourceOptions && (
              <form
                onSubmit={handleSubmitOpenLandLogin}
                className="p-2.5 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/80 rounded-md space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-950 dark:text-indigo-200">
                    <Lock className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                    Load {openlandAuthPrompt.countyName} County, {openlandAuthPrompt.stateAbbr}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-indigo-700 dark:text-indigo-300">
                    {openlandAuthPrompt.parcelCount.toLocaleString()} parcels
                  </span>
                </div>
                <p className="text-[11px] text-indigo-900/90 dark:text-indigo-200/90 leading-snug">
                  OpenLand Parcel Observatory requires an{' '}
                  <a
                    href="https://openlandtool.org"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-medium"
                  >
                    openlandtool.org
                  </a>{' '}
                  account to serve county parcel tiles. Sign in below (session-only):
                </p>
                <input
                  type="email"
                  autoComplete="username"
                  value={olEmail}
                  onChange={(e) => setOlEmail(e.target.value)}
                  placeholder="OpenLand email"
                  className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-indigo-200 dark:border-indigo-700 rounded focus:outline-none focus:ring-1 focus:ring-indigo-600"
                />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={olPassword}
                  onChange={(e) => setOlPassword(e.target.value)}
                  placeholder="Password"
                  className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 border border-indigo-200 dark:border-indigo-700 rounded focus:outline-none focus:ring-1 focus:ring-indigo-600"
                />
                {olError && (
                  <div className="text-[11px] text-rose-700 dark:text-rose-300">{olError}</div>
                )}
                <button
                  type="submit"
                  disabled={olBusy || !olEmail.trim() || !olPassword}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 disabled:opacity-50 rounded cursor-pointer"
                >
                  {olBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                  {olBusy ? 'Signing In…' : 'Sign In & Load County Parcels'}
                </button>
              </form>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Selection Tools & Multi-Parcel Batch Export */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Select &amp; Export Parcels</h2>
          {selectedParcels.length > 0 && (
            <button
              type="button"
              onClick={onClearSelection}
              className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
            >
              Clear ({selectedParcels.length})
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={!config.enabled}
            onClick={onToggleMultiSelectMode}
            className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium rounded border transition-colors disabled:opacity-45 cursor-pointer ${
              multiSelectMode
                ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-600 dark:border-blue-600'
                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            <MousePointerClick className="w-3.5 h-3.5" />
            {multiSelectMode ? 'Multi-Select On' : 'Click Multi-Select'}
          </button>

          <button
            type="button"
            disabled={!config.enabled || parcels.length === 0}
            onClick={isBoxSelecting ? onCancelBoxSelect : onStartBoxSelect}
            className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium rounded border transition-colors disabled:opacity-45 cursor-pointer ${
              isBoxSelecting
                ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-600 dark:border-blue-600'
                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            <SquareDashed className="w-3.5 h-3.5" />
            {isBoxSelecting ? 'Cancel Box' : 'Box Select'}
          </button>
        </div>

        {parcels.length > 0 && (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">Shift/Ctrl+Click parcels to multi-select</span>
            <button
              type="button"
              onClick={onSelectAllLoaded}
              className="font-medium text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 whitespace-nowrap cursor-pointer"
            >
              Select All ({parcels.length})
            </button>
          </div>
        )}

        {/* Batch Export Card when 1+ parcels are selected */}
        {selectedParcels.length > 0 && (
          <div className="p-2.5 bg-blue-50/70 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/80 rounded-md space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-blue-950 dark:text-blue-100">
                {selectedParcels.length} {selectedParcels.length === 1 ? 'Parcel' : 'Parcels'} Selected
              </span>
              <span className="text-[11px] font-mono tabular-nums text-blue-800 dark:text-blue-300">
                {formatAcres(selectedTotalAcres)} total
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onDownloadKml(selectedParcels, batchBaseName)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded transition-colors cursor-pointer"
              >
                <Download className="w-3 h-3" />
                KML
              </button>
              <button
                type="button"
                onClick={() => onDownloadGeoJson(selectedParcels, batchBaseName)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded transition-colors cursor-pointer"
              >
                <Download className="w-3 h-3" />
                GeoJSON
              </button>
              <button
                type="button"
                onClick={() => onDownloadDxf(selectedParcels, batchBaseName)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 dark:border dark:border-slate-600 rounded transition-colors cursor-pointer"
              >
                <Download className="w-3 h-3" />
                DXF
              </button>
            </div>

            <button
              type="button"
              onClick={() => onSaveAsVectorLayer(selectedParcels, batchBaseName)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-blue-900 dark:text-blue-200 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800/80 hover:bg-blue-100/60 dark:hover:bg-blue-900/50 rounded transition-colors cursor-pointer"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Save Selected as Map Vector Layer
            </button>
          </div>
        )}
      </section>

      {/* Section 4: Active / Inspected Single Parcel Detail Card */}
      {activeParcel && (
        <section className="p-4 space-y-3 bg-amber-50/30 dark:bg-amber-950/20">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                Inspected Parcel
              </div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 break-words mt-0.5">
                {activeParcel.properties.owner}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => handleZoomToParcel(activeParcel)}
                title="Zoom to parcel"
                aria-label="Zoom to parcel"
                className="p-1 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onToggleParcelSelection(activeParcel)}
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border cursor-pointer ${
                  selectedParcelIds.has(activeParcel.properties.parcelUid)
                    ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-600 dark:border-blue-600'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
              >
                {selectedParcelIds.has(activeParcel.properties.parcelUid) ? (
                  <>
                    <CheckSquare className="w-3 h-3" /> Selected
                  </>
                ) : (
                  <>
                    <Square className="w-3 h-3" /> Select
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Primary 3 Fields: Parcel ID, Acreage, County/State */}
          <div className="grid grid-cols-2 gap-2">
            <div className="p-2 bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 rounded">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Parcel ID / APN</div>
              <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 break-all mt-0.5">
                {activeParcel.properties.parcelId}
              </div>
            </div>
            <div className="p-2 bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 rounded">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                Acreage
                {activeParcel.properties.acreageSource === 'calculated' ? ' (calc)' : ''}
              </div>
              <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {formatAcres(activeParcel.properties.acreage)}
              </div>
            </div>
          </div>

          {/* Additional Normalized Attributes */}
          <dl className="space-y-1.5 text-[11px]">
            {activeParcel.properties.siteAddress && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Site Address</dt>
                <dd className="text-slate-900 dark:text-slate-100 text-right font-medium break-words">
                  {activeParcel.properties.siteAddress}
                </dd>
              </div>
            )}
            {activeParcel.properties.mailingAddress && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Mailing</dt>
                <dd className="text-slate-700 dark:text-slate-300 text-right break-words">
                  {activeParcel.properties.mailingAddress}
                </dd>
              </div>
            )}
            {formatCurrency(activeParcel.properties.assessedValue) && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Assessed / Market</dt>
                <dd className="text-slate-900 dark:text-slate-100 font-mono tabular-nums font-medium">
                  {formatCurrency(activeParcel.properties.assessedValue)}
                </dd>
              </div>
            )}
            {formatCurrency(activeParcel.properties.landValue) && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Land Value</dt>
                <dd className="text-slate-700 dark:text-slate-300 font-mono tabular-nums">
                  {formatCurrency(activeParcel.properties.landValue)}
                </dd>
              </div>
            )}
            {formatCurrency(activeParcel.properties.improvementValue) && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Improvement Value</dt>
                <dd className="text-slate-700 dark:text-slate-300 font-mono tabular-nums">
                  {formatCurrency(activeParcel.properties.improvementValue)}
                </dd>
              </div>
            )}
            {activeParcel.properties.landUse && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Land Use</dt>
                <dd className="text-slate-700 dark:text-slate-300 text-right break-words">
                  {activeParcel.properties.landUse}
                </dd>
              </div>
            )}
            {activeParcel.properties.subdivision && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400 shrink-0">Subdivision</dt>
                <dd className="text-slate-700 dark:text-slate-300 text-right break-words">
                  {activeParcel.properties.subdivision}
                </dd>
              </div>
            )}
            {activeParcel.properties.legalDescription && (
              <div className="space-y-0.5 pt-0.5">
                <dt className="text-slate-500 dark:text-slate-400">Legal Description</dt>
                <dd className="text-slate-700 dark:text-slate-200 text-[11px] bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 rounded p-1.5 break-words">
                  {activeParcel.properties.legalDescription}
                </dd>
              </div>
            )}
          </dl>

          {/* Direct Single-Parcel Download Bar */}
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Download This Parcel (All Attributes)
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onDownloadKml([activeParcel], makeSingleParcelSlug(activeParcel))}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
              >
                <Download className="w-3 h-3" />
                KML
              </button>
              <button
                type="button"
                onClick={() => onDownloadGeoJson([activeParcel], makeSingleParcelSlug(activeParcel))}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
              >
                <Download className="w-3 h-3" />
                GeoJSON
              </button>
              <button
                type="button"
                onClick={() => onDownloadDxf([activeParcel], makeSingleParcelSlug(activeParcel))}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/80 hover:bg-blue-100 dark:hover:bg-blue-900/60 rounded cursor-pointer"
              >
                <Download className="w-3 h-3" />
                DXF
              </button>
            </div>
          </div>

          {/* All Raw GIS Attributes Table */}
          {activeParcelRawEntries.length > 0 && (
            <div className="pt-1 border-t border-slate-200/80 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowAllAttrs((v) => !v)}
                className="flex items-center gap-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              >
                {showAllAttrs ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                All GIS Attributes ({activeParcelRawEntries.length})
              </button>

              {showAllAttrs && (
                <div className="mt-2 max-h-56 overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-100 dark:divide-slate-800">
                  {activeParcelRawEntries.map(([key, val]) => (
                    <div key={key} className="px-2 py-1 flex items-start justify-between gap-2 text-[11px]">
                      <span className="font-mono text-slate-500 dark:text-slate-400 break-all shrink-0 max-w-[46%]">
                        {key}
                      </span>
                      <span className="text-slate-800 dark:text-slate-200 text-right break-all">{String(val)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Section 5: Searchable Loaded Parcels List */}
      <section className="p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Parcels in View ({parcels.length})
          </h2>
        </div>

        {parcels.length > 0 && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filter by owner, Parcel ID, or address…"
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>
        )}

        {parcels.length === 0 ? (
          <div className="px-3 py-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-md text-center">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {config.enabled
                ? mapZoom < 14
                  ? 'Zoom in to z14+ to inspect tracts in this area.'
                  : 'No parcel polygons loaded for the current map view.'
                : 'Enable the Land Parcel layer to view and download tracts.'}
            </p>
          </div>
        ) : filteredParcels.length === 0 ? (
          <div className="px-3 py-3 text-center text-xs text-slate-500 dark:text-slate-400">
            No loaded parcels match &ldquo;{searchText}&rdquo;.
          </div>
        ) : (
          <div className="space-y-1 max-h-72 overflow-y-auto pr-0.5">
            {filteredParcels.slice(0, 200).map((parcel) => {
              const uid = parcel.properties.parcelUid;
              const isSelected = selectedParcelIds.has(uid);
              const isActive = activeParcel?.properties.parcelUid === uid;
              return (
                <div
                  key={uid}
                  className={`flex items-start gap-2 px-2 py-1.5 rounded border transition-colors ${
                    isActive
                      ? 'bg-amber-50 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700/80'
                      : isSelected
                      ? 'bg-blue-50/70 dark:bg-blue-950/55 border-blue-200 dark:border-blue-800/80'
                      : 'bg-white dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onToggleParcelSelection(parcel)}
                    aria-label={isSelected ? 'Deselect parcel' : 'Select parcel'}
                    className={`mt-0.5 shrink-0 cursor-pointer ${
                      isSelected ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                    }`}
                  >
                    {isSelected ? (
                      <CheckSquare className="w-3.5 h-3.5" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectActiveParcel(parcel)}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {parcel.properties.owner}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span className="truncate">{parcel.properties.parcelId}</span>
                      <span className="shrink-0">{formatAcres(parcel.properties.acreage)}</span>
                    </div>
                  </button>
                </div>
              );
            })}
            {filteredParcels.length > 200 && (
              <div className="text-[11px] text-center text-slate-500 dark:text-slate-400 py-1">
                Showing first 200 of {filteredParcels.length} matching parcels. Use filter to narrow.
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
