import argparse
import asyncio
from contextlib import suppress
from datetime import datetime, timezone
from http.client import HTTPException
import json
import logging
import math
import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import WebSocketException
from .active_gcode import send_active_gcode, valid_filename
from .extruder_drives import drive_calibration, read_drive_calibration
from .jog import JogCalibration, emergency_stop, execute_xy_jog


LOG = logging.getLogger("telemetry")
FAN_OBJECTS = {
    "part_cooling": ("fan",),
    "hotend_cooling": ("heater_fan e0e1_heater_block_fan", "heater_fan heatbreak_fan"),
}
OBJECTS = {
    "toolhead": ["position", "homed_axes", "extruder", "axis_minimum", "axis_maximum"],
    "gcode_move": ["homing_origin"],
    "motion_report": ["live_position", "live_velocity", "live_extruder_velocity"],
    "stepper_enable": ["steppers"],
    "print_stats": ["state", "filename", "print_duration", "info"],
    "virtual_sdcard": ["progress", "file_position", "file_size"],
    "extruder": ["temperature", "target"],
    "extruder1": ["temperature", "target"],
    "extruder2": ["temperature", "target"],
    "heater_bed": ["temperature", "target"],
    "webhooks": ["state"],
    **{name: ["speed", "rpm"] for names in FAN_OBJECTS.values() for name in names},
}
LOCAL_ORIGINS = [f"http://{host}:{port}" for host in ("127.0.0.1", "localhost")
                 for port in (5173, 4173)]
PUBLISH_INTERVAL = 0.2
HEARTBEAT_INTERVAL = 2
MAX_VIEWERS = 8


class ProtocolError(ValueError):
    pass


def mapping(value):
    return value if isinstance(value, dict) else {}


def number(value):
    if type(value) is int and abs(value) <= 2**53:
        return value
    if type(value) is float and math.isfinite(value):
        return value
    return None


def text(value, limit=255):
    return value[:limit] if isinstance(value, str) else None


def coordinates(value):
    if not isinstance(value, list) or len(value) < 3:
        return None
    xyz = dict(zip("xyz", map(number, value[:3])))
    return xyz if None not in xyz.values() else None


def byte_offset(value):
    return value if type(value) is int and 0 <= value < 2**53 else None


def merge_status(cache, delta):
    for name, fields in OBJECTS.items():
        if isinstance(delta.get(name), dict):
            cache.setdefault(name, {}).update({
                key: delta[name][key] for key in fields if key in delta[name]
            })


def shared_hotend_duty(status):
    # Stock GB4 fff_heaters.cfg uses the same fan for both extruders. Klipper
    # keeps it on with a positive target, or until both cool to 50 C or below.
    both_known = True
    for name in ("extruder", "extruder1"):
        heater = mapping(status.get(name))
        target = number(heater.get("target"))
        actual = number(heater.get("temperature"))
        if (target is not None and target > 0) or (actual is not None and actual > 50):
            return 1.0
        if actual is None or target != 0:
            both_known = False
    return 0.0 if both_known else None


def fan_readings(status, klipper, ratings):
    fans = {}
    for key, names in FAN_OBJECTS.items():
        source = speed = rpm = None
        for name in names:
            fields = mapping(status.get(name))
            duty = number(fields.get("speed"))
            tach = number(fields.get("rpm"))
            speed = duty if duty is not None and 0 <= duty <= 1 else None
            rpm = tach if tach is not None and tach >= 0 else None
            if speed is not None or rpm is not None:
                # Take readings from one physical fan output. Prefer the stock
                # shared alias when a second heatbreak fan exists on the printer.
                source = name
                break
        speed_source = source if speed is not None else None
        if key == "hotend_cooling" and klipper == "ready" and (speed is None or source != names[0]):
            expected = shared_hotend_duty(status)
            if expected is not None and (speed is None or speed != expected):
                if speed is not None:
                    # This alternate heatbreak output tracks a different duty.
                    # Its tachometer cannot describe the shared GB4 fan pair.
                    source = rpm = None
                speed, speed_source = expected, "heater_rule"
        rating = number(mapping(ratings).get(key))
        fans[key] = {"speed": speed, "speed_source": speed_source, "rpm": rpm,
                     "rated_rpm": rating if rating is not None and rating > 0 else None,
                     "source": source}
    return fans


