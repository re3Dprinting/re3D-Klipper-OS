"""Create unverified GBX FGF previews from the three existing FFF machine bases."""

import argparse
from pathlib import Path
import re

from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakePrism
from OCP.TopAbs import TopAbs_SOLID
from OCP.gp import gp_Pnt, gp_Vec

import export_gb3_base as cad
import export_gb4_xlt as xlt
import export_terabot as terabot
from export_gb4_xlt import copy_subtree, named_node, read_glb, write_glb


GBX = "[11747] Extruder [Assembled] [GBX-GBX-XLT-TBX]"
GBX_RAIL = ("GBX Reg. Rail Assembly", "GBX X Rail", "GBX Bridge Rail Assembly")
GBX_EXTRUDER = ("GBX Reg. Rail Assembly", "GBX X Rail", "[11747] GBX Extruder Assembly")
NATIVE_CHAINS = (
    ("ChainX", "Gantry", ("GBX Reg. Rail Assembly", "GBX X Rail", "[11486] GBX X rail Cable Carrier"), 2, min, 41),
    ("ChainY", "Frame", ("GBX Reg. Rail Assembly", "[11487] GBX Reg Y Rail Cable Carrier"), 0, max, 50),
    ("ChainZ", "Frame", ("GBX Reg. Bottom Assembly_W Enclosure", "[10838] GB3 Z Cable Carrier [Reg]"), 0, max, 34),
)
XLT_NATIVE_CHAINS = (
    ("ChainX", "Gantry", ("GBX XLT Rail Assembly", "GBX X Rail", "[11486] GBX X rail Cable Carrier"), 2, min, 41),
    ("ChainZ", "Frame", ("GBX XLT Bottom Assembly", "[11073] GB3+ Z Cable Carrier [XLT]"), 0, max, 34),
)
REFERENCE_MOUNTING = (
    "GBX Regular reference preview: native X/Y runway rails, linear guides, six bearing "
    "blocks, bridge supports and X/Y drive hardware from GBX Reg. Assembly; newer GBX toolhead aligned "
    "to the native [11382] backplate position without scaling. Original FFF trolley removed. "
    "FFF lower frame, bed and Z mechanics retained; native reference X/Y/Z cable chains, "
    "printed toolhead chain arm, thrust plate and mounting bolts. Physical mounting interfaces, "
    "guide-end travel and physical XY registration remain unverified. No adapter is fabricated."
)
XLT_REFERENCE_MOUNTING = (
    "Unverified GBX XLT reference preview: native X/Y rails, linear guides, six bearing blocks, "
    "bridge supports, drives, X chain and toolhead chain arm from [12161] Assembled GBX [XLT]. "
    "Newer GBX toolhead aligned to the native backplate without scaling. Original lower frame, "
    "bed and branding retained. Reference has no Y chain: 50 unscaled Regular GBX Y-chain links, "
    "end brackets and start support are adapted to the native carriage datum as an approximate preview. "
    "Y routing and the borrowed start mount are unverified. Z chain uses 50 original-geometry links for preview "
    "travel; source has 34. Physical interfaces, collision clearance and XY calibration remain unverified."
)
MOUNTING = (
    "Approximate TBX preview, not a native TBX assembly: newer GBX head with the "
    "native GBX X/Y rails, six bearing blocks, drives and stock chain supports. "
    "The approved X assembly is raised rigidly about 30 mm to seat the native Y hardware. "
    "Rail/guide/belt profiles are lengthened to the Terabot spans; source end features are retained, "
    "but the added center sections do not reproduce a verified machining/hole pattern. "
    "Terabot frame, bed and Z mechanics retained; old Y rails, blocks and drives removed. The GBX chain arm connects "
    "directly to the native end bracket: no outboard bar, stacked supports or custom shelves. "
    "X uses 61 unscaled GBX links (source: 41). "
    "Y uses 64 unscaled GBX links (source: 50), native end "
    "brackets and the [11345] start support. Both routes and borrowed support placements are "
    "approximate. Mounting holes, interfaces and collision clearance remain unverified."
)
VARIANTS = (
    ("regular", "gigabot-4-regular.glb", "gigabot-x.glb"),
    ("xlt", "gigabot-4-xlt.glb", "gigabot-x-xlt.glb"),
    ("terabot", "terabot.glb", "terabot-x.glb"),
)
TOOLHEAD_ACCENTS = {
    "Heater cuffs": cad.FINISHES["Dark hardware"],
    "Extruder screw": ((0.22, 0.27, 0.32), 0.75, 0.30),
}


def read_step(source, expected):
    reader = cad.STEPCAFControl_Reader()
    reader.SetNameMode(True)
    if reader.ReadFile(str(source)) != cad.IFSelect_RetDone:
        raise ValueError(f"Unable to read STEP: {source}")
    document = cad.document()
    if not reader.Transfer(document):
        raise ValueError(f"Unable to import STEP: {source}")
    tool = cad.XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    roots = cad.Sequence_TDF_Label()
    tool.GetFreeShapes(roots)
    matches = [roots.Value(i) for i in range(1, roots.Length() + 1)
               if cad.name(roots.Value(i)) == expected]
    if len(matches) != 1:
        raise ValueError(f"Expected one STEP root {expected!r}; found {len(matches)}")
    return document, matches[0]


def shape_bounds(shape):
    box = cad.Bnd_Box()
    cad.BRepBndLib.AddOptimal_s(shape, box, False)
    if box.IsVoid():
        raise ValueError("Empty GBX or trolley component")
    return box


def compact_buffers(document, binary):
    packed = bytearray()
    views = []
    for accessor in document["accessors"]:
        view = document["bufferViews"][accessor["bufferView"]]
        width = {"SCALAR": 1, "VEC3": 3}.get(accessor["type"])
        size = {5123: 2, 5125: 4, 5126: 4}.get(accessor["componentType"])
        if width is None or size is None or view.get("byteStride", width * size) != width * size:
            raise ValueError("Expected tightly packed scalar or VEC3 CAD attributes")
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        length = accessor["count"] * width * size
        if start + length > view.get("byteOffset", 0) + view["byteLength"]:
            raise ValueError("CAD accessor exceeds its buffer view")
        packed.extend(b"\0" * (-len(packed) % 4))
        views.append({"buffer": 0, "byteOffset": len(packed), "byteLength": length,
                      **({"target": view["target"]} if "target" in view else {})})
        packed.extend(binary[start:start + length])
        accessor["bufferView"] = len(views) - 1
        accessor["byteOffset"] = 0
    document["bufferViews"] = views
    return packed


def adapt_xlt_y_chain(document, binary, regular, regular_binary):
    source_bounds = regular["nodes"][named_node(regular, "Carriage")]["extras"]["mountReferenceBounds"]
    target_bounds = document["nodes"][named_node(document, "Carriage")]["extras"]["mountReferenceBounds"]
    if any(abs((target_bounds[i + 3] - target_bounds[i]) -
               (source_bounds[i + 3] - source_bounds[i])) > 0.00001 for i in range(3)):
        raise ValueError("Cannot register the XLT Y chain: native backplate dimensions differ")
    delta = [(target_bounds[i] + target_bounds[i + 3] - source_bounds[i] - source_bounds[i + 3]) / 2
             for i in range(3)]
    for name in ("ChainY", "ChainYFixedMount", "ChainYMovingMount", "NativeYChainStart"):
        parent = document["nodes"][named_node(document, "Gantry" if name == "ChainYMovingMount" else "Frame")]
        parent["children"] = [index for index in parent.get("children", [])
                              if document["nodes"][index].get("name") != name]
        copied = copy_subtree(document, binary, regular, regular_binary, named_node(regular, name))
        node = document["nodes"][copied]
        node["translation"] = [value + offset for value, offset in zip(node.get("translation", [0, 0, 0]), delta)]
        node.setdefault("extras", {}).update({
            "adaptation": "Approximate XLT placement from Regular GBX; routing and start mount unverified",
            "placementDatum": "Matching native [11382] backplates",
            "translationMm": [value * 1000 for value in delta],
        })
        parent["children"].append(copied)


