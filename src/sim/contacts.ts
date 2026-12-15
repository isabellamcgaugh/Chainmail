import { quatNormalize, type Quat } from "./math.ts";

/**
 * Link constraints for rigid rings.
 *
 * Each ring is a Rapier rigid body with its own mass and inertia. Rapier's
 * capsule pipeline could not run a sheet of thin rings in real time, so the
 * woven connections are held here: each link has a maximum centre distance
 * and a limit on how far that direction may tilt. Rings stay rigid. This is
 * an approximate educational model, not a certified contact solver.
 */
export interface RigidState {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  sx: number;
  sy: number;
  sz: number;
  invMass: number;
  iix: number;
  iiy: number;
  iiz: number;
  anchored: boolean;
}

export interface LinkLimit {
  a: number;
  b: number;
  maxDistance: number;
  /** Woven offset from A to B, in metres. The link may tilt away from this, but not freely. */
  restX: number;
  restY: number;
  restZ: number;
  maxAngle: number;
  /** Centres may not collapse closer than this. Zero disables the floor. */
  minDistance: number;
}

const SLOP = 0.00004;
const POSITION_FRACTION = 0.7;
const FRICTION = 0.5;

export class RingContacts {
  relax(states: RigidState[], links: LinkLimit[], dt: number, iterations: number): void {
    for (let iteration = 0; iteration < iterations; iteration++) {
      for (const link of links) this.solveLimit(states[link.a], states[link.b], link.maxDistance, dt);
    }
    for (let pass = 0; pass < 24; pass++) this.projectLimits(states, links);
  }


  private limitAngle(a: RigidState, b: RigidState, link: LinkLimit): void {
    const rx = link.restX;
    const ry = link.restY;
    const rz = link.restZ;
    const rlen = Math.hypot(rx, ry, rz);
    let cx = b.x - a.x;
    let cy = b.y - a.y;
    let cz = b.z - a.z;
    const clen = Math.hypot(cx, cy, cz);
    if (rlen < 1e-8 || clen < 1e-8) return;
    const dot = Math.min(1, Math.max(-1, (rx * cx + ry * cy + rz * cz) / (rlen * clen)));
    const angle = Math.acos(dot);
    if (angle <= link.maxAngle || angle < 1e-4) return;
    const t = link.maxAngle / angle;
    const s = Math.sin(angle);
    const w0 = Math.sin((1 - t) * angle) / s;
    const w1 = Math.sin(t * angle) / s;
    const dx = (rx / rlen) * w0 + (cx / clen) * w1;
    const dy = (ry / rlen) * w0 + (cy / clen) * w1;
    const dz = (rz / rlen) * w0 + (cz / clen) * w1;
    const dlen = Math.hypot(dx, dy, dz) || 1;
    const newLen = Math.min(clen, link.maxDistance);
    const targetX = a.x + (dx / dlen) * newLen;
    const targetY = a.y + (dy / dlen) * newLen;
    const targetZ = a.z + (dz / dlen) * newLen;
    const shiftX = targetX - b.x;
    const shiftY = targetY - b.y;
    const shiftZ = targetZ - b.z;
    const w = a.invMass + b.invMass;
    if (w < 1e-12) return;
    const shareB = b.anchored ? 0 : b.invMass / w;
    const shareA = a.anchored ? 0 : a.invMass / w;
    const share = shareA + shareB || 1;
    if (!b.anchored) {
      b.x += (shiftX * shareB) / share;
      b.y += (shiftY * shareB) / share;
      b.z += (shiftZ * shareB) / share;
    }
    if (!a.anchored) {
      a.x -= (shiftX * shareA) / share;
      a.y -= (shiftY * shareA) / share;
      a.z -= (shiftZ * shareA) / share;
    }
  }

