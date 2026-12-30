"""Read-only Digital Twin entry point for the re:3D OS image."""
import asyncio
from configparser import ConfigParser, Error
import logging
from pathlib import Path
import socket

from .telemetry import Gateway, listen, machine_description


LOG = logging.getLogger(__name__)
PROXY_ORIGIN = "http://re3d-digital-twin.local"


def printer_description(path, machine_id):
    config = ConfigParser(interpolation=None)
    with path.open(encoding="utf-8") as stream:
        config.read_file(stream)
    processes = [section for section in ("fff", "fgf") if config.has_section(section)]
    if len(processes) != 1:
        raise ValueError("Expected one fff or fgf section in the printer configuration")
    process = processes[0]
    platform = config.get(process, "platform_type")
    volumes = {"regular": (590, 610, 602), "xlt": (590, 760, 900), "terabot": (955, 915, 1000)}
    if platform not in volumes:
        raise ValueError(f"Unsupported printer platform: {platform!r}")
    machine = machine_description(machine_id, volumes[platform], platform)
    machine["preview"] = "configured" if platform == "regular" else platform
    if process == "fgf":
        name, preview, volume = {
            "regular": ("Gigabot X", "gbx", (552, 603, 470)),
            "xlt": ("Gigabot X XLT", "gbx-xlt", (552, 750, 765)),
            "terabot": ("Terabot X", "terabot-x", (892, 908, 830)),
        }[platform]
        machine.update(name=name, model=name, preview=preview, volume=dict(zip("xyz", volume)))
    return machine


class OsGateway(Gateway):
    def __init__(self, config_path, machine_id):
        self.config_path = config_path
        self.machine_id = machine_id
        self.config_key = None
        self.config_error = None
        super().__init__("ws://127.0.0.1:7125/websocket",
                         machine_description(machine_id, (590, 610, 602), "regular"))

    def snapshot(self, now):
        # The configurator may change the model without rebooting this service.
        try:
            stat = self.config_path.stat()
            key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
            if key != self.config_key:
                self.machine = printer_description(self.config_path, self.machine_id)
                self.config_key = key
            self.config_error = None
        except (OSError, Error, ValueError) as error:
            if str(error) != self.config_error:
                LOG.warning("Could not load printer profile; keeping the last known preview: %s", error)
                self.config_error = str(error)
        packet = super().snapshot(now)
        motion = packet["motion"]
        low, high = motion["axis_minimum"], motion["axis_maximum"]
        if low is not None and high is not None:
            volume = {axis: high[axis] - low[axis] for axis in "xyz"}
            if all(0 < length <= 3000 for length in volume.values()):
                packet["machine"] = {**self.machine, "volume": volume}
        return packet


async def run():
    gateway = OsGateway(Path.home() / "printer_data/config/.master.cfg", socket.gethostname())
    async with listen(gateway, 8765, origins=[PROXY_ORIGIN]) as server:
        LOG.info("Digital Twin telemetry listening on 127.0.0.1:8765")
        await server.serve_forever()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(run())
