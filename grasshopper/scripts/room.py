"""ROOM · builds the room with real wall thickness and cuts every opening.

The web viewer's room is paper-thin; here each wall is a solid of thickness
`wall`, built outward from the interior faces, so openings get proper reveals.
Doorways that touch the floor (or openings that touch a wall end / the top)
have their cutters extended past that face to keep the booleans clean.

Inputs
    width, depth, height   interior room size, m (from OPENINGS)
    openings   (list of Rectangle3d)  window_rects + door_rects, both wired here
    wall       (float)  wall thickness, m
Outputs
    walls   wall solids with the openings cut out (Breps)
    floor   floor slab (Brep)
    info    status text
"""
import Rhino.Geometry as rg
import scriptcontext as sc
from System.Collections.Generic import List

TOL = sc.doc.ModelAbsoluteTolerance if sc.doc else 0.001
EPS = 1e-3      # "touching" tolerance, m
EXTEND = 0.05   # how far a cutter runs past a face it touches


def gh_list(items):
    """Hand a Python list to Grasshopper as separate items (not one wrapped list)."""
    result = List[object]()
    for item in items:
        result.Add(item)
    return result


def world_box(x0, x1, y0, y1, z0, z1):
    return rg.Box(rg.Plane.WorldXY, rg.Interval(x0, x1), rg.Interval(y0, y1), rg.Interval(z0, z1)).ToBrep()


W, D, H = width or 7.2, depth or 6.0, height or 3.0
t = wall or 0.2

# Rhino frame (Z up): north wall at +Y, east wall at +X. Each wall: solid,
# interior-face plane test, and its length along the opening's X axis.
WALLS = {
    "north": (world_box(-W / 2 - t, W / 2 + t, D / 2, D / 2 + t, 0, H), lambda p: abs(p.Y - D / 2) < EPS, W),
    "south": (world_box(-W / 2 - t, W / 2 + t, -D / 2 - t, -D / 2, 0, H), lambda p: abs(p.Y + D / 2) < EPS, W),
    "east": (world_box(W / 2, W / 2 + t, -D / 2, D / 2, 0, H), lambda p: abs(p.X - W / 2) < EPS, D),
    "west": (world_box(-W / 2 - t, -W / 2, -D / 2, D / 2, 0, H), lambda p: abs(p.X + W / 2) < EPS, D),
}
floor = world_box(-W / 2 - t, W / 2 + t, -D / 2 - t, D / 2 + t, -0.2, 0)

# Cutter per opening, assigned to the wall whose interior face it lies on.
cutters = {k: [] for k in WALLS}
for r in openings or []:
    c = r.Center
    name = next((k for k, (_, on_face, _) in WALLS.items() if on_face(c)), None)
    if name is None:
        continue
    length = WALLS[name][2]
    pl = r.Plane
    x0, x1, y0, y1 = 0.0, r.Width, 0.0, r.Height
    if pl.Origin.Z <= EPS:
        y0 -= EXTEND                       # doorway: run below the floor line
    if pl.Origin.Z + r.Height >= H - EPS:
        y1 += EXTEND                       # touches the top of the wall
    # Only the east/west walls end flush with the interior corners (north and
    # south run past them), so only there can a cutter meet a wall end.
    if name in ("east", "west"):
        u_start = pl.Origin.Y + D / 2 if name == "east" else D / 2 - pl.Origin.Y
        if u_start <= EPS:
            x0 -= EXTEND
        if u_start + r.Width >= length - EPS:
            x1 += EXTEND
    box = rg.Box(pl, rg.Interval(x0, x1), rg.Interval(y0, y1), rg.Interval(-t - EXTEND, EXTEND))
    cutters[name].append(box.ToBrep())

walls, failed = [], []
for name, (solid, _, _) in WALLS.items():
    cs = cutters[name]
    if not cs:
        walls.append(solid)
        continue
    result = rg.Brep.CreateBooleanDifference([solid], cs, TOL)
    if result:
        walls.extend(result)
    else:
        walls.append(solid)
        failed.append(name)

n = sum(len(v) for v in cutters.values())
info = "%.1f x %.1f x %.1f m room · %d opening(s) cut" % (W, D, H, n)
if failed:
    info += "\nWARNING: boolean failed on %s wall(s)" % ", ".join(failed)

# Grasshopper outputs
walls = gh_list(walls)
