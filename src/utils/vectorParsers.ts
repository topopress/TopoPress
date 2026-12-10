import type { GeoJsonFeature, GeoJsonFeatureCollection } from '../types/map';

function parseCoordTriples(raw: string): [number, number][] {
  return raw
    .trim()
    .split(/\s+/)
    .map((token) => {
      const parts = token.split(',').map(Number);
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        return [parts[0], parts[1]] as [number, number];
      }
      return null;
    })
    .filter((pt): pt is [number, number] => pt !== null);
}

export function parseKmlToGeoJson(xmlText: string): GeoJsonFeatureCollection {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const features: GeoJsonFeature[] = [];
  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));

  for (const pm of placemarks) {
    const name = pm.getElementsByTagName('name')[0]?.textContent?.trim() || undefined;
    const description = pm.getElementsByTagName('description')[0]?.textContent?.trim() || undefined;
    const props: Record<string, unknown> = {};
    if (name) props.name = name;
    if (description) props.description = description;

    const points = Array.from(pm.getElementsByTagName('Point'));
    for (const pt of points) {
      const coords = parseCoordTriples(pt.getElementsByTagName('coordinates')[0]?.textContent || '');
      if (coords.length > 0) {
        features.push({
          type: 'Feature',
          properties: { ...props },
          geometry: { type: 'Point', coordinates: coords[0] },
        });
      }
    }

    const lines = Array.from(pm.getElementsByTagName('LineString'));
    for (const ln of lines) {
      const coords = parseCoordTriples(ln.getElementsByTagName('coordinates')[0]?.textContent || '');
      if (coords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { ...props },
          geometry: { type: 'LineString', coordinates: coords },
        });
      }
    }

    const polys = Array.from(pm.getElementsByTagName('Polygon'));
    for (const poly of polys) {
      const outer = poly.getElementsByTagName('outerBoundaryIs')[0];
      const coords = parseCoordTriples(
        (outer ?? poly).getElementsByTagName('coordinates')[0]?.textContent || ''
      );
      if (coords.length >= 3) {
        features.push({
          type: 'Feature',
          properties: { ...props },
          geometry: { type: 'Polygon', coordinates: [coords] },
        });
      }
    }
  }

  return { type: 'FeatureCollection', features };
}

export function parseGpxToGeoJson(xmlText: string): GeoJsonFeatureCollection {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const features: GeoJsonFeature[] = [];

  for (const wpt of Array.from(doc.getElementsByTagName('wpt'))) {
    const lat = Number(wpt.getAttribute('lat'));
    const lon = Number(wpt.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const name = wpt.getElementsByTagName('name')[0]?.textContent?.trim();
    features.push({
      type: 'Feature',
      properties: name ? { name } : {},
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
  }

  for (const trk of Array.from(doc.getElementsByTagName('trk'))) {
    const name = trk.getElementsByTagName('name')[0]?.textContent?.trim();
    for (const seg of Array.from(trk.getElementsByTagName('trkseg'))) {
      const coords: [number, number][] = [];
      for (const pt of Array.from(seg.getElementsByTagName('trkpt'))) {
        const lat = Number(pt.getAttribute('lat'));
        const lon = Number(pt.getAttribute('lon'));
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          coords.push([lon, lat]);
        }
      }
      if (coords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: name ? { name } : {},
          geometry: { type: 'LineString', coordinates: coords },
        });
      }
    }
  }

  for (const rte of Array.from(doc.getElementsByTagName('rte'))) {
    const name = rte.getElementsByTagName('name')[0]?.textContent?.trim();
    const coords: [number, number][] = [];
    for (const pt of Array.from(rte.getElementsByTagName('rtept'))) {
      const lat = Number(pt.getAttribute('lat'));
      const lon = Number(pt.getAttribute('lon'));
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        coords.push([lon, lat]);
      }
    }
    if (coords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: name ? { name } : {},
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

export function parseVectorFile(filename: string, content: string): GeoJsonFeatureCollection {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.kml')) {
    return parseKmlToGeoJson(content);
  }
  if (lower.endsWith('.gpx')) {
    return parseGpxToGeoJson(content);
  }
  const parsed = JSON.parse(content);
  if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    return parsed as GeoJsonFeatureCollection;
  }
  if (parsed?.type === 'Feature' && parsed.geometry) {
    return { type: 'FeatureCollection', features: [parsed as GeoJsonFeature] };
  }
  if (parsed?.type && parsed?.coordinates) {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: parsed }],
    };
  }
  throw new Error('Unsupported vector format. Use GeoJSON (.geojson/.json), KML (.kml), or GPX (.gpx).');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function hexToKmlAbgr(hex: string, opacity = 1): string {
  const clean = hex.replace('#', '');
  const r = clean.slice(0, 2) || '1d';
  const g = clean.slice(2, 4) || '4e';
  const b = clean.slice(4, 6) || 'd8';
  const a = Math.round(Math.max(0, Math.min(1, opacity)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${a}${b}${g}${r}`;
}

export function geoJsonToKml(
  name: string,
  fc: GeoJsonFeatureCollection,
  color = '#1d4ed8',
  width = 2
): string {
  const kmlColor = hexToKmlAbgr(color, 0.95);
  const placemarks: string[] = [];

  for (const f of fc.features) {
    const props = f.properties || {};
    const label =
      props.elevation !== undefined
        ? `${props.elevation} ${props.units || 'ft'}`
        : String(props.name || 'Feature');
    const geom = f.geometry;
    if (!geom) continue;

    if (geom.type === 'Point') {
      const [lng, lat] = geom.coordinates as [number, number];
      placemarks.push(
        `<Placemark><name>${escapeXml(label)}</name><Point><coordinates>${lng},${lat},0</coordinates></Point></Placemark>`
      );
    } else if (geom.type === 'LineString') {
      const coords = (geom.coordinates as [number, number][])
        .map(([lng, lat]) => `${lng},${lat},0`)
        .join(' ');
      const lineWidth = props.isIndex ? width * 1.8 : width;
      placemarks.push(
        `<Placemark><name>${escapeXml(label)}</name><Style><LineStyle><color>${kmlColor}</color><width>${lineWidth.toFixed(1)}</width></LineStyle></Style><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`
      );
    } else if (geom.type === 'Polygon') {
      const rings = geom.coordinates as [number, number][][];
      if (rings[0]) {
        const coords = rings[0].map(([lng, lat]) => `${lng},${lat},0`).join(' ');
        placemarks.push(
          `<Placemark><name>${escapeXml(label)}</name><Style><LineStyle><color>${kmlColor}</color><width>${width}</width></LineStyle><PolyStyle><color>${hexToKmlAbgr(color, 0.2)}</color></PolyStyle></Style><Polygon><outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`
        );
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(name)}</name>
    ${placemarks.join('\n    ')}
  </Document>
</kml>`;
}
