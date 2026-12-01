#! python3
"""Builds grasshopper/generative_design.ghx from scratch, from the scripts in ./scripts.

Run inside Rhino 8:   _-RunPythonScript "<path>/grasshopper/build_definition.py"

The .ghx is now hand-edited (layout, canvas text, slider values), so this
script will NOT overwrite an existing file. To push code changes from
./scripts into it, run sync_scripts.py instead. To start over from a clean
generated definition, delete or rename generative_design.ghx first.
"""
import os
import traceback

import clr
import Rhino
import System
from System.Drawing import Color, PointF, RectangleF

Rhino.RhinoApp.GetPlugInObject("Grasshopper")  # make sure Grasshopper is loaded
clr.AddReference("Grasshopper")
import Grasshopper as gh  # noqa: E402
from Grasshopper.Kernel import GH_DocumentIO, GH_ParamAccess, GH_ParameterSide  # noqa: E402
from Grasshopper.Kernel.Special import (  # noqa: E402
    GH_BooleanToggle, GH_ButtonObject, GH_Group, GH_NumberSlider, GH_Panel, GH_Scribble)
from Grasshopper.Kernel.Types import GH_Material  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "scripts")
OUT = os.path.join(HERE, "generative_design.ghx")
LOG = os.path.join(HERE, "build.log")

PY3 = System.Guid("719467e6-7cf5-4848-99b0-c5dd57e5442c")
CUSTOM_PREVIEW = System.Guid("537b0419-bbc2-4ff4-bf08-afe526367b2c")
ITEM, LIST = GH_ParamAccess.item, GH_ParamAccess.list
SINGLE_OUTPUTS = {"width", "depth", "height", "info", "floor"}
SEE_THROUGH = 0.25  # viewport transparency for solid elements (glass stays 0.6)

log_lines = []


def log(msg):
    log_lines.append(str(msg))
    Rhino.RhinoApp.WriteLine("[build] %s" % msg)


doc = gh.Kernel.GH_Document()
server = gh.Instances.ComponentServer


def place(obj, x, y):
    obj.CreateAttributes()
    obj.Attributes.Pivot = PointF(x, y)
    doc.AddObject(obj, False)
    return obj


def type_hint(name):
    """Type hint for a script input, by name."""
    if name in ("rects", "openings"):
        return clr.GetClrType(Rhino.Geometry.Rectangle3d)
    if name in ("walls", "floor", "frames", "glass", "sills", "linings", "thresholds"):
        return clr.GetClrType(Rhino.Geometry.Brep)
    if name in ("live", "export"):
        return clr.GetClrType(System.Boolean)
    if name == "path":
        return clr.GetClrType(System.String)
    return clr.GetClrType(System.Double)


def script(nick, filename, inputs, outputs, x, y):
    """A Python 3 Script component with named inputs/outputs and source code."""
    comp = server.EmitObject(PY3)
    comp.NickName = nick
    for p in list(comp.Params.Input):
        comp.Params.UnregisterInputParameter(p, True)
    for p in list(comp.Params.Output):
        if p.Name != "out":
            comp.Params.UnregisterOutputParameter(p, True)
    for name, access, hint in inputs:
        p = comp.CreateParameter(GH_ParameterSide.Input, comp.Params.Input.Count)
        p.Name = p.NickName = name
        p.Description = hint
        p.Access = access
        p.Optional = True
        p.TypeHints.Select.Overloads[System.Type](type_hint(name))  # real geometry, not ids
        comp.Params.RegisterInputParam(p)
    for name, hint in outputs:
        p = comp.CreateParameter(GH_ParameterSide.Output, comp.Params.Output.Count)
        p.Name = p.NickName = name
        p.Description = hint
        p.Access = ITEM if name in SINGLE_OUTPUTS else LIST  # lists come out as GH lists
        comp.Params.RegisterOutputParam(p)
    comp.VariableParameterMaintenance()
    comp.Params.OnParametersChanged()
    with open(os.path.join(SCRIPTS, filename), "r", encoding="utf-8") as f:
        comp.SetSource(f.read())
    comp.Hidden = True  # geometry is shown through the styled Custom Previews
    return place(comp, x, y)


def inp(comp, name):
    return next(p for p in comp.Params.Input if p.NickName == name)


def out(comp, name):
    return next(p for p in comp.Params.Output if p.NickName == name)