def extend_tbx_chain(name, shapes):
    axis, expected, extra, trim = {"ChainX": (2, 41, 10, 0), "ChainY": (0, 50, 14, 14)}[name]
    if len(shapes) != expected:
        raise ValueError(f"Unexpected source count for the approximate TBX {name}")
    shapes = shapes[trim:]
    centers = [shape_bounds(shape).Center() for shape in shapes]
    pitch = centers[1].Coord()[axis] - centers[0].Coord()[axis]
    nose = max(range(len(centers)), key=lambda i: centers[i].Coord()[axis] * pitch)
    lower = next((i - 1 for i, point in enumerate(centers)
                  if abs(point.Y() - centers[0].Y()) > 0.1), -1)
    upper = next((i for i in range(nose + 1, len(centers))
                  if abs(centers[i].Y() - centers[-1].Y()) < 0.1), len(centers))
    if not 3 < lower < nose < upper < len(shapes) - 3 or not 19 < abs(pitch) < 21:
        raise ValueError("Unexpected GBX rolling profile for the approximate TBX chain")

    def shifted(shape, distance):
        transform = cad.gp_Trsf()
        transform.SetTranslation(gp_Vec(distance if axis == 0 else 0, 0, distance if axis == 2 else 0))
        return shape.Moved(cad.TopLoc_Location(transform))

    # Extend both runs without moving the remaining attachment links.
    return (shapes[:lower + 1] + [shifted(shapes[lower], pitch * i) for i in range(1, extra + 1)] +
            [shifted(shape, pitch * extra) for shape in shapes[lower + 1:upper + 1]] +
            [shifted(shapes[upper], pitch * i) for i in range(extra - 1, -1, -1)] + shapes[upper + 1:])


