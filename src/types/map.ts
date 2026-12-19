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
  isOverlay?: boolean;
  customTemplate?: string;
}

export interface BaseOverlayLayer {
  sourceId: string;
  visible: boolean;
  opacity: number;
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
    id: 'usgs-imagery-only',
    name: 'USGS Imagery Only',
    provider: 'USGS National Map',
    description: 'Official USGS bare orthoimagery without labels or overlays',
    attribution: 'USGS The National Map',
    minZoom: 1,
    maxZoom: 16,
    format: 'jpg',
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
  {
    id: 'usgs-shaded-relief',
    name: 'USGS Shaded Relief',
    provider: 'USGS National Map',
    description: 'Fast cached USGS terrain shaded relief base map',
    attribution: 'USGS The National Map',
    minZoom: 1,
    maxZoom: 16,
    format: 'jpg',
  },
  {
    id: 'usgs-hillshade-multidirectional',
    name: 'USGS Hillshade Multidirectional',
    provider: 'USGS 3DEP Elevation',
    description: 'Bare-earth LiDAR multidirectional shaded relief from USGS 3DEP',
    attribution: 'USGS 3D Elevation Program (3DEP)',
    minZoom: 1,
    maxZoom: 18,
    format: 'jpg',
  },
  {
    id: 'usgs-hillshade-gray',
    name: 'USGS Hillshade Gray',
    provider: 'USGS 3DEP Elevation',
    description: 'Classic 315°/45° grayscale bare-earth LiDAR hillshade from USGS 3DEP',
    attribution: 'USGS 3D Elevation Program (3DEP)',
    minZoom: 1,
    maxZoom: 18,
    format: 'jpg',
  },
  {
    id: 'usgs-hillshade-tinted',
    name: 'USGS Elevation Tinted Hillshade',
    provider: 'USGS 3DEP Elevation',
    description: 'Color hypsometric elevation tint combined with 3DEP hillshade',
    attribution: 'USGS 3D Elevation Program (3DEP)',
    minZoom: 1,
    maxZoom: 18,
    format: 'jpg',
  },
  {
    id: 'usgs-slope-map',
    name: 'USGS Slope Map',
    provider: 'USGS 3DEP Elevation',
    description: 'Terrain slope steepness shading generated from 3DEP elevation',
    attribution: 'USGS 3D Elevation Program (3DEP)',
    minZoom: 1,
    maxZoom: 18,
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
];

export const BUILTIN_USGS_OVERLAYS: BaseLayerSource[] = [
  {
    id: 'usgs-transportation',
    name: 'USGS Roads & Transportation',
    provider: 'USGS National Map Overlay',
    description: 'Transparent highways, roads, trails, railroads & airports',
    attribution: 'USGS The National Map: National Transportation Dataset',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-hydro',
    name: 'USGS Hydrography',
    provider: 'USGS National Map Overlay',
    description: 'Fast cached transparent streams, rivers, lakes & wetlands',
    attribution: 'USGS The National Map: National Hydrography Dataset',
    minZoom: 1,
    maxZoom: 16,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-nhd',
    name: 'USGS NHD Detailed Hydro',
    provider: 'USGS National Map Overlay',
    description: 'High-detail dynamic NHD flowlines, springs & waterbodies',
    attribution: 'USGS National Hydrography Dataset (NHD)',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-contours',
    name: 'USGS Contours',
    provider: 'USGS National Map Overlay',
    description: 'Transparent topographic elevation contour lines & index labels',
    attribution: 'USGS The National Map: 3DEP Contours',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-geonames',
    name: 'USGS Geographic Names',
    provider: 'USGS National Map Overlay',
    description: 'Transparent place names, peaks, valleys, creeks & features (GNIS)',
    attribution: 'USGS Geographic Names Information System (GNIS)',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-govunits',
    name: 'USGS Government Boundaries',
    provider: 'USGS National Map Overlay',
    description: 'Transparent state, county, national forest & federal land boundaries',
    attribution: 'USGS National Boundaries Dataset',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-structures',
    name: 'USGS Structures',
    provider: 'USGS National Map Overlay',
    description: 'Transparent schools, cemeteries, churches, fire stations & landmarks',
    attribution: 'USGS National Structures Dataset',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-wbd',
    name: 'USGS Watershed Boundaries',
    provider: 'USGS National Map Overlay',
    description: 'Transparent HUC watershed & sub-basin hydrologic boundaries',
    attribution: 'USGS Watershed Boundary Dataset (WBD)',
    minZoom: 1,
    maxZoom: 18,
    format: 'png',
    isOverlay: true,
  },
  {
    id: 'usgs-map-indices',
    name: 'USGS Topo Quad Index',
    provider: 'USGS National Map Overlay',
    description: 'Transparent 7.5-minute 1:24,000 topographic quadrangle grid & names',
    attribution: 'USGS US Topo Map Indices',
    minZoom: 1,
    maxZoom: 16,
    format: 'png',
    isOverlay: true,
  },
];

export interface BaseMapStyleConfig {
  /** 0–100 (%) */
  grayscale: number;
  /** 0–200 (%) — 100 is original */
  saturation: number;
  /** 40–180 (%) — 100 is original */
  brightness: number;
  /** 50–200 (%) — 100 is original */
  contrast: number;
  /** 0–100 (%) */
  sepia: number;
  /** -180–180 (deg) */
  hueRotate: number;
}

export const DEFAULT_BASE_MAP_STYLE: BaseMapStyleConfig = {
  grayscale: 0,
  saturation: 100,
  brightness: 100,
  contrast: 100,
  sepia: 0,
  hueRotate: 0,
};

export interface BaseMapStylePreset {
  id: string;
  label: string;
  description: string;
  opacity: number;
  style: BaseMapStyleConfig;
}

export const BASE_MAP_STYLE_PRESETS: BaseMapStylePreset[] = [
  {
    id: 'original',
    label: 'Original',
    description: 'Default unmodified base map colors',
    opacity: 1,
    style: { ...DEFAULT_BASE_MAP_STYLE },
  },
  {
    id: 'grayscale',
    label: 'Grayscale',
    description: 'Clean black-and-white topographic background',
    opacity: 1,
    style: { grayscale: 100, saturation: 100, brightness: 102, contrast: 105, sepia: 0, hueRotate: 0 },
  },
  {
    id: 'muted',
    label: 'Muted',
    description: 'Desaturated & softly faded so vectors stand out',
    opacity: 0.85,
    style: { grayscale: 35, saturation: 55, brightness: 106, contrast: 95, sepia: 0, hueRotate: 0 },
  },
  {
    id: 'faded-bw',
    label: 'Faded B&W',
    description: 'Light gray plat background for deeds & parcels',
    opacity: 0.65,
    style: { grayscale: 100, saturation: 100, brightness: 112, contrast: 92, sepia: 0, hueRotate: 0 },
  },
  {
    id: 'crisp-bw',
    label: 'Crisp B&W',
    description: 'High-contrast monochrome for sharp contour lines',
    opacity: 1,
    style: { grayscale: 100, saturation: 100, brightness: 100, contrast: 135, sepia: 0, hueRotate: 0 },
  },
  {
    id: 'sepia',
    label: 'Sepia',
    description: 'Warm archival quadrangle paper tone',
    opacity: 1,
    style: { grayscale: 20, saturation: 85, brightness: 102, contrast: 102, sepia: 65, hueRotate: 0 },
  },
];

export function buildBaseMapCssFilter(style?: BaseMapStyleConfig | null): string {
  if (!style) return 'none';
  const parts: string[] = [];
  if (style.grayscale > 0) parts.push(`grayscale(${Math.max(0, Math.min(100, style.grayscale))}%)`);
  if (style.saturation !== 100) {
    parts.push(`saturate(${Math.max(0, Math.min(200, style.saturation))}%)`);
  }
  if (style.brightness !== 100) {
    parts.push(`brightness(${Math.max(40, Math.min(180, style.brightness))}%)`);
  }
  if (style.contrast !== 100) {
    parts.push(`contrast(${Math.max(50, Math.min(200, style.contrast))}%)`);
  }
  if (style.sepia > 0) parts.push(`sepia(${Math.max(0, Math.min(100, style.sepia))}%)`);
  if (style.hueRotate !== 0) {
    parts.push(`hue-rotate(${Math.max(-180, Math.min(180, style.hueRotate))}deg)`);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function isBaseMapStyleModified(style: BaseMapStyleConfig, opacity: number): boolean {
  return (
    Math.abs(opacity - 1) > 0.001 ||
    style.grayscale !== DEFAULT_BASE_MAP_STYLE.grayscale ||
    style.saturation !== DEFAULT_BASE_MAP_STYLE.saturation ||
    style.brightness !== DEFAULT_BASE_MAP_STYLE.brightness ||
    style.contrast !== DEFAULT_BASE_MAP_STYLE.contrast ||
    style.sepia !== DEFAULT_BASE_MAP_STYLE.sepia ||
    style.hueRotate !== DEFAULT_BASE_MAP_STYLE.hueRotate
  );
}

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
  bakeForegroundLayers?: boolean;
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
