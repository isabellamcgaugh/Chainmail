import { len, sub, vec, type Vec3 } from "./math.ts";

export type ShapeId = "circular" | "oval" | "rounded-square" | "rounded-triangle";

export const SHAPES: { id: ShapeId; label: string }[] = [
  { id: "circular", label: "Circular" },
  { id: "oval", label: "Oval" },
  { id: "rounded-square", label: "Rounded square" },
  { id: "rounded-triangle", label: "Rounded triangle" },
];

export interface RingProfile {
  shape: ShapeId;
  /** Minimum internal opening, in millimetres. A circle's inner diameter. */
  opening: number;
  /** Wire diameter, in millimetres. */
  wire: number;
  wireRadius: number;
  /** Largest distance from the local origin to the centerline. */
  radius: number;
  /** Closed centerline used for capsule colliders. The last point is not repeated. */
  collision: Vec3[];
  /** Denser closed centerline used for linking tests and the swept mesh. */
  visual: Vec3[];
  /** Approximate steel volume, mm³, from the centerline length. */
  volume: number;
}

const COLLISION_SEGMENTS = 24;
const VISUAL_SEGMENTS = 96;

export function centerlineRadius(opening: number, wire: number): number {
  return (opening + wire) / 2;
}

export function makeProfile(shape: ShapeId, opening: number, wire: number): RingProfile {
  const wireRadius = wire / 2;
  const dense = denseCenterline(shape, opening, wireRadius, 180);
  const visual = resampleClosed(dense, VISUAL_SEGMENTS);
  const collision = resampleClosed(dense, COLLISION_SEGMENTS);
  let radius = 0;
  let length = 0;
  for (let i = 0; i < visual.length; i++) {
    radius = Math.max(radius, len(visual[i]));
    length += len(sub(visual[(i + 1) % visual.length], visual[i]));
  }
  const volume = length * Math.PI * wireRadius * wireRadius;
  return { shape, opening, wire, wireRadius, radius, collision, visual, volume };
}

function denseCenterline(shape: ShapeId, opening: number, wireRadius: number, count: number): Vec3[] {
  if (shape === "circular") {
    const radius = opening / 2 + wireRadius;
    const points: Vec3[] = [];
    for (let i = 0; i < count; i++) {
      const t = (i / count) * Math.PI * 2;
      points.push(vec(radius * Math.cos(t), radius * Math.sin(t), 0));
    }
    return points;
  }

  if (shape === "oval") {
    const minor = opening / 2 + wireRadius;
    const major = opening * 0.85 + wireRadius;
    const points: Vec3[] = [];
    for (let i = 0; i < count; i++) {
      const t = (i / count) * Math.PI * 2;
      points.push(vec(major * Math.cos(t), minor * Math.sin(t), 0));
    }
    return points;
  }

  if (shape === "rounded-square") {
    const a = opening / 2 + wireRadius;
    return superellipse(a, a, 6, count);
  }

  const inradius = opening / 2 + wireRadius;
  return roundedRegularPolygon(3, inradius, inradius * 0.62, 14);
}

/** Superellipse |x/a|^n + |y/b|^n = 1, sampled uniformly in angle. */
function superellipse(a: number, b: number, n: number, count: number): Vec3[] {
  const points: Vec3[] = [];
  const exp = 2 / n;
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    points.push(
      vec(Math.sign(c) * a * Math.abs(c) ** exp, Math.sign(s) * b * Math.abs(s) ** exp, 0),
    );
  }
  return points;
}

/**
 * Closed rounded regular polygon in the local XY plane.
 * `inradius` is the distance from the center to each flat side.
 */
function roundedRegularPolygon(
  sides: number,
  inradius: number,
  cornerRadius: number,
  arcSegments: number,
): Vec3[] {
  const circum = inradius / Math.cos(Math.PI / sides);
  const verts: { x: number; y: number }[] = [];
  for (let k = 0; k < sides; k++) {
    const ang = -Math.PI / 2 + (k * 2 * Math.PI) / sides;
    verts.push({ x: circum * Math.cos(ang), y: circum * Math.sin(ang) });
  }

  const points: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const prev = verts[(i + sides - 1) % sides];
    const current = verts[i];
    const next = verts[(i + 1) % sides];
    const e1 = unit2(current.x - prev.x, current.y - prev.y);
    const e2 = unit2(next.x - current.x, next.y - current.y);
    const cosPsi = clamp1(-e1.x * e2.x + -e1.y * e2.y);
    const psi = Math.acos(cosPsi);
    const setback = cornerRadius / Math.tan(psi / 2);
    const t1 = { x: current.x - e1.x * setback, y: current.y - e1.y * setback };
    const left = { x: -e1.y, y: e1.x };
    const center = { x: t1.x + left.x * cornerRadius, y: t1.y + left.y * cornerRadius };
    const t2 = { x: current.x + e2.x * setback, y: current.y + e2.y * setback };
    const a0 = Math.atan2(t1.y - center.y, t1.x - center.x);
    const a1 = Math.atan2(t2.y - center.y, t2.x - center.x);
    let delta = a1 - a0;
    while (delta <= -Math.PI) delta += Math.PI * 2;
    while (delta > Math.PI) delta -= Math.PI * 2;
    for (let s = 0; s < arcSegments; s++) {
      const ang = a0 + delta * (s / arcSegments);
      points.push(vec(center.x + cornerRadius * Math.cos(ang), center.y + cornerRadius * Math.sin(ang), 0));
    }
  }
  return points;
}

function unit2(x: number, y: number): { x: number; y: number } {
  const l = Math.hypot(x, y);
  return { x: x / l, y: y / l };
}

function clamp1(v: number): number {
  return Math.min(1, Math.max(-1, v));
}

export function resampleClosed(points: Vec3[], count: number): Vec3[] {
  const n = points.length;
  const cumulative = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cumulative[i + 1] = cumulative[i] + len(sub(points[(i + 1) % n], points[i]));
  const total = cumulative[n];
  const out: Vec3[] = [];
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const distance = (i / count) * total;
    while (seg < n - 1 && cumulative[seg + 1] < distance) seg++;
    const span = cumulative[seg + 1] - cumulative[seg];
    const t = span > 1e-9 ? (distance - cumulative[seg]) / span : 0;
    const a = points[seg];
    const b = points[(seg + 1) % n];
    out.push(vec(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t));
  }
  return out;
}