  /** Hard cap so a missed impulse cannot walk a ring out of its link. */
  private projectLimits(states: RigidState[], links: LinkLimit[]): void {
    for (const link of links) {
      const a = states[link.a];
      const b = states[link.b];
      this.limitAngle(a, b, link);
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dz = b.z - a.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-8) continue;
      let scale = 1;
      if (dist > link.maxDistance) scale = link.maxDistance / dist;
      else if (link.minDistance > 0 && dist < link.minDistance) scale = link.minDistance / dist;
      else continue;
      const w = a.invMass + b.invMass;
      if (w < 1e-12) continue;
      const targetX = a.x + dx * scale;
      const targetY = a.y + dy * scale;
      const targetZ = a.z + dz * scale;
      const shiftX = targetX - b.x;
      const shiftY = targetY - b.y;
      const shiftZ = targetZ - b.z;
      const shareB = b.anchored ? 0 : b.invMass / w;
      const shareA = a.anchored ? 0 : a.invMass / w;
      const share = shareA + shareB || 1;
      if (!b.anchored) {
        b.x += (shiftX * shareB) / share;
        b.y += (shiftY * shareB) / share;
        b.z += (shiftZ * shareB) / share;
      }
      if (!a.anchored) {
        a.x -= (shiftX * shareA) / share;
        a.y -= (shiftY * shareA) / share;
        a.z -= (shiftZ * shareA) / share;
      }
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;
      const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
      if (rel > 0) {
        const j = rel / w;
        if (!a.anchored) {
          a.vx += nx * j * a.invMass;
          a.vy += ny * j * a.invMass;
          a.vz += nz * j * a.invMass;
        }
        if (!b.anchored) {
          b.vx -= nx * j * b.invMass;
          b.vy -= ny * j * b.invMass;
          b.vz -= nz * j * b.invMass;
        }
      }
    }
  }


  private solveLimit(a: RigidState, b: RigidState, maxDistance: number, dt: number): void {
    let nx = b.x - a.x;
    let ny = b.y - a.y;
    let nz = b.z - a.z;
    const dist = Math.hypot(nx, ny, nz);
    const depth = dist - maxDistance;
    if (depth <= SLOP || dist < 1e-8) return;
    nx /= dist;
    ny /= dist;
    nz /= dist;
    this.applyImpulse(a, b, a.x, a.y, a.z, b.x, b.y, b.z, nx, ny, nz, depth, dt, true);
  }

  private applyImpulse(
    a: RigidState,
    b: RigidState,
    pax: number,
    pay: number,
    paz: number,
    pbx: number,
    pby: number,
    pbz: number,
    nx: number,
    ny: number,
    nz: number,
    depth: number,
    dt: number,
    tension: boolean,
  ): void {
    const rax = pax - a.x;
    const ray = pay - a.y;
    const raz = paz - a.z;
    const rbx = pbx - b.x;
    const rby = pby - b.y;
    const rbz = pbz - b.z;
    const vax = a.vx + (a.wy * raz - a.wz * ray);
    const vay = a.vy + (a.wz * rax - a.wx * raz);
    const vaz = a.vz + (a.wx * ray - a.wy * rax);
    const vbx = b.vx + (b.wy * rbz - b.wz * rby);
    const vby = b.vy + (b.wz * rbx - b.wx * rbz);
    const vbz = b.vz + (b.wx * rby - b.wy * rbx);
    const relN = (vbx - vax) * nx + (vby - vay) * ny + (vbz - vaz) * nz;
    const raXn = cross(rax, ray, raz, nx, ny, nz);
    const rbXn = cross(rbx, rby, rbz, nx, ny, nz);
    const ia = invInertia(a, raXn[0], raXn[1], raXn[2]);
    const ib = invInertia(b, rbXn[0], rbXn[1], rbXn[2]);
    const ang =
      raXn[0] * ia[0] + raXn[1] * ia[1] + raXn[2] * ia[2] +
      rbXn[0] * ib[0] + rbXn[1] * ib[1] + rbXn[2] * ib[2];
    const w = a.invMass + b.invMass + ang;
    if (w < 1e-12) return;

    // Cancel velocity into the constraint. Position correction removes the overlap,
    // so the impulse does not add a separating speed of its own.
    let j = 0;
    if (tension) {
      if (relN > 0) j = relN / w;
    } else if (relN < 0) {
      j = -relN / w;
    }
    void dt;
    if (j > 0) {
      const sign = tension ? -1 : 1;
      const jx = sign * j * nx;
      const jy = sign * j * ny;
      const jz = sign * j * nz;
      addImpulse(a, -jx, -jy, -jz, rax, ray, raz);
      addImpulse(b, jx, jy, jz, rbx, rby, rbz);
      if (!tension) this.addFriction(a, b, rax, ray, raz, rbx, rby, rbz, nx, ny, nz, j, w);
    }

    if (depth > SLOP) {
      const corr = (POSITION_FRACTION * Math.min(depth, 0.0015)) / w;
      const sign = tension ? -1 : 1;
      const cx = sign * corr * nx;
      const cy = sign * corr * ny;
      const cz = sign * corr * nz;
      move(a, -cx, -cy, -cz, rax, ray, raz, true);
      move(b, cx, cy, cz, rbx, rby, rbz, true);
    }
  }

  private addFriction(
    a: RigidState,
    b: RigidState,
    rax: number,
    ray: number,
    raz: number,
    rbx: number,
    rby: number,
    rbz: number,
    nx: number,
    ny: number,
    nz: number,
    normalImpulse: number,
    w: number,
  ): void {
    const vax = a.vx + (a.wy * raz - a.wz * ray);
    const vay = a.vy + (a.wz * rax - a.wx * raz);
    const vaz = a.vz + (a.wx * ray - a.wy * rax);
    const vbx = b.vx + (b.wy * rbz - b.wz * rby);
    const vby = b.vy + (b.wz * rbx - b.wx * rbz);
    const vbz = b.vz + (b.wx * rby - b.wy * rbx);
    let tx = vbx - vax;
    let ty = vby - vay;
    let tz = vbz - vaz;
    const normalSpeed = tx * nx + ty * ny + tz * nz;
    tx -= normalSpeed * nx;
    ty -= normalSpeed * ny;
    tz -= normalSpeed * nz;
    const speed = Math.hypot(tx, ty, tz);
    if (speed < 1e-6) return;
    tx /= speed;
    ty /= speed;
    tz /= speed;
    let jt = speed / w;
    const max = FRICTION * normalImpulse;
    if (jt > max) jt = max;
    addImpulse(a, tx * jt, ty * jt, tz * jt, rax, ray, raz);
    addImpulse(b, -tx * jt, -ty * jt, -tz * jt, rbx, rby, rbz);
  }
}

