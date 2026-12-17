export interface Point2D {
  x: number;
  y: number;
}

export interface DeedLabelSegmentInput {
  index: number;
  lineName: string;
  platLabel: string;
  color?: string;
  p1: Point2D;
  p2: Point2D;
}

export interface DeedLabelTractInput {
  tractId: string;
  tractName: string;
  color: string;
  showCallLabels: boolean;
  autoLeaderLabels: boolean;
  showTractLabel: boolean;
  acres: number;
  centroidPx: Point2D;
  /** Polygon ring vertices in screen/canvas pixels (for interior & edge avoidance) */
  polygonPx: Point2D[];
  segments: DeedLabelSegmentInput[];
}

export interface DeedLabelLayoutOptions {
  fontSizePx: number;
  /** 1 for standard Leaflet map pixels; print canvas scaleFactor for high-DPI print sheets */
  scaleFactor?: number;
  /** Optional exact text measurer (e.g. CanvasRenderingContext2D.measureText) */
  measureText?: (text: string, fontSizePx: number) => number;
}

export interface LeaderPointerGeometry {
  /** Arrow tip right at the line segment midpoint */
  anchorX: number;
  anchorY: number;
  /** Bend point where diagonal shaft turns into horizontal shoulder */
  elbowX: number;
  elbowY: number;
  /** End of horizontal shoulder right beside the callout label */
  landingX: number;
  landingY: number;
  /** Unit vector pointing FROM elbow TOWARD anchor (arrowhead direction) */
  arrowDirX: number;
  arrowDirY: number;
}

export interface PlacedDeedCallLabel {
  tractId: string;
  color: string;
  segmentIndex: number;
  lineName: string;
  text: string;
  mode: 'inline' | 'leader';
  /** Center point for inline labels; left or right text edge midpoint for leader callouts */
  labelX: number;
  labelY: number;
  /** Rotation angle in radians (0 for leader callouts; parallel to line for inline) */
  angleRad: number;
  align: 'center' | 'left' | 'right';
  width: number;
  height: number;
  leader?: LeaderPointerGeometry;
}

export interface PlacedDeedTractLabel {
  tractId: string;
  color: string;
  name: string;
  acreageText: string;
  x: number;
  y: number;
}

export interface DeedPlatLabelLayoutResult {
  callLabels: PlacedDeedCallLabel[];
  tractLabels: PlacedDeedTractLabel[];
}

type Obb4 = [Point2D, Point2D, Point2D, Point2D];

interface PlacedLeaderSegments {
  a1: Point2D;
  a2: Point2D;
  b1: Point2D;
  b2: Point2D;
}

function estimateMonospaceWidth(text: string, fontSizePx: number): number {
  return text.length * fontSizePx * 0.625 + fontSizePx * 0.5;
}

function createObb(
  cx: number,
  cy: number,
  width: number,
  height: number,
  angleRad: number,
  padX: number,
  padY: number
): Obb4 {
  const hw = width / 2 + padX;
  const hh = height / 2 + padY;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const ux = cos * hw;
  const uy = sin * hw;
  const vx = -sin * hh;
  const vy = cos * hh;
  return [
    { x: cx - ux - vx, y: cy - uy - vy },
    { x: cx + ux - vx, y: cy + uy - vy },
    { x: cx + ux + vx, y: cy + uy + vy },
    { x: cx - ux + vx, y: cy - uy + vy },
  ];
}

