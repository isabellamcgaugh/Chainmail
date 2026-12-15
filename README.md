# LINK / LAB

A single-page laboratory for looking at how the shape and size of steel rings change the way a small piece of chainmail hangs, folds, and moves.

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

The sheet hangs from its top row. Once it has settled it is taut, so it will not stretch much farther downward. Lift a lower ring, or pull it sideways, and the linked rings follow. Let go and the sheet settles under gravity. Scroll to zoom. Right-click and drag to look around the sheet. **Rotate** makes the left mouse button orbit the camera instead of grabbing a ring. **Pause** freezes the rings and leaves the camera free. **Play** continues. **Reset** hangs the same rings again. **Reset parameters** returns the sliders to the opening size.

European 6-in-1 and Japanese 4-in-1 stay unavailable. A correctly linked arrangement could not be built for those patterns at these sizes, so they are not offered as working specimens.

## What the model does

Each ring is its own rigid body. Gravity, mass, and the mouse pull are integrated with [Rapier](https://rapier.rs/). A full set of capsule colliders around every ring was too slow to run a sheet smoothly, and thin rings tunneled through one another. The woven links are held instead by a distance limit and a tilt limit taken from the same centerline used to draw the ring. Rings do not stretch. Overlapping transparent black rings read darker where they stack.

Changing the inner opening, the wire thickness, or the aspect ratio rebuilds the sheet. A thicker wire leaves less clearance. If a combination cannot be linked, the last good sheet stays on screen and a short warning appears.
