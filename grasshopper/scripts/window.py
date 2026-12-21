"""WINDOW · turns a drawn rectangle into a framed, glazed window.

Rules (all derived from the rectangle the user drew with their hand):
  * a frame of `profile`-wide members, centred in the wall's thickness
  * vertical mullions so that no pane is wider than `max_pane`
  * a transom (top light) when the window is taller than 1.8 m
  * a glass pane in the middle of the frame, and a sill outside

Screens: a window that carries one of the viewer's opening systems (a
Voronoi screen, fins, louvers ... see OPENINGS) gets that very pattern as a
mesh, in place of its glass and mullions, like the viewer shows it; its
outer frame and sill stay. The screens come out with the sills, as Breps
(every input downstream takes Breps) tagged gd_kind = screen: they preview in
the same light grey, and EXPORT 3DM puts them on Window::Screen.

Materials: in a wall given a material in the viewer, the frame is centred in
that material's thickness (as ROOM builds it); otherwise in `wall`.

Inputs
    rects      (list of Rectangle3d)  from OPENINGS.window_rects
    wall       (float)  wall thickness, m (walls with no material)
    profile    (float)  frame member width, m
    max_pane   (float)  widest allowed pane, m
Outputs
    frames, glass, sills   (Breps; sills also carries the screens)
    info                   summary text
"""
import math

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

def shared_screens():
    doc = ghenv.Component.OnPingDocument()
    return sc.sticky.get("gd_screens:%s" % (doc.DocumentID if doc else ""), [])


def screen_brep(s):
    """A screen's mesh as a Brep (cached on it: the mesh only changes with a new file)."""
    if "brep" not in s:
        b = rg.Brep.CreateFromMesh(s["mesh"], True)
        if b:
            b.SetUserString("gd_kind", "screen")
            b.SetUserString("system", str(s.get("system")))
        s["brep"] = b
    return s["brep"]

FRAME_DEPTH = 0.07
MULLION = 0.04
GLASS = 0.012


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
fw = profile or 0.05
mp = max_pane or 0.9

frames, glass, sills, lines = [], [], [], []
screens = shared_screens()
for r in rects or []:
    pl, w, h = r.Plane, r.Width, r.Height
    t = thickness_for(pl, t0)
    zc = -t / 2  # middle of the wall (the wall runs from z=0 back to z=-t)
    z0, z1 = zc - FRAME_DEPTH / 2, zc + FRAME_DEPTH / 2

    members = [
        (0, w, 0, fw),            # bottom rail
        (0, w, h - fw, h),        # head
        (0, fw, fw, h - fw),      # left jamb
        (w - fw, w, fw, h - fw),  # right jamb
    ]
    screen = next((s for s in screens if s["center"].DistanceTo(r.Center) < 0.05), None)
    if screen:  # the system fills the opening: outer frame, the pattern, the sill
        frames += [box(pl, *m, z0, z1) for m in members]
        sills.append(box(pl, -0.04, w + 0.04, -0.035, 0, -t - 0.05, -t / 2))
        b = screen_brep(screen)
        if b:
            sills.append(b)
        lines.append("%.2f x %.2f m · %s screen" % (w, h, screen["system"]))
        continue
    panes = max(1, math.ceil((w - 2 * fw) / mp))
    bay = (w - 2 * fw) / panes
    for i in range(1, panes):
        x = fw + i * bay
        members.append((x - MULLION / 2, x + MULLION / 2, fw, h - fw))
    transom = h > 1.8
    if transom:
        y = h - fw - 0.45
        members.append((fw, w - fw, y - MULLION / 2, y + MULLION / 2))

    frames += [box(pl, *m, z0, z1) for m in members]
    glass.append(box(pl, fw, w - fw, fw, h - fw, zc - GLASS / 2, zc + GLASS / 2))
    sills.append(box(pl, -0.04, w + 0.04, -0.035, 0, -t - 0.05, -t / 2))
    lines.append("%.2f x %.2f m · %d pane(s)%s" % (w, h, panes, " + transom" if transom else ""))

info = "\n".join(lines) or "no windows"

# Grasshopper outputs
frames = gh_list(frames)
glass = gh_list(glass)
sills = gh_list(sills)
