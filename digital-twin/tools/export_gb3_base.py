"""Export movable groups from the GB3 Regular AP214 assembly to one GLB."""

import argparse
from itertools import chain
from pathlib import Path
import re

from OCP.BRep import BRep_Builder
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf
from OCP.IFSelect import IFSelect_RetDone
from OCP.Message import Message_ProgressRange
from OCP.OCP.collections import (
    IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString,
    Sequence_TDF_Label,
)
from OCP.Quantity import Quantity_ColorRGBA
from OCP.RWGltf import RWGltf_CafWriter
from OCP.RWMesh import RWMesh_CoordinateSystem_Yup
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.STEPControl import STEPControl_Reader
from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound
from OCP.XCAFDoc import (
    XCAFDoc_DocumentTool,
    XCAFDoc_ShapeTool,
    XCAFDoc_VisMaterial,
    XCAFDoc_VisMaterialPBR,
)


ROOT = "GB3 Reg. Assembly"
BOTTOM = "GB3 Reg. Bottom Assembly_W Enclosure"
RAILS = "GB3 Reg. Rail Assembly_W Enclosure"
LOWER_FRAME = (BOTTOM, "GB3 Reg. Lower Frame_W Enclosure")
BRIDGE_RAIL = (RAILS, "GB3 Reg. Bridge Rail")
X_RAIL = (*BRIDGE_RAIL, "GB3 Reg. X Rail")
MOVING_BRIDGE = (*X_RAIL, "[10903] Bridge Rail Reg. [Assembled}")
FFF_TOOLHEAD = (*BRIDGE_RAIL, "GB3 Extruder")
RIGHT_HOTEND = (*FFF_TOOLHEAD, "[10621] GB3+ Hot End Right 0.4mm [Assembled] Rev 1")
FFF_EXTRUDERS = (
    (*FFF_TOOLHEAD, "[12116] SERIES II METAL EXTRUDER LEFT [ASSEMBLED] REV2"),
    (*FFF_TOOLHEAD, "[12117] SERIES II METAL EXTRUDER RIGHT [ASSEMBLED] REV2"),
)
X_CARRIAGE = (*FFF_TOOLHEAD, "[10733] GB3 Trolley Base [Assembled]")
CABLE_CHAIN_LINK = "[10085] "
CABLE_CHAINS = (
    ("ChainX", "Gantry", (*BRIDGE_RAIL, "GB3 X Cable Carrier"), 2, min, 50),
    ("ChainY", "Frame", (BOTTOM, "GB3 Reg. Y Cable Carrier_W Enclosure"), 1, min, 48),
    ("ChainZ", "Frame", (BOTTOM, "[10838] GB3 Z Cable Carrier [Reg]"), 0, max, 34),
)
CARRIAGE_BRACKETS = ("[10728] ", "[10476] ")
GROUPS = {
    "Frame": [
        LOWER_FRAME,
        ("GB3 Reg. Wheeled Frame",),
        (RAILS, "GB3 Reg. Left Y Rail_W Enclosure"),
        (RAILS, "GB3 Reg. Right Y Rail_W Enclosure"),
    ],
    "Gantry": [X_RAIL],
    "Carriage": [X_CARRIAGE],
    "Bed": [(BOTTOM, "GB3 Reg. Bed Assembly")],
}
X_BELT, Y_BELT, XLT_Y_BELT, Z_BELT = "[10065] ", "[10066] ", "[10067] ", "[10069] "
BELT_SOURCES = {
    # The long Y belts span the fixed rails even though STEP parents them under the bridge.
    "Frame": [
        (MOVING_BRIDGE, Y_BELT, 2),
        ((*LOWER_FRAME, "GB3 Reg. Left Side Frame_W Enclosure"), Z_BELT, 1),
        ((*LOWER_FRAME, "GB3 Reg. Right Side Frame_W Enclosure"), Z_BELT, 1),
    ],
    "Gantry": [
        (X_CARRIAGE, X_BELT, 1),
    ],
}
OMIT = re.compile(
    r"trolley|extruder|hot.?end|filament|spool|viki|electrical box|cable carrier|side panel|magnet bracket|"
    r"\b(?:belt|bhcs|fhcs|shcs|washer|locknut|hex nut|t[- ]nut)(?=\W|_|$)|gigabox.*panel",
    re.IGNORECASE,
)
TOOLHEAD_OMIT = re.compile(r"^\[10733\] ")
FRONT_FRAME = "GB3 Reg. Front Frame_enclosure"
FRONT_HINGE_BARS = (
    "[11174] Gigabox Plastic Hinge Bottom",
    "[11175] Gigabox Plastic Hinge Top",
)
NAMEPLATE = "[10174] "
GB4_NAMEPLATE = "[12540] Name Plate Gigabot 4 [Machined]"
TERABOT_NAMEPLATE = "[11677] "
LOGO_PLATE = "[10929] "
XLT_LOGO_PLATE = "[10927] "
LIMIT_SWITCH = "[10201] "
UNTAGGED_PRINTED_PARTS = (
    "[10257] ",  # Y motor mount
    "[10471] ",  # X-axis cable chain support
    "[10524] ",  # Y-axis cable chain support
    "[10511] ",  # X/Y cable chain connector cover
    "[11732] ",  # Front LED cover
)
FINISHES = {
    "Satin aluminum": ((0.60, 0.64, 0.68), 0.28, 0.46),
    "Dark hardware": ((0.060, 0.069, 0.080), 0.12, 0.62),
    "Black polycarbonate": ((0.012, 0.012, 0.014), 0.0, 0.66),
    "Rubber wheels": ((0.023, 0.026, 0.030), 0.0, 0.8),
    "Build surface": ((0.008, 0.008, 0.009), 0.0, 0.88),
    "Black drive belts": ((0.014, 0.014, 0.015), 0.0, 0.82),
    "Black cable chains": ((0.018, 0.018, 0.020), 0.0, 0.72),
    "Black switch housing": ((0.009, 0.009, 0.010), 0.0, 0.58),
    "Switch actuator and contacts": ((0.63, 0.65, 0.68), 0.78, 0.30),
    "Matte black branding": ((0.006, 0.006, 0.006), 0.0, 0.72),
}


