# LINK / LAB

A single-page laboratory for looking at how the size, thickness, and proportions of circular steel rings change the way a sheet of European 4-in-1 chainmail looks and moves.

The page is a graphic-design research tool. It is an educational model of linked rings, not a certified engineering simulation.

## Open the laboratory

You need [Node.js](https://nodejs.org/) installed.

1. Open a terminal in this project folder.
2. The first time only, install the pieces the page needs:

```bash
npm install
```

3. Start the page:

```bash
npm run dev
```

4. In a browser, open [http://127.0.0.1:4317](http://127.0.0.1:4317).

Leave that terminal window open while you use the page. The chainmail is drawn there.

## Start it again later

1. Open a terminal in this project folder.
2. Run `npm run dev`.
3. Open [http://127.0.0.1:4317](http://127.0.0.1:4317).

If the terminal says the address is already in use, the page is already running. Use the address above, or press Ctrl+C in the old terminal and run `npm run dev` again.

## How to use it

The specimen is a loose rectangular sheet lying on a flat surface. Nothing is pinned down. Click a ring and drag to pick the sheet up. Drag upward to lift it off the surface. A corner comes up while the rest hangs from it. Let go and the sheet falls, meets the floor, and settles. Scroll to zoom. Right-click and drag to look around. **Rotate** makes the left mouse button orbit the camera instead of grabbing a ring. **Pause** freezes the rings and leaves the camera free. **Play** continues. **Reset** lays the same sheet flat again without changing the sliders.

**Ring size** is the inner diameter. It keeps the current aspect ratio, so the wire thickness changes with it, and the sheet is rewoven with more rings when the rings get smaller, or fewer when they get larger. The patch of mail stays about the same size, so the difference in ring size stays visible. Very small rings are limited to a little over a hundred simulated links. If that would shrink the patch, a short note says so.

**Wire thickness** keeps the ring size and changes how much room the rings have to tilt. **Aspect ratio** is inner diameter divided by wire thickness. Moving it changes the wire and leaves the ring size alone. The three controls stay in step. A combination that cannot be linked is refused, and the last good sheet stays on screen.

## What the model does

Each ring is its own rigid body. Gravity, mass, and the mouse pull are integrated with [Rapier](https://rapier.rs/). A full set of capsule colliders around every ring was too slow to run a sheet smoothly. Each woven link is held by a distance limit and a tilt limit taken from the ring size and the wire thickness. Rings do not bend or stretch. The sheet can fold, drape, and settle. A floor keeps the wires from falling through the surface. Overlapping transparent black rings read darker where they stack.

The tilt limit is what lets a grabbed ring rise while its neighbours stay on the floor. It is also what stops a ring from swinging out of the ring it passes through. A hard pull can bring neighbouring wires closer than they would sit at rest. Letting go returns them to a linked sheet.
