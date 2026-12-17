import {
  quatAxisAngle,
  quatIdentity,
  quatMul,
  quatRotate,
  sub,
  type Quat,
  type Vec3,
} from "./math.ts";
import { makeProfile, type RingProfile, type ShapeId } from "./shapes.ts";
import {
  centerlineClearance,
  isLinked,
  separatedBeyondContact,
  type RingPose,
} from "./link.ts";

export type WeaveId = "european-4" | "european-6" | "japanese-4" | "chain";

export const WEAVES: { id: WeaveId; label: string }[] = [
  { id: "european-4", label: "European 4-in-1" },
  { id: "european-6", label: "European 6-in-1" },
  { id: "japanese-4", label: "Japanese 4-in-1" },
  { id: "chain", label: "Simple alternating-link chain" },
];

export interface PlacedRing {
  position: Vec3;
  rotation: Quat;
  anchored: boolean;
}

export interface SpecimenPlan {
  weave: WeaveId;
  shape: ShapeId;
  opening: number;
  wire: number;
  profile: RingProfile;
  rings: PlacedRing[];
  links: Array<[number, number]>;
  slack: number;
  cols: number;
  rows: number;
  reduced: boolean;
}

const SHEET_WIDTH = 46;
const SHEET_DEPTH = 96;
const MAX_RINGS = 220;
const MAX_FILL_RINGS = 480;

const MIN_SLACK = 0.1;
const cache = new Map<string, SpecimenPlan | null>();
const patternCache = new Map<string, { profile: RingProfile; params: EuropeanParams; slack: number } | null>();

export let lastLayoutFailure = "";