def finish_for(part_name, group):
    part = part_name.casefold()
    if group == "Bed" and part.startswith(("[10455] ", "[10457] ")):
        return "Build surface"
    if group in ("FrameBelts", "GantryBelts") or part.startswith((X_BELT, Y_BELT, XLT_Y_BELT, Z_BELT)):
        return "Black drive belts"
    if part.startswith(CABLE_CHAIN_LINK):
        return "Black cable chains"
    if re.search(r"(?:swivel|leveling) caster|v-groove wheel", part):
        return "Rubber wheels"
    if "[printed]" in part or part.startswith(UNTAGGED_PRINTED_PARTS):
        return "Black polycarbonate"
    if part.startswith(("[10138] ", "[10478] ", "[10479] ")) or re.search(
        r"\bcover\b|\b(?:stepper motor|nema \d+ stepper)\b|\bidler wheel\b", part
    ):
        return "Dark hardware"
    return "Satin aluminum"


def switch_shapes(shape):
    location = shape.Location()
    solids = TopExp_Explorer(shape.Located(TopLoc_Location()), TopAbs_SOLID)
    housing_count = contact_count = 0
    while solids.More():
        solid = solids.Current()
        box = Bnd_Box()
        BRepBndLib.Add_s(solid, box, False)
        # Only the housing spans the switch's full 6.35 mm thickness in local Z.
        is_housing = abs(box.CornerMax().Z() - box.CornerMin().Z() - 6.35) < 0.01
        housing_count += is_housing
        contact_count += not is_housing
        finish = "Black switch housing" if is_housing else "Switch actuator and contacts"
        yield finish, solid.Moved(location)
        solids.Next()
    if (housing_count, contact_count) != (1, 3):
        raise ValueError(f"Unexpected limit switch solids: {housing_count} housing, {contact_count} metal")


