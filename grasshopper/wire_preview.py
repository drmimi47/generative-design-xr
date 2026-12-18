#! python3
"""One-off: wires ROOM's material preview into the walls Custom Preview.

The walls preview used to draw ROOM.walls + ROOM.floor in one fixed grey.
For viewer materials (textures at true size, or flat colours) it needs ROOM's
`preview` meshes on its Geometry (G) input and ROOM's `colours` on its
Material (M) input. Run inside Rhino 8 with the definition open:

    _-RunPythonScript "<path>/grasshopper/wire_preview.py"

It first runs sync_scripts.py (so ROOM has the code that fills both outputs),
then adds any missing output, rewires the preview and saves. Running it again
changes nothing. Results go to grasshopper/build.log.
"""
import os
import runpy
import traceback

import clr
import Rhino

Rhino.RhinoApp.GetPlugInObject("Grasshopper")
clr.AddReference("Grasshopper")
import Grasshopper as gh  # noqa: E402
from Grasshopper.Kernel import GH_DocumentIO, GH_ParameterSide  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
GHX = os.path.join(HERE, "generative_design.ghx")
LOG = os.path.join(HERE, "build.log")
OUTPUTS = (("preview", "preview meshes and outlines, one per colours item"),
           ("colours", "preview materials, one per preview item"))

lines = []


def log(msg):
    lines.append(str(msg))
    Rhino.RhinoApp.WriteLine("[preview] %s" % msg)


def find(doc, test):
    return next((o for o in doc.Objects if test(o)), None)


def ensure_output(room, name, description):
    """ROOM's output `name`, added at the end (existing wires keep their slots) if missing."""
    out = next((p for p in room.Params.Output if p.NickName == name), None)
    if out is not None:
        return out, False
    i = room.Params.Output.Count
    out = room.CreateParameter(GH_ParameterSide.Output, i)
    room.Params.RegisterOutputParam(out, i)
    out.Name = out.NickName = name
    out.Description = description
    room.VariableParameterMaintenance()
    out.Name = out.NickName = name  # in case maintenance renamed it
    room.Params.OnParametersChanged()
    room.Attributes.ExpireLayout()
    log("added output ROOM.%s" % name)
    return out, True


def wire_only(param, source):
    """Make `source` the param's one and only wire."""
    if [s.InstanceGuid for s in param.Sources] == [source.InstanceGuid]:
        return False
    param.RemoveAllSources()
    param.AddSource(source)
    log("wired ROOM.%s -> walls preview %s" % (source.NickName, param.NickName))
    return True


try:
    runpy.run_path(os.path.join(HERE, "sync_scripts.py"))  # push the latest ROOM code first

    doc = next((d for d in gh.Instances.DocumentServer
                if d.FilePath and os.path.normcase(d.FilePath) == os.path.normcase(GHX)), None)
    is_open = doc is not None
    if not is_open:
        io = GH_DocumentIO()
        if not io.Open(GHX):
            raise IOError("could not open %s" % GHX)
        doc = io.Document

    room = find(doc, lambda o: o.NickName == "ROOM" and hasattr(o, "SetSource"))
    walls_preview = find(doc, lambda o: o.NickName == "walls" and o.Name == "Custom Preview")
    if room is None or walls_preview is None:
        raise LookupError("could not find %s on the canvas" % " and ".join(
            n for n, o in (("ROOM", room), ("the walls Custom Preview", walls_preview)) if o is None))

    outs = {}
    changed = False
    for name, description in OUTPUTS:
        outs[name], added = ensure_output(room, name, description)
        changed |= added

    geo, mat = walls_preview.Params.Input[0], walls_preview.Params.Input[1]
    changed |= wire_only(geo, outs["preview"])
    changed |= wire_only(mat, outs["colours"])
    if not changed:
        log("already wired - nothing changed")

    room.ExpireSolution(False)
    walls_preview.ExpireSolution(False)
    if changed:
        if GH_DocumentIO(doc).SaveQuiet(GHX):
            doc.IsModified = False
            log("saved %s" % GHX)
        else:
            log("changed but could not save - press Ctrl+S in Grasshopper")
    if is_open:
        doc.NewSolution(False)
        gh.Instances.RedrawCanvas()
    log("ROOM outputs: %s" % ", ".join(p.NickName for p in room.Params.Output))
except Exception:
    log(traceback.format_exc())
finally:
    with open(LOG, "a", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
