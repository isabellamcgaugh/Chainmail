import RAPIER from "@dimforge/rapier3d-compat";
import { RingContacts, type LinkLimit, type RigidState } from "./contacts.ts";
import { add, quatIdentity, quatRotate, sub, type Quat, type Vec3 } from "./math.ts";
import type { SpecimenPlan } from "./layout.ts";
import { makeProfile } from "./shapes.ts";

/**
 * Fixed physics step. The specimen is integrated at 120 Hz.
 * Lengths inside Rapier are metres. The rest of the laboratory stays in millimetres.
 *
 * Rapier integrates gravity, damping, and the mouse pull on each rigid ring.
 * A full set of capsule colliders was too slow for a sheet of thin rings, so
 * each woven link is held by a distance limit and a tilt limit instead.
 * Rings stay rigid. This is an approximate educational model.
 */
export const FIXED_TIMESTEP = 1 / 120;
const MM_TO_M = 0.001;
const STEEL_DENSITY = 7850;

export interface PhysicsTuning {
  dt: number;
  iterations: number;
  extraIterations: number;
  pgs: number;
  linearDamping: number;
  angularDamping: number;
  frequency: number;
  allowedMm: number;
  predictionMm: number;
  softCcdMm: number;
  friction: number;
  ccd: boolean;
  ccdSubsteps: number;
  contactSkinMm: number;
  /** Extra centre distance allowed between a linked pair, in millimetres. */
  linkSlackMm: number;
}

export const DEFAULT_TUNING: PhysicsTuning = {
  dt: FIXED_TIMESTEP,
  iterations: 4,
  extraIterations: 0,
  pgs: 1,
  linearDamping: 3.2,
  angularDamping: 14,
  frequency: 0,
  allowedMm: 0.04,
  predictionMm: 0.2,
  softCcdMm: 0,
  friction: 0.5,
  ccd: false,
  ccdSubsteps: 1,
  contactSkinMm: 0,
  linkSlackMm: 5,
};

/** Caps so one step cannot spin a ring through its neighbour. */
const MAX_LINEAR_SPEED = 0.055;
const MAX_RIM_SPEED = 0.03;

/** Spring constants. Displacements are metres inside the solver. */
export const PULL_STIFFNESS = 3600;
export const PULL_DAMPING = 46;
/** Strong enough to lift a corner, and the rings that hang from it, off the floor. */
export const PULL_MAX_ACCEL = 90;

export interface Grab {
  index: number;
  /** Point on the ring, in that rigid body's local space, in millimetres. */
  localPoint: Vec3;
  /** World-space point the grab is pulled toward, in millimetres. */
  target: Vec3;
}

interface SimRing {
  body: RAPIER.RigidBody;
  anchored: boolean;
  initialPosition: Vec3;
  initialRotation: Quat;
  invMass: number;
  iix: number;
  iiy: number;
  iiz: number;
}

/**
 * One Rapier world for a single chainmail specimen.
 * Created with the specimen and destroyed when the specimen is rebuilt.
 */
export class MailWorld {
  readonly world: RAPIER.World;
  readonly plan: SpecimenPlan;
  readonly tuning: PhysicsTuning;
  private readonly rings: SimRing[] = [];
  private readonly states: RigidState[] = [];
  private readonly contacts: RingContacts;
  private readonly limits: LinkLimit[] = [];
  private readonly linked = new Set<number>();
  private readonly starts: Array<{ x: number; y: number; z: number }> = [];
  private readonly orientKeep: number;
  private readonly spinKeep: number;
  private disposed = false;