def tbx_parts(root, regular, target_backplate):
    normalization = cad.gp_Trsf()
    normalization.SetValues(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0)
    normalized = cad.TopLoc_Location(normalization)
    rails = [shape.Moved(normalized) for part, shape in
             cad.parts(*cad.locate(root, terabot.BRIDGE), omit=terabot.OMIT)
             if part.startswith("[11582] ")]
    if len(rails) != 1:
        raise ValueError("Expected the original Terabot bridge span")
    delta = gp_Vec(regular["backplate"].Center(), target_backplate.Center())
    head_transform = cad.gp_Trsf()
    head_transform.SetTranslation(delta)
    head_location = cad.TopLoc_Location(head_transform)
    links = [shape for part, shape in cad.parts(*cad.locate(regular["root"], NATIVE_CHAINS[0][2]),
                                               include=("[11486_11487] GBX Cable Carrier_",))
             if part.startswith("[11486_11487] GBX Cable Carrier_")]
    if len(links) != 41:
        raise ValueError("Expected 41 unscaled GBX links for the TBX preview")
    chain_location = head_location
    moving = regular["groups"]["ChainXMovingMount"]
    moving_mount = [(part, shape.Moved(chain_location)) for part, shape in moving]
    fixed_mount = [(part, shape.Moved(chain_location)) for part, shape in regular["groups"]["ChainXFixedMount"]]
    rail = shape_bounds(rails[0])
    deck_y = shape_bounds(fixed_mount[0][1]).CornerMin().Y()
    def touching(label, first, second):
        distance = BRepExtrema_DistShapeShape(first, second)
        if not distance.IsDone() or distance.Value() > 0.05:
            raise ValueError(f"TBX attachment does not seat: {label}")

    def single_piece(label, shape):
        solids = cad.TopExp_Explorer(shape, TopAbs_SOLID)
        count = 0
        while solids.More():
            count += 1
            solids.Next()
        if count != 1 or not BRepCheck_Analyzer(shape).IsValid():
            raise ValueError(f"TBX {label} must be one valid connected solid")
        return shape

    def translated(shape, distance, axis=2):
        transform = cad.gp_Trsf()
        vector = [0, 0, 0]
        vector[axis] = distance
        transform.SetTranslation(gp_Vec(*vector))
        return shape.Moved(cad.TopLoc_Location(transform))

    def lengthened(shape, low, high, label, axis=2):
        box = shape_bounds(shape)
        a, b = box.CornerMin().Coord(), box.CornerMax().Coord()
        left_shift, right_shift = low - a[axis], high - b[axis]
        gap = right_shift - left_shift
        if gap <= 0:
            raise ValueError(f"TBX {label} must extend the native span")
        center = box.Center().Coord()[axis]
        origin = [value - 1 for value in a]
        size = [hi - lo + 2 for lo, hi in zip(a, b)]
        size[axis] = center - a[axis] + 1
        left = BRepAlgoAPI_Common(shape, BRepPrimAPI_MakeBox(
            gp_Pnt(*origin), *size).Shape()).Shape()
        origin[axis] = center
        size[axis] = b[axis] - center + 1
        right = BRepAlgoAPI_Common(shape, BRepPrimAPI_MakeBox(
            gp_Pnt(*origin), *size).Shape()).Shape()
        result = translated(left, left_shift, axis)
        faces = cad.TopExp_Explorer(left, cad.TopAbs_FACE)
        profiles = 0
        while faces.More():
            face = cad.TopoDS.Face(faces.Current())
            bounds = shape_bounds(face)
            if (abs(bounds.CornerMin().Coord()[axis] - center) < 0.00001 and
                    abs(bounds.CornerMax().Coord()[axis] - center) < 0.00001):
                vector = [0, 0, 0]
                vector[axis] = gap
                section = BRepPrimAPI_MakePrism(translated(face, left_shift, axis), gp_Vec(*vector), True).Shape()
                result = BRepAlgoAPI_Fuse(result, section).Shape()
                profiles += 1
            faces.Next()
        if not profiles:
            raise ValueError(f"No native cross-section found for TBX {label}")
        return single_piece(label, BRepAlgoAPI_Fuse(result, translated(right, right_shift, axis)).Shape())

    source_beam = next(shape.Moved(head_location) for part, shape in regular["bridge"] if part.startswith("[11396] "))
    source_bounds = shape_bounds(source_beam)
    near_shift = rail.CornerMin().Z() - source_bounds.CornerMin().Z()
    far_shift = rail.CornerMax().Z() - source_bounds.CornerMax().Z()
    source_supports = sorted(((part, shape.Moved(head_location)) for part, shape in regular["bridge"]
                              if part.startswith("[11350] ")), key=lambda item: shape_bounds(item[1]).Center().Z())
    if len(source_supports) != 4:
        raise ValueError("Expected the four native GBX X-chain supports")
    first_station = shape_bounds(source_supports[0][1]).Center().Z()
    last_station = rail.CornerMax().Z() - 100
    bridge_parts = []
    support_index = 0
    guide_bounds = None
    for part, shape in regular["bridge"]:
        shape = shape.Moved(head_location)
        bounds = shape_bounds(shape)
        if part.startswith("[11396] "):
            shape = lengthened(shape, rail.CornerMin().Z(), rail.CornerMax().Z(), "bridge rail")
        elif part.startswith("[11691] "):
            shape = lengthened(shape, rail.CornerMin().Z() + 20, rail.CornerMax().Z() - 20, "X linear guide")
            guide_bounds = shape_bounds(shape)
        elif part.startswith("[11494] "):
            shape = lengthened(shape, bounds.CornerMin().Z() + near_shift,
                               bounds.CornerMax().Z() + far_shift, "X belt")
        elif part.startswith("[11350] "):
            station = first_station + (last_station - first_station) * support_index / 3
            shape = translated(shape, station - bounds.Center().Z())
            support_index += 1
        else:
            shape = translated(shape, near_shift if bounds.Center().Z() < source_bounds.Center().Z() else far_shift)
        bridge_parts.append((part, shape))
    omitted_carriage = re.compile(terabot.OMIT.pattern + "|" + re.escape(terabot.CARRIAGE[-1]), re.IGNORECASE)
    y_hardware = [(part, shape.Moved(normalized)) for part, shape in
                  cad.parts(*cad.locate(root, terabot.BRIDGE), omit=omitted_carriage)
                  if part.startswith(("[11658] ", "[11689] ", "[10540] ", "IKO LWHS15B ",
                                      "[11662] ", "[10341] ", "[10342] "))]
    if len(y_hardware) != 24:
        raise ValueError(f"Expected 24 retained Terabot Y-slide/drive parts; found {len(y_hardware)}")
    posts = []
    for part, shape in cad.parts(*cad.locate(root, terabot.FRAME), omit=terabot.OMIT):
        if "rail" not in part.casefold():
            continue
        shape = shape.Moved(normalized)
        box = shape_bounds(shape)
        size = [b - a for a, b in zip(box.CornerMin().Coord(), box.CornerMax().Coord())]
        if size[1] > 1000 and 20 < size[0] < 70 and 20 < size[2] < 70:
            posts.append((box, shape))
    if len(posts) < 4:
        raise ValueError("Cannot locate the Terabot corner uprights for the Y-chain start")
    post, post_shape = max(posts, key=lambda item: (round(item[0].Center().X(), 3), -item[0].Center().Z()))
    start_parts = regular["groups"]["NativeYChainStart"]
    start = shape_bounds(start_parts[0][1])
    y_moving = regular["groups"]["ChainYMovingMount"]
    y_moving_box = shape_bounds(y_moving[0][1])
    fixed_dx = post.CornerMax().X() - start.CornerMax().X()
    y_transform = cad.gp_Trsf()
    y_transform.SetTranslation(gp_Vec(fixed_dx + 280, rail.CornerMin().Y() - y_moving_box.CornerMax().Y(),
                                    post.CornerMax().Z() - start.CornerMin().Z()))
    y_location = cad.TopLoc_Location(y_transform)
    fixed_transform = cad.gp_Trsf()
    fixed_transform.SetTranslation(gp_Vec(fixed_dx, rail.CornerMin().Y() - y_moving_box.CornerMax().Y(),
                                        post.CornerMax().Z() - start.CornerMin().Z()))
    fixed_location = cad.TopLoc_Location(fixed_transform)
    y_groups = {
        "ChainYMovingMount": [(part, shape.Moved(y_location)) for part, shape in y_moving],
        "ChainYFixedMount": [(part, shape.Moved(fixed_location)) for part, shape in
                             regular["groups"]["ChainYFixedMount"]],
        "NativeYChainStart": [(part, shape.Moved(fixed_location)) for part, shape in start_parts],
    }
    touching("Y start support to corner upright", y_groups["NativeYChainStart"][0][1], post_shape)
    beam_index = next(i for i, (part, _) in enumerate(bridge_parts) if part.startswith("[11396] "))
    beam = bridge_parts[beam_index][1]
    for _, shape in [*y_hardware, *y_groups["ChainYMovingMount"]]:
        beam = BRepAlgoAPI_Cut(beam, shape).Shape()
    beam = single_piece("bridge rail with retained Y interfaces", beam)
    bridge_parts[beam_index] = (bridge_parts[beam_index][0], beam)
    for part, shape in bridge_parts:
        if part.startswith("[11350] "):
            touching("stock X-chain support to adapted bridge", shape, beam)
    touching("Y moving bracket to adapted bridge", y_groups["ChainYMovingMount"][0][1], beam)
    if guide_bounds is None:
        raise ValueError("Missing adapted native X guide")
    frame_omit = re.compile(terabot.OMIT.pattern + "|" + re.escape(terabot.SCREW_ASSEMBLY), re.IGNORECASE)
    frame_parts = list(cad.parts(*cad.locate(root, terabot.FRAME), omit=frame_omit))
    runways = [shape_bounds(shape.Moved(normalized)) for part, shape in frame_parts
               if part.startswith("[11577] ") and shape_bounds(shape.Moved(normalized)).CornerMin().Y() > 0]
    if len(runways) != 2:
        raise ValueError("Expected the two upper Terabot Y runways")
    runway = runways[0]
    source_runway = next(shape for part, shape in regular["groups"]["NativeYRails"] if part.startswith("[11398] "))
    lift = runway.CornerMin().Y() - shape_bounds(source_runway.Moved(head_location)).CornerMin().Y()
    if not 29 < lift < 31:
        raise ValueError(f"Unexpected native Y seating lift: {lift} mm")
    native_y_slides = []
    for part, shape in regular["groups"]["NativeYSlides"]:
        shape = shape.Moved(head_location)
        native_y_slides.append((part, translated(
            shape, near_shift if shape_bounds(shape).Center().Z() < source_bounds.Center().Z() else far_shift)))
    native_y_rails = []
    y_runway_bounds, y_guide_bounds, y_block_bounds = [], [], []
    y_motors = {}
    source_stations = sorted(shape_bounds(shape).Center().X() for part, shape in regular["groups"]["NativeYRails"]
                             if part.startswith("[11347] "))
    if len(source_stations) != 4:
        raise ValueError("Expected four stock native Y-chain supports")
    for part, shape in regular["groups"]["NativeYRails"]:
        side = "left" if shape_bounds(shape).Center().Z() < regular["backplate"].Center().Z() else "right"
        shape = translated(translated(shape.Moved(head_location),
                                     near_shift if side == "left" else far_shift), lift, 1)
        bounds = shape_bounds(shape)
        source_y_runway = shape_bounds(translated(translated(source_runway.Moved(head_location),
                                                            near_shift), lift, 1))
        low_shift = runway.CornerMin().X() - source_y_runway.CornerMin().X()
        high_shift = runway.CornerMax().X() - source_y_runway.CornerMax().X()
        if part.startswith("[11398] "):
            shape = lengthened(shape, runway.CornerMin().X(), runway.CornerMax().X(), "Y runway", 0)
            y_runway_bounds.append(shape_bounds(shape))
        elif part.startswith("[11693] "):
            shape = lengthened(shape, runway.CornerMin().X(), runway.CornerMax().X() - 2, "Y guide", 0)
            y_guide_bounds.append(shape_bounds(shape))
        elif part.startswith("[10066] "):
            shape = lengthened(shape, bounds.CornerMin().X() + low_shift,
                               bounds.CornerMax().X() + high_shift, "Y belt", 0)
        elif part.startswith("[11347] "):
            source_x = bounds.Center().X() - delta.X()
            fraction = (source_x - source_stations[0]) / (source_stations[-1] - source_stations[0])
            station = runway.CornerMin().X() + 90 + fraction * (runway.CornerMax().X() - runway.CornerMin().X() - 180)
            shape = translated(shape, station - bounds.Center().X(), 0)
        else:
            shape = translated(shape, low_shift if bounds.Center().X() < source_y_runway.Center().X() else high_shift, 0)
        if part.startswith("[11051] "):
            y_motors[f"y-{side}"] = motor_position(shape)
        native_y_rails.append((part, shape))
    for part, shape in native_y_slides:
        if part.startswith("[11367_11368] "):
            y_block_bounds.append(shape_bounds(shape))
            matching = next(guide for guide in y_guide_bounds if
                            abs(guide.Center().Z() - shape_bounds(shape).Center().Z()) < 20)
            for travel in (0, -900):
                bounds = shape_bounds(shape)
                if bounds.CornerMin().X() + travel < matching.CornerMin().X() or bounds.CornerMax().X() + travel > matching.CornerMax().X():
                    raise ValueError("Native Y bearing exceeds the guide at the preview limits")
    for part, shape in native_y_rails:
        if part.startswith("[11347] "):
            support_runway = next(rail_shape for rail_part, rail_shape in native_y_rails
                                  if rail_part.startswith("[11398] ") and
                                  abs(shape_bounds(rail_shape).Center().Z() - shape_bounds(shape).CornerMin().Z()) < 25)
            touching("stock Y-chain support to runway", shape, support_runway)
    if len(y_motors) != 2 or len(y_block_bounds) != 4:
        raise ValueError("Incomplete native Y motors or bearing blocks")
    moving_transform = cad.gp_Trsf()
    moving_transform.SetTranslation(gp_Vec(fixed_dx + 280, delta.Y(), delta.Z() + near_shift))
    moving_location = cad.TopLoc_Location(moving_transform)
    y_transform.SetTranslation(gp_Vec(fixed_dx + 280, delta.Y() + lift, delta.Z() + near_shift))
    y_location = cad.TopLoc_Location(y_transform)
    fixed_transform.SetTranslation(gp_Vec(fixed_dx, delta.Y() + lift, delta.Z() + near_shift))
    fixed_location = cad.TopLoc_Location(fixed_transform)
    start_gap = BRepExtrema_DistShapeShape(regular["groups"]["ChainYFixedMount"][0][1], start_parts[0][1])
    if not start_gap.IsDone() or start_gap.Value() > 10:
        raise ValueError("Unexpected native Y fixed-bracket/start-platform clearance")
    a, b = start_gap.PointOnShape1(1), start_gap.PointOnShape2(1)
    if abs(a.X() - b.X()) > 0.001 or abs(a.Z() - b.Z()) > 0.001 or a.Y() < b.Y():
        raise ValueError("Expected a vertical native Y start-platform gap")
    start_transform = cad.gp_Trsf()
    start_transform.SetTranslation(gp_Vec(fixed_dx, delta.Y() + lift + start_gap.Value(),
                                         post.CornerMax().Z() - start.CornerMin().Z()))
    start_shape = start_parts[0][1].Moved(cad.TopLoc_Location(start_transform))
    touching("native Y start support to retained upright", start_shape, post_shape)
    y_groups = {
        "ChainYMovingMount": [(part, shape.Moved(moving_location)) for part, shape in y_moving],
        "ChainYFixedMount": [(part, shape.Moved(fixed_location)) for part, shape in regular["groups"]["ChainYFixedMount"]],
        "NativeYChainStart": [(start_parts[0][0], start_shape)],
    }
    touching("Y fixed bracket to stock start support", y_groups["ChainYFixedMount"][0][1], start_shape)
    tensioner = next(shape for part, shape in native_y_slides if part.startswith("[11343] "))
    source_tensioner = next(shape for part, shape in regular["groups"]["NativeYSlides"] if part.startswith("[11343] "))
    reference_gap = BRepExtrema_DistShapeShape(y_moving[0][1], source_tensioner)
    placed_gap = BRepExtrema_DistShapeShape(y_groups["ChainYMovingMount"][0][1], tensioner)
    if (not reference_gap.IsDone() or not placed_gap.IsDone() or
            abs(reference_gap.Value() - placed_gap.Value()) > 0.05):
        raise ValueError("Adapted Y moving mount does not preserve the native tensioner clearance")
    removed_y = ("[11565] ", "[11654] ", "NEMA 23 Stepper ", "[11403] ", "[11681] ", "[10192] ", "[10055] ")
    frame_core = []
    for part, shape in frame_parts:
        bounds = shape_bounds(shape)
        if (part.startswith((terabot.SCREW_ASSEMBLY, *removed_y)) or
                (part.startswith("[11577] ") and bounds.CornerMin().Y() > 0) or
                (part.startswith(terabot.FRONT_PARTS) and bounds.CornerMax().Z() > 900 and bounds.CornerMin().Y() > 450)):
            continue
        frame_core.append((part, shape.Moved(normalized)))
    # Reuse the seated screw assemblies rather than the unaligned source copies.
    frame_core.extend((part, shape.Moved(normalized)) for part, shape in terabot.aligned_screw_parts(root))
    z_belts = [(part, shape.Moved(normalized)) for part, shape in terabot.drive_belt_parts(root, "FrameBelts")
               if " Z belt" in part]
    if len(z_belts) != 2:
        raise ValueError("Expected the two retained Z drive belts")
    motor = next(shape for part, shape in bridge_parts if part.startswith("[11369] "))
    def bounds_values(box):
        return [value / 1000 for point in (box.CornerMin(), box.CornerMax()) for value in point.Coord()]
    backplate_bounds = [value / 1000 for point in (target_backplate.CornerMin(), target_backplate.CornerMax())
                        for value in point.Coord()]
    return {
        "groups": {
            "ToolheadChainSupport": [(part, shape.Moved(head_location)) for part, shape in regular["headSupport"]],
            "ChainXMovingMount": moving_mount,
            "ChainXFixedMount": fixed_mount, "NativeXBridge": bridge_parts, "NativeYSlides": native_y_slides,
            "NativeYRails": native_y_rails, "FrameCore": frame_core, "FrameBelts": z_belts,
            **y_groups,
        },
        "sliders": [(part, shape.Moved(head_location)) for part, shape in regular["sliders"]],
        "drive": [(part, shape.Moved(head_location)) for part, shape in regular["drive"]],
        "motorPositions": {"x": motor_position(motor), **y_motors}, "backplateBounds": backplate_bounds,
        "gantryLiftMm": lift, "yRunwayBounds": list(map(bounds_values, y_runway_bounds)),
        "yGuideBounds": list(map(bounds_values, y_guide_bounds)), "yBlockBounds": list(map(bounds_values, y_block_bounds)),
        "guideBounds": [value / 1000 for point in (guide_bounds.CornerMin(), guide_bounds.CornerMax()) for value in point.Coord()],
        "transforms": {"ChainX": chain_location, "ChainY": y_location}, "deckY": deck_y,
        "beamBounds": [value / 1000 for point in (shape_bounds(beam).CornerMin(), shape_bounds(beam).CornerMax())
                       for value in point.Coord()],
        "yStartPostBounds": [value / 1000 for point in (post.CornerMin(), post.CornerMax()) for value in point.Coord()],
    }


