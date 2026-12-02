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

Open the local Vite URL shown in your terminal on your development computer, not on the printer touchscreen. The app animates an illustrative Gigabot 4 with clearly labeled simulated data. The model omits the upper hood, rear electrical box, and Z guide rails, but keeps both Z leadscrews. Drag to orbit, scroll to zoom, or use the ISO, FRONT, and TOP presets. Toggle PANELS to hide the translucent lower panels.

## Production build

```bash
npm run build
npm test
```

The `dist/` folder contains static web assets. Browser performs all WebGL rendering; serving files still costs Pi disk/network/CPU, but not Pi GPU rendering.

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
- The model is based on the [Configurator's Gigabot 4 photo](../src/modules/fullpageos/filesystem/opt/mconfig/www/img/gigabot-4.png), not measured CAD. The mock travel is illustrative, not a Klipper configuration.
- The [dual extruder](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Metal-Body-Extruder.jpg) and [moving gantry cable carrier](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Cable-Carrier.jpg) follow re:3D's launch photos. The model shows exposed hotends with E3D-style finned heatsinks, omits the fans and optional center probe, and uses the left nozzle as the mock position reference.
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

The tracked GB4 Regular CAD is at `public/cad/gigabot-4-regular.glb`. To regenerate it, export with `--gb4-nameplate` and `--include-fff-toolhead` to a new filename, then replace the tracked model after validating it. Set `VITE_GB4_CAD_URL=/cad/gigabot-4-regular.glb` in `.env.local` and restart Vite. With no configured model, the dashboard uses the illustrative scene. **Open local GLB** still opens a separate manual preview.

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

In the dashboard's **Machine visualization** panel, choose **Open GB3 GLB** and select the exported file. It stays in your browser and is not uploaded or bundled with the app. **Return to twin** restores the illustrative GB4 visualization.

New exports include a `Carriage` node under `Gantry` and enable **Manual CAD motion**: positive X moves the carriage right, positive Y moves the gantry rearward, and positive Z lowers the bed. The sliders are offsets from the imported pose (X −250 to +320 mm, Y −250 to +340 mm, Z 0 to +300 mm), not calibrated travel limits. At the rear Y limit, the modeled nozzles reach the back edge of the build surface. **Reset pose** restores the imported positions. Exports with individually grouped chain links animate the X, Y, and Z chains. The X and Y return loops roll along the straight runs as the anchors move; the differently routed Z chain flexes. Belts remain static. Older GLBs without link groups keep their original rigid chains, and GLBs without a `Carriage` node remain static. The controls neither consume telemetry nor send printer commands.

## Integration notes
See [`docs/AGENT_HANDOFF.md`](docs/AGENT_HANDOFF.md) for the schema, Moonraker mapping, performance constraints, and integration acceptance tests.
