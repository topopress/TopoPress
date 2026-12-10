import type { NadCrsEntry } from './dxfExporter';

let cachedNadCatalog: NadCrsEntry[] | null = null;
let inflightPromise: Promise<NadCrsEntry[]> | null = null;

export function getCachedNadCatalog(): NadCrsEntry[] | null {
  return cachedNadCatalog;
}

export async function loadNadCatalog(): Promise<NadCrsEntry[]> {
  if (cachedNadCatalog) return cachedNadCatalog;
  if (!inflightPromise) {
    inflightPromise = fetch('/api/crs/nad')
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to load NAD83 / NAD27 coordinate systems.');
        const data = (await res.json()) as NadCrsEntry[];
        cachedNadCatalog = data;
        return data;
      })
      .finally(() => {
        inflightPromise = null;
      });
  }
  return inflightPromise;
}

export function getRecommendedNadSystems(
  catalog: NadCrsEntry[],
  center: { lat: number; lng: number } | null,
  limit = 8
): NadCrsEntry[] {
  if (!center || catalog.length === 0) return [];
  const { lat, lng } = center;
  const matches = catalog.filter((crs) => {
    if (!crs.bbox) return false;
    const [north, west, south, east] = crs.bbox;
    if (lat < south || lat > north) return false;
    if (west <= east) {
      if (lng < west || lng > east) return false;
    } else if (lng < west && lng > east) {
      return false;
    }
    return (
      crs.realization === 'NAD83' ||
      crs.realization === 'NAD83(2011)' ||
      crs.realization === 'NAD27'
    );
  });

  const areaOf = (c: NadCrsEntry) => {
    if (!c.bbox) return 999999;
    const w = c.bbox[1] <= c.bbox[3] ? c.bbox[3] - c.bbox[1] : 360 - c.bbox[1] + c.bbox[3];
    return Math.abs(c.bbox[0] - c.bbox[2]) * Math.abs(w);
  };

  return matches
    .filter((m) => !m.isGeographic)
    .sort((a, b) => {
      if (a.category !== b.category) {
        if (a.category === 'state-plane') return -1;
        if (b.category === 'state-plane') return 1;
      }
      return areaOf(a) - areaOf(b);
    })
    .slice(0, limit);
}