def mounting_parts(root, variant, translation):
    if variant == "terabot":
        parts = [(part, shape) for part, shape in
                 cad.parts(*cad.locate(root, terabot.CARRIAGE), omit=terabot.OMIT)
                 if part.startswith("IKO LWHS15B ")]
        if len(parts) != 1:
            raise ValueError(f"Expected one Terabot X bearing block; found {len(parts)}")
        normalization = cad.gp_Trsf()
        normalization.SetValues(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0)
        location = cad.TopLoc_Location(normalization)
        parts = [(part, shape.Moved(location)) for part, shape in parts]
        bounds = shape_bounds(parts[0][1])
        return parts, bounds, bounds.Center().Z()
    rail_path, carriage_path = (xlt.X_RAIL, xlt.CARRIAGE) if variant == "xlt" else (cad.X_RAIL, cad.X_CARRIAGE)
    rails = [shape for part, shape in cad.parts(*cad.locate(root, rail_path))
             if part.startswith("[10081] ")]
    wheels = [shape for part, shape in cad.parts(*cad.locate(root, carriage_path))
              if part.startswith("[10382] ")]
    if len(rails) != 1 or len(wheels) != 4:
        raise ValueError(f"Expected one {variant} X bridge rail and four native trolley wheels")
    if variant == "xlt":
        normalization = cad.gp_Trsf()
        dx, dy, dz = (value * 1000 for value in translation)
        normalization.SetValues(0, 1, 0, -dx, 1, 0, 0, -dy, 0, 0, -1, -dz)
        location = cad.TopLoc_Location(normalization)
        rails = [shape.Moved(location) for shape in rails]
        wheels = [shape.Moved(location) for shape in wheels]
    guide_z = sum(shape_bounds(shape).Center().Z() for shape in wheels) / len(wheels)
    return [], shape_bounds(rails[0]), guide_z


