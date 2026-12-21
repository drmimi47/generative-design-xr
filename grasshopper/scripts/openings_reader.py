"""OPENINGS · reads the openings drawn in the web viewer.

The viewer sends every committed window / doorway to the Python vision
server, which writes exchange/openings.json. This component turns that file
into Grasshopper geometry and, while `live` is on, re-runs the definition the
moment the file changes - so Rhino rebuilds the room in step with the web app.

Inputs
    path   (str, optional)  openings.json; default: ../exchange/openings.json
                            next to this .ghx
    live   (bool)           watch the file and update automatically
Outputs
    window_rects   rectangles of the windows  (plane: X along the wall,
    door_rects     rectangles of the doorways  Y up, Z into the room,
                                               origin = lower-left corner)
    width, depth, height   interior room size (m)
    info           status text (lists each surface's material)

Screens: with the opening systems on (the viewer's Evolve), openings.json
also carries `screens`: the pattern in each window as a triangle mesh
(vertices, faces, its window's `center`, the `system` and how `open` it is).
They go to WINDOW the same way, through sc.sticky["gd_screens:<document id>"].

Materials: openings.json also carries what each surface is made of
(`materials`: north / east / south / west / floor / ceiling -> { name,
reflectance, thickness, color, fit } or null) and the site's `climate`. They
are shared with ROOM, WINDOW, DOORWAY and EXPORT 3DM through
sc.sticky["gd_materials:<document id>"], so no wires change: those
components run after this one (they take its outputs) and read it there.
"""
import json
import os

import Eto.Forms
import Grasshopper
import Rhino
import Rhino.Geometry as rg
import scriptcontext as sc
from System.Collections.Generic import List


def gh_list(items):
    """Hand a Python list to Grasshopper as separate items (not one wrapped list)."""
    result = List[object]()
    for item in items:
        result.Add(item)
    return result


def default_path():
    doc = ghenv.Component.OnPingDocument()
    if doc and doc.FilePath:
        here = os.path.dirname(doc.FilePath)
        return os.path.normpath(os.path.join(here, "..", "exchange", "openings.json"))
    return ""


def mtime(p):
    try:
        return os.path.getmtime(p)
    except OSError:
        return 0.0


src = path or default_path()

# ---- live update: poll the file's timestamp on the UI thread -------------
key = "gd_watch_%s" % ghenv.Component.InstanceGuid
previous = sc.sticky.pop(key, None)
if previous:
    previous["timer"].Stop()

if live and src:
    component = ghenv.Component
    state = {"path": src, "mtime": mtime(src)}

    def on_tick(sender, e):
        doc = component.OnPingDocument()
        if doc is None or not any(d.Equals(doc) for d in Grasshopper.Instances.DocumentServer):
            sender.Stop()  # component deleted or definition closed
            return
        m = mtime(state["path"])
        if m != state["mtime"]:
            state["mtime"] = m
            sender.Stop()
            component.ExpireSolution(True)

    timer = Eto.Forms.UITimer()
    timer.Interval = 0.3  # seconds
    timer.Elapsed += on_tick
    state["timer"] = timer
    sc.sticky[key] = state
    timer.Start()

# ---- read -----------------------------------------------------------------
window_rects, door_rects = [], []
width, depth, height = 7.2, 6.0, 3.0
info = ""
materials, climate = {}, None
screens = []
read_ok = True  # False while the file is mid-write: keep the materials shared last time

if not src:
    info = "Save this definition first (or wire a path) so openings.json can be found."
elif not os.path.exists(src):
    info = "Waiting for %s\nDraw an opening in the web viewer." % src
else:
    try:
        with open(src, "r") as f:
            data = json.load(f)
    except (ValueError, OSError) as err:  # mid-write or malformed: try next tick
        data = None
        read_ok = False
        info = "Could not read openings.json (%s)" % err

    if data is not None:
        room = data.get("room", {})
        width = room.get("width", width)
        depth = room.get("depth", depth)
        height = room.get("height", height)
        for o in data.get("openings", []):
            U = rg.Vector3d(*o["axisU"])
            V = rg.Vector3d(*o["axisV"])
            corner = rg.Point3d(*o["origin"]) + U * o["uv"][0] + V * o["uv"][1]
            rect = rg.Rectangle3d(rg.Plane(corner, U, V), o["width"], o["height"])
            (window_rects if o["type"] == "window" else door_rects).append(rect)
        info = "%d window(s), %d doorway(s)\nupdated %s" % (
            len(window_rects), len(door_rects), data.get("timestamp", "?"))
        materials = {k: v for k, v in (data.get("materials") or {}).items() if v}
        climate = data.get("climate")
        if materials:
            info += "\nmaterials: " + ", ".join(
                "%s %s (%.2f m)" % (k, v["name"], v["thickness"]) for k, v in sorted(materials.items()))
        if climate and materials:
            info += "\nclimate: %s" % climate.get("name", "?")
        for s in data.get("screens") or []:
            v, f = s.get("vertices") or [], s.get("faces") or []
            mesh = rg.Mesh()
            for i in range(0, len(v) - 2, 3):
                mesh.Vertices.Add(v[i], v[i + 1], v[i + 2])
            for i in range(0, len(f) - 2, 3):
                mesh.Faces.AddFace(f[i], f[i + 1], f[i + 2])
            mesh.Vertices.CombineIdentical(True, True)
            mesh.Normals.ComputeNormals()
            mesh.Compact()
            screens.append({"mesh": mesh, "center": rg.Point3d(*s["center"]),
                            "system": s.get("system"), "open": s.get("open")})
        if screens:
            info += "\nscreens: " + ", ".join(
                "%s%s" % (s["system"], " %d %% open" % round(100 * s["open"]) if s["open"] is not None else "")
                for s in screens)

# Share the materials with ROOM / WINDOW / DOORWAY / EXPORT 3DM (see the docstring).
_doc = ghenv.Component.OnPingDocument()
if read_ok:
    sc.sticky["gd_materials:%s" % (_doc.DocumentID if _doc else "")] = {"surfaces": materials, "climate": climate}
    sc.sticky["gd_screens:%s" % (_doc.DocumentID if _doc else "")] = screens

units = Rhino.RhinoDoc.ActiveDoc.ModelUnitSystem
if units != Rhino.UnitSystem.Meters:
    info += "\nWARNING: Rhino units are %s - the viewer works in meters." % units

# Grasshopper outputs
window_rects = gh_list(window_rects)
door_rects = gh_list(door_rects)
