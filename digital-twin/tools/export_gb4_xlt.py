"""Export the native XLT mechanics with the shared animated GB4 preview toolhead."""

import argparse
from copy import deepcopy
import json
import math
from pathlib import Path
import struct

import export_gb3_base as cad
from OCP.gp import gp_Quaternion, gp_Vec


BOTTOM = "GB3 XLT Bottom Assembly_W Enclosure"
RAILS = "GB3 XLT Rail Assembly_W Enclosure"
LOWER = (BOTTOM, "GB3 XLT Lower Frame_W Enclosure")
BRIDGE = (RAILS, "GB3 XLT Bridge Rail")
X_RAIL = (*BRIDGE, "GB3 XLT X Rail")
CARRIAGE = (*BRIDGE, "GB3 Extruder", "[10733] GB3 Trolley Base [Assembled]")
FRONT = "GB3 XLT Front Frame_W Enclosure"
GROUPS = {
    "Frame": [
        LOWER, ("GB3 XLT Wheeled Platform_XLT",),
        (RAILS, "GB3 XLT Left Y Rail_W Enclosure"),
        (RAILS, "GB3 XLT Right Y Rail_W Enclosure"),
    ],
    "Gantry": [X_RAIL],
    "Carriage": [CARRIAGE],
    "Bed": [(BOTTOM, "GB3 XLT Bed Assy")],
}
BELTS = {
    "Frame": [
        ((*X_RAIL, "[10904] Bridge Rail XLT [Assembled]"), cad.XLT_Y_BELT, 2),
        ((*LOWER, "GB3 XLT Left Side Frame_W Enclosure"), cad.Z_BELT, 1),
        ((*LOWER, "GB3 XLT Right Side Frame_W Enclosure"), cad.Z_BELT, 1),
    ],
    "Gantry": [(CARRIAGE, cad.X_BELT, 1)],
}
CHAINS = (
    ("ChainX", "Gantry", (*BRIDGE, "GB3 X Cable Carrier"), 2, min, 50),
    ("ChainY", "Frame", (BOTTOM, "GB3 XLT Y Cable Carrier"), 1, min, 55),
    ("ChainZ", "Frame", (BOTTOM, "[11073] GB3+ Z Cable Carrier [XLT]"), 0, max, 34),
)
# Same [10347] shelf in the regular STEP, measured in canonical millimeters.
REGULAR_SHELF = (-61.7498294623, 391.8541495615, -480.1680590394,
                 -36.3498294623, 442.6541495615, -409.0480590394)
FRONT_PARTS = ("[10927] ", "[10929] ", "[10103] ", "[10174] ", "[11732] ", "[10908] ", "[10634] ")

def extend_z_chain(chain_name, shapes):
    if chain_name != "ChainZ":
        return shapes
    centers = []
    for shape in shapes:
        box = cad.Bnd_Box()
        cad.BRepBndLib.Add_s(shape, box, False)
        centers.append(box.Center())
    start, end = centers[0], centers[-1]
    radius = (start.X() - end.X()) / 2
    pitch = sum(a.Distance(b) for a, b in zip(centers, centers[1:])) / (len(centers) - 1)
    count = 50
    length = pitch * (count - 1)
    entry = (length - math.pi * radius - (end.Y() - start.Y())) / 2
    if radius <= 0 or entry <= 0:
        raise ValueError("Unexpected XLT Z-chain anchor arrangement")
    points = []
    for i in range(count):
        distance = length * i / (count - 1)
        if distance < entry:
            x, y = start.X(), start.Y() - distance
        elif distance < entry + math.pi * radius:
            angle = (distance - entry) / radius
            x = start.X() - radius + radius * math.cos(angle)
            y = start.Y() - entry - radius * math.sin(angle)
        else:
            x, y = end.X(), start.Y() - entry + distance - entry - math.pi * radius
        points.append(cad.gp_Pnt(x, y, start.Z()))
    points[0], points[-1] = start, end
    result = []
    for i, point in enumerate(points):
        original = min(i, len(shapes) - 1)
        old_direction = gp_Vec(centers[max(0, original - 1)], centers[min(original + 1, len(centers) - 1)])
        direction = gp_Vec(points[max(0, i - 1)], points[min(i + 1, count - 1)])
        transform = cad.gp_Trsf()
        transform.SetRotation(gp_Quaternion(old_direction, direction))
        rotated = centers[original].Transformed(transform)
        transform.SetTranslationPart(gp_Vec(rotated, point))
        result.append(shapes[original].Moved(cad.TopLoc_Location(transform)))
    print("Z-chain preview: 50 original-geometry links, rerouted for XLT bed travel (source: 34)", flush=True)
    return result


