"""Stream just the file selected by Klipper's current print, over a separate viewer socket."""
import asyncio
from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
from urllib.parse import quote, urlsplit

from websockets.exceptions import ConnectionClosed


CHUNK_SIZE = 64 * 1024


def valid_filename(filename):
    if not isinstance(filename, str) or not filename or "\\" in filename:
        return False
    if any(ord(c) < 32 or ord(c) == 127 for c in filename):
        return False
    return all(part not in ("", ".", "..") for part in filename.split("/"))


def open_gcode(url, filename, headers):
    if not valid_filename(filename):
        raise ValueError("Invalid active G-code filename.")
    upstream = urlsplit(url)
    # A reverse proxy may mount Moonraker at /printer/websocket.
    prefix = upstream.path.rsplit("/", 1)[0]
    path = prefix + "/server/files/gcodes/" + quote(filename, safe="/")
    connection_type = HTTPSConnection if upstream.scheme == "wss" else HTTPConnection
    conn = connection_type(upstream.hostname, upstream.port, timeout=15)
    try:
        conn.request("GET", path, headers={**(headers or {}), "Accept-Encoding": "identity"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"Moonraker could not provide the active G-code file (HTTP {response.status}).")
        if response.getheader("Content-Encoding", "identity").lower() != "identity":
            raise ValueError("Moonraker returned an encoded file instead of the G-code bytes.")
        return conn, response
    except BaseException:
        conn.close()
        raise


async def send_active_gcode(gateway, socket, job_id):
    def check_job():
        if not job_id or job_id != gateway.available_job_id():
            raise ValueError("The print changed or is no longer available.")

    async def send(data):
        async with asyncio.timeout(10):
            await socket.send(data)

    conn = response = None
    try:
        check_job()
        filename = gateway.status["print_stats"]["filename"]
        expected_size = gateway.status.get("virtual_sdcard", {}).get("file_size")
        expected_size = expected_size if type(expected_size) is int and expected_size > 0 else None
        conn, response = await asyncio.to_thread(open_gcode, gateway.url, filename, gateway.headers)
        check_job()
        size = response.length
        if size is not None and expected_size is not None and size != expected_size:
            raise ValueError("The available G-code file size differs from the loaded print.")
        await send(json.dumps({"type": "start", "id": job_id, "file": filename,
                               "size": size if size is not None else expected_size}))
        count = 0
        while True:
            chunk = await asyncio.to_thread(response.read, CHUNK_SIZE)
            check_job()
            if not chunk:
                break
            count += len(chunk)
            if expected_size is not None and count > expected_size:
                raise ValueError("The active G-code file changed during download.")
            await send(chunk)
        if (size is not None and count != size) or (expected_size is not None and count != expected_size):
            raise ValueError("The G-code file download was incomplete.")
        await send(json.dumps({"type": "end", "id": job_id, "bytes": count}))
    except ConnectionClosed:
        return
    except (OSError, HTTPException, ValueError) as error:
        message = str(error) if isinstance(error, ValueError) else "Unable to read the active G-code file from Moonraker."
        try:
            await send(json.dumps({"type": "error", "message": message}))
        except (ConnectionClosed, TimeoutError):
            pass
    finally:
        if response is not None:
            response.close()
        if conn is not None:
            conn.close()
