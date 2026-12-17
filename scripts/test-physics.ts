import RAPIER from "@dimforge/rapier3d-compat";
import { linkReport, type RingPose } from "../src/sim/link.ts";
import { buildCircularSheet, type SpecimenPlan } from "../src/sim/layout.ts";
import { FIXED_TIMESTEP, MailWorld, type Grab } from "../src/sim/physics.ts";

const failures: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function span(plan: SpecimenPlan): { width: number; depth: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of plan.rings) {
    minX = Math.min(minX, ring.position.x);
    maxX = Math.max(maxX, ring.position.x);
    minZ = Math.min(minZ, ring.position.z);
    maxZ = Math.max(maxZ, ring.position.z);
  }
  return { width: maxX - minX, depth: maxZ - minZ };
}

function planLinks(plan: SpecimenPlan): { lost: number; penetrated: number; worst: number } {
  let lost = 0;
  let penetrated = 0;
  let worst = 99;
  for (const [a, b] of plan.links) {
    const report = linkReport(plan.profile, plan.rings[a], plan.rings[b]);
    const back = linkReport(plan.profile, plan.rings[b], plan.rings[a]);
    const clearance = Math.max(report.clearance, back.clearance);
    const gap = clearance - plan.profile.wire;
    if (gap < worst) worst = gap;
    if (clearance < plan.profile.wire * 0.85) penetrated++;
    if (!(report.linked || back.linked)) lost++;
  }
  return { lost, penetrated, worst };
}

function linksHold(world: MailWorld, plan: SpecimenPlan): { lost: number; penetrated: number; worst: number } {
  let lost = 0;
  let penetrated = 0;
  let worst = 99;
  const poses: RingPose[] = [];
  for (let i = 0; i < world.count; i++) poses.push(world.pose(i));
  for (const [a, b] of plan.links) {
    const report = linkReport(plan.profile, poses[a], poses[b]);
    const back = linkReport(plan.profile, poses[b], poses[a]);
    const linked = report.linked || back.linked;
    const clearance = Math.max(report.clearance, back.clearance);
    const gap = clearance - plan.profile.wire;
    if (gap < worst) worst = gap;
    if (clearance < plan.profile.wire * 0.85) penetrated++;
    if (!linked) lost++;
  }
  return { lost, penetrated, worst };
}

function lowest(world: MailWorld): number {
  let min = Infinity;
  for (let i = 0; i < world.count; i++) min = Math.min(min, world.pose(i).position.y);
  return min;
}

function meanY(world: MailWorld): number {
  let sum = 0;
  for (let i = 0; i < world.count; i++) sum += world.pose(i).position.y;
  return sum / world.count;
}

