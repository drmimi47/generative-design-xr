"""EXPORT 3DM · writes the generated room to a layered Rhino file.

Press the button to save rhino/generative_design.3dm (next to this project),
in meters, with one layer and material per element type.

Materials: a wall or the floor given a material in the viewer goes on its own
layer under it, e.g. Room::Walls::Brick, with a textured render material
(Rendered mode): the viewer's pattern at real scale from ./textures (made by
viewer/scripts/make-textures.mjs), projected from world coordinates so bricks
and boards keep their true size on every face, and embedded in the .3dm so it
opens anywhere. Each object carries its data as user text (material,
reflectance, thickness_m, climate, climate_fit). Everything else is exported
as before.

Inputs
    walls, floor, frames, glass, sills, linings, thresholds   (Breps)
    export   (bool)  wire a Button
    path     (str, optional)  default: ../rhino/generative_design.3dm
Outputs
    info     result text
"""
import json
import os
import time

import Rhino
import System
import System.Drawing as sd
import scriptcontext as sc

# layer name: (display colour, transparency)
LAYERS = [
    ("Room::Walls", (238, 237, 233), 0.0, "walls"),
    ("Room::Floor", (214, 212, 206), 0.0, "floor"),
    ("Window::Frame", (44, 44, 48), 0.0, "frames"),
    ("Window::Glass", (170, 200, 222), 0.6, "glass"),
    ("Window::Sill", (196, 196, 192), 0.0, "sills"),
    ("Window::Screen", (217, 214, 207), 0.0, None),  # the opening systems (they arrive with sills, tagged)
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


def shared_materials():
    """What OPENINGS read from openings.json: ({surface: material or None}, climate or None)."""
    doc = ghenv.Component.OnPingDocument()
    shared = sc.sticky.get("gd_materials:%s" % (doc.DocumentID if doc else ""), {})
    return shared.get("surfaces") or {}, shared.get("climate")


def wall_side(brep):
    """Which wall a wall solid is: it is thin across its own wall, long along it.
    Rhino frame: north at +Y, east at +X, the room centred on the origin."""
    box = brep.GetBoundingBox(True)
    c = box.Center
    dx, dy = box.Max.X - box.Min.X, box.Max.Y - box.Min.Y
    if dy < dx:
        return "north" if c.Y > 0 else "south"
    return "east" if c.X > 0 else "west"


def texture_library():
    """(folder, {material id: {file, size, shine, reflect ...}}) from ./textures, or ({} if missing)."""
    doc = ghenv.Component.OnPingDocument()
    folder = os.path.join(os.path.dirname(doc.FilePath), "textures") if doc and doc.FilePath else ""
    try:
        with open(os.path.join(folder, "textures.json"), "r", encoding="utf-8") as f:
            return folder, json.load(f)
    except (IOError, OSError, ValueError):
        return folder, {}


class Layers(object):
    """Layers by path ("Room::Walls::Brick"), each with its own render material."""

    def __init__(self, model, target):
        self.model = model
        self.index = {}
        self.target_dir = os.path.dirname(target)
        self.tex_folder, self.textures = texture_library()
        self.embedded = set()

    def texture(self, material, look):
        """Give a render material its texture: real scale, world-box projected, embedded."""
        full = os.path.join(self.tex_folder, look["file"])
        if not os.path.isfile(full):
            return False
        tex = Rhino.DocObjects.Texture()
        try:
            rel = os.path.relpath(full, self.target_dir)
        except ValueError:  # another drive
            rel = full
        tex.FileReference = Rhino.FileIO.FileReference.CreateFromFullAndRelativePaths(full, rel)
        # world box: each face takes the texture from the two world axes along it,
        # one repeat every `size` metres, so units keep their true size everywhere
        tex.ProjectionMode = Rhino.DocObjects.TextureProjectionModes.WcsBox
        tex.UvwTransform = Rhino.Geometry.Transform.Scale(Rhino.Geometry.Point3d.Origin, 1.0 / look["size"][0])
        material.SetBitmapTexture(tex)
        material.Shine = look.get("shine", 0) * Rhino.DocObjects.Material.MaxShine
        material.Reflectivity = look.get("reflect", 0)
        if full not in self.embedded:
            try:
                self.model.EmbeddedFiles.Add(full)
                self.embedded.add(full)
            except Exception:
                pass  # still linked by path
        return True

    def get(self, path, rgb, transparency, look=None):
        if path in self.index:
            return self.index[path]
        parts = path.split("::")
        parent_id = System.Guid.Empty
        for i in range(len(parts)):
            sub = "::".join(parts[: i + 1])
            if sub in self.index:
                parent_id = self.model.AllLayers.FindIndex(self.index[sub]).Id
                continue
            layer = Rhino.DocObjects.Layer()
            layer.Name = parts[i]
            layer.Id = System.Guid.NewGuid()
            if parent_id != System.Guid.Empty:
                layer.ParentLayerId = parent_id
            if i == len(parts) - 1:
                material = Rhino.DocObjects.Material()
                material.Name = sub.replace("::", " ")
                material.DiffuseColor = sd.Color.FromArgb(*rgb)
                material.Transparency = transparency
                if look:
                    self.texture(material, look)
                self.model.AllMaterials.Add(material)
                layer.Color = sd.Color.FromArgb(*rgb)
                layer.RenderMaterialIndex = self.model.AllMaterials.Count - 1
            self.model.AllLayers.Add(layer)
            self.index[sub] = self.model.AllLayers.Count - 1
            parent_id = layer.Id
        return self.index[path]


def locked(target):
    """True if another program (usually Rhino, with the file open) holds the file."""
    if not os.path.isfile(target):
        return False
    try:
        with open(target, "r+b"):
            return False
    except (IOError, OSError):
        return True


# The button re-runs this on release (export False): keep showing the last result.
LAST = "gd_export_last:%s" % ghenv.Component.InstanceGuid
info = sc.sticky.get(LAST, "Press the button to export.")
if export:
    target = path or default_path()
    if not target:
        info = "Save this definition first (or wire a path)."
    else:
        model = Rhino.FileIO.File3dm()
        model.Settings.ModelUnitSystem = Rhino.UnitSystem.Meters
        layers = Layers(model, target)
        for full, rgb, transparency, _ in LAYERS:  # every layer, as before, even when empty
            layers.get(full, rgb, transparency)
        mats, climate = shared_materials()
        count, by_material = 0, {}

        def add(brep, layer_path, rgb, transparency, mat=None):
            attrs = Rhino.DocObjects.ObjectAttributes()
            look = layers.textures.get(mat.get("id")) if mat else None
            attrs.LayerIndex = layers.get(layer_path, rgb, transparency, look)
            if mat:
                attrs.SetUserString("material", mat["name"])
                attrs.SetUserString("reflectance", "%.2f" % mat["reflectance"])
                attrs.SetUserString("thickness_m", "%.3f" % mat["thickness"])
                if climate and mat.get("fit"):
                    attrs.SetUserString("climate", climate.get("name", ""))
                    attrs.SetUserString("climate_fit", "%s (%.2f)" % (mat["fit"]["band"], mat["fit"]["score"]))
                by_material[mat["name"]] = by_material.get(mat["name"], 0) + 1
            model.Objects.AddBrep(brep, attrs)

        for full, rgb, transparency, var in LAYERS:
            for brep in as_list(globals().get(var)) if var else []:
                if brep is None:
                    continue
                if brep.GetUserString("gd_kind") == "screen":  # a window's opening system (WINDOW)
                    attrs = Rhino.DocObjects.ObjectAttributes()
                    attrs.LayerIndex = layers.get("Window::Screen", (217, 214, 207), 0.0)
                    attrs.SetUserString("system", brep.GetUserString("system") or "")
                    model.Objects.AddBrep(brep, attrs)
                    count += 1
                    continue
                surface = wall_side(brep) if var == "walls" else "floor" if var == "floor" else None
                mat = mats.get(surface) if surface else None
                if mat:
                    add(brep, "%s::%s" % (full, mat["name"]), tuple(mat["color"]), 0.0, mat)
                else:
                    add(brep, full, rgb, transparency)
                count += 1

        folder = os.path.dirname(target)
        if folder and not os.path.isdir(folder):
            os.makedirs(folder)
        if locked(target):
            ok = False
            info = ("Export failed at %s: %s is open in Rhino (which locks it).\n"
                    "Close it first (File > New), then press the button again." % (time.strftime("%H:%M:%S"), target))
        else:
            ok = model.Write(target, 8)
            info = ("Exported %d objects to %s at %s" % (count, target, time.strftime("%H:%M:%S"))
                    if ok else "Export failed at %s: %s" % (time.strftime("%H:%M:%S"), target))
        if ok and by_material:
            info += "\nmaterials: " + ", ".join("%s x%d" % kv for kv in sorted(by_material.items()))
            info += ("\ntextures: %d embedded (Rendered mode shows them)" % len(layers.embedded) if layers.embedded
                     else "\ntextures: none found in %s - run viewer/scripts/make-textures.mjs" % layers.tex_folder)
        elif ok:
            info += "\n(no materials: apply some in the viewer first)"
    sc.sticky[LAST] = info
