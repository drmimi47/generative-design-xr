"""ROOM · builds the room with real wall thickness and cuts every opening.

The web viewer's room is paper-thin; here each wall is a solid of thickness
`wall`, built outward from the interior faces, so openings get proper reveals.
Doorways that touch the floor (or openings that touch a wall end / the top)
have their cutters extended past that face to keep the booleans clean.

Materials: a wall given a material in the viewer is built at that material's
assembly thickness (openings.json `materials`, shared by OPENINGS), e.g. one
brick 0.215 m, CLT 0.16 m, rammed earth 0.45 m; a wall with none keeps `wall`.

Live preview: each surface wears its material as in the viewer: the texture
tile from ./textures (viewer/scripts/make-textures.mjs) at true size, mapped
per face from world coordinates like EXPORT 3DM's render materials; without a
texture file, the material's flat colour; with no material, the neutral grey.
Textured surfaces are drawn by ROOM itself (a Custom Preview can't carry a
texture), whenever the walls Custom Preview shows; it draws `preview` with
`colours`: the flat surfaces and every surface's outline edges.

Inputs
    width, depth, height   interior room size, m (from OPENINGS)
    openings   (list of Rectangle3d)  window_rects + door_rects, both wired here
    wall       (float)  wall thickness, m (walls with no material)
Outputs
    walls     wall solids with the openings cut out (Breps)
    floor     floor slab (Brep, as a one-item list like walls)
    preview   what the walls Custom Preview draws: per wall solid and then the
              floor, its mesh (if not textured), then its outline edges
    colours   one preview material per `preview` item, in step (wire both into
              the same Custom Preview: G <- preview, M <- colours)
    info      status text
"""
import json
import os

import Grasshopper as gh
import Rhino.Display as rd
import Rhino.Geometry as rg
import scriptcontext as sc
import System.Drawing as sd
from System.Collections.Generic import List

try:  # hand the Custom Preview Grasshopper's own material type (no conversion needed)
    from Grasshopper.Kernel.Types import GH_Material
except ImportError:
    GH_Material = None

NEUTRAL = (238, 237, 233)   # the walls preview's own colour, for surfaces with no material
SEE_THROUGH = 0.25          # the walls preview's transparency


def as_goo(m):
    return GH_Material(m) if GH_Material else m


def texture_library():
    """(folder, {material id: {file, size, shine ...}}) from ./textures, or (folder, {})."""
    doc = ghenv.Component.OnPingDocument()
    folder = os.path.join(os.path.dirname(doc.FilePath), "textures") if doc and doc.FilePath else ""
    try:
        with open(os.path.join(folder, "textures.json"), "r", encoding="utf-8") as f:
            return folder, json.load(f)
    except (IOError, OSError, ValueError):
        return folder, {}


TEX_DIR, TEXTURES = texture_library()


def surface_look(mat):
    """(display material, texture tile size in m or None) for a surface's material."""
    look = TEXTURES.get(mat.get("id")) if mat else None
    path = os.path.join(TEX_DIR, look["file"]) if look else ""
    if look and os.path.isfile(path):
        shine = look.get("shine", 0.0)
        m = rd.DisplayMaterial(sd.Color.White, sd.Color.White, sd.Color.Black, sd.Color.Black, shine, SEE_THROUGH)
        if m.SetBitmapTexture(path, True):
            return m, look["size"][0]
    c = sd.Color.FromArgb(*(mat["color"] if mat else NEUTRAL))
    return rd.DisplayMaterial(c, sd.Color.White, sd.Color.Black, sd.Color.Black, 0.0, SEE_THROUGH), None


HOOK = "gd_room_textures:%s" % ghenv.Component.InstanceGuid


