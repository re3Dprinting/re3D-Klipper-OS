import asyncio
import json
import math

from websockets.exceptions import ConnectionClosed


def initial_status():
    return {
        "toolhead": {"position": [295, 300, 164, 0], "homed_axes": "xyz", "extruder": "extruder"},
        "motion_report": {"live_position": [295, 300, 164, 0], "live_velocity": 45,
                          "live_extruder_velocity": 1.2},
        "stepper_enable": {"steppers": {"stepper_x": True, "stepper_y": True, "stepper_y1": True,
                                       "stepper_z": True, "stepper_z1": True}},
        "print_stats": {"state": "printing", "filename": "simulated-bracket.gcode",
                        "print_duration": 1024, "info": {"current_layer": 124, "total_layer": 230}},
        "virtual_sdcard": {"progress": 0.54},
        "extruder": {"temperature": 219.6, "target": 220},
        "extruder1": {"temperature": 189.4, "target": 190},
        "heater_bed": {"temperature": 64.8, "target": 65},
        "fan": {"speed": 0.65},
        "heater_fan heatbreak_fan": {"speed": 1.0},
        "webhooks": {"state": "ready"},
    }


async def simulate(socket):
    try:
        request = json.loads(await socket.recv())
        if request.get("method") != "printer.objects.subscribe":
            await socket.close(1008, "Only telemetry subscription is supported")
            return
        await socket.send(json.dumps({"jsonrpc": "2.0", "id": request["id"],
                                      "result": {"status": initial_status(), "eventtime": 0}}))
        start = asyncio.get_running_loop().time()
        while True:
            await asyncio.sleep(0.1)
            elapsed = asyncio.get_running_loop().time() - start
            delta = {
                "motion_report": {"live_position": [295 + 80 * math.sin(elapsed / 3),
                                                    300 + 80 * math.sin(elapsed / 5), 164, 0]},
                "print_stats": {"print_duration": 1024 + elapsed},
                "extruder": {"temperature": 219.6 + 0.3 * math.sin(elapsed)},
            }
            await socket.send(json.dumps({"jsonrpc": "2.0", "method": "notify_status_update",
                                          "params": [delta, elapsed]}))
    except ConnectionClosed:
        return
