#! python3
"""Auto-saves generative_design.ghx whenever you edit it in Grasshopper.

Moving components, editing text, changing sliders... anything that marks the
definition as modified is written back to the .ghx a couple of seconds later,
so hand edits are never lost. Live rebuilds from the viewer don't count as
edits and don't trigger saves.

open_in_rhino.py starts this automatically. To start it by hand:
    _-RunPythonScript "<path>/grasshopper/autosave.py"
Running it again just restarts the timer.
"""
import os

import clr
import Eto.Forms
import Rhino
import scriptcontext as sc

Rhino.RhinoApp.GetPlugInObject("Grasshopper")
clr.AddReference("Grasshopper")
import Grasshopper as gh  # noqa: E402
from Grasshopper.Kernel import GH_DocumentIO, GH_ProcessStep  # noqa: E402

GHX = os.path.normcase(os.path.join(os.path.dirname(os.path.abspath(__file__)), "generative_design.ghx"))
KEY = "gd_autosave"
INTERVAL = 2.0  # s; a change is saved after it has settled for one full tick

old = sc.sticky.pop(KEY, None)
if old:
    old["timer"].Stop()

state = {"pending": False}


def tick(sender, e):
    for doc in gh.Instances.DocumentServer:
        if not doc.FilePath or os.path.normcase(doc.FilePath) != GHX:
            continue
        if not doc.IsModified or doc.SolutionState == GH_ProcessStep.Process:
            state["pending"] = False
            continue
        if not state["pending"]:  # first sighting: wait one tick so a drag can finish
            state["pending"] = True
            continue
        if GH_DocumentIO(doc).SaveQuiet(doc.FilePath):
            doc.IsModified = False
            Rhino.RhinoApp.WriteLine("[autosave] saved %s" % os.path.basename(doc.FilePath))
        state["pending"] = False


timer = Eto.Forms.UITimer()
timer.Interval = INTERVAL
timer.Elapsed += tick
state["timer"] = timer
sc.sticky[KEY] = state
timer.Start()
Rhino.RhinoApp.WriteLine("[autosave] watching %s" % GHX)