function cross(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function invInertia(state: RigidState, x: number, y: number, z: number): [number, number, number] {
  if (state.anchored) return [0, 0, 0];
  const { qx, qy, qz, qw } = state;
  const tx = 2 * (-qy * z + qz * y);
  const ty = 2 * (-qz * x + qx * z);
  const tz = 2 * (-qx * y + qy * x);
  const lx = x + qw * tx + (-qy * tz + qz * ty);
  const ly = y + qw * ty + (-qz * tx + qx * tz);
  const lz = z + qw * tz + (-qx * ty + qy * tx);
  const ix = state.iix * lx;
  const iy = state.iiy * ly;
  const iz = state.iiz * lz;
  const ux = 2 * (qy * iz - qz * iy);
  const uy = 2 * (qz * ix - qx * iz);
  const uz = 2 * (qx * iy - qy * ix);
  return [
    ix + qw * ux + (qy * uz - qz * uy),
    iy + qw * uy + (qz * ux - qx * uz),
    iz + qw * uz + (qx * uy - qy * ux),
  ];
}

function addImpulse(
  state: RigidState,
  ix: number,
  iy: number,
  iz: number,
  rx: number,
  ry: number,
  rz: number,
): void {
  if (state.anchored) return;
  state.vx += ix * state.invMass;
  state.vy += iy * state.invMass;
  state.vz += iz * state.invMass;
  const [tx, ty, tz] = cross(rx, ry, rz, ix, iy, iz);
  const [wx, wy, wz] = invInertia(state, tx, ty, tz);
  state.wx += wx;
  state.wy += wy;
  state.wz += wz;
}

function move(
  state: RigidState,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  translate: boolean,
): void {
  if (state.anchored || state.invMass === 0) return;
  if (translate) {
    let lx = cx * state.invMass;
    let ly = cy * state.invMass;
    let lz = cz * state.invMass;
    const linear = Math.hypot(lx, ly, lz);
    if (linear > 0.00045) {
      const scaleBy = 0.00045 / linear;
      lx *= scaleBy;
      ly *= scaleBy;
      lz *= scaleBy;
    }
    state.x += lx;
    state.y += ly;
    state.z += lz;
  }
  const [tx, ty, tz] = cross(rx, ry, rz, cx, cy, cz);
  const [iwx, iwy, iwz] = invInertia(state, tx, ty, tz);
  let wx = iwx;
  let wy = iwy;
  let wz = iwz;
  const angle = Math.hypot(wx, wy, wz);
  if (angle < 1e-12) return;
  const used = Math.min(angle, 0.11);
  const half = used * 0.5;
  const s = Math.sin(half) / angle;
  const dq = quatNormalize({ x: wx * s, y: wy * s, z: wz * s, w: Math.cos(half) });
  const q = quatMulRaw(dq, { x: state.qx, y: state.qy, z: state.qz, w: state.qw });
  state.qx = q.x;
  state.qy = q.y;
  state.qz = q.z;
  state.qw = q.w;
}

function quatMulRaw(a: Quat, b: Quat): Quat {
  return quatNormalize({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  });
}

