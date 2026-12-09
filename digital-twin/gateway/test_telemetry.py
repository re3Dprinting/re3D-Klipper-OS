import asyncio
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import InvalidStatus

from gateway.simulator import initial_status
from gateway.telemetry import Gateway, arguments, listen, machine_description, merge_status
from gateway.jog import JogCalibration
from gateway.os_host import OsGateway, PROXY_ORIGIN


ORIGIN = "http://127.0.0.1:5173"
MACHINE = {"id": "test", "name": "Gigabot 4", "model": "GB4",
           "volume": {"x": 590, "y": 600, "z": 600}}


def url(server, path):
    return f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}{path}"


async def until(socket, predicate):
    async with asyncio.timeout(5):
        while True:
            packet = json.loads(await socket.recv())
            if predicate(packet):
                return packet


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    async def test_publish_wakes_each_viewer_for_fresh_motion_and_coalesces_bursts(self):
        class Viewer:
            def __init__(self):
                self.packets = asyncio.Queue()

            async def send(self, raw):
                await self.packets.put((asyncio.get_running_loop().time(), json.loads(raw)))

        loop = asyncio.get_running_loop()
        gateway = Gateway("", MACHINE, "simulated-moonraker")
        gateway.reset("connected", "ready")
        gateway.update_status(initial_status(), 0, loop.time())
        viewers = [Viewer(), Viewer()]
        with patch("gateway.telemetry.PUBLISH_INTERVAL", 0.5), patch("gateway.telemetry.HEARTBEAT_INTERVAL", 1):
            tasks = [asyncio.create_task(gateway.publish(viewer)) for viewer in viewers]
            try:
                await asyncio.wait_for(asyncio.gather(*(viewer.packets.get() for viewer in viewers)), 1)
                # Between polling ticks, but outside the send-rate limit.
                await asyncio.sleep(0.65)
                gateway.update_status({"motion_report": {"live_position": [301, 300, 164, 0]}},
                                      0.65, loop.time())
                moved = await asyncio.wait_for(
                    asyncio.gather(*(viewer.packets.get() for viewer in viewers)), 0.2)
                for _, packet in moved:
                    self.assertEqual(packet["motion"]["position"]["x"], 301)

                for x in range(302, 307):
                    gateway.update_status({"motion_report": {"live_position": [x, 300, 164, 0]}},
                                          0.66 + (x - 302) / 100, loop.time())
                await asyncio.sleep(0.1)
                self.assertTrue(all(viewer.packets.empty() for viewer in viewers),
                                "bursts must not bypass the per-viewer send-rate cap")
                latest = await asyncio.wait_for(
                    asyncio.gather(*(viewer.packets.get() for viewer in viewers)), 0.6)
                for (first_time, _), (sent, packet) in zip(moved, latest):
                    self.assertGreaterEqual(sent - first_time, 0.49)
                    self.assertEqual(packet["motion"]["position"]["x"], 306)
                heartbeat = await asyncio.wait_for(
                    asyncio.gather(*(viewer.packets.get() for viewer in viewers)), 1.5)
                for (_, latest_packet), (_, packet) in zip(latest, heartbeat):
                    self.assertEqual(packet["motion"]["sample_time_ms"],
                                     latest_packet["motion"]["sample_time_ms"])
                    self.assertGreater(packet["motion"]["sample_age_ms"],
                                       latest_packet["motion"]["sample_age_ms"])
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
        self.assertFalse(gateway.publish_events, "disconnect must release each viewer's wake event")

    def test_xlt_identity_is_advertised_without_changing_gb4_motion_compatibility(self):
        for variant, name in (("regular", "Gigabot 4"), ("xlt", "Gigabot 4 XLT")):
            with patch("sys.argv", ["telemetry", "--demo", "--machine-variant", variant]):
                args = arguments()
            machine = machine_description("GB4-25", (605, 740, 900), args.machine_variant)
            packet = Gateway("", machine).snapshot(10)
            self.assertEqual(packet["machine"]["model"], "GB4")
            self.assertEqual(packet["machine"]["variant"], variant)
            self.assertEqual(packet["machine"]["name"], name)
            self.assertEqual(packet["machine"]["volume"], {"x": 605, "y": 740, "z": 900})
        with patch("sys.argv", ["telemetry", "--demo"]):
            self.assertEqual(arguments().machine_variant, "regular")

    def test_terabot_identity_is_separate_from_gb4(self):
        with patch("sys.argv", ["telemetry", "--demo", "--machine-variant", "terabot"]):
            args = arguments()
        machine = machine_description("TB-1", (900, 900, 900), args.machine_variant)
        packet = Gateway("", machine).snapshot(10)
        self.assertEqual(packet["machine"], {
            "id": "TB-1", "name": "Terabot", "model": "Terabot", "variant": "terabot",
            "volume": {"x": 900, "y": 900, "z": 900},
        })
        with patch("sys.argv", ["telemetry", "--moonraker", "ws://127.0.0.1:7125/websocket",
                                "--machine-variant", "terabot", "--xy-jog-calibration", "unmapped.json"]), \
                patch("sys.stderr"), self.assertRaises(SystemExit):
            arguments()

    def test_motor_enablement_is_independent_of_homing_and_handles_paired_drivers(self):
        gateway = Gateway("", MACHINE)
        merge_status(gateway.status, {
            "toolhead": {"homed_axes": "xz"},
            "stepper_enable": {"steppers": {"stepper_x": False, "stepper_y": True, "stepper_y1": True,
                                           "stepper_z": True, "stepper_z1": False, "extruder": True}},
        })
        motors = gateway.snapshot(10)["motion"]["motors"]
        self.assertEqual((motors["x"]["enabled"], motors["x"]["homed"]), (False, True))
        self.assertEqual((motors["y"]["enabled"], motors["y"]["homed"]), (True, False))
        self.assertIsNone(motors["z"]["enabled"])
        self.assertEqual(motors["z"]["drivers"], {"stepper_z": True, "stepper_z1": False})
        merge_status(gateway.status, {"stepper_enable": {"steppers": {"stepper_z": 1}}})
        self.assertIsNone(gateway.snapshot(11)["motion"]["motors"]["z"]["enabled"])
        gateway.reset("disconnected")
        for motor in gateway.snapshot(12)["motion"]["motors"].values():
            self.assertIsNone(motor["enabled"])
            self.assertIsNone(motor["homed"])

    def test_motion_sample_timing_survives_cached_packets_and_resets_on_disconnect(self):
        gateway = Gateway("", MACHINE)
        gateway.update_status({"motion_report": {"live_position": [1, 2, 3]}}, 500, 10)
        first = gateway.snapshot(10.2)["motion"]
        self.assertEqual(first["sample_time_ms"], 10000)
        self.assertAlmostEqual(first["sample_age_ms"], 200)
        gateway.update_status({"fan": {"speed": 0.5}}, 500.1, 10.1)
        cached = gateway.snapshot(10.4)["motion"]
        self.assertEqual(cached["sample_time_ms"], first["sample_time_ms"])
        self.assertAlmostEqual(cached["sample_age_ms"], 400)
        gateway.update_status({"motion_report": {"live_position": [2, 2, 3]}}, 500.25, 10.35)
        moved = gateway.snapshot(10.4)["motion"]
        self.assertEqual(moved["sample_time_ms"], 10250)
        self.assertAlmostEqual(moved["sample_age_ms"], 150)
        gateway.reset("disconnected")
        self.assertIsNone(gateway.snapshot(11)["motion"]["sample_time_ms"])
        gateway.update_status({"motion_report": {"live_position": [4, 2, 3]}}, 1, 12)
        self.assertEqual(gateway.snapshot(12)["motion"]["sample_time_ms"], 12000)

    def test_two_point_commissioning_is_explicit_and_speed_limited(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "commissioning.json"
            config = {"points": [[-250, 340, 0, 610], [320, -250, 590, 0]],
                      "min_z": 100, "speed_mm_s": 3}
            path.write_text(json.dumps(config), encoding="utf-8")
            with self.assertRaises(ValueError):
                JogCalibration.load(path)
            config["commissioning"] = True
            path.write_text(json.dumps(config), encoding="utf-8")
            calibration = JogCalibration.load(path)
            self.assertTrue(calibration.commissioning)
            self.assertEqual(calibration.machine_xy(320, -250), (590, 0))
            self.assertEqual(calibration.machine_xy(-250, 340), (0, 610))
            config["speed_mm_s"] = 100
            path.write_text(json.dumps(config), encoding="utf-8")
            self.assertEqual(JogCalibration.load(path).speed, 100)
            config["speed_mm_s"] = 100.01
            path.write_text(json.dumps(config), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "speed in"):
                JogCalibration.load(path)

    def test_jog_calibration_rejects_an_inconsistent_interior_reference(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "calibration.json"
            config = {"points": [[0, 0, 100, 230], [30, 30, 130, 200], [15, 15, 115, 215]],
                      "min_z": 30, "speed_mm_s": 5}
            path.write_text(json.dumps(config), encoding="utf-8")
            self.assertEqual(JogCalibration.load(path).machine_xy(10, 20), (110, 210))
            config["points"][2][3] += 2
            path.write_text(json.dumps(config), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "independent calibration"):
                JogCalibration.load(path)

    async def test_calibrated_jog_rechecks_live_state_and_reports_position(self):
        requests = []
        status = {
            "toolhead": {"position": [110, 210, 35, 0], "homed_axes": "xyz",
                         "axis_minimum": [0, 0, -3, 0], "axis_maximum": [590, 610, 602, 0]},
            "webhooks": {"state": "ready"}, "print_stats": {"state": "standby"},
            "virtual_sdcard": {"is_active": False}, "pause_resume": {"is_paused": False},
            "idle_timeout": {"state": "Ready"}, "motion_report": {"live_position": [112, 214, 35, 0]},
            "gcode_macro RE_TWIN_JOG": {"min_z": 30},
        }

        async def upstream(socket):
            async for raw in socket:
                request = json.loads(raw)
                requests.append(request)
                if request["method"] == "printer.gcode.script":
                    # Klipper splits an embedded digit into a traditional G-code number.
                    parts = re.split(r"([A-Z_]+|[A-Z*])", request["params"]["script"].upper())
                    parsed_command = "".join(parts[:3]).strip()
                    self.assertIn(f"gcode_macro {parsed_command}", status)
                result = {"status": status} if request["method"] == "printer.objects.query" else "ok"
                await socket.send(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}))

        calibration = JogCalibration(((0, 0, 100, 200), (30, 30, 130, 230)), 30, 5)
        async with serve(upstream, "127.0.0.1", 0) as moonraker:
            gateway = Gateway(url(moonraker, "/websocket"), MACHINE, jog=calibration)
            async with listen(gateway, 0) as server:
                async def jog(x, y):
                    async with connect(url(server, "/jog-xy"), origin=ORIGIN) as viewer:
                        await viewer.send(json.dumps({"x": x, "y": y}))
                        return json.loads(await viewer.recv())

                self.assertFalse((await jog(31, 14))["ok"])
                self.assertFalse(requests)
                for field, value in (("homed_axes", "xy"), ("position", [110, 210, 29])):
                    original = status["toolhead"][field]
                    status["toolhead"][field] = value
                    self.assertFalse((await jog(12, 14))["ok"])
                    status["toolhead"][field] = original
                status["print_stats"]["state"] = "printing"
                self.assertFalse((await jog(12, 14))["ok"])
                self.assertTrue(all(r["method"] == "printer.objects.query" for r in requests))
                status["print_stats"]["state"] = "standby"
                reply = await jog(12, 14)
                self.assertEqual(reply, {"ok": True, "target": [112, 214], "actual": [112, 214, 35], "matched": True})
                command = requests[-2]["params"]["script"]
                self.assertEqual(command, "RE_TWIN_JOG X=112.0000 Y=214.0000 FROM_X=110.0000 FROM_Y=210.0000 FROM_Z=35.0000 MIN_Z=30.0000 SPEED=5.0000")
                gateway.jog = JogCalibration(((0, 0, 0, 0), (590, 610, 590, 610)), 30, 100, commissioning=True)
                requests.clear()
                status["toolhead"]["axis_maximum"][0] = 580
                self.assertFalse((await jog(581, 600))["ok"])
                self.assertTrue(all(r["method"] == "printer.objects.query" for r in requests))
                status["motion_report"]["live_position"] = [580, 600, 35, 0]
                self.assertEqual(await jog(580, 600), {
                    "ok": True, "target": [580, 600], "actual": [580, 600, 35], "matched": True})
                self.assertIn("X=580.0000 Y=600.0000", requests[-2]["params"]["script"])
                self.assertIn("SPEED=100.0000", requests[-2]["params"]["script"])
                async with connect(url(server, "/emergency-stop"), origin=ORIGIN) as viewer:
                    await viewer.send('{"stop":true}')
                    self.assertEqual(json.loads(await viewer.recv()), {"ok": True})
                self.assertEqual(requests[-1]["method"], "printer.emergency_stop")

    async def test_shared_subscription_delta_recovery_and_idle_cleanup(self):
        sockets = asyncio.Queue()
        requests = asyncio.Queue()

        async def upstream(socket):
            await sockets.put(socket)
            async for raw in socket:
                request = json.loads(raw)
                await requests.put((request["method"], request["params"]["objects"]))
                await socket.send(json.dumps({"jsonrpc": "2.0", "id": request["id"],
                                              "result": {"status": initial_status(), "eventtime": 0}}))

        async def notify(socket, method, params=None):
            await socket.send(json.dumps({"jsonrpc": "2.0", "method": method, "params": params or []}))

        async with serve(upstream, "127.0.0.1", 0) as moonraker:
            gateway = Gateway(url(moonraker, "/websocket"), MACHINE, "simulated-moonraker")
            async with listen(gateway, 0) as server:
                endpoint = url(server, "/telemetry")
                async with connect(endpoint, origin=ORIGIN) as first, connect(endpoint, origin=ORIGIN) as second:
                    ready = lambda packet: packet["connection"]["klipper"] == "ready"
                    one, two = await asyncio.gather(until(first, ready), until(second, ready))
                    for age in ("sample_age_ms", "extruder_sample_age_ms", "extruder_position_age_ms"):
                        self.assertGreaterEqual(one["motion"].pop(age), 0)
                        self.assertGreaterEqual(two["motion"].pop(age), 0)
                    self.assertEqual(one["motion"], two["motion"])
                    self.assertEqual(one["source"], "simulated-moonraker")
                    self.assertEqual(one["fans"]["part_cooling"]["speed"], 0.65)
                    self.assertEqual(one["fans"]["hotend_cooling"]["speed"], 1.0)
                    self.assertTrue(one["motion"]["motors"]["x"]["enabled"])
                    self.assertTrue(one["motion"]["motors"]["x"]["homed"])
                    method, objects = requests.get_nowait()
                    self.assertEqual(method, "printer.objects.subscribe")
                    self.assertEqual(objects["extruder2"], ["temperature", "target"])
                    self.assertIsNone(one["heaters"]["extruder2"]["actual"])
                    self.assertTrue(requests.empty())
                    original = sockets.get_nowait()

                    await notify(original, "notify_status_update", [{"extruder": {"temperature": 223}}, 1])
                    changed = await until(first, lambda packet: packet["heaters"]["nozzle"]["actual"] == 223)
                    self.assertEqual(changed["heaters"]["nozzle"]["target"], 220)
                    self.assertEqual(changed["motion"]["position"], one["motion"]["position"])
                    self.assertEqual(changed["motion"]["sample_time_ms"], one["motion"]["sample_time_ms"])
                    self.assertIsNone(changed["job"]["remaining_s"])
                    await notify(original, "notify_status_update",
                                 [{"extruder1": {"temperature": 201.2, "target": 205},
                                   "extruder2": {"temperature": 209.6, "target": 210}}, 1.1])
                    bands = await until(first, lambda packet: packet["heaters"]["extruder2"]["actual"] == 209.6)
                    self.assertEqual([bands["heaters"][name]["actual"] for name in
                                      ("extruder", "extruder1", "extruder2")], [223, 201.2, 209.6])
                    self.assertEqual(bands["heaters"]["extruder2"]["target"], 210)
                    self.assertEqual(bands["heaters"]["nozzle_right"], bands["heaters"]["extruder1"])
                    await notify(original, "notify_status_update",
                                 [{"motion_report": {"live_position": [300, 300, 164, 0]}}, 0.25])
                    moved = await until(first, lambda packet: packet["motion"]["position"]["x"] == 300)
                    self.assertAlmostEqual(moved["motion"]["sample_time_ms"] -
                                           one["motion"]["sample_time_ms"], 250)
                    await notify(original, "notify_status_update", [{"fan": {"speed": 0}}, 2])
                    fans_off = await until(first, lambda packet: packet["fans"]["part_cooling"]["speed"] == 0)
                    self.assertEqual(fans_off["fans"]["hotend_cooling"]["speed"], 1.0)
                    await notify(original, "notify_status_update",
                                 [{"stepper_enable": {"steppers": {"stepper_x": False}}}, 3])
                    disabled = await until(first, lambda packet:
                                           packet["motion"]["motors"]["x"]["enabled"] is False)
                    self.assertTrue(disabled["motion"]["motors"]["x"]["homed"])

                    await notify(original, "notify_klippy_shutdown")
                    offline = await until(second, lambda packet: packet["connection"]["klipper"] == "shutdown")
                    self.assertIsNone(offline["motion"]["position"])
                    self.assertIsNone(offline["heaters"]["nozzle"]["actual"])
                    self.assertTrue(all(offline["heaters"][name]["actual"] is None
                                        for name in ("extruder", "extruder1", "extruder2")))
                    self.assertIsNone(offline["fans"]["part_cooling"]["speed"])
                    self.assertIsNone(offline["fans"]["hotend_cooling"]["speed"])
                    self.assertIsNone(offline["motion"]["motors"]["x"]["enabled"])
                    await notify(original, "notify_klippy_ready")
                    await until(first, ready)
                    self.assertEqual(requests.get_nowait()[0], "printer.objects.subscribe")
                    await notify(original, "notify_klippy_disconnected")
                    klipper_offline = await until(first, lambda packet: packet["connection"]["klipper"] == "disconnected")
                    self.assertEqual(klipper_offline["connection"]["moonraker"], "connected")
                    self.assertIsNone(klipper_offline["motion"]["position"])
                    await original.close()
                    await until(first, lambda packet: packet["connection"]["moonraker"] == "disconnected")
                    await until(first, ready)
                    resumed = sockets.get_nowait()
                    self.assertEqual(requests.get_nowait()[0], "printer.objects.subscribe")
                    self.assertEqual(len(gateway.viewers), 2)
                await asyncio.wait_for(resumed.wait_closed(), 4)

    async def test_browser_origin_and_read_only_channel(self):
        gateway = Gateway("ws://127.0.0.1:1/websocket", MACHINE)
        async with listen(gateway, 0) as server:
            endpoint = url(server, "/telemetry")
            with self.assertRaises(InvalidStatus) as rejected:
                await connect(endpoint, origin="http://example.test")
            self.assertEqual(rejected.exception.response.status_code, 403)
            async with connect(endpoint, origin=ORIGIN) as viewer:
                await viewer.send("unexpected message")
                await asyncio.wait_for(viewer.wait_closed(), 3)
                self.assertEqual(viewer.close_code, 1008)

    async def test_os_gateway_allows_only_proxy_origin_and_no_motion_endpoints(self):
        with TemporaryDirectory() as directory:
            gateway = OsGateway(Path(directory) / ".master.cfg", "printer")
            async with listen(gateway, 0, origins=[PROXY_ORIGIN]) as server:
                for origin in (None, ORIGIN):
                    with self.assertRaises(InvalidStatus) as rejected:
                        await connect(url(server, "/telemetry"), origin=origin)
                    self.assertEqual(rejected.exception.response.status_code, 403)
                for path in ("/jog-xy", "/emergency-stop"):
                    async with connect(url(server, path), origin=PROXY_ORIGIN) as viewer:
                        await asyncio.wait_for(viewer.wait_closed(), 3)
                        self.assertEqual(viewer.close_code, 1008)
                        self.assertEqual(viewer.close_reason, "Unknown endpoint")

    def test_os_gateway_updates_preview_from_printer_profile_and_live_travel(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / ".master.cfg"
            gateway = OsGateway(path, "printer")
            for process, previews in (("fff", ("configured", "xlt", "terabot")),
                                      ("fgf", ("gbx", "gbx-xlt", "terabot-x"))):
                for platform, preview in zip(("regular", "xlt", "terabot"), previews):
                    path.write_text(f"[{process}]\nplatform_type={platform}\n", encoding="utf-8")
                    machine = gateway.snapshot(0)["machine"]
                    self.assertEqual((machine["id"], machine["variant"], machine["preview"]),
                                     ("printer", platform, preview))
            with self.assertLogs("gateway.os_host", level="WARNING"):
                path.write_text("[fgf]\nplatform_type=unknown\n", encoding="utf-8")
                self.assertEqual(gateway.snapshot(0)["machine"]["preview"], "terabot-x")
            merge_status(gateway.status, {"toolhead": {"axis_minimum": [-5, 0, 0, 0],
                                                       "axis_maximum": [890, 907, 800, 0]}})
            self.assertEqual(gateway.snapshot(0)["machine"]["volume"], {"x": 895, "y": 907, "z": 800})

    def test_missing_and_invalid_values_remain_unknown(self):
        gateway = Gateway("", MACHINE)
        merge_status(gateway.status, {"toolhead": {"position": [1, 2, 3, 4], "homed_axes": ""},
                                      "motion_report": {"live_position": [1, float("nan"), 3]},
                                      "extruder": {"temperature": True}})
        packet = gateway.snapshot(10)
        self.assertEqual(packet["motion"]["position_source"], "toolhead")
        self.assertEqual(packet["motion"]["position"], {"x": 1, "y": 2, "z": 3})
        self.assertIsNone(packet["motion"]["speed_mm_s"])
        self.assertIsNone(packet["heaters"]["nozzle"]["actual"])
        self.assertIsNone(packet["job"]["progress"])
        self.assertIsNone(packet["fans"]["hotend_cooling"]["speed"])

    def test_motion_resuming_after_idle_does_not_report_the_empty_queue_origin(self):
        gateway = Gateway("", MACHINE)
        merge_status(gateway.status, {
            "toolhead": {"position": [348.9726, 179.7888, 103, 0], "homed_axes": "xyz"},
            "motion_report": {"live_position": [348.9726, 179.7888, 103, 0], "live_velocity": 0},
            "fan": {"speed": 0.65},
            "heater_fan heatbreak_fan": {"speed": 1},
        })
        self.assertEqual(gateway.snapshot(10)["motion"]["position"],
                         {"x": 348.9726, "y": 179.7888, "z": 103})
        merge_status(gateway.status, {
            "toolhead": {"position": [348.9726, 169.7888, 103, 0]},
            "motion_report": {"live_position": [0, 0, 0, 0]},
        })
        pending = gateway.snapshot(11)["motion"]
        self.assertIsNone(pending["position"])
        self.assertEqual(pending["position_source"], "motion_report_unavailable")
        self.assertEqual(pending["speed_mm_s"], 0)
        merge_status(gateway.status, {
            "motion_report": {"live_position": [348.9726, 177.0863, 103, 0], "live_velocity": 100},
        })
        moving = gateway.snapshot(12)["motion"]
        self.assertEqual(moving["position"], {"x": 348.9726, "y": 177.0863, "z": 103})
        self.assertEqual(moving["position_source"], "motion_report")
        self.assertEqual(moving["speed_mm_s"], 100)

    def test_actual_origin_positions_remain_available(self):
        gateway = Gateway("", MACHINE)
        merge_status(gateway.status, {
            "toolhead": {"position": [0, 0, 0, 0]},
            "motion_report": {"live_position": [0, 0, 0, 0], "live_velocity": 0},
        })
        self.assertEqual(gateway.snapshot(10)["motion"]["position"], {"x": 0, "y": 0, "z": 0})
        merge_status(gateway.status, {
            "toolhead": {"position": [10, 0, 0, 0]},
            "motion_report": {"live_velocity": 5},
        })
        self.assertEqual(gateway.snapshot(11)["motion"]["position"], {"x": 0, "y": 0, "z": 0})

    def test_fan_sources_and_invalid_output(self):
        gateway = Gateway("", MACHINE)
        merge_status(gateway.status, {"heater_fan e0e1_heater_block_fan": {"speed": 0.5}})
        self.assertEqual(gateway.snapshot(10)["fans"]["hotend_cooling"]["speed"], 0.5)
        merge_status(gateway.status, {"heater_fan heatbreak_fan": {"speed": 0.75}})
        self.assertEqual(gateway.snapshot(11)["fans"]["hotend_cooling"]["speed"], 0.5)
        merge_status(gateway.status, {"heater_fan e0e1_heater_block_fan": {"speed": None}})
        self.assertEqual(gateway.snapshot(11)["fans"]["hotend_cooling"]["speed_source"], "heater_fan heatbreak_fan")
        for value in (True, -0.1, 1.1, float("nan")):
            merge_status(gateway.status, {"fan": {"speed": value}})
            self.assertIsNone(gateway.snapshot(12)["fans"]["part_cooling"]["speed"])

    def test_shared_hotend_rule_follows_either_heater_without_changing_part_fans(self):
        gateway = Gateway("", MACHINE)
        gateway.reset("connected", "ready")
        # One Moonraker subscription snapshot followed by partial updates.
        events = [
            ({"extruder": {"target": 0, "temperature": 20}, "heater_bed": {"target": 110}}, None, None),
            ({"extruder1": {"target": 0, "temperature": 50}, "fan": {"speed": 0.4}}, 0, 0.4),
            ({"extruder": {"target": 210}}, 1, 0.4),
            ({"extruder": {"target": 0}, "extruder1": {"target": 190}}, 1, 0.4),
            ({"extruder1": {"target": 0, "temperature": 50.1}, "fan": {"speed": 0}}, 1, 0),
            ({"extruder1": {"temperature": 50}, "extruder": {"temperature": 60}}, 1, 0),
            ({"extruder": {"temperature": 50}}, 0, 0),
            ({"extruder1": {"temperature": None}}, None, 0),
            ({"extruder1": {"target": 180}}, 1, 0),
        ]
        for index, (delta, hotend, part) in enumerate(events):
            with self.subTest(delta=delta):
                now = index * 0.1
                gateway.update_status(delta, now, now)
                fans = gateway.snapshot(now)["fans"]
                self.assertEqual(fans["hotend_cooling"]["speed"], hotend)
                self.assertEqual(fans["hotend_cooling"]["speed_source"], "heater_rule" if hotend is not None else None)
                self.assertIsNone(fans["hotend_cooling"]["rpm"])
                self.assertEqual(fans["part_cooling"]["speed"], part)
                self.assertEqual(fans["part_cooling"]["speed_source"], "fan" if part is not None else None)
        gateway.reset("disconnected")
        self.assertIsNone(gateway.snapshot(now)["fans"]["hotend_cooling"]["speed"])

    def test_direct_hotend_pwm_and_zero_tach_survive_independent_partial_updates(self):
        gateway = Gateway("", MACHINE)
        gateway.reset("connected", "ready")
        stock = "heater_fan e0e1_heater_block_fan"
        gateway.update_status({"extruder": {"target": 200}, stock: {"rpm": 0},
                               "heater_fan heatbreak_fan": {"speed": 0.4, "rpm": 1500}}, 1, 1)
        fan = gateway.snapshot(1)["fans"]["hotend_cooling"]
        self.assertEqual((fan["source"], fan["rpm"], fan["speed"], fan["speed_source"]), (stock, 0, 1, "heater_rule"))
        gateway.update_status({stock: {"speed": 0}}, 2, 2)
        fan = gateway.snapshot(2)["fans"]["hotend_cooling"]
        self.assertEqual((fan["rpm"], fan["speed"], fan["speed_source"]), (0, 0, stock))

    def test_single_hotend_alias_cannot_hide_second_heater(self):
        gateway = Gateway("", MACHINE)
        gateway.reset("connected", "ready")
        alternate = "heater_fan heatbreak_fan"
        gateway.update_status({"extruder": {"temperature": 20, "target": 0},
                               "extruder1": {"temperature": 20, "target": 200},
                               alternate: {"speed": 0, "rpm": 0}}, 1, 1)
        fan = gateway.snapshot(1)["fans"]["hotend_cooling"]
        self.assertEqual((fan["speed"], fan["speed_source"], fan["rpm"], fan["source"]), (1, "heater_rule", None, None))
        gateway.update_status({alternate: {"speed": 1}}, 2, 2)
        fan = gateway.snapshot(2)["fans"]["hotend_cooling"]
        self.assertEqual((fan["speed"], fan["speed_source"], fan["rpm"], fan["source"]), (1, alternate, 0, alternate))
