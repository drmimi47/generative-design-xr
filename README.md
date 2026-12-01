# Architecture as Interaction

An XR-style exploration of **designing a space by how it should feel**. You
stand in a ghosted, unbuilt room and use your **hand, tracked by the laptop
webcam**, as a laser pointer. Aim at a wall, pinch, and say how the room should
feel: *brighter*, *roomier*, *cozier*, *dimmer*. A generative search scores
about 1,400 variants of that wall (how far it moves, the ceiling height, the
size and placement of its windows) against the feel, plays back its
convergence, and offers the **top 3 genuinely different designs**. Hover to
compare them in the room, pinch one to build it. The wall solidifies, and Rhino
+ Grasshopper rebuild it as real architecture in a second window, live.

You don't need to know what a clerestory is or what a daylight factor of 2 %
means. You need to know you want it *brighter*. The system shows you what that
can look like.

```
 webcam ──► vision/  (Python · OpenCV · MediaPipe)
              │  gestures + cursor        ▲  approved design + openings
              ▼  ws://127.0.0.1:8765      │
            viewer/  (Three.js room, laser, feel pad, generative search)
                                          │
   exchange/openings.json, design.json ◄──┘  (written by the Python server)
              │
              ▼  watched live
            grasshopper/generative_design.ghx  (Rhino 8 · Python 3 scripts)
              │  walls with thickness · window frames + glass · doorway linings
              ▼
            rhino/generative_design.3dm  (Export 3DM button)
```

## Quick start (Windows)

```powershell
# one time
powershell -ExecutionPolicy Bypass -File setup.ps1

# every time
.\start.ps1                # vision server + Rhino/Grasshopper + the viewer
.\start.ps1 -NoRhino       # web only
```

Or run the parts by hand:

```powershell
.\.venv\Scripts\python vision\hand_server.py      # add --camera 1 for another webcam
cd viewer; npm run dev                            # http://localhost:5173
```

The viewer works without the vision server (mouse mode) and connects on its own
once the server starts, so you can start them in either order.

## Controls

The viewer opens on a blurred view of the room. Click **Enter** (or press
`Enter` / `Space`) and the room comes into focus.

Only two gestures: **aim** (open hand) and **pinch** (select). A mouse click
does the same as a pinch.

