"""Export the native Terabot Rev3 mechanics and dual toolhead for the viewer."""

import argparse
from bisect import bisect_right
from copy import deepcopy
import math
from pathlib import Path
import re
import struct

import export_gb3_base as cad
from export_gb4_xlt import named_node, read_glb, write_glb
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon,
    BRepBuilderAPI_MakeWire,
)
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.GC import GC_MakeArcOfCircle
from OCP.GeomAbs import GeomAbs_Plane
from OCP.gp import gp_Quaternion, gp_Vec


ROOT = "Terabot Full Assembly Rev3"
FRAME = ("Terabot Frame Subassy Rev2 with Plates",)
BRIDGE = ("Terabot Bridge Assembly Rev3",)
BED = ("Terabot Bed Frame Assembly Rev3",)
CARRIAGE = (*BRIDGE, "[11769] Terabot Dual Extruder Trolley Assembly REV3")
SCREW_ASSEMBLY = "Terabot ACME Threaded Rod with Lower Bearing Block Subassy"
FAN_GROUPS = {
    "LeftHotendFan": ("LEFT", "hotend"), "RightHotendFan": ("RIGHT", "hotend"),
    "LeftPartFan": ("LEFT", "part"), "RightPartFan": ("RIGHT", "part"),
}
GROUPS = {"Frame": [FRAME], "Gantry": [BRIDGE], "Carriage": [CARRIAGE], "Bed": [BED],
          "BedCrossrails": [], "BedSideplates": [], "FrameBelts": [], "GantryBelts": [],
          "FrontObstruction": [],
          **{group: [] for group in FAN_GROUPS}}
FRONT_PARTS = ("[11578] ", "[11676] ", "[11677] ")
SIDEPLATE_THICKNESS = 3.175
CHAINS = (
    ("ChainX", "Gantry", (*BRIDGE, "[12003] TB Cable Carrier [X Axis] [56 Links]"), 2, min, 56),
    ("ChainZ", "Frame", (*BED, "[12005] TB Z Cable Carrier [Z Axis] [44 Links]"), 0, max, 34),
)
OMIT = re.compile(
    r"electrical enclosure|cable carrier|filament detection|"
    r"\b(?:bhcs|fhcs|shcs|fhs|washer|locknut|nylock nut|hex nut|t[- ]nut)(?=\W|_|$)",
    re.IGNORECASE,
)


def fan_holes(shape, radius):
    holes = {}
    faces = cad.TopExp_Explorer(shape, cad.TopAbs_FACE)
    while faces.More():
        surface = cad.BRepAdaptor_Surface(cad.TopoDS.Face(faces.Current()))
        if surface.GetType() == cad.GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            if abs(cylinder.Radius() - radius) < 0.001:
                point = cylinder.Location()
                holes[tuple(round(v, 3) for v in point.Coord())] = (
                    point, gp_Vec(cylinder.Axis().Direction()))
        faces.Next()
    return list(holes.values())


def read_donor_fan(source):
    reader = cad.STEPCAFControl_Reader()
    reader.SetNameMode(True)
    if reader.ReadFile(str(source)) != cad.IFSelect_RetDone:
        raise ValueError(f"Unable to read fan donor STEP: {source}")
    document = cad.document()
    if not reader.Transfer(document):
        raise ValueError(f"Unable to import fan donor STEP: {source}")
    tool = cad.XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    roots = cad.Sequence_TDF_Label()
    tool.GetFreeShapes(roots)
    for i in range(1, roots.Length() + 1):
        for part, shape in cad.parts(roots.Value(i), cad.TopLoc_Location(), omit=OMIT):
            if not part.startswith("[10138] "):
                continue
            box = cad.Bnd_Box()
            cad.BRepBndLib.AddOptimal_s(shape, box, False)
            size = tuple(hi - lo for lo, hi in zip(box.CornerMin().Coord(), box.CornerMax().Coord()))
            holes = fan_holes(shape, 1.6)
            if any(abs(actual - expected) > 0.01 for actual, expected in zip(size, (30, 10, 30))) or \
                    len(holes) != 4 or any(abs(normal.Y()) < 0.999 for _, normal in holes):
                raise ValueError("Expected the donor 30 x 30 x 10 mm fan with four Y-axis mounting holes")
            return part, shape, box, holes
    raise ValueError(f"No [10138] fan found in donor STEP: {source}")


