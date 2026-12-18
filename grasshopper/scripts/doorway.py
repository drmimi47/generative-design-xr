"""DOORWAY · a carved opening: the wall is cut (by ROOM) and the reveal is
lined with a timber lining and a threshold.

Materials: in a wall given a material in the viewer, the lining runs through
that material's thickness (as ROOM builds it); otherwise through `wall`.

Inputs
    rects    (list of Rectangle3d)  from OPENINGS.door_rects (they start at the floor)
    wall     (float)  wall thickness, m (walls with no material)
    lining   (float)  lining board thickness, m
Outputs
    linings      jambs + head (Breps)
    thresholds   floor plates (Breps)
    info         summary text, with clearance warnings
"""
import Rhino.Geometry as rg
import scriptcontext as sc
from System.Collections.Generic import List


def thickness_for(plane, default):
    """The thickness of the wall an opening is in: its material's (via OPENINGS), else `default`.
    The opening plane's Z axis points into the room: -Y on the north wall, +X on the west ..."""
    doc = ghenv.Component.OnPingDocument()
    mats = sc.sticky.get("gd_materials:%s" % (doc.DocumentID if doc else ""), {}).get("surfaces") or {}
    z = plane.ZAxis
    side = ("north" if z.Y < 0 else "south") if abs(z.Y) > abs(z.X) else ("east" if z.X < 0 else "west")
    return mats[side]["thickness"] if mats.get(side) else default

MIN_CLEAR_WIDTH = 0.815   # rough accessibility minimum (32")
MIN_HEIGHT = 2.03         # common minimum door height (6'8")


def gh_list(items):
    """Hand a Python list to Grasshopper as separate items (not one wrapped list)."""
    result = List[object]()
    for item in items:
        result.Add(item)
    return result


def box(plane, x0, x1, y0, y1, z0, z1):
    """Box in the opening's plane: x along the wall, y up, z into the room."""
    return rg.Box(plane, rg.Interval(x0, x1), rg.Interval(y0, y1), rg.Interval(z0, z1)).ToBrep()


t0 = wall or 0.2
b = lining or 0.025

linings, thresholds, lines = [], [], []
for r in rects or []:
    pl, w, h = r.Plane, r.Width, r.Height
    t = thickness_for(pl, t0)
    linings += [
        box(pl, 0, b, 0, h - b, -t, 0),        # left jamb
        box(pl, w - b, w, 0, h - b, -t, 0),    # right jamb
        box(pl, 0, w, h - b, h, -t, 0),        # head
    ]
    thresholds.append(box(pl, b, w - b, 0, 0.012, -t, 0))

    clear = w - 2 * b
    notes = []
    if clear < MIN_CLEAR_WIDTH:
        notes.append("narrow: %.2f m clear" % clear)
    if h < MIN_HEIGHT:
        notes.append("low: %.2f m" % h)
    lines.append("%.2f x %.2f m%s" % (w, h, "  (! " + ", ".join(notes) + ")" if notes else ""))

info = "\n".join(lines) or "no doorways"

# Grasshopper outputs
linings = gh_list(linings)
thresholds = gh_list(thresholds)