def motor_position(shape):
    bounds = shape_bounds(shape)
    faces = cad.TopExp_Explorer(shape, cad.TopAbs_FACE)
    candidates = []
    while faces.More():
        face = shape_bounds(faces.Current())
        low, high = face.CornerMin(), face.CornerMax()
        if abs(low.X() - bounds.CornerMin().X()) < 0.001 and high.X() - low.X() < 0.001:
            candidates.append(((high.Y() - low.Y()) * (high.Z() - low.Z()), face))
        faces.Next()
    if not candidates:
        raise ValueError("Native motor has no flat front casing face")
    _, face = max(candidates, key=lambda item: item[0])
    return [face.CornerMin().X() - 1, face.Center().Y(), face.Center().Z()]


def native_reference(root, base, nameplate_source, variant):
    extended = variant == "xlt"
    rail_root = "GBX XLT Rail Assembly" if extended else "GBX Reg. Rail Assembly"
    bridge_path = (rail_root, *GBX_RAIL[1:])
    extruder_path = (rail_root, *GBX_EXTRUDER[1:])
    chains = XLT_NATIVE_CHAINS if extended else NATIVE_CHAINS
    normalization = cad.gp_Trsf()
    if extended:
        normalization.SetValues(0, 1, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0)
    location = cad.TopLoc_Location(normalization)

    def native_parts(path, **options):
        return [(part, shape.Moved(location)) for part, shape in cad.parts(*cad.locate(root, path), **options)]

    selected = native_parts(bridge_path,
                             include=("[11349] ", "[11350] ", "[11380] ", "[11494] ",
                                      "[11344] ", "[11343] ", "[11342] "))
    sliders = [(part, shape) for part, shape in selected if part.startswith("[11367_11368] ")]
    drive = [(part, shape) for part, shape in selected if part.startswith(("[10341] ", "[10342] ", "[11380] "))]
    y_supports = [(part, shape) for part, shape in selected
                  if part.startswith(("[11388] ", "[11339] ", "[11343] ", "[11342] "))]
    fixed = [(part, shape) for part, shape in selected
             if not part.startswith(("[11367_11368] ", "[10341] ", "[10342] ", "[11380] ",
                                     "[11388] ", "[11339] ", "[11343] ", "[11342] "))]
    reference_head = native_parts(extruder_path, omit=re.compile(r"(?!)"))
    backplates = [shape for part, shape in reference_head if part.startswith("[11382] ")]
    head_support = [(part, shape) for part, shape in reference_head
                    if part.startswith(("[11337] ", "[11384] ", "[11544] "))]
    if any(sum(part.startswith(prefix) for part, _ in head_support) != count
           for prefix, count in (("[11337] ", 1), ("[11384] ", 1), ("[11544] ", 4))):
        raise ValueError("Expected the native toolhead chain arm, thrust plate and four support bolts")
    if (len(sliders) != 2 or len(backplates) != 1 or len(drive) != 3 or len(y_supports) != 8 or
            sum(part.startswith("[11691] ") for part, _ in fixed) != 1):
        raise ValueError("Incomplete native GBX bridge, guides, bearing blocks or carriage/Y supports")
    # Both assemblies share the same build-surface datum; reject a differently oriented reference.
    surfaces = []
    for source in (root, base):
        matches = [shape for part, shape in cad.parts(source, cad.TopLoc_Location())
                   if part.startswith("[10456] " if extended else "[10455] ")]
        if len(matches) != 1:
            raise ValueError("Expected one shared build surface")
        box = shape_bounds(matches[0].Moved(location))
        surfaces.append((*box.CornerMin().Coord(), *box.CornerMax().Coord()))
    if any(abs(a - b) > 0.01 for a, b in zip(*surfaces)):
        raise ValueError("GBX reference and Regular base do not share the build-surface datum")
    y_fixed, y_moving = [], []
    motor_positions = {}
    y_belt = cad.XLT_Y_BELT if extended else cad.Y_BELT
    for side in ("Left", "Right"):
        native = native_parts((rail_root, f"GBX {'XLT' if extended else 'Reg.'} {side} Y Rail"),
                              include=(y_belt, "[11347] "))
        if sum(part.startswith(y_belt) for part, _ in native) != 1:
            raise ValueError(f"Expected one native {side} Y belt")
        blocks = [(part, shape) for part, shape in native if part.startswith("[11367_11368] ")]
        if len(blocks) != 2 or sum(part.startswith("[11693] ") for part, _ in native) != 1:
            raise ValueError(f"Expected two bearing blocks and one native {side} Y guide")
        moving_prefixes = ("[11367_11368] ", "[10341] ", "[10342] ")
        y_moving.extend((part, shape) for part, shape in native if part.startswith(moving_prefixes))
        y_fixed.extend((part, shape) for part, shape in native if not part.startswith(
            (*moving_prefixes, "[10324] ", "[10403] ", "[10669] ", "[10634] ", "[10292] ")))
        motors = [shape for part, shape in native if part.startswith("[11051] ")]
        if len(motors) != 1:
            raise ValueError(f"Expected one native {side} Y motor")
        motor_positions[f"y-{side.lower()}"] = motor_position(motors[0])
    x_motors = [shape for part, shape in fixed if part.startswith("[11369] ")]
    if len(x_motors) != 1:
        raise ValueError("Expected one native GBX X motor")
    motor_positions["x"] = motor_position(x_motors[0])
    core, front = [], []
    omit_cups = re.compile(cad.OMIT.pattern + r"|^\[10708\] ", re.IGNORECASE)
    frame_paths = xlt.GROUPS["Frame"][:2] if extended else cad.GROUPS["Frame"][:2]
    original = [(part, shape.Moved(location)) for path in frame_paths
                for part, shape in cad.parts(*cad.locate(base, path), omit=omit_cups)
                if "hood" not in part.casefold() and not part.startswith(cad.FRONT_HINGE_BARS)]
    if not extended:
        original = list(cad.gb4_nameplate_parts(original, nameplate_source))
    for part, shape in original:
        bounds = cad.Bnd_Box()
        cad.BRepBndLib.AddOptimal_s(shape, bounds, False)
        if bounds.IsVoid():
            print(f"Skipping empty STEP frame component: {part}", flush=True)
            continue
        is_front = (part.startswith(xlt.FRONT_PARTS) and bounds.CornerMax().X() < -125 and
                    bounds.CornerMin().Y() > 680) if extended else (
                        bounds.CornerMax().X() < -420 and bounds.CornerMin().Y() > 250)
        destination = front if is_front else core
        destination.append((part, shape))
    if len(front) != 7:
        raise ValueError(f"Expected seven original front obstruction parts; found {len(front)}")
    belts = xlt.BELTS if extended else cad.BELT_SOURCES
    core.extend((part, shape.Moved(location)) for part, shape in
                cad.group_parts(base, "Frame", [], belt_sources={"Frame": belts["Frame"][1:]}))
    cups = []
    for side in ("Left", "Right"):
        path = (*(xlt.LOWER if extended else cad.LOWER_FRAME),
                f"GB3 {'XLT' if extended else 'Reg.'} {side} Side Frame_W Enclosure",
                "[10708] GB3+ Nut Cup [Assembled]")
        cups.extend((part, shape.Moved(location)) for part, shape in cad.parts(*cad.locate(base, path)))
    chain_mounts = {}
    for chain_name, _, path, _, _, _ in chains:
        if chain_name == "ChainZ":
            continue
        chain_parts = native_parts(path, omit=re.compile(r"(?!)"))
        brackets = [(part, shape) for part, shape in chain_parts
                    if "GBX CC Mounting Bracket" in part]
        if len(brackets) != 2 or not all(sum(part.endswith(end) for part, _ in brackets) == 1
                                        for end in ("Bottom", "Top")):
            raise ValueError(f"Expected two native {chain_name} end brackets")
        for part, shape in brackets:
            chain_mounts[f"{chain_name}{'Fixed' if part.endswith('Bottom') else 'Moving'}Mount"] = [(part, shape)]
        if chain_name == "ChainX":
            split_y = sum(shape_bounds(shape).Center().Y() for _, shape in brackets) / 2
            screws = [(part, shape) for part, shape in chain_parts
                      if part.startswith("[11005] ") and shape_bounds(shape).Center().Y() > split_y]
            if len(screws) != 2:
                raise ValueError("Expected two native X chain-to-toolhead bracket screws")
            head_support.extend(screws)
    if not extended:
        supports = [(part, shape) for part, shape in native_parts(
            ("GBX Reg. Bottom Assembly_W Enclosure", "GBX Reg. Lower Frame_W Enclosure"),
            include=("[11345] ",)) if part.startswith("[11345] ")]
        if len(supports) != 1:
            raise ValueError("Expected one native Y cable-carrier start support")
        chain_mounts["NativeYChainStart"] = supports
    return {"root": root, "bridge": fixed, "sliders": sliders, "backplate": shape_bounds(backplates[0]),
            "variant": variant, "chains": chains, "transform": location,
            "groups": {"NativeXBridge": fixed, "NativeYRails": y_fixed,
                       "NativeYSlides": y_moving + y_supports, "FrameCore": core,
                       **({} if extended else {"FrontObstruction": front}), "Leadscrew nutcups": cups, **chain_mounts},
            "drive": drive, "headSupport": head_support, "motorPositions": motor_positions}