def normalize(machine, source, status, upstream, klipper, heaters, fan_ratings=None):
    toolhead = status.get("toolhead", {})
    motion = status.get("motion_report", {})
    job = status.get("print_stats", {})
    layers = mapping(job.get("info"))
    position = coordinates(motion.get("live_position"))
    position_source = "motion_report" if position is not None else "toolhead"
    commanded = coordinates(toolhead.get("position"))
    speed = number(motion.get("live_velocity"))
    if position is None:
        position = commanded
        if position is None:
            position_source = None
    elif speed == 0 and not any(position.values()) and commanded is not None and any(commanded.values()):
        # Klipper reports stationary zeros while its trap queue is empty after idle.
        # A conflicting queued endpoint is not a current-position estimate either.
        position = None
        position_source = "motion_report_unavailable"
    extrusion = number(motion.get("live_extruder_velocity"))
    sd = status.get("virtual_sdcard", {})
    progress = number(sd.get("progress"))
    # SET_GCODE_OFFSET (often used for dual tools) shifts machine coordinates
    # relative to the planned file. G92 is tracked by the file parser itself.
    origin = coordinates(status.get("gcode_move", {}).get("homing_origin"))
    print_position = ({axis: position[axis] - origin[axis] for axis in "xyz"}
                      if position is not None and origin is not None else position)
    job_state = text(job.get("state"), 32)
    if klipper in ("shutdown", "error"):
        job_state = klipper
    steppers = mapping(mapping(status.get("stepper_enable")).get("steppers"))
    homed = text(toolhead.get("homed_axes"), 3)
    motors = {}
    for axis in "xyz":
        prefix = f"stepper_{axis}"
        drivers = {name: enabled if type(enabled) is bool else None
                   for name, enabled in steppers.items()
                   if name == prefix or (name.startswith(prefix) and name[len(prefix):].isdigit())}
        values = list(drivers.values())
        enabled = True if values and all(value is True for value in values) else (
            False if values and all(value is False for value in values) else None)
        motors[axis] = {"enabled": enabled, "homed": axis in homed if homed is not None else None,
                        "drivers": drivers}
    return {
        "type": "telemetry", "version": 1, "source": source, "machine": machine,
        "connection": {"moonraker": upstream, "klipper": klipper},
        "motion": {
            "position": position, "position_source": position_source,
            "print_position": print_position,
            "homed_axes": text(toolhead.get("homed_axes"), 3), "speed_mm_s": speed,
            "extruding": extrusion > 0 if extrusion is not None else None,
            "extruder_velocity_mm_s": extrusion,
            "active_extruder": text(toolhead.get("extruder"), 32),
            "axis_minimum": coordinates(toolhead.get("axis_minimum")),
            "axis_maximum": coordinates(toolhead.get("axis_maximum")),
            "motors": motors,
        },
        "heaters": heaters,
        "fans": fan_readings(status, klipper, fan_ratings),
        "job": {
            "state": job_state, "file": text(job.get("filename"), 4096),
            "progress": max(0, min(progress, 1)) if progress is not None else None,
            "file_position": byte_offset(sd.get("file_position")), "file_size": byte_offset(sd.get("file_size")),
            "elapsed_s": number(job.get("print_duration")), "remaining_s": None,
            "layer": number(layers.get("current_layer")), "total_layers": number(layers.get("total_layer")),
        },
        "system": {"cpu_pct": None, "ram_pct": None, "pi_temp_c": None},
    }