def finished_shapes(part_name, group, shape, *, precise=False):
    if part_name.startswith(LIMIT_SWITCH):
        yield from switch_shapes(shape)
        return
    finish = finish_for(part_name, group)
    is_gb4 = part_name == GB4_NAMEPLATE
    is_terabot = part_name.startswith(TERABOT_NAMEPLATE)
    if group not in ("Frame", "FrontObstruction") or not (
            is_gb4 or is_terabot or part_name.startswith((NAMEPLATE, LOGO_PLATE, XLT_LOGO_PLATE))):
        yield finish, shape
        return

    black_background = is_gb4 or is_terabot or part_name.startswith(NAMEPLATE)
    box = Bnd_Box()
    add_bounds = BRepBndLib.AddOptimal_s if is_gb4 or is_terabot or precise else BRepBndLib.Add_s
    add_bounds(shape, box, False)
    # The front faces -X; the lettering is engraved 0.020 in deep.
    engraving_x = box.CornerMin().X() + 0.508
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    has_engraving = False
    while faces.More():
        face = faces.Current()
        face_box = Bnd_Box()
        add_bounds(face, face_box, False)
        # Include the floor and walls of the cut, but not the shallower mounting countersinks.
        engraved = abs(face_box.CornerMax().X() - engraving_x) < 0.01
        has_engraving |= engraved
        yield ("Matte black branding" if black_background != engraved else finish), face
        faces.Next()
    if not has_engraving:
        raise ValueError(f"No recessed engraving faces found in {part_name}")


def make_materials(tool, *, finishes=FINISHES):
    materials = {}
    for finish, (color, metallic, roughness) in finishes.items():
        pbr = XCAFDoc_VisMaterialPBR()
        pbr.BaseColor = Quantity_ColorRGBA(*color, 1.0)
        pbr.Metallic = metallic
        pbr.Roughness = roughness
        material = XCAFDoc_VisMaterial()
        material.SetPbrMaterial(pbr)
        materials[finish] = tool.AddMaterial(material, TCollection_AsciiString(finish))
    return materials


def document():
    return TDocStd_Document(TCollection_ExtendedString("MDTV-XCAF"))


def name(label):
    attribute = TDataStd_Name()
    return attribute.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attribute) else ""


def resolve(label):
    referred = TDF_Label()
    return referred if XCAFDoc_ShapeTool.GetReferredShape_s(label, referred) else label


def components(label):
    labels = Sequence_TDF_Label()
    XCAFDoc_ShapeTool.GetComponents_s(label, labels)
    return [labels.Value(i) for i in range(1, labels.Length() + 1)]


def parts(label, location, *, include=(), omit=OMIT):
    for instance in components(label):
        part = resolve(instance)
        part_name = name(part)
        if omit.search(part_name) and not part_name.startswith(include):
            continue
        if name(label) == FRONT_FRAME and part_name.startswith(FRONT_HINGE_BARS):
            continue
        placed = location.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(instance))
        if XCAFDoc_ShapeTool.IsAssembly_s(part):
            yield from parts(part, placed, include=include, omit=omit)
        else:
            yield part_name, XCAFDoc_ShapeTool.GetShape_s(part).Moved(placed)


def locate(root, path):
    label, location = root, TopLoc_Location()
    for segment in path:
        matches = [item for item in components(label) if name(resolve(item)) == segment]
        if len(matches) != 1:
            raise ValueError(f"Expected one occurrence of {segment!r} in {name(label)!r}; found {len(matches)}")
        location = location.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(matches[0]))
        label = resolve(matches[0])
    return label, location


def group_parts(root, group, paths, *, belt_sources=BELT_SOURCES, carriage_path=X_CARRIAGE):
    for path in paths:
        # Enter the trolley base without walking the extruder assembly that contains it.
        include = CARRIAGE_BRACKETS if path == carriage_path else ()
        yield from parts(*locate(root, path), include=include)
    for path, belt_id, expected in belt_sources.get(group, ()):
        label, location = locate(root, path)
        belts = [(instance, resolve(instance)) for instance in components(label)]
        belts = [(instance, part) for instance, part in belts if name(part).startswith(belt_id)]
        if len(belts) != expected:
            raise ValueError(f"Expected {expected} {belt_id.strip()} belts under {path[-1]!r}; found {len(belts)}")
        for instance, part in belts:
            placed = location.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(instance))
            yield name(part), XCAFDoc_ShapeTool.GetShape_s(part).Moved(placed)