def fitted_fan_parts(root, donor, group):
    side, role = FAN_GROUPS[group]
    mounts = [shape for part, shape in cad.parts(*cad.locate(root, CARRIAGE), omit=OMIT)
              if part.startswith(f"[-EXP] FAN MOUNT {side} ")]
    if len(mounts) != 1:
        raise ValueError(f"Expected one Terabot {side.lower()} fan mount")
    mount = mounts[0]
    holes = fan_holes(mount, 1.25 if role == "hotend" else 1.3)
    if len(holes) != (4 if role == "hotend" else 2):
        raise ValueError(f"Unexpected {group} mounting hole pattern")
    center = cad.gp_Pnt(*(sum(point.Coord()[k] for point, _ in holes) / len(holes) for k in range(3)))
    if role == "hotend":
        normal = gp_Vec(-1 if side == "LEFT" else 1, 0, 0)
        up = gp_Vec(0, 1, 0)
    else:
        normal = gp_Vec(holes[0][1].XYZ())
        if normal.Y() < 0:
            normal.Reverse()
        up = gp_Vec(0, normal.Z(), -normal.Y())
    normal.Normalize()
    up.Normalize()
    planes = []
    faces = cad.TopExp_Explorer(mount, cad.TopAbs_FACE)
    while faces.More():
        surface = cad.BRepAdaptor_Surface(cad.TopoDS.Face(faces.Current()))
        if surface.GetType() == GeomAbs_Plane:
            plane = surface.Plane()
            if abs(gp_Vec(plane.Axis().Direction()).Dot(normal)) > 0.999:
                planes.append(gp_Vec(plane.Location().XYZ()).Dot(normal))
        faces.Next()
    if not planes or any(abs(direction.Dot(normal)) < 0.999 for _, direction in holes):
        raise ValueError(f"No aligned mounting face for {group}")
    datum = max(planes)
    center.Translate(normal.Multiplied(datum - gp_Vec(center.XYZ()).Dot(normal)))
    if role == "part":
        center.Translate(up.Multiplied(-12))
    depth = normal.Reversed()
    width = depth.Crossed(up)
    part, shape, box, donor_holes = donor
    source_center = cad.gp_Pnt(box.Center().X(), box.CornerMax().Y(), box.Center().Z())
    translation = gp_Vec(center.XYZ()).Subtracted(
        width.Multiplied(source_center.X()).Added(depth.Multiplied(source_center.Y()))
        .Added(up.Multiplied(source_center.Z())))
    transform = cad.gp_Trsf()
    transform.SetValues(
        width.X(), depth.X(), up.X(), translation.X(),
        width.Y(), depth.Y(), up.Y(), translation.Y(),
        width.Z(), depth.Z(), up.Z(), translation.Z(),
    )
    placed_holes = [cad.gp_Pnt(point.X(), source_center.Y(), point.Z()).Transformed(transform)
                    for point, _ in donor_holes]
    for point, _ in holes:
        projected = point.Translated(normal.Multiplied(datum - gp_Vec(point.XYZ()).Dot(normal)))
        if min(projected.Distance(hole) for hole in placed_holes) > 0.1:
            raise ValueError(f"The unscaled donor fan holes do not fit {group} within 0.1 mm")
    print(f"{group}: native 30 mm fan seated at {tuple(round(v, 3) for v in center.Coord())}", flush=True)
    yield part, shape.Moved(cad.TopLoc_Location(transform))


def pulley_track(shape, axis, radius):
    faces = cad.TopExp_Explorer(shape, cad.TopAbs_FACE)
    centers, limits = [], []
    while faces.More():
        face = cad.TopoDS.Face(faces.Current())
        surface = cad.BRepAdaptor_Surface(face)
        if surface.GetType() == cad.GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            if abs(cylinder.Axis().Direction().Coord()[axis]) > 0.999 and \
                    abs(cylinder.Radius() - radius) < 0.001:
                box = cad.Bnd_Box()
                cad.BRepBndLib.AddOptimal_s(face, box, False)
                centers.append(cylinder.Location().Coord())
                limits.append((box.CornerMin().Coord()[axis], box.CornerMax().Coord()[axis]))
        faces.Next()
    if not centers:
        raise ValueError(f"No {radius} mm cylindrical belt track on axis {axis}")
    if any(abs(point[k] - centers[0][k]) > 0.001
           for point in centers for k in range(3) if k != axis):
        raise ValueError("Selected pulley surfaces are not concentric")
    return centers[0], radius, min(low for low, _ in limits), max(high for _, high in limits)