def draw_textured(items):
    """Draw the textured surfaces [(mesh, display material)] in Rhino's viewports.

    A Custom Preview can't: Grasshopper's material type keeps colours, not
    textures. So ROOM hooks Rhino's display itself, replacing its previous hook
    on every solve, and draws only while the walls Custom Preview would: the
    Grasshopper window open with this definition on its canvas, preview not
    off, that preview not hidden.
    """
    old = sc.sticky.pop(HOOK, None)
    if old:
        rd.DisplayPipeline.PostDrawObjects -= old[0]
        rd.DisplayPipeline.CalculateBoundingBox -= old[1]
    if not items:
        return
    comp = ghenv.Component
    box = rg.BoundingBox.Empty
    for mesh, _ in items:
        box.Union(mesh.GetBoundingBox(False))

    def visible():
        editor = gh.Instances.DocumentEditor  # Grasshopper hides its previews when its window closes
        if editor is None or not editor.Visible:
            return False
        doc = comp.OnPingDocument()
        canvas = gh.Instances.ActiveCanvas
        if doc is None or canvas is None or canvas.Document is None or canvas.Document.DocumentID != doc.DocumentID:
            return False
        if doc.PreviewMode == gh.Kernel.GH_PreviewMode.Disabled:
            return False
        out = next((p for p in comp.Params.Output if p.NickName == "preview"), None)
        for target in (out.Recipients if out else []):
            owner = target.Attributes.GetTopLevel.DocObject
            if getattr(owner, "Hidden", False) or getattr(owner, "Locked", False):
                return False
        return True

    def draw(sender, e):
        try:
            if e.Display.DisplayPipelineAttributes.ShadingEnabled and visible():
                for mesh, material in items:
                    e.Display.DrawMeshShaded(mesh, material)
        except Exception:
            pass  # never let a preview error disturb Rhino's display

    def bounds(sender, e):
        try:
            if visible():
                e.IncludeBoundingBox(box)
        except Exception:
            pass

    rd.DisplayPipeline.PostDrawObjects += draw
    rd.DisplayPipeline.CalculateBoundingBox += bounds
    sc.sticky[HOOK] = (draw, bounds)


EDGE = as_goo(rd.DisplayMaterial(sd.Color.FromArgb(*NEUTRAL), 0.0))  # outlines, as the preview drew them


def preview_mesh(brep, tile):
    """The brep as a render mesh; with a tile size, texture coordinates in metres
    per face (world box: each face uses the two world axes it lies along), so a
    tile repeats every `tile` m and units keep their true size on every face."""
    mesh = rg.Mesh()
    for part in rg.Mesh.CreateFromBrep(brep, rg.MeshingParameters.FastRenderMesh) or []:
        mesh.Append(part)  # one part per face: its vertices keep that face's normal
    mesh.Normals.ComputeNormals()
    if tile:
        mesh.TextureCoordinates.Clear()
        for i in range(mesh.Vertices.Count):
            p, n = mesh.Vertices[i], mesh.Normals[i]
            ax, ay, az = abs(n.X), abs(n.Y), abs(n.Z)
            if az >= ax and az >= ay:
                u, v = p.X, p.Y          # floor, tops of walls
            elif ax >= ay:
                u, v = p.Y, p.Z          # east / west faces
            else:
                u, v = p.X, p.Z          # north / south faces
            mesh.TextureCoordinates.Add(u / tile, v / tile)
    return mesh


def wall_thickness(default):
    """Each wall's thickness: its material's (from OPENINGS, via sc.sticky), else `default`."""
    doc = ghenv.Component.OnPingDocument()
    shared = sc.sticky.get("gd_materials:%s" % (doc.DocumentID if doc else ""), {})
    mats = shared.get("surfaces") or {}
    return {k: (mats[k]["thickness"] if mats.get(k) else default) for k in ("north", "south", "east", "west")}, mats

TOL = sc.doc.ModelAbsoluteTolerance if sc.doc else 0.001
EPS = 1e-3      # "touching" tolerance, m
EXTEND = 0.05   # how far a cutter runs past a face it touches


def gh_list(items):
    """Hand a Python list to Grasshopper as separate items (not one wrapped list)."""
    result = List[object]()
    for item in items:
        result.Add(item)
    return result


def world_box(x0, x1, y0, y1, z0, z1):
    return rg.Box(rg.Plane.WorldXY, rg.Interval(x0, x1), rg.Interval(y0, y1), rg.Interval(z0, z1)).ToBrep()


W, D, H = width or 7.2, depth or 6.0, height or 3.0
t = wall or 0.2
T, mats = wall_thickness(t)
tN, tS, tE, tW = T["north"], T["south"], T["east"], T["west"]

