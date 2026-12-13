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

function collectExportAttributes(
  props: Record<string, unknown>
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const seenLower = new Set<string>();

  const pushAttr = (key: string, value: unknown) => {
    if (value === null || value === undefined || value === '') return;
    if (typeof value === 'object') return;
    const str = String(value).trim();
    if (!str) return;
    const lower = key.toLowerCase();
    if (seenLower.has(lower)) return;
    seenLower.add(lower);
    out.push([key, str]);
  };

  // Put key normalized parcel attributes first in a clean, readable order
  if (props.parcelId !== undefined) pushAttr('Parcel_ID', props.parcelId);
  if (props.owner !== undefined) pushAttr('Owner', props.owner);
  if (props.acreage !== undefined && props.acreage !== null) {
    pushAttr('Acreage', props.acreage);
  }
  if (props.siteAddress) pushAttr('Site_Address', props.siteAddress);
  if (props.mailingAddress) pushAttr('Mailing_Address', props.mailingAddress);
  if (props.assessedValue !== undefined && props.assessedValue !== null) {
    pushAttr('Assessed_Value', props.assessedValue);
  }
  if (props.landValue !== undefined && props.landValue !== null) {
    pushAttr('Land_Value', props.landValue);
  }
  if (props.improvementValue !== undefined && props.improvementValue !== null) {
    pushAttr('Improvement_Value', props.improvementValue);
  }
  if (props.landUse) pushAttr('Land_Use', props.landUse);
  if (props.subdivision) pushAttr('Subdivision', props.subdivision);
  if (props.legalDescription) pushAttr('Legal_Description', props.legalDescription);
  if (props.county) pushAttr('County', props.county);
  if (props.state) pushAttr('State', props.state);
  if (props.dataSource) pushAttr('GIS_Source', props.dataSource);

  // Include all raw GIS attributes verbatim
  const raw = props.rawAttributes;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      pushAttr(k, v);
    }
  }

  // Include any other top-level primitive properties (non-internal)
  for (const [k, v] of Object.entries(props)) {
    if (
      k === 'rawAttributes' ||
      k === 'parcelUid' ||
      k === 'acreageSource' ||
      k === 'sourceScope' ||
      k === 'parcelId' ||
      k === 'owner' ||
      k === 'acreage' ||
      k === 'siteAddress' ||
      k === 'mailingAddress' ||
      k === 'assessedValue' ||
      k === 'landValue' ||
      k === 'improvementValue' ||
      k === 'landUse' ||
      k === 'subdivision' ||
      k === 'legalDescription' ||
      k === 'county' ||
      k === 'state' ||
      k === 'dataSource'
    ) {
      continue;
    }
    pushAttr(k, v);
  }

  return out;
}

function buildKmlPolygonXml(rings: [number, number][][]): string {
  if (!rings[0] || rings[0].length < 3) return '';
  const outerCoords = rings[0].map(([lng, lat]) => `${lng},${lat},0`).join(' ');
  const innerXml = rings
    .slice(1)
    .filter((r) => r.length >= 3)
    .map(
      (r) =>
        `<innerBoundaryIs><LinearRing><coordinates>${r
          .map(([lng, lat]) => `${lng},${lat},0`)
          .join(' ')}</coordinates></LinearRing></innerBoundaryIs>`
    )
    .join('');
  return `<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${outerCoords}</coordinates></LinearRing></outerBoundaryIs>${innerXml}</Polygon>`;
}

export function buildParcelExportGeoJson(
  features: GeoJsonFeature[]
): GeoJsonFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const raw =
        props.rawAttributes && typeof props.rawAttributes === 'object'
          ? (props.rawAttributes as Record<string, unknown>)
          : {};
      const cleanProps: Record<string, unknown> = {
        ...raw,
      };
      // Include clean normalized fields alongside all raw GIS fields
      const normalizedKeys = [
        'parcelId',
        'owner',
        'acreage',
        'siteAddress',
        'mailingAddress',
        'assessedValue',
        'landValue',
        'improvementValue',
        'landUse',
        'subdivision',
        'legalDescription',
        'county',
        'state',
        'dataSource',
        'sourceScope',
      ];
      for (const k of normalizedKeys) {
        if (props[k] !== undefined && props[k] !== null && props[k] !== '') {
          cleanProps[k] = props[k];
        }
      }
      return {
        type: 'Feature',
        properties: cleanProps,
        geometry: f.geometry,
      };
    }),
  };
}

function formatKmlAttrLabel(key: string): string {
  return key.replace(/_/g, ' ').trim();
}