class Gateway:
    def __init__(self, url, machine, source="moonraker", api_key=None, jog=None, drive_gear_ratio=None,
                 fan_rated_rpm=None):
        self.url = url
        self.machine = machine
        self.source = source
        self.headers = {"X-Api-Key": api_key} if api_key else None
        self.jog = jog if source == "moonraker" else None
        self.jog_lock = asyncio.Lock()
        self.viewers = set()
        self.publish_events = set()
        self.lock = asyncio.Lock()
        self.reader = None
        self.status = {}
        self.upstream = "connecting"
        self.klipper = "unknown"
        self.heaters = None
        self.thermal_sample = 0
        self.motion_sample_ms = None
        self.extruder_sample_ms = None
        self.extruder_position_mm = None
        self.extruder_position_ms = None
        self.motion_clock_offset = None
        self.job_id = None
        self.active_downloads = 0
        self.drive_gear_ratio = drive_gear_ratio
        self.fan_ratings = dict(zip(("hotend_cooling", "part_cooling"), fan_rated_rpm or ()))
        self.extruder_drives = drive_calibration({}, drive_gear_ratio)
        self.calibration_task = None

    def reset(self, upstream, klipper="unknown"):
        self.status.clear()
        self.heaters = None
        self.motion_sample_ms = None
        self.extruder_sample_ms = None
        self.extruder_position_mm = None
        self.extruder_position_ms = None
        self.motion_clock_offset = None
        self.job_id = None
        self.upstream = upstream
        self.klipper = klipper
        if self.calibration_task is not None:
            self.calibration_task.cancel()
            self.calibration_task = None
        self.extruder_drives = drive_calibration({}, self.drive_gear_ratio)
        self.wake_publishers()

    def wake_publishers(self):
        for event in self.publish_events:
            event.set()

    async def load_drive_calibration(self):
        try:
            self.extruder_drives = await asyncio.to_thread(
                read_drive_calibration, self.url, self.headers, self.drive_gear_ratio)
            self.wake_publishers()
        except (OSError, HTTPException, ValueError, KeyError, TypeError, OverflowError) as error:
            LOG.warning("Extruder calibration unavailable (%s); continuing telemetry", type(error).__name__)

    def snapshot(self, now):
        if self.heaters is None or now - self.thermal_sample >= 1:
            self.heaters = {
                alias: {"actual": number(self.status.get(obj, {}).get("temperature")),
                        "target": number(self.status.get(obj, {}).get("target"))}
                for alias, obj in (("nozzle", "extruder"), ("nozzle_right", "extruder1"), ("bed", "heater_bed"),
                                   ("extruder", "extruder"), ("extruder1", "extruder1"), ("extruder2", "extruder2"))
            }
            self.thermal_sample = now
        packet = normalize(self.machine, self.source, self.status, self.upstream, self.klipper, self.heaters,
                           self.fan_ratings)
        packet["job"]["id"] = self.available_job_id()
        packet["motion"]["sample_time_ms"] = self.motion_sample_ms
        packet["motion"]["sample_age_ms"] = (
            max(0, now * 1000 - self.motion_sample_ms) if self.motion_sample_ms is not None else None
        )
        packet["motion"]["extruder_drives"] = self.extruder_drives
        packet["motion"]["extruder_sample_time_ms"] = self.extruder_sample_ms
        packet["motion"]["extruder_sample_age_ms"] = (
            max(0, now * 1000 - self.extruder_sample_ms) if self.extruder_sample_ms is not None else None
        )
        packet["motion"]["extruder_position_mm"] = self.extruder_position_mm
        packet["motion"]["extruder_position_time_ms"] = self.extruder_position_ms
        packet["motion"]["extruder_position_age_ms"] = (
            max(0, now * 1000 - self.extruder_position_ms) if self.extruder_position_ms is not None else None
        )
        return packet

    def update_status(self, delta, eventtime, now):
        old_job = self.status.get("print_stats", {})
        old_file, old_state = old_job.get("filename"), old_job.get("state")
        old_elapsed = number(old_job.get("print_duration"))
        old_size = byte_offset(self.status.get("virtual_sdcard", {}).get("file_size"))
        old_tool = self.status.get("toolhead", {}).get("extruder")
        merge_status(self.status, delta)
        motion_update = mapping(delta.get("motion_report"))
        if old_tool != self.status.get("toolhead", {}).get("extruder"):
            if "live_extruder_velocity" not in motion_update:
                self.status.get("motion_report", {}).pop("live_extruder_velocity", None)
                self.extruder_sample_ms = None
            self.extruder_position_mm = self.extruder_position_ms = None
        if "state" in mapping(delta.get("webhooks")):
            self.klipper = text(self.status["webhooks"]["state"], 32) or "unknown"
        job = self.status.get("print_stats", {})
        filename, state = job.get("filename"), job.get("state")
        elapsed = number(job.get("print_duration"))
        size = byte_offset(self.status.get("virtual_sdcard", {}).get("file_size"))
        if self.source != "moonraker" or state not in ("printing", "paused", "complete") or not valid_filename(filename):
            self.job_id = None
        elif (self.job_id is None or old_file != filename or
              (old_state == "complete" and state != "complete") or
              (state == "printing" and elapsed is not None and old_elapsed is not None and elapsed < old_elapsed) or
              (old_size and size and old_size != size)):
            self.job_id = uuid4().hex
        eventtime = number(eventtime)
        if "live_position" in motion_update or "live_extruder_velocity" in motion_update:
            sample_ms = now * 1000
            if eventtime is not None:
                if self.motion_clock_offset is None:
                    self.motion_clock_offset = now - eventtime
                sample_ms = (eventtime + self.motion_clock_offset) * 1000
            previous_e = self.extruder_position_mm
            if "live_position" in motion_update:
                self.motion_sample_ms = sample_ms
                axes = motion_update["live_position"]
                self.extruder_position_mm = number(axes[3]) if isinstance(axes, list) and len(axes) > 3 else None
                self.extruder_position_ms = sample_ms if self.extruder_position_mm is not None else None
            velocity = number(self.status["motion_report"].get("live_extruder_velocity"))
            if velocity is None:
                self.extruder_sample_ms = None
            elif ("live_extruder_velocity" in motion_update or
                  (self.extruder_position_mm is not None and self.extruder_position_mm != previous_e)):
                self.extruder_sample_ms = sample_ms
        self.wake_publishers()

    def available_job_id(self):
        return self.job_id if self.upstream == "connected" and self.klipper == "ready" else None

    async def consume(self, socket):
        request_id = 0
        deadline = None

        async def subscribe():
            nonlocal request_id, deadline
            request_id += 1
            await socket.send(json.dumps({
                "jsonrpc": "2.0", "id": request_id, "method": "printer.objects.subscribe",
                "params": {"objects": OBJECTS},
            }))
            deadline = asyncio.get_running_loop().time() + 8

        await subscribe()
        subscribed = False
        while True:
            async with asyncio.timeout_at(deadline):
                raw = await socket.recv()
            message = json.loads(raw)
            if not isinstance(message, dict):
                raise ProtocolError("expected a JSON-RPC object")
            method = message.get("method")
            if message.get("id") == request_id and deadline is not None:
                deadline = None
                initial = mapping(message.get("result")).get("status")
                if not isinstance(initial, dict):
                    raise ProtocolError("printer subscription not available")
                subscribed = True
                self.update_status(initial, mapping(message.get("result")).get("eventtime"),
                                   asyncio.get_running_loop().time())
                self.klipper = text(self.status.get("webhooks", {}).get("state"), 32) or "unknown"
                self.heaters = None
                if self.source == "moonraker" and self.klipper == "ready":
                    self.calibration_task = asyncio.create_task(self.load_drive_calibration())
            elif method in ("notify_klippy_disconnected", "notify_klippy_shutdown"):
                subscribed = False
                deadline = None
                self.reset("connected", "shutdown" if method.endswith("shutdown") else "disconnected")
            elif method == "notify_klippy_ready":
                subscribed = False
                self.reset("connected", "ready")
                await subscribe()
            elif method == "notify_status_update" and subscribed:
                params = message.get("params")
                if isinstance(params, list) and params and isinstance(params[0], dict):
                    self.update_status(params[0], params[1] if len(params) > 1 else None,
                                       asyncio.get_running_loop().time())

    async def read_moonraker(self):
        delay = 1
        while True:
            started = asyncio.get_running_loop().time()
            try:
                async with connect(self.url, additional_headers=self.headers, proxy=None,
                                   max_size=65536, max_queue=4, open_timeout=5,
                                   ping_interval=10, ping_timeout=5, close_timeout=1) as socket:
                    self.reset("connected")
                    await self.consume(socket)
            except (OSError, TimeoutError, WebSocketException, ValueError) as error:
                LOG.warning("Moonraker telemetry interrupted (%s); retrying", type(error).__name__)
                self.reset("disconnected")
            if asyncio.get_running_loop().time() - started > 10:
                delay = 1
            await asyncio.sleep(delay)
            delay = min(delay * 2, 15)

    async def viewer(self, socket):
        path, _, query = socket.request.path.partition("?")
        if path == "/active-gcode":
            if self.active_downloads >= MAX_VIEWERS:
                await socket.close(1013, "File download limit reached")
                return
            self.active_downloads += 1
            try:
                await send_active_gcode(self, socket, query.removeprefix("job=") if query.startswith("job=") else None)
            finally:
                self.active_downloads -= 1
            return
        if socket.request.path == "/jog-xy" and self.jog is not None:
            await self.jog_viewer(socket)
            return
        if socket.request.path == "/emergency-stop" and self.jog is not None:
            await self.jog_viewer(socket, stop=True)
            return
        if socket.request.path != "/telemetry":
            await socket.close(1008, "Unknown endpoint")
            return
        async with self.lock:
            accepted = len(self.viewers) < MAX_VIEWERS
            if accepted:
                self.viewers.add(socket)
                if self.reader is None:
                    self.reader = asyncio.create_task(self.read_moonraker())
        if not accepted:
            await socket.close(1013, "Viewer limit reached")
            return
        try:
            async with asyncio.TaskGroup() as tasks:
                sender = tasks.create_task(self.publish(socket))
                try:
                    async for _ in socket:
                        await socket.close(1008, "Read-only stream")
                        break
                except WebSocketException:
                    LOG.debug("Viewer disconnected")
                finally:
                    sender.cancel()
        finally:
            async with self.lock:
                self.viewers.discard(socket)
                if not self.viewers:
                    self.reader.cancel()
                    with suppress(asyncio.CancelledError):
                        await self.reader
                    self.reader = None
                    self.reset("connecting")

    async def jog_viewer(self, socket, stop=False):
        try:
            async with asyncio.timeout(2):
                request = json.loads(await socket.recv())
            if stop:
                if request != {"stop": True}:
                    raise ValueError("Invalid stop request.")
                await emergency_stop(self.url, self.headers)
                result = {}
            else:
                if not isinstance(request, dict) or set(request) != {"x", "y"}:
                    raise ValueError("Expected one CAD XY target.")
                if self.jog_lock.locked():
                    raise ValueError("A jog is already in progress.")
                async with self.jog_lock:
                    result = await execute_xy_jog(self.url, self.headers, self.jog, request["x"], request["y"])
            await socket.send(json.dumps({"ok": True, **result}))
        except ValueError as error:
            await socket.send(json.dumps({"ok": False, "error": str(error)}))
        except (TimeoutError, WebSocketException):
            LOG.debug("Jog client disconnected or did not submit a target")

    async def publish(self, socket):
        loop = asyncio.get_running_loop()
        changed = asyncio.Event()
        self.publish_events.add(changed)
        previous = None
        last_sent = 0
        try:
            while True:
                # Rate-limit sends, not observation: a fresh 4 Hz position must
                # not wait for an unrelated 5 Hz polling tick.
                await asyncio.sleep(max(0, last_sent + PUBLISH_INTERVAL - loop.time()))
                changed.clear()
                now = loop.time()
                packet = self.snapshot(now)
                comparison = {**packet, "motion": {**packet["motion"], "sample_age_ms": None,
                                                   "extruder_sample_age_ms": None, "extruder_position_age_ms": None}}
                if comparison != previous or now - last_sent >= HEARTBEAT_INTERVAL:
                    stamp = datetime.now(timezone.utc).isoformat()
                    async with asyncio.timeout(1):
                        await socket.send(json.dumps({**packet, "timestamp": stamp,
                                                      "xy_jog_points": self.jog.points if self.jog else None,
                                                      "xy_jog_commissioning": self.jog.commissioning if self.jog else False,
                                                      "xy_jog_speed_mm_s": self.jog.speed if self.jog else None}, allow_nan=False))
                    previous, last_sent = comparison, now
                try:
                    await asyncio.wait_for(changed.wait(), min(1, HEARTBEAT_INTERVAL))
                except TimeoutError:
                    pass
        except TimeoutError:
            LOG.warning("Closing slow telemetry viewer")
            await socket.close(1013, "Slow viewer")
        except WebSocketException:
            LOG.debug("Viewer disconnected during publish")
        finally:
            self.publish_events.discard(changed)