export function buildSpecimen(
  weave: WeaveId,
  shape: ShapeId,
  opening: number,
  wire: number,
): SpecimenPlan | null {
  const key = `${weave}|${shape}|${opening.toFixed(2)}|${wire.toFixed(2)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const profile = makeProfile(shape, opening, wire);
  const plan = findLayout(profile, weave, shape, opening, wire);
  cache.set(key, plan);
  return plan;
}

interface Assessment {
  missing: number;
  extra: number;
  penetrated: number;
  slack: number;
  score: number;
}

function findLayout(
  profile: RingProfile,
  weave: WeaveId,
  shape: ShapeId,
  opening: number,
  wire: number,
): SpecimenPlan | null {
  if (weave === "chain") return findChain(profile, shape, opening, wire);
  if (weave === "japanese-4") return findJapanese(profile, shape, opening, wire);
  if (weave === "european-6") return findEuropean6(profile, shape, opening, wire);
  return findEuropean4(profile, shape, opening, wire);
}

function findEuropean4(
  profile: RingProfile,
  shape: ShapeId,
  opening: number,
  wire: number,
): SpecimenPlan | null {
  const tilts = [28, 32, 34.6, 38, 44, 52];
  const xMuls = [1.9, 2.15, 2.35, 2.5, 2.7, 2.95];
  const yMuls = [0.42, 0.52, 0.62, 0.74, 0.88, 1.05];
  const candidates = product(xMuls, yMuls, tilts).map(([xMul, yMul, tilt]) => ({
    xStep: profile.radius * xMul,
    yStep: profile.radius * yMul,
    tilt: (tilt * Math.PI) / 180,
    twist: 0,
    zNest: 0,
    neighbors: e4Neighbors,
    prefer:
      1000 -
      Math.abs(tilt - 34.6) * 3 -
      Math.abs(xMul - 2.5) * 18 -
      Math.abs(yMul - 0.62) * 24,
  }));
  return searchSheet(profile, shape, opening, wire, "european-4", 4, 4, 6, 5, candidates);
}

function findEuropean6(
  profile: RingProfile,
  shape: ShapeId,
  opening: number,
  wire: number,
): SpecimenPlan | null {
  const tilts = [24, 34, 46, 58];
  const xMuls = [1.05, 1.25, 1.45, 1.7];
  const yMuls = [0.32, 0.48, 0.66, 0.86];
  const nests = [0.22, 0.38, 0.55];
  const twists = [0, 16, 32];
  const candidates: EuropeanParams[] = [];
  for (const tilt of tilts) {
    for (const xMul of xMuls) {
      for (const yMul of yMuls) {
        for (const nest of nests) {
          for (const twist of twists) {
            candidates.push({
              xStep: profile.radius * xMul,
              yStep: profile.radius * yMul,
              tilt: (tilt * Math.PI) / 180,
              twist: (twist * Math.PI) / 180,
              zNest: profile.radius * nest,
              neighbors: e6Neighbors,
              prefer: 400 - Math.abs(nest - 0.38) * 40 - Math.abs(xMul - 1.3) * 10,
            });
          }
        }
      }
    }
  }
  return searchSheet(profile, shape, opening, wire, "european-6", 4, 4, 5, 4, candidates);
}

function findJapanese(
  profile: RingProfile,
  shape: ShapeId,
  opening: number,
  wire: number,
): SpecimenPlan | null {
  const spacing = [2.2, 2.35, 2.5, 2.65, 2.8];
  const lifts = [0, 0.08, 0.16];
  const angles = [78, 90, 102];
  let best: SpecimenPlan | null = null;
  let bestScore = -Infinity;
  let bestFailure = "japanese-4 produced no candidates";
  let bestFailureScore = -Infinity;
  for (const spacingMul of spacing) {
    for (const lift of lifts) {
      for (const angle of angles) {
        const params = {
          spacing: profile.radius * spacingMul,
          lift: profile.wire * lift,
          angle: (angle * Math.PI) / 180,
        };
        const rough = assessJapanese(profile, params, 3, 3, true);
        if (rough.score > bestFailureScore) {
          bestFailureScore = rough.score;
          bestFailure = `japanese-4 missing=${rough.missing} extra=${rough.extra} penetrated=${rough.penetrated} slack=${rough.slack.toFixed(3)} spacing=${params.spacing.toFixed(2)} angle=${angle}`;
        }
        if (rough.missing > 2 || rough.penetrated > 4) continue;
        const full = assessJapanese(profile, params, 5, 4, false);
        if (full.missing === 0 && full.extra === 0 && full.penetrated === 0 && full.slack >= MIN_SLACK) {
          const score = full.score + 500 - Math.abs(angle - 90);
          if (score > bestScore) {
            bestScore = score;
            best = finish(profile, shape, opening, wire, "japanese-4", full.rings, full.links, full.slack);
          }
        }
      }
    }
  }
  if (!best) lastLayoutFailure = bestFailure;
  return best;
}

function findChain(profile: RingProfile, shape: ShapeId, opening: number, wire: number): SpecimenPlan | null {
  const steps = [0.9, 1.02, 1.14, 1.26, 1.4, 1.55, 1.72];
  let best: SpecimenPlan | null = null;
  let bestScore = -Infinity;
  for (const stepMul of steps) {
    const step = profile.radius * stepMul;
    const trial = buildChain(profile, step, 8);
    const assessment = assessPoses(profile, trial.poses, trial.links, true);
    if (assessment.missing || assessment.extra || assessment.penetrated || assessment.slack < MIN_SLACK) continue;
    const full = buildChain(profile, step, 16);
    const fullAssessment = assessPoses(profile, full.poses, full.links, false);
    if (fullAssessment.missing || fullAssessment.extra || fullAssessment.penetrated || fullAssessment.slack < MIN_SLACK) {
      continue;
    }
    const score = 200 - Math.abs(fullAssessment.slack - 0.45) * 20 - Math.abs(stepMul - 1.2) * 8;
    if (score > bestScore) {
      bestScore = score;
      best = finish(profile, shape, opening, wire, "chain", full.rings, full.links, fullAssessment.slack);
    }
  }
  return best;
}

interface EuropeanParams {
  xStep: number;
  yStep: number;
  tilt: number;
  twist: number;
  zNest: number;
  neighbors: (i: number, j: number, cols: number, rows: number) => Array<[number, number]>;
  prefer: number;
}

function searchSheet(
  profile: RingProfile,
  shape: ShapeId,
  opening: number,
  wire: number,
  weave: WeaveId,
  searchCols: number,
  searchRows: number,
  fullCols: number,
  fullRows: number,
  candidates: EuropeanParams[],
): SpecimenPlan | null {
  const ranked: { params: EuropeanParams; score: number }[] = [];
  for (const params of candidates) {
    const built = buildEuropean(params, searchCols, searchRows);
    const assessment = assessPoses(profile, built.poses, built.links, true);
    ranked.push({ params, score: assessment.score + (assessment.missing === 0 && assessment.extra === 0 && assessment.penetrated === 0 ? params.prefer : 0) });
  }
  ranked.sort((a, b) => b.score - a.score);
  let bestFailure = "";
  for (const candidate of ranked.slice(0, 8)) {
    const built = buildEuropean(candidate.params, fullCols, fullRows);
    const assessment = assessPoses(profile, built.poses, built.links, false);
    bestFailure = `${weave} missing=${assessment.missing} extra=${assessment.extra} penetrated=${assessment.penetrated} slack=${assessment.slack.toFixed(3)} tilt=${((candidate.params.tilt * 180) / Math.PI).toFixed(1)} x=${candidate.params.xStep.toFixed(2)} y=${candidate.params.yStep.toFixed(2)} nest=${candidate.params.zNest.toFixed(2)} twist=${((candidate.params.twist * 180) / Math.PI).toFixed(1)}`;
    if (assessment.missing || assessment.extra || assessment.penetrated || assessment.slack < MIN_SLACK) continue;
    return finish(profile, shape, opening, wire, weave, built.rings, built.links, assessment.slack);
  }
  lastLayoutFailure = bestFailure || `${weave} produced no candidates`;
  return null;
}

function product(xs: number[], ys: number[], zs: number[]): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (const x of xs) for (const y of ys) for (const z of zs) out.push([x, y, z]);
  return out;
}

function e4Neighbors(i: number, j: number, cols: number, rows: number): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const row of [j - 1, j + 1]) {
    if (row < 0 || row >= rows) continue;
    const columns = j % 2 === 0 ? [i - 1, i] : [i, i + 1];
    for (const col of columns) {
      if (col >= 0 && col < cols) found.push([col, row]);
    }
  }
  return found;
}

function e6Neighbors(i: number, j: number, cols: number, rows: number): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const row of [j - 1, j + 1]) {
    if (row < 0 || row >= rows) continue;
    for (const col of [i - 1, i, i + 1]) {
      if (col >= 0 && col < cols) found.push([col, row]);
    }
  }
  return found;
}

function buildEuropean(params: EuropeanParams, cols: number, rows: number): { poses: RingPose[]; rings: PlacedRing[]; links: Array<[number, number]> } {
  const poses: RingPose[] = [];
  const rings: PlacedRing[] = [];
  for (let j = 0; j < rows; j++) {
    const rowSign = j % 2 === 0 ? 1 : -1;
    for (let i = 0; i < cols; i++) {
      const colSign = i % 2 === 0 ? 1 : -1;
      const rotation = quatMul(
        quatAxisAngle(1, 0, 0, rowSign * params.tilt),
        quatAxisAngle(0, 1, 0, colSign * params.twist),
      );
      const pose: RingPose = {
        position: {
          x: (i + 0.5 * (j % 2)) * params.xStep,
          y: -j * params.yStep,
          z: (i % 2) * params.zNest,
        },
        rotation,
      };
      poses.push(pose);
      rings.push({ position: pose.position, rotation, anchored: j === 0 });
    }
  }
  const links = uniqueLinks(cols, rows, params.neighbors);
  return { poses, rings, links };
}

function uniqueLinks(
  cols: number,
  rows: number,
  neighbors: (i: number, j: number, cols: number, rows: number) => Array<[number, number]>,
): Array<[number, number]> {
  const seen = new Set<string>();
  const links: Array<[number, number]> = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * cols + i;
      for (const [col, row] of neighbors(i, j, cols, rows)) {
        const b = row * cols + col;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const key = `${lo}:${hi}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push([lo, hi]);
      }
    }
  }
  return links;
}

