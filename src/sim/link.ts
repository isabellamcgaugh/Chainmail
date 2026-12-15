import {
  add,
  dot,
  len,
  quatRotate,
  segmentSegmentDistance,
  sub,
  type Quat,
  type Vec3,
} from "./math.ts";
import type { RingProfile } from "./shapes.ts";

export interface RingPose {
  position: Vec3;
  rotation: Quat;
}

export interface LinkReport {
  linked: boolean;
  crossings: number;
  /** Minimum distance between the two centerlines, in millimetres. */
  clearance: number;
}

export function worldPoint(pose: RingPose, local: Vec3): Vec3 {
  return add(pose.position, quatRotate(pose.rotation, local));
}

export function worldPoints(pose: RingPose, local: Vec3[]): Vec3[] {
  return local.map((point) => worldPoint(pose, point));
}

/**
 * Plane-crossing test. A closed centerline links a planar ring when it passes
 * through that ring's interior an odd number of times.
 */
export function isLinked(profile: RingProfile, a: RingPose, b: RingPose, samples = profile.visual): boolean {
  return countCrossings(profile, a, b, samples) % 2 === 1;
}

export function linkReport(profile: RingProfile, a: RingPose, b: RingPose, samples = profile.visual): LinkReport {
  const crossings = countCrossings(profile, a, b, samples);
  return {
    linked: crossings % 2 === 1,
    crossings,
    clearance: centerlineClearance(profile.collision, a, profile.collision, b),
  };
}

function countCrossings(profile: RingProfile, a: RingPose, b: RingPose, samples: Vec3[]): number {
  const center = a.position;
  const normal = quatRotate(a.rotation, { x: 0, y: 0, z: 1 });
  const axisX = quatRotate(a.rotation, { x: 1, y: 0, z: 0 });
  const axisY = quatRotate(a.rotation, { x: 0, y: 1, z: 0 });
  const polygon = profile.visual.map((point) => {
    const world = worldPoint(a, point);
    const delta = sub(world, center);
    return { u: dot(delta, axisX), v: dot(delta, axisY) };
  });

  const curve = worldPoints(b, samples);
  let crossings = 0;
  for (let i = 0; i < curve.length; i++) {
    const p0 = curve[i];
    const p1 = curve[(i + 1) % curve.length];
    const d0 = dot(sub(p0, center), normal);
    const d1 = dot(sub(p1, center), normal);
    if (d0 === 0 || d1 === 0 || d0 * d1 > 0) continue;
    const t = d0 / (d0 - d1);
    const hit = {
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      z: p0.z + (p1.z - p0.z) * t,
    };
    const delta = sub(hit, center);
    if (pointInPolygon(dot(delta, axisX), dot(delta, axisY), polygon)) crossings++;
  }

  return crossings;
}

export function centerlineClearance(aLocal: Vec3[], a: RingPose, bLocal: Vec3[], b: RingPose): number {
  const aw = worldPoints(a, aLocal);
  const bw = worldPoints(b, bLocal);
  let min = Infinity;
  for (let i = 0; i < aw.length; i++) {
    const a0 = aw[i];
    const a1 = aw[(i + 1) % aw.length];
    for (let j = 0; j < bw.length; j++) {
      const distance = segmentSegmentDistance(a0, a1, bw[j], bw[(j + 1) % bw.length]);
      if (distance < min) min = distance;
    }
  }
  return min;
}

function pointInPolygon(u: number, v: number, polygon: { u: number; v: number }[]): boolean {
  let winding = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a.v <= v) {
      if (b.v > v && isLeft(a, b, u, v) > 0) winding++;
    } else if (b.v <= v && isLeft(a, b, u, v) < 0) {
      winding--;
    }
  }
  return winding !== 0;
}

function isLeft(a: { u: number; v: number }, b: { u: number; v: number }, u: number, v: number): number {
  return (b.u - a.u) * (v - a.v) - (u - a.u) * (b.v - a.v);
}

export function posesMayTouch(a: RingPose, b: RingPose, radius: number, wire: number): boolean {
  const dx = a.position.x - b.position.x;
  const dy = a.position.y - b.position.y;
  const dz = a.position.z - b.position.z;
  const reach = radius * 2 + wire + 0.2;
  return dx * dx + dy * dy + dz * dz <= reach * reach;
}

export function separatedBeyondContact(a: RingPose, b: RingPose, radius: number, wire: number): boolean {
  const distance = len(sub(a.position, b.position));
  return distance - radius - radius > wire + 0.25;
}
