import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./style.css";
import RAPIER from "@dimforge/rapier3d-compat";
import { quatConjugate, quatRotate, sub } from "./sim/math.ts";
import { buildCircularSheet, type SpecimenPlan } from "./sim/layout.ts";
import { FIXED_TIMESTEP, MailWorld, type Grab } from "./sim/physics.ts";
import { SpecimenView } from "./sim/view.ts";

interface Params {
  opening: number;
  wire: number;
}

const DEFAULTS: Params = {
  opening: 8,
  wire: 1.5,
};

const MIN_OPENING = 3;
const MAX_OPENING = 20;
const MIN_WIRE = 0.5;
const MAX_WIRE = 3;
const MIN_ASPECT = 3.2;

const openingRange = document.querySelector<HTMLInputElement>("#opening")!;
const openingNumber = document.querySelector<HTMLInputElement>("#opening-number")!;
const wireRange = document.querySelector<HTMLInputElement>("#wire")!;
const wireNumber = document.querySelector<HTMLInputElement>("#wire-number")!;
const aspectRange = document.querySelector<HTMLInputElement>("#aspect")!;
const aspectNumber = document.querySelector<HTMLInputElement>("#aspect-number")!;
const ringsRange = document.querySelector<HTMLInputElement>("#rings")!;
const ringsNumber = document.querySelector<HTMLInputElement>("#rings-number")!;
const warning = document.querySelector<HTMLParagraphElement>("#warning")!;
const viewport = document.querySelector<HTMLDivElement>("#viewport")!;
const pauseButton = document.querySelector<HTMLButtonElement>("#pause")!;
const rotateButton = document.querySelector<HTMLButtonElement>("#rotate")!;
const resetSpecimen = document.querySelector<HTMLButtonElement>("#reset-specimen")!;
const resetParameters = document.querySelector<HTMLButtonElement>("#reset-parameters")!;

let params: Params = { ...DEFAULTS };
let keptAspect = DEFAULTS.opening / DEFAULTS.wire;
let fill = 0;
let plan: SpecimenPlan | null = null;
let world: MailWorld | null = null;
let paused = false;
let rotateMode = false;
let grab: Grab | null = null;
let pointerDown = false;
let accumulator = 0;
let previousTime = performance.now();