def slider(nick, lo, hi, value, decimals, x, y):
    s = GH_NumberSlider()
    s.CreateAttributes()
    s.NickName = nick
    s.Slider.Minimum = System.Decimal.Parse(str(lo))
    s.Slider.Maximum = System.Decimal.Parse(str(hi))
    s.Slider.DecimalPlaces = decimals
    s.SetSliderValue(System.Decimal.Parse(str(value)))
    s.Attributes.Pivot = PointF(x, y)
    doc.AddObject(s, False)
    return s


def panel(nick, x, y, w=260, h=70, source=None):
    p = GH_Panel()
    p.CreateAttributes()
    p.NickName = nick
    p.Properties.Multiline = True
    p.Properties.Colour = Color.FromArgb(255, 250, 250, 247)
    p.Properties.DrawIndices = False
    p.Properties.DrawPaths = False
    p.Attributes.Bounds = RectangleF(x, y, w, h)
    p.Attributes.Pivot = PointF(x, y)
    doc.AddObject(p, False)
    if source is not None:
        p.AddSource(source)
    return p


def preview(nick, rgb, transparency, sources, x, y):
    cp = server.EmitObject(CUSTOM_PREVIEW)
    cp.NickName = nick
    material = cp.Params.Input[1]
    material.PersistentData.Clear()
    material.PersistentData.Append(GH_Material(Rhino.Display.DisplayMaterial(Color.FromArgb(*rgb), transparency)))
    place(cp, x, y)
    for s in sources:
        cp.Params.Input[0].AddSource(s)
    return cp


def group(title, rgb, objects):
    g = GH_Group()
    g.NickName = title
    g.Colour = Color.FromArgb(46, *rgb)
    for o in objects:
        g.AddObject(o.InstanceGuid)
    g.CreateAttributes()
    doc.AddObject(g, False, 0)  # index 0 = drawn behind everything else
    return g


