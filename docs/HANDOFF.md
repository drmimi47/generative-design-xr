# Architecture as Interaction: handoff and presentation brief

This document gets a teammate who has never seen the project up to speed (Parts 1–4) and gives the facts, story, visuals to capture and style for the final presentation deck (Part 5). It describes the project as it stands on 20 December 2026.

---

## Part 1 · The project in one paragraph

*Architecture as Interaction* is a design tool where you shape a room by saying how it should **feel**, not by drawing it. You stand inside a plain, sunlit 3D room in the browser. On a radial dial you pick a direction (**Brighter, Dimmer, Roomier, Cozier**, or a mix). How far from the centre you point sets how strong the change is. A genetic algorithm then searches several hundred to about 1,500 variants of the wall you face (or of the ceiling): how far the wall moves, the ceiling height, the wall's finish, and up to three windows (or two skylights), all snapped to buildable sizes. Each variant is scored on two standard, explainable measures: average **daylight factor** and room **volume**. You watch the room morph through the improving designs, then choose from three genuinely different options. Approved parts turn from ghosted to solid and constrain every later search, so the room materialises out of intentions. Two trays beside the dial add more: **materials** for every surface, scored for the site's climate, and **opening systems** (perforated screens, fins, louvers, folding panels, waffle grids) that evolve as you walk and dim the daylight by what they actually block. You can walk through doorways into new rooms to grow a whole plan. Each approved design is rebuilt live in **Rhino + Grasshopper** as real architecture: thick walls in each material's real thickness, cut openings, framed windows with the systems' patterns, doorways, exported to 3DM. You point with a mouse or with your hand, tracked by a webcam.

---

## Part 2 · Try it

**Live test site (mouse mode, nothing to install):** https://drmimi47.github.io/generative-design-xr/
The site redeploys automatically on every push to `main` (see `.github/workflows/pages.yml`); the engine checks must pass first.

