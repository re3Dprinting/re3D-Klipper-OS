# re:3D OS — Gigabot 4 Digital Twin Preview

A standalone Vue 3 + Vite + Three.js dashboard for remote browsers, outside the Raspberry Pi image and touchscreen. It uses mock telemetry by default and has no printer controls.

## Run

Small 3D status symbols sit directly on measured flat side faces of the five X/Y/Z motor housings: green home for enabled and homed, yellow power for enabled but unhomed, grey crossed power for disabled, and a question mark for unknown/offline or mixed driver state. They have no floating labels or backing cards. Symbols stay within the casing faces, rotate and move with the motors, respect normal depth occlusion, hide while rendering is paused, and do not intercept controls. `stepper_enable.steppers` supplies real enablement independently of `toolhead.homed_axes`. Both motors on each paired Y/Z axis display that axis's aggregate state (all reported drivers enabled/disabled); no physical left/right driver assignment is assumed. The legend and accessible text readings are under Motion details & warnings. These are reported control states, not measured motor torque, and the symbols send no commands.

Requires Node.js 20.19+ and npm.

```bash
cd digital-twin
npm ci
npm run dev
```

Open the local Vite URL shown in your terminal on your development computer. The dashboard opens the original Gigabot 4 Regular CAD. Choose **Open printer model** to view a different local Gigabot GLB. The demo dashboard labels its simulated data. Drag to orbit, scroll to zoom, or use the ISO, FRONT, and TOP presets.

## Simulate a G-code file

Choose **Open G-code** and select a plain-text print file. Playback uses the same GB4 CAD as the dashboard or the local GLB you chose with **Open printer model**. The model stays selected when you open another print or return to telemetry. **Play** becomes available when the model provides a moving carriage, both nozzle tips, and the build surface. If the scene reports a missing part, choose the complete FFF export.

Press **Play** to watch the active nozzle follow travel and extrusion moves. The bed lowers with Z and carries the deposited paths. Drag the time slider to inspect a move, change the playback speed, or choose the **PRINT** camera to frame the part. G-code and local CAD are read in the browser.

Playback uses the file's printer coordinates in millimeters. T0 and T1 select the left and right nozzles. The player understands linear moves, XY arcs, positioning and extrusion modes, retractions, and timed dwells. Heating waits, firmware macros, acceleration, and machine-specific tool-change sequences are outside the simulation. The clock estimates commanded motion time. The player never sends the imported file or its commands to the printer.

## Production build

```bash
npm run build
npm test
```

The `dist/` folder contains static web assets. Browser performs all WebGL rendering; serving files still costs Pi disk/network/CPU, but not Pi GPU rendering.

## Watch a real print

Run the viewer on a computer that can reach the printer's Moonraker WebSocket. From `digital-twin`, build the frontend once and install the Python gateway requirements. Use Python 3.11 or later. Substitute your printer hostname or IP for `PRINTER_HOST`.

```powershell
npm ci
npm run build
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\gateway\requirements.txt
.\.venv\Scripts\python.exe -m gateway.watch --moonraker ws://PRINTER_HOST:7125/websocket --port 8766
```

This opens a read-only viewer on the local computer at `http://127.0.0.1:4173/?gateway_port=8766`. Build without `VITE_TELEMETRY_WS_URL` to use the launcher's port. If the updated `gateway.telemetry` process is already running on that port, use `python -m gateway.watch --existing-gateway --port 8766` with the same environment. Closing the launcher stops the local viewer. A packaged standalone viewer can also be served with `--viewer path/to/DigitalTwin.html`.

The dashboard opens the running print automatically, including when you join midway. It downloads the active file from Moonraker and uses Klipper's file byte position, homing state, active extruder and recent nozzle coordinates to show progress on the original GB4 bed. The path is an estimate of commanded extrusion. Queued motion, firmware macros, and physical extrusion can differ from the file. A pause holds the deposited path. Reconnecting rechecks the current job. Loading a local G-code file switches to offline simulation; **Return to telemetry** resumes the live view.

During live motion, the viewer buffers about 0.4 seconds of telemetry and draws intermediate nozzle and bed positions at the display refresh rate. The path follows the confirmed G-code through corners and holds at the newest known position if updates stop. The FPS counter shows the local rendering rate during animation. The viewer targets 60 FPS or higher and can reduce drawing-buffer resolution under sustained load.

For a gateway that requires a Moonraker API key, set `RE3D_MOONRAKER_API_KEY` in the local gateway environment. Each client fetches only the active print. The viewer and gateway listen on loopback.

### Watch the toolhead

