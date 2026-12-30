"""Translate the printer's own Klipper configuration into shaft travel per revolution."""
from http.client import HTTPConnection, HTTPSConnection
import json
import math
from urllib.parse import urlsplit


def positive(value):
    if type(value) is int:
        return 0 < value <= 2**53
    return type(value) is float and math.isfinite(value) and value > 0


def drive_calibration(settings, provided_ratios=None):
    drives = {}
    for i, name in enumerate(("extruder", "extruder1")):
        section = settings.get(name) if isinstance(settings, dict) else None
        section = section if isinstance(section, dict) else {}
        distance = section.get("rotation_distance")
        distance = distance if positive(distance) else None
        # configfile.settings contains Klipper's parsed list of [driven, driving]
        # tooth counts. A serial train multiplies the stage reductions.
        stages = section.get("gear_ratio")
        firmware_ratio = None
        if stages is not None and stages != []:
            if (isinstance(stages, list) and all(isinstance(pair, list) and len(pair) == 2 and
                                                  all(positive(teeth) for teeth in pair) for pair in stages)):
                firmware_ratio = math.prod(a / b for a, b in stages)
            if not positive(firmware_ratio):
                # An unreadable ratio makes the reference shaft ambiguous.
                distance = firmware_ratio = None
        physical_ratio = firmware_ratio or (provided_ratios[i] if provided_ratios else None)
        motor = distance / (firmware_ratio or 1) if distance else None
        output = motor * physical_ratio if motor and physical_ratio else None
        if firmware_ratio:
            output = distance
        drives[name] = {
            "rotation_distance_mm": distance, "gear_ratio": firmware_ratio,
            "physical_gear_ratio": physical_ratio,
            "ratio_source": "klipper" if firmware_ratio else "provided" if physical_ratio else None,
            "motor_mm_per_rev": motor if positive(motor) else None,
            "output_mm_per_rev": output if positive(output) else None,
        }
    return drives


def read_drive_calibration(url, headers, provided_ratios):
    upstream = urlsplit(url)
    path = upstream.path.rsplit("/", 1)[0] + "/printer/objects/query?configfile=settings"
    connection_type = HTTPSConnection if upstream.scheme == "wss" else HTTPConnection
    conn = connection_type(upstream.hostname, upstream.port, timeout=8)
    try:
        conn.request("GET", path, headers=headers or {})
        with conn.getresponse() as response:
            if response.status != 200:
                raise ValueError(f"Moonraker config query returned HTTP {response.status}")
            # This one-time optional response may include the printer's macros.
            # Keep only numeric extruder calibration and never forward or log the settings.
            limit = 8 * 1024 * 1024
            payload = response.read(limit + 1)
            if len(payload) > limit:
                raise ValueError("Moonraker configuration response is too large")
            settings = json.loads(payload)["result"]["status"]["configfile"]["settings"]
            return drive_calibration(settings, provided_ratios)
    finally:
        conn.close()
