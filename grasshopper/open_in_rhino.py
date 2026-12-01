#! python3
"""Opens the demo setup inside Rhino 8: meters, Grasshopper with
generative_design.ghx (auto-saved as you edit it), and a maximised
perspective view framing the room.

start.ps1 launches Rhino with this script; or run it by hand:
    _-RunPythonScript "<path>/grasshopper/open_in_rhino.py"
"""
import os

import Rhino
import scriptcontext as sc

HERE = os.path.dirname(os.path.abspath(__file__))
GHX = os.path.join(HERE, "generative_design.ghx")

doc = Rhino.RhinoDoc.ActiveDoc
if doc.ModelUnitSystem != Rhino.UnitSystem.Meters:
    doc.AdjustModelUnitSystem(Rhino.UnitSystem.Meters, False)  # the viewer works in meters
    doc.ModelAbsoluteTolerance = 0.001

gh = Rhino.RhinoApp.GetPlugInObject("Grasshopper")
gh.DisableBanner()
gh.ShowEditor()
gh.OpenDocument(GHX)

# Save hand edits to the .ghx automatically (see autosave.py).
with open(os.path.join(HERE, "autosave.py"), "r", encoding="utf-8") as f:
    exec(compile(f.read(), os.path.join(HERE, "autosave.py"), "exec"), {"__file__": os.path.join(HERE, "autosave.py")})

# Frame the room in a maximised perspective view.
view = next((v for v in doc.Views if v.ActiveViewport.Name == "Perspective"), doc.Views.ActiveView)
doc.Views.ActiveView = view
view.Maximized = True
mode = Rhino.Display.DisplayModeDescription.FindByName("Shaded")
if mode:
    view.ActiveViewport.DisplayMode = mode
view.ActiveViewport.SetCameraLocations(Rhino.Geometry.Point3d(0, 0, 1.0), Rhino.Geometry.Point3d(-7.5, -11.0, 8.5))
view.ActiveViewport.Camera35mmLensLength = 35
view.Redraw()
Rhino.RhinoApp.WriteLine("Generative Design XR: Grasshopper definition loaded from %s" % GHX)