Select **TOOLHEAD** to follow the carriage and see the four original fan rotors and the two filament drive gears. The two front fans share the hotend cooling output. When that output is unavailable, the viewer turns both on at full duty while either nozzle has a positive heating target or either nozzle is above 50 °C. With both targets zero and both nozzles at or below 50 °C they turn off. The two outrigger fans follow the independent part-cooling output. The original blue direction arrows identify running fans at a readable speed while the CAD blades follow shaft speed. **View settings → Animate fans** overrides the system motion preference for the fans. With tachometer feedback, each pair turns at its reported RPM. For fans without tachometers, pass `--fan-rated-rpm HOTEND PART` to the launcher or telemetry gateway to supply each channel's full-speed rating. The viewer multiplies the rating by the commanded output and labels the result as estimated RPM. Actual speed at intermediate PWM settings depends on the fan. Without a rating the viewer illustrates the commanded percentage.

For the Xinyujie XYJ24B3010H marked DC 24 V, 0.08 A, use `--fan-rated-rpm 13000 13000` when that model is installed on both channels. The model number is visible in the [re:3D installation photo](https://re3d.zendesk.com/hc/article_attachments/360078585632) and the rated speed appears in [Xinyujie's model table](https://szdcfan.en.made-in-china.com/product/ivTQBAUOCIWj/China-Double-Ball-Bearing-3-Years-Warranty-PBT-Material-30X30X10mm-DC-Mini-Cooling-Fan.html).

During a live print, the selected drive feeds or retracts at Klipper's signed filament speed. The other drive holds its angle. The viewer derives gear RPM using the active extruder's filament travel per output revolution. For an extruder with a configured Klipper `gear_ratio`, the reported `rotation_distance` already specifies travel per output revolution. For a gearbox whose reduction is folded into `rotation_distance`, pass `--drive-gear-ratio LEFT RIGHT` to the gateway or launcher, substituting each physical motor-to-hob reduction. Without calibrated output travel the viewer uses an estimate from the original GB4 hob and stock 2.85 mm filament geometry.

Offline playback follows the file's signed E moves for each tool. The part fans follow primary-fan `M106` and `M107` commands and the time slider. Offline front-fan playback uses the two nozzle targets and explicit temperature waits. After a hot nozzle is switched off, a file without temperature readings cannot show when it physically crosses 50 °C. The preview holds the front fans on until a cooling wait gives that evidence. Live mode uses printer telemetry.

## Telemetry gateway demo

From the app directory, set up Python 3.11+ and start the gateway with a local Moonraker simulator. No printer is needed:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\gateway\requirements.txt
.\.venv\Scripts\python.exe -m gateway.telemetry --demo
```

In another terminal, with the npm dependencies already installed:

```powershell
$env:VITE_TELEMETRY_WS_URL = 'ws://127.0.0.1:8765/telemetry'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173`. **SIMULATED MOONRAKER** confirms the dashboard is reading the gateway, not the browser-only mock. Unset the variable and restart Vite to return to the browser mock (`Remove-Item Env:VITE_TELEMETRY_WS_URL`). On Linux, use `.venv/bin/python` and `export VITE_TELEMETRY_WS_URL=ws://127.0.0.1:8765/telemetry`.

The gateway shares one read-only Moonraker subscription and closes it after the last viewer leaves. Motion snapshots are sent up to 5 times per second per viewer and temperatures are sampled at most once per second. Dashboard values clear on disconnect. The prototype reports estimated motion (or commanded position if the estimate is unavailable), homing, left/right nozzles, bed temperature, job status/progress, and reported layers. It does not derive ETA, store history, or sample host metrics.

Run the simulator-backed gateway tests with `.\.venv\Scripts\python.exe -m unittest gateway.test_telemetry`.

### Bench use (not yet verified on a printer)

Use `--moonraker ws://127.0.0.1:7125/websocket` instead of `--demo` when running alongside Moonraker. Optionally supply `--machine-id` and `--volume X Y Z` for the target printer. If Moonraker requires an API key, supply it via the gateway process environment variable `RE3D_MOONRAKER_API_KEY`, never the browser.

**Development only:** The gateway binds to loopback and accepts the default loopback Vite origins (ports 5173 and 4173). The WebSocket does not authenticate local clients; do not expose it directly to the LAN. Before production, add authenticated TLS access and validate the plausible position range, machine coordinate origin, and resource overhead on hardware. Vite environment variables are bundled into frontend code; never place secrets in them.

## Scope/limitations
- The illustrative telemetry model, available when the CAD URL is explicitly empty, is based on the [Configurator's Gigabot 4 photo](../src/modules/fullpageos/filesystem/opt/mconfig/www/img/gigabot-4.png), not measured CAD. The mock travel is illustrative, not a Klipper configuration.
- In the illustrative telemetry model, the [dual extruder](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Metal-Body-Extruder.jpg) and [moving gantry cable carrier](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Cable-Carrier.jpg) follow re:3D's launch photos. The model shows exposed hotends with E3D-style finned heatsinks, omits the fans and optional center probe, and uses the left nozzle as the mock position reference.
- The prototype assumes X moves the carriage, +Y moves the bridge away from the front, and +Z lowers the bed beneath the nozzle. Mechanical travel, direction, and origin still need to be verified on a real machine.
- The optional motion trail shows recent sampled positions relative to the moving bed. It is not a G-code preview, an extrusion record, or precision machine feedback.
- The navigation sidebar's other pages are illustrative and not implemented.
- No production deployment, OS integration, or touchscreen changes are included.

## Shared CAD base for regular GB4 and GBX2

The optional exporter extracts three independent GLB nodes (`Frame`, `Gantry`, and `Bed`) from the SolidWorks AP214 **GB3 Reg. Assembly**. This headless GB3 assembly is the shared mechanical starting point for the regular GB4 and GBX2 digital twins, not a finished model of either printer. Keep the shared geometry as the baseline and use model-specific references for the GB4 filament head and the GBX2 pellet head and hopper.

The export keeps the original assembly positions, converts millimeters to glTF meters, and leaves out the hood, side panels by the leadscrews, magnet brackets, the two front hinge bars, and electronics enclosure. It assigns approximate product finishes: satin aluminum, dark hardware, rubber wheels, and a dark build surface. The black Gigabot nameplate exposes aluminum in the milled lettering, while the aluminum re:3D logo plate has black etched recesses.

Parts tagged `[Printed]`, the Y motor mounts, the front LED cover, and the X- and Y-axis cable chain holders use a black polycarbonate finish. The PRINTinZ build surface is matte black. The restored X-axis motor, carriage hardware, and black X cable chain and belt are grouped with the gantry; the Y and Z chains and belts are grouped with the frame. The chains and belts are shown in their static CAD positions. The default export includes the carriage but not the print head.

The X/Y cable chain connector and its cover use the same black polycarbonate finish as the printed holders. The limit switches have black housings and metal actuators and terminals.

Run the export offline from `digital-twin` with a separate CAD environment. Keep source STEP files and experimental GLB exports outside the repository; the dashboard's configured model is tracked at `public/cad/gigabot-4-regular.glb`:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install cadquery-ocp-novtk==8.0.1.1.0
.\.venv\Scripts\python.exe .\tools\export_gb3_base.py "$HOME\Downloads\GB3 Reg. Assembly.STEP" "$HOME\Downloads\gb3-regular-mechanical-base.glb"
```

Pass `--gb4-nameplate "$HOME\Downloads\[12540] Name Plate Gigabot 4 [Machined].step"` to replace the GB3+ plate with the actual machined GB4 part. The exporter aligns the four mounting holes and keeps the black plate finish with exposed aluminum lettering. Without this option, the shared base retains its original GB3+ plate.

The dashboard loads the tracked GB4 Regular CAD from `public/cad/gigabot-4-regular.glb` for telemetry and G-code playback. To regenerate the model, export with `--gb4-nameplate` and `--include-fff-toolhead` to a new filename and validate the export before replacing the tracked file. Set `VITE_GB4_CAD_URL` in `.env.local` and restart Vite to use a different same-origin model.

The configured GB4 defaults to **Follow telemetry**. The simulator scales homed XYZ across the preview travel. For a physical GB4, set `VITE_GB4_APPROXIMATE_LIVE=true` and restart Vite to opt in. X/Y are scaled from Klipper's reported limits. Z sets the displayed nozzle-to-bed gap in millimeters, with negative Z shown at contact rather than through the bed. The CAD's bottommost carriage geometry must be the nozzle tips for this to work. This is approximate, not machine-calibrated. If homing, current telemetry, valid travel limits, or the CAD reference gap are unavailable, or a position is out of range, the model holds its last pose. Turn off **Follow telemetry** to access the manual sliders. Nothing sends printer commands.

The CAD preview interpolates between telemetry updates without predicting ahead. The telemetry panel still shows the raw readings. Manual sliders and reduced-motion mode apply poses immediately.

Motion controls are below the 3D viewport; scroll down within the page to see **Follow telemetry**, **Preview XY target**, and any enabled physical controls.

With a read-only gateway, **Preview XY target** opens the top view and places a teal target on the toolhead. Drag and release, or use the arrow keys and press Enter with the canvas focused, to move the CAD head and gantry to the target. Z stays unchanged. When approximate live tracking is available, the estimated printer X/Y target appears as soon as the teal target is visible and updates as it moves. Otherwise, only CAD offsets are available. The telemetry panel continues to show live readings. **Clear XY target** resumes live model tracking or restores the previous manual pose. Read-only preview sends no printer commands.

### Opt-in physical XY jog

The default gateway remains read-only. For attended testing on a physical GB4:

1. Verify a small, unobstructed XY rectangle at a known clearance height. Record two opposite corners and an independent interior reference as `[CAD X offset, CAD Y offset, printer X, printer Y]` in millimeters. The interior mapping must agree within 1 mm. Measure using the same physical nozzle and CAD reference at all three points.
2. With the printer idle, install [the guarded Klipper macro](gateway/re3d_twin_jog.cfg) through your normal config procedure and set its `variable_min_z` to the verified clearance height in machine coordinates. Do not leave it at the disabled default. The command is `RE_TWIN_JOG`; replace the older `RE3D_TWIN_JOG` macro rather than keeping that name, which Klipper parses as `RE3`.
3. Create a local JSON file with keys `points` (the three recorded rows), `min_z` (the same verified height), and `speed_mm_s` (start at `3`; allowed range is 3–100). Restart the physical gateway with `--xy-jog-calibration <path-to-json>` in addition to its existing options. Do not pass this flag to the simulator.
4. Using the printer’s normal controls, home XYZ and establish the verified clearance within the rectangle. Stay at the machine with the physical stop accessible. Click **Enable drag-to-move**, verify clearance along the path, and drag the teal target while reviewing its printer X/Y destination. **Releasing the mouse requests physical movement immediately**, without a separate confirmation button. Arrow keys followed by Enter also request movement. A click without dragging or a cancelled drag sends nothing. Drag-to-move stays armed after successful moves, and the target follows reported telemetry for the next drag. New drags are blocked while a move is pending. **Disable drag-to-move** disarms it without stopping an already requested move; use emergency stop if needed. Errors, position mismatches, loss of control readiness, pausing visualization, and emergency-stop requests disarm it.

The gateway and macro check the printer state and configured limits. Both endpoints must be inside the mapped rectangle and Klipper's configured XY travel. There is no additional per-move distance cap. The macro preserves Z and restores G-code parser state. It refuses to jog with an active bed mesh or other supported height-compensation transforms configured; the dashboard never clears or changes those settings. After the move, the preview follows telemetry and lists the requested XY and Klipper-reported XYZ; this is not an independent hardware position measurement. **Emergency stop printer** sends Moonraker’s software stop; it depends on connectivity and is not a substitute for the physical stop. Keep the gateway on loopback.

For attended **two-point commissioning**, set `"commissioning": true` in the local JSON, provide only the two observed opposite corners, and set `"speed_mm_s"` between `3` and `100` (start at `3`). This explicitly enables testing an independently unverified mapping; it does not mark the mapping calibrated. The dashboard labels the mode and its configured speed. There is no additional distance cap within the mapped/configured XY travel. All homing, verified clearance, idle-state, travel-limit, and firmware checks remain in effect. Releasing a dragged target requests movement immediately, so check the physical path before release. Compare the physical nozzle with the target as well as requested/reported coordinates. A software stop depends on connectivity. To leave commissioning mode, record the independent interior reference and remove `commissioning` or set it to `false`.

For a separate preview with the GB3 filament toolhead, choose a different output filename and add `--include-fff-toolhead`. This restores the STEP's extruders, fans, covers, and right hotend without duplicating the carriage. The preview mirrors the right hotend geometry to represent the left hotend missing from the source STEP.

Choose **Open printer model** to select the exported GLB. A local model supports manual inspection and compatible G-code playback. Use **View settings** to close it or restore the configured printer model.

New exports include a `Carriage` node under `Gantry` and enable **Manual CAD motion**: positive X moves the carriage right, positive Y moves the gantry rearward, and positive Z lowers the bed. The sliders are offsets from the imported pose (X −250 to +320 mm, Y −250 to +340 mm, Z 0 to +300 mm), not calibrated travel limits. At the rear Y limit, the modeled nozzles reach the back edge of the build surface. **Reset pose** restores the imported positions. Exports with individually grouped chain links animate the X, Y, and Z chains. The X and Y return loops roll along the straight runs as the anchors move; the differently routed Z chain flexes. Belts remain static. Older GLBs without link groups keep their original rigid chains, and GLBs without a `Carriage` node remain static. The controls neither consume telemetry nor send printer commands.

## Integration notes
See [`docs/AGENT_HANDOFF.md`](docs/AGENT_HANDOFF.md) for the schema, Moonraker mapping, performance constraints, and integration acceptance tests.