def read_glb(path):
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data)
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError(f"Invalid GLB: {path}")
    document = binary = None
    offset = 12
    while offset < length:
        size, kind = struct.unpack_from("<I4s", data, offset)
        chunk = data[offset + 8:offset + 8 + size]
        if kind == b"JSON":
            document = json.loads(chunk)
        elif kind == b"BIN\0":
            binary = chunk
        offset += 8 + size
    if document is None or binary is None or len(document.get("buffers", [])) != 1:
        raise ValueError("Expected one embedded GLB buffer")
    return document, bytearray(binary)


def write_glb(path, document, binary):
    document["buffers"] = [{"byteLength": len(binary)}]
    data = json.dumps(document, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    data += b" " * (-len(data) % 4)
    binary += b"\0" * (-len(binary) % 4)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(data) + len(binary))
                     + struct.pack("<I4s", len(data), b"JSON") + data
                     + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def blacken_belts(document):
    belts = [node for node in document["nodes"] if node.get("name") == "Black drive belts"]
    if len(belts) != 2:
        raise ValueError(f"Expected two XLT belt finish batches; found {len(belts)}")
    finishes = {}
    for node in belts:
        for primitive in document["meshes"][node["mesh"]]["primitives"]:
            source = primitive["material"]
            if source not in finishes:
                material = deepcopy(document["materials"][source])
                material["name"] = "XLT matte black drive belts"
                material["pbrMetallicRoughness"].update({
                    "baseColorFactor": [0.002, 0.002, 0.002, 1],
                    "metallicFactor": 0,
                    "roughnessFactor": 0.95,
                })
                finishes[source] = len(document["materials"])
                document["materials"].append(material)
            primitive["material"] = finishes[source]


def copy_subtree(target, binary, donor, donor_binary, source_index):
    maps = {key: {} for key in ("nodes", "meshes", "materials", "accessors", "bufferViews")}

    def copy(kind, index):
        if index in maps[kind]:
            return maps[kind][index]
        item = deepcopy(donor[kind][index])
        dest = target.setdefault(kind, [])
        result = len(dest)
        maps[kind][index] = result
        dest.append(item)
        if kind == "nodes":
            if "mesh" in item:
                item["mesh"] = copy("meshes", item["mesh"])
            if "children" in item:
                item["children"] = [copy("nodes", child) for child in item["children"]]
            if "skin" in item:
                raise ValueError("Shared toolhead must not be skinned")
        elif kind == "meshes":
            for primitive in item["primitives"]:
                if primitive.get("extensions") or primitive.get("targets"):
                    raise ValueError("Expected uncompressed rigid toolhead geometry")
                primitive["attributes"] = {key: copy("accessors", value) for key, value in primitive["attributes"].items()}
                for key, array in (("indices", "accessors"), ("material", "materials")):
                    if key in primitive:
                        primitive[key] = copy(array, primitive[key])
        elif kind == "materials":
            if "textures" in donor:
                raise ValueError("Shared toolhead must use embedded untextured finishes")
        elif kind == "accessors":
            if "sparse" in item or "bufferView" not in item:
                raise ValueError("Expected dense toolhead attributes")
            item["bufferView"] = copy("bufferViews", item["bufferView"])
        elif kind == "bufferViews":
            if item.get("buffer", 0) != 0:
                raise ValueError("Expected embedded toolhead geometry")
            binary.extend(b"\0" * (-len(binary) % 4))
            start = item.get("byteOffset", 0)
            item["byteOffset"] = len(binary)
            item["buffer"] = 0
            binary.extend(donor_binary[start:start + item["byteLength"]])
        return result

    return copy("nodes", source_index)