| Input | Action |
| --- | --- |
| ✋ **Raise your hand**, palm toward the camera | Aim: the palm center drives the laser |
| Point at the **feel dial** | It is always the feel pad for the wall you face: the axis words appear and that wall half-ghosts. 8 directions (dimmer ↔ brighter, cozier ↔ roomier) + the centre |
| **Look up** at the ceiling | The dial works on the **ceiling** instead (skylights + ceiling height); look back down and it returns to the wall ahead |
| 🤏 **Pinch** a wall (optional) | Locks the pad to that wall instead of the one you face |
| 🤏 **Pinch** the ceiling | Locks the pad to the ceiling (also reopens a built ceiling) |
| 🤏 **Pinch** a direction | Runs the search; how far out you pinch sets how strong the change is (near the centre = a nudge, the outer ring = a strong push). The room glides through the best design so far as it improves (pinch again to skip) |
| Hover **A / B / C** | Previews that option in the room |
| 🤏 **Pinch** A / B / C | Builds it: the wall (and ceiling, if it changed) turns solid |
| 🤏 **Pinch** a built wall | Reopens it: the search starts from the wall as built (reshape it as often as you like) |
| 🤏 **Again** / **Discard** | New search with another seed / back to how it was |
| 🤏 **Pinch** the floor | Area of interest (for later elements) |
| `C` | **Camera** on / off. It starts **off** (mouse mode), so nobody in front of the webcam can pinch by accident; the vision server only opens the webcam while a viewer asks for it (`--camera-on` opens it at start) |
| `K` | **Sketch** mode: draw a window or doorway by hand (3 pinches, as before). `K` again returns to Feel |
| `L` | Daylight map on the floor (false colour, lines at 2 % and 5 %) |
| `Backspace` | Undo the last built step, wall or ceiling (or cancel what's open) |
| `Esc` | Cancel the pad / search / sketch |
| Drag / two-finger scroll | Look around |
| Hand (hold ¼ s) or mouse at a screen edge / corner | Turn and tilt the view (edge-pan) |
| `W A S D` (+ `Shift`) | Walk |
| Arrow keys | Look |
| Click / `Space` | Select with the mouse |
| `O` | Cinematic mode (real-time GTAO — only on a strong GPU) |
| `R` | Reset view |
| `1` | Experiment: light shafts through windows (sun from the south-southwest, sky light elsewhere) + a wider dim → bright exposure |
| `2` | Experiment: before / after diff (old room dashed, floor gained / lost, ceiling change, new windows and skylights with sizes) |
| `3` | Experiment: buildable rules (standard window sizes, 15 cm module, 60 cm piers); off = free sizes |

## Experiments: realism and drama (all on by default; `1` `2` `3` toggle)

- **Light as the story** (`src/lightShafts.js`): every window throws a soft
  volumetric shaft and a light patch on the floor. Windows that face the sun
  (fixed at south-southwest, 35° up) get warm, crisp sun; the others get cool,
  softer sky light, so orientation matters. Each shaft is the window swept
  along the light, clipped exactly to the room in the shader (no shadow maps).
  A new window's light "pours in" over about a second, and exposure spans
  dim (windowless) to bright, so a brighter design visibly lights up the room.
- **Before / after diff** (`src/diffOverlay.js`): while searching and
  comparing, and for a few seconds after a build, the room as it was stays as
  a dashed wireframe. With no colour, gained reads as solid white (lines and a
  soft white fill), lost as dashed white (lines and a white hatch), with
  labels such as "+0.6 m · +3.6 m²", "Ceiling +0.8 m", and each new window's
  size; each label carries a solid or dashed line sample.
- **Buildable rules** (`BUILD` in `src/generate/genome.js`): options snap to
  what a builder would quote: windows from a catalogue of standard widths on a
  15 cm module, standard sills and heads, at least 60 cm of wall between
  windows, walls and ceilings on a 15 cm grid, no ceiling change under 10 cm.
  `check-engine` verifies every option is on the grid and that snapping costs
  little accuracy (mean best match 86.4 % buildable vs 86.7 % free).

## The generative loop (v0.2)

Everything happens around one instrument that is always on screen, floating
at the bottom centre straight over the room: the **feel dial**, on its own,
with no card, no numbers and no text. It follows the camera, so it can't be
left behind or walked around, and it draws on top of the room. It is a 3D
object hit by the same laser as the walls (only the dial's disc; the room
around it stays pointable), because the hand can't click web page elements.
Text appears only where a step needs it: the four axis words while the pad is
open, and small floating chips (A / B / C with their match, Again, Discard)
while you compare. There is no separate controls bar; the keys are listed in
the table above.

**UI language.** Like an AR headset's UI: no colour anywhere except the dial's
thermal gradient. Everything else (dial chrome, chips, labels, the camera
panel, toasts, the reticle, the arrow) is pure white hairline outlines and
white type with transparent fills, made luminous by a faint white bloom (a
camera's halation on a bright line, ~1.5 px), with at most a very wide, very
faint unoffset dark diffusion so it separates from a bright, unbuilt room. One
Helvetica-like family (Helvetica Neue / Helvetica, else Arimo from Google
Fonts, else Arial), sentence case, two weights and three sizes.

**Where you are facing.** A small outlined 3D arrow (an extruded arrow drawn
as its visible edges only) floats in the dial's hollow and aims at the exact
point in the room at the centre of the screen (one raycast per frame against
the walls, floor and ceiling). It re-aims as you look up or down and as the
distance to what you face changes, sways with the dial, and is not pointable.
Nothing is drawn from it into the room: the projected reticle is the only mark
there.

**The feel dial** is a live spider diagram of how the room feels *from where
you stand, looking where you look*. Its eight directions are the feel pad
(Brighter right, Roomier up, Dimmer left, Cozier down, the mixes between).
24 rays leave your eyes, weighted toward your gaze, and each is scored on the
same two drivers as the search:
- *light*: the daylight arriving at your eyes from that direction (exact
  view factor of every opening on a vertical receiver, plus the reflected part),
  against 2.5 %;
- *space*: how far you can see that way (seeing out through a window adds an
  outlook bonus) and the ceiling height, against the room as you found it.

Every part of your view that leans one way grows a lobe toward that feel; the
lobes are drawn as a thermal gradient (calm peach → orange → blue → yellow
core where it is strongest) around a small hollow, and nothing else: just
the gradient.
So the dial is neutral (a calm ring) when you enter, swells toward *Cozier*
when you face a near wall, toward *Brighter · Roomier* when you face a window,
and sways a little as you turn. Until the room has an opening, light reads
neutral ("unresolved"). `node scripts/check-engine.mjs` checks the vertical
view factor against Monte Carlo and these readings.

1. **Face a wall and point at the dial.** No wall click is needed: the dial is
   always a feel pad for the wall straight ahead (horizontally, even when you
   look at the floor). Pointing at it brings in the four axis words and
   half-ghosts that wall, so you see what will change. A built wall reopens
   and the search starts from it as built; other built walls and the ceiling
   (unless this wall's own step set it) stay. Pinching a wall directly still
   works and locks the pad to that wall. `Backspace` undoes the last step.
   **Look up** clearly (more than about 20° above level; it switches back
   below about 15°, so it doesn't flicker) and the dial works on the
   **ceiling** instead; pinching the ceiling locks the pad to it.
2. **Pick a feel** on the dial (its axis words fade in). The direction is the
   feel; **how far out you pinch sets how strong the change is**, from 1 just
   outside the hollow to 10 at the outer ring. Hovering fills the sector up to
   your hand, marks the amount with a thin arc, and grows a dashed ghost lobe
   whose tip reaches it. 5 is one step (daylight ×1.6, at least +1 %; volume
   ×1.25); the step scales geometrically with the amount (amount / 5 steps),
   so 1 is a small nudge and 10 is two steps' push. "Again" keeps the amount,
   and the build history records it. The centre keeps the feel and asks for a
   new take.
3. **The search runs** (in a Web Worker, ~20 ms in Node, more in the browser).
   Its log then plays back over ~3 s. The room **glides** through the best
   design so far, one step per real improvement (at most about 7): walls slide,
   the ceiling rises or drops, windows and skylights move and resize into place
   (matched by position, so they move instead of popping), and the light
   follows without re-growing. The before / after labels wait until each step
   settles, then fade in. Hovering A / B / C later glides the same way. Meanwhile
   the dial blooms with each generation's sampled options as white hairline
   petals (each one felt from where you stand) and converges on the dashed
   target, while the rim fills with progress.
   Then two short runs look for **alternatives**.
4. **Compare the top 3** by hovering their chips. Each chip shows its letter
   in an outlined badge, a sample of its contour's line style on the dial (A
   solid, B dashed, C dotted; the previewed one is drawn heavier), and its
   match;
   hovering previews it in the room. Its plain-language caption ("Pushed out
   0.4 m · higher ceiling 3.5 m · clerestory + wide window") is shown when you
   build it.
5. **Pinch one to build it.** Approved parts become solid and constrain every
   later search (a built wall's windows keep lighting the room; a wall can't be
   pulled in through a window on the wall next to it, or through a skylight).

**The ceiling** is the fifth thing you can shape, the same way. Its levers:
- *Brighter* adds or enlarges **skylights** (up to 2 rectangles in the
  ceiling), *Dimmer* shrinks or removes them;
- *Roomier* raises the ceiling, *Cozier* lowers it, never below a window head
  plus 0.25 m (up to 4.2 m, down to 2.4 m).

Skylights stay at least 0.3 m from every wall and 0.6 m apart, with sides of
0.6–3.0 m. With the buildable rules on, the sides come from a standard list
(0.6 / 0.9 / 1.2 / 1.5 / 1.8 / 2.4 / 3.0 m), the edges sit on the 15 cm module,
and the height sits on the 15 cm grid. Captions read like "Ceiling raised
0.6 m · two skylights" or "One long skylight 0.9 × 3.0 m".

Who may change the ceiling height:
- before anything set it, a wall step may raise or lower it as a side effect;
- once a wall step changed it, that wall (reopened) may change it again, and
  the others leave it alone;
- a **ceiling step builds the ceiling** (`ceilingBy = 'ceiling'`): from then on
  wall steps never change the height, while the ceiling itself always can.

Wall searches keep the skylights where they are and count their light. Ceiling
searches keep every wall and window. The history records `target: 'ceiling'`
for a ceiling step, and `target` plus `wall` for a wall step.

**Two drivers, on purpose.** *Light* and *space* are what people describe
first, both have standard measures, and they pull against each other (a deeper
room gets darker unless the windows go higher), which keeps the search honest.

| Axis | Measure | One step on the pad (amount 5) |
| --- | --- | --- |
| Dimmer ↔ Brighter | Average **daylight factor** on a 0.8 m work plane (7 × 6 grid): sky seen through every window on every wall and every skylight (exact view factor, uniform sky, glass τ 0.7; skylights use the closed-form parallel-rectangle factor) plus inter-reflected light (BRE split-flux; a skylight's light reaches the floor first). *Dim < 1 % · Soft 1–2 % · Bright 2–5 % · Very bright > 5 %* | × 1.6 (at least ± 1 %; from a dim room, at least to 2 %) |
| Cozier ↔ Roomier | Volume | × 1.25 |

The centre cell, **Same feel · new take**, keeps both targets and rewards
options that differ from what's there.

**The search** (`viewer/src/generate/`) is a seeded genetic algorithm.
- **Genome (17 genes):** wall offset, ceiling height, and up to 3 windows, each
  with on/off, position, width, sill and head. The **ceiling genome (11
  genes,** `src/generate/ceiling.js`**)** is the height plus up to 2 skylights,
  each with on/off, x, z, width and depth. Both start from the room as built.
- **Repair:** every genome is repaired into a buildable wall: windows don't
  overlap, stay 0.3 m from corners and 0.25 m below the ceiling, and the room
  stays 2.4–12 m.
- **Run:** a population of 40, up to 32 generations, with elitism, tournament
  selection, crossover and mutation that calms down over time.
- **Fitness:** how close the option gets to the requested light and space,
  minus restraint penalties:
  - change no more than needed (much more so when only light was asked for);
    each skylight added, moved or removed costs a little too;
  - don't glaze more than 35 % of the wall, or put skylights in more than
    15 % of the ceiling;
  - prefer even light among options that hit the feel;
  - when the feel is out of reach, still move toward it (so *Dimmer* never
    comes back brighter, and *Cozier* lowers the ceiling as far as it may).
- **Alternatives:** after the main run, two short runs apply *sequential
  niching*. They penalise repeating an idea already chosen, where an idea is
  the space lever (wall / ceiling / both) plus the set of window types. That
  is why the top 3 differ in kind, not just in decimals.
- **Honesty:** when a feel can't be reached from that wall (e.g. *Dimmer* when
  the light comes from walls already built), the dial says so instead of
  presenting a weak match as a success. When there is nothing different to
  offer, it shows fewer than 3 options.

Feel searches start from whatever is on the wall, including windows drawn in
Sketch mode, and may move or resize them. Doorways are kept as they are.

`node viewer/scripts/check-engine.mjs` checks the engine:
- the view factors against Monte Carlo: windows and skylights, for the desk
  (horizontal) and the eyes (vertical);
- 8,000 random genomes repair into valid walls;
- the same seed gives the same top 3;
- every pad cell gives distinct options;
- the median search time;
- per-cell target tables for a blank and a lived-in room;
- for the ceiling: 6,000 random genomes repair into buildable ceilings, the
  search starts as built, every pad cell gives valid, distinct options that
  never add skylight for *Dimmer*, the amount scales the step, and wall
  searches never move or cut through a skylight.

**Performance:** the top-right chips show the mode and render fps with
resolution scale. On
laptops with two GPUs, Chrome often defaults to the integrated one. Set
*Windows Settings → System → Display → Graphics → Google Chrome → High
performance* to use the dedicated GPU, then restart Chrome. Close duplicate
viewer tabs, since each one renders the room.

**Tips for reliable tracking:** keep your palm facing the camera, about
40–80 cm away and inside the dashed box in the camera panel. Rest your elbow on
the desk if you can (less arm fatigue). Pinch so the camera can see the thumb
and index tips meet, and avoid a bright window behind you. A dark room lowers
the webcam frame rate (shown in the panel).

## Foundations (v0.1, still in place)

- **Room:** starts as a 7.2 × 6.0 × 3.0 m box that stretches as walls are
  designed. Unbuilt surfaces are translucent "ghosts" with blueprint edges;
  built ones are solid with real window openings. Every edge and corner gets
  the same soft shading, computed in the shader. The floor shows the daylight
  the search scores (same formula, per pixel), and exposure follows the room's
  average daylight, so *Brighter* also looks brighter.
- **Look controls:** laptop-friendly first-person controls with eased motion.
  Yaw and pitch are kept separate so a headset pose can drive them later.
- **Computer vision (Python):** MediaPipe Hand Landmarker with one input
  model: the **palm center drives the cursor** and a **pinch selects**. Meta
  Quest and Apple Vision Pro hand input work the same way. Palm landmarks are
  the most stable points MediaPipe tracks and they hardly move during a pinch,
  so the cursor stays on target.
  - The cursor is One-Euro filtered: smooth when you hold still, quick when you
    move.
  - The pinch combines two estimates of the thumb-index gap: 3D (works in
    any orientation, noisy depth) and 2D (crisp when the palm faces the
    camera). Both are normalized by palm size. A clear pinch registers on the
    first frame; a borderline one needs two. Release also needs two frames, so
    a wobble can't double-click. The reticle tightens as your fingers close.
  - The click lands where the cursor was about 100 ms before the pinch (before
    the fingers moved). Nothing locks while you're just hovering.
  - Tracking dropouts shorter than 300 ms are bridged, so the laser doesn't
    flicker. When the hand leaves, the pointer hides rather than jumping to
    the mouse.
- **Laser + reticle:** the reticle is a plain white circle *projected* onto
  the room: the surface shader marks every point at a fixed angle off the
  axis from a projector (your hand, or a point just below-right of the eye
  for the mouse) through the hit point, so the ring bends across corners,
  into window reveals and down onto the floor like projected light. In hand
  mode a thin white beam runs from your hand; a pinch sends out a white
  pulse ring. A live `u / v` readout sits beside it, and a white measurement
  grid (0.25 m / 1 m) appears on the surface around the hit point.
- **Area of interest:** a pinned marker with architectural dimension strings
  (offset from the nearest corner, height above the floor), and
  `exchange/selection.json` for Grasshopper:

```json
{
  "surface": "north", "kind": "wall",
  "uv": [2.17, 1.62], "surfaceSize": [7.2, 3.0],
  "point": [-1.43, 3.0, 1.62], "normal": [0, -1, 0],
  "origin": [-3.6, 3.0, 0], "axisU": [1, 0, 0], "axisV": [0, 0, 1],
  "room": {"width": 7.2, "depth": 6.0, "height": 3.0},
  "units": "m", "frame": "rhino-z-up"
}
```

Every change (an approved option, a sketched opening, an undo) rewrites
`exchange/openings.json`. It holds the full list, one entry per window or
doorway, with these fields:
- `type`, `surface`;
- `uv` (lower-left corner on the wall), `width`, `height`, `sill`, `center`;
- the wall frame (`origin`, `axisU`, `axisV`, `normal`);
- `room` with the current (stretched) dimensions.

Coordinates are relative to the room's centre, so Grasshopper's centred room
lines up however the walls have moved.

Skylights are in a separate `skylights` array in the same message (the
`openings` array keeps wall openings only, so the Grasshopper reader is
unchanged). Each has `width` (along `axisU`, east), `depth` (along `axisV`),
`center`, `origin` (its corner), `corners`, and `normal` (down).

`exchange/design.json` holds the full design state:
- the room bounds and which walls and ceiling are built;
- every opening, and a `ceiling` block (height, built or not, who set the
  height, skylights);
- the **history** of approved feel steps. Each step records the feel, its
  targets, the chosen option and its alternatives, and the search stats
  (options scored, generations, best and mean fitness per generation). That
  is enough to document or replay how the room was designed.

`point`, `normal`, `origin`, and the axes are already in **Rhino's Z-up frame**,
so a Grasshopper definition can build a plane straight from
`origin + axisU·u + axisV·v` with normal `normal`.

## Grasshopper (Rhino 8)

`start.ps1` opens Rhino with `grasshopper/open_in_rhino.py`, which switches the
document to meters, opens `generative_design.ghx` in Grasshopper and frames the
room in a perspective view. Put Rhino and the browser side by side: every
opening committed in the viewer is rebuilt in Rhino within about half a second.

By hand: open Rhino 8 (Meters), run `Grasshopper`, open
`grasshopper/generative_design.ghx`.

The definition, left to right:

| Group | Component | What it does |
| --- | --- | --- |
| 1 · Viewer | **OPENINGS** + `live` toggle | Reads `exchange/openings.json`; while `live` is on, re-runs the definition whenever the file changes. Outputs one rectangle per window / doorway, on its wall. |
| Parameters | sliders | wall thickness · frame profile · max pane width |
| 2 · Elements | **WINDOW** | Frame centred in the wall, mullions so no pane is wider than *max pane width*, a transom above 1.8 m, glass and an outside sill. |
| | **DOORWAY** | A carved opening: timber lining (jambs + head) and a threshold. Warns below ~0.815 m clear width or ~2.03 m height. |
| 3 · Room | **ROOM** | Walls with real thickness, built outward from the viewer's room; every opening is cut with a boolean. |
| 4 · Display | Custom Previews | Materials for walls, frames, glass, sills and linings. |
| 5 · Export | **EXPORT 3DM** + button | Writes `rhino/generative_design.3dm` (meters, a layer + material per element). |

`generative_design.ghx` is the hand-edited source of truth: move components,
edit canvas text, tweak sliders freely. When opened via `start.ps1` (or
`open_in_rhino.py`) it **auto-saves** about 2-4 s after each edit
(`autosave.py`), so nothing is lost; Ctrl+S works as usual too.

Each component is a **Python 3 Script** whose source lives in
`grasshopper/scripts/*.py`. To change one, edit the file and push the code
into the existing definition. This only replaces code and keeps your layout:

```
_-RunPythonScript "<project>/grasshopper/sync_scripts.py"
```

`build_definition.py` generates a brand-new definition from scratch. It
refuses to overwrite an existing `.ghx`; delete or rename the file first if
you really want a clean rebuild.

## Roadmap (next chunks)

1. **Shading as genes:** merge the adaptive shading systems (facade / roof,
   sun-aware, *shade me / light me*) into the genome, with sun and shadow.
2. **More rooms:** grow the plan by adding rooms off a built wall; a
   *Connected* driver between them.
3. **More feels, carefully:** *Warmer / Cooler* (needs sun + climate),
   *Private / Open* (needs outside context).
4. **Grasshopper search archive:** a hand-placed component that reads
   `design.json` and lays out every approved step and its alternatives in Rhino.
5. **XR:** WebXR session for Quest (hand tracking replaces the webcam); the
   feel dial is already a 3D panel docked to the camera.

## Project layout

```
vision/        hand_server.py · gestures.py · filters.py · models/
viewer/        Vite + Three.js app (src/main.js is the entry point)
               src/generate/   the engine: model · genome · metrics · search ·
                               targets · describe · worker (no three.js; runs in Node)
               src/feel.js     the loop (pad -> search -> playback -> top 3 -> build)
               src/feelPanel.js  the always-on instrument (dial + wings, every step)
               src/feelDial.js   the dial's shader (thermal spider diagram, layers)
               src/generate/feelField.js  how it feels from here (rays, light, space)
               scripts/check-engine.mjs   engine checks
exchange/      runtime hand-off files between the viewer and Grasshopper
grasshopper/   generative_design.ghx · scripts/ (component sources) ·
               sync_scripts.py · autosave.py · open_in_rhino.py ·
               build_definition.py (first-time generator)
rhino/         generative_design.3dm (written by the Export 3DM button)
```
