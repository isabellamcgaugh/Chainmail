import * as THREE from "three";
import { clamp, type Vec3 } from "./math.ts";
import type { MailWorld } from "./physics.ts";
import type { SpecimenPlan } from "./layout.ts";

const BACKGROUND = 0xf7f6f2;
const GRID = 0xd8d8d5;

class PolylineCurve extends THREE.Curve<THREE.Vector3> {
  private readonly points: Vec3[];

  constructor(points: Vec3[]) {
    super();
    this.points = points;
  }

  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const count = this.points.length;
    const scaled = (((t % 1) + 1) % 1) * count;
    const index = Math.floor(scaled) % count;
    const frac = scaled - Math.floor(scaled);
    const a = this.points[index];
    const b = this.points[(index + 1) % count];
    return target.set(a.x + (b.x - a.x) * frac, a.y + (b.y - a.y) * frac, a.z + (b.z - a.z) * frac);
  }
}

/**
 * Orthographic view of one chainmail specimen.
 * Camera motion never writes back into the physics world.
 */
export class SpecimenView {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly plane = new THREE.Plane();
  private readonly material: THREE.MeshBasicMaterial;
  private meshes: THREE.Mesh[] = [];
  private width = 1;
  private height = 1;
  private theta = 0.36;
  private phi = 1.48;
  private readonly radius = 420;
  private readonly target = new THREE.Vector3();
  private viewHeight = 90;
  private viewWidth = 90;

  constructor(host: HTMLElement) {
    this.scene.background = new THREE.Color(BACKGROUND);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
    this.material = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setClearColor(BACKGROUND, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(this.renderer.domElement);

    this.scene.add(makeGrid(280, 10, "xy", -36));
    this.scene.add(makeGrid(280, 10, "xz", -78));
    this.resize();
  }

  setSpecimen(plan: SpecimenPlan): void {
    const previous = this.meshes[0]?.geometry;
    for (const mesh of this.meshes) this.scene.remove(mesh);
    previous?.dispose();
    this.meshes = [];

    const geometry =
      plan.shape === "circular"
        ? new THREE.TorusGeometry(plan.profile.radius, plan.profile.wireRadius, 16, 72)
        : new THREE.TubeGeometry(new PolylineCurve(plan.profile.visual), 96, plan.profile.wireRadius, 12, true);

    for (let index = 0; index < plan.rings.length; index++) {
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.userData.index = index;
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /** Frame the current specimen. Pass false to keep the present millimetre scale. */
  frame(plan: SpecimenPlan, refit: boolean): void {
    if (!refit) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const reach = plan.profile.radius + plan.profile.wireRadius;
    for (const ring of plan.rings) {
      minX = Math.min(minX, ring.position.x - reach);
      maxX = Math.max(maxX, ring.position.x + reach);
      minY = Math.min(minY, ring.position.y - reach);
      maxY = Math.max(maxY, ring.position.y + reach);
    }
    this.target.set((minX + maxX) / 2, (minY + maxY) / 2, 0);
    this.viewHeight = Math.max(36, (maxY - minY) * 1.18);
    this.viewWidth = Math.max(36, (maxX - minX) * 1.18);
    this.camera.zoom = 1;
    this.applyFrustum();
  }

  sync(world: MailWorld): void {
    for (let index = 0; index < this.meshes.length; index++) {
      const pose = world.pose(index);
      const mesh = this.meshes[index];
      mesh.position.set(pose.position.x, pose.position.y, pose.position.z);
      mesh.quaternion.set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w);
    }
  }

  pick(clientX: number, clientY: number): { index: number; point: Vec3 } | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.meshes, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    return {
      index: hit.object.userData.index as number,
      point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
    };
  }

  beginGrabPlane(point: Vec3): void {
    const normal = new THREE.Vector3();
    this.camera.getWorldDirection(normal);
    this.plane.setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(point.x, point.y, point.z));
  }

  pointOnGrabPlane(clientX: number, clientY: number): Vec3 | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.plane, hit)) return null;
    return { x: hit.x, y: hit.y, z: hit.z };
  }

  orbit(dx: number, dy: number): void {
    this.theta -= dx * 0.0055;
    this.phi = clamp(this.phi - dy * 0.0055, 0.22, Math.PI - 0.22);
    this.updateCamera();
  }

  zoomBy(deltaY: number): void {
    this.camera.zoom = clamp(this.camera.zoom * Math.exp(-deltaY * 0.00105), 0.35, 8);
    this.camera.updateProjectionMatrix();
  }

  resize(): void {
    const canvas = this.renderer.domElement;
    const parent = canvas.parentElement;
    if (!parent) return;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.applyFrustum();
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private applyFrustum(): void {
    const aspect = this.width / this.height;
    let halfH = this.viewHeight / 2;
    let halfW = halfH * aspect;
    if (halfW * 2 < this.viewWidth) {
      halfW = this.viewWidth / 2;
      halfH = halfW / aspect;
    }
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
    this.updateCamera();
  }

  private updateCamera(): void {
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.radius * sinPhi * Math.sin(this.theta),
      this.target.y + this.radius * Math.cos(this.phi),
      this.target.z + this.radius * sinPhi * Math.cos(this.theta),
    );
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
  }

  private setPointer(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }
}

function makeGrid(size: number, step: number, plane: "xy" | "xz", offset: number): THREE.LineSegments {
  const points: number[] = [];
  const half = size / 2;
  for (let value = -half; value <= half + 0.001; value += step) {
    if (plane === "xy") {
      points.push(-half, value, offset, half, value, offset, value, -half, offset, value, half, offset);
    } else {
      points.push(-half, offset, value, half, offset, value, value, offset, -half, value, offset, half);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: GRID }));
  lines.raycast = () => {};
  return lines;
}