def nameplate_holes(shape, depth_axis, width_axis):
    holes = set()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        surface = BRepAdaptor_Surface(TopoDS.Face(faces.Current()))
        if surface.GetType() == GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            direction = cylinder.Axis().Direction().Coord()
            if abs(cylinder.Radius() - 1.5875) < 0.001 and abs(direction[depth_axis]) > 0.999:
                center = cylinder.Location().Coord()
                holes.add((round(center[1], 4), round(center[width_axis], 4)))
        faces.Next()
    if len(holes) != 4:
        raise ValueError(f"Expected four nameplate mounting holes; found {len(holes)}")
    return sorted(holes)


def gb4_nameplate_parts(selected, source):
    reader = STEPControl_Reader()
    if reader.ReadFile(str(source)) != IFSelect_RetDone or not reader.TransferRoots():
        raise ValueError(f"Unable to import GB4 nameplate: {source}")
    plate = reader.OneShape()
    new_holes = nameplate_holes(plate, depth_axis=2, width_axis=0)
    replaced = 0
    for part, shape in selected:
        if not part.startswith(NAMEPLATE):
            yield part, shape
            continue
        old_holes = nameplate_holes(shape, depth_axis=0, width_axis=2)
        dy, dz = (old - new for old, new in zip(old_holes[0], new_holes[0]))
        if any(abs(y + dy - old_y) > 0.01 or abs(z + dz - old_z) > 0.01
               for (y, z), (old_y, old_z) in zip(new_holes, old_holes)):
            raise ValueError("GB4 nameplate holes do not match the GB3 mount")
        old_box, new_box = Bnd_Box(), Bnd_Box()
        BRepBndLib.AddOptimal_s(shape, old_box, False)
        BRepBndLib.AddOptimal_s(plate, new_box, False)
        # Map the plate's width to +Z and its machined front to -X, seating the back against the frame.
        dx = old_box.CornerMax().X() + new_box.CornerMin().Z()
        transform = gp_Trsf()
        transform.SetValues(0, 0, -1, dx, 0, 1, 0, dy, 1, 0, 0, dz)
        yield GB4_NAMEPLATE, plate.Moved(TopLoc_Location(transform))
        replaced += 1
    if replaced != 1:
        raise ValueError(f"Expected one GB3 nameplate to replace; found {replaced}")


def fff_toolhead_parts(root):
    # The trolley base and its belt are already exported with the gantry.
    yield from parts(*locate(root, FFF_TOOLHEAD), omit=TOOLHEAD_OMIT)

    # The STEP has no left hotend. The matching extruder sleeves define the mirror plane.
    sleeve_centers = []
    for path in FFF_EXTRUDERS:
        sleeves = [shape for part, shape in parts(*locate(root, path), omit=TOOLHEAD_OMIT)
                   if part.startswith("[12115] ")]
        if len(sleeves) != 1:
            raise ValueError(f"Expected one extruder sleeve under {path[-1]!r}; found {len(sleeves)}")
        box = Bnd_Box()
        BRepBndLib.Add_s(sleeves[0], box, False)
        sleeve_centers.append((box.CornerMin().Z() + box.CornerMax().Z()) / 2)
    mirror_z = sum(sleeve_centers) / 2
    mirror = gp_Trsf()
    mirror.SetMirror(gp_Ax2(gp_Pnt(0, 0, mirror_z), gp_Dir(0, 0, 1)))
    for part, shape in parts(*locate(root, RIGHT_HOTEND), omit=TOOLHEAD_OMIT):
        yield part, BRepBuilderAPI_Transform(shape, mirror, True).Shape()


