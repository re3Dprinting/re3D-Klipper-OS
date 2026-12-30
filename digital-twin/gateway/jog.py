import asyncio
import json
import math
from dataclasses import dataclass

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException


IDLE_JOBS = ("standby", "complete", "cancelled")


def finite(value):
    return type(value) in (float, int) and -10000 <= value <= 10000 and math.isfinite(value)


@dataclass(frozen=True)
class JogCalibration:
    points: tuple
    min_z: float
    speed: float
    commissioning: bool = False

    @classmethod
    def load(cls, path):
        data = json.loads(path.read_text(encoding="utf-8"))
        points = data["points"]
        min_z, speed = data["min_z"], data["speed_mm_s"]
        commissioning = data.get("commissioning", False)
        if type(commissioning) is not bool:
            raise ValueError("commissioning must be a boolean.")
        expected_count = 2 if commissioning else 3
        if (len(points) != expected_count or any(len(p) != 4 or not all(map(finite, p)) for p in points)
                or not finite(min_z) or min_z < 0 or not finite(speed) or not 3 <= speed <= 100):
            raise ValueError(f"Provide {expected_count} [CAD X, CAD Y, printer X, printer Y] points, min_z, and speed in [3, 100].")
        a, b = points[:2]
        if any(abs(a[i] - b[i]) < 10 for i in range(4)):
            raise ValueError("Calibration endpoints must differ by at least 10 mm on both axes.")
        calibration = cls((tuple(a), tuple(b)), min_z, speed, commissioning)
        if commissioning:
            return calibration
        check = points[2]
        if any(not min(a[i], b[i]) < check[i] < max(a[i], b[i]) for i in range(4)):
            raise ValueError("The third calibration point must be inside the verified rectangle.")
        expected = calibration.machine_xy(*check[:2])
        if math.dist(expected, check[2:]) > 1:
            raise ValueError("The independent calibration point disagrees by more than 1 mm.")
        return calibration

    def machine_xy(self, x, y):
        a, b = self.points
        result = []
        for i, value in enumerate((x, y)):
            if not finite(value) or not min(a[i], b[i]) <= value <= max(a[i], b[i]):
                raise ValueError("Target is outside the calibrated XY area.")
            ratio = (value - a[i]) / (b[i] - a[i])
            result.append(round(a[i + 2] + ratio * (b[i + 2] - a[i + 2]), 4))
        return tuple(result)

    def check_position(self, status, target):
        toolhead = status["toolhead"]
        position = toolhead["position"][:3]
        minimum, maximum = toolhead["axis_minimum"], toolhead["axis_maximum"]
        if (status["webhooks"]["state"] != "ready" or
                status["print_stats"]["state"] not in IDLE_JOBS or
                status["virtual_sdcard"]["is_active"] is not False or
                status["pause_resume"]["is_paused"] is not False or
                status["idle_timeout"]["state"] not in ("Idle", "Ready")):
            raise ValueError("Jog rejected: printer must be ready and idle, with no active or paused print.")
        if not all(axis in toolhead["homed_axes"] for axis in "xyz"):
            raise ValueError("Jog rejected: home XYZ so XY and the clearance height are known.")
        if len(position) != 3 or not all(map(finite, position)) or position[2] < self.min_z:
            raise ValueError("Jog rejected: current Z is below the verified clearance height.")
        a, b = self.points
        for i, (start, end) in enumerate(zip(position, target)):
            lo, hi = max(minimum[i], min(a[i + 2], b[i + 2])), min(maximum[i], max(a[i + 2], b[i + 2]))
            if not all(map(finite, (minimum[i], maximum[i], lo, hi))) or not lo <= start <= hi or not lo <= end <= hi:
                raise ValueError("Jog rejected: the start or destination is outside verified XY travel.")
        return position


async def execute_xy_jog(url, headers, calibration, x, y):
    target = calibration.machine_xy(x, y)
    dispatch_started = False
    try:
        async with connect(url, additional_headers=headers, proxy=None, open_timeout=4,
                           close_timeout=1, max_size=65536) as upstream:
            async def rpc(request_id, method, params):
                await upstream.send(json.dumps(dict(jsonrpc="2.0", id=request_id, method=method, params=params)))
                while True:
                    message = json.loads(await upstream.recv())
                    if message.get("id") != request_id:
                        continue
                    if "error" in message:
                        raise ValueError("Klipper rejected the jog or its safety checks; inspect the printer console.")
                    return message["result"]

            async with asyncio.timeout(4):
                result = await rpc(1, "printer.objects.query", {"objects": {
                    "toolhead": ["position", "homed_axes", "axis_minimum", "axis_maximum"],
                    "webhooks": ["state"], "print_stats": ["state"], "virtual_sdcard": ["is_active"],
                    "pause_resume": ["is_paused"], "idle_timeout": ["state"],
                    "gcode_macro RE_TWIN_JOG": ["min_z"],
                }})
                state = result["status"]
                floor = state.get("gcode_macro RE_TWIN_JOG", {}).get("min_z")
                if not finite(floor) or floor < 0:
                    raise ValueError("Install and configure the guarded RE_TWIN_JOG macro before moving.")
                current = calibration.check_position(state, target)
            script = ("RE_TWIN_JOG "
                      f"X={target[0]:.4f} Y={target[1]:.4f} "
                      f"FROM_X={current[0]:.4f} FROM_Y={current[1]:.4f} FROM_Z={current[2]:.4f} "
                      f"MIN_Z={calibration.min_z:.4f} SPEED={calibration.speed:.4f}")
            dispatch_started = True
            async with asyncio.timeout(max(15, math.dist(current[:2], target) / calibration.speed + 5)):
                await rpc(2, "printer.gcode.script", {"script": script})
                result = await rpc(3, "printer.objects.query", {"objects": {"motion_report": ["live_position"]}})
                actual = result["status"]["motion_report"]["live_position"][:3]
                if len(actual) != 3 or not all(map(finite, actual)):
                    raise ValueError("Jog finished but reported position is unavailable. Check the printer before moving again.")
                return {"target": target, "actual": actual, "matched": (
                    math.dist(target, actual[:2]) <= 0.1 and abs(actual[2] - current[2]) <= 0.1
                )}
    except (OSError, TimeoutError, WebSocketException, KeyError, TypeError, IndexError) as error:
        message = ("Jog result unknown. Check the printer before trying another move." if dispatch_started
                   else "Cannot read the printer safety state. No jog was sent.")
        raise ValueError(message) from error


async def emergency_stop(url, headers):
    try:
        async with asyncio.timeout(5):
            async with connect(url, additional_headers=headers, proxy=None, open_timeout=4,
                               close_timeout=1, max_size=65536) as upstream:
                await upstream.send(json.dumps(dict(jsonrpc="2.0", id=1, method="printer.emergency_stop")))
                while True:
                    reply = json.loads(await upstream.recv())
                    if reply.get("id") == 1:
                        if "result" not in reply:
                            raise ValueError("Stop not confirmed. Use the printer's physical stop immediately.")
                        return
    except (OSError, TimeoutError, WebSocketException, ValueError, AttributeError) as error:
        raise ValueError("Stop not confirmed. Use the printer's physical stop immediately.") from error
