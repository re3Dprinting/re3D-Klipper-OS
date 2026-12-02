import io
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from gateway.active_gcode import CHUNK_SIZE, open_gcode, valid_filename
from gateway.telemetry import Gateway


FILENAME = "daily/test #1% [PLA].gcode"


class ActivePrintTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.gateway = Gateway("wss://example.invalid/printer/websocket", {})
        self.gateway.reset("connected", "ready")
        self.update({"print_stats": {"filename": FILENAME, "state": "printing", "print_duration": 30},
                     "virtual_sdcard": {"file_position": 10, "file_size": 40}})

    def update(self, delta):
        self.gateway.update_status(delta, 2, 2)
        return self.gateway.snapshot(2)["job"]

    def socket(self, job_id):
        return SimpleNamespace(request=SimpleNamespace(path=f"/active-gcode?job={job_id}"),
                               send=AsyncMock(), close=AsyncMock())

    def test_job_identity_and_cursor(self):
        job = self.gateway.snapshot(2)["job"]
        self.assertEqual((job["file_position"], job["file_size"]), (10, 40))
        self.assertIsInstance(job["id"], str)
        self.assertEqual(self.update({"print_stats": {"state": "paused"}})["id"], job["id"])
        self.assertEqual(self.update({"print_stats": {"state": "printing"}})["id"], job["id"])
        self.assertEqual(self.update({"print_stats": {"state": "complete"}})["id"], job["id"])
        restart = self.update({"print_stats": {"state": "printing", "print_duration": 0}})
        self.assertNotEqual(job["id"], restart["id"])
        self.assertNotEqual(restart["id"], self.update({"print_stats": {"filename": "other.gcode"}})["id"])
        self.assertIsNone(self.update({"print_stats": {"state": "cancelled"}})["id"])
        self.gateway.reset("disconnected")
        self.assertIsNone(self.gateway.snapshot(2)["job"]["file_position"])

    def test_reported_position_accounts_for_tool_offset(self):
        self.update({"motion_report": {"live_position": [120, 25, 5, 10]},
                     "gcode_move": {"homing_origin": [55, -1, 0.2, 0]}})
        motion = self.gateway.snapshot(2)["motion"]
        self.assertEqual(motion["position"], {"x": 120, "y": 25, "z": 5})
        self.assertEqual(motion["print_position"], {"x": 65, "y": 26, "z": 4.8})

    def test_gcode_url_uses_only_fixed_server_and_relative_paths(self):
        for invalid in ("../config/p.cfg", "/etc/test", "a/./b", "a//b", "a\\b", "dir/../../x", "a\nb"):
            self.assertFalse(valid_filename(invalid), invalid)
        with patch("gateway.active_gcode.HTTPSConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.getheader.return_value = "identity"
            open_gcode("wss://example.invalid:8123/printer/websocket", FILENAME, {"X-Api-Key": "mock"})
            connection.assert_called_once_with("example.invalid", 8123, timeout=15)
            connection.return_value.request.assert_called_once_with(
                "GET", "/printer/server/files/gcodes/daily/test%20%231%25%20%5BPLA%5D.gcode",
                headers={"X-Api-Key": "mock", "Accept-Encoding": "identity"})
            response.status = 302
            with self.assertRaisesRegex(ValueError, "302"):
                open_gcode("wss://example.invalid/websocket", FILENAME, {})
            connection.return_value.close.assert_called_once()

    async def test_complete_stream_in_bounded_chunks(self):
        content = (b"G1 X2 Y3 E1\r\n" * CHUNK_SIZE) + b";fin"
        job = self.update({"virtual_sdcard": {"file_size": len(content)}})
        socket = self.socket(job["id"])
        response = io.BytesIO(content)
        response.length = len(content)
        with patch("gateway.active_gcode.open_gcode", return_value=(Mock(), response)):
            await self.gateway.viewer(socket)
        sent = [call.args[0] for call in socket.send.await_args_list]
        self.assertEqual(json.loads(sent[0]), {"type": "start", "id": job["id"], "size": len(content), "file": FILENAME})
        self.assertEqual(b"".join(sent[1:-1]), content)
        self.assertLessEqual(max(map(len, sent[1:-1])), CHUNK_SIZE)
        self.assertEqual(json.loads(sent[-1]), {"type": "end", "id": job["id"], "bytes": len(content)})
        self.assertTrue(response.closed)

    async def test_stale_jobs_cannot_download(self):
        socket = self.socket(self.gateway.job_id)
        self.update({"print_stats": {"state": "standby"}})
        with patch("gateway.active_gcode.open_gcode") as upstream:
            await self.gateway.viewer(socket)
            upstream.assert_not_called()
        self.assertEqual(json.loads(socket.send.await_args.args[0])["type"], "error")

    async def test_interrupted_stream_never_reports_completion(self):
        job_id = self.gateway.job_id
        for change in (True, False):
            socket = self.socket(job_id)
            response = io.BytesIO(b"G1 X0")
            response.length = None
            if change:
                async def stop_on_header(message):
                    if isinstance(message, str) and json.loads(message)["type"] == "start":
                        self.update({"print_stats": {"state": "cancelled"}})
                socket.send.side_effect = stop_on_header
            with patch("gateway.active_gcode.open_gcode", return_value=(Mock(), response)):
                await self.gateway.viewer(socket)
            statuses = [json.loads(call.args[0])["type"] for call in socket.send.await_args_list
                        if isinstance(call.args[0], str)]
            self.assertEqual(statuses, ["start", "error"])
            job_id = self.update({"print_stats": {"state": "printing"}})["id"]