const view = new SpecimenView(viewport);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function aspectRatio(): number {
  return keptAspect;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setRingSize(opening: number): void {
  const aspect = aspectRatio();
  const minOpen = Math.max(MIN_OPENING, MIN_WIRE * aspect);
  const maxOpen = Math.min(MAX_OPENING, MAX_WIRE * aspect);
  const next = round1(clamp(opening, minOpen, maxOpen));
  params.opening = next;
  params.wire = round1(clamp(next / aspect, MIN_WIRE, MAX_WIRE));
}

function setWire(wire: number): void {
  const minWire = Math.max(MIN_WIRE, params.opening / (MAX_OPENING / MIN_WIRE));
  const maxWire = Math.min(MAX_WIRE, params.opening / MIN_ASPECT);
  params.wire = round1(clamp(wire, minWire, maxWire));
  keptAspect = params.opening / params.wire;
}

function setAspect(aspect: number): void {
  const minAspect = Math.max(MIN_ASPECT, params.opening / MAX_WIRE);
  const maxAspect = params.opening / MIN_WIRE;
  keptAspect = clamp(aspect, minAspect, maxAspect);
  params.wire = round1(clamp(params.opening / keptAspect, MIN_WIRE, MAX_WIRE));
}

function syncControls(): void {
  const aspect = aspectRatio();
  const minOpen = Math.max(MIN_OPENING, MIN_WIRE * aspect);
  const maxOpen = Math.min(MAX_OPENING, MAX_WIRE * aspect);
  openingRange.min = minOpen.toFixed(1);
  openingRange.max = maxOpen.toFixed(1);
  openingNumber.min = minOpen.toFixed(1);
  openingNumber.max = maxOpen.toFixed(1);
  openingRange.value = params.opening.toFixed(1);
  openingNumber.value = params.opening.toFixed(1);

  const minWire = Math.max(MIN_WIRE, params.opening / (MAX_OPENING / MIN_WIRE));
  const maxWire = Math.min(MAX_WIRE, params.opening / MIN_ASPECT);
  wireRange.min = minWire.toFixed(1);
  wireRange.max = maxWire.toFixed(1);
  wireNumber.min = minWire.toFixed(1);
  wireNumber.max = maxWire.toFixed(1);
  wireRange.value = params.wire.toFixed(1);
  wireNumber.value = params.wire.toFixed(1);

  const minAspect = Math.max(MIN_ASPECT, params.opening / MAX_WIRE);
  const maxAspect = params.opening / MIN_WIRE;
  aspectRange.min = minAspect.toFixed(2);
  aspectRange.max = maxAspect.toFixed(2);
  aspectNumber.min = minAspect.toFixed(2);
  aspectNumber.max = maxAspect.toFixed(2);
  const shown = round2(aspectRatio());
  aspectRange.value = String(shown);
  aspectNumber.value = shown.toFixed(2);
}

function showWarning(message: string): void {
  warning.hidden = false;
  warning.textContent = message;
}

function clearWarning(): void {
  warning.hidden = true;
  warning.textContent = "";
}

function measure(specimen: SpecimenPlan): { width: number; depth: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const reach = specimen.profile.radius + specimen.profile.wireRadius;
  for (const ring of specimen.rings) {
    minX = Math.min(minX, ring.position.x - reach);
    maxX = Math.max(maxX, ring.position.x + reach);
    minZ = Math.min(minZ, ring.position.z - reach);
    maxZ = Math.max(maxZ, ring.position.z + reach);
  }
  return { width: Math.max(1, maxX - minX), depth: Math.max(1, maxZ - minZ) };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function adopt(next: SpecimenPlan, refit: boolean): void {
  world?.dispose();
  plan = next;
  world = new MailWorld(next);
  view.setSpecimen(next);
  view.frame(next, refit);
  view.sync(world);
  grab = null;
  accumulator = 0;
  paused = false;
  pauseButton.textContent = "Pause";
  if (next.reduced) {
    showWarning("Very small rings are shown on a smaller sheet so the material can still be moved smoothly.");
  } else {
    clearWarning();
  }
}

function commit(refit: boolean, fromRange = false): void {
  const natural = buildCircularSheet(params.opening, params.wire);
  if (!natural) {
    if (plan) {
      params = { opening: plan.opening, wire: plan.wire };
      keptAspect = plan.opening / plan.wire;
      syncControls();
    }
    showWarning("These dimensions cannot form a linked weave. The specimen is unchanged.");
    return;
  }
  let next = natural;
  if (Math.abs(fill) > 0.02) {
    const sized = buildCircularSheet(params.opening, params.wire, boundsFor(natural));
    if (sized) next = sized;
  }
  adopt(next, refit);
  syncRingControls(natural, next, fromRange);
}

function boundsFor(natural: SpecimenPlan): { width: number; depth: number } {
  const size = measure(natural);
  if (fill > 0) {
    const cover = view.coverage(natural);
    return {
      width: size.width * lerp(1, 0.82 / cover.across, fill),
      depth: size.depth * lerp(1, 0.82 / cover.down, fill),
    };
  }
  const t = -fill;
  return {
    width: size.width * lerp(1, 0.48, t),
    depth: size.depth * lerp(1, 0.48, t),
  };
}

function syncRingControls(natural: SpecimenPlan, current: SpecimenPlan, fromRange: boolean): void {
  const size = measure(natural);
  const cover = view.coverage(natural);
  const full = buildCircularSheet(params.opening, params.wire, {
    width: size.width * (0.82 / cover.across),
    depth: size.depth * (0.82 / cover.down),
  });
  const small = buildCircularSheet(params.opening, params.wire, {
    width: size.width * 0.48,
    depth: size.depth * 0.48,
  });
  const minCount = small?.rings.length ?? natural.rings.length;
  const maxCount = Math.max(full?.rings.length ?? natural.rings.length, current.rings.length, natural.rings.length);
  ringsRange.min = String(Math.min(minCount, natural.rings.length));
  ringsRange.max = String(Math.max(maxCount, Number(ringsRange.min) + 1));
  ringsNumber.min = ringsRange.min;
  ringsNumber.max = ringsRange.max;
  ringsNumber.value = String(current.rings.length);
  if (!fromRange) ringsRange.value = String(current.rings.length);
}

function setFillFromCount(count: number): void {
  const natural = buildCircularSheet(params.opening, params.wire);
  if (!natural) return;
  const minCount = Number(ringsRange.min);
  const maxCount = Number(ringsRange.max);
  const mid = natural.rings.length;
  if (Math.abs(count - mid) <= 1) fill = 0;
  else if (count > mid) fill = maxCount <= mid ? 1 : clamp((count - mid) / (maxCount - mid), 0, 1);
  else fill = minCount >= mid ? -1 : -clamp((mid - count) / (mid - minCount), 0, 1);
}

function rescale(): void {
  commit(false);
}

function readNumber(input: HTMLInputElement, fallback: number): number {
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

openingRange.addEventListener("input", () => {
  setRingSize(Number(openingRange.value));
  syncControls();
  rescale();
});
openingNumber.addEventListener("change", () => {
  setRingSize(readNumber(openingNumber, params.opening));
  syncControls();
  rescale();
});

wireRange.addEventListener("input", () => {
  setWire(Number(wireRange.value));
  syncControls();
  rescale();
});
wireNumber.addEventListener("change", () => {
  setWire(readNumber(wireNumber, params.wire));
  syncControls();
  rescale();
});

aspectRange.addEventListener("input", () => {
  setAspect(Number(aspectRange.value));
  syncControls();
  rescale();
});
aspectNumber.addEventListener("change", () => {
  setAspect(readNumber(aspectNumber, aspectRatio()));
  syncControls();
  rescale();
});

ringsRange.addEventListener("input", () => {
  setFillFromCount(Number(ringsRange.value));
  commit(false, true);
});
ringsNumber.addEventListener("change", () => {
  setFillFromCount(readNumber(ringsNumber, plan?.rings.length ?? 66));
  commit(false);
});
ringsRange.addEventListener("change", () => {
  if (plan) ringsRange.value = String(plan.rings.length);
});

resetParameters.addEventListener("click", () => {
  params = { ...DEFAULTS };
  keptAspect = DEFAULTS.opening / DEFAULTS.wire;
  fill = 0;
  syncControls();
  rescale();
});

pauseButton.addEventListener("click", () => {
  paused = !paused;
  pauseButton.textContent = paused ? "Play" : "Pause";
  if (paused) grab = null;
  viewport.classList.remove("is-grabbing");
});

rotateButton.addEventListener("click", () => {
  rotateMode = !rotateMode;
  rotateButton.setAttribute("aria-pressed", rotateMode ? "true" : "false");
  viewport.classList.toggle("is-orbit", rotateMode);
  if (rotateMode) grab = null;
});

resetSpecimen.addEventListener("click", () => {
  grab = null;
  world?.reset();
  viewport.classList.remove("is-grabbing");
});

viewport.addEventListener("pointermove", (event) => {
  if (!world) return;
  if (pointerDown && (rotateMode || event.buttons === 2)) {
    view.orbit(event.movementX, event.movementY);
    return;
  }
  if (grab && world) {
    const point = view.pointOnGrabPlane(event.clientX, event.clientY);
    if (point) {
      grab = { ...grab, target: point };
    }
    return;
  }
  const hit = view.pick(event.clientX, event.clientY);
  viewport.classList.toggle("is-grab", hit !== null && !rotateMode);
});

viewport.addEventListener("pointerdown", (event) => {
  if (!world) return;
  if (event.button === 2 || rotateMode) {
    pointerDown = true;
    viewport.setPointerCapture(event.pointerId);
    return;
  }
  if (event.button !== 0 || paused) return;
  const hit = view.pick(event.clientX, event.clientY);
  if (!hit || world.anchored(hit.index)) return;
  const pose = world.pose(hit.index);
  const localPoint = quatRotate(quatConjugate(pose.rotation), sub(hit.point, pose.position));
  grab = { index: hit.index, localPoint, target: hit.point };
  view.beginGrabPlane(hit.point);
  pointerDown = true;
  viewport.classList.add("is-grabbing");
  viewport.setPointerCapture(event.pointerId);
});

viewport.addEventListener("pointerup", releasePointer);
viewport.addEventListener("pointercancel", releasePointer);

function releasePointer(): void {
  pointerDown = false;
  grab = null;
  viewport.classList.remove("is-grabbing");
}

viewport.addEventListener("contextmenu", (event) => event.preventDefault());
viewport.addEventListener("wheel", (event) => {
  event.preventDefault();
  view.zoomBy(event.deltaY);
}, { passive: false });

new ResizeObserver(() => view.resize()).observe(viewport);

function frame(now: number): void {
  const delta = Math.min(0.05, (now - previousTime) / 1000);
  previousTime = now;
  if (world && !paused) {
    accumulator += delta;
    if (accumulator > FIXED_TIMESTEP * 8) accumulator = FIXED_TIMESTEP * 8;
    let steps = 0;
    while (accumulator >= FIXED_TIMESTEP && steps < 8) {
      world.step(grab);
      accumulator -= FIXED_TIMESTEP;
      steps += 1;
    }
  }
  if (world) view.sync(world);
  view.render();
  requestAnimationFrame(frame);
}

async function start(): Promise<void> {
  await RAPIER.init();
  syncControls();
  commit(true);
  if (!plan) showWarning("The default specimen could not be constructed.");
  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  console.error(error);
  showWarning("The laboratory could not start.");
});