def add_cable_chains(root, scene_tool, material_tool, material, assemblies, deflection,
                     *, chains=CABLE_CHAINS, transform=None, reroute=None,
                     link_prefixes=(CABLE_CHAIN_LINK,)):
    for chain_name, parent, path, fixed_axis, fixed_extreme, count in chains:
        links = []
        for part, shape in parts(*locate(root, path), include=link_prefixes):
            if not part.startswith(link_prefixes):
                continue
            if transform is not None:
                shape = shape.Moved(transform)
            box = Bnd_Box()
            BRepBndLib.Add_s(shape, box, False)
            links.append((box.Center(), shape))
        if len(links) != count:
            raise ValueError(f"{chain_name}: expected {count} links, found {len(links)}")

        # STEP occurrence order is arbitrary. Walk adjacent links starting at the fixed end.
        center, shape = fixed_extreme(links, key=lambda link: link[0].Coord()[fixed_axis])
        links.remove((center, shape))
        ordered = [shape]
        while links:
            i = min(range(len(links)), key=lambda index: center.Distance(links[index][0]))
            next_center, shape = links.pop(i)
            if not 15 < center.Distance(next_center) < 25:
                raise ValueError(f"{chain_name}: invalid link spacing at link {len(ordered) + 1}")
            ordered.append(shape)
            center = next_center
        if reroute is not None:
            ordered = reroute(chain_name, ordered)

        assembly = scene_tool.NewShape()
        TDataStd_Name.Set_s(assembly, TCollection_ExtendedString(chain_name))
        for i, shape in enumerate(ordered):
            if not BRepMesh_IncrementalMesh(shape, deflection, False, 0.65, True).IsDone():
                raise ValueError(f"Meshing failed for {chain_name} link {i}")
            label = scene_tool.AddShape(shape.Located(TopLoc_Location()), False)
            material_tool.SetShapeMaterial(label, material)
            component = scene_tool.AddComponent(assembly, label, shape.Location())
            TDataStd_Name.Set_s(component, TCollection_ExtendedString(f"Link_{i:03d}"))
        component = scene_tool.AddComponent(assemblies[parent], assembly, TopLoc_Location())
        TDataStd_Name.Set_s(component, TCollection_ExtendedString(chain_name))


