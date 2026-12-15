import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./style.css";
import RAPIER from "@dimforge/rapier3d-compat";
import { quatConjugate, quatRotate, sub } from "./sim/math.ts";
import { buildSpecimen, type SpecimenPlan, type WeaveId } from "./sim/layout.ts";
import { FIXED_TIMESTEP, MailWorld, type Grab } from "./sim/physics.ts";
import type { ShapeId } from "./sim/shapes.ts";
import { SpecimenView } from "./sim/view.ts";

interface Params {
  shape: ShapeId;
  weave: WeaveId;
  opening: number;
  wire: number;
}

const DEFAULTS: Params = {
  shape: "circular",
  weave: "european-4",
  opening: 8,
  wire: 1.5,
};

const openingLabel = document.querySelector<HTMLLabelElement>('label[for="opening"]')!;
const aspectLabel = document.querySelector<HTMLLabelElement>('label[for="aspect"]')!;
const openingRange = document.querySelector<HTMLInputElement>("#opening")!;
const openingNumber = document.querySelector<HTMLInputElement>("#opening-number")!;
const wireRange = document.querySelector<HTMLInputElement>("#wire")!;
const wireNumber = document.querySelector<HTMLInputElement>("#wire-number")!;
const aspectRange = document.querySelector<HTMLInputElement>("#aspect")!;
const aspectNumber = document.querySelector<HTMLInputElement>("#aspect-number")!;
const weaveSelect = document.querySelector<HTMLSelectElement>("#weave")!;
const warning = document.querySelector<HTMLParagraphElement>("#warning")!;
const viewport = document.querySelector<HTMLDivElement>("#viewport")!;
const pauseButton = document.querySelector<HTMLButtonElement>("#pause")!;
const rotateButton = document.querySelector<HTMLButtonElement>("#rotate")!;
const resetSpecimen = document.querySelector<HTMLButtonElement>("#reset-specimen")!;
const resetParameters = document.querySelector<HTMLButtonElement>("#reset-parameters")!;
const shapeButtons = [...document.querySelectorAll<HTMLButtonElement>(".shapes button")];

let params: Params = { ...DEFAULTS };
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
  return params.opening / params.wire;
}

function syncControls(): void {
  const circular = params.shape === "circular";
  openingLabel.textContent = circular ? "Inner diameter" : "Minimum opening";
  aspectLabel.textContent = circular ? "Aspect ratio" : "Opening-to-wire ratio";
  openingRange.value = params.opening.toFixed(1);
  openingNumber.value = params.opening.toFixed(1);
  wireRange.value = params.wire.toFixed(1);
  wireNumber.value = params.wire.toFixed(1);
  const minAspect = 3 / params.wire;
  const maxAspect = 20 / params.wire;
  aspectRange.min = minAspect.toFixed(2);
  aspectRange.max = maxAspect.toFixed(2);
  aspectNumber.min = minAspect.toFixed(2);
  aspectNumber.max = maxAspect.toFixed(2);
  const aspect = round2(aspectRatio());
  aspectRange.value = String(aspect);
  aspectNumber.value = aspect.toFixed(2);
  weaveSelect.value = params.weave;
  for (const button of shapeButtons) {
    button.setAttribute("aria-pressed", button.dataset.shape === params.shape ? "true" : "false");
  }
}

function showWarning(message: string): void {
  warning.hidden = false;
  warning.textContent = message;
}

function clearWarning(): void {
  warning.hidden = true;
  warning.textContent = "";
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
  clearWarning();
}

function commit(refit: boolean): void {
  const next = buildSpecimen(params.weave, params.shape, params.opening, params.wire);
  if (!next) {
    if (plan) {
      params = { shape: plan.shape, weave: plan.weave, opening: plan.opening, wire: plan.wire };
      syncControls();
    }
    showWarning("These dimensions cannot form a linked weave. The specimen is unchanged.");
    return;
  }
  adopt(next, refit);
}

function readNumber(input: HTMLInputElement, fallback: number): number {
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

openingRange.addEventListener("input", () => {
  params.opening = round1(Number(openingRange.value));
  syncControls();
});
openingRange.addEventListener("change", () => commit(false));
openingNumber.addEventListener("change", () => {
  params.opening = round1(Math.min(20, Math.max(3, readNumber(openingNumber, params.opening))));
  syncControls();
  commit(false);
});

wireRange.addEventListener("input", () => {
  params.wire = round1(Number(wireRange.value));
  syncControls();
});
wireRange.addEventListener("change", () => commit(false));
wireNumber.addEventListener("change", () => {
  params.wire = round1(Math.min(3, Math.max(0.5, readNumber(wireNumber, params.wire))));
  syncControls();
  commit(false);
});

aspectRange.addEventListener("input", () => {
  const aspect = Number(aspectRange.value);
  params.opening = round1(Math.min(20, Math.max(3, aspect * params.wire)));
  syncControls();
});
aspectRange.addEventListener("change", () => commit(false));
aspectNumber.addEventListener("change", () => {
  const aspect = Math.min(20 / params.wire, Math.max(3 / params.wire, readNumber(aspectNumber, aspectRatio())));
  params.opening = round1(Math.min(20, Math.max(3, aspect * params.wire)));
  syncControls();
  commit(false);
});

weaveSelect.addEventListener("change", () => {
  params.weave = weaveSelect.value as WeaveId;
  commit(true);
});

for (const button of shapeButtons) {
  button.addEventListener("click", () => {
    params.shape = button.dataset.shape as ShapeId;
    syncControls();
    commit(false);
  });
}

resetParameters.addEventListener("click", () => {
  params = { ...DEFAULTS };
  syncControls();
  commit(true);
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
  const free = hit !== null && !world.anchored(hit.index);
  viewport.classList.toggle("is-grab", free && !rotateMode);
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