def belt_loop(a, b, axis, width, thickness):
    plane = [k for k in range(3) if k != axis]
    u, v = plane
    dx, dy = b[0][u] - a[0][u], b[0][v] - a[0][v]
    distance = math.hypot(dx, dy)
    low, high = max(a[2], b[2]), min(a[3], b[3])
    if distance <= abs(a[1] - b[1]) or high - low < width:
        raise ValueError("Belt pulleys have invalid spacing or insufficient common track width")
    angle = math.atan2(dy, dx)
    tangent = math.acos((a[1] - b[1]) / distance)

    def solid(offset):
        def point(track, theta):
            coordinates = list(track[0])
            coordinates[axis] = (low + high - width) / 2
            coordinates[u] += (track[1] + offset) * math.cos(theta)
            coordinates[v] += (track[1] + offset) * math.sin(theta)
            return cad.gp_Pnt(*coordinates)

        ap, bp = point(a, angle + tangent), point(b, angle + tangent)
        am, bm = point(a, angle - tangent), point(b, angle - tangent)
        wire = BRepBuilderAPI_MakeWire()
        wire.Add(BRepBuilderAPI_MakeEdge(ap, bp).Edge())
        wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(bp, point(b, angle), bm).Value()).Edge())
        wire.Add(BRepBuilderAPI_MakeEdge(bm, am).Edge())
        wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(am, point(a, angle + math.pi), ap).Value()).Edge())
        face = BRepBuilderAPI_MakeFace(wire.Wire()).Face()
        direction = [0, 0, 0]
        direction[axis] = width
        return BRepPrimAPI_MakePrism(face, gp_Vec(*direction), True).Shape()

    cut = BRepAlgoAPI_Cut(solid(thickness), solid(0))
    if not cut.IsDone():
        raise ValueError("Unable to create hollow drive belt loop")
    return cut.Shape()


def drive_belt_parts(root, group):
    frame = list(cad.parts(*cad.locate(root, FRAME), omit=OMIT))
    motors = sorted((pulley_track(shape, 0, 9.15) for part, shape in frame
                     if part.startswith("[11403] ")), key=lambda track: track[0][0])
    idlers = [pulley_track(shape, 0, 8.75) for part, shape in frame
              if part.startswith("[10192] ")]
    if len(motors) != 2 or len(idlers) != 4:
        raise ValueError("Expected two Y motor pulleys and four Y idlers for belt reconstruction")
    if group == "FrameBelts":
        for side, motor in zip(("Left", "Right"), motors):
            matching = [idler for idler in idlers if
                        abs(idler[0][1] - motor[0][1]) < 0.001 and
                        max(idler[2], motor[2]) < min(idler[3], motor[3])]
            if len(matching) != 1:
                raise ValueError(f"Expected one end idler for the {side.lower()} Y belt")
            yield f"Reconstructed {side} Y belt", belt_loop(motor, matching[0], 0, 6, 1.4)
        motors = sorted((pulley_track(shape, 1, 5.5753) for part, shape in frame
                         if part.startswith("[10258] ")), key=lambda track: track[0][0])
        screws = sorted((pulley_track(shape, 1, 11.3919)
                         for part, shape in aligned_screw_parts(root)
                         if part.startswith("[10259] ")), key=lambda track: track[0][0])
        if len(motors) != 2 or len(screws) != 2:
            raise ValueError("Expected two seated Z pulley pairs for belt reconstruction")
        for side, motor, screw in zip(("Left", "Right"), motors, screws):
            yield f"Reconstructed {side} Z belt", belt_loop(motor, screw, 1, 5.5, 1)
        return
    bridge = list(cad.parts(*cad.locate(root, BRIDGE), omit=OMIT))
    shafts = [pulley_track(shape, 1, 4) for part, shape in bridge if part.startswith("[11417] ")]
    idlers = [pulley_track(shape, 1, 8.75) for part, shape in bridge if part.startswith("[10192] ")]
    if len(shafts) != 1 or len(idlers) != 1:
        raise ValueError("Expected one X motor shaft and one X end idler")
    # The X pulley is absent; borrow the native Y pulley radius, not GB4 belt dimensions.
    shaft, idler = shafts[0], idlers[0]
    motor = (shaft[0], motors[0][1], idler[2], idler[3])
    yield "Reconstructed X belt", belt_loop(motor, idler, 1, 6, 1.4)