| Action | How |
|---|---|
| Start | Click **Enter** (or press Enter or Space) |
| Look around | Drag the mouse, scroll with two fingers, use the arrow keys, or rest the cursor at a screen edge |
| Walk | W A S D (hold Shift to hurry). Walk through doorways or unbuilt (ghost) walls into a new room; `G` toggles this, `R` recentres |
| Change how the room feels | Face a wall (or look up at the ceiling), then click the dial at the bottom. The direction is the feel; the distance from the centre is the strength. The centre gives "same feel, new take" |
| Compare options | Hover the A / B / C chips: the room previews each one |
| Narrow a pick (optional) | Small chips appear after a pick: Even / Dramatic, Taller / Deeper, Lower / Closer |
| Build | Click a chip. **Again** re-runs the search; **Discard** cancels |
| Edit directly | Point at an edge until it lights up (a window side, sill or head, a skylight side, a wall's floor line, a wall–ceiling line), then click, move and click again |
| Undo / cancel | `Backspace` (or `Delete`) / `Esc` |
| Daylight map | `L`: false colour on the floor, with lines at 2 % and 5 % |
| Buildable rules | `3`: on by default (standard sizes, 15 cm module); off gives free sizes |
| Materials (tray, bottom right) | Point at a wall, the floor or the ceiling, then pick a material; pick it again to take it off. **All walls** copies it to the four walls, **Clear** takes every material off. The climate row (Arid, Humid, Mild, Cold) sets the site. `M` shows or hides the tray |
| Opening systems (tray, bottom left) | **Evolve** (`T`): every window and skylight gets a system, and a new generation every 3 steps you walk. ‹ / › (`B` / `N`) step back or forward a generation; **Plain** takes the systems out |
| Time of day (left tray, Sun row) | Morning, Afternoon (the default) or Evening: moves the sun patches, shafts and the systems' shadows |
| New rooms (left tray, Rooms row) | **New**: three connected, fully built rooms with random sizes and openings. **Preset**: the same three rooms every time |
| Hand tracking | `C` turns the camera on. Aim with your palm and pinch to click; the trays work by hand too |

Over a tray, hover a dot in its strip to read what it stands for (a gene of the system you face, or a quality of the material). On-screen dimensions read in feet and inches; the engine and the exchange files work in metres.

On the hosted site, hand tracking and the live Rhino link are off, because both need the local Python server. Everything else works.

**Full setup** (Windows, Rhino 8, webcam): from the repo root, run `powershell -ExecutionPolicy Bypass -File setup.ps1` once, then `.\start.ps1`. Use `.\start.ps1 -NoRhino` for the web viewer only (http://localhost:5173), and `-Camera 1` for another webcam. Press `C` in the viewer to turn the camera on.

### Footage and stills
- **`?film`** (for example http://localhost:5173/?film): full resolution, held steady (no adaptive drop mid-shot), with no fps chip and no toasts. The trays move in so they stay whole when the recording is cut to 16:9 from a wider window.
- **The director** (`viewer/src/director.js`, `window.director` in the console) drives the viewer through the same inputs a person uses, so a take can be shot again and come out the same: `enter()`, `walkTo(x, z)`, `path(points)`, `turnTo(yaw, pitch)`, `face('north')`, `aim({ wall, u, v } | { dial, amount } | { chip: 'B' } | { el: '#gen-live' })`, `click()`, `pick('bright', 6)`, `press(selector)`, `key('t')`, `waitFor(test)`. `record()` / `stopRecording()` capture a walk made by hand and `play(take)` walks it again; `save` / `load` keep takes in the browser.
- **Self-running shots:** `?film&shot=<name>` plays `viewer/scripts/shots/<name>.js` (`walkthrough`, `walkthrough-2`, `analysis`) on its own. `stills.js` and `stills-2.js` make the archive stills (run them in the page console; their headers say how). The page first fills with magenta (a mark for cutting the recording), and each step is logged by the dev server.
- **Stills:** `await director.still('name')` saves one frame 3000 px tall (the archive minimum) as a PNG; pass `{ pose: { position, target, fov } }` for a free camera such as an aerial, and `{ cursor: false }` to leave out the cursor's ring. The canvas is captured, not the DOM trays.
- Shots and stills need the dev server (`npm run dev`): its `/__shot` and `/__capture` endpoints (`viewer/vite.config.js`) write to `final-deliverables/captures/`, next to the repo, never committed.

---

## Part 3 · How it works

```
Browser viewer (Three.js, viewer/)              Python (vision/)               Rhino 8 + Grasshopper (grasshopper/)
  feel dial → genetic search (Web Worker)          hand_server.py                 OPENINGS reads exchange/openings.json
  → top 3 → approve                    ──ws──▶     webcam hand tracking  ──▶      ROOM: thick walls (per material), cut openings
  materials + climate, opening systems              writes exchange/*.json        WINDOW: frames, glass or screens; DOORWAY: linings
  room model, daylight shader, walk-through                                        EXPORT 3DM → rhino/generative_design.3dm
```

### The generative loop
1. **Goal.** The dial turns a feel into targets.
   - One light step multiplies the daylight factor by ×1.6.
   - One space step multiplies the volume by ×1.25.
   - The amount (1–10) scales the number of steps: 5 is one step, 10 is two.
2. **Genome.** For the wall you face, the genes are:
   - wall offset (stretch out or pull in);
   - ceiling height;
   - the wall's finish: as built, or a material at least a visible step lighter or darker (reflectance ± 0.15). A finish is a light lever: a lighter wall bounces more daylight in, so "Brighter" can answer with a finish as well as with glass;
   - for each of up to 3 windows: on/off, position, width, sill and head.

   A ceiling search uses the height and up to 2 skylights instead. The genome is repaired into a valid, buildable design:
   - a 15 cm module;
   - a catalogue of standard window widths (0.6–3.6 m);
   - standard sills (0, 45, 90, 150 cm);
   - 60 cm piers between windows.
3. **Search.** A seeded genetic algorithm, in a Web Worker:
   - population 40, up to 32 generations;
   - tournament selection, crossover, and mutation that calms over time;
   - elitism and early stopping on a plateau.

   Two short extra runs (population 24, 12 generations) then look for alternatives, with a penalty for repeating an idea already chosen (sequential niching). The result is three genuinely different options, A, B and C. A search evaluates about 650–1,500 designs (typically 700–900) in a few tens of milliseconds.
4. **Fitness.** The error from the light and space targets (in log space), minus restraint penalties:
   - change size;
   - excess glazing;
   - a new finish, which costs more when the material suits the site's climate poorly;
   - touching a lever the pick didn't ask for. A pure "Brighter" pick never moves the wall, and only ever lightens a finish ("Dimmer" only darkens it). A pure "Roomier" or "Cozier" pick holds daylight steady and never refinishes the wall.
5. **Choice.** The person makes the final call. The approved part becomes solid and locked, and constrains later searches. Undo reverts it.

### The two measures
- **Light: average daylight factor (DF %)** on a 0.8 m work-plane grid.
  - The sky component is the exact view factor of an overcast sky through every opening (glass τ = 0.7).
  - Bounced light is the BRE split-flux estimate. Its reflectances come from the room's materials, area-weighted; a surface with no material keeps the original neutral values, so a plain room scores exactly as before.
  - An opening with a system in it counts at what the system lets through (see below).
  - Bands: < 1 % dim · 2 % adequately daylit · ≥ 5 % very bright.
  - The floor shader evaluates the same formula per pixel, so **what you see on the floor is what gets scored**.
- **Space: volume (m³)**, shown with floor area and ceiling height.

### Materials and climate
Code: `viewer/src/materialsPanel.js` (the tray) and `viewer/src/generate/materials.js` (the data, the climate model).
- Twelve materials: drywall, concrete, brick, CMU, stone, timber, CLT, steel, bamboo, mycelium, rammed earth and hempcrete. Each has a reflectance from lighting handbooks (CIBSE LG10, IES), a real colour drawn toned down to the clay look, its joint pattern and texture at real scale, a typical wall thickness for Rhino, and four qualities shown as dots (Cool–Warm, Raw–Refined, Light–Heavy, Industrial–Natural).
- Four climates: hot-dry, hot-humid, temperate (the default) and cold. Each material has three thermal properties (thermal mass, insulation, how it copes with damp), and each climate weights them; the result is a fit from 0 to 1, banded Good (≥ 60 %), Fair (≥ 40 %) or Poor. The room's fit is the area-weighted fit of its surfaces. It is a simple, explainable model, not a simulation.
- On the tray, each material's button fades by how poorly it suits the climate, and its title says why. The tray's foot shows the room's daylight and climate fit.
- A material change is a step like any other: undoable, and recorded in the history. The climate is a setting for the whole world, not a step.
- The search's finish gene uses the same catalogue and the same climate fit (`generate/genome.js`, `generate/search.js`).

### Opening systems
Code: `viewer/src/openings/` (`systems.js` the geometry, `layer.js` the systems in the world, `openness.js` the measurement, `panel.js` the tray).
- Six parametric systems: attractor perforation, Voronoi screen, kinetic folding panels, rotating fins, horizontal louvers and a waffle grid. Each is built from 5–7 genes (0..1). Fins and louvers go in windows only, the waffle grid in skylights only; the rest go in both. Doorways and floor-level openings you can walk through stay clear.
- They respond to the room: attractors can follow where you stand, and blades can turn with the sun. They cast real sun shadows into the room.
- **Evolve:** every 3 steps you walk (a step is 0.7 m), every opening's genes mutate, now and then taking up another system, and it morphs into its next generation. Up to 50 earlier generations are kept for ‹ (back).
- **Measured openness:** once a system settles, how much sky it lets through is measured from its geometry: its triangles are projected onto the opening straight out (counted double) and along four directions 40° off it, and the share of a 40 × 30 grid left uncovered is its openness (0 solid, 1 clear). It goes on the design as `state.screens`, and `generate/metrics.js` scales that opening's daylight, direct and bounced, by it. A denser generation makes the room dimmer in the numbers as well as to the eye, and the feel search starts from the room as it is. A window the search tries out takes the room's average openness.
- The tray's caption shows the system you face and how open it is.

### Sun and time of day
`viewer/src/sunlight.js` `SUN_TIMES`: morning (9:00, from the east-southeast, 33° up), afternoon (13:30, south-southwest, 35°, the default) and evening (16:30, west, 16°), for about 40° north at the equinox, with north where the walls' names say. Only the direct sun moves: the sun patches, the light shafts, the systems' blades and shadows. The daylight factor stays an overcast-sky measure, the same at any hour.

### The trays and the hand
The bottom of the view is one curved console: the dial in the middle, the Openings tray on the left (with the Sun and Rooms rows) and the Materials tray on the right (`viewer/index.html`). The trays are angled in toward you and swing with the dial as you turn (`viewer/src/ui/sway.js`). With the camera on, the hand reaches them too (`viewer/src/ui/handUI.js`): over a tray, a ring follows the hand instead of the laser into the room, buttons light as they do under the mouse, and a pinch presses them. The director's scripted cursor works the same way.

### The walk-through world
Rooms sit on an endless plane, like chunks in a voxel game. Walking through a floor-level opening (at least 0.6 m wide and 1.9 m tall) or a ghost wall spawns or enters the neighbouring room, which shares the wall.

### The data handed to Grasshopper
All coordinates are metres. Rhino is Z-up; the viewer converts from its Y-up frame. The vision server writes each message the viewer sends; it accepts messages up to 16 MB, since `openings.json` carries the systems as meshes.

| File (in `exchange/`, git-ignored) | Contents |
|---|---|
| `openings.json` | What Grasshopper builds: the interior room size; every window and doorway rectangle, centred on the room; `skylights` (not built in Rhino yet: the Rhino room has no roof); `materials` (per surface: name, reflectance, thickness, colour, climate fit, or null); `climate`; and `screens`, the system in each window as a triangle mesh with its window's centre, the system's name and how open it is (empty when the systems are off) |
| `design.json` | The full design state and the history: every request, its targets, the chosen option and the search statistics, plus material steps; the materials with the room reflectances the score used; the climate with each surface's fit; and `openingSystems` (each opening's system, genes and openness) |
| `world.json` | Every room in the walk-through world |

The room you stand in is sent on every approval, edit, material step and undo, when the climate changes, when you enter a room you have shaped, on reconnecting, and again when a new generation of systems has been measured. Walking into an untouched ghost room does not send it.

---

## Part 4 · The Grasshopper definition (for the GH-user audience)

`grasshopper/generative_design.ghx` is hand-edited (layout, labels, slider values). **Don't regenerate it.** To push Python edits from `grasshopper/scripts/*.py` into it, run `sync_scripts.py` inside Rhino. The input geometry and test file are in `rhino/generative_design.3dm`. The canvas is in five labelled groups: 1 · Viewer, 2 · Elements, Parameters, 3 · Room, 4 · Display, 5 · Export.

| Component | Inputs (type · description) | Outputs |
|---|---|---|
| **OPENINGS** | `path` (str, optional) · location of openings.json<br>`live` (bool) · watch the file and rebuild on change | `window_rects`, `door_rects` (Rectangle3d; plane X along the wall, Y up, Z into the room, origin at the lower-left corner)<br>`width`, `depth`, `height` (float, m)<br>`info` (lists each surface's material, the climate and the screens) |
| **ROOM** | `width`, `depth`, `height` (float, m)<br>`openings` (list of Rectangle3d · window_rects + door_rects)<br>`wall` (float · wall thickness, m, for walls with no material) | `walls` (Breps, openings cut)<br>`floor` (Brep)<br>`preview`, `colours` (wire both into one Custom Preview: G ← preview, M ← colours)<br>`info` |
| **WINDOW** | `rects` (Rectangle3d)<br>`wall` (float)<br>`profile` (float · frame member width)<br>`max_pane` (float · widest pane before a mullion) | `frames`, `glass`, `sills` (Breps; `sills` also carries the screens)<br>`info` |
| **DOORWAY** | `rects` (Rectangle3d)<br>`wall` (float)<br>`lining` (float) | `linings`, `thresholds` (Breps)<br>`info` (with clearance warnings) |
| **EXPORT 3DM** | `walls`, `floor`, `frames`, `glass`, `sills`, `linings`, `thresholds` (Breps)<br>`export` (bool button)<br>`path` (str, optional) | Layered 3DM file<br>`info` |

**Materials in Rhino.** OPENINGS shares each surface's material and the climate with the other components through `sc.sticky`, so no extra wires are needed. ROOM builds a wall with a material at that material's assembly thickness (one brick 0.215 m, CLT 0.16 m, rammed earth 0.45 m …); a wall with none keeps `wall`. WINDOW centres its frame, and DOORWAY runs its lining, through that thickness. ROOM's live preview shows each surface textured at true size from `grasshopper/textures/` (made by `node viewer/scripts/make-textures.mjs`), or in the material's flat colour without a texture. EXPORT 3DM puts each material on its own layer (for example `Room::Walls::Brick`) with a textured render material embedded in the file, and tags each object with user text (material, reflectance, thickness_m, climate, climate_fit).

**Opening systems in Rhino.** With Evolve on, OPENINGS reads `screens` from openings.json and hands them to WINDOW the same way. A window with a system gets that very pattern in place of its glass and mullions; its outer frame and sill stay. The screens come out with `sills`, and EXPORT 3DM puts them on the `Window::Screen` layer, tagged with the system's name. Skylights and their systems are not built in Rhino yet. To bring your own shading or panelling into the definition, take `window_rects` / `door_rects`: each rectangle's plane gives the opening's position, orientation and size, and its Z axis points into the room.

**About the brief's "Rhino/Grasshopper/Python" requirement:**
- The search runs in the browser so it can be interactive and immediate: one search takes milliseconds.
- Grasshopper is the architecture builder and the deliverable: it turns each approved design into real geometry and a 3DM.
- The instructor confirmed that Grasshopper may play this role.
- Say this plainly in the deck and the report.

---

## Part 5 · Brief for building the presentation deck

### Course context
- Generative design course. The brief is to use Rhino, Grasshopper and Python to create a design tool that solves a physical, geometric design problem or automates a design process, at any scale.
- **Final deliverables:**
  - the GHX file, with inputs and outputs labelled;
  - the 3DM file with any test geometry;
  - a Medium report on the class publication;
  - a 30–60 s video (1920×1080 MP4);
  - 5–10 archive images (raster at least 3000 px on the shortest side, or vector PDF/AI);
  - all submitted as one ZIP.
- **Report audience:** an experienced Grasshopper user who needs to know what the tool is for, how to fit it into their workflow, its expected inputs (with type and description) and its outputs. The deck should serve the same reader.
- **Video story:** the problem, the model setup, visualisations of the optimisation process, and an analysis of the results. The deck should follow the same arc.

### The story (suggested slide outline, about 12–15 slides, 16:9)
1. **Title.** *Architecture as Interaction*: design a room by how it should feel. One hero image: the ghosted room with the dial.
2. **The problem.** Parametric tools make you specify geometry (one input gives one output). People describe space by how it feels ("brighter", "roomier"), and early design is about intent, not dimensions.
3. **The idea.** State a feel → the system generates and scores options → you choose → the room materialises. Two gestures only: aim and pinch (or click).
4. **The interface.**
   - The feel dial: four directions and their diagonals; distance from the centre is the strength.
   - The dashed outline is the promise: the predicted result passes through your cursor.
   - Optional refinements stay light, so it is generative, not parametric.
   - The two trays either side: what the openings hold (left) and what the surfaces are made of (right).
5. **Measuring feel.**
   - Daylight factor and volume: standard, explainable measures.
   - Note that they conflict: a deeper room gets darker unless the windows go higher. That conflict is why a search is needed.
   - Materials and screens change the light too: a white wall bounces more, a dense screen lets less through.
6. **The model setup.** The genome table (wall offset, ceiling, the wall's finish, up to 3 windows with five genes each), buildable rules, and constraints from approved parts.
7. **The optimisation.**
   - The GA loop diagram: population → score → select → breed → repeat, then niching for three distinct options.
   - Key numbers: population 40, ≤ 32 generations, about 650–1,500 evaluations, tens of milliseconds per search.
8. **Watching it think.** Frames of the room morphing through the improving best design, with the progress sweep on the dial's rim.
9. **Choosing.** A, B and C side by side, each with its caption, daylight and volume.
10. **Results / analysis.** Before and after for a few picks:
    - Brighter: DF rises, size unchanged (sometimes with a lighter finish).
    - Roomier: volume rises, DF held.
    - A diagonal: both change.

    Point out the side-effect rules: a pick changes only what it asks for.
11. **Materials and climate.** The same room in brick and in white drywall, with its daylight; the four climates and how the fit changes the tray and the search's choice of finish.
12. **Evolving openings.** The six systems, a generation morphing into the next as you walk, and the measured openness dimming the daylight.
13. **Growing a plan.** The walk-through world: walk through a doorway, and a new room appears sharing the wall. Show a small multi-room plan.
14. **From intent to architecture.**
    - The Grasshopper definition: OPENINGS → ROOM / WINDOW / DOORWAY → EXPORT 3DM.
    - Include the input/output table from Part 4.
    - Show the Rhino model with thick walls in their materials, frames, glass and the systems' screens.
15. **Workflow integration.** How a Grasshopper user would use it: run the viewer, explore by feel, approve, then take the live geometry into their own definition through the `window_rects` / `door_rects` outputs, the layered 3DM and the user text on each object.
16. **Hand tracking.** A webcam pinch replaces the mouse, on the room, the dial and the trays; it is a step toward XR and headsets.
17. **Next steps.**
    - the opening systems as genes in the feel search, not only a layer that evolves as you walk;
    - more feels: warm/cool, private/open, needing sun and context;
    - skylights, their systems and a roof in Rhino;
    - a WebXR headset;
    - archiving the search in Rhino.

The outline is now 17 slides; merge 11 and 12, or 15 and 16, to stay near 15.

### Visuals to capture
Most can be captured from the live site; the Rhino views need the full setup. Capture at 1920×1080 or larger, and at least 3000 px on the shortest side for the archive images (`director.still()` on the dev server; see Part 2). Record footage with `?film`.
- The empty ghost room with the dial (the title shot).
- Pointing at the dial: the dashed preview passing through the cursor arc (zoomed).
- Mid-search: the room morphing, with the rim progress sweep.
- The A / B / C comparison with the dimensions.
- The daylight map (`L`), before and after a Brighter pick.
- A built wall with openings and light shafts.
- The same room in two materials, and the Materials tray with a climate picked.
- The opening systems mid-morph, and their shadows at morning and evening sun.
- The walk-through world: standing in a doorway, the next room appearing.
- Grasshopper: the canvas with labelled groups.
- Rhino: the exported room (thick walls, frames, glass, screens, textured materials), shaded and rendered.

### Visual style (match the tool)
- **Palette:** white and light grey "arctic" matte, like a Rhino or 3ds Max clay render, on soft light backgrounds.
- **Colour:** in the interface, none except the dial's four feel colours, used only to label feels:
  - Brighter: gold `#ffcc40`;
  - Roomier: cyan `#1fc0da`;
  - Dimmer: violet `#6f5cff`;
  - Cozier: terracotta `#f0603a`.

  Materials show in the room as their own colours, toned down to the clay look.
- **Type:** one clean grotesque (Helvetica, Arial or Inter), sentence case, generous white space.
- **Lines:** thin outlines, no drop shadows, no gradients except the dial, no stock icons or "AI-looking" decoration.
- **Diagrams:** thin black or white lines, architectural-drawing feel.

### Facts to keep accurate
- Feels: Brighter, Dimmer, Roomier, Cozier, plus diagonals. The centre gives "same feel, new take".
- Measures: average daylight factor (%), volume (m³). The bands are < 1 % dim, 2 % daylit and ≥ 5 % very bright.
- Steps: light ×1.6 per step, space ×1.25 per step, amount 1–10 (5 is one step).
- GA: population 40, up to 32 generations, early stop, two alternative runs (24 × 12) with niching, three options; about 650–1,500 evaluations per search.
- Buildable rules:
  - 15 cm module;
  - standard window widths 0.6–3.6 m;
  - sills at 0, 45, 90 and 150 cm;
  - 60 cm piers between windows.
- Materials: 12, with handbook reflectances that feed the daylight score. Climates: 4 (hot-dry, hot-humid, temperate, cold); fit bands Good ≥ 60 %, Fair ≥ 40 %, Poor below.
- Opening systems: 6; a new generation every 3 steps (0.7 m each) with Evolve on; openness measured from the geometry scales each opening's daylight.
- Sun: morning, afternoon, evening; visual only, the daylight factor stays overcast.
- Walk-through rule: an opening at the floor, at least 0.6 m wide and 1.9 m tall, can be walked through.
- Stack:
  - Three.js and Vite (browser);
  - Python, OpenCV and MediaPipe (hand tracking server);
  - Rhino 8 and Grasshopper with Python 3 components.
- Team: Patrick Rodriguez (the feel-driven tool: dial, search, walk-through world, hand tracking, Grasshopper link); Justin Zhu (materials, climate and the materials export to Rhino); Joosung Kim (the adaptive opening systems that evolve as you walk, the Openings tray, and the three-room presets). Credit all three.