function buildKmlAttributeTableHtml(attrs: Array<[string, string]>): string {
  const rows = attrs
    .map(([k, v], idx) => {
      const bg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
      return `<tr style="background-color:${bg};"><td style="padding:5px 8px;border:1px solid #e2e8f0;font-weight:600;color:#334155;vertical-align:top;white-space:nowrap;">${escapeXml(
        formatKmlAttrLabel(k)
      )}</td><td style="padding:5px 8px;border:1px solid #e2e8f0;color:#0f172a;vertical-align:top;word-break:break-word;">${escapeXml(
        v
      )}</td></tr>`;
    })
    .join('');

  const html = `<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:12px;min-width:280px;max-width:480px;border:1px solid #cbd5e1;"><thead><tr style="background-color:#1e293b;color:#ffffff;"><th style="text-align:left;padding:6px 8px;border:1px solid #334155;">Attribute</th><th style="text-align:left;padding:6px 8px;border:1px solid #334155;">Value</th></tr></thead><tbody>${rows}</tbody></table>`;
  return html.replaceAll(']]>', ']]]]><![CDATA[>');
}

export function geoJsonToKml(
  name: string,
  fc: GeoJsonFeatureCollection,
  color = '#1d4ed8',
  width = 2
): string {
  const kmlColor = hexToKmlAbgr(color, 0.95);
  const polyFillColor = hexToKmlAbgr(color, 0.22);
  const placemarks: string[] = [];

  for (const f of fc.features) {
    const props = (f.properties || {}) as Record<string, unknown>;
    const label =
      props.parcelId !== undefined
        ? props.owner && props.owner !== 'Not Listed in Public GIS'
          ? `${props.parcelId} — ${props.owner}`
          : String(props.parcelId)
        : props.elevation !== undefined
        ? `${props.elevation} ${props.units || 'ft'}`
        : String(props.name || 'Feature');

    const geom = f.geometry;
    if (!geom) continue;

    const attrs = collectExportAttributes(props);
    const extendedDataXml =
      attrs.length > 0
        ? `<ExtendedData>${attrs
            .map(
              ([k, v]) =>
                `<Data name="${escapeXml(k)}"><displayName>${escapeXml(
                  formatKmlAttrLabel(k)
                )}</displayName><value>${escapeXml(v)}</value></Data>`
            )
            .join('')}</ExtendedData>`
        : '';

    const descriptionXml =
      attrs.length > 0
        ? `<description><![CDATA[${buildKmlAttributeTableHtml(attrs)}]]></description>`
        : '';

    if (geom.type === 'Point') {
      const [lng, lat] = geom.coordinates as [number, number];
      placemarks.push(
        `<Placemark><name>${escapeXml(label)}</name>${descriptionXml}${extendedDataXml}<Point><coordinates>${lng},${lat},0</coordinates></Point></Placemark>`
      );
    } else if (geom.type === 'LineString') {
      const coords = (geom.coordinates as [number, number][])
        .map(([lng, lat]) => `${lng},${lat},0`)
        .join(' ');
      const lineWidth = props.isIndex ? width * 1.8 : width;
      placemarks.push(
        `<Placemark><name>${escapeXml(label)}</name>${descriptionXml}${extendedDataXml}<Style><LineStyle><color>${kmlColor}</color><width>${lineWidth.toFixed(1)}</width></LineStyle></Style><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`
      );
    } else if (geom.type === 'MultiLineString') {
      const lines = (geom.coordinates as [number, number][][])
        .filter((ln) => ln.length >= 2)
        .map(
          (ln) =>
            `<LineString><tessellate>1</tessellate><coordinates>${ln
              .map(([lng, lat]) => `${lng},${lat},0`)
              .join(' ')}</coordinates></LineString>`
        )
        .join('');
      if (lines) {
        placemarks.push(
          `<Placemark><name>${escapeXml(label)}</name>${descriptionXml}${extendedDataXml}<Style><LineStyle><color>${kmlColor}</color><width>${width.toFixed(1)}</width></LineStyle></Style><MultiGeometry>${lines}</MultiGeometry></Placemark>`
        );
      }
    } else if (geom.type === 'Polygon') {
      const rings = geom.coordinates as [number, number][][];
      const polyXml = buildKmlPolygonXml(rings);
      if (polyXml) {
        placemarks.push(
          `<Placemark><name>${escapeXml(label)}</name>${descriptionXml}${extendedDataXml}<Style><LineStyle><color>${kmlColor}</color><width>${width.toFixed(1)}</width></LineStyle><PolyStyle><color>${polyFillColor}</color></PolyStyle></Style>${polyXml}</Placemark>`
        );
      }
    } else if (geom.type === 'MultiPolygon') {
      const polys = (geom.coordinates as [number, number][][][])
        .map((rings) => buildKmlPolygonXml(rings))
        .filter(Boolean);
      if (polys.length > 0) {
        const geomXml =
          polys.length === 1 ? polys[0] : `<MultiGeometry>${polys.join('')}</MultiGeometry>`;
        placemarks.push(
          `<Placemark><name>${escapeXml(label)}</name>${descriptionXml}${extendedDataXml}<Style><LineStyle><color>${kmlColor}</color><width>${width.toFixed(1)}</width></LineStyle><PolyStyle><color>${polyFillColor}</color></PolyStyle></Style>${geomXml}</Placemark>`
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