def export_carriage(output, donor_parts, retained, guide, guide_z, reference=None, tbx=None):
    backplates = [shape for part, shape in donor_parts if part.startswith("[11382] ")]
    nozzles = [shape for part, shape in donor_parts if part.startswith("[12226] ")]
    if len(backplates) != 1 or len(nozzles) != 1:
        raise ValueError("GBX requires one [11382] backplate and one [12226] nozzle")
    back = shape_bounds(backplates[0])
    dx = guide.CornerMin().X() + back.CornerMin().Z()
    dy = guide.Center().Y() - back.Center().Y()
    dz = guide_z - back.Center().X()
    if reference:
        target = reference["backplate"]
        donor_size = (back.CornerMax().Z() - back.CornerMin().Z(),
                      back.CornerMax().Y() - back.CornerMin().Y(),
                      back.CornerMax().X() - back.CornerMin().X())
        target_size = tuple(b - a for a, b in zip(target.CornerMin().Coord(), target.CornerMax().Coord()))
        if any(abs(a - b) > 0.01 for a, b in zip(donor_size, target_size)):
            raise ValueError("Newer GBX backplate does not match the native reference")
        dx = target.CornerMax().X() + back.CornerMin().Z()
        dy = target.CornerMin().Y() - back.CornerMin().Y()
        dz = target.Center().Z() - back.Center().X()
    placement = cad.gp_Trsf()
    placement.SetValues(0, 0, -1, dx, 0, 1, 0, dy, 1, 0, 0, dz)
    location = cad.TopLoc_Location(placement)
    nozzle_box = shape_bounds(nozzles[0].Moved(location))
    nozzle = [nozzle_box.Center().X() / 1000, nozzle_box.CornerMin().Y() / 1000,
              nozzle_box.Center().Z() / 1000]
    mounted = [(part, shape.Moved(location)) for part, shape in donor_parts]
    if tbx is not None:
        tbx.update(tbx_parts(tbx["root"], tbx["regular"], shape_bounds(backplates[0].Moved(location))))
        retained = tbx["sliders"]
    if reference or tbx is not None:
        support_parts = reference["headSupport"] if reference else tbx["groups"]["ToolheadChainSupport"]
        support = {prefix: next(shape for part, shape in support_parts if part.startswith(prefix))
                   for prefix in ("[11337] ", "[11384] ")}
        body = next(shape for part, shape in mounted if part.startswith("[11379] "))
        motor_plate = next(shape for part, shape in mounted if part.startswith("[11386] "))
        chain_mount = (reference if reference else tbx)["groups"]["ChainXMovingMount"][0][1]
        for label, first, second in (
            ("thrust plate to newer body", support["[11384] "], body),
            ("chain arm to thrust plate", support["[11337] "], support["[11384] "]),
            ("chain arm to newer motor plate", support["[11337] "], motor_plate),
            ("chain arm to chain end bracket", support["[11337] "], chain_mount),
        ):
            distance = BRepExtrema_DistShapeShape(first, second)
            if not distance.IsDone() or distance.Value() > 0.05:
                raise ValueError(f"Native toolhead support does not seat: {label}")
    document = cad.document()
    tool = cad.XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    material_tool = cad.XCAFDoc_DocumentTool.VisMaterialTool_s(document.Main())
    materials = cad.make_materials(material_tool, finishes={**cad.FINISHES, **TOOLHEAD_ACCENTS})
    carriage = tool.NewShape()
    cad.TDataStd_Name.Set_s(carriage, cad.TCollection_ExtendedString("Carriage"))
    builder = cad.BRep_Builder()
    groups = {}
    export_groups = [
        ("RailSlider", retained, "Carriage"),
        ("GBXToolhead", [(part, shape) for part, shape in mounted if not part.startswith("[11382] ")], "Carriage"),
        ("GBXBackplate", [(part, shape) for part, shape in mounted if part.startswith("[11382] ")], "GBXToolhead"),
    ]
    if reference:
        export_groups.append(("CarriageDrive", reference["drive"], "Carriage"))
        export_groups.append(("ToolheadChainSupport", reference["headSupport"], "GBXToolhead"))
        export_groups.extend((group, parts, None) for group, parts in reference["groups"].items())
    if tbx is not None:
        export_groups.append(("CarriageDrive", tbx["drive"], "Carriage"))
        export_groups.extend((group, parts, "GBXToolhead" if group in
                              ("ToolheadChainSupport",) else "Carriage" if group == "ChainXMovingMount"
                              else None) for group, parts in tbx["groups"].items())
    for group, parts, parent in export_groups:
        if not parts:
            continue
        assembly = tool.NewShape()
        groups[group] = assembly
        batches = {}
        for part, shape in parts:
            if group == "GBXToolhead" and part.startswith("[12637] "):
                finished = [("Heater cuffs", shape)]
            elif group == "GBXToolhead" and part.startswith("[12288] "):
                finished = [("Extruder screw", shape)]
            elif part.startswith(("[10137] ", "[11370] ", "[11369] ")):
                finished = [("Dark hardware", shape)]
            elif part.startswith("[11347] ") or group.startswith("Chain"):
                finished = [("Black polycarbonate", shape)]
            else:
                finished = cad.finished_shapes(part, "Frame" if group == "FrameCore" else group, shape)
            for finish, finished_shape in finished:
                if finish not in batches:
                    batches[finish] = cad.TopoDS_Compound()
                    builder.MakeCompound(batches[finish])
                builder.Add(batches[finish], finished_shape)
        for finish, shape in batches.items():
            if not cad.BRepMesh_IncrementalMesh(shape, 0.3, False, 0.5, True).IsDone():
                raise ValueError(f"Meshing failed for {group}: {finish}")
            label = tool.AddShape(shape, False)
            material_tool.SetShapeMaterial(label, materials[finish])
            component = tool.AddComponent(assembly, label, cad.TopLoc_Location())
            cad.TDataStd_Name.Set_s(component, cad.TCollection_ExtendedString(finish))
        if parent:
            component = tool.AddComponent(carriage if parent == "Carriage" else groups[parent],
                                          assembly, cad.TopLoc_Location())
            cad.TDataStd_Name.Set_s(component, cad.TCollection_ExtendedString(group))
        else:
            cad.TDataStd_Name.Set_s(assembly, cad.TCollection_ExtendedString(group))
    if reference:
        chain_parents = {name: tool.NewShape() for name in ("Gantry", "Frame")}
        cad.add_cable_chains(reference["root"], tool, material_tool, materials["Black polycarbonate"],
                             chain_parents, 0.3, chains=reference["chains"], transform=reference["transform"],
                             reroute=xlt.extend_z_chain if reference["variant"] == "xlt" else None,
                             link_prefixes=("[11486_11487] GBX Cable Carrier_", cad.CABLE_CHAIN_LINK))
    if tbx is not None:
        for chain in NATIVE_CHAINS[:2]:
            cad.add_cable_chains(tbx["regular"]["root"], tool, material_tool, materials["Black polycarbonate"],
                                 {chain[1]: tool.NewShape()}, 0.3, chains=(chain,),
                                 transform=tbx["transforms"][chain[0]], reroute=extend_tbx_chain,
                                 link_prefixes=("[11486_11487] GBX Cable Carrier_",))
    tool.UpdateAssemblies()
    converter = cad.RWGltf_CafWriter(cad.TCollection_AsciiString(str(output)), True)
    converter.SetMergeFaces(True)
    coords = converter.ChangeCoordinateSystemConverter()
    coords.SetInputLengthUnit(0.001)
    coords.SetInputCoordinateSystem(cad.RWMesh_CoordinateSystem_Yup)
    if not converter.Perform(document, cad.IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString(),
                             cad.Message_ProgressRange()):
        raise ValueError(f"Unable to write GBX carriage: {output}")
    return nozzle


