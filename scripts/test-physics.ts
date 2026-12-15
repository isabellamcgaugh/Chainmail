import RAPIER from "@dimforge/rapier3d-compat";
import { quatAxisAngle, quatIdentity, quatRotate } from "../src/sim/math.ts";
import { makeProfile } from "../src/sim/shapes.ts";
import { isLinked, linkReport, type RingPose } from "../src/sim/link.ts";
import { buildSpecimen, lastLayoutFailure, type SpecimenPlan } from "../src/sim/layout.ts";
import { FIXED_TIMESTEP, MailWorld, type Grab } from "../src/sim/physics.ts";

const failures: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  const mark = ok ? "PASS" : "FAIL";
  console.log(`${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function simulate(world: MailWorld, seconds: number, grabAt?: (time: number) => Grab | null): { exploded: boolean; maxSpeed: number } {
  const steps = Math.round(seconds / FIXED_TIMESTEP);
  let maxSpeed = 0;
  for (let step = 0; step < steps; step++) {
    const grab = grabAt ? grabAt(step * FIXED_TIMESTEP) : null;
    world.step(grab);
    const speed = world.maxSpeed();
    if (!Number.isFinite(speed) || speed > 8000) return { exploded: true, maxSpeed: speed };
    maxSpeed = Math.max(maxSpeed, speed);
  }
  return { exploded: false, maxSpeed };
}

function linksHold(world: MailWorld, plan: SpecimenPlan): { held: number; lost: number; penetrated: number; worst: number } {
  let held = 0;
  let lost = 0;
  let penetrated = 0;
  let worst = 99;
  const poses: RingPose[] = [];
  for (let i = 0; i < world.count; i++) {
    const pose = world.pose(i);
    poses.push(pose);
  }
  for (const [a, b] of plan.links) {
    const report = linkReport(plan.profile, poses[a], poses[b]);
    const back = linkReport(plan.profile, poses[b], poses[a]);
    report.linked = report.linked || back.linked;
    const clearance = Math.max(report.clearance, back.clearance);
    const gap = clearance - plan.profile.wire;
    if (gap < worst) worst = gap;
    if (clearance < plan.profile.wire * 0.85) penetrated++;
    if (report.linked) held++;
    else lost++;
  }
  return { held, lost, penetrated, worst };
}

function manualPair(separation: number): { profile: ReturnType<typeof makeProfile>; poses: RingPose[] } {
  const profile = makeProfile("circular", 8, 1.5);
  const poses: RingPose[] = [
    { position: { x: 0, y: 0, z: 0 }, rotation: quatIdentity() },
    { position: { x: 0, y: -separation, z: 0 }, rotation: quatAxisAngle(0, 1, 0, Math.PI / 2) },
  ];
  return { profile, poses };
}

async function main(): Promise<void> {
  await RAPIER.init();
  console.log(`Rapier ${RAPIER.version()}`);

  const rotated = quatRotate(quatAxisAngle(1, 0, 0, Math.PI / 2), { x: 0, y: 1, z: 0 });
  check("rotation sends local +Y to +Z", Math.abs(rotated.z - 1) < 1e-6 && Math.abs(rotated.y) < 1e-6);

  const profile = makeProfile("circular", 8, 1.5);
  console.log(`Circular centerline radius ${profile.radius.toFixed(3)} mm, wire ${profile.wire} mm, collision segments ${profile.collision.length}`);

  let pairSeparation = 0;
  for (const mul of [0.85, 1, 1.1, 1.2, 1.35, 1.5]) {
    const separation = profile.radius * mul;
    const pair = manualPair(separation);
    const report = linkReport(pair.profile, pair.poses[0], pair.poses[1]);
    console.log(
      `  pair d=${mul.toFixed(2)}R linked=${report.linked} crossings=${report.crossings} clearance=${report.clearance.toFixed(3)} gap=${(report.clearance - profile.wire).toFixed(3)}`,
    );
    if (report.linked && report.clearance > profile.wire + 0.12) {
      pairSeparation = separation;
      break;
    }
  }
  check("two rings can be linked without penetration", pairSeparation > 0, `separation ${pairSeparation.toFixed(2)} mm`);

  if (pairSeparation > 0) {
    const pair = manualPair(pairSeparation);
    const plan: SpecimenPlan = {
      weave: "chain",
      shape: "circular",
      opening: 8,
      wire: 1.5,
      profile: pair.profile,
      rings: [
        { ...pair.poses[0], anchored: true },
        { ...pair.poses[1], anchored: false },
      ],
      links: [[0, 1]],
      slack: 0,
    };
    // Center the pair so the fixed ring is not the origin only.
    const world = new MailWorld(plan);
    console.log(`  hanging ring mass ${world.mass(1).toExponential(3)} kg`);
    const hung = simulate(world, 2.5);
    const lower = world.pose(1);
    const upper = world.pose(0);
    const stillLinked = isLinked(profile, upper, lower);
    const dropped = lower.position.y < upper.position.y - profile.radius * 3.2;
    const hangReport = linkReport(profile, upper, lower);
    console.log(
      `  after hang y=${lower.position.y.toFixed(2)} speed=${world.maxSpeed().toFixed(1)} linked=${stillLinked} gap=${(hangReport.clearance - profile.wire).toFixed(2)} exploded=${hung.exploded}`,
    );
    check("lower ring stays linked under gravity", !hung.exploded && stillLinked && !dropped);
    check("lower ring comes to rest", world.maxSpeed() < 30, `speed ${world.maxSpeed().toFixed(2)} mm/s`);

    const origin = world.pose(1);
    const localPoint = { x: profile.radius, y: 0, z: 0 };
    const pulled = simulate(world, 1.1, () => ({
      index: 1,
      localPoint,
      target: { x: origin.position.x + 18, y: origin.position.y + 6, z: origin.position.z },
    }));
    const dragged = world.pose(1);
    const moved = Math.hypot(dragged.position.x - origin.position.x, dragged.position.y - origin.position.y);
    console.log(`  pulled to (${dragged.position.x.toFixed(2)}, ${dragged.position.y.toFixed(2)}) moved ${moved.toFixed(2)} mm`);
    check("pull moves the free ring without an explosion", !pulled.exploded && moved > 1);
    const pullReport = linkReport(profile, world.pose(0), world.pose(1));
    const reverse = linkReport(profile, world.pose(1), world.pose(0));
    const pullGap = Math.max(pullReport.clearance, reverse.clearance) - profile.wire;
    console.log(
      `  pull link crossings=${pullReport.crossings}/${reverse.crossings} clearance=${pullReport.clearance.toFixed(2)} gap=${pullGap.toFixed(2)}`,
    );
    pullReport.linked = pullReport.linked || reverse.linked;
    check("pulled ring stays linked", pullReport.linked || pullGap > -0.25);
    world.step(null);
    const released = simulate(world, 2.2);
    const settledReport = linkReport(profile, world.pose(0), world.pose(1));
    const settledBack = linkReport(profile, world.pose(1), world.pose(0));
    settledReport.linked = settledReport.linked || settledBack.linked;
    const releaseGap = Math.max(settledReport.clearance, settledBack.clearance) - profile.wire;
    console.log(
      `  release speed=${world.maxSpeed().toFixed(1)} linked=${settledReport.linked} gap=${releaseGap.toFixed(2)} exploded=${released.exploded}`,
    );
    check("ring settles after release", !released.exploded && settledReport.linked && releaseGap > -0.2 && world.maxSpeed() < 40);
    world.dispose();
  }

  console.log("\nLayouts");
  const started = performance.now();
  const sheet = buildSpecimen("european-4", "circular", 8, 1.5);
  console.log(`European 4-in-1 search ${(performance.now() - started).toFixed(0)} ms`);
  if (!sheet) {
    check("European 4-in-1 default layout", false, "no valid arrangement");
  } else {
    console.log(`  rings ${sheet.rings.length}, links ${sheet.links.length}, slack ${sheet.slack.toFixed(3)} mm`);
    check("European 4-in-1 has about 30 rings", sheet.rings.length >= 24 && sheet.rings.length <= 36, `${sheet.rings.length} rings`);
    check("European 4-in-1 links the sheet", sheet.links.length >= 20);
    const mail = new MailWorld(sheet);
    const settled = simulate(mail, 2.4);
    const topology = linksHold(mail, sheet);
    console.log(
      `  settled speed ${mail.maxSpeed().toFixed(1)} held ${topology.held} lost ${topology.lost} penetrated ${topology.penetrated} exploded ${settled.exploded}`,
    );
    check("European sheet settles without rings falling out", !settled.exploded && topology.lost === 0 && topology.penetrated === 0);

    const grabIndex = sheet.rings.length - 1;
    const before = mail.pose(grabIndex);
    const neighbor = sheet.links.find(([a, b]) => a === grabIndex || b === grabIndex);
    const other = neighbor ? (neighbor[0] === grabIndex ? neighbor[1] : neighbor[0]) : 0;
    const otherBefore = mail.pose(other);
    simulate(mail, 1.4, () => ({
      index: grabIndex,
      localPoint: { x: 0, y: -profile.radius * 0.85, z: 0 },
      target: { x: before.position.x + 12, y: before.position.y + 16, z: before.position.z + 6 },
    }));
    const after = mail.pose(grabIndex);
    const otherAfter = mail.pose(other);
    const selfMove = Math.hypot(after.position.x - before.position.x, after.position.y - before.position.y);
    const otherMove = Math.hypot(otherAfter.position.x - otherBefore.position.x, otherAfter.position.y - otherBefore.position.y);
    console.log(`  grabbed ring moved ${selfMove.toFixed(2)} mm, neighbor moved ${otherMove.toFixed(2)} mm`);
    const afterPull = linksHold(mail, sheet);
    console.log(`  after pull lost ${afterPull.lost} penetrated ${afterPull.penetrated}`);
    check("grabbing a sheet ring moves it", selfMove > 1);
    check("a linked neighbor responds", otherMove > 0.25, `${otherMove.toFixed(2)} mm`);
    check("sheet stays linked after the pull", afterPull.lost === 0 && afterPull.penetrated === 0, `lost ${afterPull.lost} penetrated ${afterPull.penetrated}`);
    mail.dispose();
  }

  const chainStarted = performance.now();
  const chain = buildSpecimen("chain", "circular", 8, 1.5);
  console.log(`Chain search ${(performance.now() - chainStarted).toFixed(0)} ms`);
  if (!chain) {
    check("alternating chain layout", false);
  } else {
    console.log(`  chain rings ${chain.rings.length}, slack ${chain.slack.toFixed(3)} mm`);
    const six = chain.rings.slice(0, 6).map((ring, index) => ({ ...ring, anchored: index === 0 }));
    const sixLinks = chain.links.filter(([a, b]) => a < 6 && b < 6);
    const sixPlan: SpecimenPlan = { ...chain, rings: six, links: sixLinks };
    const world = new MailWorld(sixPlan);
    const hung = simulate(world, 2);
    const topology = linksHold(world, sixPlan);
    console.log(`  six-ring held ${topology.held} lost ${topology.lost} exploded ${hung.exploded} speed ${world.maxSpeed().toFixed(1)}`);
    check("six-ring chain stays connected", !hung.exploded && topology.lost === 0);
    const bottomBefore = world.pose(5);
    const midBefore = world.pose(3);
    simulate(world, 1, () => ({
      index: 5,
      localPoint: { x: profile.radius * 0.5, y: 0, z: 0 },
      target: { x: bottomBefore.position.x + 8, y: bottomBefore.position.y - 2, z: bottomBefore.position.z },
    }));
    const midMove = Math.hypot(world.pose(3).position.x - midBefore.position.x, world.pose(3).position.y - midBefore.position.y);
    const chainAfter = linksHold(world, sixPlan);
    console.log(`  middle ring moved ${midMove.toFixed(2)} mm when the bottom was pulled; lost ${chainAfter.lost} penetrated ${chainAfter.penetrated} worst ${chainAfter.worst.toFixed(2)}`);
    check("movement transfers along the six-ring chain", midMove > 0.35 && chainAfter.lost === 0 && chainAfter.penetrated === 0);
    world.dispose();
  }

  const thin = buildSpecimen("european-4", "circular", 8, 0.8);
  const thick = buildSpecimen("european-4", "circular", 8, 2.4);
  console.log(`wire 0.8 slack ${thin?.slack.toFixed(3) ?? "none"} ; wire 1.5 slack ${sheet?.slack.toFixed(3) ?? "none"} ; wire 2.4 ${thick ? thick.slack.toFixed(3) : "rejected"}`);
  check(
    "thicker wire reduces clearance",
    !!thin && !!sheet && thin.slack > sheet.slack + 0.05,
    `0.8 mm ${thin?.slack.toFixed(3)} ; 1.5 mm ${sheet?.slack.toFixed(3)}`,
  );
  check("a wire that fills the opening is rejected", thick === null);

  for (const shape of ["oval", "rounded-square", "rounded-triangle"] as const) {
    const t0 = performance.now();
    const shaped = buildSpecimen("european-4", shape, 8, 1.5);
    console.log(
      `${shape} ${(performance.now() - t0).toFixed(0)} ms → ${shaped ? `${shaped.rings.length} rings, slack ${shaped.slack.toFixed(3)}` : `no layout (${lastLayoutFailure})`}`,
    );
    check(`${shape} european 4-in-1 links`, !!shaped && shaped.links.length >= 20 && shaped.slack > 0);
    if (!shaped) continue;
    const mail = new MailWorld(shaped);
    const settled = simulate(mail, 1.2);
    const topology = linksHold(mail, shaped);
    console.log(`  held ${topology.held} lost ${topology.lost} penetrated ${topology.penetrated} speed ${mail.maxSpeed().toFixed(1)}`);
    check(`${shape} sheet settles linked`, !settled.exploded && topology.lost === 0 && topology.penetrated === 0);
    mail.dispose();
  }

  check("european-6 is withheld until a linked layout exists", buildSpecimen("european-6", "circular", 8, 1.5) === null);
  check("japanese-4 is withheld until a linked layout exists", buildSpecimen("japanese-4", "circular", 8, 1.5) === null);

  console.log(failures.length === 0 ? "\nAll physics checks passed." : `\n${failures.length} checks failed.`);
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
