# Architecture as Interaction: handoff and presentation brief

This document has two jobs:

1. Get a teammate who has never seen the project up to speed (Parts 1–4).
2. Give that teammate's Claude everything it needs to build the final presentation deck (Part 5). It doesn't contain the deck itself, only the facts, the story, the visuals to capture and the style.

---

## Part 1 · The project in one paragraph

*Architecture as Interaction* is a design tool where you shape a room by saying how it should **feel**, not by drawing it. You stand inside an untextured, sunlit 3D room in the browser. On a radial dial you pick a direction (**Brighter, Dimmer, Roomier, Cozier**, or a mix). How far from the centre you point sets how strong the change is. A genetic algorithm then searches about 1,400–1,900 variants of the wall you face (or of the ceiling): how far the wall moves, the ceiling height, and up to three windows or skylights, all snapped to buildable sizes. Each variant is scored on two standard, explainable measures: average **daylight factor** and room **volume**. You watch the room morph through the improving designs, then choose from three genuinely different options. Approved parts turn from ghosted to solid and constrain every later search, so the room materialises out of intentions. You can walk through doorways into new rooms to grow a whole plan. Each approved design is rebuilt live in **Rhino + Grasshopper** as real architecture: thick walls, cut openings, framed windows and doorways, exported to 3DM. You point with a mouse or with your hand, tracked by a webcam.

---

## Part 2 · Try it

**Live test site (mouse mode, nothing to install):** https://drmimi47.github.io/generative-design-xr/
The site redeploys automatically on every push to `main` (see `.github/workflows/pages.yml`).