def export_all(gbx_source, regular_source, xlt_source, terabot_source, reference_source, xlt_reference_source,
               nameplate_source, bases, output):
    donor_document, root = read_step(gbx_source, GBX)
    donor_parts = list(cad.parts(root, cad.TopLoc_Location(), omit=re.compile(r"(?!)")))
    if len(donor_parts) != 54:
        raise ValueError(f"Expected the complete 54-part GBX assembly; found {len(donor_parts)}")
    if any(sum(part.startswith(prefix) for part, _ in donor_parts) != count
           for prefix, count in (("[12637] ", 3), ("[12288] ", 1))):
        raise ValueError("Expected three heater cuffs and one extruder screw for GBX accent finishes")
    regular_document, regular = read_step(regular_source, cad.ROOT)
    xlt_document, extended = read_step(xlt_source, "GB3 XLT Assembly")
    terabot_document, tb = read_step(terabot_source, terabot.ROOT)
    reference_document, reference_root = read_step(reference_source, "GBX Reg. Assembly")
    xlt_reference_document, xlt_reference_root = read_step(xlt_reference_source, "[12161] Assembled GBX [XLT]")
    references = {
        "regular": native_reference(reference_root, regular, nameplate_source, "regular"),
        "xlt": native_reference(xlt_reference_root, extended, nameplate_source, "xlt"),
    }
    for variant, base_file, filename in VARIANTS:
        target = output / filename
        temporary = output / f"{target.stem}.carriage.partial.glb"
        if target.exists() or temporary.exists():
            raise ValueError(f"Choose new output paths: {target}")
        document, binary = read_glb(bases / base_file)
        old = named_node(document, "Carriage")
        original = document["nodes"][old]
        retained, guide, guide_z = mounting_parts(
            {"regular": regular, "xlt": extended, "terabot": tb}[variant],
            variant, original.get("translation", [0, 0, 0]))
        reference = references.get(variant)
        native_source = xlt_reference_source if variant == "xlt" else reference_source
        base_source = xlt_source if variant == "xlt" else regular_source
        if reference:
            retained = reference["sliders"]
        tbx = {"root": tb, "regular": references["regular"]} if variant == "terabot" else None
        try:
            nozzle = export_carriage(temporary, donor_parts, retained, guide, guide_z, reference, tbx)
            if tbx is not None:
                retained = tbx["sliders"]
            donor, donor_binary = read_glb(temporary)
            parent = document["nodes"][named_node(document, "Gantry")]
            if old not in parent.get("children", []):
                raise ValueError("Expected the FFF carriage directly under Gantry")
            replacement = copy_subtree(document, binary, donor, donor_binary, named_node(donor, "Carriage"))
            node = document["nodes"][replacement]
            if not (reference and variant == "xlt"):
                for key in ("translation", "rotation", "scale", "matrix"):
                    if key in original:
                        node[key] = original[key]
            node.setdefault("extras", {}).update({
                "process": "fgf", "nozzleTips": [nozzle],
                "sourceParts": [part for part, _ in donor_parts],
                "retainedParts": [part for part, _ in retained],
                "mountPlane": [guide.CornerMin().X() / 1000, guide.Center().Y() / 1000, guide_z / 1000],
                "mountReferenceBounds": [value / 1000 for point in (guide.CornerMin(), guide.CornerMax())
                                         for value in (point.X(), point.Y(), point.Z())],
            })
            original["name"] = "Unused FFF carriage"
            parent["children"] = [replacement if index == old else index for index in parent["children"]]
            if tbx is not None:
                parent["children"] = [replacement]
                parent["translation"] = [0, tbx["gantryLiftMm"] / 1000, 0]
                frame_node = document["nodes"][named_node(document, "Frame")]
                document["nodes"][named_node(document, "FrameBelts")]["name"] = "Unused FFF frame belts"
                frame_node["children"] = [index for index in frame_node["children"]
                                          if document["nodes"][index].get("name") in ("ChainZ", "FrontObstruction")]
                tbx_chains = {}
                for group in ("ChainX", "ChainXFixedMount", "NativeXBridge", "NativeYSlides", "ChainY", "ChainYFixedMount",
                              "ChainYMovingMount", "NativeYChainStart", "NativeYRails", "FrameCore", "FrameBelts"):
                    copied = copy_subtree(document, binary, donor, donor_binary, named_node(donor, group))
                    destination = document["nodes"][named_node(document, "Frame")] if group in (
                        "ChainY", "ChainYFixedMount", "NativeYChainStart", "NativeYRails", "FrameCore", "FrameBelts") else parent
                    destination["children"].append(copied)
                    if group in ("ChainX", "ChainY"):
                        tbx_chains[group] = copied
                for group, parts in tbx["groups"].items():
                    document["nodes"][named_node(document, group)]["extras"] = {
                        "source": terabot_source.name if group in ("FrameCore", "FrameBelts") else reference_source.name,
                        "sourceParts": [part for part, _ in parts], "adaptation": "Approximate TBX placement"}
                document["nodes"][named_node(document, "NativeXBridge")]["extras"].update({
                    "beamBounds": tbx["beamBounds"], "guideBounds": tbx["guideBounds"],
                    "spanAdaptation": "Native end features retained; center profiles extended; retained Y-interface reliefs",
                })
                document["nodes"][named_node(document, "NativeYRails")]["extras"].update({
                    "runwayBounds": tbx["yRunwayBounds"], "guideBounds": tbx["yGuideBounds"],
                    "spanAdaptation": "Native end features retained; center profiles extended",
                })
                document["nodes"][named_node(document, "NativeYSlides")]["extras"]["blockBounds"] = tbx["yBlockBounds"]
                node["extras"].update({
                    "mountReference": reference_source.name, "mountReferenceBounds": tbx["backplateBounds"],
                    "mountPlane": [tbx["backplateBounds"][3],
                                   (tbx["backplateBounds"][1] + tbx["backplateBounds"][4]) / 2,
                                   (tbx["backplateBounds"][2] + tbx["backplateBounds"][5]) / 2],
                })
                chain = document["nodes"][tbx_chains["ChainX"]]
                chain["extras"] = {
                    "source": reference_source.name, "sourceLinks": 41, "linkCount": 61,
                    "rollingRun": {"start": 0, "axis": 2}, "adaptation": "Native GBX arm-aligned TBX route",
                    "supportDeckY": tbx["deckY"] / 1000,
                }
                document["nodes"][tbx_chains["ChainY"]]["extras"] = {
                    "source": reference_source.name, "sourceLinks": 50, "linkCount": 64,
                    "rollingRun": {"start": 0, "axis": 0}, "adaptation": "Approximate TBX Y route",
                    "trimmedFixedLinks": 14, "addedLinksPerRun": 14,
                    "fixedAnchorShiftMm": -280, "startPostBounds": tbx["yStartPostBounds"],
                }
            if reference:
                document["nodes"][named_node(document, "ToolheadChainSupport")]["extras"] = {
                    "source": native_source.name, "sourceParts": [part for part, _ in reference["headSupport"]]}
                frame_node = document["nodes"][named_node(document, "Frame")]
                bed_node = document["nodes"][named_node(document, "Bed")]
                parent["children"] = [replacement]
                frame_node["children"] = [index for index in frame_node["children"] if variant == "xlt" and
                                          document["nodes"][index].get("name") in ("ChainY", "FrontObstruction")]
                for group, parts in reference["groups"].items():
                    copied = copy_subtree(document, binary, donor, donor_binary, named_node(donor, group))
                    destination = (node if group == "ChainXMovingMount" else parent
                                   if group in ("NativeXBridge", "NativeYSlides", "ChainXFixedMount", "ChainYMovingMount") else bed_node
                                   if group == "Leadscrew nutcups" else frame_node)
                    destination["children"].append(copied)
                    document["nodes"][copied]["extras"] = {
                        "source": base_source.name if group in ("FrameCore", "FrontObstruction", "Leadscrew nutcups")
                        else native_source.name, "sourceParts": [part for part, _ in parts]}
                for chain_name, chain_parent, _, _, _, count in reference["chains"]:
                    copied = copy_subtree(document, binary, donor, donor_binary, named_node(donor, chain_name))
                    (parent if chain_parent == "Gantry" else frame_node)["children"].append(copied)
                    metadata = {"source": native_source.name, "linkCount": count}
                    if variant == "xlt" and chain_name == "ChainZ":
                        metadata.update({"sourceLinks": count, "linkCount": 50,
                                         "routing": "Preview extension for bed travel; source has 34 links"})
                    if chain_name != "ChainZ":
                        metadata["rollingRun"] = {"start": 0, "axis": 2 if chain_name == "ChainX" else 0}
                    document["nodes"][copied]["extras"] = metadata
                node["extras"]["mountReference"] = native_source.name
                node["extras"]["mountReferenceBounds"] = [value / 1000 for point in
                    (reference["backplate"].CornerMin(), reference["backplate"].CornerMax()) for value in point.Coord()]
                node["extras"]["mountPlane"] = [reference["backplate"].CornerMax().X() / 1000,
                    reference["backplate"].Center().Y() / 1000, reference["backplate"].Center().Z() / 1000]
                if variant == "xlt":
                    regular_export, regular_binary = read_glb(output / "gigabot-x.glb")
                    adapt_xlt_y_chain(document, binary, regular_export, regular_binary)
            scene = document["scenes"][document.get("scene", 0)]
            extras = scene.setdefault("extras", {})
            extras.update({"process": "fgf", "baseVariant": variant, "toolhead": GBX,
                           "mounting": XLT_REFERENCE_MOUNTING if variant == "xlt" else REFERENCE_MOUNTING
                           if reference else MOUNTING,
                           "toolheadAnimations": "Static GBX fan, screw and geared motor; no FFF animation mappings"})
            extras.pop("toolheadFans", None)
            if reference:
                extras["motorPositions"] = reference["motorPositions"]
            if tbx is not None:
                extras["motorPositions"] = tbx["motorPositions"]
                extras["gantryLiftMm"] = tbx["gantryLiftMm"]
                extras["driveBelts"] = "Length-adapted native GBX X and dual Y belts; retained Terabot dual Z loops"
                extras["cableChains"] = ["ChainX", "ChainY", "ChainZ"]
                extras["xChain"] = "Approximate TBX routing: 61 unscaled GBX links; Regular source has 41"
                extras["yChain"] = "Approximate TBX routing: 64 unscaled GBX links and borrowed GBX supports; source has 50"
            compact = {"asset": document["asset"], "scene": 0,
                       "scenes": [{key: value for key, value in scene.items() if key != "nodes"}]}
            compact_binary = bytearray()
            compact["scenes"][0]["nodes"] = [
                copy_subtree(compact, compact_binary, document, binary, index) for index in scene["nodes"]]
            write_glb(target, compact, compact_buffers(compact, compact_binary))
            print(f"{filename}: {len(retained)} retained bearing blocks, 54 unscaled GBX parts, nozzle {nozzle}", flush=True)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gbx-source", type=Path, required=True)
    parser.add_argument("--regular-source", type=Path, required=True)
    parser.add_argument("--xlt-source", type=Path, required=True)
    parser.add_argument("--terabot-source", type=Path, required=True)
    parser.add_argument("--regular-reference", type=Path, required=True, help="Native GBX Reg. Assembly STEP")
    parser.add_argument("--xlt-reference", type=Path, required=True, help="Native [12161] Assembled GBX [XLT] STEP")
    parser.add_argument("--gb4-nameplate", type=Path, required=True, help="Machined [12540] GB4 nameplate STEP")
    parser.add_argument("--bases", type=Path, required=True, help="Directory containing the three FFF GLBs")
    parser.add_argument("--output", type=Path, required=True, help="Existing directory for three new FGF GLBs")
    args = parser.parse_args()
    if not args.output.is_dir():
        parser.error("Output directory must already exist")
    export_all(args.gbx_source, args.regular_source, args.xlt_source, args.terabot_source,
               args.regular_reference, args.xlt_reference, args.gb4_nameplate, args.bases, args.output)


if __name__ == "__main__":
    main()