def bed_lower_parts(root, group):
    def bounds(shape):
        box = cad.Bnd_Box()
        cad.BRepBndLib.AddOptimal_s(shape, box, False)
        return box

    bed_parts = list(cad.parts(*cad.locate(root, BED), omit=OMIT))
    supports = [shape for part, shape in bed_parts if part.startswith("[11587] ")]
    braces = [bounds(shape) for part, shape in bed_parts if part.startswith("[11567] ")]
    guides = sorted(
        (bounds(shape) for part, shape in cad.parts(*cad.locate(root, FRAME), omit=OMIT)
         if part.startswith("[11566] ")),
        key=lambda box: box.Center().X(),
    )
    if len(supports) != 3 or len(braces) != 6 or len(guides) != 4:
        raise ValueError("Expected three bed rails, six braces, and four Z guides for crossrail reconstruction")
    source = supports[0]
    box = bounds(source)
    width = box.CornerMax().X() - box.CornerMin().X()
    height = box.CornerMax().Y() - box.CornerMin().Y()
    if abs(width - 40) > 0.01 or abs(height - 60) > 0.01:
        raise ValueError("The native bed extrusion is not the measured 40 x 60 mm profile")
    left = max(guide.CornerMax().X() for guide in guides[:2])
    right = min(guide.CornerMin().X() for guide in guides[2:])
    length = right - left
    if length <= 0:
        raise ValueError("Invalid Z-guide opening for bed crossrails")
    rows = {}
    for brace in braces:
        rows.setdefault(round(brace.Center().Z(), 3), []).append(brace)
    if len(rows) != 2 or any(len(row) != 3 for row in rows.values()):
        raise ValueError("Expected two crossrail mounting rows with three braces each")
    if group == "BedSideplates":
        front = min(guide.CornerMin().Z() for guide in guides) - 12.5
        rear = max(guide.CornerMax().Z() for guide in guides) + 12.5
        top = box.CornerMin().Y()
        bottom = top - height - 100
        # Photo-informed outline; the missing STEP assembly supplies no plate drawing.
        outline = [(front, top), (rear, top), (rear, bottom + height),
                   (rear - height, bottom), (front + height, bottom),
                   (front, bottom + height)]
        for side, x in (("Left", left), ("Right", right - SIDEPLATE_THICKNESS)):
            polygon = BRepBuilderAPI_MakePolygon()
            for z, y in outline:
                polygon.Add(cad.gp_Pnt(x, y, z))
            polygon.Close()
            face = BRepBuilderAPI_MakeFace(polygon.Wire()).Face()
            plate = BRepPrimAPI_MakePrism(face, gp_Vec(SIDEPLATE_THICKNESS, 0, 0), True).Shape()
            for row in rows.values():
                for y in (top - height + 20, top - 20):
                    axis = cad.gp_Ax2(cad.gp_Pnt(x - 1, y, row[0].Center().Z()), cad.gp_Dir(1, 0, 0))
                    hole = BRepPrimAPI_MakeCylinder(axis, 2.75, SIDEPLATE_THICKNESS + 2).Shape()
                    cut = BRepAlgoAPI_Cut(plate, hole)
                    if not cut.IsDone():
                        raise ValueError(f"Unable to cut reconstructed {side.lower()} bed sideplate hole")
                    plate = cut.Shape()
            print(f"Bed sideplate preview: {side}, {SIDEPLATE_THICKNESS} mm, X={x:.3f} mm", flush=True)
            yield f"Reconstructed {side} bed sideplate", plate
        return
    left += SIDEPLATE_THICKNESS
    length -= 2 * SIDEPLATE_THICKNESS
    profiles = []
    faces = cad.TopExp_Explorer(source, cad.TopAbs_FACE)
    while faces.More():
        face = cad.TopoDS.Face(faces.Current())
        face_box = bounds(face)
        if cad.BRepAdaptor_Surface(face).GetType() == GeomAbs_Plane and \
                abs(face_box.CornerMin().Z() - box.CornerMin().Z()) < 0.001 and \
                abs(face_box.CornerMax().Z() - box.CornerMin().Z()) < 0.001:
            profiles.append(face)
        faces.Next()
    if len(profiles) != 1:
        raise ValueError(f"Expected one complete native extrusion end profile; found {len(profiles)}")
    # Extrude the actual slotted end face, rather than stretching machined holes.
    rail = BRepPrimAPI_MakePrism(profiles[0], gp_Vec(0, 0, length), True).Shape()
    for center, row in sorted(rows.items()):
        rear = row[0].CornerMax().Z()
        if any(abs(brace.CornerMax().Z() - rear) > 0.01 or
               abs(brace.CornerMax().Z() - brace.CornerMin().Z() - width) > 0.01 for brace in row):
            raise ValueError("Crossrail braces do not share the native extrusion width and mounting plane")
        transform = cad.gp_Trsf()
        transform.SetValues(
            0, 0, 1, left - box.CornerMin().Z(),
            0, 1, 0, -height,
            -1, 0, 0, rear + box.CornerMin().X(),
        )
        print(f"Bed crossrail preview: 40 x 60 x {length:.3f} mm, Z={center:.3f} mm", flush=True)
        yield "Reconstructed 40x60 bed crossrail", rail.Moved(cad.TopLoc_Location(transform))