function buildChain(profile: RingProfile, step: number, count: number): { poses: RingPose[]; rings: PlacedRing[]; links: Array<[number, number]> } {
  void profile;
  const poses: RingPose[] = [];
  const rings: PlacedRing[] = [];
  for (let i = 0; i < count; i++) {
    const rotation = i % 2 === 0 ? quatIdentity() : quatAxisAngle(0, 1, 0, Math.PI / 2);
    const pose = { position: { x: 0, y: -i * step, z: 0 }, rotation };
    poses.push(pose);
    rings.push({ position: pose.position, rotation, anchored: i === 0 });
  }
  const links: Array<[number, number]> = [];
  for (let i = 0; i < count - 1; i++) links.push([i, i + 1]);
  return { poses, rings, links };
}

interface JapaneseParams {
  spacing: number;
  lift: number;
  angle: number;
}

function assessJapanese(
  profile: RingProfile,
  params: JapaneseParams,
  cols: number,
  rows: number,
  rough: boolean,
): Assessment & { rings: PlacedRing[]; links: Array<[number, number]> } {
  const built = buildJapanese(params, cols, rows);
  const assessment = assessPoses(profile, built.poses, built.links, rough);
  return { ...assessment, rings: built.rings, links: built.links };
}

function buildJapanese(params: JapaneseParams, cols: number, rows: number): { poses: RingPose[]; rings: PlacedRing[]; links: Array<[number, number]> } {
  const poses: RingPose[] = [];
  const rings: PlacedRing[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const pose = {
        position: { x: i * params.spacing, y: -j * params.spacing, z: 0 },
        rotation: quatIdentity(),
      };
      poses.push(pose);
      rings.push({ ...pose, anchored: j === 0 });
    }
  }
  const horizontal = cols * rows;
  const rotation = quatAxisAngle(0, 1, 0, params.angle);
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const pose = {
        position: { x: (i + 0.5) * params.spacing, y: -(j + 0.5) * params.spacing, z: params.lift },
        rotation,
      };
      poses.push(pose);
      rings.push({ ...pose, anchored: false });
    }
  }
  const links: Array<[number, number]> = [];
  const vCols = cols - 1;
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const vertical = horizontal + j * vCols + i;
      const horizontals = [j * cols + i, j * cols + i + 1, (j + 1) * cols + i, (j + 1) * cols + i + 1];
      for (const horizontalIndex of horizontals) links.push([horizontalIndex, vertical]);
    }
  }
  return { poses, rings, links };
}

