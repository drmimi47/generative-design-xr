"""EXPORT 3DM · writes the generated room to a layered Rhino file.

Press the button to save rhino/generative_design.3dm (next to this project),
in meters, with one layer and material per element type.

Inputs
    walls, floor, frames, glass, sills, linings, thresholds   (Breps)
    export   (bool)  wire a Button
    path     (str, optional)  default: ../rhino/generative_design.3dm
Outputs
    info     result text
"""
import os
import time

import Rhino
import System
import System.Drawing as sd

# layer name: (display colour, transparency)
LAYERS = [
    ("Room::Walls", (238, 237, 233), 0.0, "walls"),
    ("Room::Floor", (214, 212, 206), 0.0, "floor"),
    ("Window::Frame", (44, 44, 48), 0.0, "frames"),
    ("Window::Glass", (170, 200, 222), 0.6, "glass"),
    ("Window::Sill", (196, 196, 192), 0.0, "sills"),
    ("Doorway::Lining", (204, 182, 150), 0.0, "linings"),
    ("Doorway::Threshold", (150, 132, 108), 0.0, "thresholds"),
]


def default_path():
    doc = ghenv.Component.OnPingDocument()
    if doc and doc.FilePath:
        here = os.path.dirname(doc.FilePath)
        return os.path.normpath(os.path.join(here, "..", "rhino", "generative_design.3dm"))
    return ""


def as_list(x):
    """Inputs may arrive as one Brep, a Python list or a .NET list."""
    if x is None:
        return []
    if isinstance(x, Rhino.Geometry.GeometryBase):
        return [x]
    return list(x)


info = "Press the button to export."
if export:
    target = path or default_path()
    if not target:
        info = "Save this definition first (or wire a path)."
    else:
        model = Rhino.FileIO.File3dm()
        model.Settings.ModelUnitSystem = Rhino.UnitSystem.Meters
        parents = {}
        count = 0
        for full, rgb, transparency, var in LAYERS:
            parent_name, child_name = full.split("::")
            if parent_name not in parents:
                parent = Rhino.DocObjects.Layer()
                parent.Name = parent_name
                parent.Id = System.Guid.NewGuid()
                model.AllLayers.Add(parent)
                parents[parent_name] = parent.Id
            material = Rhino.DocObjects.Material()
            material.Name = full.replace("::", " ")
            material.DiffuseColor = sd.Color.FromArgb(*rgb)
            material.Transparency = transparency
            model.AllMaterials.Add(material)

            layer = Rhino.DocObjects.Layer()
            layer.Name = child_name
            layer.Color = sd.Color.FromArgb(*rgb)
            layer.ParentLayerId = parents[parent_name]
            layer.RenderMaterialIndex = model.AllMaterials.Count - 1
            model.AllLayers.Add(layer)
            index = model.AllLayers.Count - 1

            attrs = Rhino.DocObjects.ObjectAttributes()
            attrs.LayerIndex = index
            for brep in as_list(globals().get(var)):
                if brep is not None:
                    model.Objects.AddBrep(brep, attrs)
                    count += 1

        folder = os.path.dirname(target)
        if folder and not os.path.isdir(folder):
            os.makedirs(folder)
        ok = model.Write(target, 8)
        info = ("Exported %d objects to %s at %s" % (count, target, time.strftime("%H:%M:%S"))
                if ok else "Export failed: %s" % target)
