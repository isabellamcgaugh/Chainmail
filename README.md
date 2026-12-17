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

The specimen is a loose rectangular sheet lying on a flat surface. Nothing is pinned down. Click a ring and drag to pick the sheet up. Drag upward to lift it off the surface. A corner comes up well clear of the sheet while the rings it is woven through follow, and the far side stays down. Let go and the sheet falls, meets the floor, and settles. Scroll to zoom. Right-click and drag to look around. **Rotate** makes the left mouse button orbit the camera instead of grabbing a ring. **Pause** freezes the rings and leaves the camera free. **Play** continues. **Reset** lays the same sheet flat again without changing the sliders.

**Ring size** is the inner diameter of each ring. It keeps the current aspect ratio, so the wire thickness changes with it. The sheet is woven again at the spacing that size needs. Smaller rings are added so they still pass through their neighbours. Larger rings are taken away so the patch does not pile up. **Rings** adds or removes rings at that same spacing, so the sheet can grow to fill the view. The rings themselves stay the same. **Wire thickness** and **aspect ratio** reweave the same way, because a thicker wire needs a different fit.

**Wire thickness** keeps the inner diameter and changes the metal. **Aspect ratio** is inner diameter divided by wire thickness. Moving it changes the wire and leaves the ring size alone. Ring size, wire thickness, and aspect ratio stay in step, and the sliders stop at sizes that cannot be linked.

## What the model does

Each ring is its own rigid body. Gravity, mass, and the mouse pull are integrated with [Rapier](https://rapier.rs/). A full set of capsule colliders around every ring was too slow to run a sheet smoothly. Each woven link is held by a distance limit and a tilt limit taken from the ring size and the wire thickness. Rings do not bend or stretch. The sheet can fold, drape, and settle. A floor keeps the wires from falling through the surface. The rings are drawn as polished chrome against a black field.

Changing ring size or wire thickness builds a new linked sheet for those dimensions. Letting go of a grabbed ring drops the sheet onto the floor.