function assessPoses(profile: RingProfile, poses: RingPose[], links: Array<[number, number]>, rough: boolean): Assessment {
  const samples = rough ? thin(profile.collision, 12) : profile.collision;
  const curve = rough ? thin(profile.visual, 36) : profile.visual;
  const wanted = new Set(links.map(([a, b]) => `${a}:${b}`));
  let missing = 0;
  let extra = 0;
  let penetrated = 0;
  let slack = Infinity;

  const inspect = (i: number, j: number, intended: boolean) => {
    if (separatedBeyondContact(poses[i], poses[j], profile.radius, profile.wire)) {
      if (intended) missing++;
      return;
    }
    const clearance = centerlineClearance(samples, poses[i], samples, poses[j]);
    const gap = clearance - profile.wire;
    if (gap < 0.02) penetrated++;
    const linked = isLinked(profile, poses[i], poses[j], curve);
    if (intended) {
      if (!linked) missing++;
      else slack = Math.min(slack, gap);
    } else if (linked) {
      extra++;
    }
  };

  for (const [i, j] of links) inspect(i, j, true);

  if (missing < 4) {
    for (let i = 0; i < poses.length; i++) {
      for (let j = i + 1; j < poses.length; j++) {
        if (wanted.has(`${i}:${j}`)) continue;
        if (separatedBeyondContact(poses[i], poses[j], profile.radius, profile.wire)) continue;
        inspect(i, j, false);
      }
    }
  }

  if (!Number.isFinite(slack)) slack = 0;
  const valid = missing === 0 && extra === 0 && penetrated === 0 && slack >= MIN_SLACK;
  const score = valid
    ? 1000 - Math.abs(slack - 0.32) * 90
    : -120 * missing - 220 * extra - 360 * penetrated + Math.min(slack, 0.4);
  return { missing, extra, penetrated, slack, score };
}

