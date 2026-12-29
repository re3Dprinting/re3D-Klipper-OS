"""Serve a local Digital Twin viewer and its read-only printer gateway together."""
import argparse
import asyncio
import contextlib
import functools
import logging
import os
from pathlib import Path
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
import webbrowser

from .telemetry import Gateway, add_drive_gear_argument, add_fan_rating_argument, add_machine_variant_argument, listen, machine_description


class ViewerHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, entry, single_file, **kwargs):
        self.entry = entry
        self.single_file = single_file
        super().__init__(*args, **kwargs)

    def send_head(self):
        path = urlsplit(self.path).path
        if path == "/":
            self.path = "/" + self.entry.name
        elif self.single_file and path != "/" + self.entry.name:
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)

    def log_message(self, *args):
        pass


async def watch(args):
    entry = args.viewer.resolve()
    single_file = not entry.is_dir()
    if not single_file:
        entry = entry / "index.html"
    if not entry.is_file():
        raise ValueError(f"Viewer missing at {entry}. Build the app or pass --viewer DigitalTwin.html.")
    handler = functools.partial(ViewerHandler, entry=entry, single_file=single_file, directory=str(entry.parent))
    with ThreadingHTTPServer(("127.0.0.1", 4173), handler) as http:
        async with contextlib.AsyncExitStack() as stack:
            if args.moonraker:
                machine = machine_description(args.machine_id or urlsplit(args.moonraker).hostname,
                                              args.volume, args.machine_variant)
                gateway = Gateway(args.moonraker, machine, api_key=os.environ.get("RE3D_MOONRAKER_API_KEY"),
                                  drive_gear_ratio=args.drive_gear_ratio, fan_rated_rpm=args.fan_rated_rpm)
                await stack.enter_async_context(listen(gateway, args.port))
            thread = threading.Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:4173/?gateway_port={args.port}"
                print(f"Live Digital Twin: {url}", flush=True)
                print("Keep this window open while watching. Press Ctrl+C to close.", flush=True)
                if not args.no_browser:
                    webbrowser.open(url)
                await asyncio.Future()
            finally:
                http.shutdown()
                thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--moonraker", help="Printer WebSocket URL, including /websocket")
    target.add_argument("--existing-gateway", action="store_true", help="Use a gateway already running on this computer")
    parser.add_argument("--port", type=int, default=8766, help="Local telemetry gateway port (default 8766)")
    parser.add_argument("--viewer", type=Path, default=Path(__file__).resolve().parents[1] / "dist",
                        help="Vite dist directory or standalone HTML file")
    parser.add_argument("--machine-id", help="Name shown in the viewer")
    add_machine_variant_argument(parser)
    parser.add_argument("--volume", type=float, nargs=3, metavar=("X", "Y", "Z"), default=(590, 600, 600))
    add_drive_gear_argument(parser)
    add_fan_rating_argument(parser)
    parser.add_argument("--no-browser", action="store_true", help="Print the viewer address without opening a tab")
    args = parser.parse_args()
    if args.existing_gateway and args.drive_gear_ratio is not None:
        parser.error("Pass --drive-gear-ratio to the process running gateway.telemetry.")
    if args.existing_gateway and args.fan_rated_rpm is not None:
        parser.error("Pass --fan-rated-rpm to the process running gateway.telemetry.")
    if args.existing_gateway and args.machine_variant != "regular":
        parser.error("Pass --machine-variant to the process running gateway.telemetry.")
    if not 1 <= args.port <= 65535 or args.port == 4173:
        parser.error("Choose a gateway port from 1 to 65535 other than the viewer port 4173.")
    if not all(0 < size <= 3000 for size in args.volume):
        parser.error("Volume dimensions must be between 0 and 3000 mm.")
    if args.moonraker:
        url = urlsplit(args.moonraker)
        if url.scheme not in ("ws", "wss") or not url.hostname or url.username is not None or url.password is not None or url.query or url.fragment:
            parser.error("Use a ws:// or wss:// Moonraker URL without credentials, query or fragment.")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        asyncio.run(watch(args))
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError) as error:
        print(f"Could not start the live viewer: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
