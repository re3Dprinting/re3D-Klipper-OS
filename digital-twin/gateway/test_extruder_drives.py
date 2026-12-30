import argparse
import json
import unittest
from unittest.mock import patch

from gateway.extruder_drives import drive_calibration, read_drive_calibration
from gateway.telemetry import Gateway, add_drive_gear_argument, add_fan_rating_argument


class DriveTelemetryTest(unittest.TestCase):
    def test_firmware_and_external_gearing_use_the_correct_shaft(self):
        drives = drive_calibration({
            "extruder": {"rotation_distance": 36, "gear_ratio": [[50, 10], [30, 20]]},
            "extruder1": {"rotation_distance": 6.743, "gear_ratio": []},
        }, [9, 5])
        left, right = drives.values()
        self.assertEqual((left["gear_ratio"], left["motor_mm_per_rev"], left["output_mm_per_rev"]),
                         (7.5, 36 / 7.5, 36))
        self.assertEqual(left["ratio_source"], "klipper")
        self.assertEqual((right["gear_ratio"], right["motor_mm_per_rev"], right["output_mm_per_rev"]),
                         (None, 6.743, 6.743 * 5))
        self.assertEqual(right["ratio_source"], "provided")

    def test_unknown_physical_ratio_and_invalid_calibration(self):
        for ratio in (None, [], [[1, 0]], "invalid"):
            drive = drive_calibration({"extruder": {"rotation_distance": 6.743, "gear_ratio": ratio}})["extruder"]
            self.assertIsNone(drive["output_mm_per_rev"])
            self.assertEqual(drive["motor_mm_per_rev"], 6.743 if not ratio else None)
        self.assertIsNone(drive_calibration({}, [1, 1])["extruder1"]["output_mm_per_rev"])

    def test_optional_config_query_never_retains_unrelated_settings(self):
        with patch("gateway.extruder_drives.HTTPSConnection") as connection:
            response = connection.return_value.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps({"result": {"status": {"configfile": {"settings": {
                "unrelated_macro": {"gcode": "unused"}, "extruder": {"rotation_distance": 7}
            }}}}}).encode()
            drives = read_drive_calibration("wss://example.invalid:7125/p/websocket", {"X-Api-Key": "mock"}, None)
            connection.return_value.request.assert_called_once_with(
                "GET", "/p/printer/objects/query?configfile=settings", headers={"X-Api-Key": "mock"})
            self.assertEqual(set(drives), {"extruder", "extruder1"})
            self.assertEqual(drives["extruder"]["motor_mm_per_rev"], 7)
            response.status = 302
            with self.assertRaises(ValueError):
                read_drive_calibration("wss://example.invalid/websocket", {}, None)
            self.assertEqual(connection.return_value.close.call_count, 2)

    def test_tool_switch_retraction_idle_and_tachometer(self):
        gateway = Gateway("", {})
        def update(delta, when):
            gateway.update_status(delta, when, when)
            return gateway.snapshot(when)
        data = update({"toolhead": {"extruder": "extruder"}, "motion_report": {"live_extruder_velocity": -2},
                       "fan": {"speed": .2, "rpm": 0}, "heater_fan heatbreak_fan": {"speed": 1}}, 0)
        self.assertEqual(data["motion"]["extruder_velocity_mm_s"], -2)
        self.assertEqual(data["fans"]["part_cooling"]["rpm"], 0)
        self.assertIsNone(data["fans"]["hotend_cooling"]["rpm"])
        self.assertEqual(update({"fan": {"rpm": 400}}, .1)["fans"]["part_cooling"]["rpm"], 400)
        self.assertEqual(gateway.snapshot(.1)["motion"]["extruder_sample_age_ms"], 100)
        data = update({"motion_report": {"live_position": [5, 0, 0, 7]}}, .2)
        self.assertEqual(data["motion"]["extruder_sample_age_ms"], 0)
        self.assertEqual(data["motion"]["extruder_sample_time_ms"], 200)
        self.assertEqual(data["motion"]["extruder_position_mm"], 7)
        velocity_only = update({"motion_report": {"live_extruder_velocity": -.5}}, .25)["motion"]
        self.assertEqual(velocity_only["extruder_position_time_ms"], 200)
        self.assertEqual(velocity_only["extruder_position_age_ms"], 50)
        travel = update({"motion_report": {"live_position": [6, 0, 0, 7]}}, .28)["motion"]
        self.assertEqual(travel["extruder_sample_time_ms"], 250)
        self.assertEqual(travel["extruder_position_time_ms"], 280)
        switched = update({"toolhead": {"extruder": "extruder1"}}, .3)
        self.assertIsNone(switched["motion"]["extruder_velocity_mm_s"])
        self.assertIsNone(switched["motion"]["extruder_sample_time_ms"])
        self.assertIsNone(switched["motion"]["extruder_position_mm"])
        self.assertEqual(update({"motion_report": {"live_extruder_velocity": 0}}, .4)["motion"]["extruder_velocity_mm_s"], 0)
        gateway.reset("disconnected")
        self.assertIsNone(gateway.snapshot(.5)["motion"]["extruder_sample_age_ms"])
        self.assertIsNone(gateway.snapshot(.5)["fans"]["part_cooling"]["rpm"])

    def test_manual_ratio_can_be_set_per_tool(self):
        parser = argparse.ArgumentParser(exit_on_error=False)
        add_drive_gear_argument(parser)
        self.assertIsNone(parser.parse_args([]).drive_gear_ratio)
        self.assertEqual(parser.parse_args(["--drive-gear-ratio", "1", "5.18"]).drive_gear_ratio, [1, 5.18])
        with self.assertRaises(argparse.ArgumentError):
            parser.parse_args(["--drive-gear-ratio", "nan", "1"])

    def test_fan_rating_profile_is_independent_of_command_and_tachometer(self):
        update = {"fan": {"speed": 0.5}, "heater_fan e0e1_heater_block_fan": {"speed": 1, "rpm": 8500}}
        for ratings, hotend, part in ((None, None, None), ((13000, 11000), 13000, 11000)):
            gateway = Gateway("", {}, fan_rated_rpm=ratings)
            gateway.update_status(update, 0, 0)
            fans = gateway.snapshot(0)["fans"]
            self.assertEqual(fans["hotend_cooling"]["rated_rpm"], hotend)
            self.assertEqual(fans["hotend_cooling"]["rpm"], 8500)
            self.assertEqual(fans["part_cooling"]["rated_rpm"], part)
            self.assertEqual(fans["part_cooling"]["speed"], 0.5)
            self.assertIsNone(fans["part_cooling"]["rpm"])
            gateway.reset("disconnected")
            fan = gateway.snapshot(1)["fans"]["hotend_cooling"]
            self.assertEqual(fan["rated_rpm"], hotend)
            self.assertIsNone(fan["speed"])
            self.assertIsNone(fan["rpm"])

    def test_cli_fan_ratings_expect_two_positive_integers(self):
        parser = argparse.ArgumentParser(exit_on_error=False)
        add_fan_rating_argument(parser)
        self.assertIsNone(parser.parse_args([]).fan_rated_rpm)
        self.assertEqual(parser.parse_args(["--fan-rated-rpm", "13000", "11000"]).fan_rated_rpm, [13000, 11000])
        for invalid in (["0", "2"], ["2", "-100"], ["NaN", "100"], ["8000"], ["1", "1e30"]):
            with self.subTest(invalid=invalid), self.assertRaises(argparse.ArgumentError):
                parser.parse_args(["--fan-rated-rpm", *invalid])