async function main(): Promise<void> {
  await RAPIER.init();
  const aspect = 8 / 1.5;
  const sizes = [6, 8, 14];
  const sheets = sizes.map((opening) => {
    const wire = opening / aspect;
    const started = performance.now();
    const plan = buildCircularSheet(opening, wire);
    const ms = performance.now() - started;
    return { opening, wire, plan, ms };
  });

  for (const sheet of sheets) {
    check(
      `${sheet.opening.toFixed(1)} mm sheet builds`,
      sheet.plan !== null,
      sheet.plan
        ? `${sheet.plan.rings.length} rings, ${sheet.plan.cols}×${sheet.plan.rows}, slack ${sheet.plan.slack.toFixed(3)} mm, ${sheet.ms.toFixed(0)} ms`
        : "no layout",
    );
  }
  const built = sheets.filter((sheet): sheet is typeof sheet & { plan: SpecimenPlan } => sheet.plan !== null);
  if (built.length === 3) {
    const [fine, mid, coarse] = built;
    check(
      "each size can still be woven",
      fine.plan.rings.length > 0 && coarse.plan.rings.length > 0,
      `${fine.plan.rings.length}, ${mid.plan.rings.length}, ${coarse.plan.rings.length}`,
    );
    for (const sheet of built) {
      const size = span(sheet.plan);
      const anchored = sheet.plan.rings.some((ring) => ring.anchored);
      check(
        `${sheet.opening.toFixed(1)} mm is unanchored`,
        !anchored,
        `${size.width.toFixed(1)} × ${size.depth.toFixed(1)} mm${sheet.plan.reduced ? ", reduced" : ""}`,
      );
      check(
        `${sheet.opening.toFixed(1)} mm keeps a square patch`,
        sheet.plan.reduced || (size.width > 28 && size.depth > size.width * 0.9 && size.depth < size.width * 2.6),
        `${size.width.toFixed(1)} × ${size.depth.toFixed(1)}`,
      );
    }
    const thin = buildCircularSheet(8, 1);
    const thick = buildCircularSheet(8, 2.2);
    check(
      "thicker wire leaves less clearance",
      thin !== null && thick !== null && thick.slack < thin.slack,
      thin && thick ? `slack ${thin.slack.toFixed(3)} at 1.0 mm, ${thick.slack.toFixed(3)} at 2.2 mm` : "layout missing",
    );
  }

  const plan = built.find((sheet) => sheet.opening === 8)?.plan;
  if (!plan) {
    console.log(`${failures.length} failed`);
    process.exit(1);
  }

  const world = new MailWorld(plan);
  const restLow = lowest(world);
  let settled = true;
  const settleStart = performance.now();
  for (let step = 0; step < 120; step++) {
    world.step(null);
    if (lowest(world) < -0.2) settled = false;
  }
  const settleMs = performance.now() - settleStart;
  const after = linksHold(world, plan);
  check("sheet rests on the floor", settled && lowest(world) >= -0.05 && lowest(world) < restLow + 2, `lowest ${lowest(world).toFixed(2)} mm, 120 steps in ${settleMs.toFixed(0)} ms`);
  check("resting links stay connected", after.lost === 0 && after.penetrated === 0, `lost ${after.lost}, penetrated ${after.penetrated}, worst gap ${after.worst.toFixed(2)} mm`);

  let corner = 0;
  let cornerScore = -Infinity;
  for (let i = 0; i < world.count; i++) {
    const p = world.pose(i).position;
    const score = p.x + p.z;
    if (score > cornerScore) {
      cornerScore = score;
      corner = i;
    }
  }
  let center = 0;
  let centerScore = Infinity;
  for (let i = 0; i < world.count; i++) {
    const p = world.pose(i).position;
    const score = p.x * p.x + p.z * p.z;
    if (score < centerScore) {
      centerScore = score;
      center = i;
    }
  }

  const beforeCorner = world.pose(corner).position.y;
  const beforeMean = meanY(world);
  const liftTarget = world.pose(corner).position;
  const grab: Grab = {
    index: corner,
    localPoint: { x: 0, y: 0, z: 0 },
    target: { ...liftTarget },
  };
  const liftStart = performance.now();
  for (let step = 0; step < 280; step++) {
    const rise = Math.min(80, step * 0.4);
    grab.target = { x: liftTarget.x, y: liftTarget.y + rise, z: liftTarget.z };
    world.step(grab);
  }
  const liftMs = performance.now() - liftStart;
  const lifted = world.pose(corner).position.y - beforeCorner;
  const meanLift = meanY(world) - beforeMean;
  const liftedLinks = linksHold(world, plan);
  check("a corner can be lifted well off the floor", lifted > 16 && meanLift < lifted * 0.62, `corner +${lifted.toFixed(1)} mm, sheet mean +${meanLift.toFixed(1)} mm, ${liftMs.toFixed(0)} ms`);
  check("the lifted sheet stays linked", liftedLinks.lost === 0 && liftedLinks.worst > -1.55, `lost ${liftedLinks.lost}, penetrated ${liftedLinks.penetrated}, worst gap ${liftedLinks.worst.toFixed(2)} mm`);

  for (let step = 0; step < 200; step++) world.step(null);
  const dropped = world.pose(corner).position.y;
  const dropLinks = linksHold(world, plan);
  check("the sheet falls back onto the floor", dropped < beforeCorner + lifted * 0.45 && lowest(world) < 4, `corner now ${dropped.toFixed(1)} mm, lowest ${lowest(world).toFixed(2)} mm`);
  check("dropped links stay connected", dropLinks.lost === 0 && dropLinks.penetrated === 0, `lost ${dropLinks.lost}, penetrated ${dropLinks.penetrated}`);

  const sheetAspect = plan.opening / plan.wire;
  const smaller = buildCircularSheet(3.4, 3.4 / sheetAspect);
  const larger = buildCircularSheet(14, 14 / sheetAspect);
  check(
    "smaller rings add rings and stay linked",
    smaller !== null && smaller.rings.length > plan.rings.length && planLinks(smaller).lost === 0 && planLinks(smaller).penetrated === 0,
    smaller ? `${smaller.rings.length} rings, ${smaller.cols}×${smaller.rows}` : "no layout",
  );
  check(
    "larger rings take rings away and stay linked",
    larger !== null && larger.rings.length < plan.rings.length && planLinks(larger).lost === 0 && planLinks(larger).penetrated === 0,
    larger ? `${larger.rings.length} rings, ${larger.cols}×${larger.rows}` : "no layout",
  );
  const wide = buildCircularSheet(plan.opening, plan.wire, { width: 160, depth: 90 });
  const wideLinks = wide ? planLinks(wide) : { lost: 1, penetrated: 1, worst: -1 };
  const wideSize = wide ? span(wide) : { width: 0, depth: 0 };
  check(
    "more rings enlarge the same weave",
    wide !== null && wide.rings.length > plan.rings.length && wideLinks.lost === 0 && wideLinks.penetrated === 0 && wideSize.width > span(plan).width,
    wide ? `${wide.rings.length} rings, ${wideSize.width.toFixed(0)} × ${wideSize.depth.toFixed(0)} mm` : "no layout",
  );
  if (wide) {
    const wideWorld = new MailWorld(wide);
    const wideStart = performance.now();
    for (let step = 0; step < 40; step++) wideWorld.step(null);
    const wideMs = (performance.now() - wideStart) / 40;
    check("a larger sheet stays interactive", wideMs < 8, `${wideMs.toFixed(2)} ms/step at ${wide.rings.length} rings`);
    wideWorld.dispose();
  }

  world.reset();
  for (let step = 0; step < 30; step++) world.step(null);
  const beforeCenter = world.pose(center).position.y;
  const centerPose = world.pose(center).position;
  const centerGrab: Grab = {
    index: center,
    localPoint: { x: 0, y: 0, z: 0 },
    target: { ...centerPose },
  };
  for (let step = 0; step < 180; step++) {
    const rise = Math.min(32, step * 0.22);
    centerGrab.target = { x: centerPose.x, y: centerPose.y + rise, z: centerPose.z };
    world.step(centerGrab);
  }
  const centerLift = world.pose(center).position.y - beforeCenter;
  check("the centre can be lifted", centerLift > 3, `+${centerLift.toFixed(1)} mm`);

  const stepMs = liftMs / 280;
  check("a step stays interactive", stepMs < 8, `${stepMs.toFixed(2)} ms/step at ${plan.rings.length} rings`);

  world.dispose();
  console.log(failures.length === 0 ? "All checks passed." : `${failures.length} failed.`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