def listen(gateway, port, *, origins=LOCAL_ORIGINS):
    return serve(gateway.viewer, "127.0.0.1", port, origins=origins, max_size=1024,
                 max_queue=1, write_limit=4096, close_timeout=1, compression=None)


def add_drive_gear_argument(parser):
    def ratio(value):
        result = float(value)
        if not math.isfinite(result) or result <= 0:
            raise argparse.ArgumentTypeError("expected positive motor turns per output revolution")
        return result

    parser.add_argument("--drive-gear-ratio", nargs=2, metavar=("LEFT", "RIGHT"), type=ratio,
                        help="Measured motor turns per filament-drive revolution for each tool, "
                             "when its Klipper config does not declare gear_ratio")


def add_fan_rating_argument(parser):
    def rpm(value):
        result = int(value)
        if not 0 < result <= 2**53:
            raise argparse.ArgumentTypeError("expected a positive RPM rating")
        return result

    parser.add_argument("--fan-rated-rpm", nargs=2, metavar=("HOTEND", "PART"), type=rpm,
                        help="Nominal full-speed RPM for the hotend and part-cooling fans")


def add_machine_variant_argument(parser):
    parser.add_argument("--machine-variant", choices=("regular", "xlt", "terabot"), default="regular",
                        help="Printer variant advertised to the viewer (default: regular)")


