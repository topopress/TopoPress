import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ClipboardPaste,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  Globe,
  Magnet,
  MapPin,
  Move,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import proj4 from 'proj4';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BoundingBox,
  DeedCall,
  DeedDistanceUnit,
  DeedTractData,
  MapToolMode,
  PrintCrsSelection,
  PrintUnitSystem,
  VectorLayer,
} from '../../types/map';
import {
  computeDeedTract,
  DEED_TRACT_COLOR_PALETTE,
  DEED_UNIT_TO_FEET,
  formatPlatDistance,
  offsetLatLngByFeet,
  parseBulkDeedCalls,
  parseCarlsonBearing,
  parseDistanceInput,
  reverseCarlsonBearing,
} from '../../utils/deedPlotter';
import { US_SURVEY_FEET_PER_METER } from '../../utils/dxfExporter';
import { computeGeoJsonBounds } from '../../utils/geo';
import { PrintCrsModal } from '../PrintCrsModal';

interface DeedPlotPanelProps {
  deedLayers: VectorLayer[];
  activeTractId: string | null;
  onSelectTract: (id: string) => void;
  onCreateTract: () => void;
  onDuplicateTract: (layer: VectorLayer) => void;
  onDeleteTract: (id: string) => void;
  onUpdateTractData: (id: string, updater: (prev: DeedTractData) => DeedTractData) => void;
  onUpdateTractStyle: (
    id: string,
    patch: Partial<Pick<VectorLayer, 'color' | 'weight' | 'opacity' | 'visible'>>
  ) => void;
  viewportCenter: { lat: number; lng: number };
  pobCrs: PrintCrsSelection;
  onChangePobCrs: (crs: PrintCrsSelection) => void;
  pobUnitSystem: PrintUnitSystem;
  onChangePobUnitSystem: (unitSystem: PrintUnitSystem) => void;
  toolMode: MapToolMode;
  onChangeToolMode: (mode: MapToolMode) => void;
  snapVertexIndex: number;
  onChangeSnapVertexIndex: (idx: number) => void;
  onZoomToBounds: (bounds: BoundingBox) => void;
  onExportGeoJson: (layer: VectorLayer) => void;
  onExportKml: (layer: VectorLayer) => void;
  onExportDxf: (layer: VectorLayer) => void;
  onExportExcel: (layer: VectorLayer) => void;
}

const UNIT_OPTIONS: Array<{ id: DeedDistanceUnit; label: string; short: string }> = [
  { id: 'ft', label: 'Feet (US Survey)', short: 'ft' },
  { id: 'poles', label: 'Poles / Rods (16.5 ft)', short: 'poles' },
  { id: 'chains', label: 'Chains (66 ft)', short: 'ch' },
  { id: 'm', label: 'Meters', short: 'm' },
];

const NUDGE_STEPS_FT = [5, 25, 100, 500];

