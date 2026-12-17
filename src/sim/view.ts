import * as THREE from "three";
import { clamp, type Vec3 } from "./math.ts";
import type { MailWorld } from "./physics.ts";
import type { SpecimenPlan } from "./layout.ts";

const BACKGROUND = 0x000000;
const GRID = 0xffffff;

export class SpecimenView {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly plane = new THREE.Plane();
  private readonly material: THREE.MeshStandardMaterial;
  private readonly dummy = new THREE.Object3D();
  private mail: THREE.InstancedMesh | null = null;
  private geometry: THREE.BufferGeometry | null = null;
  private width = 1;
  private height = 1;
  private theta = 0.62;
  private phi = 0.96;
  private readonly radius = 420;
  private readonly target = new THREE.Vector3();
  private viewHeight = 110;
  private viewWidth = 130;

  constructor(host: HTMLElement) {
    this.scene.background = new THREE.Color(BACKGROUND);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
    this.material = new THREE.MeshStandardMaterial({
      color: 0xf3f3f1,
      metalness: 1,
      roughness: 0.12,
      envMapIntensity: 1,
    });
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setClearColor(BACKGROUND, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(this.renderer.domElement);
    this.scene.environment = studioMap(this.renderer);

    this.scene.add(makeGrid(260, 20, "xz", 0));
    this.resize();
  }

  setSpecimen(plan: SpecimenPlan): void {
    if (this.mail) this.scene.remove(this.mail);
    this.geometry?.dispose();
    this.mail = null;

    const geometry = new THREE.TorusGeometry(plan.profile.radius, plan.profile.wireRadius, 12, 48);
    const mesh = new THREE.InstancedMesh(geometry, this.material, plan.rings.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = plan.rings.length;
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.mail = mesh;
    this.geometry = geometry;
  }

  frame(plan: SpecimenPlan, refit: boolean): void {
    if (!refit) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const reach = plan.profile.radius + plan.profile.wireRadius;
    for (const ring of plan.rings) {
      minX = Math.min(minX, ring.position.x - reach);
      maxX = Math.max(maxX, ring.position.x + reach);
      minZ = Math.min(minZ, ring.position.z - reach);
      maxZ = Math.max(maxZ, ring.position.z + reach);
    }
    this.target.set((minX + maxX) / 2, 6, (minZ + maxZ) / 2);
    this.viewWidth = Math.max(120, (maxX - minX) * 1.55);
    this.viewHeight = Math.max(96, (maxZ - minZ) * 1.85);
    this.camera.zoom = 1;
    this.applyFrustum();
  }

  sync(world: MailWorld): void {
    const mesh = this.mail;
    if (!mesh) return;
    for (let index = 0; index < world.count; index++) {
      const pose = world.pose(index);
      this.dummy.position.set(pose.position.x, pose.position.y, pose.position.z);
      this.dummy.quaternion.set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(index, this.dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  pick(clientX: number, clientY: number): { index: number; point: Vec3 } | null {
    if (!this.mail) return null;
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.mail, false);
    const hit = hits[0];
    if (!hit || hit.instanceId === undefined) return null;
    return {
      index: hit.instanceId,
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

  coverage(plan: SpecimenPlan): { across: number; down: number } {
    const reach = plan.profile.radius + plan.profile.wireRadius;
    const point = new THREE.Vector3();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const ring of plan.rings) {
      const samples = [
        [reach, 0],
        [-reach, 0],
        [0, reach],
        [0, -reach],
      ];
      for (const [dx, dz] of samples) {
        point.set(ring.position.x + dx, ring.position.y + reach, ring.position.z + dz);
        point.project(this.camera);
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
        point.set(ring.position.x + dx, ring.position.y, ring.position.z + dz);
        point.project(this.camera);
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
    }
    return {
      across: Math.max(0.08, (maxX - minX) / 2),
      down: Math.max(0.08, (maxY - minY) / 2),
    };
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
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: GRID, transparent: true, opacity: 0.018 }),
  );
  lines.raycast = () => {};
  return lines;
}

function studioMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x000000);
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x050505, side: THREE.BackSide }),
  );
  shell.scale.set(48, 48, 48);
  studio.add(shell);

  const bank = (w: number, h: number, color: number, x: number, y: number, z: number, rx: number, ry: number) => {
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    panel.position.set(x, y, z);
    panel.rotation.set(rx, ry, 0);
    studio.add(panel);
  };
  bank(22, 5, 0xf7f7f5, 0, 9, 1, -1.15, 0);
  bank(2.4, 16, 0xffffff, -10, 2, 2, 0, 1.35);
  bank(1.6, 12, 0xd5d8dc, 9, 1, -3, 0, -1.25);
  bank(14, 1.1, 0x8e9398, 1, -3, 9, 0.55, 0);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const map = pmrem.fromScene(studio, 0.05).texture;
  studio.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material.dispose();
  });
  pmrem.dispose();
  return map;
}