  constructor(plan: SpecimenPlan, tuning: Partial<PhysicsTuning> = {}) {
    this.plan = plan;
    // A sheet needs a little freedom to tilt as it folds. A chain stays
    // clearer when each ring keeps the angle it was woven at.
    const longChain = plan.weave !== "european-4" && plan.links.length > 2;
    this.orientKeep = plan.weave === "european-4" ? 0.96 : 0.985;
    this.spinKeep = longChain ? 0.2 : 0.22;
    const settings = { ...DEFAULT_TUNING, ...tuning };
    this.tuning = settings;

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = settings.dt;
    world.lengthUnit = 1;
    world.numSolverIterations = 1;
    this.world = world;

    const mass = Math.max(STEEL_DENSITY * plan.profile.volume * 1e-9, 1e-6);
    const radius = plan.profile.radius * MM_TO_M;
    const tube = plan.profile.wireRadius * MM_TO_M;
    const aboutAxis = mass * (radius * radius + 0.75 * tube * tube);
    const aboutDiameter = mass * (0.5 * radius * radius + 0.625 * tube * tube);
    const identity = quatIdentity();

    for (const placed of plan.rings) {
      const desc = (placed.anchored ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
        .setTranslation(placed.position.x * MM_TO_M, placed.position.y * MM_TO_M, placed.position.z * MM_TO_M)
        .setRotation(placed.rotation)
        .setLinearDamping(settings.linearDamping)
        .setAngularDamping(settings.angularDamping)
        .setCanSleep(false)
        .setAdditionalMassProperties(
          mass,
          { x: 0, y: 0, z: 0 },
          { x: aboutDiameter, y: aboutDiameter, z: aboutAxis },
          identity,
        );
      const body = world.createRigidBody(desc);
      const dynamic = !placed.anchored;
      this.rings.push({
        body,
        anchored: placed.anchored,
        initialPosition: { ...placed.position },
        initialRotation: { ...placed.rotation },
        invMass: dynamic ? 1 / mass : 0,
        iix: dynamic ? 1 / aboutDiameter : 0,
        iiy: dynamic ? 1 / aboutDiameter : 0,
        iiz: dynamic ? 1 / aboutAxis : 0,
      });
      this.states.push({
        x: 0, y: 0, z: 0,
        qx: 1, qy: 0, qz: 0, qw: 0,
        vx: 0, vy: 0, vz: 0,
        wx: 0, wy: 0, wz: 0,
        sx: 0, sy: 0, sz: 0,
        invMass: dynamic ? 1 / mass : 0,
        iix: dynamic ? 1 / aboutDiameter : 0,
        iiy: dynamic ? 1 / aboutDiameter : 0,
        iiz: dynamic ? 1 / aboutAxis : 0,
        anchored: placed.anchored,
      });
    }

    this.contacts = new RingContacts();
    const european = plan.weave === "european-4";
    // Clearance between the wires sets how far a link may open and tilt.
    // Thicker wire leaves less slack, so the same weave moves less freely.
    const slack = Math.max(0, plan.slack);
    const extra = european ? Math.min(0.35, Math.max(0.05, slack * 0.28)) : 0.16;
    const tilt = european ? Math.min(0.5, Math.max(0.22, 0.18 + slack * 0.4)) : 0.26;
    for (const [first, second] of plan.links) {
      const a = plan.rings[first].position;
      const b = plan.rings[second].position;
      const span = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const chain = plan.weave !== "european-4" && plan.links.length > 2;
      const pair = plan.weave !== "european-4" && !chain;
      const oval = plan.shape === "oval";
      const reach = european ? span + extra : span + (pair ? 0.55 : oval ? 0.05 : 0.16);
      const maxAngle = european ? tilt : pair ? 0.28 : chain ? 0.24 : oval ? 0.05 : plan.shape === "rounded-square" ? 0.14 : 0.26;
      this.limits.push({
        a: first,
        b: second,
        maxDistance: reach * MM_TO_M,
        restX: (b.x - a.x) * MM_TO_M,
        restY: (b.y - a.y) * MM_TO_M,
        restZ: (b.z - a.z) * MM_TO_M,
        maxAngle,
        minDistance: pair ? (span - 0.15) * MM_TO_M : 0,
      });
      this.linked.add(pairKey(first, second));
    }
  }

  /**
   * Grow or shrink the rings where they already are.
   * The sheet is not rebuilt and does not return to the floor.
   * Heights are measured from the floor. The patch stays centred where it sits.
   */
  scaleTo(opening: number, wire: number): { factor: number; cx: number; cz: number } {
    const profile = makeProfile("circular", opening, wire);
    const oldRadius = this.plan.profile.radius;
    const factor = oldRadius > 1e-6 ? profile.radius / oldRadius : 1;
    let cx = 0;
    let cz = 0;
    for (const ring of this.rings) {
      const position = ring.body.translation();
      cx += position.x;
      cz += position.z;
    }
    const count = this.rings.length || 1;
    cx /= count;
    cz /= count;

    if (factor !== 1) {
      for (let i = 0; i < this.rings.length; i++) {
        const ring = this.rings[i];
        const position = ring.body.translation();
        const translation = {
          x: cx + (position.x - cx) * factor,
          y: position.y * factor,
          z: cz + (position.z - cz) * factor,
        };
        const rotation = ring.body.rotation();
        const velocity = ring.body.linvel();
        const spin = ring.body.angvel();
        this.writeBody(
          ring,
          translation,
          { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
          { x: velocity.x * factor, y: velocity.y * factor, z: velocity.z * factor },
          { x: spin.x, y: spin.y, z: spin.z },
        );
        ring.initialPosition.x *= factor;
        ring.initialPosition.y *= factor;
        ring.initialPosition.z *= factor;
      }
      let ix = 0;
      let iz = 0;
      for (const ring of this.rings) {
        ix += ring.initialPosition.x;
        iz += ring.initialPosition.z;
      }
      // Initial positions were scaled about the origin. Shift them back so a
      // later reset still lays the sheet down around the same centre.
      const shiftX = ix / count;
      const shiftZ = iz / count;
      for (const ring of this.rings) {
        ring.initialPosition.x -= shiftX;
        ring.initialPosition.z -= shiftZ;
      }
      for (const limit of this.limits) {
        limit.restX *= factor;
        limit.restY *= factor;
        limit.restZ *= factor;
        limit.maxDistance *= factor;
        limit.minDistance *= factor;
      }
    }

    this.plan.opening = opening;
    this.plan.wire = wire;
    this.plan.profile = profile;
    this.plan.slack *= factor;
    return { factor, cx: cx / MM_TO_M, cz: cz / MM_TO_M };
  }

  get count(): number {
    return this.rings.length;
  }

  anchored(index: number): boolean {
    return this.rings[index]?.anchored ?? true;
  }

  mass(index: number): number {
    return this.rings[index].body.mass();
  }

  /** Pose in millimetres and a unit quaternion. */
  pose(index: number): { position: Vec3; rotation: Quat } {
    const body = this.rings[index].body;
    const position = body.translation();
    const rotation = body.rotation();
    return {
      position: { x: position.x / MM_TO_M, y: position.y / MM_TO_M, z: position.z / MM_TO_M },
      rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    };
  }

  /** Fastest free ring, in millimetres per second. */
  maxSpeed(): number {
    let max = 0;
    for (const ring of this.rings) {
      if (ring.anchored) continue;
      const velocity = ring.body.linvel();
      max = Math.max(max, Math.hypot(velocity.x, velocity.y, velocity.z) / MM_TO_M);
    }
    return max;
  }

  step(grab: Grab | null = null): void {
    for (let i = 0; i < this.rings.length; i++) {
      const p = this.rings[i].body.translation();
      const slot = this.starts[i] ?? { x: 0, y: 0, z: 0 };
      slot.x = p.x;
      slot.y = p.y;
      slot.z = p.z;
      this.starts[i] = slot;
    }
    if (grab && !this.rings[grab.index]?.anchored) this.applyPull(grab);
    this.world.step();
    this.readStates();
    this.contacts.relax(this.states, this.limits, this.tuning.dt, this.tuning.iterations);
    this.separateRings();
    this.supportFloor();
    this.writeStates();
  }

  reset(): void {
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      const translation = {
        x: ring.initialPosition.x * MM_TO_M,
        y: ring.initialPosition.y * MM_TO_M,
        z: ring.initialPosition.z * MM_TO_M,
      };
      ring.body.resetForces(false);
      ring.body.resetTorques(false);
      this.writeBody(ring, translation, ring.initialRotation, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
      const state = this.states[i];
      state.x = translation.x;
      state.y = translation.y;
      state.z = translation.z;
      state.qx = ring.initialRotation.x;
      state.qy = ring.initialRotation.y;
      state.qz = ring.initialRotation.z;
      state.qw = ring.initialRotation.w;
      state.vx = 0;
      state.vy = 0;
      state.vz = 0;
      state.wx = 0;
      state.wy = 0;
      state.wz = 0;
    }
  }

  /** Write a pose and clear Rapier's predicted motion so the next step stays there. */
  private writeBody(
    ring: SimRing,
    translation: { x: number; y: number; z: number },
    rotation: { x: number; y: number; z: number; w: number },
    linvel: { x: number; y: number; z: number },
    angvel: { x: number; y: number; z: number },
  ): void {
    ring.body.resetForces(false);
    ring.body.resetTorques(false);
    ring.body.setLinvel(linvel, true);
    ring.body.setAngvel(angvel, true);
    if (!ring.anchored) {
      ring.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      ring.body.setNextKinematicTranslation(translation);
      ring.body.setNextKinematicRotation(rotation);
    }
    ring.body.setTranslation(translation, true);
    ring.body.setRotation(rotation, true);
    if (!ring.anchored) ring.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    ring.body.setLinvel(linvel, true);
    ring.body.setAngvel(angvel, true);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.free();
  }

  private readStates(): void {
    for (let i = 0; i < this.rings.length; i++) {
      const body = this.rings[i].body;
      const state = this.states[i];
      const p = body.translation();
      const q = body.rotation();
      const v = body.linvel();
      const w = body.angvel();
      state.x = p.x;
      state.y = p.y;
      state.z = p.z;
      state.sx = p.x;
      state.sy = p.y;
      state.sz = p.z;
      state.qx = q.x;
      state.qy = q.y;
      state.qz = q.z;
      state.qw = q.w;
      state.vx = v.x;
      state.vy = v.y;
      state.vz = v.z;
      state.wx = w.x;
      state.wy = w.y;
      state.wz = w.z;
    }
  }

  /** Push rings apart when their centres occupy the same point. Linked pairs are left to the weave limits. */
  private separateRings(): void {
    const count = this.states.length;
    if (count < 2) return;
    const cell = Math.max(this.plan.profile.radius * MM_TO_M * 2.2, 0.004);
    const minDist = this.plan.profile.wireRadius * MM_TO_M * 2.2;
    const bins = new Map<number, number[]>();
    const pack = (x: number, y: number, z: number) => (x + 512) * 1_000_000 + (y + 512) * 1_000 + (z + 512);
    for (let i = 0; i < count; i++) {
      const state = this.states[i];
      const key = pack(Math.floor(state.x / cell), Math.floor(state.y / cell), Math.floor(state.z / cell));
      const list = bins.get(key);
      if (list) list.push(i);
      else bins.set(key, [i]);
    }
    for (const [key, list] of bins) {
      const ix = Math.floor(key / 1_000_000) - 512;
      const iy = Math.floor((key % 1_000_000) / 1_000) - 512;
      const iz = (key % 1_000) - 512;
      for (let dx = 0; dx <= 1; dx++) {
        for (let dy = dx === 0 ? 0 : -1; dy <= 1; dy++) {
          for (let dz = dx === 0 && dy === 0 ? 0 : -1; dz <= 1; dz++) {
            const other = bins.get(pack(ix + dx, iy + dy, iz + dz));
            if (!other) continue;
            for (const a of list) {
              for (const b of other) {
                if (b <= a) continue;
                if (this.linked.has(pairKey(a, b))) continue;
                const left = this.states[a];
                const right = this.states[b];
                let ox = right.x - left.x;
                let oy = right.y - left.y;
                let oz = right.z - left.z;
                const dist = Math.hypot(ox, oy, oz);
                if (dist >= minDist || dist < 1e-8) continue;
                const push = ((minDist - dist) * 0.5) / dist;
                ox *= push;
                oy *= push;
                oz *= push;
                if (!left.anchored) {
                  left.x -= ox;
                  left.y -= oy;
                  left.z -= oz;
                }
                if (!right.anchored) {
                  right.x += ox;
                  right.y += oy;
                  right.z += oz;
                }
              }
            }
          }
        }
      }
    }
  }

  /** Keep every wire on or above the floor at y = 0. */
  private supportFloor(): void {
    const radius = this.plan.profile.radius * MM_TO_M;
    const wire = this.plan.profile.wireRadius * MM_TO_M;
    for (const state of this.states) {
      if (state.anchored) continue;
      const quat = { x: state.qx, y: state.qy, z: state.qz, w: state.qw };
      const xAxis = quatRotate(quat, { x: 1, y: 0, z: 0 });
      const yAxis = quatRotate(quat, { x: 0, y: 1, z: 0 });
      const floor = radius * Math.hypot(xAxis.y, yAxis.y) + wire + 0.00005;
      if (state.y >= floor) continue;
      state.y = floor;
      state.vx *= 0.92;
      state.vz *= 0.92;
    }
  }

  private writeStates(): void {
    const radius = Math.max(this.plan.profile.radius * MM_TO_M, 0.001);
    const maxSpin = MAX_RIM_SPEED / radius;
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      const state = this.states[i];
      if (!ring.anchored) {
        // Keep the woven angle. The rings may swing, but they do not tumble
        // through one another: each orientation is pulled back toward the weave.
        const keep = this.orientKeep;
        const twist = 1 - keep;
        let ix = ring.initialRotation.x;
        let iy = ring.initialRotation.y;
        let iz = ring.initialRotation.z;
        let iw = ring.initialRotation.w;
        if (ix * state.qx + iy * state.qy + iz * state.qz + iw * state.qw < 0) {
          ix = -ix;
          iy = -iy;
          iz = -iz;
          iw = -iw;
        }
        state.qx = state.qx * keep + ix * twist;
        state.qy = state.qy * keep + iy * twist;
        state.qz = state.qz * keep + iz * twist;
        state.qw = state.qw * keep + iw * twist;
        const qLen = Math.hypot(state.qx, state.qy, state.qz, state.qw) || 1;
        state.qx /= qLen;
        state.qy /= qLen;
        state.qz /= qLen;
        state.qw /= qLen;
        state.wx *= this.spinKeep;
        state.wy *= this.spinKeep;
        state.wz *= this.spinKeep;
        // Rapier already applied gravity and the mouse force. Only change the
        // velocity by how far the weave and the floor then moved the ring.
        state.vx += (state.x - state.sx) / this.tuning.dt;
        state.vy += (state.y - state.sy) / this.tuning.dt;
        state.vz += (state.z - state.sz) / this.tuning.dt;
        const speed = Math.hypot(state.vx, state.vy, state.vz);
        if (speed > MAX_LINEAR_SPEED) {
          const scaleBy = MAX_LINEAR_SPEED / speed;
          state.vx *= scaleBy;
          state.vy *= scaleBy;
          state.vz *= scaleBy;
        }
        const spin = Math.hypot(state.wx, state.wy, state.wz);
        if (spin > maxSpin) {
          const scaleBy = maxSpin / spin;
          state.wx *= scaleBy;
          state.wy *= scaleBy;
          state.wz *= scaleBy;
        }
      }
      ring.body.setTranslation({ x: state.x, y: state.y, z: state.z }, true);
      ring.body.setRotation({ x: state.qx, y: state.qy, z: state.qz, w: state.qw }, true);
      ring.body.setLinvel({ x: state.vx, y: state.vy, z: state.vz }, true);
      ring.body.setAngvel({ x: state.wx, y: state.wy, z: state.wz }, true);
      ring.body.resetForces(false);
      ring.body.resetTorques(false);
    }
  }

  private applyPull(grab: Grab): void {
    const body = this.rings[grab.index].body;
    const translation = body.translation();
    const rotation = body.rotation();
    const quat = { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
    const local = {
      x: grab.localPoint.x * MM_TO_M,
      y: grab.localPoint.y * MM_TO_M,
      z: grab.localPoint.z * MM_TO_M,
    };
    const point = add({ x: translation.x, y: translation.y, z: translation.z }, quatRotate(quat, local));
    const velocity = body.velocityAtPoint(point);
    const target = {
      x: grab.target.x * MM_TO_M,
      y: grab.target.y * MM_TO_M,
      z: grab.target.z * MM_TO_M,
    };
    const delta = sub(target, point);
    const stored = this.rings[grab.index].invMass;
    const mass = stored > 0 ? 1 / stored : Math.max(body.mass(), 1e-8);
    let force = {
      x: mass * (PULL_STIFFNESS * delta.x - PULL_DAMPING * velocity.x),
      y: mass * (PULL_STIFFNESS * delta.y - PULL_DAMPING * velocity.y),
      z: mass * (PULL_STIFFNESS * delta.z - PULL_DAMPING * velocity.z),
    };
    const accel = Math.hypot(force.x, force.y, force.z) / mass;
    if (accel > PULL_MAX_ACCEL) {
      const scaleBy = PULL_MAX_ACCEL / accel;
      force = { x: force.x * scaleBy, y: force.y * scaleBy, z: force.z * scaleBy };
    }
    body.addForceAtPoint(force, point, true);
  }
}

function pairKey(a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return lo * 10_000 + hi;
}