# Rhino frame (Z up): north wall at +Y, east wall at +X. Each wall: solid,
# interior-face plane test, and its length along the opening's X axis.
# North and south run past the corners, over the east and west walls' ends.
WALLS = {
    "north": (world_box(-W / 2 - tW, W / 2 + tE, D / 2, D / 2 + tN, 0, H), lambda p: abs(p.Y - D / 2) < EPS, W),
    "south": (world_box(-W / 2 - tW, W / 2 + tE, -D / 2 - tS, -D / 2, 0, H), lambda p: abs(p.Y + D / 2) < EPS, W),
    "east": (world_box(W / 2, W / 2 + tE, -D / 2, D / 2, 0, H), lambda p: abs(p.X - W / 2) < EPS, D),
    "west": (world_box(-W / 2 - tW, -W / 2, -D / 2, D / 2, 0, H), lambda p: abs(p.X + W / 2) < EPS, D),
}
floor = world_box(-W / 2 - tW, W / 2 + tE, -D / 2 - tS, D / 2 + tN, -0.2, 0)

# Cutter per opening, assigned to the wall whose interior face it lies on.
cutters = {k: [] for k in WALLS}
for r in openings or []:
    c = r.Center
    name = next((k for k, (_, on_face, _) in WALLS.items() if on_face(c)), None)
    if name is None:
        continue
    length = WALLS[name][2]
    pl = r.Plane
    x0, x1, y0, y1 = 0.0, r.Width, 0.0, r.Height
    if pl.Origin.Z <= EPS:
        y0 -= EXTEND                       # doorway: run below the floor line
    if pl.Origin.Z + r.Height >= H - EPS:
        y1 += EXTEND                       # touches the top of the wall
    # Only the east/west walls end flush with the interior corners (north and
    # south run past them), so only there can a cutter meet a wall end.
    if name in ("east", "west"):
        u_start = pl.Origin.Y + D / 2 if name == "east" else D / 2 - pl.Origin.Y
        if u_start <= EPS:
            x0 -= EXTEND
        if u_start + r.Width >= length - EPS:
            x1 += EXTEND
    box = rg.Box(pl, rg.Interval(x0, x1), rg.Interval(y0, y1), rg.Interval(-T[name] - EXTEND, EXTEND))
    cutters[name].append(box.ToBrep())

walls, preview, colours, textured, failed = [], [], [], [], []


def show(brep, mat):
    """Add a surface to the preview: textured (drawn by ROOM) or flat (by the
    Custom Preview), then its outline edges."""
    material, tile = surface_look(mat)
    mesh = preview_mesh(brep, tile)
    if tile:
        textured.append((mesh, material))
    else:
        preview.append(mesh)
        colours.append(as_goo(material))
    for edge in rg.Curve.JoinCurves(brep.DuplicateEdgeCurves(), TOL):
        preview.append(edge)
        colours.append(EDGE)


for name, (solid, _, _) in WALLS.items():
    cs = cutters[name]
    result = rg.Brep.CreateBooleanDifference([solid], cs, TOL) if cs else None
    if cs and not result:
        failed.append(name)
    pieces = list(result) if result else [solid]
    walls.extend(pieces)
    for piece in pieces:
        show(piece, mats.get(name))
show(floor, mats.get("floor"))
draw_textured(textured)

n = sum(len(v) for v in cutters.values())
info = "%.1f x %.1f x %.1f m room · %d opening(s) cut" % (W, D, H, n)
if mats:
    info += "\nwalls: " + ", ".join(
        "%s %.2f m%s" % (k, T[k], " (%s)" % mats[k]["name"] if mats.get(k) else "") for k in ("north", "east", "south", "west"))
if failed:
    info += "\nWARNING: boolean failed on %s wall(s)" % ", ".join(failed)
if mats and not TEXTURES:
    info += "\n(no textures in %s: flat colours; run viewer/scripts/make-textures.mjs)" % TEX_DIR

# Grasshopper outputs
walls = gh_list(walls)
floor = gh_list([floor])  # a list like walls, so both land on the same data path
preview = gh_list(preview)
colours = gh_list(colours)