def aligned_screw_parts(root):
    frame, location = cad.locate(root, FRAME)
    rails = []
    for part, shape in cad.parts(frame, location, omit=OMIT):
        if part.startswith("[11577] "):
            box = cad.Bnd_Box()
            cad.BRepBndLib.AddOptimal_s(shape, box, False)
            rails.append(box)
    screws = [instance for instance in cad.components(frame)
              if cad.name(cad.resolve(instance)) == SCREW_ASSEMBLY]
    if len(screws) != 2:
        raise ValueError(f"Expected two Terabot screw assemblies; found {len(screws)}")
    for instance in screws:
        placed = location.Multiplied(cad.XCAFDoc_ShapeTool.GetLocation_s(instance))
        parts = list(cad.parts(cad.resolve(instance), placed, omit=OMIT))
        blocks = [shape for part, shape in parts if part.startswith("[10057] ")]
        rods = [shape for part, shape in parts if part.startswith("[11668] ")]
        if len(blocks) != 1 or len(rods) != 1:
            raise ValueError("Expected one lower bearing block and ACME rod per Terabot screw assembly")
        block, rod = cad.Bnd_Box(), cad.Bnd_Box()
        cad.BRepBndLib.AddOptimal_s(blocks[0], block, False)
        cad.BRepBndLib.AddOptimal_s(rods[0], rod, False)
        x, _, z = rod.Center().Coord()
        supports = [rail for rail in rails if
                    rail.CornerMin().X() <= x <= rail.CornerMax().X() and
                    rail.CornerMin().Z() <= z <= rail.CornerMax().Z() and
                    rail.CornerMax().Y() < block.CornerMin().Y()]
        if len(supports) != 1:
            raise ValueError(f"Expected one lower mounting rail beneath screw at X={x}, Z={z}")
        dy = supports[0].CornerMax().Y() - block.CornerMin().Y()
        transform = cad.gp_Trsf()
        transform.SetTranslation(gp_Vec(0, dy, 0))
        print(f"Seating screw assembly at X={x:.3f}, Z={z:.3f}: Y offset {dy:.3f} mm", flush=True)
        for part, shape in parts:
            yield part, shape.Moved(cad.TopLoc_Location(transform))


