#! python3
"""Pushes edited scripts/*.py into generative_design.ghx without touching the layout.

generative_design.ghx is the hand-edited source of truth (component positions,
canvas text, groups, slider values...). When the Python in ./scripts changes,
run this inside Rhino 8 instead of rebuilding:

    _-RunPythonScript "<path>/grasshopper/sync_scripts.py"

It finds each script component by its nickname, replaces only its code, and
saves. If the definition is open in Grasshopper it is updated in place;
otherwise the file on disk is patched. Results go to grasshopper/build.log.
"""
import os
import traceback

import clr
import Rhino

Rhino.RhinoApp.GetPlugInObject("Grasshopper")
clr.AddReference("Grasshopper")
import Grasshopper as gh  # noqa: E402
from Grasshopper.Kernel import GH_DocumentIO  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
GHX = os.path.join(HERE, "generative_design.ghx")
LOG = os.path.join(HERE, "build.log")

# component nickname on the canvas -> script file
SCRIPTS = {
    "OPENINGS": "openings_reader.py",
    "WINDOW": "window.py",
    "DOORWAY": "doorway.py",
    "ROOM": "room.py",
    "EXPORT 3DM": "export_3dm.py",
}

lines = []


def log(msg):
    lines.append(str(msg))
    Rhino.RhinoApp.WriteLine("[sync] %s" % msg)


def current_source(comp):
    """The component's code, or None if this Rhino build can't report it."""
    try:
        ok, text = comp.TryGetSource()
        return text if ok else None
    except Exception:
        return None


try:
    doc = next((d for d in gh.Instances.DocumentServer
                if d.FilePath and os.path.normcase(d.FilePath) == os.path.normcase(GHX)), None)
    is_open = doc is not None
    if not is_open:
        io = GH_DocumentIO()
        if not io.Open(GHX):
            raise IOError("could not open %s" % GHX)
        doc = io.Document

    found, changed = set(), []
    for obj in doc.Objects:
        name = SCRIPTS.get(obj.NickName)
        if name is None or not hasattr(obj, "SetSource"):
            continue
        found.add(obj.NickName)
        with open(os.path.join(HERE, "scripts", name), "r", encoding="utf-8") as f:
            source = f.read()
        if current_source(obj) == source:
            continue
        obj.SetSource(source)
        obj.ExpireSolution(False)
        changed.append(obj.NickName)

    for nick in sorted(set(SCRIPTS) - found):
        log("not found on canvas (renamed?): %s" % nick)

    if changed:
        if GH_DocumentIO(doc).SaveQuiet(GHX):
            doc.IsModified = False
            log("updated %s and saved %s" % (", ".join(changed), GHX))
        else:
            log("updated %s but could not save" % ", ".join(changed))
        if is_open:
            doc.NewSolution(False)
    else:
        log("scripts already up to date - nothing changed")
except Exception:
    log(traceback.format_exc())
finally:
    with open(LOG, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