try:
    if os.path.exists(OUT):
        raise SystemExit("%s already exists and may hold hand edits - not overwriting. "
                         "Use sync_scripts.py to update the code, or delete the file to rebuild." % OUT)

    # ------------------------------------------------------------ title
    title = GH_Scribble()
    title.CreateAttributes()
    title.Text = "GENERATIVE DESIGN XR  ·  body movement -> architecture\nThe web viewer writes exchange/openings.json; this definition rebuilds it live."
    title.Font = System.Drawing.Font("Segoe UI", 16)
    title.Attributes.Pivot = PointF(0, -150)
    doc.AddObject(title, False)

    # ------------------------------------------------------ 1. read viewer
    live = GH_BooleanToggle()
    live.CreateAttributes()
    live.NickName = "live"
    live.Value = True
    live.Attributes.Pivot = PointF(20, 62)
    doc.AddObject(live, False)

    reader = script(
        "OPENINGS", "openings_reader.py",
        [("path", ITEM, "openings.json (optional)"), ("live", ITEM, "update automatically")],
        [("window_rects", "window rectangles"), ("door_rects", "doorway rectangles"),
         ("width", "room width"), ("depth", "room depth"), ("height", "room height"), ("info", "status")],
        230, 0)
    inp(reader, "live").AddSource(live)
    reader_info = panel("viewer status", 190, 200, 240, 74, out(reader, "info"))

    # ----------------------------------------------------------- parameters
    s_wall = slider("wall thickness", 0.05, 0.5, 0.2, 2, 0, 560)
    s_profile = slider("frame profile", 0.03, 0.12, 0.05, 3, 0, 600)
    s_pane = slider("max pane width", 0.4, 2.0, 0.9, 2, 0, 640)

    # ------------------------------------------------------------ elements
    window = script(
        "WINDOW", "window.py",
        [("rects", LIST, "window rectangles"), ("wall", ITEM, "wall thickness"),
         ("profile", ITEM, "frame member width"), ("max_pane", ITEM, "widest pane")],
        [("frames", "frame members"), ("glass", "glass panes"), ("sills", "outside sills"), ("info", "summary")],
        620, 0)
    inp(window, "rects").AddSource(out(reader, "window_rects"))
    inp(window, "wall").AddSource(s_wall)
    inp(window, "profile").AddSource(s_profile)
    inp(window, "max_pane").AddSource(s_pane)
    window_info = panel("windows", 580, 160, 230, 70, out(window, "info"))

    doorway = script(
        "DOORWAY", "doorway.py",
        [("rects", LIST, "doorway rectangles"), ("wall", ITEM, "wall thickness"),
         ("lining", ITEM, "lining thickness")],
        [("linings", "jambs + head"), ("thresholds", "floor plates"), ("info", "summary")],
        620, 280)
    inp(doorway, "rects").AddSource(out(reader, "door_rects"))
    inp(doorway, "wall").AddSource(s_wall)
    doorway_info = panel("doorways", 580, 410, 230, 70, out(doorway, "info"))

    room = script(
        "ROOM", "room.py",
        [("width", ITEM, "room width"), ("depth", ITEM, "room depth"), ("height", ITEM, "room height"),
         ("openings", LIST, "all opening rectangles"), ("wall", ITEM, "wall thickness")],
        [("walls", "walls with openings cut"), ("floor", "floor slab"), ("info", "status")],
        620, 540)
    for name in ("width", "depth", "height"):
        inp(room, name).AddSource(out(reader, name))
    inp(room, "openings").AddSource(out(reader, "window_rects"))
    inp(room, "openings").AddSource(out(reader, "door_rects"))
    inp(room, "wall").AddSource(s_wall)
    room_info = panel("room", 580, 690, 230, 52, out(room, "info"))

    # ------------------------------------------------------------- display
    # Solid elements are 25% transparent so you can see geometry behind a wall.
    px = 1000
    see = SEE_THROUGH
    previews = [
        preview("frames", (44, 44, 48), see, [out(window, "frames")], px, 0),
        preview("glass", (170, 200, 222), 0.6, [out(window, "glass")], px, 55),
        preview("sills", (196, 196, 192), see, [out(window, "sills")], px, 110),
        preview("linings", (204, 182, 150), see, [out(doorway, "linings"), out(doorway, "thresholds")], px, 290),
        preview("walls", (238, 237, 233), see, [out(room, "walls"), out(room, "floor")], px, 560),
    ]

    # -------------------------------------------------------------- export
    button = GH_ButtonObject()
    button.CreateAttributes()
    button.NickName = "Export 3DM"
    button.Attributes.Pivot = PointF(1180, 470)
    doc.AddObject(button, False)
    export = script(
        "EXPORT 3DM", "export_3dm.py",
        [("walls", LIST, ""), ("floor", LIST, ""), ("frames", LIST, ""), ("glass", LIST, ""),
         ("sills", LIST, ""), ("linings", LIST, ""), ("thresholds", LIST, ""),
         ("export", ITEM, "press to write the .3dm"), ("path", ITEM, "target .3dm (optional)")],
        [("info", "result")],
        1260, 160)
    for name, src in [("walls", out(room, "walls")), ("floor", out(room, "floor")),
                      ("frames", out(window, "frames")), ("glass", out(window, "glass")),
                      ("sills", out(window, "sills")), ("linings", out(doorway, "linings")),
                      ("thresholds", out(doorway, "thresholds"))]:
        inp(export, name).AddSource(src)
    inp(export, "export").AddSource(button)
    export_info = panel("export", 1180, 510, 320, 60, out(export, "info"))

    # -------------------------------------------------------------- groups
    group("1 · VIEWER", (255, 90, 31), [live, reader, reader_info])
    group("PARAMETERS", (120, 120, 128), [s_wall, s_profile, s_pane])
    group("2 · ELEMENTS", (60, 120, 200), [window, window_info, doorway, doorway_info])
    group("3 · ROOM", (60, 150, 90), [room, room_info])
    group("4 · DISPLAY", (150, 150, 150), previews)
    group("5 · EXPORT", (200, 160, 40), [button, export, export_info])

    io = GH_DocumentIO(doc)
    ok = io.SaveQuiet(OUT)
    log("saved %s: %s (%d objects)" % (OUT, ok, doc.ObjectCount))

    # If the Grasshopper editor is open, swap in the freshly built definition.
    editor = Rhino.RhinoApp.GetPlugInObject("Grasshopper")
    if editor.IsEditorLoaded():
        docs = gh.Instances.DocumentServer
        for d in [d for d in docs if d.FilePath and os.path.normcase(d.FilePath) == os.path.normcase(OUT)]:
            docs.RemoveDocument(d)
        editor.OpenDocument(OUT)
        log("reloaded in the Grasshopper editor")
except SystemExit as stop:
    log(stop)
except Exception:
    log(traceback.format_exc())
finally:
    with open(LOG, "w", encoding="utf-8") as f:
        f.write("\n".join(log_lines) + "\n")