def extend_chains(name, shapes):
    if name == "ChainX":
        centers = []
        for shape in shapes:
            box = cad.Bnd_Box()
            cad.BRepBndLib.Add_s(shape, box, False)
            centers.append(box.Center())
        nose = max(range(len(centers)), key=lambda i: centers[i].Z())
        lower = next((i - 3 for i, point in enumerate(centers)
                      if abs(point.Y() - centers[0].Y()) > 0.1), -1)
        upper = next((i + 1 for i in range(nose + 1, len(centers))
                      if abs(centers[i].Y() - centers[-1].Y()) < 0.1), len(centers))
        pitch = centers[1].Z() - centers[0].Z()
        if len(shapes) != 56 or not 3 < lower < nose < upper < len(shapes) - 3 or not 19 < pitch < 21:
            raise ValueError("Unexpected native X-chain straight runs for preview extension")
        translation = cad.gp_Trsf()
        translation.SetTranslation(gp_Vec(0, 0, pitch))
        step = cad.TopLoc_Location(translation)
        translation.SetTranslation(gp_Vec(0, 0, 2 * pitch))
        shift = cad.TopLoc_Location(translation)
        # Add two links to each straight run and advance the intact return bend.
        result = shapes[:lower + 1] + [shapes[lower].Moved(step), shapes[lower].Moved(shift)]
        result += [shape.Moved(shift) for shape in shapes[lower + 1:upper + 1]]
        result += [shapes[upper].Moved(step), shapes[upper]] + shapes[upper + 1:]
        print("X-chain preview: 60 original-geometry links, with four added links for full X travel", flush=True)
        return result
    if name != "ChainZ":
        return shapes
    centers = []
    for shape in shapes:
        box = cad.Bnd_Box()
        cad.BRepBndLib.Add_s(shape, box, False)
        centers.append(box.Center())
    # Keep both three-link mount hooks; add slack to the diagonal middle run.
    start, end = centers[3], centers[-4]
    dx, dy = end.X() - start.X(), end.Y() - start.Y()
    span = math.hypot(dx, dy)
    if span <= 0:
        raise ValueError("Invalid Terabot Z-chain anchors")
    count = len(centers) - 6 + 4
    length = sum(a.Distance(b) for a, b in zip(centers[3:-4], centers[4:-3]))
    target_length = length * (count - 1) / (len(centers) - 7)

    def route(amplitude):
        points = []
        for i in range(1001):
            t = i / 1000
            bow = amplitude * math.sin(math.pi * t)
            points.append(cad.gp_Pnt(
                start.X() + dx * t + dy / span * bow,
                start.Y() + dy * t - dx / span * bow,
                start.Z() + (end.Z() - start.Z()) * t,
            ))
        distances = [0.0]
        for a, b in zip(points, points[1:]):
            distances.append(distances[-1] + a.Distance(b))
        return points, distances

    low, high = 0.0, span
    for _ in range(40):
        amplitude = (low + high) / 2
        _, distances = route(amplitude)
        if distances[-1] < target_length:
            low = amplitude
        else:
            high = amplitude
    curve, distances = route((low + high) / 2)
    middle = [start]
    for i in range(1, count - 1):
        distance = distances[-1] * i / (count - 1)
        j = bisect_right(distances, distance)
        fraction = (distance - distances[j - 1]) / (distances[j] - distances[j - 1])
        a, b = curve[j - 1].Coord(), curve[j].Coord()
        middle.append(cad.gp_Pnt(*(a[k] + (b[k] - a[k]) * fraction for k in range(3))))
    points = centers[:3] + middle + [end] + centers[-3:]
    result = []
    for i, point in enumerate(points):
        original = round(i * (len(centers) - 1) / (len(points) - 1))
        old_direction = gp_Vec(centers[max(0, original - 1)], centers[min(original + 1, len(centers) - 1)])
        direction = gp_Vec(points[max(0, i - 1)], points[min(i + 1, len(points) - 1)])
        transform = cad.gp_Trsf()
        transform.SetRotation(gp_Quaternion(old_direction, direction))
        transform.SetTranslationPart(gp_Vec(centers[original].Transformed(transform), point))
        result.append(shapes[original].Moved(cad.TopLoc_Location(transform)))
    print("Z-chain preview: 38 original-geometry links, with four added links for nozzle contact", flush=True)
    return result