function createHorizontalObb(
  left: number,
  top: number,
  width: number,
  height: number,
  padX: number,
  padY: number
): Obb4 {
  const x0 = left - padX;
  const y0 = top - padY;
  const x1 = left + width + padX;
  const y1 = top + height + padY;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function projectPoly(poly: Obb4, ax: number, ay: number): [number, number] {
  let min = poly[0].x * ax + poly[0].y * ay;
  let max = min;
  for (let i = 1; i < 4; i++) {
    const p = poly[i].x * ax + poly[i].y * ay;
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return [min, max];
}

/**
 * Exact 2D Oriented Bounding Box intersection test via Separating Axis Theorem (SAT).
 */
function obbIntersects(a: Obb4, b: Obb4): boolean {
  const axes: Array<[number, number]> = [
    [-(a[1].y - a[0].y), a[1].x - a[0].x],
    [-(a[2].y - a[1].y), a[2].x - a[1].x],
    [-(b[1].y - b[0].y), b[1].x - b[0].x],
    [-(b[2].y - b[1].y), b[2].x - b[1].x],
  ];
  for (const [ax, ay] of axes) {
    if (ax === 0 && ay === 0) continue;
    const [aMin, aMax] = projectPoly(a, ax, ay);
    const [bMin, bMax] = projectPoly(b, ax, ay);
    if (aMax <= bMin || bMax <= aMin) {
      return false;
    }
  }
  return true;
}

function cross2(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegment(a: Point2D, b: Point2D, p: Point2D): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - 1e-6 &&
    p.x <= Math.max(a.x, b.x) + 1e-6 &&
    p.y >= Math.min(a.y, b.y) - 1e-6 &&
    p.y <= Math.max(a.y, b.y) + 1e-6
  );
}

/**
 * Exact 2D line-segment intersection test (excluding shared exact endpoints within tolerance).
 */
function segmentsIntersect(p1: Point2D, p2: Point2D, q1: Point2D, q2: Point2D): boolean {
  // Ignore touching at exact endpoints (e.g., adjacent boundary corners)
  const eps2 = 1.5 * 1.5;
  if (
    (p1.x - q1.x) ** 2 + (p1.y - q1.y) ** 2 < eps2 ||
    (p1.x - q2.x) ** 2 + (p1.y - q2.y) ** 2 < eps2 ||
    (p2.x - q1.x) ** 2 + (p2.y - q1.y) ** 2 < eps2 ||
    (p2.x - q2.x) ** 2 + (p2.y - q2.y) ** 2 < eps2
  ) {
    return false;
  }

  const d1 = cross2(q1, q2, p1);
  const d2 = cross2(q1, q2, p2);
  const d3 = cross2(p1, p2, q1);
  const d4 = cross2(p1, p2, q2);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (Math.abs(d1) < 1e-6 && onSegment(q1, q2, p1)) return true;
  if (Math.abs(d2) < 1e-6 && onSegment(q1, q2, p2)) return true;
  if (Math.abs(d3) < 1e-6 && onSegment(p1, p2, q1)) return true;
  if (Math.abs(d4) < 1e-6 && onSegment(p1, p2, q2)) return true;
  return false;
}

function pointInObb(p: Point2D, obb: Obb4): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = obb[i];
    const b = obb[(i + 1) % 4];
    const c = cross2(a, b, p);
    if (Math.abs(c) < 1e-6) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

function segmentIntersectsObb(p1: Point2D, p2: Point2D, obb: Obb4): boolean {
  if (pointInObb(p1, obb) || pointInObb(p2, obb)) return true;
  for (let i = 0; i < 4; i++) {
    if (segmentsIntersect(p1, p2, obb[i], obb[(i + 1) % 4])) return true;
  }
  return false;
}

function pointInPolygon(pt: Point2D, ring: Point2D[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function computeTractScreenSpan(tract: DeedLabelTractInput): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of tract.segments) {
    if (s.p1.x < minX) minX = s.p1.x;
    if (s.p1.y < minY) minY = s.p1.y;
    if (s.p1.x > maxX) maxX = s.p1.x;
    if (s.p1.y > maxY) maxY = s.p1.y;
    if (s.p2.x < minX) minX = s.p2.x;
    if (s.p2.y < minY) minY = s.p2.y;
    if (s.p2.x > maxX) maxX = s.p2.x;
    if (s.p2.y > maxY) maxY = s.p2.y;
  }
  if (!Number.isFinite(minX)) return 0;
  return Math.hypot(maxX - minX, maxY - minY);
}

/**
 * Computes a collision-free recorded-plat label layout across all visible deed tracts
 * at the current map or print scale.
 *
 * - Longer unobstructed lines receive parallel inline bearing & distance labels (with L1, L2... line names).
 * - Whenever a line is too short for its label at the current scale OR its inline label would overlap
 *   another label, it automatically switches to a horizontal leader/pointer callout fanned outside
 *   the tract polygon with collision and leader-crossing avoidance.
 */
export function computeDeedPlatLabelLayout(
  tracts: DeedLabelTractInput[],
  options: DeedLabelLayoutOptions
): DeedPlatLabelLayoutResult {
  const fontSize = options.fontSizePx;
  const scale = options.scaleFactor ?? 1;
  const measure = options.measureText ?? estimateMonospaceWidth;

  const placedObbs: Obb4[] = [];
  const placedLeaders: PlacedLeaderSegments[] = [];
  const callLabels: PlacedDeedCallLabel[] = [];
  const tractLabels: PlacedDeedTractLabel[] = [];

  // Collect all boundary line segments across all visible tracts for obstacle avoidance
  const allBoundaryEdges: Array<{ tractId: string; segIndex: number; p1: Point2D; p2: Point2D }> = [];
  for (const tract of tracts) {
    for (const seg of tract.segments) {
      allBoundaryEdges.push({
        tractId: tract.tractId,
        segIndex: seg.index,
        p1: seg.p1,
        p2: seg.p2,
      });
    }
  }

  // 1. Place & reserve Tract Name + Acreage centroid labels first
  for (const tract of tracts) {
    if (!tract.showTractLabel || tract.segments.length < 3) continue;
    const acreageText = `${tract.acres.toFixed(2)} Acres`;
    const titleSize = Math.max(10 * scale, fontSize + 1 * scale);
    const subSize = Math.max(9 * scale, fontSize - 0.5 * scale);
    const w = Math.max(measure(tract.tractName, titleSize), measure(acreageText, subSize));
    const h = titleSize * 1.25 + subSize * 1.25 + 2 * scale;

    tractLabels.push({
      tractId: tract.tractId,
      color: tract.color,
      name: tract.tractName,
      acreageText,
      x: tract.centroidPx.x,
      y: tract.centroidPx.y,
    });

    placedObbs.push(
      createObb(
        tract.centroidPx.x,
        tract.centroidPx.y,
        w,
        h,
        0,
        4 * scale,
        3 * scale
      )
    );
  }

  interface CandidateSegment {
    tract: DeedLabelTractInput;
    seg: DeedLabelSegmentInput;
    dx: number;
    dy: number;
    segPx: number;
    mx: number;
    my: number;
    angleRad: number;
    nx: number;
    ny: number;
    outAngleRad: number;
    textWidth: number;
    textHeight: number;
  }

  const allCandidates: CandidateSegment[] = [];
  const textHeight = fontSize * 1.32;
  const padX = 4.5 * scale;
  const padY = 3.2 * scale;
  const inlineOffset = Math.max(9.5 * scale, fontSize * 0.92);

  for (const tract of tracts) {
    if (!tract.showCallLabels || tract.segments.length === 0) continue;
    // Skip call labels only when the entire tract is smaller than a tiny speck at macro overview zoom
    const tractSpan = computeTractScreenSpan(tract);
    if (tractSpan < 22 * scale) continue;

    for (const seg of tract.segments) {
      const dx = seg.p2.x - seg.p1.x;
      const dy = seg.p2.y - seg.p1.y;
      const segPx = Math.hypot(dx, dy);
      if (segPx < 0.5) continue;

      let angleRad = Math.atan2(dy, dx);
      if (angleRad > Math.PI / 2) angleRad -= Math.PI;
      if (angleRad < -Math.PI / 2) angleRad += Math.PI;

      const mx = (seg.p1.x + seg.p2.x) / 2;
      const my = (seg.p1.y + seg.p2.y) / 2;

      // Perpendicular unit normal oriented outward from tract centroid
      let nx = -dy / segPx;
      let ny = dx / segPx;
      const outX = mx - tract.centroidPx.x;
      const outY = my - tract.centroidPx.y;
      const outLen = Math.hypot(outX, outY);
      if (tract.segments.length >= 3 && outLen > 1e-3) {
        if (nx * outX + ny * outY < 0) {
          nx = -nx;
          ny = -ny;
        }
      }

      // Preferred radial fan direction blends segment outward normal with centroid-to-midpoint direction
      let dirX = nx;
      let dirY = ny;
      if (tract.segments.length >= 3 && outLen > 4 * scale) {
        dirX = nx * 0.65 + (outX / outLen) * 0.35;
        dirY = ny * 0.65 + (outY / outLen) * 0.35;
        const dLen = Math.hypot(dirX, dirY);
        if (dLen > 1e-3) {
          dirX /= dLen;
          dirY /= dLen;
        }
      }

      const textWidth = measure(seg.platLabel, fontSize);

      allCandidates.push({
        tract,
        seg,
        dx,
        dy,
        segPx,
        mx,
        my,
        angleRad,
        nx,
        ny,
        outAngleRad: Math.atan2(dirY, dirX),
        textWidth,
        textHeight,
      });
    }
  }

  // 2. Pass 1 — Try inline rotated placement (longest segments first so major sides stay clean inline)
  const sortedForInline = [...allCandidates].sort((a, b) => b.segPx - a.segPx);
  const leaderQueue: CandidateSegment[] = [];

  for (const cand of sortedForInline) {
    const autoLeader = cand.tract.autoLeaderLabels !== false;

    if (!autoLeader) {
      // Manual / legacy inline-only mode (user disabled auto leaders)
      if (cand.segPx < 24 * scale) continue;
      const lx = cand.mx + cand.nx * inlineOffset;
      const ly = cand.my + cand.ny * inlineOffset;
      const obb = createObb(lx, ly, cand.textWidth, cand.textHeight, cand.angleRad, padX, padY);
      placedObbs.push(obb);
      callLabels.push({
        tractId: cand.tract.tractId,
        color: cand.seg.color ?? cand.tract.color,
        segmentIndex: cand.seg.index,
        lineName: cand.seg.lineName,
        text: cand.seg.platLabel,
        mode: 'inline',
        labelX: lx,
        labelY: ly,
        angleRad: cand.angleRad,
        align: 'center',
        width: cand.textWidth,
        height: cand.textHeight,
      });
      continue;
    }

    // In auto-leader mode, only place inline if the segment is comfortably long enough for the full label
    const minInlineSegPx = Math.max(cand.textWidth * 0.94, 34 * scale);
    let placedInline = false;

    if (cand.segPx >= minInlineSegPx) {
      // Try outward side first, then inward side if outward collides
      const sideMultipliers = [1, -1];
      for (const side of sideMultipliers) {
        const lx = cand.mx + cand.nx * inlineOffset * side;
        const ly = cand.my + cand.ny * inlineOffset * side;
        const obb = createObb(lx, ly, cand.textWidth, cand.textHeight, cand.angleRad, padX, padY);

        const hitsPlacedLabel = placedObbs.some((existing) => obbIntersects(obb, existing));
        if (hitsPlacedLabel) continue;

        // Also avoid crossing non-adjacent boundary lines inline
        const hitsOtherLine = allBoundaryEdges.some((edge) => {
          if (edge.tractId === cand.tract.tractId && edge.segIndex === cand.seg.index) {
            return false;
          }
          return segmentIntersectsObb(edge.p1, edge.p2, obb);
        });
        if (hitsOtherLine) continue;

        placedObbs.push(obb);
        callLabels.push({
          tractId: cand.tract.tractId,
          color: cand.seg.color ?? cand.tract.color,
          segmentIndex: cand.seg.index,
          lineName: cand.seg.lineName,
          text: cand.seg.platLabel,
          mode: 'inline',
          labelX: lx,
          labelY: ly,
          angleRad: cand.angleRad,
          align: 'center',
          width: cand.textWidth,
          height: cand.textHeight,
        });
        placedInline = true;
        break;
      }
    }

    if (!placedInline) {
      leaderQueue.push(cand);
    }
  }

  // 3. Pass 2 — Automatic leader/pointer callout placement for all overlapping or tight segments
  // Order smoothly by outward radial angle around centroid so neighboring leaders fan out without tangling
  leaderQueue.sort((a, b) => {
    if (a.tract.tractId !== b.tract.tractId) {
      return a.tract.tractId.localeCompare(b.tract.tractId);
    }
    return a.outAngleRad - b.outAngleRad;
  });

  const landingLen = 10 * scale;
  const labelGap = 4 * scale;
  const leaderBoxPadX = 6 * scale;
  const leaderBoxPadY = 3.5 * scale;
  const baseRadii = [30, 48, 68, 92, 118, 148, 182, 222, 268, 320, 380, 450];
  const angleOffsetsDeg = [
    0, 14, -14, 28, -28, 44, -44, 62, -62, 82, -82, 105, -105, 132, -132, 160, -160, 180,
  ];

  for (const cand of leaderQueue) {
    const anchor: Point2D = { x: cand.mx, y: cand.my };
    const boxW = cand.textWidth + 8 * scale;
    const boxH = cand.textHeight + 4 * scale;

    let bestScore = Infinity;
    let bestPlacement: {
      elbow: Point2D;
      landing: Point2D;
      labelX: number;
      labelY: number;
      align: 'left' | 'right';
      obb: Obb4;
    } | null = null;

    // Evaluate rings in expanding order; once we find clean non-crossing placement in a ring,
    // allow checking at most 1 further ring to see if an outside/uncrossed position beats a penalized one.
    let ringsAfterFirstValid = 0;

    for (const baseR of baseRadii) {
      const r = baseR * scale;
      let foundInThisRing = false;

      for (const degOff of angleOffsetsDeg) {
        const theta = cand.outAngleRad + (degOff * Math.PI) / 180;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const elbow: Point2D = {
          x: anchor.x + cosT * r,
          y: anchor.y + sinT * r,
        };

        const goRight = cosT >= -0.05;
        const landing: Point2D = {
          x: elbow.x + (goRight ? landingLen : -landingLen),
          y: elbow.y,
        };

        const labelX = goRight ? landing.x + labelGap : landing.x - labelGap;
        const labelY = landing.y;
        const boxLeft = goRight ? labelX : labelX - boxW;
        const boxTop = labelY - boxH / 2;
        const obb = createHorizontalObb(boxLeft, boxTop, boxW, boxH, leaderBoxPadX, leaderBoxPadY);

        // Hard constraint: NEVER overlap any already-placed label or tract title
        let collidesLabel = false;
        for (let i = 0; i < placedObbs.length; i++) {
          if (obbIntersects(obb, placedObbs[i])) {
            collidesLabel = true;
            break;
          }
        }
        if (collidesLabel) continue;

        foundInThisRing = true;

        // Soft scoring: short, outward, outside polygon, not covering lines, not crossing other leaders
        let score = baseR + Math.abs(degOff) * 0.55;

        // Penalize crossing any existing leader shaft or landing
        for (const existing of placedLeaders) {
          if (
            segmentsIntersect(anchor, elbow, existing.a1, existing.a2) ||
            segmentsIntersect(anchor, elbow, existing.b1, existing.b2) ||
            segmentsIntersect(elbow, landing, existing.a1, existing.a2) ||
            segmentsIntersect(elbow, landing, existing.b1, existing.b2)
          ) {
            score += 260;
          }
        }

        // Penalize leader shaft cutting straight across an already-placed label box
        for (let i = 0; i < placedObbs.length; i++) {
          if (segmentIntersectsObb(anchor, elbow, placedObbs[i])) {
            score += 180;
          }
        }

        // Penalize callout box sitting on top of any tract boundary line
        for (const edge of allBoundaryEdges) {
          if (segmentIntersectsObb(edge.p1, edge.p2, obb)) {
            score += 130;
            break;
          }
        }

        // Strongly prefer placing callout outside the tract polygon interior
        const boxCenter: Point2D = { x: boxLeft + boxW / 2, y: labelY };
        if (cand.tract.polygonPx.length >= 3 && pointInPolygon(boxCenter, cand.tract.polygonPx)) {
          score += 190;
        }

        if (score < bestScore) {
          bestScore = score;
          bestPlacement = {
            elbow,
            landing,
            labelX,
            labelY,
            align: goRight ? 'left' : 'right',
            obb,
          };
        }
      }

      if (bestPlacement) {
        if (foundInThisRing) ringsAfterFirstValid++;
        // Stop early once we found a clean low-penalty placement and checked one neighboring ring
        if (bestScore < 140 || ringsAfterFirstValid >= 2) {
          break;
        }
      }
    }

    // Fallback for extreme ultra-dense clusters (50+ segments in one spot): keep expanding straight outward
    if (!bestPlacement) {
      let extraR = 520 * scale;
      for (let attempt = 0; attempt < 24; attempt++) {
        const theta = cand.outAngleRad + ((attempt % 7) - 3) * 0.16;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const elbow: Point2D = { x: anchor.x + cosT * extraR, y: anchor.y + sinT * extraR };
        const goRight = cosT >= -0.05;
        const landing: Point2D = { x: elbow.x + (goRight ? landingLen : -landingLen), y: elbow.y };
        const labelX = goRight ? landing.x + labelGap : landing.x - labelGap;
        const labelY = landing.y;
        const boxLeft = goRight ? labelX : labelX - boxW;
        const boxTop = labelY - boxH / 2;
        const obb = createHorizontalObb(boxLeft, boxTop, boxW, boxH, leaderBoxPadX, leaderBoxPadY);
        if (!placedObbs.some((ex) => obbIntersects(obb, ex)) || attempt === 23) {
          bestPlacement = {
            elbow,
            landing,
            labelX,
            labelY,
            align: goRight ? 'left' : 'right',
            obb,
          };
          break;
        }
        extraR += 36 * scale;
      }
    }

    if (bestPlacement) {
      placedObbs.push(bestPlacement.obb);
      placedLeaders.push({
        a1: anchor,
        a2: bestPlacement.elbow,
        b1: bestPlacement.elbow,
        b2: bestPlacement.landing,
      });

      const dirX = anchor.x - bestPlacement.elbow.x;
      const dirY = anchor.y - bestPlacement.elbow.y;
      const dirLen = Math.hypot(dirX, dirY) || 1;

      callLabels.push({
        tractId: cand.tract.tractId,
        color: cand.seg.color ?? cand.tract.color,
        segmentIndex: cand.seg.index,
        lineName: cand.seg.lineName,
        text: cand.seg.platLabel,
        mode: 'leader',
        labelX: bestPlacement.labelX,
        labelY: bestPlacement.labelY,
        angleRad: 0,
        align: bestPlacement.align,
        width: boxW,
        height: boxH,
        leader: {
          anchorX: anchor.x,
          anchorY: anchor.y,
          elbowX: bestPlacement.elbow.x,
          elbowY: bestPlacement.elbow.y,
          landingX: bestPlacement.landing.x,
          landingY: bestPlacement.landing.y,
          arrowDirX: dirX / dirLen,
          arrowDirY: dirY / dirLen,
        },
      });
    }
  }

  return { callLabels, tractLabels };
}