def machine_description(machine_id, volume, variant):
    if variant == "terabot":
        return {"id": machine_id[:64], "name": "Terabot", "model": "Terabot",
                "variant": variant, "volume": dict(zip("xyz", volume))}
    return {"id": machine_id[:64], "name": "Gigabot 4 XLT" if variant == "xlt" else "Gigabot 4",
            "model": "GB4", "variant": variant, "volume": dict(zip("xyz", volume))}


def arguments():
    parser = argparse.ArgumentParser(description="Loopback-only telemetry gateway with optional guarded XY jog")
    upstream = parser.add_mutually_exclusive_group(required=True)
    upstream.add_argument("--moonraker", help="Moonraker WebSocket URL, including /websocket")
    upstream.add_argument("--demo", action="store_true", help="Use a local simulated Moonraker server")
    parser.add_argument("--port", type=int, default=8765)
    add_drive_gear_argument(parser)
    add_fan_rating_argument(parser)
    parser.add_argument("--machine-id", default="GB4-demo")
    add_machine_variant_argument(parser)
    parser.add_argument("--xy-jog-calibration", type=Path, help="Enable guarded physical XY jog with a calibration or explicit commissioning JSON")
    parser.add_argument("--volume", type=float, nargs=3, metavar=("X", "Y", "Z"),
                        default=(590, 600, 600))
    args = parser.parse_args()
    if not all(math.isfinite(v) and 0 < v <= 3000 for v in args.volume):
        parser.error("--volume dimensions must be in (0, 3000] mm")
    if args.moonraker:
        url = urlsplit(args.moonraker)
        if url.scheme not in ("ws", "wss") or not url.hostname or url.username or url.query or url.fragment:
            parser.error("Use a ws:// or wss:// Moonraker URL without credentials, query, or fragment")
    if args.xy_jog_calibration and args.demo:
        parser.error("Physical jogging cannot be enabled in demo mode")
    if args.xy_jog_calibration and args.machine_variant == "terabot":
        parser.error("Physical jogging is not calibrated for Terabot")
    try:
        args.jog = JogCalibration.load(args.xy_jog_calibration) if args.xy_jog_calibration else None
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.error(f"Invalid XY jog calibration: {error}")
    return args


async def run(args):
    machine = machine_description(args.machine_id, args.volume, args.machine_variant)

    async def run_gateway(url, source, key=None):
        async with listen(Gateway(url, machine, source, key, jog=args.jog,
                                  drive_gear_ratio=args.drive_gear_ratio,
                                  fan_rated_rpm=args.fan_rated_rpm), args.port) as server:
            LOG.info("Listening at ws://127.0.0.1:%s/telemetry (%s)", server.sockets[0].getsockname()[1], source)
            await server.serve_forever()

    if args.demo:
        from .simulator import simulate
        async with serve(simulate, "127.0.0.1", 0) as mock:
            await run_gateway(f"ws://127.0.0.1:{mock.sockets[0].getsockname()[1]}/websocket",
                              "simulated-moonraker")
    else:
        await run_gateway(args.moonraker, "moonraker", os.environ.get("RE3D_MOONRAKER_API_KEY"))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        asyncio.run(run(arguments()))
    except KeyboardInterrupt:
        pass