| Action | How |
|---|---|
| Start | Click **Enter** (or press Enter) |
| Look around | Drag the mouse, or use the arrow keys |
| Walk | W A S D. Walk through doorways or unbuilt (ghost) walls into a new room; `G` toggles this, `R` recentres |
| Change how the room feels | Face a wall (or look up at the ceiling), then click the dial at the bottom. The direction is the feel; the distance from the centre is the strength. The centre gives "same feel, new take" |
| Compare options | Hover the A / B / C chips: the room previews each one |
| Narrow a pick (optional) | Small chips appear after a pick: Even / Dramatic, Taller / Deeper, Lower / Closer |
| Build | Click a chip. **Again** re-runs the search; **Discard** cancels |
| Edit directly | Point at an edge until it lights up (a window side, sill or head, a wall's floor line, a wall–ceiling line), then click, move and click again |
| Undo / cancel | `Backspace` / `Esc` |
| Daylight map | `L`: false colour on the floor, with lines at 2 % and 5 % |

On the hosted site, hand tracking and the live Rhino link are off, because both need the local Python server. Everything else works.

**Full setup** (Windows, Rhino 8, webcam): from the repo root, run `powershell -ExecutionPolicy Bypass -File setup.ps1` once, then `.\start.ps1`. Use `.\start.ps1 -NoRhino` for the web viewer only. Press `C` in the viewer to turn the camera on.

---

## Part 3 · How it works

```
Browser viewer (Three.js, viewer/)              Python (vision/)               Rhino 8 + Grasshopper (grasshopper/)
  feel dial → genetic search (Web Worker)          hand_server.py                 OPENINGS reads exchange/openings.json
  → top 3 → approve                    ──ws──▶     webcam hand tracking  ──▶      ROOM: thick walls, boolean-cut openings
  room model, daylight shader, walk-through         writes exchange/*.json        WINDOW / DOORWAY: frames, glass, linings
                                                                                   EXPORT 3DM → rhino/generative_design.3dm
```

### The generative loop
1. **Goal.** The dial turns a feel into targets.
   - One light step multiplies the daylight factor by ×1.6.
   - One space step multiplies the volume by ×1.25.
   - The amount (1–10) scales the number of steps.
2. **Genome.** For the wall you face, the genes are:
   - wall offset (stretch out or pull in);
   - ceiling height;
   - for each of up to 3 windows: on/off, position, width, sill and head.

   A ceiling search uses skylights and height instead. The genome is repaired into a valid, buildable design:
   - a 15 cm module;
   - a catalogue of standard window widths (0.6–3.6 m);
   - standard sills (0, 45, 90, 150 cm);
   - 60 cm piers between windows.
3. **Search.** A seeded genetic algorithm:
   - population 40, up to 32 generations;
   - tournament selection, crossover, and mutation that calms over time;
   - elitism and early stopping on a plateau.

   Two short extra runs then look for alternatives, with a penalty for repeating an idea already chosen (sequential niching). The result is three genuinely different options, A, B and C.
4. **Fitness.** The error from the light and space targets (in log space), minus restraint penalties:
   - change size;
   - excess glazing;
   - touching a lever the pick didn't ask for. A pure "Brighter" pick never moves walls, and a pure "Roomier" pick holds daylight steady.
5. **Choice.** The person makes the final call. The approved part becomes solid and locked, and constrains later searches. Undo reverts it.

### The two measures
- **Light: average daylight factor (DF %)** on a 0.8 m work-plane grid.
  - The sky component is the exact view factor of an overcast sky through every opening (glass τ = 0.7).
  - Bounced light is the BRE split-flux estimate.
  - Bands: < 1 % dim · 2 % adequately daylit · ≥ 5 % very bright.
  - The floor shader evaluates the same formula per pixel, so **what you see on the floor is what gets scored**.
- **Space: volume (m³)**, shown with floor area and ceiling height.

### The walk-through world
Rooms sit on an endless plane, like chunks in a voxel game. Walking through a floor-level opening (at least 0.6 m wide and 1.9 m tall) or a ghost wall spawns or enters the neighbouring room, which shares the wall.

### The data handed to Grasshopper
All coordinates are metres. Rhino is Z-up; the viewer converts from its Y-up frame.

| File (in `exchange/`, git-ignored) | Contents |
|---|---|
| `openings.json` | Interior room size, plus every window and doorway rectangle, centred on the room. This is what Grasshopper builds |
| `design.json` | The full design state and the search history: request, targets, chosen option, search statistics |
| `world.json` | Every room in the walk-through world |

---

## Part 4 · The Grasshopper definition (for the GH-user audience)

`grasshopper/generative_design.ghx` is hand-edited (layout, labels, slider values). **Don't regenerate it.** To push Python edits from `grasshopper/scripts/*.py` into it, run `sync_scripts.py` inside Rhino. The input geometry and test file are in `rhino/generative_design.3dm`.

| Component | Inputs (type · description) | Outputs |
|---|---|---|
| **OPENINGS** | `path` (str, optional) · location of openings.json<br>`live` (bool) · watch the file and rebuild on change | `window_rects`, `door_rects` (Rectangle3d; plane X along the wall, Y up, Z into the room, origin at the lower-left corner)<br>`width`, `depth`, `height` (float, m)<br>`info` |
| **ROOM** | `width`, `depth`, `height` (float, m)<br>`openings` (list of Rectangle3d)<br>`wall` (float · wall thickness, m) | `walls` (Breps, openings cut)<br>`floor` (Brep)<br>`info` |
| **WINDOW** | `rects` (Rectangle3d)<br>`wall` (float)<br>`profile` (float · frame member width)<br>`max_pane` (float · widest pane before a mullion) | `frames`, `glass`, `sills` (Breps)<br>`info` |
| **DOORWAY** | `rects` (Rectangle3d)<br>`wall` (float)<br>`lining` (float) | `linings`, `thresholds` (Breps)<br>`info` (with clearance warnings) |
| **EXPORT 3DM** | `walls`, `floor`, `frames`, `glass`, `sills`, `linings`, `thresholds` (Breps)<br>`export` (bool button)<br>`path` (str, optional) | Layered 3DM file<br>`info` |

**Where shading plugs in:** the shading systems for the openings are being added by a teammate. They hook into `window_rects` / `door_rects`: each rectangle's plane gives the opening's position, orientation and size, and its Z axis points into the room. Treat that part of the deck as **in progress** unless the teammate confirms it's merged.

**About the brief's "Rhino/Grasshopper/Python" requirement:**
- The search runs in the browser so it can be interactive and immediate: one search takes milliseconds.
- Grasshopper is the architecture builder and the deliverable: it turns each approved design into real geometry and a 3DM.
- The instructor confirmed that Grasshopper may play this role.
- Say this plainly in the deck and the report.

---

## Part 5 · Brief for building the presentation deck

> **Paste this part (or the whole file) into Claude and ask it to build the deck.** A suggested prompt is at the end.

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
5. **Measuring feel.**
   - Daylight factor and volume: standard, explainable measures.
   - Note that they conflict: a deeper room gets darker unless the windows go higher. That conflict is why a search is needed.
6. **The model setup.** The genome table (wall offset, ceiling, up to 3 windows with five genes each), buildable rules, and constraints from approved parts.
7. **The optimisation.**
   - The GA loop diagram: population → score → select → breed → repeat, then niching for three distinct options.
   - Key numbers: population 40, ≤ 32 generations, about 1,400–1,900 evaluations, milliseconds per search.
8. **Watching it think.** Frames of the room morphing through the improving best design, with the progress sweep on the dial's rim.
9. **Choosing.** A, B and C side by side, each with its caption, daylight and volume.
10. **Results / analysis.** Before and after for a few picks:
    - Brighter: DF rises, size unchanged.
    - Roomier: volume rises, DF held.
    - A diagonal: both change.

    Point out the side-effect rules: a pick changes only what it asks for.
11. **Growing a plan.** The walk-through world: walk through a doorway, and a new room appears sharing the wall. Show a small multi-room plan.
12. **From intent to architecture.**
    - The Grasshopper definition: OPENINGS → ROOM / WINDOW / DOORWAY → EXPORT 3DM.
    - Include the input/output table from Part 4.
    - Show the Rhino model with thick walls, frames and glass.
13. **Workflow integration.** How a Grasshopper user would use it: run the viewer, explore by feel, approve, then take the live geometry into their own definition through the `window_rects` / `door_rects` outputs. The shading systems hook in at this point (in progress).
14. **Hand tracking.** A webcam pinch replaces the mouse; it is a step toward XR and headsets.
15. **Next steps.**
    - shading devices as extra genes (teammate's contribution);
    - more feels: warm/cool, private/open, needing sun and context;
    - a WebXR headset;
    - archiving the search in Rhino.

### Visuals to capture
Most can be captured from the live site; the Rhino views need the full setup. Capture at 1920×1080 or larger, and at least 3000 px on the shortest side for the archive images.
- The empty ghost room with the dial (the title shot).
- Pointing at the dial: the dashed preview passing through the cursor arc (zoomed).
- Mid-search: the room morphing, with the rim progress sweep.
- The A / B / C comparison with the Mix-style dimensions.
- The daylight map (`L`), before and after a Brighter pick.
- A built wall with openings and light shafts.
- The walk-through world: standing in a doorway, the next room appearing.
- Grasshopper: the canvas with labelled groups.
- Rhino: the exported room (thick walls, frames, glass), shaded.

### Visual style (match the tool)
- **Palette:** white and light grey "arctic" matte, like a Rhino or 3ds Max clay render, on soft light backgrounds.
- **Colour:** none, except the dial's four feel colours, used only to label feels:
  - Brighter: gold `#ffcc40`;
  - Roomier: cyan `#1fc0da`;
  - Dimmer: violet `#6f5cff`;
  - Cozier: terracotta `#f0603a`.
- **Type:** one clean grotesque (Helvetica, Arial or Inter), sentence case, generous white space.
- **Lines:** thin outlines, no drop shadows, no gradients except the dial, no stock icons or "AI-looking" decoration.
- **Diagrams:** thin black or white lines, architectural-drawing feel.

### Facts to keep accurate
- Feels: Brighter, Dimmer, Roomier, Cozier, plus diagonals. The centre gives "same feel, new take".
- Measures: average daylight factor (%), volume (m³). The bands are < 1 % dim, 2 % daylit and ≥ 5 % very bright.
- Steps: light ×1.6 per step, space ×1.25 per step, amount 1–10.
- GA: population 40, up to 32 generations, early stop, two alternative runs (24 × 12) with niching, three options.
- Buildable rules:
  - 15 cm module;
  - standard window widths 0.6–3.6 m;
  - sills at 0, 45, 90 and 150 cm;
  - 60 cm piers between windows.
- Walk-through rule: an opening at the floor, at least 0.6 m wide and 1.9 m tall, can be walked through.
- Stack:
  - Three.js and Vite (browser);
  - Python, OpenCV and MediaPipe (hand tracking server);
  - Rhino 8 and Grasshopper with Python 3 components.
- Don't name any team members; the team will add names.
- Don't claim the shading systems are finished unless confirmed.

### Suggested prompt for Claude
> Using the brief in `docs/HANDOFF.md` (Part 5 especially), create a 16:9 presentation deck of about 12–15 slides for our generative design course final review. Follow the story outline and the visual style exactly. Keep the text short: one idea per slide, numbers in tables, and the Grasshopper input/output table on its own slide. Leave clearly marked placeholders where the screenshots listed under "Visuals to capture" should go, and add a title-slide placeholder for team names. Write short speaker notes for each slide.
