export type WorkspaceTab = 'layers' | 'print' | 'export' | 'contours' | 'parcels' | 'deeds';

export type MapToolMode =
  | 'pan'
  | 'select-aoi'
  | 'select-parcels'
  | 'draw-marker'
  | 'draw-line'
  | 'draw-polygon'
  | 'deed-set-pob'
  | 'deed-move'
  | 'deed-snap';

export interface BoundingBox {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface BaseLayerSource {
  id: string;
  name: string;
  provider: string;
  description: string;
  attribution: string;
  maxZoom: number;
  minZoom: number;
  format: 'jpg' | 'png';
  isCustom?: boolean;
  customTemplate?: string;
}

export const BUILTIN_BASE_LAYERS: BaseLayerSource[] = [
  {
    id: 'google-imagery',
    name: 'Google Imagery',
    provider: 'Google Satellite',
    description: 'High-resolution global satellite & aerial orthoimagery',
    attribution: '© Google',
    minZoom: 1,
    maxZoom: 20,
    format: 'jpg',
  },
  {
    id: 'bing-aerial',
    name: 'Bing Imagery',
    provider: 'Microsoft VirtualEarth',
    description: 'High-resolution global satellite & aerial orthoimagery',
    attribution: '© Microsoft Bing Maps',
    minZoom: 1,
    maxZoom: 19,
    format: 'jpg',
  },
  {
    id: 'bing-hybrid',
    name: 'Bing Hybrid',
    provider: 'Microsoft VirtualEarth',
    description: 'Aerial imagery with roads, borders, and place labels',
    attribution: '© Microsoft Bing Maps',
    minZoom: 1,
    maxZoom: 19,
    format: 'jpg',
  },
  {
    id: 'usgs-topo',
    name: 'USGS Topo',
    provider: 'USGS National Map',
    description: 'Official US topographic quadrangles with contours & hydrography',
    attribution: 'USGS The National Map',
    minZoom: 1,
    maxZoom: 16,
    format: 'jpg',
  },
  {
    id: 'usgs-scanned-quads',
    name: 'USGS Scanned Quads',
    provider: 'USGS Historical / DRG',
    description: 'Classic scanned USGS 1:24,000 & 1:100,000 topographic quadrangle maps',
    attribution: 'USGS / Esri USA Topo Maps',
    minZoom: 1,
    maxZoom: 15,
    format: 'jpg',
  },
  {
    id: 'opentopomap',
    name: 'OpenTopoMap',
    provider: 'OpenStreetMap / SRTM',
    description: 'Topographic shading, trails, peaks, and contour lines worldwide',
    attribution: '© OpenStreetMap contributors, SRTM | Style: © OpenTopoMap',
    minZoom: 1,
    maxZoom: 17,
    format: 'png',
  },
  {
    id: 'usgs-imagery-topo',
    name: 'USGS Imagery Topo',
    provider: 'USGS National Map',
    description: 'USGS orthoimagery fused with hydrography, roads & place labels',
    attribution: 'USGS The National Map / Esri Reference',
    minZoom: 1,
    maxZoom: 16,
    format: 'jpg',
  },
];

export type RasterOverlayKind = 'geotiff' | 'mbtiles';

export interface RasterOverlay {
  id: string;
  kind?: RasterOverlayKind;
  name: string;
  filename: string;
  sizeBytes: number;
  width: number;
  height: number;
  bands: number;
  crsCode: string;
  crsName: string;
  bounds: BoundingBox;
  minZoom?: number;
  maxZoom?: number;
  tileCount?: number;
  tileFormat?: string;
  createdAt: number;
  visible: boolean;
  opacity: number;
}

export interface DownloadedTileSet {
  id: string;
  name: string;
  sourceId: string;
  sourceName: string;
  bounds: BoundingBox;
  minZoom: number;
  maxZoom: number;
  tileCount: number;
  sizeBytes: number;
  format: 'jpg' | 'png';
  createdAt: number;
  visible: boolean;
  opacity: number;
}

export type VectorLayerKind = 'contours' | 'imported' | 'drawn' | 'parcels' | 'deed';

export type DeedDistanceUnit = 'ft' | 'poles' | 'chains' | 'm';

export interface DeedCall {
  id: string;
  /** Carlson Survey QDD.MMSS format (1=NE, 2=SE, 3=SW, 4=NW), e.g. "145.3015" = N 45°30'15" E */
  bearing: string;
  /** Distance in the call's unit (or tract default unit) */
  distance: number;
  /** Optional per-call distance unit override */
  unit?: DeedDistanceUnit;
  /** Optional surveyor monument / corner note (e.g. "to iron pin", "to white oak") */
  note?: string;
}

export interface DeedTractData {
  id: string;
  name: string;
  pob: { lat: number; lng: number };
  distanceUnit: DeedDistanceUnit;
  /** Bearing rotation / magnetic declination adjustment in decimal degrees (+ = clockwise / East) */
  rotationDeg: number;
  /** Whether to auto-draw closing line back to POB */
  closed: boolean;
  /** Show recorded-plat bearing & distance labels on every line */
  showCallLabels: boolean;
  /** Automatically use leader/pointer callouts when line labels overlap or exceed line length (default: true) */
  autoLeaderLabels?: boolean;
  /** Show tract name & acreage label at centroid */
  showTractLabel: boolean;
  /** Optional deed book/page or grantor notes */
  notes?: string;
  calls: DeedCall[];
}

export interface GeoJsonFeature {
  type: 'Feature';
  properties?: Record<string, unknown> | null;
  geometry: {
    type: 'Point' | 'MultiPoint' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon';
    coordinates: unknown;
  };
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

export interface VectorLayer {
  id: string;
  name: string;
  kind: VectorLayerKind;
  geojson: GeoJsonFeatureCollection;
  visible: boolean;
  color: string;
  weight: number;
  opacity: number;
  showLabels?: boolean;
  createdAt: number;
  meta?: {
    source?: string;
    interval?: number;
    units?: 'ft' | 'm';
    minElevation?: number;
    maxElevation?: number;
    featureCount?: number;
    deedTract?: DeedTractData;
  };
}

export type PaperSizeId = 'letter' | 'tabloid' | 'ansi-c' | 'ansi-d' | 'a4' | 'a3' | 'a2' | 'custom';

export interface PaperPreset {
  id: PaperSizeId;
  label: string;
  widthIn: number;
  heightIn: number;
}

export const PAPER_PRESETS: PaperPreset[] = [
  { id: 'letter', label: 'Letter (8.5 × 11 in)', widthIn: 8.5, heightIn: 11 },
  { id: 'tabloid', label: 'Tabloid (11 × 17 in)', widthIn: 11, heightIn: 17 },
  { id: 'ansi-c', label: 'ANSI C (17 × 22 in)', widthIn: 17, heightIn: 22 },
  { id: 'ansi-d', label: 'ANSI D (22 × 34 in)', widthIn: 22, heightIn: 34 },
  { id: 'a4', label: 'ISO A4 (210 × 297 mm)', widthIn: 8.27, heightIn: 11.69 },
  { id: 'a3', label: 'ISO A3 (297 × 420 mm)', widthIn: 11.69, heightIn: 16.54 },
  { id: 'a2', label: 'ISO A2 (420 × 594 mm)', widthIn: 16.54, heightIn: 23.39 },
  { id: 'custom', label: 'Custom Dimensions', widthIn: 12, heightIn: 18 },
];

export type PrintUnitSystem = 'imperial' | 'metric';

export type PrintLogoPosition = 'header-left' | 'header-right' | 'map-corner';
export type PrintTitlePosition = 'header-left' | 'header-center' | 'header-right' | 'map-corner';
export type PrintMarginaliaPosition = 'footer-left' | 'footer-center' | 'footer-right' | 'header-right';

export interface PrintCrsSelection {
  code: string;
  name: string;
  datum: 'WGS84' | 'NAD83' | 'NAD27';
  proj4Meters: string;
  isGeographic: boolean;
}

export const DEFAULT_WGS84_CRS: PrintCrsSelection = {
  code: 'EPSG:4326',
  name: 'WGS 84 Geographic (Lat/Lon)',
  datum: 'WGS84',
  proj4Meters: '+proj=longlat +datum=WGS84 +no_defs',
  isGeographic: true,
};

export interface PrintLayoutConfig {
  showFrame: boolean;
  paperSize: PaperSizeId;
  orientation: 'portrait' | 'landscape';
  customWidth: number;
  customHeight: number;
  customUnits: 'in' | 'mm';
  marginIn: number;
  scaleDenominator: number; // e.g., 24000 for 1:24,000
  dpi: 150 | 300;
  center: { lat: number; lng: number };
  title: string;
  subtitle: string;
  titlePosition: PrintTitlePosition;
  marginaliaPosition: PrintMarginaliaPosition;
  unitSystem: PrintUnitSystem;
  crs: PrintCrsSelection;
  showLogo: boolean;
  logoDataUrl: string | null;
  logoName: string;
  logoPosition: PrintLogoPosition;
  showGraticule: boolean;
  showScaleBar: boolean;
  showNorthArrow: boolean;
  showLegend: boolean;
  showContourLabels: boolean;
  printLayerVisibility?: Record<string, boolean>;
  legendLayerVisibility?: Record<string, boolean>;
}

export type ElevationSourceId = 'usgs-3dep-1m' | 'usgs-3dep-1m-strict' | 'terrarium-global';

export interface ContourConfig {
  source: ElevationSourceId;
  regionMode: 'aoi' | 'viewport';
  interval: number;
  units: 'ft' | 'm';
  indexInterval: number;
  gridSize: number;
  smoothIterations: number;
  color: string;
  layerName: string;
  showLabels: boolean;
}

export interface TileExportConfig {
  sourceId: string;
  minZoom: number;
  maxZoom: number;
  packageName: string;
  kmzBurnVectors: boolean;
  kmzIncludeContourLabels: boolean;
  kmzZoom: number;
  bakeRasters: boolean;
}

export type ParcelSourceScope = 'county' | 'state' | 'openland' | 'custom';
export type ParcelSourcePreference = 'auto' | 'state' | 'openland' | 'custom';

export interface OpenLandAuthStatus {
  configuredViaEnv: boolean;
  connected: boolean;
  via: 'env' | 'session' | 'none';
  emailHint?: string;
}

export interface OpenLandCountyHint {
  geoid: string;
  countyName: string;
  stateAbbr: string;
  parcelCount: number;
  totalAcres: number | null;
}

export interface ParcelProperties {
  parcelUid: string;
  parcelId: string;
  owner: string;
  acreage: number | null;
  acreageSource: 'attribute' | 'calculated' | null;
  siteAddress: string;
  mailingAddress: string;
  assessedValue: number | null;
  landValue: number | null;
  improvementValue: number | null;
  landUse: string;
  legalDescription: string;
  subdivision: string;
  county: string;
  state: string;
  dataSource: string;
  sourceScope: ParcelSourceScope;
  rawAttributes: Record<string, string | number | boolean>;
  [key: string]: unknown;
}

export interface ParcelFeature {
  type: 'Feature';
  properties: ParcelProperties;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

export interface ParcelQueryMeta {
  jurisdiction: string;
  countyName: string;
  countyFips: string;
  stateCode: string;
  stateName: string;
  sourceScope: ParcelSourceScope;
  sourceName: string;
  serviceUrl: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  featureCount: number;
  exceededTransferLimit: boolean;
}

export interface ParcelLayerConfig {
  enabled: boolean;
  color: string;
  opacity: number;
  showLabels: boolean;
  sourcePreference: ParcelSourcePreference;
  customServiceUrl: string;
}