def add_bed_plate(document, binary):
    bed = document["nodes"][named_node(document, "Bed")]
    if any(document["nodes"][index].get("name") == "BedPlate" for index in bed["children"]):
        raise ValueError("Terabot bed already contains a support plate")
    nodes = [document["nodes"][index] for index in bed["children"]]
    surface, = [node for node in nodes if node.get("name") == "Build surface"]
    support, = [node for node in nodes if node.get("name") == "Satin aluminum"]
    if any(key in node for node in (surface, support) for key in ("matrix", "translation", "rotation", "scale")):
        raise ValueError("Expected bed surface and supports in the same local coordinates")
    primitive, = document["meshes"][surface["mesh"]]["primitives"]
    support_primitive, = document["meshes"][support["mesh"]]["primitives"]
    accessor = document["accessors"][primitive["attributes"]["POSITION"]]
    support_accessor = document["accessors"][support_primitive["attributes"]["POSITION"]]
    if accessor["componentType"] != 5126 or accessor["type"] != "VEC3" or accessor["count"] != 24:
        raise ValueError("Expected the original rectangular Terabot print surface")
    lower, upper = accessor["min"], accessor["max"]
    bottom, top = support_accessor["max"][1], lower[1]
    thickness = top - bottom
    if not 0 < thickness < 0.03 or any(abs(upper[axis] - lower[axis] - 0.9144) > 1e-6 for axis in (0, 2)):
        raise ValueError("Unexpected Terabot bed footprint or support-to-surface gap")
    view = document["bufferViews"][accessor["bufferView"]]
    if view.get("buffer", 0) != 0:
        raise ValueError("Expected embedded Terabot surface geometry")
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    positions = [list(struct.unpack_from("<3f", binary, start + i * view.get("byteStride", 12)))
                 for i in range(accessor["count"])]
    if len({tuple(point) for point in positions}) != 8:
        raise ValueError("Expected eight rectangular print-surface corners")
    midpoint = (lower[1] + upper[1]) / 2
    for point in positions:
        point[1] = bottom if point[1] < midpoint else top
    data = struct.pack(f"<{len(positions) * 3}f", *(value for point in positions for value in point))
    binary.extend(b"\0" * (-len(binary) % 4))
    buffer_view = len(document["bufferViews"])
    document["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data), "target": 34962})
    binary.extend(data)
    position_accessor = len(document["accessors"])
    document["accessors"].append({
        "bufferView": buffer_view, "componentType": 5126, "count": len(positions), "type": "VEC3",
        "min": [lower[0], bottom, lower[2]], "max": [upper[0], top, upper[2]],
    })
    plate = deepcopy(primitive)
    plate["attributes"]["POSITION"] = position_accessor
    plate["material"] = support_primitive["material"]
    mesh = len(document["meshes"])
    document["meshes"].append({"name": "Bed support plate", "primitives": [plate]})
    bed["children"].append(len(document["nodes"]))
    document["nodes"].append({
        "name": "BedPlate", "mesh": mesh,
        "extras": {"approximate": True, "thicknessMm": thickness * 1000,
                   "basis": "Existing 36-inch surface footprint and support-to-surface gap; no verified plate drawing"},
    })
    scene = document["scenes"][document.get("scene", 0)]
    scene.setdefault("extras", {})["bedPlate"] = (
        f"Approximate satin-aluminum support plate: 914.4 x 914.4 x {thickness * 1000:.4f} mm; "
        "fills the existing gap without moving the print surface; mounting details unverified"
    )


def export(source, output, fan_source, deflection=1.0):
    donor = read_donor_fan(fan_source)
    transform = cad.gp_Trsf()
    # Native +X is right and +Z is front; match the viewer's +Z right, -X front.
    transform.SetValues(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0)
    location = cad.TopLoc_Location(transform)
    empty = []
    front_parts = []

    def select(root, group, paths):
        if group == "FrontObstruction":
            if len(front_parts) != 4:
                raise ValueError(f"Expected front crossrail, two corner plates and nameplate; found {len(front_parts)} parts")
            yield from front_parts
            return
        if group in FAN_GROUPS:
            yield from fitted_fan_parts(root, donor, group)
            return
        if group in ("FrameBelts", "GantryBelts"):
            yield from drive_belt_parts(root, group)
            return
        if group in ("BedCrossrails", "BedSideplates"):
            yield from bed_lower_parts(root, group)
            return
        excluded = CARRIAGE[-1] if group == "Gantry" else SCREW_ASSEMBLY if group == "Frame" else None
        omit = re.compile(f"{OMIT.pattern}|{re.escape(excluded)}", re.IGNORECASE) if excluded else OMIT
        for path in paths:
            for part, shape in cad.parts(*cad.locate(root, path), omit=omit):
                if group == "Frame" and part.startswith(FRONT_PARTS):
                    box = cad.Bnd_Box()
                    cad.BRepBndLib.AddOptimal_s(shape, box, False)
                    if box.CornerMin().Z() > 900 and box.CornerMin().Y() > 450:
                        front_parts.append((part, shape))
                        continue
                yield part, shape
        if group == "Frame":
            yield from aligned_screw_parts(root)

    def prepare(group, selected):
        for part, shape in selected:
            shape = shape.Moved(location)
            box = cad.Bnd_Box()
            cad.BRepBndLib.AddOptimal_s(shape, box, False)
            if box.IsVoid():
                empty.append(part)
                print(f"Skipping empty STEP component: {part}", flush=True)
                continue
            yield part, shape

    cad.export(source, output, deflection, layout={
        "root": ROOT, "groups": GROUPS, "belts": {}, "carriage": CARRIAGE,
        "chains": CHAINS, "transform": location, "initialize": lambda root: None,
        "select": select, "prepare": prepare,
        "link_prefixes": ("[10085] ", "[11486_11487] GBX Cable Carrier"),
        "reroute": extend_chains,
    })
    document, binary = read_glb(output)
    scene = document["scenes"][document.get("scene", 0)]
    for group, parent in (("BedCrossrails", "Bed"), ("BedSideplates", "Bed"),
                          ("FrameBelts", "Frame"), ("GantryBelts", "Gantry"),
                          ("FrontObstruction", "Frame"),
                          *((group, "Carriage") for group in FAN_GROUPS)):
        child = named_node(document, group)
        scene["nodes"].remove(child)
        document["nodes"][named_node(document, parent)].setdefault("children", []).append(child)
    scene.setdefault("extras", {}).update({
        "model": "Terabot",
        "toolhead": "Native Terabot dual extruder",
        "cableChains": ["ChainX", "ChainZ"],
        "xChain": "Preview extension: 60 links; source has 56",
        "zChain": "Preview extension: 38 links; source has 34",
        "bedCrossrails": "Photo-informed preview: two native 40x60 profiles seated between reconstructed sideplates",
        "bedSideplates": "Photo-informed preview: two 3.175 mm plates; outline and mounting holes are approximate",
        "driveBelts": "Preview reconstruction: X, dual Y and dual Z loops; X pulley radius and belt sections estimated",
        "toolheadFans": "Four unscaled [10138] donor fans fitted to native mounts; runtime animates isolated impellers",
        "sourceLimitations": ["No Y cable chain or drive belts in source", *sorted(set(empty))],
        "manualAxes": [
            {"key": "x", "label": "X carriage", "min": 0, "max": 900},
            {"key": "y", "label": "Y gantry", "min": -900, "max": 0},
            {"key": "z", "label": "Z bed", "min": 0, "max": 900},
        ],
    })
    add_bed_plate(document, binary)
    write_glb(output, document, binary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", type=Path)
    parser.add_argument("glb", type=Path)
    parser.add_argument("--fan-source", type=Path, required=True,
                        help="XLT STEP containing the [10138] 30 x 30 x 10 mm donor fan")
    args = parser.parse_args()
    if args.glb.exists() or args.glb.suffix.lower() != ".glb":
        parser.error("Choose a new .glb output path")
    temporary = args.glb.with_suffix(".partial.glb")
    if temporary.exists():
        parser.error(f"Temporary export already exists: {temporary}")
    try:
        export(args.step, temporary, args.fan_source)
        temporary.rename(args.glb)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