export function DeedPlotPanel({
  deedLayers,
  activeTractId,
  onSelectTract,
  onCreateTract,
  onDuplicateTract,
  onDeleteTract,
  onUpdateTractData,
  onUpdateTractStyle,
  viewportCenter,
  pobCrs,
  onChangePobCrs,
  pobUnitSystem,
  onChangePobUnitSystem,
  toolMode,
  onChangeToolMode,
  snapVertexIndex,
  onChangeSnapVertexIndex,
  onZoomToBounds,
  onExportGeoJson,
  onExportKml,
  onExportDxf,
  onExportExcel,
}: DeedPlotPanelProps) {
  const activeLayer = useMemo(
    () => deedLayers.find((l) => l.id === activeTractId) ?? deedLayers[0] ?? null,
    [deedLayers, activeTractId]
  );
  const activeTract = activeLayer?.meta?.deedTract ?? null;

  const computed = useMemo(
    () => (activeTract ? computeDeedTract(activeTract) : null),
    [activeTract]
  );

  // Carlson fast entry inputs
  const [bearingInput, setBearingInput] = useState('');
  const [distanceInput, setDistanceInput] = useState('');
  const [entryError, setEntryError] = useState<string | null>(null);
  const [editingCallId, setEditingCallId] = useState<string | null>(null);
  const [editBearingDraft, setEditBearingDraft] = useState('');
  const [editDistanceDraft, setEditDistanceDraft] = useState('');

  // Bulk paste drawer
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);

  // Positioning helpers & POB CRS modal
  const [nudgeStepFt, setNudgeStepFt] = useState<number>(25);
  const [pobCoord1Draft, setPobCoord1Draft] = useState('');
  const [pobCoord2Draft, setPobCoord2Draft] = useState('');
  const [pobCoordError, setPobCoordError] = useState<string | null>(null);
  const [pobCrsModalOpen, setPobCrsModalOpen] = useState(false);

  const bearingRef = useRef<HTMLInputElement | null>(null);
  const distanceRef = useRef<HTMLInputElement | null>(null);

  const pobProjScale = pobCrs.isGeographic
    ? 1
    : pobUnitSystem === 'imperial'
    ? US_SURVEY_FEET_PER_METER
    : 1;

  useEffect(() => {
    if (!activeTract) return;
    setPobCoordError(null);
    const { lat, lng } = activeTract.pob;
    if (pobCrs.isGeographic && pobCrs.code === 'EPSG:4326') {
      setPobCoord1Draft(lat.toFixed(6));
      setPobCoord2Draft(lng.toFixed(6));
      return;
    }
    try {
      const [rx, ry] = proj4('EPSG:4326', pobCrs.proj4Meters).forward([lng, lat]);
      if (!Number.isFinite(rx) || !Number.isFinite(ry)) {
        throw new Error('Out of projection bounds');
      }
      if (pobCrs.isGeographic) {
        // Geographic CRS: coord1 = Lat, coord2 = Lon
        setPobCoord1Draft(ry.toFixed(6));
        setPobCoord2Draft(rx.toFixed(6));
      } else {
        // Projected CRS: coord1 = Northing (Y), coord2 = Easting (X)
        setPobCoord1Draft((ry * pobProjScale).toFixed(2));
        setPobCoord2Draft((rx * pobProjScale).toFixed(2));
      }
    } catch {
      setPobCoord1Draft(lat.toFixed(6));
      setPobCoord2Draft(lng.toFixed(6));
      setPobCoordError('POB lies outside the selected projection domain.');
    }
  }, [activeTract?.id, activeTract?.pob.lat, activeTract?.pob.lng, pobCrs, pobProjScale]);

  // Clamp snapVertexIndex if active tract changes or calls shrink
  useEffect(() => {
    if (!computed) return;
    if (snapVertexIndex >= computed.verticesLatLng.length) {
      onChangeSnapVertexIndex(0);
    }
  }, [computed, snapVertexIndex, onChangeSnapVertexIndex]);

  const parsedBearingPreview = useMemo(
    () => parseCarlsonBearing(bearingInput),
    [bearingInput]
  );

  const handleAddCall = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeTract) return;
    setEntryError(null);

    const parsedB = parseCarlsonBearing(bearingInput);
    if (!parsedB) {
      setEntryError('Use Carlson QDD.MMSS (e.g. 145.3015 = N 45°30\'15" E). Q: 1=NE, 2=SE, 3=SW, 4=NW.');
      bearingRef.current?.focus();
      return;
    }

    const parsedD = parseDistanceInput(distanceInput, activeTract.distanceUnit);
    if (!parsedD) {
      setEntryError('Enter a positive distance (e.g. 245.50 or 14.5p).');
      distanceRef.current?.focus();
      return;
    }

    const newCall: DeedCall = {
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      bearing: parsedB.qddmmss,
      distance: parsedD.distance,
      unit: parsedD.unit !== activeTract.distanceUnit ? parsedD.unit : undefined,
    };

    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      calls: [...prev.calls, newCall],
    }));

    setBearingInput('');
    setDistanceInput('');
    bearingRef.current?.focus();
  };

  const handleCloseToPob = () => {
    if (!activeTract || !computed || !computed.closingBearing || computed.closureErrorFeet <= 0.01) {
      return;
    }
    const distInTractUnit =
      Math.round((computed.closureErrorFeet / DEED_UNIT_TO_FEET[activeTract.distanceUnit]) * 100) /
      100;
    const closingCall: DeedCall = {
      id: `call-${Date.now()}-close`,
      bearing: computed.closingBearing.qddmmss,
      distance: distInTractUnit,
      note: 'Closing call to POB',
    };
    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      closed: true,
      calls: [...prev.calls, closingCall],
    }));
  };

  const handleBulkImport = () => {
    if (!activeTract || !bulkText.trim()) return;
    const { calls, skippedLines } = parseBulkDeedCalls(bulkText, activeTract.distanceUnit);
    if (calls.length === 0) {
      setBulkFeedback('No valid bearing & distance lines found. Example: 145.3015 245.50');
      return;
    }
    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      calls: [...prev.calls, ...calls],
    }));
    setBulkText('');
    setBulkFeedback(
      `Added ${calls.length} call${calls.length === 1 ? '' : 's'}${
        skippedLines > 0 ? ` (${skippedLines} skipped)` : ''
      }.`
    );
    setBulkOpen(false);
  };

  const handleStartEditCall = (call: DeedCall) => {
    setEditingCallId(call.id);
    setEditBearingDraft(call.bearing);
    setEditDistanceDraft(
      call.unit && activeTract && call.unit !== activeTract.distanceUnit
        ? `${call.distance}${call.unit === 'poles' ? 'p' : call.unit === 'chains' ? 'ch' : call.unit}`
        : String(call.distance)
    );
  };

  const handleSaveEditCall = (callId: string) => {
    if (!activeTract) return;
    const parsedB = parseCarlsonBearing(editBearingDraft);
    const parsedD = parseDistanceInput(editDistanceDraft, activeTract.distanceUnit);
    if (!parsedB || !parsedD) return;
    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      calls: prev.calls.map((c) =>
        c.id === callId
          ? {
              ...c,
              bearing: parsedB.qddmmss,
              distance: parsedD.distance,
              unit: parsedD.unit !== prev.distanceUnit ? parsedD.unit : undefined,
            }
          : c
      ),
    }));
    setEditingCallId(null);
  };

  const handleNudge = (eastFt: number, northFt: number) => {
    if (!activeTract) return;
    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      pob: offsetLatLngByFeet(prev.pob, eastFt, northFt),
    }));
  };

  const handleApplyPobCoords = () => {
    if (!activeTract) return;
    setPobCoordError(null);
    const v1 = Number(pobCoord1Draft.replace(/[,°\s]/g, ''));
    const v2 = Number(pobCoord2Draft.replace(/[,°\s]/g, ''));
    if (!Number.isFinite(v1) || !Number.isFinite(v2)) {
      setPobCoordError('Enter valid numeric coordinates.');
      return;
    }

    let lat: number;
    let lng: number;
    if (pobCrs.isGeographic && pobCrs.code === 'EPSG:4326') {
      lat = v1;
      lng = v2;
    } else if (pobCrs.isGeographic) {
      try {
        const [outLng, outLat] = proj4('EPSG:4326', pobCrs.proj4Meters).inverse([v2, v1]);
        lat = outLat;
        lng = outLng;
      } catch {
        setPobCoordError('Unable to convert coordinates from selected datum.');
        return;
      }
    } else {
      // Projected CRS: v1 = Northing (Y), v2 = Easting (X)
      try {
        const eMeters = v2 / pobProjScale;
        const nMeters = v1 / pobProjScale;
        const [outLng, outLat] = proj4('EPSG:4326', pobCrs.proj4Meters).inverse([eMeters, nMeters]);
        lat = outLat;
        lng = outLng;
      } catch {
        setPobCoordError('Coordinates fall outside the selected projection.');
        return;
      }
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -85 || lat > 85 || lng < -180 || lng > 180) {
      setPobCoordError('Converted coordinate is out of valid map bounds (-85°..85° lat, -180°..180° lon).');
      return;
    }

    onUpdateTractData(activeTract.id, (prev) => ({
      ...prev,
      pob: { lat, lng },
    }));
  };

  const pobCrsBadgeLabel =
    pobCrs.code === 'EPSG:4326' ? 'WGS84' : pobCrs.code;

  const pobModalBounds: BoundingBox = useMemo(() => {
    const center = activeTract?.pob ?? viewportCenter;
    return {
      north: Math.min(84.5, center.lat + 0.05),
      south: Math.max(-84.5, center.lat - 0.05),
      east: Math.min(179.9, center.lng + 0.06),
      west: Math.max(-179.9, center.lng - 0.06),
    };
  }, [activeTract?.pob.lat, activeTract?.pob.lng, viewportCenter.lat, viewportCenter.lng]);

  return (
    <div className="p-4 space-y-5">
      {/* Section 1: Plotted Deed Tracts List */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Deed Tracts
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {deedLayers.length === 0
                ? 'Plot metes & bounds in Carlson QDD.MMSS'
                : `${deedLayers.length} tract${deedLayers.length === 1 ? '' : 's'} plotted`}
            </p>
          </div>
          <button
            type="button"
            onClick={onCreateTract}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-md transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Tract
          </button>
        </div>

        {deedLayers.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-4 text-center space-y-2">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
              No deed tracts plotted yet
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Create a tract to enter bearings in Carlson{' '}
              <span className="font-mono text-slate-700 dark:text-slate-200">QDD.MMSS</span> format
              (1=NE, 2=SE, 3=SW, 4=NW), drag or snap it onto topography, print on layouts, and
              export to DXF, KML, or GeoJSON.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5 sidebar-scroll">
            {deedLayers.map((layer) => {
              const tract = layer.meta?.deedTract;
              if (!tract) return null;
              const isSelected = activeLayer?.id === layer.id;
              const stats = computeDeedTract(tract);
              return (
                <div
                  key={layer.id}
                  onClick={() => onSelectTract(layer.id)}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-md border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-50/70 dark:bg-blue-950/40 border-blue-400 dark:border-blue-600'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTractStyle(layer.id, { visible: !layer.visible });
                    }}
                    title={layer.visible ? 'Hide tract' : 'Show tract'}
                    aria-label={layer.visible ? 'Hide tract' : 'Show tract'}
                    className="p-0.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer shrink-0"
                  >
                    {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-50" />}
                  </button>

                  {/* Individual Tract Color Swatch */}
                  <label
                    onClick={(e) => e.stopPropagation()}
                    title="Change tract color"
                    className="relative w-4 h-4 rounded-sm border border-slate-300 dark:border-slate-600 shrink-0 cursor-pointer overflow-hidden"
                    style={{ backgroundColor: layer.color }}
                  >
                    <input
                      type="color"
                      value={layer.color}
                      onChange={(e) => onUpdateTractStyle(layer.id, { color: e.target.value })}
                      aria-label={`Color for ${tract.name}`}
                      className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                    />
                  </label>

                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {tract.name}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {stats.segments.length >= 3
                        ? `${stats.acres.toFixed(2)} ac`
                        : `${stats.perimeterFeet.toFixed(0)} ft`}{' '}
                      · {stats.segments.length} {stats.segments.length === 1 ? 'call' : 'calls'}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const b = computeGeoJsonBounds(layer.geojson);
                        if (b) onZoomToBounds(b);
                      }}
                      title="Zoom to tract"
                      aria-label="Zoom to tract"
                      className="p-1 text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDuplicateTract(layer);
                      }}
                      title="Duplicate tract"
                      aria-label="Duplicate tract"
                      className="p-1 text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteTract(layer.id);
                      }}
                      title="Delete tract"
                      aria-label="Delete tract"
                      className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {activeLayer && activeTract && computed && (
        <>
          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Section 2: Active Tract Name, Units & Individual Color */}
          <section className="space-y-3">
            <div className="grid grid-cols-1 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Tract Name
                </label>
                <input
                  type="text"
                  value={activeTract.name}
                  onChange={(e) =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      name: e.target.value,
                    }))
                  }
                  placeholder="e.g. Tract 1 - Smith Deed DB 142/88"
                  className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Distance Unit
                  </label>
                  <select
                    value={activeTract.distanceUnit}
                    onChange={(e) =>
                      onUpdateTractData(activeTract.id, (prev) => ({
                        ...prev,
                        distanceUnit: e.target.value as DeedDistanceUnit,
                      }))
                    }
                    className="w-full px-2 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Declination / Rotate (°)
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.25"
                      value={activeTract.rotationDeg}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        onUpdateTractData(activeTract.id, (prev) => ({
                          ...prev,
                          rotationDeg: Number.isFinite(val) ? val : 0,
                        }));
                      }}
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                    />
                    {activeTract.rotationDeg !== 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTractData(activeTract.id, (prev) => ({ ...prev, rotationDeg: 0 }))
                        }
                        title="Reset rotation to 0°"
                        className="p-1.5 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Individual Tract Color Swatches + Custom Picker */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Tract Color
                </span>
                <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                  {activeLayer.color.toUpperCase()}
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {DEED_TRACT_COLOR_PALETTE.map((hex) => {
                  const selected = activeLayer.color.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => onUpdateTractStyle(activeLayer.id, { color: hex })}
                      aria-label={`Set tract color ${hex}`}
                      className={`w-5 h-5 rounded-sm transition-transform cursor-pointer ${
                        selected
                          ? 'ring-2 ring-offset-1 ring-blue-600 dark:ring-offset-slate-900 scale-110'
                          : 'border border-slate-300 dark:border-slate-600 hover:scale-105'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
                <label className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                  <span>Custom</span>
                  <input
                    type="color"
                    value={activeLayer.color}
                    onChange={(e) => onUpdateTractStyle(activeLayer.id, { color: e.target.value })}
                    className="w-3.5 h-3.5 bg-transparent border-0 p-0 cursor-pointer"
                  />
                </label>
              </div>
            </div>

            {/* Plat Label & Polygon Display Options */}
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-0.5">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTract.showCallLabels}
                  onChange={(e) =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      showCallLabels: e.target.checked,
                    }))
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
                <span>Line call labels</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!activeTract.showCallLabels}
                  checked={activeTract.autoLeaderLabels !== false}
                  onChange={(e) =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      autoLeaderLabels: e.target.checked,
                    }))
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600 disabled:opacity-40"
                />
                <span className={!activeTract.showCallLabels ? 'opacity-50' : ''}>
                  Auto leaders on overlap
                </span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTract.showTractLabel}
                  onChange={(e) =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      showTractLabel: e.target.checked,
                    }))
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
                <span>Tract & acreage label</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTract.closed}
                  onChange={(e) =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      closed: e.target.checked,
                    }))
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
                <span>Close to POB</span>
              </label>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Section 3: Carlson QDD.MMSS Bearing & Distance Entry */}
          <section className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Calls (Carlson QDD.MMSS)
              </h3>
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                1=NE · 2=SE · 3=SW · 4=NW
              </span>
            </div>

            <form onSubmit={handleAddCall} className="space-y-1.5">
              <div className="grid grid-cols-[1fr_92px_auto] gap-1.5">
                <input
                  ref={bearingRef}
                  type="text"
                  value={bearingInput}
                  onChange={(e) => {
                    setBearingInput(e.target.value);
                    setEntryError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && bearingInput.trim() && !distanceInput.trim()) {
                      e.preventDefault();
                      distanceRef.current?.focus();
                    }
                  }}
                  placeholder="145.3015"
                  aria-label="Bearing in Carlson QDD.MMSS format"
                  className="px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <input
                  ref={distanceRef}
                  type="text"
                  value={distanceInput}
                  onChange={(e) => {
                    setDistanceInput(e.target.value);
                    setEntryError(null);
                  }}
                  placeholder={`Dist (${activeTract.distanceUnit})`}
                  aria-label="Distance"
                  className="px-2 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-md transition-colors cursor-pointer"
                >
                  Add
                </button>
              </div>

              {/* Live Carlson bearing feedback */}
              {bearingInput.trim() && (
                <div className="text-[11px] font-mono tabular-nums">
                  {parsedBearingPreview ? (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {parsedBearingPreview.formatted}
                    </span>
                  ) : (
                    <span className="text-amber-700 dark:text-amber-400">
                      Format: QDD.MMSS (e.g. 145.3015 = N 45°30&apos;15&quot; E)
                    </span>
                  )}
                </div>
              )}

              {entryError && (
                <p className="text-[11px] text-rose-600 dark:text-rose-400">{entryError}</p>
              )}
            </form>

            {/* Quick Bulk Paste Toggle */}
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setBulkOpen((v) => !v);
                  setBulkFeedback(null);
                }}
                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <ClipboardPaste className="w-3 h-3" />
                {bulkOpen ? 'Hide bulk paste' : 'Paste multiple calls'}
              </button>

              <div className="flex items-center gap-2.5">
                {computed.segments.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onExportExcel(activeLayer)}
                    title="Export line table as Excel (.xlsx)"
                    className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium hover:underline cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3 h-3" />
                    <span>Excel</span>
                  </button>
                )}
                {computed.segments.length >= 2 &&
                  computed.closingBearing &&
                  computed.closureErrorFeet > 0.05 && (
                    <button
                      type="button"
                      onClick={handleCloseToPob}
                      title={`Append closing call: ${computed.closingBearing.qddmmss}`}
                      className="text-blue-700 dark:text-blue-400 font-medium hover:underline cursor-pointer"
                    >
                      Close to POB
                    </button>
                  )}
                {activeTract.calls.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateTractData(activeTract.id, (prev) => ({ ...prev, calls: [] }))
                    }
                    className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {bulkOpen && (
              <div className="space-y-1.5 p-2.5 rounded-md bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <textarea
                  rows={4}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={`One call per line (QDD.MMSS distance):\n145.3015 320.50\n244.2945 215.00\n345.3015 320.50\n444.2945 215.00`}
                  className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    Supports QDD.MMSS or N/S DD°MM&apos;SS&quot; E/W
                  </span>
                  <button
                    type="button"
                    onClick={handleBulkImport}
                    className="px-2.5 py-1 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded cursor-pointer"
                  >
                    Import Calls
                  </button>
                </div>
                {bulkFeedback && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">{bulkFeedback}</p>
                )}
              </div>
            )}

            {/* Traverse Calls Table */}
            {activeTract.calls.length > 0 && (
              <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                <div className="max-h-52 overflow-y-auto sidebar-scroll divide-y divide-slate-100 dark:divide-slate-800">
                  {activeTract.calls.map((call, idx) => {
                    const parsed = parseCarlsonBearing(call.bearing);
                    const unit = call.unit ?? activeTract.distanceUnit;
                    const isEditing = editingCallId === call.id;

                    if (isEditing) {
                      return (
                        <div
                          key={call.id}
                          className="p-2 bg-blue-50/50 dark:bg-blue-950/30 space-y-1.5"
                        >
                          <div className="grid grid-cols-[1fr_80px] gap-1.5">
                            <input
                              type="text"
                              value={editBearingDraft}
                              onChange={(e) => setEditBearingDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveEditCall(call.id);
                                if (e.key === 'Escape') setEditingCallId(null);
                              }}
                              className="px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded"
                            />
                            <input
                              type="text"
                              value={editDistanceDraft}
                              onChange={(e) => setEditDistanceDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveEditCall(call.id);
                                if (e.key === 'Escape') setEditingCallId(null);
                              }}
                              className="px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded"
                            />
                          </div>
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingCallId(null)}
                              className="px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEditCall(call.id)}
                              className="px-2 py-0.5 text-[11px] font-medium text-white bg-blue-700 dark:bg-blue-600 rounded cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={call.id}
                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors group"
                      >
                        <button
                          type="button"
                          onClick={() => handleStartEditCall(call)}
                          title="Click to edit call"
                          className="min-w-0 flex-1 text-left flex items-baseline gap-2 cursor-pointer"
                        >
                          <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 w-5 shrink-0">
                            L{idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 truncate">
                              {parsed ? parsed.formatted : call.bearing}
                            </div>
                            <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                              {call.bearing} · {formatPlatDistance(call.distance, unit)}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateTractData(activeTract.id, (prev) => ({
                                ...prev,
                                calls: prev.calls.map((c) =>
                                  c.id === call.id
                                    ? { ...c, bearing: reverseCarlsonBearing(c.bearing) }
                                    : c
                                ),
                              }))
                            }
                            title="Reverse bearing 180°"
                            aria-label="Reverse bearing 180 degrees"
                            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
                          >
                            <ArrowUpDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateTractData(activeTract.id, (prev) => ({
                                ...prev,
                                calls: prev.calls.filter((c) => c.id !== call.id),
                              }))
                            }
                            title="Remove call"
                            aria-label="Remove call"
                            className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Closure & Area Summary */}
            {computed.segments.length > 0 && (
              <div className="grid grid-cols-2 gap-2 p-2.5 rounded-md bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Area</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {computed.segments.length >= 3
                      ? `${computed.acres.toFixed(3)} ac`
                      : '—'}
                  </div>
                  {computed.segments.length >= 3 && (
                    <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                      {Math.round(computed.areaSqFeet).toLocaleString()} sq ft
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Perimeter</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {computed.perimeterFeet.toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}{' '}
                    ft
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                    {computed.segments.length} {computed.segments.length === 1 ? 'course' : 'courses'}
                  </div>
                </div>

                <div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Misclosure</div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      computed.isClosed
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {computed.isClosed
                      ? 'Closed (0.00 ft)'
                      : `${computed.closureErrorFeet.toFixed(2)} ft`}
                  </div>
                  {!computed.isClosed && computed.closingBearing && (
                    <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 truncate">
                      Tie: {computed.closingBearing.qddmmss}
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Precision</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {computed.precisionRatio === Infinity
                      ? 'Exact'
                      : computed.precisionRatio
                      ? `1 : ${computed.precisionRatio.toLocaleString()}`
                      : 'Open'}
                  </div>
                </div>
              </div>
            )}
          </section>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Section 4: Fit to Topography (Move, Snap, Nudge, POB) */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Position &amp; Fit to Topography
            </h3>

            {/* Interactive Map Placement Modes */}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onChangeToolMode(toolMode === 'deed-move' ? 'pan' : 'deed-move')
                }
                className={`inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                  toolMode === 'deed-move'
                    ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-500'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Move className="w-3.5 h-3.5 shrink-0" />
                <span>Drag</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onChangeToolMode(toolMode === 'deed-snap' ? 'pan' : 'deed-snap')
                }
                className={`inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                  toolMode === 'deed-snap'
                    ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-500'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Magnet className="w-3.5 h-3.5 shrink-0" />
                <span>Snap</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onChangeToolMode(toolMode === 'deed-set-pob' ? 'pan' : 'deed-set-pob')
                }
                className={`inline-flex items-center justify-center gap-1 px-2 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                  toolMode === 'deed-set-pob'
                    ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-500'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span>Set POB</span>
              </button>
            </div>

            {/* Snap Corner Anchor Selector (visible when Snap mode active or tract has multiple corners) */}
            {computed.verticesLatLng.length > 1 && (
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-slate-600 dark:text-slate-400 shrink-0">
                  Snap anchor corner
                </label>
                <select
                  value={snapVertexIndex}
                  onChange={(e) => onChangeSnapVertexIndex(Number(e.target.value))}
                  className="px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                >
                  {computed.verticesLatLng.map((_, idx) => (
                    <option key={idx} value={idx}>
                      {idx === 0 ? 'POB (Corner 1)' : `Corner ${idx + 1} (End of L${idx})`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Fine Nudge Pad */}
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800">
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Nudge Tract
                </div>
                <div className="flex items-center gap-1">
                  {NUDGE_STEPS_FT.map((step) => (
                    <button
                      key={step}
                      type="button"
                      onClick={() => setNudgeStepFt(step)}
                      className={`px-1.5 py-0.5 text-[10px] font-mono rounded transition-colors cursor-pointer ${
                        nudgeStepFt === step
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {step}&apos;
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1 w-24 shrink-0">
                <div />
                <button
                  type="button"
                  onClick={() => handleNudge(0, nudgeStepFt)}
                  title={`Nudge North ${nudgeStepFt} ft`}
                  aria-label="Nudge North"
                  className="h-7 flex items-center justify-center rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <div />
                <button
                  type="button"
                  onClick={() => handleNudge(-nudgeStepFt, 0)}
                  title={`Nudge West ${nudgeStepFt} ft`}
                  aria-label="Nudge West"
                  className="h-7 flex items-center justify-center rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleNudge(0, -nudgeStepFt)}
                  title={`Nudge South ${nudgeStepFt} ft`}
                  aria-label="Nudge South"
                  className="h-7 flex items-center justify-center rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleNudge(nudgeStepFt, 0)}
                  title={`Nudge East ${nudgeStepFt} ft`}
                  aria-label="Nudge East"
                  className="h-7 flex items-center justify-center rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Direct POB Coordinates (Clickable Coordinate System Selector) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400 flex items-center gap-1 min-w-0">
                  <span className="shrink-0">POB Coordinates</span>
                  <button
                    type="button"
                    onClick={() => setPobCrsModalOpen(true)}
                    title={`Click to change coordinate system (${pobCrs.name} · ${pobCrs.code})`}
                    className="inline-flex items-center gap-0.5 text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:underline font-mono cursor-pointer truncate"
                  >
                    <span>({pobCrsBadgeLabel})</span>
                  </button>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateTractData(activeTract.id, (prev) => ({
                      ...prev,
                      pob: { lat: viewportCenter.lat, lng: viewportCenter.lng },
                    }))
                  }
                  className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                >
                  Move to map center
                </button>
              </div>

              {pobCrs.code !== 'EPSG:4326' && (
                <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80">
                  <button
                    type="button"
                    onClick={() => setPobCrsModalOpen(true)}
                    title="Change POB coordinate system"
                    className="inline-flex items-center gap-1 text-[10px] text-slate-700 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-300 min-w-0 truncate cursor-pointer"
                  >
                    <Globe className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                    <span className="truncate">{pobCrs.name}</span>
                  </button>
                  {!pobCrs.isGeographic && (
                    <div className="inline-flex p-0.5 bg-slate-200/80 dark:bg-slate-900 rounded shrink-0">
                      {(['imperial', 'metric'] as const).map((u) => (
                        <button
                          key={u}
                          type="button"
                          onClick={() => onChangePobUnitSystem(u)}
                          className={`px-1.5 py-0.5 text-[10px] font-mono rounded transition-colors cursor-pointer ${
                            pobUnitSystem === u
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {u === 'imperial' ? 'ftUS' : 'm'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5 items-end">
                <div>
                  <label className="block text-[10px] text-slate-500 dark:text-slate-400 mb-0.5">
                    {pobCrs.isGeographic
                      ? 'Latitude (°)'
                      : `Northing N (${pobUnitSystem === 'imperial' ? 'ftUS' : 'm'})`}
                  </label>
                  <input
                    type="text"
                    value={pobCoord1Draft}
                    onChange={(e) => {
                      setPobCoord1Draft(e.target.value);
                      setPobCoordError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApplyPobCoords();
                    }}
                    aria-label={pobCrs.isGeographic ? 'POB Latitude' : 'POB Northing'}
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 dark:text-slate-400 mb-0.5">
                    {pobCrs.isGeographic
                      ? 'Longitude (°)'
                      : `Easting E (${pobUnitSystem === 'imperial' ? 'ftUS' : 'm'})`}
                  </label>
                  <input
                    type="text"
                    value={pobCoord2Draft}
                    onChange={(e) => {
                      setPobCoord2Draft(e.target.value);
                      setPobCoordError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApplyPobCoords();
                    }}
                    aria-label={pobCrs.isGeographic ? 'POB Longitude' : 'POB Easting'}
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:ring-1 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleApplyPobCoords}
                  className="px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 rounded cursor-pointer"
                >
                  Set
                </button>
              </div>
              {pobCoordError && (
                <p className="text-[11px] text-rose-600 dark:text-rose-400">{pobCoordError}</p>
              )}
            </div>
          </section>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Section 5: Export Tract Vectors & Plat Labels */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Export Active Tract
              </h3>
              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                Also shown in Print Layout
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={computed.segments.length === 0}
                onClick={() => onExportGeoJson(activeLayer)}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 border border-slate-300 dark:border-slate-700 rounded-md transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>GeoJSON</span>
              </button>
              <button
                type="button"
                disabled={computed.segments.length === 0}
                onClick={() => onExportKml(activeLayer)}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 border border-slate-300 dark:border-slate-700 rounded-md transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>KML</span>
              </button>
              <button
                type="button"
                disabled={computed.segments.length === 0}
                onClick={() => onExportDxf(activeLayer)}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-40 rounded-md transition-colors cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>DXF</span>
              </button>
              <button
                type="button"
                disabled={computed.segments.length === 0}
                onClick={() => onExportExcel(activeLayer)}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 disabled:opacity-40 rounded-md transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel (.xlsx)</span>
              </button>
            </div>
          </section>
        </>
      )}

      <PrintCrsModal
        open={pobCrsModalOpen}
        currentCrs={pobCrs}
        unitSystem={pobUnitSystem}
        frameBounds={pobModalBounds}
        onSelect={(crs) => onChangePobCrs(crs)}
        onChangeUnitSystem={onChangePobUnitSystem}
        onClose={() => setPobCrsModalOpen(false)}
        title="POB Coordinate System"
        recommendedHeading="Recommended NAD83 & NAD27 Zones near POB"
        footerHint="POB coordinates will display and accept manual entry in the selected system."
        applyLabel="Use Coordinate System"
        unitLabelPrefix="POB units"
      />
    </div>
  );
}