function thin(points: Vec3[], count: number): Vec3[] {
  if (points.length <= count) return points;
  const out: Vec3[] = [];
  for (let i = 0; i < count; i++) out.push(points[Math.floor((i * points.length) / count)]);
  return out;
}

function finish(
  profile: RingProfile,
  shape: ShapeId,
  opening: number,
  wire: number,
  weave: WeaveId,
  rings: PlacedRing[],
  links: Array<[number, number]>,
  slack: number,
): SpecimenPlan {
  const centered = centerRings(rings);
  return { weave, shape, opening, wire, profile, rings: centered, links, slack, cols: 0, rows: 0, reduced: false };
}

export function buildCircularSheet(
  opening: number,
  wire: number,
  bounds?: { width: number; depth: number },
): SpecimenPlan | null {
  const sized = bounds !== undefined;
  const key = sized
    ? `sheet|${opening.toFixed(2)}|${wire.toFixed(2)}|${bounds.width.toFixed(1)}|${bounds.depth.toFixed(1)}`
    : `sheet|${opening.toFixed(2)}|${wire.toFixed(2)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const pattern = europeanPattern(opening, wire);
  if (!pattern) {
    cache.set(key, null);
    return null;
  }
  const grid = sized
    ? chooseGrid(pattern.params.xStep, pattern.params.yStep, pattern.profile.radius, bounds.width, bounds.depth, MAX_FILL_RINGS, false)
    : chooseGrid(pattern.params.xStep, pattern.params.yStep, pattern.profile.radius);
  const built = buildEuropean(pattern.params, grid.cols, grid.rows);
  const flat = seatOnFloor(built.rings, pattern.profile.radius, pattern.profile.wireRadius);
  const plan: SpecimenPlan = {
    weave: "european-4",
    shape: "circular",
    opening,
    wire,
    profile: pattern.profile,
    rings: centerHorizontally(flat),
    links: built.links,
    slack: pattern.slack,
    cols: grid.cols,
    rows: grid.rows,
    reduced: sized ? false : grid.reduced,
  };
  cache.set(key, plan);
  return plan;
}

function europeanPattern(opening: number, wire: number): { profile: RingProfile; params: EuropeanParams; slack: number } | null {
  const key = `euro|${opening.toFixed(2)}|${wire.toFixed(2)}`;
  const cached = patternCache.get(key);
  if (cached !== undefined) return cached;
  const profile = makeProfile("circular", opening, wire);
  const selected = selectEuropean4(profile);
  const pattern = selected ? { profile, params: selected.params, slack: selected.slack } : null;
  patternCache.set(key, pattern);
  return pattern;
}

function selectEuropean4(profile: RingProfile): { params: EuropeanParams; slack: number } | null {
  const candidates = europeanCandidates(profile);
  const ranked: { params: EuropeanParams; score: number }[] = [];
  for (const params of candidates) {
    const built = buildEuropean(params, 4, 4);
    const assessment = assessPoses(profile, built.poses, built.links, true);
    ranked.push({
      params,
      score: assessment.score + (assessment.missing === 0 && assessment.extra === 0 && assessment.penetrated === 0 ? params.prefer : 0),
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  let bestFailure = "";
  for (const candidate of ranked.slice(0, 8)) {
    const built = buildEuropean(candidate.params, 4, 4);
    const assessment = assessPoses(profile, built.poses, built.links, false);
    bestFailure = `european-4 missing=${assessment.missing} extra=${assessment.extra} penetrated=${assessment.penetrated} slack=${assessment.slack.toFixed(3)}`;
    if (assessment.missing || assessment.extra || assessment.penetrated || assessment.slack < MIN_SLACK) continue;
    return { params: candidate.params, slack: assessment.slack };
  }
  lastLayoutFailure = bestFailure || "european-4 produced no candidates";
  return null;
}

function europeanCandidates(profile: RingProfile): EuropeanParams[] {
  const tilts = [28, 32, 34.6, 38, 44, 52];
  const xMuls = [1.9, 2.15, 2.35, 2.5, 2.7, 2.95];
  const yMuls = [0.42, 0.52, 0.62, 0.74, 0.88, 1.05];
  return product(xMuls, yMuls, tilts).map(([xMul, yMul, tilt]) => ({
    xStep: profile.radius * xMul,
    yStep: profile.radius * yMul,
    tilt: (tilt * Math.PI) / 180,
    twist: 0,
    zNest: 0,
    neighbors: e4Neighbors,
    prefer: 1000 - Math.abs(tilt - 34.6) * 3 - Math.abs(xMul - 2.5) * 18 - Math.abs(yMul - 0.62) * 24,
  }));
}

function chooseGrid(
  xStep: number,
  yStep: number,
  radius: number,
  width = SHEET_WIDTH,
  depth = SHEET_DEPTH,
  cap = MAX_RINGS,
  fillShort = true,
): { cols: number; rows: number; reduced: boolean } {
  const across = (length: number, step: number) => Math.max(3, Math.round((length - 2 * radius) / step) + 1);
  const naturalCols = across(width, xStep);
  const naturalRows = across(depth, yStep);
  let cols = naturalCols;
  let rows = naturalRows;
  const span = (count: number, step: number) => Math.max(0, count - 1) * step;
  while (cols * rows > cap && (cols > 3 || rows > 3)) {
    if (span(cols, xStep) >= span(rows, yStep) && cols > 3) cols -= 1;
    else if (rows > 3) rows -= 1;
    else cols -= 1;
  }
  while (fillShort && span(rows, yStep) < depth * 0.9 && cols * (rows + 1) <= cap) rows += 1;
  while (fillShort && span(cols, xStep) < width * 0.9 && (cols + 1) * rows <= cap) cols += 1;
  const kept = cols * rows;
  const wanted = naturalCols * naturalRows;
  return { cols, rows, reduced: kept < wanted * 0.8 };
}

function seatOnFloor(rings: PlacedRing[], radius: number, wireRadius: number): PlacedRing[] {
  const flatTurn = quatAxisAngle(1, 0, 0, -Math.PI / 2);
  return rings.map((ring) => {
    const turned = quatMul(flatTurn, ring.rotation);
    const position = { x: ring.position.x, y: 0, z: -ring.position.y };
    const drop = radius * verticalReach(turned) + wireRadius;
    return {
      position: { x: position.x, y: drop + 0.2, z: position.z },
      rotation: turned,
      anchored: false,
    };
  });
}

function verticalReach(rotation: Quat): number {
  const xAxis = quatRotate(rotation, { x: 1, y: 0, z: 0 });
  const yAxis = quatRotate(rotation, { x: 0, y: 1, z: 0 });
  return Math.hypot(xAxis.y, yAxis.y);
}

function centerHorizontally(rings: PlacedRing[]): PlacedRing[] {
  let x = 0;
  let z = 0;
  for (const ring of rings) {
    x += ring.position.x;
    z += ring.position.z;
  }
  const n = rings.length || 1;
  const offset = { x: x / n, y: 0, z: z / n };
  return rings.map((ring) => ({ ...ring, position: sub(ring.position, offset) }));
}

function centerRings(rings: PlacedRing[]): PlacedRing[] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const ring of rings) {
    x += ring.position.x;
    y += ring.position.y;
    z += ring.position.z;
  }
  const n = rings.length || 1;
  const offset = { x: x / n, y: y / n, z: z / n };
  return rings.map((ring) => ({
    ...ring,
    position: sub(ring.position, offset),
  }));
}