def export(source, output, deflection, *, include_fff_toolhead=False, gb4_nameplate=None, layout=None):
    groups = layout["groups"] if layout else GROUPS
    expected_root = layout["root"] if layout else ROOT
    doc = document()
    reader = STEPCAFControl_Reader()
    reader.SetColorMode(False)
    reader.SetLayerMode(False)
    if reader.ReadFile(str(source)) != IFSelect_RetDone or not reader.Transfer(doc):
        raise ValueError(f"Unable to import STEP assembly: {source}")
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    roots = Sequence_TDF_Label()
    tool.GetFreeShapes(roots)
    root = next((roots.Value(i) for i in range(1, roots.Length() + 1)
                 if name(roots.Value(i)) == expected_root), None)
    if root is None:
        raise ValueError(f"Expected assembly {expected_root!r}")
    if layout:
        layout["initialize"](root)

    scene = document()
    scene_tool = XCAFDoc_DocumentTool.ShapeTool_s(scene.Main())
    material_tool = XCAFDoc_DocumentTool.VisMaterialTool_s(scene.Main())
    materials = make_materials(material_tool)
    builder = BRep_Builder()
    bounds = {}
    assemblies = {}
    for group, paths in groups.items():
        compound = TopoDS_Compound()
        builder.MakeCompound(compound)
        finishes = {}
        count = 0
        options = {"belt_sources": layout["belts"], "carriage_path": layout["carriage"]} if layout else {}
        select = layout.get("select") if layout else None
        selected = select(root, group, paths) if select else group_parts(root, group, paths, **options)
        if layout:
            selected = layout["prepare"](group, selected)
        if group == "Frame" and gb4_nameplate is not None:
            selected = gb4_nameplate_parts(selected, gb4_nameplate)
        if group == "Carriage" and include_fff_toolhead:
            selected = chain(selected, fff_toolhead_parts(root))
        for part_name, shape in selected:
            for finish, finished_shape in finished_shapes(part_name, group, shape):
                if finish not in finishes:
                    finishes[finish] = TopoDS_Compound()
                    builder.MakeCompound(finishes[finish])
                builder.Add(finishes[finish], finished_shape)
            builder.Add(compound, shape)
            count += 1
        if count == 0:
            raise ValueError(f"No exportable solids in {group}")
        box = Bnd_Box()
        BRepBndLib.Add_s(compound, box, False)
        bounds[group] = (*box.CornerMin().Coord(), *box.CornerMax().Coord())
        print(f"{group}: {count} parts, STEP bounds in mm: {tuple(round(v, 1) for v in bounds[group])}", flush=True)
        mesh = BRepMesh_IncrementalMesh(compound, deflection, False, 0.65, True)
        if not mesh.IsDone():
            raise ValueError(f"Meshing failed for {group}")
        assembly = scene_tool.NewShape()
        assemblies[group] = assembly
        TDataStd_Name.Set_s(assembly, TCollection_ExtendedString(group))
        for finish, shapes in finishes.items():
            label = scene_tool.AddShape(shapes, False)
            TDataStd_Name.Set_s(label, TCollection_ExtendedString(finish))
            material_tool.SetShapeMaterial(label, materials[finish])
            component = scene_tool.AddComponent(assembly, label, TopLoc_Location())
            TDataStd_Name.Set_s(component, TCollection_ExtendedString(finish))

    component = scene_tool.AddComponent(assemblies["Gantry"], assemblies["Carriage"], TopLoc_Location())
    TDataStd_Name.Set_s(component, TCollection_ExtendedString("Carriage"))
    options = {"chains": layout["chains"], "transform": layout["transform"],
               "reroute": layout.get("reroute")} if layout else {}
    if layout and "link_prefixes" in layout:
        options["link_prefixes"] = layout["link_prefixes"]
    add_cable_chains(root, scene_tool, material_tool, materials["Black cable chains"], assemblies, deflection, **options)
    scene_tool.UpdateAssemblies()

    bed = bounds["Bed"]
    # The bed's thin local axis identifies which axis is vertical in this STEP export.
    up = min(range(3), key=lambda i: bed[i + 3] - bed[i])
    if up not in (1, 2):
        raise ValueError("Unexpected STEP orientation: bed is neither Y-up nor Z-up")
    bridge = bounds["Gantry"]
    # This SolidWorks assembly uses CAD X for front/back; the bridge spans the other horizontal axis.
    cross_axis = 3 - up
    if bridge[3] - bridge[0] > 250 or bridge[cross_axis + 3] - bridge[cross_axis] < 500:
        raise ValueError("Exported gantry does not match the moving bridge footprint")
    converter = RWGltf_CafWriter(TCollection_AsciiString(str(output)), True)
    converter.SetMergeFaces(True)
    coords = converter.ChangeCoordinateSystemConverter()
    coords.SetInputLengthUnit(0.001)
    if up == 1:
        coords.SetInputCoordinateSystem(RWMesh_CoordinateSystem_Yup)
    if not converter.Perform(scene, IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString(),
                             Message_ProgressRange()):
        raise ValueError(f"Unable to write {output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", type=Path)
    parser.add_argument("glb", type=Path)
    parser.add_argument("--deflection", type=float, default=1.0, help="Mesh tolerance in mm (default: 1.0)")
    parser.add_argument("--include-fff-toolhead", action="store_true", help="Include the original GB3 filament toolhead")
    parser.add_argument("--gb4-nameplate", type=Path, help="Replace the GB3+ plate with the [12540] machined STEP")
    args = parser.parse_args()
    if args.glb.suffix.lower() != ".glb" or not 0 < args.deflection <= 10:
        parser.error("Provide a .glb output path and a deflection in (0, 10] mm")
    if args.glb.exists():
        parser.error(f"Output already exists: {args.glb}")
    export(args.step, args.glb, args.deflection, include_fff_toolhead=args.include_fff_toolhead,
           gb4_nameplate=args.gb4_nameplate)


if __name__ == "__main__":
    main()
