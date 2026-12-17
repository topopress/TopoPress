import JSZip from 'jszip';
import type { DeedTractData } from '../types/map';
import { computeDeedTract, DEED_UNIT_TO_FEET, formatPlatDistance } from './deedPlotter';

type CellValue = string | number | null | undefined;

interface StyledCell {
  value: CellValue;
  /** Style index referencing xl/styles.xml cellXfs */
  style?: number;
}

// Style indices defined in xl/styles.xml:
// 0 = Default body text
// 1 = Sheet Title (Bold 13pt Navy)
// 2 = Subtitle / Metadata (Italic 10pt Slate)
// 3 = Table Header (Bold 10pt White on Navy fill)
// 4 = Line Name (Bold centered monospace-friendly)
// 5 = Number 2 decimals (0.00)
// 6 = Number 4 decimals (0.0000)
// 7 = Number 6 decimals (0.000000)
// 8 = Summary / Totals Label (Bold on light gray fill, top border)
// 9 = Summary / Totals Number 2 decimals (Bold 0.00 on light gray fill, top border)
// 10 = Tie / Warning row text (Italic amber-brown on soft cream fill)
// 11 = Tie / Warning row number 2 decimals
// 12 = Summary Key label (Bold right-padded on light slate fill)

function escapeXml(raw: string): string {
  // Strip illegal XML 1.0 control characters before escaping entities
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index0: number): string {
  let n = index0 + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(
  rows: StyledCell[][],
  colWidths: number[],
  options?: { freezeHeaderRow?: number; autoFilterRange?: string; mergeCells?: string[] }
): string {
  const colsXml = colWidths
    .map(
      (w, idx) =>
        `<col min="${idx + 1}" max="${idx + 1}" width="${w.toFixed(1)}" customWidth="1"/>`
    )
    .join('');

  const rowsXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const cellXml = cells
        .map((cell, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
          const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : '';
          if (cell.value === null || cell.value === undefined || cell.value === '') {
            return styleAttr ? `<c r="${ref}"${styleAttr}/>` : '';
          }
          if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
            return `<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(
            String(cell.value)
          )}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');
      const ht = rIdx === 0 ? ' ht="22" customHeight="1"' : '';
      return `<row r="${rowNum}"${ht}>${cellXml}</row>`;
    })
    .join('');

  const sheetViewsXml = options?.freezeHeaderRow
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${options.freezeHeaderRow}" topLeftCell="A${
        options.freezeHeaderRow + 1
      }" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const autoFilterXml = options?.autoFilterRange
    ? `<autoFilter ref="${options.autoFilterRange}"/>`
    : '';

  const mergeCellsXml =
    options?.mergeCells && options.mergeCells.length > 0
      ? `<mergeCells count="${options.mergeCells.length}">${options.mergeCells
          .map((ref) => `<mergeCell ref="${ref}"/>`)
          .join('')}</mergeCells>`
      : '';

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sheetViewsXml +
    `<sheetFormatPr defaultRowHeight="18"/>` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowsXml}</sheetData>` +
    autoFilterXml +
    mergeCellsXml +
    `<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    `</worksheet>`
  );
}

function buildStylesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="3">` +
    `<numFmt numFmtId="164" formatCode="#,##0.00"/>` +
    `<numFmt numFmtId="165" formatCode="0.0000"/>` +
    `<numFmt numFmtId="166" formatCode="0.000000"/>` +
    `</numFmts>` +
    `<fonts count="6">` +
    `<font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` + // 0 default
    `<font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` + // 1 title
    `<font><i/><sz val="10"/><color rgb="FF475569"/><name val="Calibri"/></font>` + // 2 subtitle
    `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` + // 3 header
    `<font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` + // 4 bold ink
    `<font><i/><sz val="10"/><color rgb="FF92400E"/><name val="Calibri"/></font>` + // 5 tie row
    `</fonts>` +
    `<fills count="6">` +
    `<fill><patternFill patternType="none"/></fill>` + // 0
    `<fill><patternFill patternType="gray125"/></fill>` + // 1 (required by Excel)
    `<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/><bgColor indexed="64"/></patternFill></fill>` + // 2 navy header
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>` + // 3 totals/key light slate
    `<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>` + // 4 tie soft amber
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>` + // 5 subtle tint
    `</fills>` +
    `<borders count="3">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` + // 0 none
    `<border><left/><right/><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>` + // 1 light row border
    `<border><left/><right/><top style="medium"><color rgb="FF334155"/></top><bottom style="double"><color rgb="FF334155"/></bottom><diagonal/></border>` + // 2 totals border
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="13">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"><alignment vertical="center"/></xf>` + // 0 default
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1"><alignment vertical="center"/></xf>` + // 1 title
    `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1"><alignment vertical="center"/></xf>` + // 2 subtitle
    `<xf numFmtId="0" fontId="3" fillId="2" borderId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` + // 3 header
    `<xf numFmtId="0" fontId="4" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` + // 4 line name
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>` + // 5 num 2dp
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>` + // 6 num 4dp
    `<xf numFmtId="166" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>` + // 7 num 6dp
    `<xf numFmtId="0" fontId="4" fillId="3" borderId="2" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center"/></xf>` + // 8 totals text
    `<xf numFmtId="164" fontId="4" fillId="3" borderId="2" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>` + // 9 totals 2dp
    `<xf numFmtId="0" fontId="5" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center"/></xf>` + // 10 tie text
    `<xf numFmtId="164" fontId="5" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>` + // 11 tie 2dp
    `<xf numFmtId="0" fontId="4" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center"/></xf>` + // 12 summary key
    `</cellXfs>` +
    `</styleSheet>`
  );
}

/**
 * Generates an ECMA-376 Excel (.xlsx) workbook containing:
 *  - Sheet 1 ("Line Table"): Complete bearing/distance line table (L1, L2, ...),
 *    Carlson QDD.MMSS codes, US Survey Feet distances, azimuths, ΔN/ΔE, WGS84 endpoints,
 *    plat labels, notes, optional closing tie line, and totals footer.
 *  - Sheet 2 ("Tract Summary"): Area (acres & sq ft), perimeter, closure error,
 *    precision ratio, POB coordinates, rotation/declination, and deed notes.
 */
export async function buildDeedLineTableXlsx(tract: DeedTractData): Promise<Uint8Array> {
  const computed = computeDeedTract(tract);
  const precisionStr =
    computed.precisionRatio === Infinity
      ? 'Exact'
      : computed.precisionRatio
      ? `1 : ${computed.precisionRatio.toLocaleString('en-US')}`
      : 'Open';

  // --- Sheet 1: Line Table ---
  const lineRows: StyledCell[][] = [];
  lineRows.push([{ value: `${tract.name} — Deed Line Table`, style: 1 }]);
  lineRows.push([
    {
      value: `POB: ${tract.pob.lat.toFixed(6)}, ${tract.pob.lng.toFixed(6)} | Rotation: ${
        tract.rotationDeg
      }° | Area: ${
        computed.segments.length >= 3 ? `${computed.acres.toFixed(3)} Acres` : 'Open Traverse'
      } | Perimeter: ${computed.perimeterFeet.toFixed(2)} ft | Closure: ${
        computed.isClosed ? 'Closed (0.00 ft)' : `${computed.closureErrorFeet.toFixed(2)} ft`
      } (${precisionStr})`,
      style: 2,
    },
  ]);
  lineRows.push([]); // Blank spacer row

  const headerRowIdx = 4; // 1-based Excel row index for freeze & autofilter
  const headers = [
    'Line',
    'Bearing',
    'Carlson (QDD.MMSS)',
    'Distance',
    'Unit',
    'Distance (ft)',
    'Azimuth (°)',
    'Delta North (ft)',
    'Delta East (ft)',
    'Start Lat',
    'Start Lng',
    'End Lat',
    'End Lng',
    'Plat Label',
    'Notes',
  ];
  lineRows.push(headers.map((h) => ({ value: h, style: 3 })));

  for (const seg of computed.segments) {
    lineRows.push([
      { value: seg.lineName, style: 4 },
      { value: seg.parsedBearing.formatted, style: 0 },
      { value: seg.parsedBearing.qddmmss, style: 0 },
      { value: Math.round(seg.call.distance * 1000) / 1000, style: 5 },
      { value: seg.distanceUnit, style: 0 },
      { value: Math.round(seg.distanceFeet * 100) / 100, style: 5 },
      { value: Math.round(seg.effectiveAzimuthDeg * 10000) / 10000, style: 6 },
      { value: Math.round(seg.deltaNorthFt * 100) / 100, style: 5 },
      { value: Math.round(seg.deltaEastFt * 100) / 100, style: 5 },
      { value: Math.round(seg.startLatLng.lat * 1e6) / 1e6, style: 7 },
      { value: Math.round(seg.startLatLng.lng * 1e6) / 1e6, style: 7 },
      { value: Math.round(seg.endLatLng.lat * 1e6) / 1e6, style: 7 },
      { value: Math.round(seg.endLatLng.lng * 1e6) / 1e6, style: 7 },
      { value: seg.platLabel, style: 0 },
      { value: seg.call.note ?? '', style: 0 },
    ]);
  }

  // Optional Closing Tie row when traverse has misclosure
  if (computed.segments.length >= 2 && !computed.isClosed && computed.closingBearing) {
    const lastV = computed.verticesLatLng[computed.verticesLatLng.length - 1];
    const tieDistInUnit =
      Math.round((computed.closureErrorFeet / DEED_UNIT_TO_FEET[tract.distanceUnit]) * 100) / 100;
    const tieAz =
      ((computed.closingBearing.azimuthDeg + (tract.rotationDeg || 0)) % 360 + 360) % 360;
    const tieLabel = `TIE  ${computed.closingBearing.formatted}  ${formatPlatDistance(
      tieDistInUnit,
      tract.distanceUnit
    )}`;
    lineRows.push([
      { value: 'TIE', style: 10 },
      { value: computed.closingBearing.formatted, style: 10 },
      { value: computed.closingBearing.qddmmss, style: 10 },
      { value: tieDistInUnit, style: 11 },
      { value: tract.distanceUnit, style: 10 },
      { value: Math.round(computed.closureErrorFeet * 100) / 100, style: 11 },
      { value: Math.round(tieAz * 10000) / 10000, style: 11 },
      { value: Math.round(computed.closureDeltaNorthFt * 100) / 100, style: 11 },
      { value: Math.round(computed.closureDeltaEastFt * 100) / 100, style: 11 },
      { value: Math.round(lastV.lat * 1e6) / 1e6, style: 10 },
      { value: Math.round(lastV.lng * 1e6) / 1e6, style: 10 },
      { value: Math.round(tract.pob.lat * 1e6) / 1e6, style: 10 },
      { value: Math.round(tract.pob.lng * 1e6) / 1e6, style: 10 },
      { value: tieLabel, style: 10 },
      { value: 'Computed closing tie back to POB', style: 10 },
    ]);
  }

  const lastDataRowIdx = lineRows.length;

  // Totals Footer Row
  const sumDeltaN = computed.segments.reduce((acc, s) => acc + s.deltaNorthFt, 0);
  const sumDeltaE = computed.segments.reduce((acc, s) => acc + s.deltaEastFt, 0);
  lineRows.push([
    { value: 'TOTAL', style: 8 },
    { value: `${computed.segments.length} Calls`, style: 8 },
    { value: '', style: 8 },
    { value: '', style: 8 },
    { value: 'ft', style: 8 },
    { value: Math.round(computed.perimeterFeet * 100) / 100, style: 9 },
    { value: '', style: 8 },
    { value: Math.round(sumDeltaN * 100) / 100, style: 9 },
    { value: Math.round(sumDeltaE * 100) / 100, style: 9 },
    { value: '', style: 8 },
    { value: '', style: 8 },
    { value: '', style: 8 },
    { value: '', style: 8 },
    {
      value:
        computed.segments.length >= 3
          ? `Area: ${computed.acres.toFixed(3)} ac (${Math.round(computed.areaSqFeet).toLocaleString(
              'en-US'
            )} sq ft)`
          : 'Open Traverse',
      style: 8,
    },
    { value: `Precision: ${precisionStr}`, style: 8 },
  ]);

  const sheet1Xml = buildWorksheetXml(
    lineRows,
    [9, 18, 18, 12, 8, 14, 13, 15, 15, 13, 13, 13, 13, 30, 26],
    {
      freezeHeaderRow: headerRowIdx,
      autoFilterRange: `A${headerRowIdx}:O${Math.max(headerRowIdx, lastDataRowIdx)}`,
      mergeCells: ['A1:O1', 'A2:O2'],
    }
  );

  // --- Sheet 2: Tract Summary ---
  const summaryRows: StyledCell[][] = [
    [{ value: `${tract.name} — Traverse & Closure Summary`, style: 1 }],
    [],
    [
      { value: 'Property', style: 3 },
      { value: 'Value', style: 3 },
      { value: 'Units / Notes', style: 3 },
    ],
    [{ value: 'Tract Name', style: 12 }, { value: tract.name, style: 0 }, { value: '', style: 0 }],
    [
      { value: 'Total Calls', style: 12 },
      { value: computed.segments.length, style: 0 },
      { value: 'courses', style: 0 },
    ],
    [
      { value: 'Computed Area (Acres)', style: 12 },
      {
        value: computed.segments.length >= 3 ? Math.round(computed.acres * 10000) / 10000 : 'N/A',
        style: computed.segments.length >= 3 ? 6 : 0,
      },
      { value: 'acres (43,560 sq ft / ac)', style: 0 },
    ],
    [
      { value: 'Computed Area (Sq. Ft.)', style: 12 },
      {
        value: computed.segments.length >= 3 ? Math.round(computed.areaSqFeet * 100) / 100 : 'N/A',
        style: computed.segments.length >= 3 ? 5 : 0,
      },
      { value: 'US Survey sq ft', style: 0 },
    ],
    [
      { value: 'Total Perimeter', style: 12 },
      { value: Math.round(computed.perimeterFeet * 100) / 100, style: 5 },
      { value: 'US Survey ft', style: 0 },
    ],
    [
      { value: 'Linear Closure Error', style: 12 },
      { value: Math.round(computed.closureErrorFeet * 1000) / 1000, style: 5 },
      { value: computed.isClosed ? 'Closed' : 'ft (misclosure)', style: 0 },
    ],
    [
      { value: 'Closure Delta North', style: 12 },
      { value: Math.round(computed.closureDeltaNorthFt * 1000) / 1000, style: 5 },
      { value: 'ft', style: 0 },
    ],
    [
      { value: 'Closure Delta East', style: 12 },
      { value: Math.round(computed.closureDeltaEastFt * 1000) / 1000, style: 5 },
      { value: 'ft', style: 0 },
    ],
    [
      { value: 'Closing Bearing to POB', style: 12 },
      { value: computed.closingBearing ? computed.closingBearing.formatted : 'Exact Closure', style: 0 },
      { value: computed.closingBearing ? `Carlson ${computed.closingBearing.qddmmss}` : '', style: 0 },
    ],
    [
      { value: 'Closure Precision Ratio', style: 12 },
      { value: precisionStr, style: 0 },
      { value: 'Perimeter / Linear Error', style: 0 },
    ],
    [
      { value: 'POB Latitude (WGS84)', style: 12 },
      { value: Math.round(tract.pob.lat * 1e6) / 1e6, style: 7 },
      { value: 'decimal degrees', style: 0 },
    ],
    [
      { value: 'POB Longitude (WGS84)', style: 12 },
      { value: Math.round(tract.pob.lng * 1e6) / 1e6, style: 7 },
      { value: 'decimal degrees', style: 0 },
    ],
    [
      { value: 'Default Distance Unit', style: 12 },
      { value: tract.distanceUnit, style: 0 },
      { value: '1 pole = 16.5 ft; 1 chain = 66 ft', style: 0 },
    ],
    [
      { value: 'Rotation / Declination', style: 12 },
      { value: tract.rotationDeg, style: 5 },
      { value: 'degrees clockwise from North', style: 0 },
    ],
    [
      { value: 'Tract Notes', style: 12 },
      { value: tract.notes ?? '', style: 0 },
      { value: '', style: 0 },
    ],
  ];

  const sheet2Xml = buildWorksheetXml(summaryRows, [28, 24, 30], {
    mergeCells: ['A1:C1'],
  });

  // --- Assemble OOXML Package ---
  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
  );

  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      `<sheet name="Line Table" sheetId="1" r:id="rId1"/>` +
      `<sheet name="Tract Summary" sheetId="2" r:id="rId2"/>` +
      `</sheets>` +
      `</workbook>`
  );

  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`
  );

  zip.file('xl/styles.xml', buildStylesXml());
  zip.file('xl/worksheets/sheet1.xml', sheet1Xml);
  zip.file('xl/worksheets/sheet2.xml', sheet2Xml);

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export function buildDeedExcelBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