def named_node(document, name):
    matches = [i for i, node in enumerate(document["nodes"]) if node.get("name") == name]
    if len(matches) != 1:
        raise ValueError(f"Expected one {name}; found {len(matches)}")
    return matches[0]


def copy_toolhead(target, binary, donor, donor_binary, translation):
    source = named_node(donor, "Carriage")
    gantries = [node for node in target["nodes"] if node.get("name") == "Gantry"]
    if len(gantries) != 1:
        raise ValueError("Expected one shared Carriage and one target Gantry")
    gantry = gantries[0]
    old = [i for i in gantry["children"] if target["nodes"][i].get("name") == "Carriage"]
    if len(old) != 1:
        raise ValueError("Expected one native carriage placeholder")
    target["nodes"][old[0]]["name"] = "Unused native carriage"
    carriage = copy_subtree(target, binary, donor, donor_binary, source)
    node = target["nodes"][carriage]
    if "matrix" in node or node.get("rotation", [0, 0, 0, 1]) != [0, 0, 0, 1]:
        raise ValueError("Shared carriage must use canonical axes")
    node["translation"] = translation
    gantry["children"] = [carriage if index == old[0] else index for index in gantry["children"]]


def export(source, output, donor_path, deflection=1.0, *, gb4_nameplate=None):
    transform = cad.gp_Trsf()
    # Autodesk XLT: +X is up, +Y rearward, +Z left. Match the regular Y-up GLB.
    transform.SetValues(0, 1, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0)
    location = cad.TopLoc_Location(transform)
    front_parts = []
    translation = []

    def initialize(root):
        shelves = [shape.Moved(location) for part, shape in
                   cad.parts(*cad.locate(root, CARRIAGE), include=("[10347] ",))
                   if part.startswith("[10347] ")]
        if len(shelves) != 1:
            raise ValueError("Expected one matching [10347] carriage shelf")
        box = cad.Bnd_Box()
        cad.BRepBndLib.AddOptimal_s(shelves[0], box, False)
        bounds = (*box.CornerMin().Coord(), *box.CornerMax().Coord())
        if any(abs(bounds[i + 3] - bounds[i] - (REGULAR_SHELF[i + 3] - REGULAR_SHELF[i])) > 0.01 for i in range(3)):
            raise ValueError("The XLT shelf does not match the shared toolhead mount")
        translation.extend((bounds[i] - REGULAR_SHELF[i]) / 1000 for i in range(3))
        print(f"Shared toolhead shelf translation (m): {translation}", flush=True)

    def prepare(group, selected):
        for part, shape in selected:
            if "hood" in part.casefold() or part.startswith(cad.FRONT_HINGE_BARS):
                continue
            shape = shape.Moved(location)
            box = cad.Bnd_Box()
            cad.BRepBndLib.Add_s(shape, box, False)
            if box.IsVoid():
                print(f"Skipping empty STEP component: {part}", flush=True)
                continue
            if group == "Frame" and part.startswith(FRONT_PARTS) and box.CornerMin().Y() > 680 and box.CornerMax().X() < -125:
                front_parts.append((part, shape))
                continue
            if group == "Bed" and part.startswith("[10456] "):
                part = "[10455] XLT build surface"
            yield part, shape

    cad.export(source, output, deflection, layout={
        "root": "GB3 XLT Assembly", "groups": GROUPS, "belts": BELTS,
        "carriage": CARRIAGE, "chains": CHAINS, "transform": location, "prepare": prepare,
        "initialize": initialize,
        "reroute": extend_z_chain,
    })
    # Export the front obstruction separately so fading does not depend on triangle offsets.
    if len(front_parts) != 7:
        raise ValueError(f"Expected seven front obstruction parts; found {len(front_parts)}")
    if gb4_nameplate is not None:
        front_parts = list(cad.gb4_nameplate_parts(front_parts, gb4_nameplate))
    # The same export path writes a small, independent finish-batched front assembly.
    front_doc = cad.document()
    tool = cad.XCAFDoc_DocumentTool.ShapeTool_s(front_doc.Main())
    materials = cad.XCAFDoc_DocumentTool.VisMaterialTool_s(front_doc.Main())
    finishes = cad.make_materials(materials)
    builder = cad.BRep_Builder()
    assembly = tool.NewShape()
    cad.TDataStd_Name.Set_s(assembly, cad.TCollection_ExtendedString("FrontObstruction"))
    batches = {}
    for part, shape in front_parts:
        for finish, solid in cad.finished_shapes(part, "Frame", shape, precise=True):
            key = (part if part == cad.GB4_NAMEPLATE or part.startswith(cad.XLT_LOGO_PLATE) else "", finish)
            if key not in batches:
                batches[key] = cad.TopoDS_Compound()
                builder.MakeCompound(batches[key])
            builder.Add(batches[key], solid)
    for (part, finish), solid in batches.items():
        if not cad.BRepMesh_IncrementalMesh(solid, deflection, False, 0.65, True).IsDone():
            raise ValueError(f"Meshing failed for front finish {finish}")
        label = tool.AddShape(solid, False)
        mesh_name = f"{part} {finish}".strip()
        cad.TDataStd_Name.Set_s(label, cad.TCollection_ExtendedString(mesh_name))
        materials.SetShapeMaterial(label, finishes[finish])
        component = tool.AddComponent(assembly, label, cad.TopLoc_Location())
        cad.TDataStd_Name.Set_s(component, cad.TCollection_ExtendedString(mesh_name))
    tool.UpdateAssemblies()
    front_path = output.with_suffix(".front.glb")
    if front_path.exists():
        raise ValueError(f"Temporary export already exists: {front_path}")
    try:
        writer = cad.RWGltf_CafWriter(cad.TCollection_AsciiString(str(front_path)), True)
        writer.SetMergeFaces(True)
        coords = writer.ChangeCoordinateSystemConverter()
        coords.SetInputLengthUnit(0.001)
        coords.SetInputCoordinateSystem(cad.RWMesh_CoordinateSystem_Yup)
        if not writer.Perform(front_doc, cad.IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString(), cad.Message_ProgressRange()):
            raise ValueError("Could not export front obstruction")
        target, binary = read_glb(output)
        front, front_binary = read_glb(front_path)
        front_root = copy_subtree(target, binary, front, front_binary, named_node(front, "FrontObstruction"))
        target["nodes"][named_node(target, "Frame")].setdefault("children", []).append(front_root)
        donor, donor_binary = read_glb(donor_path)
        copy_toolhead(target, binary, donor, donor_binary, translation)
        blacken_belts(target)
        target["scenes"][target.get("scene", 0)].setdefault("extras", {}).update({
            "model": "GB4 XLT", "toolhead": "Shared regular GB4 preview toolhead",
            "zChain": "Preview extension: 50 links, source has 34",
        })
        write_glb(output, target, binary)
    finally:
        front_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", type=Path)
    parser.add_argument("glb", type=Path)
    parser.add_argument("--toolhead", type=Path, default=Path(__file__).resolve().parents[1] / "public" / "cad" / "gigabot-4-regular.glb")
    parser.add_argument("--gb4-nameplate", type=Path, help="Replace the GB3+ plate with the [12540] machined STEP")
    args = parser.parse_args()
    if args.glb.exists() or args.glb.suffix.lower() != ".glb":
        parser.error("Choose a new .glb output path")
    temporary = args.glb.with_suffix(".partial.glb")
    if temporary.exists():
        parser.error(f"Temporary export already exists: {temporary}")
    try:
        export(args.step, temporary, args.toolhead, gb4_nameplate=args.gb4_nameplate)
        temporary.rename(args.glb)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
